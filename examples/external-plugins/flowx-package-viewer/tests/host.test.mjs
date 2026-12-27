import assert from 'node:assert/strict'
import test from 'node:test'
import { createViewer } from '../src/viewer.mjs'
import { checkManager, checkUpdates, formulaUpdate, inventory, packageCommand } from '../src/managers.mjs'

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code }
}

// All command invocations, including reads, stay inside this fixture.
function fixture() {
  const commands = [], writes = []
  const formula = { name: 'demo@2', full_name: 'org/tap/demo@2', tap: 'org/tap', installed: [{ version: '2.1', time: 1 }],
    outdated: true, versions: { stable: '2.2' }, revision: 1 }
  const cask = { token: 'demo', installed: '1.4', version: '1.5', outdated: true }
  const npm = { '@team/demo': { version: '1.0.0' }, npm: { version: '12.0.0' } }
  const outputs = {
    'brew --version': 'Homebrew 7.0.0',
    'brew --prefix': '/local',
    'brew info --json=v2 --installed': () => JSON.stringify({ formulae: [formula], casks: [cask] }),
    'brew outdated --json=v2': JSON.stringify({ formulae: [{ name: 'demo@2', current_version: '2.2_1' }],
      casks: [{ name: 'demo', current_version: '1.5' }] }),
    'cargo --version': 'cargo 1.95.0 (hash)',
    'cargo install --list': 'demo v1.2.0:\n    demo\n    demo2\nlocal v1.1.0 (/test):\n    local\n',
    'rustup show active-toolchain': 'stable-aarch64-apple-darwin (default)',
    'rustup check --no-self-update': 'stable-aarch64-apple-darwin - update available: 1.95.0 (hash) -> 1.96.0 (hash)',
    'npm view npm@latest version --json': '"12.1.0"',
    'pnpm view pnpm@latest version --json': '"12.1.0"',
    'npm --version': '12.0.0',
    'npm list -g --depth=0 --json --long': () => JSON.stringify({ dependencies: npm }),
    'npm outdated -g --json': JSON.stringify({ '@team/demo': { latest: '2.0.0' }, npm: { latest: '11.0.0' } }),
    'pnpm --version': '12.0.0',
    'pnpm list -g --depth=0 --json --long': '[{"dependencies":{"cli":{"version":"1.9.0"}}}]',
    'pnpm outdated -g --json': '{"cli":{"latest":"1.10.0"}}',
    'uv --version': 'uv 0.12.1',
    'uv tool list --show-paths': 'example v1.0 (/test/uv tools/example)\n- example (/bin/example)',
    'uv tool list --outdated': 'example v1.0 [latest: 1.1]\n- example',
  }
  const sys = {
    signal: new AbortController().signal,
    locate: id => '/bin/' + id, sameFile: () => true,
    realPath: path => path === '/bin/pnpm' ? '/opt/homebrew/Cellar/pnpm/12.0.0/bin/pnpm' : path,
    cargoRoot: '/test/cargo',
    readJSON: () => ({ installs: { 'demo 1.2.0 (registry+https://github.com/rust-lang/crates.io-index)': {
      features: ['feat'], no_default_features: true,
    } } }),
    async run(command, options = {}) {
      commands.push(command)
      if (options.write) {
        writes.push(command)
        return sys.write?.(command)
      }
      if (command[0] === 'open') return ''
      const value = outputs[command.join(' ')]
      if (!value) throw new Error('unexpected ' + command.join(' '))
      return typeof value === 'function' ? value() : value
    },
  }
  return { sys, formula, cask, npm, outputs, commands, writes, viewer: createViewer(sys, HttpError) }
}

function mockCrates(t) {
  return t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://api.github.com/repos/Homebrew/brew/releases/latest') return Response.json({ tag_name: '7.1.0' })
    if (url === 'https://api.github.com/repos/astral-sh/uv/releases/latest') return Response.json({ tag_name: 'v0.13.0' })
    assert.equal(url, 'https://index.crates.io/de/mo/demo')
    return new Response(['1.3.0', '2.0.0-rc.1', '1.2.9', '1.5.0'].map(vers =>
      JSON.stringify({ vers, yanked: vers === '1.5.0' })).join('\n'))
  })
}

async function scan(viewer, online = false) {
  viewer.refresh(online)
  await viewer.idle()
  return viewer.snapshot()
}

test('local scan reads manager versions, separates Cask and Formula, does not contact registries', async t => {
  const http = mockCrates(t)
  const { viewer, commands, writes } = fixture()
  const { managers, revision } = await scan(viewer)
  assert.deepEqual(managers.map(m => m.version), ['7.0.0', '1.95.0', '12.0.0', '12.0.0', '0.12.1'])
  const brew = managers[0]
  const formula = brew.items.find(i => i.kind === 'Formula')
  assert.equal(formula.latest, '2.2_1')
  assert.equal(formula.location, '/local/Cellar/demo@2/2.1')
  assert.deepEqual(packageCommand(formula, 'update'), ['brew', 'upgrade', '--formula', 'org/tap/demo@2'])
  assert.deepEqual(packageCommand(brew.items[0], 'remove'), ['brew', 'uninstall', '--cask', 'demo'])
  await viewer.reveal({ revision, id: formula.id, location: '/ignored' })
  assert.deepEqual(commands.at(-1), ['open', '-R', formula.location])
  assert.ok(!commands.some(c => c.includes('outdated') || c.includes('--outdated')))
  assert.equal(http.mock.callCount(), 0)
  assert.equal(writes.length, 0)
})

test('all five providers check updates and only public Cargo installs query the sparse index', async t => {
  const http = mockCrates(t)
  const { viewer } = fixture()
  const { managers } = await scan(viewer, true)
  assert.ok(managers.every(m => !m.warning && !m.error))
  assert.deepEqual(managers.map(m => m.items.filter(i => i.latest).map(i => i.latest)),
    [['1.5', '2.2_1'], ['1.3.0'], ['2.0.0'], ['1.10.0'], ['1.1']])
  assert.equal(http.mock.callCount(), 3)
  const [demo, local] = managers[1].items
  assert.equal(demo.location, '/test/cargo/bin/demo')
  assert.deepEqual(packageCommand(demo, 'update'), ['cargo', 'install', 'demo', '--version', '=1.3.0',
    '--locked', '--registry', 'crates-io', '--no-default-features', '--features', 'feat'])
  assert.deepEqual(packageCommand(local, 'remove'), ['cargo', 'uninstall', 'local@1.1.0'])
  assert.equal(packageCommand(local, 'update'), null)
  assert.deepEqual(packageCommand(managers[2].items[0], 'update'), ['npm', 'install', '-g', '@team/demo@2.0.0'])
  assert.deepEqual(packageCommand(managers[3].items[0], 'update'), ['pnpm', 'add', '-g', 'cli@1.10.0'])
  assert.deepEqual(packageCommand(managers[4].items[0], 'update'), ['uv', 'tool', 'upgrade', 'example==1.1'])
  assert.equal(managers[4].items[0].location, '/test/uv tools/example')
  assert.equal((await scan(viewer)).managers[2].items[0].latest, '2.0.0')
})

test('self-update requires a verified newer version and follows the installation source', async t => {
  mockCrates(t)
  const { viewer, writes, sys } = fixture()
  sys.realPath = file => file
  const local = await scan(viewer)
  assert.ok(local.managers.every(m => !m.self))
  assert.throws(() => viewer.action({ revision: local.revision, action: 'self', manager: 'brew' }), /没有可用/)
  const first = await scan(viewer, true)
  assert.deepEqual(first.managers.map(m => m.self?.latest), ['7.1.0', '1.96.0', '12.1.0', '12.1.0', '0.13.0'])
  const expected = [['brew', 'update'], ['rustup', 'update', 'stable-aarch64-apple-darwin', '--no-self-update'],
    ['npm', 'install', '-g', 'npm@12.1.0'], ['pnpm', 'self-update', '12.1.0'], ['uv', 'self', 'update', '0.13.0']]
  for (const m of first.managers) {
    viewer.action({ revision: viewer.snapshot().revision, action: 'self', manager: m.id, command: ['other'] })
    await viewer.idle()
    assert.match(viewer.snapshot().results[0].error, /未能确认管理器升级/)
  }
  assert.deepEqual(writes, expected)
  sys.sameFile = () => false
  assert.equal((await inventory('cargo', sys)).via, null)
})

test('package updates do not imply a manager update, even for a Homebrew-managed tool', async t => {
  const { viewer, outputs, sys, formula } = fixture()
  const http = mockCrates(t)
  outputs['npm view npm@latest version --json'] = '"11.8.0"'
  outputs['rustup check --no-self-update'] = 'beta-other - update available: 1.96.0 -> 1.97.0'
  outputs['brew --version'] = 'Homebrew 7.1.0'
  outputs['uv --version'] = 'uv 0.13.0'
  let state = await scan(viewer, true)
  assert.ok(state.managers.every(m => !m.self))
  assert.equal(state.managers[0].items.filter(i => i.latest).length, 2)
  formula.full_name = formula.name = 'pnpm'
  state = await scan(viewer)
  assert.deepEqual(state.managers[3].self, {
    label: 'pnpm', current: '2.1', latest: '2.2_1', command: ['brew', 'upgrade', '--formula', 'pnpm'],
  })
  formula.pinned = true
  assert.equal(formulaUpdate(state.managers[3], await inventory('brew', sys)), null)
  http.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  outputs['npm view npm@latest version --json'] = '"12.1.0"'
  assert.equal((await scan(viewer, true)).managers[2].self.latest, '12.1.0')
  outputs['npm view npm@latest version --json'] = () => { throw new Error('offline') }
  state = await scan(viewer, true)
  assert.ok(state.managers.every(m => !m.self))
  assert.match(state.managers[2].selfWarning, /offline/)
  assert.equal(await checkManager({ ...state.managers[1], via: null }, sys), null)
})

test('a verified self-update disappears as soon as the manager reports the target version', async t => {
  mockCrates(t)
  const { viewer, outputs, sys } = fixture()
  const { revision } = await scan(viewer, true)
  sys.write = () => { outputs['brew --version'] = 'Homebrew 7.1.0' }
  viewer.action({ revision, action: 'self', manager: 'brew' })
  await viewer.idle()
  const result = viewer.snapshot()
  assert.equal(result.managers[0].self, null)
  assert.equal(result.results[0].error, undefined)
})

test('Homebrew commits after a tag do not trigger an upgrade to that tag and new Rust nightlies clear the previous offer', async t => {
  mockCrates(t)
  const { viewer, outputs, sys } = fixture()
  outputs['brew --version'] = 'Homebrew 7.1.0-28-gaf13a83'
  outputs['rustup show active-toolchain'] = 'nightly-aarch64-apple-darwin (default)'
  outputs['cargo --version'] = 'cargo 1.99.0-nightly (abc)'
  outputs['rustup check --no-self-update'] = 'nightly-aarch64-apple-darwin - update available: 1.99.0-nightly (aaa) -> 1.99.0-nightly (bbb)'
  const { revision, managers } = await scan(viewer, true)
  assert.equal(managers[0].self, null)
  assert.equal(managers[1].self.latest, '1.99.0-nightly (bbb)')
  sys.write = () => { outputs['cargo --version'] = 'cargo 1.99.0-nightly (def)' }
  viewer.action({ revision, action: 'self', manager: 'cargo' })
  await viewer.idle()
  const state = viewer.snapshot()
  assert.equal(state.managers[1].self, null)
  assert.equal(state.results[0].error, undefined)
})

test('invalid names, stale selections, pinned versions, duplicate IDs and self-removal are rejected', async () => {
  const { viewer, formula, npm, writes } = fixture()
  formula.pinned = true
  npm['--flag'] = { version: '1.0.0' }
  const { revision } = await scan(viewer)
  const update = ids => viewer.action({ revision, action: 'update', ids })
  assert.throws(() => update(['brew:Formula:demo@2']))
  assert.throws(() => update(['brew:Cask:demo', 'brew:Cask:demo']))
  assert.throws(() => update(['brew:Cask:demo', 'unknown']))
  for (const id of ['npm:Global:npm', 'npm:Global:--flag', 'other']) {
    assert.throws(() => viewer.action({ revision, action: 'remove', ids: [id] }))
  }
  delete npm['@team/demo']
  viewer.action({ revision, action: 'remove', ids: ['npm:Global:@team/demo'] })
  await viewer.idle()
  assert.match(viewer.snapshot().results[0].error, /清单已变化/)
  assert.throws(() => update(['brew:Cask:demo']), { status: 409 })
  assert.deepEqual(writes, [])
})

test('batch writes serialize, report partial failure, verify effects and rescan after uninstall', async () => {
  const { viewer, sys, cask, writes, npm } = fixture()
  const { revision } = await scan(viewer)
  const start = Promise.withResolvers(), release = Promise.withResolvers()
  sys.write = async cmd => {
    if (cmd.includes('--formula')) throw new Error('dependency')
    start.resolve()
    await release.promise
    cask.installed = '1.5'
    cask.outdated = false
  }
  viewer.action({ revision, action: 'update', ids: ['brew:Cask:demo', 'brew:Formula:demo@2'] })
  await start.promise
  assert.equal(writes.length, 1)
  assert.throws(() => viewer.action({ revision: viewer.snapshot().revision, action: 'self', manager: 'npm' }), { status: 409 })
  release.resolve()
  await viewer.idle()
  const next = viewer.snapshot()
  assert.equal(writes.length, 2)
  assert.equal(next.results[0].error, undefined)
  assert.match(next.results[1].error, /dependency/)
  sys.write = () => { delete npm['@team/demo'] }
  viewer.action({ revision: next.revision, action: 'remove', ids: ['npm:Global:@team/demo'] })
  await viewer.idle()
  assert.deepEqual(writes.at(-1), ['npm', 'uninstall', '-g', '@team/demo'])
  assert.equal(viewer.snapshot().managers[2].items.length, 1)
  viewer.action({ revision: viewer.snapshot().revision, action: 'update', ids: ['brew:Formula:demo@2'] })
  await viewer.idle()
  assert.match(viewer.snapshot().results[0].error, /未能确认/)
})

test('missing tools, malformed output and network failures do not erase other managers', async t => {
  mockCrates(t)
  const { viewer, sys, outputs } = fixture()
  sys.locate = id => id === 'pnpm' ? null : '/bin/' + id
  outputs['npm outdated -g --json'] = () => { throw new Error('offline') }
  outputs['brew info --json=v2 --installed'] = 'broken'
  const { managers } = await scan(viewer, true)
  assert.match(managers[0].error, /JSON/)
  assert.match(managers[2].warning, /offline/)
  assert.equal(managers[2].items.length, 2)
  assert.equal(managers[3].missing, true)
  assert.equal(managers[4].items.length, 1)
  await assert.rejects(checkUpdates(managers[2], sys), /offline/)
})
