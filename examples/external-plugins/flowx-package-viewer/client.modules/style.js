export const styles = `
.pv-page {
  flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column;
  container: packages / inline-size; background: var(--fx-bg); color: var(--fx-ink);
}
.pv-page [hidden] { display: none }
.pv-brew { --pv-color: var(--fx-blue) }
.pv-cargo { --pv-color: var(--fx-purple) }
.pv-npm { --pv-color: var(--fx-red) }
.pv-pnpm { --pv-color: var(--fx-ink) }
.pv-uv { --pv-color: var(--fx-green) }
.pv-badge {
  display: inline-grid; place-items: center; flex: none; width: 34px; aspect-ratio: 1;
  color: var(--fx-inverse); font: 800 12px/1 var(--fx-sans); letter-spacing: -.025em;
  background: var(--pv-color); border-radius: 9px;
}
.pv-side { display: flex; flex-direction: column; height: 100%; padding: 0 3px; font-variant-numeric: tabular-nums }
.pv-side .fx-side-heading { margin-top: 6px; font-weight: 600; letter-spacing: .04em }
.pv-side nav { min-height: 0; overflow: auto; overscroll-behavior: contain }
.pv-side .fx-side-row { min-height: 40px; gap: 9px }
.pv-side .pv-badge { width: 22px; font-size: 9px; border-radius: 6px }
.pv-badge.pv-all { background: var(--fx-hover); color: var(--fx-label) }
.pv-all svg { fill: currentColor; stroke-width: 1; width: 14px }
.pv-badge.pv-updates,.pv-side strong,.pv-page .pv-latest,.pv-list h2 strong {
  background: color-mix(in srgb, var(--fx-blue) 10%, transparent); color: var(--fx-blue);
}
.pv-side b { font-weight: 520 }
.pv-side [aria-current] b { font-weight: 650 }
.pv-side small { margin-right: auto; color: var(--fx-muted); font: 10.5px var(--fx-mono) }
.pv-side strong,.pv-list h2 strong { padding: 1px 6px; font-size: 11px; border-radius: 5px; letter-spacing: 0 }
.pv-side strong:empty,.pv-list h2 strong:empty,.pv-line code:empty,.pv-detail p:empty { display: none }
.pv-side .pv-count { color: var(--fx-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.pv-side .pv-dim { color: var(--fx-muted) }
.pv-dim .pv-badge { opacity: .55 }
.pv-side footer {
  margin-top: auto; border-top: 1px solid var(--fx-border); padding: 12px 9px 14px;
  color: var(--fx-muted); font-size: 12px; line-height: 1.85;
}
.pv-side i,.pv-list i { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--pv-color) }
.pv-side i { margin: 0 7px 1px 0; background: var(--fx-green) }
.pv-page header,.pv-tools,.pv-search,.pv-line,.pv-info,.pv-meta,.pv-list h2,.pv-row {
  display: flex; align-items: center; gap: 9px; min-width: 0;
}
.pv-page header { flex: none; padding: 16px 22px; border-bottom: 1px solid var(--fx-border); gap: 16px }
.pv-title { min-width: 0; flex: 1 }
.pv-page h1 { font-size: 19px; line-height: 1.35; font-weight: 680; margin: 0 0 3px }
.pv-meta { color: var(--fx-muted); font-size: 12px; line-height: 19px }
.pv-meta > span { min-width: 0 }
.pv-meta > span:first-child { flex-shrink: 0; max-width: 100% }
.pv-report,.pv-self,.pv-jump,.pv-close,.pv-row {
  background: none; color: inherit; border: 0; padding: 0; text-align: left;
}
.pv-report,.pv-clip { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
.pv-report { max-width: 100%; vertical-align: top; color: var(--fx-green) }
.pv-report.pv-problem { color: var(--fx-red) }
.pv-report:disabled { color: var(--fx-muted); cursor: default }
.pv-tools { gap: 8px }
.pv-page .fx-btn { min-height: 34px; padding: 6px 12px; justify-content: center; text-decoration: none }
.pv-page .fx-btn-primary,.fx-modal:has(.pv-confirm) .fx-btn-primary {
  background: var(--fx-ink); color: var(--fx-inverse); border-color: transparent; font-weight: 550;
}
.pv-page .fx-btn-primary:enabled:hover,.fx-modal:has(.pv-confirm) .fx-btn-primary:hover { background: var(--fx-primary-hover); border-color: transparent }
.pv-page .pv-refresh { min-width: 34px; padding-inline: 7px }
.pv-search { width: clamp(156px, 23cqi, 320px); background: var(--fx-input); border: 1px solid var(--fx-border-strong); padding: 0 10px; border-radius: 9px; color: var(--fx-muted); gap: 6px }
.pv-search svg { flex: none }
.pv-search input { flex: 1; min-width: 0; width: 100%; padding: 0; height: 32px; background: transparent; border: 0; color: var(--fx-ink) }
.pv-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto }
.pv-list,.pv-detail,.pv-confirm { overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable }
.pv-list { padding: 9px 12px 22px; container: package-list / inline-size }
.pv-list section + section { margin-top: 8px }
.pv-list h2 { margin: 0; min-height: 38px; padding: 0 11px; font-size: 12px; letter-spacing: .07em; text-transform: uppercase; color: var(--fx-muted) }
.pv-list h2 span { font-weight: 500; letter-spacing: 0 }
.pv-rule { flex: 1; height: 1px; background: var(--fx-border) }
.pv-side small.pv-new { color: var(--fx-blue); font-weight: 650 }
.pv-self {
  display: flex; align-items: center; gap: 6px; padding: 5px 9px; min-height: 29px;
  border-radius: 7px; color: var(--fx-blue); background: color-mix(in srgb, var(--fx-blue) 10%, transparent);
  font-size: 12px; letter-spacing: 0; line-height: 1.4; min-width: 0;
}
.pv-list .pv-self span { font-weight: 600; flex: none }
.pv-self svg { width: 14px; flex: none }
.pv-self code { font: 550 11.5px var(--fx-mono); overflow-wrap: anywhere }
.pv-self:enabled:hover { background: color-mix(in srgb, var(--fx-blue) 17%, transparent) }
.pv-self:disabled { opacity: .6; cursor: default }
.pv-jump:hover,.pv-report:enabled:hover { text-decoration: underline }
.pv-list ul { position: relative; contain: layout style; margin: 0; list-style: none; padding: 0 }
.pv-list li { position: absolute; inset-inline: 0; height: var(--pv-row-height) }
.pv-row { width: 100%; height: 100%; gap: 12px; padding: 9px 11px; border-radius: 10px }
.pv-row:hover,.pv-close:hover { background: var(--fx-hover) }
.pv-row[aria-pressed="true"] { background: var(--fx-tint) }
.pv-copy { display: block; flex: 1; min-width: 0 }
.pv-line { gap: 7px; height: 22px }
.pv-line b { font-size: 15px; font-weight: 630; min-width: 0 }
.pv-line code { padding: 1px 6px; border-radius: 5px; font: 550 11.5px/1.45 var(--fx-mono); color: var(--fx-label); background: var(--fx-hover); max-width: 32%; flex: none }
.pv-line .pv-latest { font-weight: 700 }
.pv-desc { display: block; font-size: 13px; line-height: 20px; color: var(--fx-muted) }
.pv-kind { font-size: 11px; letter-spacing: .055em; text-transform: uppercase; font-weight: 600; color: var(--fx-muted) }
.pv-empty { color: var(--fx-muted); text-align: center; padding: 48px 15px; overflow-wrap: anywhere }
.pv-detail {
  width: clamp(300px, 35cqi, 410px); background: var(--fx-paper); border-left: 1px solid var(--fx-border);
  padding: 23px 21px; overflow-wrap: anywhere; font-size: 13px;
}
.pv-info { gap: 12px }
.pv-info > div { min-width: 0; flex: 1 }
.pv-info h2 { margin: 0 0 2px; font-size: 18px; line-height: 1.3; font-weight: 670 }
.pv-info div span,.pv-detail p,.pv-note { color: var(--fx-muted) }
.pv-info .pv-badge { width: 46px; font-size: 15px; border-radius: 12px }
.pv-close { flex: none; display: grid; place-items: center; width: 30px; height: 30px; margin: -4px -6px 0 0; align-self: flex-start; border-radius: 7px; color: var(--fx-muted) }
.pv-upgrade { margin-top: 19px; padding: 12px; background: color-mix(in srgb, var(--fx-blue) 10%, transparent); border: 1px solid color-mix(in srgb, var(--fx-blue) 26%, transparent); border-radius: 11px }
.pv-upgrade strong { color: var(--fx-blue); font-size: 12px; letter-spacing: .03em }
.pv-upgrade div { margin: 6px 0 10px; font: 14px/1.5 var(--fx-mono) }
.pv-upgrade code { color: var(--fx-label) }
.pv-upgrade button { width: 100% }
.pv-detail p,.pv-note { margin: 18px 0 0; line-height: 1.65 }
.pv-note { font-size: 12px }
.pv-detail dl { margin: 20px 0 23px; line-height: 1.6 }
.pv-detail dt { font-size: 12px; font-weight: 600; color: var(--fx-muted); margin: 15px 0 2px }
.pv-detail dd { margin: 0 }
.pv-detail code,.pv-confirm { font-family: var(--fx-mono) }
.pv-detail dd code { font-size: 12px; user-select: text; -webkit-user-select: text }
.pv-detail .fx-btn-sm { display: flex; margin-top: 7px; padding: 4px 9px; min-height: 27px }
.pv-actions { display: grid; gap: 10px }
.pv-jump { min-height: 25px; font-weight: 550 }
.pv-confirm { display: block; white-space: pre-wrap; background: var(--fx-panel-2); border-radius: 8px; padding: 10px; margin: 12px 0 0; font-size: 12px; line-height: 1.8; max-height: 40dvh }
@container package-list (max-width: 540px) {
  .pv-list h2:has(.pv-self:not([hidden])) { flex-wrap: wrap; padding-block: 9px; gap: 7px }
  .pv-self { flex: 1 0 100%; justify-content: center }
}
@container package-list (max-width: 470px) {
  .pv-kind { display: none }
  .pv-row { gap: 9px; padding-inline: 8px }
  .pv-line { gap: 5px }
  .pv-line b { font-size: 14px }
  .pv-line code { font-size: 11px; padding-inline: 4px }
}
@container packages (max-width: 750px) {
  .pv-page header { flex-direction: column; align-items: stretch; padding: 12px 15px; gap: 10px }
  .pv-title { display: flex; align-items: center; gap: 12px }
  .pv-page h1 { font-size: 17px; margin: 0; flex: none }
  .pv-search { flex: 1 }
  .pv-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) }
  .pv-list,.pv-detail { grid-area: 1 / 1 }
  .pv-detail { width: 100%; border: 0; padding: 18px; background: var(--fx-bg) }
  .pv-body:not([data-open]) .pv-detail { display: none }
  .pv-body:not([data-open]) .pv-row[aria-pressed="true"] { background: transparent }
  .pv-body[data-open] .pv-list { visibility: hidden }
}
@container packages (max-width: 930px) {
  .pv-meta:has(button:not(:empty)) .pv-clip { display: none }
}
@container packages (max-width: 480px) {
  .pv-page header { padding: 11px 12px; gap: 9px }
  .pv-tools,.pv-meta { gap: 5px }
  .pv-tools .fx-btn { padding-inline: 7px; font-size: 12px }
  .pv-search { padding-inline: 7px; gap: 4px }
  .pv-search svg { display: none }
  .pv-list { padding-inline: 6px }
}
@media (pointer: coarse) {
  .pv-page .fx-btn,.pv-close,.pv-self,.pv-jump { min-height: 40px }
}
`
