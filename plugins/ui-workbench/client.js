import { createWorkbench } from './client.modules/workbench.js'

export const inject = ['slots']

export function apply(ctx) {
  const workbench = createWorkbench(ctx)
  ctx.effect(() => workbench.dispose)
  ctx.slots.register('main', props => ({
    node: workbench.mount(props),
    activate({ initial, target }) {
      if (!initial) workbench.resume(target)
    },
  }))
}
