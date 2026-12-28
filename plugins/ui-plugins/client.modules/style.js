import { themePalette } from '@flowx/client-modules/ui'

export const css = `
${themePalette({
  'plugin-updates': ['#c72f43', '#f88891'],
  'plugin-stopped': ['#bcbcbf', '#727682'],
  'plugin-running': ['#419a70', '#61d698'],
  'plugin-pending': ['#ca8421', '#ecb456'],
})}
.fx-modal:has(.fx-plugin-review) { width: min(560px, 94vw); }
.fx-modal:has(.fx-plugin-review) .fx-btn-primary {
  background: var(--fx-ink); color: var(--fx-inverse); border-color: transparent; font-weight: 500;
}
.fx-modal:has(.fx-plugin-review) .fx-btn-primary:hover { background: var(--fx-primary-hover); }
.fx-plugin-update-count {
  display: inline-flex; align-items: center; justify-content: center; flex: none; pointer-events: none;
  min-width: 18px; height: 18px; padding: 0 5px; border-radius: 99px; font-variant-numeric: tabular-nums;
  background: var(--fx-plugin-updates); color: var(--fx-inverse); font-size: 11px; font-weight: 600;
}
.fx-nav-item .fx-plugin-update-count {
  position: absolute; right: 1px; top: 1px; height: 15px; min-width: 15px; padding: 0 4px; font-size: 10px;
}
.fx-plugin-sidebar .fx-plugin-update-count { margin-left: auto; }
.fx-plugin-review { margin-top: 14px; max-height: 54vh; overflow: auto; font-size: 13px; }
.fx-plugin-review article { padding: 14px; margin-top: 10px; border-radius: 12px; background: var(--fx-panel-2); }
.fx-plugin-review h3 { font-size: 15px; margin: 0; }
.fx-plugin-review h4 { margin: 14px 0 6px; font-size: 13px; }
.fx-plugin-review dl { margin: 8px 0 0; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 14px; }
.fx-plugin-review dt, .fx-plugin-review small { color: var(--fx-muted); }
.fx-plugin-review dd { margin: 0; white-space: pre-line; }
.fx-plugin-review small { display: block; margin-top: 10px; font-size: 12px; }
.fx-plugin-sidebar { display: flex; flex-direction: column; height: 100%; padding-bottom: 8px; }
.fx-plugin-toolbar { display: flex; align-items: center; gap: 5px; }
.fx-plugin-toolbar button { font-size: 14px; font-weight: 500; }
.fx-plugin-toolbar .fx-refresh { flex: none; width: 34px; justify-content: center; }
.fx-plugin-sidebar button:disabled { opacity: .55; cursor: default; }
.fx-plugin-search {
  display: flex; align-items: center; gap: 4px; margin: 12px 4px 2px; padding: 0 3px 0 9px;
  border-radius: 9px; background: var(--fx-hover); color: var(--fx-muted);
}
.fx-plugin-search label { display: flex; flex: 1; min-width: 0; align-items: center; gap: 7px; }
.fx-plugin-search input { flex: 1; min-width: 0; background: transparent; border: none; outline: none; height: 32px; color: var(--fx-ink); }
.fx-plugin-search button.fx-plugin-policy:not([hidden]) {
  flex: none; height: 26px; padding: 0 7px; gap: 4px; align-items: center;
  border: none; border-radius: 7px; font-size: 12px; color: inherit; background: transparent;
}
.fx-plugin-policy::after, .fx-plugin-policy span:empty { display: none; }
.fx-plugin-search button.fx-plugin-policy:is(:hover, [aria-expanded="true"], :not([value=""])) {
  color: var(--fx-ink); background: var(--fx-card);
}
.fx-plugin-views { overflow-wrap: anywhere; }
.fx-plugin-list { overflow-y: auto; min-height: 0; padding-bottom: 10px; }
.fx-plugin-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fx-plugin-row { gap: 8px; font-size: 13px; }
.fx-plugin-row svg { color: var(--fx-muted); }
.fx-plugin-row .fx-plugin-official-icon { color: var(--fx-blue); flex: none; margin-right: 4px; }
.fx-plugin-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--fx-plugin-stopped); flex: none; }
.fx-plugin-dot.running { background: var(--fx-plugin-running); }
.fx-plugin-dot.pending { background: var(--fx-plugin-pending); }
.fx-plugin-empty { padding: 4px 9px 8px; color: var(--fx-muted); font-size: 12px; }
.fx-plugins-page { overflow-wrap: anywhere; }
.fx-plugin-install-card, .fx-plugin-impact {
  border: 1px solid var(--fx-border); border-radius: 15px; margin-top: 16px; padding: 20px;
}
.fx-plugin-install-card { display: flex; align-items: flex-start; gap: 14px; }
.fx-plugin-install-card:first-of-type { margin-top: 26px; }
.fx-plugin-install-card > svg { background: var(--fx-panel-2); border-radius: 10px; padding: 9px; width: 38px; height: 38px; flex: none; }
.fx-plugin-install-card-body { min-width: 0; flex: 1; }
.fx-plugin-install-card h2, .fx-plugin-impact h2 { margin: 0; font-size: 16px; }
.fx-plugin-install-card p, .fx-plugin-impact p { font-size: 13px; }
.fx-plugin-install-row, .fx-plugin-actions, .fx-plugin-heading, .fx-plugin-meta {
  display: flex; align-items: center; gap: 9px; flex-wrap: wrap;
}
.fx-plugin-install-row { margin-top: 14px; }
.fx-plugin-install-row + .fx-plugin-install-row { margin-top: 9px; }
.fx-plugin-input {
  flex: 1 1 140px; min-width: 0; height: 36px; padding: 0 11px; font-size: 13px; outline: none;
  border-radius: 9px; background: var(--fx-input); border: 1px solid var(--fx-border);
}
.fx-plugin-input:focus { background: var(--fx-card); }
.fx-plugin-hint, .fx-plugin-installed-dir { color: var(--fx-muted); font-size: 12px; }
.fx-plugin-installed-dir { margin: 22px 2px; }
.fx-plugin-installed-dir code { display: block; margin-top: 4px; color: var(--fx-label); }
.fx-plugin-notice { padding: 12px 14px; background: var(--fx-green-bg); color: var(--fx-green); border-radius: 10px; margin-bottom: 16px; font-size: 13px; }
.fx-plugin-notice.error { background: var(--fx-red-bg); color: var(--fx-red); }
.fx-plugin-notice.info { background: var(--fx-panel-2); color: var(--fx-label); }
.fx-plugin-notice button { margin-left: 10px; }
.fx-plugin-heading { justify-content: space-between; gap: 12px; }
.fx-plugin-heading h1 { min-width: 0; }
.fx-plugin-meta { color: var(--fx-muted); font-size: 12px; margin: 12px 0 18px; }
.fx-plugin-meta span + span:not(.fx-plugin-status) { padding-left: 10px; border-left: 1px solid var(--fx-border); }
.fx-plugin-owner {
  display: flex; gap: 6px; margin: -8px 0 18px; color: var(--fx-muted); font-size: 13px; line-height: 20px;
  white-space: nowrap; overflow-anchor: none;
}
.fx-plugin-owner a { color: var(--fx-blue); text-decoration: none; overflow: hidden; text-overflow: ellipsis; }
.fx-plugin-owner a:hover { text-decoration: underline; }
.fx-plugin-official {
  display: inline-flex; align-items: center; gap: 4px; padding: 0 7px 0 5px; border-radius: 6px;
  font-size: 12px; font-weight: 600; line-height: 20px; white-space: nowrap;
  background: color-mix(in srgb, var(--fx-blue) 10%, transparent);
}
a.fx-plugin-official:hover { background: color-mix(in srgb, var(--fx-blue) 17%, transparent); text-decoration: none; }
.fx-plugin-status { padding: 3px 8px; border-radius: 7px; font-weight: 500; background: var(--fx-panel-2); }
.fx-plugin-status.running { color: var(--fx-green); background: var(--fx-green-bg); }
.fx-plugin-status.pending { color: var(--fx-amber); background: var(--fx-amber-bg); }
.fx-plugin-facts { margin: 0; font-size: 13px; }
.fx-plugin-fact { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 12px; padding: 10px 0; border-top: 1px solid var(--fx-border); }
.fx-plugin-fact dt { color: var(--fx-muted); }
.fx-plugin-fact dd { margin: 0; }
.fx-plugin-fact code { font-family: var(--fx-mono); font-size: 12px; }
.fx-plugin-impact { background: var(--fx-card-2); padding: 16px 18px; }
.fx-plugin-impact .fx-plugin-facts { margin-top: 12px; }
.fx-plugin-impact .fx-plugin-fact:last-child { padding-bottom: 0; }
.fx-plugin-impact p { color: var(--fx-label); }
.fx-plugin-listing { list-style: none; padding: 0; margin: 0; }
.fx-plugin-listing li + li { margin-top: 6px; }
.fx-plugin-listing small { display: block; font-size: 12px; color: var(--fx-muted); margin-top: 2px; }
@container (max-width: 480px) {
  .fx-plugin-install-card { padding: 16px; display: block; }
  .fx-plugin-install-card > svg { float: left; background: none; width: 20px; height: 22px; padding: 0; margin-right: 8px; }
  .fx-plugin-fact { grid-template-columns: minmax(0, 1fr); gap: 3px; }
  .fx-plugin-install-row { gap: 7px; }
}
`
