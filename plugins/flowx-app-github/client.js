export function apply(ctx) {
  ctx.provide('apps.view.github', ({ app, el, button, manage, icon }) => {
    const node = el('div')
    node.append(icon(app.icon), el('h1', '', 'GitHub · ' + app.label), el('p', '', app.description),
      el('p', '', '前往「插件 → 插件市场」上架插件。在「我的投稿」跟踪审核、更新原 PR 或发布新版本。'),
      button('管理连接', '', manage))
    return { node, dispose() {} }
  })
}
