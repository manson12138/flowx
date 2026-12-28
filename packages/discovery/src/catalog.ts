import { blockedToolCommand } from '@flowx/sdk/commands'
import type { Context } from '@flowx/kernel'
import type { Args, Contribution, SessionOptions } from './types.ts'
import { marketInstall, type Listings } from './providers/marketplace.ts'
import { actions, type Action } from './actions.ts'
import { plugins } from './providers/plugins.ts'
import { nodes, workflowSchemas } from './providers/nodes.ts'
import { guides } from './skills.ts'
import { readMetadata } from './privacy.ts'
import { fields, id } from './providers/helpers.ts'

interface Resource {
  id: string
  description: string
  read(): unknown
}

export interface Extension extends Contribution {
  owner: string
  signal: AbortSignal
}

export const kinds = ['skill', 'action', 'plugin', 'node', 'trigger', 'template', 'reference', 'capability']
export function catalog(ctx: Context, extensions: Map<string, Extension>, options: SessionOptions) {
  const manage = options.scope === 'manage'
  const listings: Listings | undefined = manage && ctx.marketplaceSearch && ctx.marketplaceRequestInstall ? new Map() : undefined
  function operations() {
    const guardCommands = options.approval === 'full-access'
    const list = actions(ctx, manage, guardCommands)
    if (listings && ctx.marketplaceRequestInstall && ctx.marketplaceSearch) list.push(marketInstall(ctx, listings, options))
    if (manage) for (const [key, entry] of extensions) {
      const { operation, description, signal } = entry
      if (!operation) continue
      list.push({
        id: 'action:' + key, group: 'extension', description, write: true, get inputSchema() { return operation.input.toJSONSchema({ io: 'input' }) },
        async execute(args, approve, request) {
          const parsed = operation.input.safeParse(args)
          if (!parsed.success) throw new Error('Invalid arguments. Check the action inputSchema.')
          const input = structuredClone(parsed.data)
          if (guardCommands && blockedToolCommand(input)) {
            throw new Error('Flowx blocked a high-risk command.')
          }
          await approve('调用插件操作 ' + key, JSON.stringify(input))
          const live = AbortSignal.any([signal, request])
          live.throwIfAborted()
          let output
          try { output = await operation.execute(input, live) }
          catch { throw new Error('Action failed. Check the plugin locally.') }
          live.throwIfAborted()
          return output
        },
      })
    }
    return list
  }
  function describe(action: Action) {
    const { id, description, write } = action
    return { id, description, write, read: () => ({ inputSchema: action.inputSchema }) }
  }
  function collect(kind?: string) {
    const rows: Resource[] = []
    if (!kind || ['skill', 'template', 'reference'].includes(kind)) rows.push(...guides(ctx))
    if (!kind || kind === 'action') rows.push(...operations().map(describe))
    if (!kind || kind === 'node' || kind === 'trigger') rows.push(...nodes(ctx))
    if (!kind || kind === 'trigger') {
      for (const { name, title, plugin } of ctx.triggers?.list() ?? []) {
        rows.push({ id: 'trigger:external/' + name, description: title ?? name, read: () => ({ plugin, canvas: false }) })
      }
    }
    if (!kind || kind === 'plugin') rows.push(...plugins(ctx))
    if (!kind || kind === 'capability') {
      for (const [key, entry] of extensions) {
        rows.push({ id: 'capability:' + key, description: entry.description,
          read: () => ({ owner: entry.owner, documentation: entry.documentation,
            action: manage && entry.operation ? 'action:' + key : undefined }) })
      }
    }
    return rows.filter(item => !kind || item.id.startsWith(kind + ':'))
  }
  function resources(kind?: string) {
    return readMetadata(() => collect(kind))
  }
  function read(key: string, args: Args): Args {
    const plugin = key === 'skill:plugin-development'
    const workflow = key === 'skill:workflow-development'
    if (plugin) fields(args, 'name', 'type', 'node')
    else if (workflow) fields(args, 'name', 'nodes')
    else fields(args)
    const item = resources(key.split(':', 1)[0]).find(r => r.id === key)
    if (!item) throw new Error('Missing or inaccessible resource. Use flowx_search for current IDs.')
    const { read, ...meta } = item
    const result: Args = { ...meta, ...readMetadata(read) as Args }
    // Return compact signatures with the requested guide, without registering extra tools.
    if (workflow || plugin) {
      result.operations = operations().filter(a => workflow
        ? a.group === 'workflow' || a.group === 'run' : a.id.startsWith('action:plugin.'))
        .map(({ id, inputSchema }) => {
          const required = inputSchema.required as string[]
          const args = Object.keys(inputSchema.properties as Args).map(k => required.includes(k) ? k : k + '?')
          return id + '(' + args.join(',') + ')'
        })
      if (workflow) {
        const available = readMetadata(() => nodes(ctx)).filter(n => n.available)
        result.available = available.slice(0, 50).map(n => n.id)
        result.total = available.length
        if (args.name !== undefined && ctx.definitions) {
          const name = id(args.name, 'name')
          const record = readMetadata(() => ctx.definitions.get(name))
          result.existing = record ? { id: record.id, revision: record.revision } : null
        }
        if (args.nodes !== undefined) result.schemas = workflowSchemas(available, args.nodes)
      } else {
        if (args.node !== undefined) {
          const name = id(args.node, 'node')
          const entry = readMetadata(() => ctx.nodes?.entry(name))
          result.existingNode = entry ? { name, plugin: entry.plugin, available: !entry.unavailable } : null
        }
        if (args.name !== undefined) {
          const name = id(args.name, 'name')
          const existing = resources('plugin').find(p => p.id === 'plugin:' + name)
          result.existing = existing ? readMetadata(existing.read) : null
        }
        if (args.type !== undefined) {
          const type = id(args.type, 'type')
          const template = resources('template').find(t => t.id === 'template:' + type + '-plugin')
          if (!template) throw new Error('Use type page, node or mixed')
          Object.assign(result, readMetadata(template.read))
        }
      }
    }
    return result
  }
  return { operations, resources, read, listings }
}
