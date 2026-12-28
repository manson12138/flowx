import type { Context } from '@flowx/kernel'
import { catalog, type Extension } from './catalog.ts'
import { session } from './tools.ts'
import type { DiscoveryService, SessionOptions } from './types.ts'
export type * from './types.ts'

export const inject: string[] = []

export function apply(ctx: Context) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  const extensions = new Map<string, Extension>()
  ctx.provide<DiscoveryService>('discovery', {
    register(resource) {
      const caller = ctx.kernel.applyingFiber('ctx.discovery.register')
      if (!/^[a-zA-Z][\w.-]*$/.test(resource.name) || !resource.description?.trim()) throw new Error('Invalid capability name or description')
      const op = resource.operation
      if (op && (typeof op.input?.safeParse !== 'function' || typeof op.input.toJSONSchema !== 'function' ||
          typeof op.execute !== 'function')) throw new Error('Action requires an input schema and execute')
      const key = caller.name + '/' + resource.name
      if (extensions.has(key)) throw new Error('Duplicate capability ' + key)
      return caller.ctx.effect(() => {
        const owner = new AbortController()
        extensions.set(key, { ...resource, owner: caller.name, signal: owner.signal })
        return () => { extensions.delete(key); owner.abort() }
      })
    },
    session(options) {
      const signal = AbortSignal.any([lifetime.signal, options.signal])
      // The marketplace also uses this callback with its own cancellation signal.
      const approve: SessionOptions['approve'] = options.approval === 'full-access'
        ? async (_title, _detail, active) => !signal.aborted && !active.aborted
        : options.approve
      const policy = { ...options, signal, approve }
      return session(ctx, catalog(ctx, extensions, policy), policy)
    },
  })
}
