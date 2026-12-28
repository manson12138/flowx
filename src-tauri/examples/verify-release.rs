use std::{env, fs, process::Command};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::UpdaterExt;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config_path = env::args_os().nth(1).ok_or("Pass the release config")?;
    let config: serde_json::Value = serde_json::from_slice(&fs::read(config_path)?)?;
    let mut context = mock_context(noop_assets());
    context.package_info_mut().version = "0.0.0-0".parse()?;
    context.config_mut().plugins = serde_json::from_value(config["plugins"].clone())?;
    let app = mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    if !cfg!(target_os = "macos") {
        return Err("Run the release check on macOS".into());
    }
    let directory =
        std::path::PathBuf::from(env::args_os().nth(2).ok_or("Pass the release directory")?);
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("latest.json"))?)?;
    for (target, arch, archive) in [
        ("darwin-aarch64", "arm64", "Flowx.app.tar.gz"),
        ("darwin-x86_64", "x86_64", "Flowx-x64.app.tar.gz"),
    ] {
        let temp = tempfile::tempdir()?;
        let bundle = temp.path().join("Flowx.app");
        fs::create_dir_all(bundle.join("Contents/MacOS"))?;
        let updater = app
            .updater_builder()
            .target(target)
            .executable_path(bundle.join("Contents/MacOS/flowx"))
            .build()?;
        let bytes = fs::read(directory.join(archive))?;
        let mut mismatch = manifest.clone();
        mismatch["version"] = "0.0.0-test.1".into();
        let wrong = updater
            .restore_update(mismatch)?
            .ok_or("Missing version test")?;
        if wrong.verify(&bytes).is_ok() {
            return Err("Accepted a mismatched signed version".into());
        }
        let update = updater
            .restore_update(manifest.clone())?
            .ok_or("Missing update")?;
        if update.download_url.as_str()
            != format!(
                "https://github.com/wwog/flowx/releases/download/v{}/{archive}",
                update.version
            )
        {
            return Err("Unexpected update URL".into());
        }
        update.install(&bytes)?;
        if !Command::new("codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(&bundle)
            .status()?
            .success()
            || !bundle.join("Contents/Resources/cli/flowx").is_file()
        {
            return Err("Invalid installed bundle".into());
        }
        for binary in ["Contents/MacOS/flowx", "Contents/Resources/cli/bin/node"] {
            let check = Command::new("lipo")
                .arg("-archs")
                .arg(bundle.join(binary))
                .output()?;
            if !check.status.success() || String::from_utf8(check.stdout)?.trim() != arch {
                return Err(format!("Unexpected architecture for {target} {binary}").into());
            }
        }
        println!(
            "Verified Flowx {} {target} ({} bytes)",
            update.version,
            bytes.len()
        );
    }
    Ok(())
}
