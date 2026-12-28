export const inject = ['slots', 'shell']

export function apply(ctx) {
  ctx.shell.registerPage({ id: 'my-note', label: 'Note', icon: '✎', order: 20, cache: 'default' }, ({ page }) => {
    const node = document.createElement('section')
    const text = document.createElement('textarea')
    text.setAttribute('aria-label', 'Note text')
    const save = document.createElement('button')
    save.textContent = 'Save'
    text.disabled = save.disabled = true
    node.append(text, save)
    ctx.storage.get('note').then(value => {
      text.value = value ?? ''
      text.disabled = save.disabled = false
    }).catch(() => { save.textContent = 'Load failed' })
    save.onclick = async () => {
      const release = page.pin()
      save.disabled = true
      try { await ctx.storage.set('note', text.value); save.textContent = 'Saved' }
      catch { save.textContent = 'Save failed. Try again.' }
      finally { save.disabled = false; release() }
    }
    return node
  })
}
