export const inject = ['slots', 'shell']
export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-greeting', label: 'Greeting', icon: '✦', order: 20, cache: 'default' }, () => {
    const node = document.createElement('section')
    const controller = new AbortController()
    fetch('/api/my-greeting', { signal: controller.signal }).then(r => r.json())
      .then(data => { node.textContent = data.message }).catch(() => { node.textContent = 'Load failed' })
    return { node, dispose: () => controller.abort() }
  })
}
