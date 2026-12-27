import { h } from '@flowx/client-modules/ui'

export function renderToast(state) {
  return h('div', {
    class: state.toast ? `fx-toast ${state.toast.kind || ''}` : '',
    'data-toast-slot': '', 'aria-hidden': 'true', text: state.toast?.message || '',
  })
}

// Announce only toast changes, never a poll or a redraw of the same toast.
export function toastAnnouncements() {
  return h('div', { class: 'fx-sr-only', 'data-announcements': '' },
    h('div', { role: 'status', 'aria-atomic': 'true' }),
    h('div', { role: 'alert', 'aria-atomic': 'true' }))
}

export function renderToastOnly(app) {
  const { state } = app
  if (!app.rootEl) return
  const slot = app.rootEl.querySelector('[data-toast-slot]')
  if (slot) {
    slot.className = state.toast ? `fx-toast ${state.toast.kind || ''}` : ''
    slot.textContent = state.toast ? state.toast.message : ''
  }
  const role = state.toast?.kind === 'error' ? 'alert' : 'status'
  for (const region of app.rootEl.querySelectorAll('[data-announcements] > [role]')) {
    const message = region.getAttribute('role') === role ? state.toast?.message || '' : ''
    if (region.textContent !== message) region.textContent = message
  }
}

export function showToast(app, message, kind = '') {
  const { state } = app
  state.toast = { message, kind }
  renderToastOnly(app)
  if (app.toastTimer !== null) window.clearTimeout(app.toastTimer)
  app.toastTimer = window.setTimeout(() => {
    app.toastTimer = null
    state.toast = null
    renderToastOnly(app)
  }, kind === 'error' ? 6000 : 3200)
}
