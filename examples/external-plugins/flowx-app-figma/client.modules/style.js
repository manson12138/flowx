export const css = `
.fx-figma .fg-box { padding:18px; border:1px solid var(--fx-border); border-radius:15px }
.fx-figma .fg-line { display:flex; flex-wrap:wrap; align-items:center; gap:8px }
.fx-figma label { display:block; margin-bottom:7px; font-weight:550 }
.fx-figma :is(input,textarea,select) { border-radius:9px; border:1px solid var(--fx-border-strong); background:var(--fx-input); padding:10px; min-width:0 }
.fx-figma :is(input,textarea,select):focus-visible { outline:2px solid var(--fx-focus) }
.fx-figma input { flex:1; min-width:135px; text-overflow:ellipsis }
.fx-figma textarea { display:block; width:100%; resize:vertical; margin-bottom:12px; line-height:1.6 }
.fx-figma .fg-paste { border-style:dashed; text-align:center; padding:24px 12px; resize:none }
.fx-figma .fg-line + label { margin-top:14px }
.fx-figma .fg-actions { margin-top:14px; justify-content:flex-end }
.fx-figma .fg-actions .fg-note { flex:1; min-width:135px; font-size:12px; color:var(--fx-muted); overflow-wrap:anywhere }
.fx-figma button:disabled { opacity:.5; cursor:default }
.fx-figma .fg-status { padding-top:12px; color:var(--fx-green) }
.fx-figma .fg-warning { color:var(--fx-amber); margin-top:6px; overflow-wrap:anywhere }
.fx-figma [role=alert] { color:var(--fx-red); margin-top:8px }
.fx-figma .fg-heading { margin:22px 0 10px; justify-content:space-between }
.fx-figma .fg-heading h2 { margin:0 }
.fx-figma .fg-result { display:grid; grid-template-columns:minmax(116px, 30%) minmax(0,1fr); gap:18px; align-items:start }
.fx-figma .fg-preview { display:grid; place-items:center; background:var(--fx-tint); border-radius:10px; overflow:hidden; min-height:124px; color:var(--fx-muted) }
.fx-figma .fg-preview img { display:block; width:100%; max-height:260px; object-fit:contain }
.fx-figma .fg-meta { overflow-wrap:anywhere }
.fx-figma .fg-meta strong { font-size:16px }
.fx-figma .fg-meta .fg-line { margin-top:12px }
.fx-figma .fg-meta code { display:block; margin-top:8px; font:12px/1.5 var(--fx-mono); color:var(--fx-muted); user-select:text }

.fx-figma { container-type:inline-size; color:var(--fx-ink); font-size:14px; overflow-wrap:anywhere }
.fx-figma .fg-work { padding:20px clamp(14px,3cqw,38px) 42px; display:grid; gap:19px; grid-template-columns:minmax(0,1fr) }
.fx-figma .fg-stack { display:grid; align-content:start; gap:12px; min-width:0; grid-template-columns:minmax(0,1fr) }
.fx-figma .fg-work :is(h1,h2,p) { margin:0 }
.fx-figma .fg-work h1 { font-size:21px; padding-right:10px }
.fx-figma .fg-work h2 { font-size:16px; font-weight:620 }
.fx-figma .fg-work small { color:var(--fx-muted); font-size:12px; line-height:1.55 }
.fx-figma .fg-spread { justify-content:space-between }
.fx-figma .fg-tabs { display:flex; gap:clamp(8px,3cqw,30px); flex-wrap:wrap; border-bottom:1px solid var(--fx-border) }
.fx-figma .fg-tabs button { padding:6px 2px 12px; border:0; border-bottom:2px solid transparent; background:transparent; color:var(--fx-label) }
.fx-figma .fg-tabs button:hover { color:var(--fx-ink) }
.fx-figma .fg-tabs button[aria-pressed=true],.fx-figma button.fx-btn[aria-pressed=true] { color:var(--fx-blue); border-color:var(--fx-blue); font-weight:600 }
.fx-figma .fg-job { padding:12px 14px; border-radius:12px; background:var(--fx-tint) }
.fx-figma progress { flex:1; min-width:85px; accent-color:var(--fx-blue) }
.fx-figma .fg-work .fg-online { color:var(--fx-green); background:var(--fx-green-bg); border-radius:20px; padding:3px 9px }
.fx-figma .fg-empty { display:grid; justify-items:center; text-align:center; gap:18px; padding:60px 15px; background:var(--fx-card-2); border-radius:15px; border:1px dashed var(--fx-border-strong) }
.fx-figma .fg-layout { display:grid; grid-template-columns:minmax(0,1fr) minmax(226px,25%); gap:20px; align-items:start }
.fx-figma .fg-boards,.fx-figma .fg-media { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(202px,100%),1fr)); gap:14px }
.fx-figma .fg-board { display:flex; gap:10px; flex-direction:column; padding:12px; border-radius:13px; border:1px solid var(--fx-border); background:var(--fx-card) }
.fx-figma .fg-board[data-selected=true],.fx-figma .fg-option:has(:checked),.fx-figma .fg-media label:has(:checked) { border-color:var(--fx-blue); background:color-mix(in srgb,var(--fx-blue) 5%,var(--fx-card)) }
.fx-figma .fg-board .fg-preview { flex:1; padding:10px; gap:8px; min-height:224px; text-align:center; background:var(--fx-card-2) }
.fx-figma .fg-board .fg-preview img { max-width:100%; width:auto; max-height:286px; box-shadow:0 3px 12px var(--fx-shadow-deep) }
.fx-figma .fg-board .fg-line { margin-top:auto; gap:5px }
.fx-figma .fg-work :is(input,textarea,select) { max-width:100%; color:inherit }
.fx-figma .fg-work label:is(.fg-option,.fg-check) { display:flex; gap:9px; align-items:center; margin:0; cursor:pointer }
.fx-figma .fg-option,.fx-figma .fg-media label { padding:12px; background:var(--fx-card); border-radius:11px; border:1px solid var(--fx-border) }
.fx-figma .fg-options { position:sticky; top:14px; padding:16px; border:1px solid var(--fx-border); border-radius:16px; background:var(--fx-card-2) }
.fx-figma .fg-options small { display:block; font-weight:400; margin-top:3px }
.fx-figma .fg-work input:is([type=checkbox],[type=radio]) { flex:none; accent-color:var(--fx-blue); min-width:0; width:16px; height:16px; padding:0; margin:0 }
.fx-figma .fg-work .fx-btn { white-space:normal; justify-content:center; height:auto }
.fx-figma .fg-inspect,.fx-figma .fg-diff { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); align-items:start; gap:20px }
.fx-figma .fg-diff { grid-template-columns:repeat(2,minmax(0,1fr)) }
.fx-figma .fg-inspect-image { max-width:100%; max-height:65vh; margin:auto }
.fx-figma .fg-inspect .fg-stage img { max-height:60vh }
.fx-figma .fg-tree { max-height:65vh; overflow:auto; padding-right:6px }
.fx-figma details { padding:11px 3px; border-bottom:1px solid var(--fx-border) }
.fx-figma summary { cursor:pointer; font-weight:550 }
.fx-figma details[open]>summary { margin-bottom:10px; color:var(--fx-blue) }
.fx-figma pre,.fx-figma code { white-space:pre-wrap; user-select:text; font:12px/1.5 var(--fx-mono); overflow-wrap:anywhere }
.fx-figma pre { background:var(--fx-card-2); padding:10px; margin:5px 0; border-radius:8px }
.fx-figma .fg-fields>div { display:grid; gap:4px; padding:6px; user-select:text }
.fx-figma .fg-swatch { display:flex; gap:8px; align-items:center }
.fx-figma .fg-swatch i { display:inline-block; width:20px; height:20px; border:1px solid var(--fx-border); border-radius:5px }
.fx-figma .fg-media { grid-template-columns:repeat(auto-fill,minmax(min(130px,100%),1fr)) }
.fx-figma .fg-media label { display:grid; gap:7px; font-size:12px; margin:0 }
.fx-figma .fg-media img { width:100%; height:66px; object-fit:contain }
.fx-figma .fg-record { display:flex; flex-wrap:wrap; gap:10px; text-align:left; justify-content:space-between; color:inherit; background:var(--fx-card); padding:16px; border-radius:12px; border:1px solid var(--fx-border) }
.fx-figma .fg-record:hover { background:var(--fx-hover) }
@container (max-width:700px) {
  .fx-figma :is(.fg-layout,.fg-inspect,.fg-result) { grid-template-columns:minmax(0,1fr) }
  .fx-figma .fg-options { position:static }
  .fx-figma .fg-inspect .fg-stage img { max-height:40vh }
  .fx-figma .fg-box { padding:12px }
  .fx-figma .fg-boards { grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr)) }
}
@container (max-width:440px) { .fx-figma .fg-diff { grid-template-columns:minmax(0,1fr) } }
`
export const workspace = `
.fx-apps:has(.fx-figma) { padding:0 }
.fx-apps .fx-settings-inner:has(.fx-figma) { width:100%; max-width:none; padding:0; margin:0 }
.fx-figma .fg-browser { position:relative; min-height:calc(100vh - 64px); isolation:isolate; background:var(--fx-tint) }
.fx-figma .fg-embedded { display:flex; flex-direction:column }
.fx-figma .fg-embedded iframe { width:100%; flex:1; border:0 }
.fx-figma .fg-toolbar { padding:10px 14px; gap:10px; background:var(--fx-card); border-bottom:1px solid var(--fx-border) }
.fx-figma .fg-toolbar strong { font-size:16px }
.fx-figma .fg-toolbar small { color:var(--fx-green) }
.fx-figma .fg-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; min-width:0; color:var(--fx-muted) }
.fx-figma .fg-feedback { display:flex; align-items:center; gap:10px; flex-wrap:wrap; position:absolute; z-index:3; bottom:12px; left:50%; transform:translateX(-50%); width:max-content; max-width:95%; max-height:34%; padding:9px 14px; border:1px solid var(--fx-border); border-radius:12px; background:var(--fx-card); box-shadow:0 6px 24px var(--fx-shadow-deep); overflow:auto }
.fx-figma .fg-stage { display:grid; justify-items:center; align-items:start; width:100%; background:var(--fx-tint) }
.fx-figma .fg-surface { position:relative; width:fit-content; max-width:100%; touch-action:none; overflow:hidden }
.fx-figma .fg-surface, .fx-figma .fg-surface img { -webkit-user-select:none; user-select:none; -webkit-user-drag:none }
.fx-figma .fg-surface:focus-visible { outline:2px solid var(--fx-focus); outline-offset:-2px }
.fx-figma .fg-surface img { width:auto; display:block; max-width:100%; max-height:calc(100vh - 76px); pointer-events:none }
.fx-figma .fg-control { position:absolute; cursor:pointer; border-radius:5px }
.fx-figma .fg-control.fg-field { cursor:text }
.fx-figma .fg-control:hover { outline:1px solid var(--fx-blue) }
.fx-figma .fg-control:active, .fx-figma .fg-surface:focus .fg-focus { outline:2px solid var(--fx-blue); outline-offset:1px }
.fx-figma .fg-border { position:absolute; pointer-events:none; outline:2px solid var(--fx-blue); outline-offset:-2px }
.fx-figma .fg-drag { outline-style:dashed; background:color-mix(in srgb,var(--fx-blue) 14%,transparent) }
.fx-figma .fg-menu { position:absolute; padding:5px; background:var(--fx-card); color:var(--fx-ink); border:1px solid var(--fx-border); box-shadow:0 5px 22px var(--fx-shadow-deep); border-radius:10px }
.fx-figma .fg-menu button { width:100%; text-align:start; padding:10px 16px; border:0; background:transparent; color:inherit; border-radius:6px }
.fx-figma .fg-menu button:enabled:hover { background:var(--fx-blue); color:var(--fx-inverse) }
.fx-figma .fg-stage img { object-fit:contain }
@container (max-width:620px) {
  .fx-figma .fg-toolbar small, .fx-figma .fg-title { display:none }
  .fx-figma .fg-toolbar { gap:6px }
}
.fx-figma .fg-stage select { margin:10px; max-width:90% }
`
