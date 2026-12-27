import type { AgentChannel, Item } from './provider.ts'
import type { Turn } from './store.ts'

// Only fixed labels and counts leave the host. Even plan titles and tool
// summaries can contain private project data or user-supplied instructions.
const operations = new Map([
  ['action:workflow.get', '读取工作流'], ['action:workflow.validate', '校验工作流'],
  ['action:workflow.create', '创建工作流'], ['action:workflow.update', '更新工作流'],
  ['action:workflow.delete', '删除工作流'], ['action:workflow.triggers', '设置自动触发'],
  ['action:run.start', '启动工作流'], ['action:run.inspect', '检查运行结果'],
  ['action:run.cancel', '停止工作流'], ['action:run.resume', '恢复工作流'], ['action:run.retry', '重试工作流'],
  ['action:run.recent', '查询运行记录'], ['action:plugin.check', '检查插件'],
  ['action:plugin.test', '测试插件'], ['action:plugin.install', '安装插件'],
  ['action:plugin.reload', '更新插件'], ['action:marketplace.requestInstall', '处理市场插件安装'],
])

function activity({ tool, action }: Item) {
  const name = tool?.name.replace(/^flowx_runtime · /, '')
  if (name === 'flowx_call') return operations.get(tool?.input ?? '') ?? '执行 Flowx 操作'
  if (name === 'flowx_search') return '搜索 Flowx 能力'
  if (name === 'flowx_read') {
    if (tool?.input === 'skill:workflow-development') return '查阅工作流开发指南'
    if (tool?.input === 'skill:plugin-development') return '查阅插件开发规范'
    if (tool?.input?.startsWith('node:')) return '核对节点参数'
    if (tool?.input?.startsWith('trigger:')) return '核对触发条件'
    return '查阅 Flowx 资料'
  }
  switch (action?.type) {
    case 'command': return '运行命令'
    case 'read': return '阅读文件'
    case 'list': case 'search': return '查找项目资料'
    case 'edit': return '修改文件'
    case 'web': return '搜索网页'
    case 'image': return '查看图片'
    default: return '调用工具'
  }
}

function describe(items: Item[]) {
  const plan = items.findLast(i => i.type === 'plan')?.plan
  const actions = items.filter(i => i.type === 'activity')
  const completed = actions.filter(i => i.status === 'completed').length
  const current = actions.findLast(i => i.status === 'inProgress')
  const last = actions.at(-1)
  const parts: string[] = []
  if (plan && Number.isSafeInteger(plan.total) && Number.isSafeInteger(plan.completed) &&
      plan.total > 0 && plan.completed >= 0 && plan.completed <= plan.total) {
    parts.push(`计划已完成 ${plan.completed}/${plan.total} 步`)
  } else if (completed) parts.push(`已完成 ${completed} 项操作`)
  if (current) parts.push('正在' + activity(current))
  else if (items.at(-1)?.phase === 'final_answer') parts.push('正在整理最终回复')
  else if (last?.status === 'completed') parts.push('最近一步是' + activity(last))
  else if (last?.status === 'failed') parts.push('上一步未成功，正在继续处理')
  else if (!plan && items.at(-1)?.type === 'plan') parts.push('正在制定计划')
  else if (!items.length) parts.push('已收到请求，正在等待 Agent 响应')
  else parts.push('正在处理你的请求')
  return parts.join('，') + '。'
}

// One reporter per turn. Sample the latest items instead of sending deltas.
export function channelProgress(send: AgentChannel['send']) {
  let current: Turn | undefined
  let timer: NodeJS.Timeout | undefined
  let delivery: AbortController | undefined
  let paused = false
  let previous = ''

  function clear() {
    clearTimeout(timer)
    delivery?.abort()
    delivery = undefined
  }
  async function report() {
    if (!current) return
    const text = describe(current.items)
    if (text !== previous) {
      previous = text
      const controller = delivery = new AbortController()
      try {
        await send('进度 · ' + text, controller.signal)
      } catch {
        // Best effort. Never retry an unconfirmed delivery or fail the turn.
      }
      if (controller.signal.aborted) return
      delivery = undefined
    }
    timer = setTimeout(report, 30_000)
  }
  return {
    start(turn: Turn) {
      current = turn
      timer = setTimeout(report, 10_000)
    },
    waiting(value: boolean) {
      if (!current || paused === value) return
      paused = value
      clear()
      previous = ''
      if (!value) timer = setTimeout(report, 10_000)
    },
    stop() {
      current = undefined
      clear()
    },
  }
}
