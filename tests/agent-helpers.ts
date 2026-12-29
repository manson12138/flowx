import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from './helpers.ts'
import type { TestHost } from './host-helpers.ts'

export function codexOptions(fixture = 'agent-server') {
  const binary = join(makeTempDir('codex-'), 'codex.mjs')
  writeFileSync(binary, readFileSync('tests/fixtures/' + fixture + '.mjs'), { mode: 0o700 })
  return {
    enabledPlugins: ['flowx-server', 'flowx-agent', 'flowx-agent-codex'],
    plugins: { 'flowx-agent-codex': { binary } },
  }
}

export function agentRequest(host: TestHost, path = '', body?: unknown) {
  return host.url('/api/agent' + path, body === undefined ? {} :
    { headers: { 'x-flowx-agent': '1' }, method: 'POST', body })
}

export async function agentJson(host: TestHost, path = '', body?: unknown) {
  const res = await agentRequest(host, path, body)
  const data = await res.json()
  assert.equal(res.status, 200, JSON.stringify(data))
  return data
}
