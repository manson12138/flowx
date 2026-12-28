import type { Context } from '@flowx/kernel'
import type { Args, Approve } from '../types.ts'
import { id } from './helpers.ts'

const operations = { check: '检查插件', test: '测试插件', install: '安装插件', reload: '更新插件' }
type Operation = keyof typeof operations
interface PluginDevelopment {
  sourceRoot: string
  hostPlatform: string
  catalog(): { name: string; version: string; description: string; source: string; enabled: boolean;
    active: boolean; hasHostEntry: boolean; hasClient: boolean; hotReloadable: boolean; platforms?: string[]; platformError?: string }[]
  list(): { name: string; source: string; sourceDir: string; dir: string; hostEntry?: string; clientEntry?: string }[]
  run(action: Operation, name: string, node: string | undefined, input: unknown, signal: AbortSignal,
    approve: (detail: string) => Promise<boolean>,
    verify?: { approve(detail: string): Promise<boolean>; expected?: unknown }): Promise<{ ok: boolean }>
}

export const development = (ctx: Context) => ctx.get<PluginDevelopment>('pluginDev')

export function plugins(ctx: Context) {
  const services = ctx.kernel.pluginServices().filter(p => p.name !== 'root')
  const dev = development(ctx)
  const manifests = dev?.catalog() ?? [...new Set(services.map(p => p.name))].map(name => ({
    name, description: '', active: services.some(p => p.name === name && p.state === 'active'), enabled: true,
  }))
  return manifests.map(plugin => {
    const { name, active, enabled } = plugin
    const host = services.filter(p => p.name === name)
    return {
      id: 'plugin:' + name, description: plugin.description, active, enabled,
      ...('platforms' in plugin && plugin.platforms && { platforms: plugin.platforms, platformError: plugin.platformError }),
      read() {
        const external = dev?.list().find(p => p.name === name && ['external', 'installed'].includes(p.source))
        return {
          ...plugin, host: host.map(({ state, requires, provides }) => ({ state, requires, provides })),
          ...external && { sourceDir: external.sourceDir, dir: external.dir,
            hostEntry: external.hostEntry, clientEntry: external.clientEntry },
        }
      },
    }
  })
}

export async function plugin(ctx: Context, op: Operation, args: Args, approve: Approve, signal: AbortSignal) {
  const dev = development(ctx)
  if (!dev) throw new Error('Plugin development is disabled')
  const name = id(args.name, 'name')
  const node = args.node === undefined ? undefined : id(args.node, 'node')
  if ((args.input !== undefined || args.expected !== undefined) && !node) throw new Error('Specify node with input or expected')
  if (node && op !== 'test' && (args.verify !== true || args.input === undefined || args.expected === undefined)) {
    throw new Error('To test a node before publishing, pass verify=true, node, input and expected.')
  }
  if (args.verify !== undefined && typeof args.verify !== 'boolean') throw new Error('verify must be boolean')
  if (op === 'reload' && !dev.list().some(p => p.name === name)) throw new Error('External plugin not found')
  const review = (step: Operation) => async (detail: string) => {
    await approve(operations[step], detail, name + (node ? ' · ' + node : '') +
      '\n插件可访问本机文件和网络，请在 Flowx 核对源码后批准。')
    return true
  }
  const verify = args.verify ? { approve: review('test'), expected: args.expected } : undefined
  const result = await dev.run(op, name, node, args.input, signal, review(op), verify)
  if (op === 'test' && node && result.ok) {
    return { ...result, next: 'Review the output. If publication is authorized and source is unchanged, install or reload with name only. Omit verify to avoid retesting.' }
  }
  return result
}
