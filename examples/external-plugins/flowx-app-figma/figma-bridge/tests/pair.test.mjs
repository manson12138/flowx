import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const fixture = name => readFile(new URL('../' + name, import.meta.url), 'utf8')
const manifest = JSON.parse(await fixture('manifest.json'))
const html = await fixture(manifest.ui)
const script = html.match(/<script>([\s\S]+?)<\/script>/)?.[1]
assert.ok(script)

// Figma 在插件脚本与表单之间转发消息，回包的来源窗口可能不同于 parent。
// 用两个独立上下文执行实际入口，网络只连接测试替身。
async function pairing() {
  const node = { id:'3:4', name:'Example', type:'FRAME', width:100, height:100 }
  const figma = {
    showUI() {}, on() {}, root:{ name:'Demo' }, currentPage:{ id:'1:2', name:'Page', selection:[node] },
    async getNodeByIdAsync(id) { return id === node.id ? node : null },
    ui:{ postMessage:reply => replies.push(reply) },
  }
  const sent = [], replies = [], requests = []
  const button = {}, input = { value:node.id + '/' + 'a'.repeat(24) }
  const form = { style:{}, querySelector:() => button }
  const status = {}, window = {}
  let timeout, sync
  runInNewContext(await fixture(manifest.main), { figma, __html__:html,
    setTimeout(fn) { sync = fn }, clearTimeout() { sync = undefined } })
  runInNewContext(script, {
    window, crypto, document:{ querySelector:key => key === 'form' ? form : key === 'input' ? input : status },
    parent:{ postMessage:entry => sent.push(entry.pluginMessage) },
    setTimeout(fn) { timeout = fn }, clearTimeout() { timeout = undefined },
    async fetch(url, options) {
      assert.ok(manifest.networkAccess.devAllowedDomains.includes(new URL(url).origin))
      const data = JSON.parse(options.body)
      requests.push(data)
      if (data.type === 'poll') return new Promise(() => {})
      return { ok:true, json:async () => ({}) }
    },
  })
  const deliver = pluginMessage => window.onmessage({ source:{}, data:{ pluginMessage } })
  form.onsubmit({ preventDefault() {} })
  assert.equal(sent[0].type, 'pair')
  assert.equal(sent[0].code, undefined)
  await figma.ui.onmessage(sent[0])
  assert.equal(replies[0].type, 'verified')
  return { button, input, form, replies, sent, requests, deliver, figma, expire:() => timeout(), sync:() => sync() }
}

test('配对只接受本次消息，连接后同步选区且不向编辑器发送配对码', async () => {
  const env = await pairing()
  const verified = env.replies[0]
  await env.deliver({ ...verified, channel:'stale' })
  assert.equal(env.requests.length, 0)
  void env.deliver(verified)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.input.value, '')
  assert.equal(env.form.style.display, 'none')
  assert.equal(env.sent[1].type, 'connected')
  await env.figma.ui.onmessage(env.sent[1])
  env.sync()
  await env.deliver(env.replies[1])
  assert.deepEqual(env.requests.map(item => item.type), ['join','poll','selection'])
  assert.equal(env.requests[2].total, 1)
})

test('超时恢复配对按钮，迟到的编辑器确认不会再发起连接', async () => {
  const env = await pairing()
  assert.equal(env.button.disabled, true)
  env.expire()
  await env.deliver(env.replies[0])
  assert.equal(env.button.disabled, false)
  assert.equal(env.requests.length, 0)
})
