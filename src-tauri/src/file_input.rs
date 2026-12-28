//! Keep WebKit's native File objects for previews and uploads, and supply
//! original paths to the same window just before its DOM event.
use block2::{DynBlock, RcBlock};
use objc2::{
    ClassType, ffi, msg_send,
    rc::Weak,
    runtime::{AnyClass, AnyObject, Bool, Imp, Method, ProtocolObject, Sel},
    sel,
};
use objc2_app_kit::{NSDraggingInfo, NSPasteboard, NSPasteboardTypeFileURL};
use objc2_foundation::{NSArray, NSString, NSURL};
use objc2_web_kit::{WKFrameInfo, WKOpenPanelParameters, WKWebView};
use std::{cell::RefCell, mem::transmute, ptr, sync::OnceLock};
use tauri::WebviewWindow;

type DragInfo = ProtocolObject<dyn NSDraggingInfo>;
type PerformDrop = unsafe extern "C-unwind" fn(&WKWebView, Sel, &DragInfo) -> Bool;
type Paste = unsafe extern "C-unwind" fn(&WKWebView, Sel, *mut AnyObject);
type Selection = DynBlock<dyn Fn(*const NSArray<NSURL>)>;
type OpenPanel = unsafe extern "C-unwind" fn(
    &AnyObject,
    Sel,
    &WKWebView,
    &WKOpenPanelParameters,
    &WKFrameInfo,
    &Selection,
);
static ORIGINAL_DROP: OnceLock<PerformDrop> = OnceLock::new();
static ORIGINAL_PANEL: OnceLock<OpenPanel> = OnceLock::new();

thread_local! {
    static WORKBENCH: RefCell<Vec<Weak<WKWebView>>> = const { RefCell::new(Vec::new()) };
}

fn workbench(view: &WKWebView) -> bool {
    WORKBENCH.with_borrow(|views| {
        views
            .iter()
            .filter_map(Weak::load)
            .any(|v| ptr::eq(&*v, view))
    })
}

pub fn install(window: &WebviewWindow) {
    let _ = window.with_webview(|platform| {
        // SAFETY: Tauri provides this window's WKWebView on the main thread.
        let view = unsafe { &*platform.inner().cast::<WKWebView>() };
        WORKBENCH.with_borrow_mut(|views| {
            views.retain(|item| item.load().is_some());
            views.push(Weak::new(view));
        });
        // Skip the dynamic subclasses AppKit uses to track view properties.
        if let Some(class) = std::iter::successors(Some(view.class()), |class| class.superclass())
            .find(|class| class.superclass() == Some(WKWebView::class()))
        {
            install_drop(class);
            install_paste(class);
        }
        if let Some(delegate) = unsafe { view.UIDelegate() } {
            let object: &AnyObject = (*delegate).as_ref();
            install_panel(object.class());
        }
    });
}

// Only wrap methods defined on Wry itself, never inherited implementations.
fn own_method(class: &'static AnyClass, selector: Sel) -> Option<&'static Method> {
    class
        .instance_methods()
        .iter()
        .copied()
        .find(|method| method.name() == selector)
}

fn install_drop(class: &'static AnyClass) {
    let selector = sel!(performDragOperation:);
    if let Some(method) = own_method(class, selector)
        && class.verify_sel::<(&DragInfo,), Bool>(selector).is_ok()
    {
        // SAFETY: The signature was checked above. All callbacks run on the main thread.
        ORIGINAL_DROP.get_or_init(|| unsafe {
            let hook = transmute::<PerformDrop, Imp>(perform_drop);
            transmute::<Imp, PerformDrop>(method.set_implementation(hook))
        });
    }
}

unsafe extern "C-unwind" fn perform_drop(view: &WKWebView, cmd: Sel, info: &DragInfo) -> Bool {
    if workbench(view) {
        send_paths(view, "drop", board_files(&info.draggingPasteboard()));
    }
    unsafe { ORIGINAL_DROP.get().unwrap()(view, cmd, info) }
}

fn install_paste(class: &'static AnyClass) {
    let selector = sel!(paste:);
    let base = WKWebView::class();
    if let Some(method) = base.instance_method(selector)
        && base.verify_sel::<(*mut AnyObject,), ()>(selector).is_ok()
    {
        // SAFETY: Add an override to Wry only if it still inherits WKWebView's
        // paste: unchanged. class_addMethod never replaces an existing method.
        unsafe {
            ffi::class_addMethod(
                ptr::from_ref(class).cast_mut(),
                selector,
                transmute::<Paste, Imp>(paste),
                ffi::method_getTypeEncoding(method),
            );
        }
    }
}

unsafe extern "C-unwind" fn paste(view: &WKWebView, _: Sel, sender: *mut AnyObject) {
    if workbench(view) {
        send_paths(
            view,
            "paste",
            pasted_files(&NSPasteboard::generalPasteboard()),
        );
    }
    unsafe { msg_send![super(view, WKWebView::class()), paste: sender] }
}

fn pasted_files(board: &NSPasteboard) -> Vec<(String, u64)> {
    // Don't interpret pasted text as a path or read screenshot bytes.
    if board
        .types()
        .is_some_and(|types| types.containsObject(unsafe { NSPasteboardTypeFileURL }))
    {
        board_files(board)
    } else {
        Vec::new()
    }
}

fn install_panel(class: &'static AnyClass) {
    let selector = sel!(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:);
    if let Some(method) = own_method(class, selector)
        && class
            .verify_sel::<(&WKWebView, &WKOpenPanelParameters, &WKFrameInfo, &Selection), ()>(
                selector,
            )
            .is_ok()
    {
        // SAFETY: Wry implements the checked WKUIDelegate signature. Preserve
        // the original picker, including cancellation and multiple selection.
        ORIGINAL_PANEL.get_or_init(|| unsafe {
            let hook = transmute::<OpenPanel, Imp>(open_panel);
            transmute::<Imp, OpenPanel>(method.set_implementation(hook))
        });
    }
}

unsafe extern "C-unwind" fn open_panel(
    delegate: &AnyObject,
    cmd: Sel,
    view: &WKWebView,
    params: &WKOpenPanelParameters,
    frame: &WKFrameInfo,
    completion: &Selection,
) {
    let original = ORIGINAL_PANEL.get().unwrap();
    if !workbench(view) || !unsafe { frame.isMainFrame() } {
        return unsafe { original(delegate, cmd, view, params, frame, completion) };
    }
    let owner = Weak::new(view);
    let done = completion.copy();
    let selected = RcBlock::new(move |urls: *const NSArray<NSURL>| {
        // SAFETY: WKUIDelegate supplies a borrowed array, or nil on cancel.
        if let Some(urls) = unsafe { urls.as_ref() }
            && let Some(view) = owner.load()
        {
            let files = urls.iter().filter_map(|url| file_info(&url)).collect();
            send_paths(&view, "change", files);
        }
        done.call((urls,));
    });
    unsafe { original(delegate, cmd, view, params, frame, &selected) }
}

fn file_info(url: &NSURL) -> Option<(String, u64)> {
    if !url.isFileURL() {
        return None;
    }
    let path = url.filePathURL()?.path()?.to_string();
    let metadata = std::fs::metadata(&path).ok()?;
    metadata.is_file().then_some((path, metadata.len()))
}

fn board_files(board: &NSPasteboard) -> Vec<(String, u64)> {
    let classes = NSArray::from_slice(&[NSURL::class()]);
    // SAFETY: NSURL conforms to NSPasteboardReading.
    let Some(items) = (unsafe { board.readObjectsForClasses_options(&classes, None) }) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| file_info(item.downcast_ref::<NSURL>()?))
        .collect()
}

fn send_paths(view: &WKWebView, event: &str, files: Vec<(String, u64)>) {
    // An empty batch invalidates a previous action that produced no DOM event.
    if let Ok(json) = serde_json::to_string(&(event, files)) {
        let script = NSString::from_str(&format!("window.__FLOWX_FILES__?.(...{json})"));
        unsafe { view.evaluateJavaScript_completionHandler(&script, None) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::{NSPasteboardTypeString, NSPasteboardWriting};

    #[test]
    fn paste_accepts_finder_urls_but_not_paths_copied_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("draft #1.mp4");
        let b = dir.path().join("说明.txt");
        std::fs::write(&a, "video").unwrap();
        std::fs::write(&b, "note").unwrap();
        let board = NSPasteboard::pasteboardWithUniqueName();
        let urls = [
            NSURL::from_file_path(&a).unwrap(),
            NSURL::from_file_path(&b).unwrap(),
        ];
        let items = urls
            .each_ref()
            .map(|url| ProtocolObject::<dyn NSPasteboardWriting>::from_ref(&**url));
        assert!(board.writeObjects(&NSArray::from_slice(&items)));
        assert_eq!(
            pasted_files(&board),
            [(a.display().to_string(), 5), (b.display().to_string(), 4)]
        );
        board.clearContents();
        assert!(
            board.setString_forType(&urls[0].absoluteString().unwrap(), unsafe {
                NSPasteboardTypeString
            })
        );
        assert!(pasted_files(&board).is_empty());
        board.clearContents();
    }

    #[test]
    fn only_existing_files_supply_original_paths() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("片段 #1.mov");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(2 * 1024 * 1024 * 1024).unwrap();
        let url = NSURL::from_file_path(&path).unwrap();
        assert_eq!(file_info(&url), Some((path.display().to_string(), 1 << 31)));
        assert_eq!(file_info(&NSURL::from_file_path(dir.path()).unwrap()), None);
        assert_eq!(
            file_info(&NSURL::URLWithString(&NSString::from_str("https://example.org")).unwrap()),
            None
        );
        std::fs::remove_file(path).unwrap();
        assert_eq!(file_info(&url), None);
    }
}
