import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { device, type GitHub } from '../packages/app-github/src/index.ts'
import { defaultRepository } from '../packages/marketplace/src/catalog.ts'
import { indexPath, review, type Submission } from '../packages/marketplace/src/github.ts'
import { blobId, inspectFiles, publication, readSource } from '../packages/marketplace/src/publication.ts'
import { checkSubmission } from '../scripts/check-marketplace.ts'
import { BASE_ENABLED, hostFor } from './host-helpers.ts'
import { makeTempDir, sleep, waitFor } from './helpers.ts'

const github = '/api/apps/github/'
const base = '/api/marketplace/submissions'
const post = { method: 'POST', headers: { 'x-flowx-apps': '1' } }
const manifest = { version: '1.0.0', name: 'demo', entry: './index.mjs' }
const fields = { title: '测试', description: '简介', types: ['页面'], notes: '首次发布', image: '' }
const auth = { access_token: 'private-access', refresh_token: 'private-refresh', expires_in: 28800, scope: 'public_repo' }
const repo = '/repos/wwog/flowx'

function fixture() {
  const dir = makeTempDir('submission-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim()
  git('init', '-q', '-b', 'main')
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Flowx', '-c', 'user.email=test@example.com', 'commit', '-qm', 'market')
    return git('rev-parse', 'HEAD')
  }
  mkdirSync(join(dir, defaultRepository.dir), { recursive: true })
  mkdirSync(join(dir, 'plugins'))
  writeFileSync(join(dir, indexPath), '')
  const sha = commit()
  return { dir, sha, commit }
}

function mockProvider(t: TestContext, rest: (path: string, method: string, body: any) => Response, account = { id: 123, login: 'author' }) {
  const local = fetch
  t.mock.method(globalThis, 'fetch', (path: string, init: RequestInit = {}) => {
    if (path.startsWith('http://127.0.0.1')) return local(path, init)
    const target = new URL(path)
    assert.equal(init.redirect, 'error')
    if (target.origin === 'https://github.com') {
      const params = init.body as URLSearchParams
      assert.equal(params.get('client_id'), device.clientId)
      assert.equal(params.has('client_secret'), false)
      if (target.pathname === '/login/device/code') {
        assert.equal(params.get('scope'), 'public_repo')
        return Response.json({ user_code: '1234-ABCD', device_code: 'private-device', interval: 1,
          verification_uri: 'https://github.com/login/device', expires_in: 90 })
      }
      assert.equal(target.pathname, '/login/oauth/access_token')
      return Response.json(auth)
    }
    assert.equal(target.origin, 'https://api.github.com')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer private-access')
    if (target.pathname === '/user') return Response.json(account)
    return rest(target.pathname, init.method || 'GET', init.body && JSON.parse(String(init.body)))
  })
}

test('desktop device login opens the verified GitHub URL once and handles launch failures', async t => {
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-github'] })
  mockProvider(t, () => { throw new Error('unexpected GitHub API call') })
  const launches: string[] = []
  t.mock.method(childProcess, 'execFile', (_file: string, args: string[], _options: unknown, done: (err?: Error) => void) => {
    launches.push(args.at(-1)!)
    done(launches.length === 1 ? new Error('browser failed') : undefined)
  })
  const connect = () => h.url(github + 'connect', { ...post, body: { openBrowser: true, url: 'https://ignored.invalid' } })
  assert.equal((await connect()).status, 503)
  const { ticket, userCode, url } = await (await connect()).json()
  assert.equal(userCode, '1234-ABCD')
  assert.equal(url, undefined)
  assert.deepEqual(launches, Array(2).fill('https://github.com/login/device'))
  const result = await h.url(github + 'authorization', { ...post, body: { ticket, cancel: true } })
  assert.equal((await result.json()).status, 'cancelled')
})

test('device OAuth, immutable preview, interrupted PR, revisions, reviews, merge and subsequent upgrade', async t => {
  const repository = fixture()
  const original = defaultRepository.url
  defaultRepository.url = pathToFileURL(repository.dir).href
  t.after(() => { defaultRepository.url = original })
  const h = await hostFor(t, { enabledPlugins: [...BASE_ENABLED, 'flowx-apps', 'flowx-app-github', 'flowx-marketplace'] })
  const source = join(h.dataDir, 'plugin-dev/demo')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(source, 'index.mjs'), 'throw new Error("must not execute")')
  let forked = false, head = '', branch = '', tree = '', count = 0, creates = 0
  let merged = false, changes = false, conflict = false, lost = true
  let files: any[] = []
  const account = { id: 123, login: 'author' }
  let published: any[] = []
  let index = Buffer.from('')
  const pull = () => ({ number: 8 + creates, user: { id: 123 }, head: { ref: branch, sha: head, repo: { owner: { id: 123 } } },
    state: merged ? 'closed' : 'open', merged, mergeable: !conflict, base: { repo: { full_name: 'wwog/flowx' }, ref: 'main' } })
  const missing = () => new Response('', { status: 404 })
  const writes: string[] = []
  mockProvider(t, (path, method, body) => {
    if (method !== 'GET') writes.push(path)
    const ok = Response.json.bind(Response)
    if (path === repo + '/git/ref/heads/main') return ok({ object: { sha: 'base' } })
    if (path === repo + '/commits/main') return ok({ sha: 'base', commit: { tree: { sha: 'root' } } })
    if (path === repo + '/git/trees/root') return ok({ sha: 'root', tree: [
      { path: indexPath, mode: '100644', sha: blobId(index), size: index.length },
      ...published.map(f => ({ ...f, sha: blobId(Buffer.from(f.content)), size: Buffer.byteLength(f.content) })),
    ] })
    if (path === repo + '/git/blobs/' + blobId(index)) return ok({ content: index.toString('base64') })
    const original = published.find(f => path === repo + '/git/blobs/' + blobId(Buffer.from(f.content)))
    if (original) return ok({ content: Buffer.from(original.content).toString('base64') })
    if (path === repo + '/pulls' && method === 'GET') return ok(creates && branch ? [pull()] : [])
    if (path === repo + '/forks') { forked = true; return ok({ owner: { id: 123 }, name: 'flowx' }) }
    const own = '/repos/author/flowx'
    if (path === own) return forked ? ok({ owner: { id: 123 }, parent: { full_name: 'wwog/flowx' } }) : missing()
    if (path === own + '/git/ref/heads/main') return ok({})
    if (path.startsWith(own + '/git/ref/heads/marketplace/')) return head ? ok({ object: { sha: head } }) : missing()
    if (path === own + '/git/trees') {
      assert.equal(body.base_tree, 'root')
      files = body.tree
      assert.ok(files.every(f => f.path === indexPath || f.path.startsWith(defaultRepository.dir + '/demo/')))
      return ok({ sha: blobId(Buffer.from(JSON.stringify(files))) })
    }
    if (path === own + '/git/commits/' + head) return ok({ tree: { sha: tree } })
    if (path === own + '/git/commits') { tree = body.tree; return ok({ sha: 'commit' + ++count }) }
    if (path === own + '/git/refs') {
      head = body.sha
      branch = body.ref.slice('refs/heads/'.length)
      assert.match(branch, /^marketplace\/demo-/)
      return ok({})
    }
    if (path === own + '/git/refs/heads/' + branch) {
      assert.equal(method, 'PATCH')
      assert.equal(body.force, false)
      head = body.sha
      return ok({})
    }
    if (path === repo + '/pulls') {
      assert.equal(body.head, 'author:' + branch)
      assert.equal(body.base, 'main')
      assert.equal(body.maintainer_can_modify, false)
      creates++
      if (lost) { lost = false; throw new Error('Lost response') }
      return ok(pull())
    }
    if (path === repo + '/pulls/9') return ok(pull())
    if (path.endsWith('/reviews')) return ok(changes ? [{ state: 'CHANGES_REQUESTED', body: '调整说明', user: { id: 2, login: 'reviewer' } }] : [])
    if (path.endsWith('/check-runs')) return ok({ check_runs: [{ status: 'completed', conclusion: 'success' }] })
    throw new Error('Unexpected remote request ' + path)
  }, account)
  const request = async (path: string, body?: object, expected = 200) => {
    const res = await h.url(path, body ? { ...post, body } : {})
    const result = await res.json()
    assert.equal(res.status, expected, JSON.stringify(result))
    assert.ok(!JSON.stringify(result).includes('private-'))
    return result
  }
  const input = { ...fields, source: 'dev:demo' }
  assert.equal((await h.url(base + '/draft', { method: 'POST', body: input })).status, 403)
  await request(base + '/draft', input)
  assert.equal((await request(base)).drafts.length, 1)
  await request(base + '/preview', input, 401)
  const first = await request(github + 'connect', { scope: 'repo' })
  const code = await request(github + 'connect', {})
  assert.equal(code.userCode, '1234-ABCD')
  assert.equal((await request(github + 'authorization', first)).status, 'invalid')
  await sleep(1150)
  assert.equal((await request(github + 'authorization', code)).status, 'connected')
  assert.equal((await request(base)).account, 'author')
  const service = h.host.ctx.get<GitHub>('github')!
  assert.equal((await service.session(AbortSignal.timeout(1000))).id, 123)
  const preview = () => request(base + '/preview', input)
  const submit = async (status = 200) => request(base + '/submit', { ...input, confirm: true, ticket: (await preview()).ticket }, status)
  const draft = await preview()
  assert.deepEqual(draft.entry.maintainers, [123])
  assert.ok(draft.changes.every((f: any) => f.action === '新增'))
  const file = { ...input, ticket: draft.ticket, path: 'index.mjs' }
  assert.match((await request(base + '/file', file)).current, /must not execute/)
  await request(base + '/file', { ...file, path: '../index.mjs' }, 400)
  writeFileSync(join(source, 'index.mjs'), 'export function apply() {}')
  await request(base + '/submit', { ...input, confirm: true, ticket: draft.ticket }, 409)
  assert.equal(writes.length, 0)
  await submit(502)
  const row = async () => (await request(base)).records[0]
  assert.equal((await row()).status, 'failed')
  assert.equal((await submit()).number, 9)
  assert.equal(creates, 1)
  assert.equal(count, 1)
  const refresh = async () => { await request(base + '/refresh', {}); return row() }
  assert.equal((await refresh()).status, 'review')
  conflict = true
  assert.equal((await refresh()).status, 'conflict')
  conflict = false
  changes = true
  assert.match((await refresh()).detail, /调整说明/)
  writeFileSync(join(source, 'README.md'), 'demo')
  assert.equal((await submit()).number, 9)
  assert.equal(count, 2)
  assert.equal(creates, 1)
  merged = true
  index = Buffer.from(files[0].content)
  published = files.slice(1)
  writeFileSync(join(repository.dir, indexPath), index)
  repository.commit()
  assert.equal((await refresh()).status, 'merged')
  await waitFor(async () => !(await request('/api/marketplace/updates')).checking, 'market sync')
  assert.equal((await refresh()).status, 'published')
  await request(base + '/preview', input, 400)
  writeFileSync(join(source, 'plugin.json'), JSON.stringify({ ...manifest, version: '1.1.0' }))
  const upgrade = await preview()
  assert.equal(upgrade.previous, '1.0.0')
  assert.equal(upgrade.changes.find((f: any) => f.path === 'plugin.json').action, '修改')
  const approved = { ...input, confirm: true, ticket: upgrade.ticket }
  const beforeUpgrade = writes.length
  account.id = 456
  await request(base + '/submit', approved, 409)
  account.id = 123
  const originalIndex = index
  index = Buffer.from(JSON.stringify({ ...draft.entry, maintainers: [456] }) + '\n')
  const forged = { ...approved, author: 456, maintainers: [123], previous: '' }
  assert.equal((await request(base + '/preview', forged, 403)).error.code, 'PLUGIN_AUTHOR_MISMATCH')
  await request(base + '/submit', forged, 403)
  index = originalIndex
  published.push({ path: defaultRepository.dir + '/demo/extra', content: 'keep', mode: '100644' })
  await request(base + '/submit', approved, 400)
  published.pop()
  assert.equal(writes.length, beforeUpgrade)
  const firstBranch = branch
  branch = head = ''
  merged = false
  writeFileSync(join(source, 'more.mjs'), 'export const updated = true')
  assert.equal((await submit()).number, 10)
  assert.notEqual(branch, firstBranch)
  assert.deepEqual(files.map(f => f.path), [indexPath, ...['more.mjs', 'plugin.json'].map(f => defaultRepository.dir + '/demo/' + f)])
  assert.ok(files.every(f => f.sha !== null))
  assert.deepEqual(JSON.parse(files[0].content).maintainers, [123])
  assert.equal(JSON.parse(files[0].content).version, '1.1.0')
  await request(github + 'disconnect', {})
  assert.equal((await request(base)).records.length, 0)
  await assert.rejects(service.session(AbortSignal.timeout(1000)), /连接 GitHub/)
})

test('a lost PR response can be recovered after merge from the pull list', async () => {
  const row: Submission = {
    id: 'lost', author: 123, name: 'demo', version: '1.0.0', fields, source: 'dev:demo',
    branch: 'marketplace/demo-lost', head: 'commit', created: 1, updated: 1, status: 'failed', detail: '',
  }
  await review({ id: 123, login: 'author', async request(path) {
    assert.match(path, /pulls\?state=all&base=main&head=author%3Amarketplace%2Fdemo-lost$/)
    return [{
      number: 23, user: { id: 123 }, base: { ref: 'main', repo: { full_name: 'wwog/flowx' } },
      head: { ref: row.branch, sha: row.head, repo: null }, state: 'closed', merged_at: '2026-12-26T12:00:00Z',
    }]
  } }, row)
  assert.equal(row.status, 'merged')
  assert.equal(row.number, 23)
})

test('trusted-base CI reads blobs without executing plugins and rejects unauthorized edits', async () => {
  const { dir, sha, commit } = fixture()
  const path = join(dir, defaultRepository.dir, 'demo')
  mkdirSync(path)
  writeFileSync(join(path, 'plugin.json'), JSON.stringify(manifest))
  writeFileSync(join(path, 'index.mjs'), 'throw new Error("must not execute")')
  const files = readSource(path)
  assert.throws(() => inspectFiles(files, ['demo']), /系统插件/)
  const snapshot = inspectFiles(files, [])
  const before = publication('', 123, snapshot, fields).index
  writeFileSync(join(dir, indexPath), before)
  const next = commit()
  await checkSubmission(dir, sha, next, 123)
  await assert.rejects(checkSubmission(dir, sha, next, 124), /维护者/)
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({ ...manifest, version: '1.1.0' }))
  const revised = inspectFiles(readSource(path), [])
  assert.throws(() => publication(before, 124, revised, fields), /原投稿人/)
  writeFileSync(join(dir, indexPath), publication(before, 123, revised, fields).index)
  const update = commit()
  await checkSubmission(dir, next, update, 123)
  writeFileSync(join(dir, 'unrelated'), 'outside')
  await assert.rejects(checkSubmission(dir, next, commit(), 123), /其他目录/)
  symlinkSync(join(path, 'index.mjs'), join(path, 'link'))
  assert.throws(() => readSource(path), /链接/)
  assert.throws(() => inspectFiles([...files, { path: '.env', data: Buffer.from('secret') }], []), /凭据/)
  assert.throws(() => inspectFiles([...files, { path: '../outside', data: Buffer.from('') }], []), /无效/)
  assert.throws(() => inspectFiles([...files, { path: 'token.txt', data: Buffer.from('ghp_' + 'a'.repeat(32)) }], []), /密钥/)
  assert.equal(readFileSync(join(path, 'index.mjs'), 'utf8'), 'throw new Error("must not execute")')
})

test('only the unique original submitter can upgrade, even if a PR rewrites ownership or a version alias', () => {
  const snapshot = inspectFiles([
    { path: 'plugin.json', data: Buffer.from(JSON.stringify(manifest)) },
    { path: 'index.mjs', data: Buffer.from('export function apply() {}') },
  ], [])
  const first = publication('', 123, snapshot, fields)
  for (const maintainers of [undefined, [456], [123, 456], [456, 123]]) {
    const index = JSON.stringify({ ...first.entry, maintainers })
    assert.throws(() => publication(index, 123, { ...snapshot, version: '2.0' }, fields), /原投稿人/)
  }
  for (const version of ['0.9', '1.0.0-beta.1', '1.0', 'v1.0.0+build']) {
    assert.throws(() => publication(first.index, 123, { ...snapshot, version }, fields), /高于市场版本/)
  }
  const alias = JSON.stringify({ ...first.entry, name: 'neighbor', dir: 'demo/subdir' })
  assert.throws(() => publication(alias, 123, snapshot, fields), /同名插件或目录/)
  assert.throws(() => publication(first.index, 123, { ...snapshot, name: 'Demo' }, fields), /同名插件或目录/)
})

test('CI enforces one new directory, one index row and the authenticated PR and branch identities', async () => {
  const { dir, sha, commit } = fixture()
  const root = join(dir, defaultRepository.dir)
  const path = join(root, 'demo')
  const index = join(dir, indexPath)
  const origin = { owner: 123, sender: 123, branch: 'marketplace/demo-publish' }
  writeFileSync(join(dir, 'README.md'), 'unrelated')
  const outside = commit()
  await checkSubmission(dir, sha, outside, 123)
  await assert.rejects(checkSubmission(dir, sha, outside, 123, origin), /索引文件/)
  const other = JSON.stringify({ name: 'other', dir: 'other', version: '1.0.0', maintainers: [456] }) + '\n'
  writeFileSync(index, other)
  mkdirSync(join(root, 'other'))
  writeFileSync(join(root, 'other', 'file'), 'unmodified')
  const baseline = commit()
  mkdirSync(path)
  writeFileSync(join(path, 'index.mjs'), 'export function apply() {}')
  const occupied = commit()
  writeFileSync(join(path, 'plugin.json'), JSON.stringify(manifest))
  const first = publication(other, 123, inspectFiles(readSource(path), []), fields)
  writeFileSync(index, first.index)
  const submitted = commit()
  await checkSubmission(dir, baseline, submitted, 123, origin)
  await assert.rejects(checkSubmission(dir, occupied, submitted, 123), /目录已存在/)
  await assert.rejects(checkSubmission(dir, baseline, submitted, 123, { ...origin, sender: 456 }), /同一 GitHub/)
  await assert.rejects(checkSubmission(dir, baseline, submitted, 123, { ...origin, owner: 456 }), /同一 GitHub/)
  writeFileSync(index, first.index.replace('[456]', '[123]'))
  await assert.rejects(checkSubmission(dir, baseline, commit(), 123), /只能追加/)
  writeFileSync(index, first.index)
  writeFileSync(join(root, 'other', 'file'), 'tampered')
  await assert.rejects(checkSubmission(dir, baseline, commit(), 123), /其他目录/)
  writeFileSync(join(root, 'other', 'file'), 'unmodified')
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({ ...manifest, version: '2.0.0' }))
  const updated = publication(first.index, 123, inspectFiles(readSource(path), []), fields)
  writeFileSync(index, updated.index)
  const upgrade = commit()
  await checkSubmission(dir, submitted, upgrade, 123, origin)
  await assert.rejects(checkSubmission(dir, submitted, upgrade, 456), /原投稿人/)
  writeFileSync(index, updated.index.replace('[123]', '[456]'))
  const takeover = commit()
  await assert.rejects(checkSubmission(dir, submitted, takeover, 456), /原投稿人/)
  await assert.rejects(checkSubmission(dir, submitted, takeover, 123), /只能追加/)
  writeFileSync(index, updated.index)
  renameSync(join(path, 'index.mjs'), join(path, 'moved.mjs'))
  writeFileSync(join(path, 'plugin.json'), JSON.stringify({ ...manifest, version: '2.0.0', entry: './moved.mjs' }))
  await assert.rejects(checkSubmission(dir, submitted, commit(), 123), /不能删除或重命名/)
  writeFileSync(index, first.index)
  const inconsistent = commit()
  await assert.rejects(checkSubmission(dir, inconsistent, upgrade, 123), /原清单与索引不一致/)
})

test('GitHub refresh rejects scope expansion and account swaps and never sends a client secret', async t => {
  let scope = 'repo', id = 123
  const current = {
    ...auth, method: 'oauth' as const, label: '@author', issuer: device.issuer, clientId: device.clientId, redirectUri: '',
    resourceIds: ['123'], expiresAt: 0, refreshToken: 'rotate', accessToken: 'old',
  }
  let profiles = 0
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      assert.deepEqual(Object.fromEntries(init.body as URLSearchParams), {
        client_id: device.clientId, refresh_token: 'rotate', grant_type: 'refresh_token',
      })
      return Response.json({ ...auth, scope })
    }
    assert.equal(url, 'https://api.github.com/user')
    profiles++
    return Response.json({ id, login: 'author' })
  })
  await assert.rejects(device.refresh(current), /public_repo/)
  assert.equal(profiles, 0)
  scope = 'public_repo'
  id = 124
  await assert.rejects(device.refresh(current), /重新连接/)
  id = 123
  const next = await device.refresh(current)
  assert.equal(next.accessToken, auth.access_token)
  assert.equal(next.refreshToken, auth.refresh_token)
  assert.deepEqual(next.resourceIds, ['123'])
})
