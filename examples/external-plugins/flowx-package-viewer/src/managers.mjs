import { dirname, isAbsolute, join } from 'node:path'

export const managers = { brew: 'Homebrew', cargo: 'Cargo', npm: 'npm', pnpm: 'pnpm', uv: 'uv' }

function json(text) {
  try { return JSON.parse(text) } catch { throw new Error('无法解析管理器返回的 JSON') }
}

function brewItems(data, prefix) {
  return [
    ...data.formulae.map(f => {
      const keg = f.installed.find(k => k.version === f.linked_keg) || f.installed.at(-1)
      return {
        name: f.name, kind: 'Formula', version: keg.version, source: f.tap, ref: f.full_name,
        description: f.desc, homepage: f.homepage, installed: keg.time * 1000 || null,
        location: keg.sbom ? dirname(keg.sbom) : join(prefix, 'Cellar', f.name, keg.version),
        latest: f.outdated && !f.pinned && f.versions?.stable
          ? f.versions.stable + (f.revision ? '_' + f.revision : '') : '',
        note: f.pinned ? '已由 Homebrew 锁定版本' : '',
      }
    }),
    ...data.casks.map(c => ({
      name: c.token, kind: 'Cask', version: c.installed, source: c.tap, ref: c.full_token,
      description: c.desc || c.name?.join(' · '), homepage: c.homepage,
      latest: c.outdated ? c.version : '',
      location: join(prefix, 'Caskroom', c.token, c.installed),
    })),
  ]
}

function nodeItems(id, data) {
  const root = Array.isArray(data) ? data[0] : data
  return Object.entries(root?.dependencies || {}).flatMap(([name, dep]) => {
    if (!dep?.version) return []
    const linked = dep.link || /^(file|link|workspace|git|https?):/.test(dep.version) ||
      (dep.name && dep.name !== name) || (id === 'pnpm' && dep.from && dep.from !== name)
    return [{
      name, kind: 'Global', version: dep.version, source: id + ' · 全局',
      description: dep.description, location: dep.path,
      homepage: dep.homepage || 'https://www.npmjs.com/package/' + name,
      note: linked ? '链接或别名包，请在原安装来源更新' : '',
      protected: name === id,
    }]
  })
}

function cargoItems(text, sys) {
  const records = sys.readJSON(join(sys.cargoRoot, '.crates2.json'))?.installs || {}
  const items = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([\w-]+) v(\S+?)(?: \(.+\))?:$/)
    if (match) {
      const [, name, version] = match
      const record = records[name + ' ' + version + ' (registry+https://github.com/rust-lang/crates.io-index)']
      const bins = []
      items.push({
        name, kind: 'Crate', version, bins, source: record ? 'crates.io' : 'Cargo · 自定义来源',
        homepage: record ? 'https://crates.io/crates/' + name : '',
        note: record ? '' : '未确认来自 crates.io，请在原安装来源更新',
        ...record && { features: record.features, allFeatures: record.all_features, noDefault: record.no_default_features },
      })
    } else if (/^\s+\S/.test(line) && items.length) items.at(-1).bins.push(line.trim())
  }
  for (const item of items) {
    item.description = item.bins.join(' · ')
    if (item.bins.length && !item.note) item.location = join(sys.cargoRoot, 'bin', item.bins[0])
  }
  return items
}

function uvItems(text) {
  const items = []
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([\w.-]+) v(\S+)(?: \((.+)\))?$/)
    if (match) {
      const [, name, version, location] = match
      items.push({ name, kind: 'Tool', version, location, source: 'uv tool', bins: [] })
    } else if (line.startsWith('- ') && items.length) items.at(-1).bins.push(line.split(' ')[1])
  }
  return items.map(item => ({ ...item, description: item.bins.join(' · ') }))
}

// Knowing how a manager was installed is not evidence that an update exists.
async function updateSource(id, path, sys) {
  const formula = path.match(/\/Cellar\/((?:pnpm|uv|rust|node)(?:@\d+)?)\//)
  if (formula && sys.locate('brew')) return { type: 'formula', name: formula[1] }
  if (id === 'brew' || id === 'uv') return { type: 'github' }
  if (id === 'npm') return { type: 'npm' }
  if (id === 'pnpm') {
    return { type: path.includes('/node_modules/pnpm/') && sys.locate('npm') ? 'npm' : 'pnpm' }
  }
  if (id === 'cargo' && sys.locate('rustup') && sys.sameFile(path, sys.locate('rustup'))) {
    const channel = (await sys.run(['rustup', 'show', 'active-toolchain'])).split(/\s/)[0]
    if (/^(stable|nightly|beta)(?:-[a-z][\w-]*)?$/.test(channel)) return { type: 'rustup', channel }
  }
  return null
}

export function formulaUpdate(manager, brew) {
  const formula = manager.via.name
  const item = brew?.items.find(i => i.kind === 'Formula' && i.name === formula)
  if (!item?.latest || item.latest === item.version || brew.warning || newer(item.version, item.latest)) return null
  const command = packageCommand(item, 'update')
  if (!command) return null
  const label = formula.startsWith('node') ? 'Node.js（含 npm）' : formula.startsWith('rust') ? 'Rust（含 Cargo）' : manager.name
  return { label, current: item.version, latest: item.latest, command }
}

export async function checkManager({ id, name, version, via }, sys) {
  if (!via || via.type === 'formula') return null
  if (via.type === 'rustup') {
    const output = await sys.run(['rustup', 'check', '--no-self-update'], { rustupCheck: true })
    const line = output.split(/\r?\n/).map(l => l.trim()).find(l => l.startsWith(via.channel + ' '))
    const update = line?.match(/update available\s*:\s*(.+?)\s*->\s*(.+)$/i)
    if (!update) return null
    let [, current, latest] = update
    if (current === latest) return null
    if (current.split(' ')[0] !== latest.split(' ')[0]) {
      current = current.split(' ')[0]
      latest = latest.split(' ')[0]
    }
    return { label: 'Rust 工具链（含 Cargo）', current, latest,
      command: ['rustup', 'update', via.channel, '--no-self-update'] }
  }
  let latest, command
  if (via.type === 'github') {
    const repo = id === 'brew' ? 'Homebrew/brew' : 'astral-sh/uv'
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
      headers: { 'user-agent': 'Flowx-Package-Viewer' }, redirect: 'error',
      signal: AbortSignal.any([sys.signal, AbortSignal.timeout(12000)]),
    })
    if (!response.ok) throw new Error('GitHub 返回 HTTP ' + response.status)
    latest = (await response.json()).tag_name?.replace(/^v/, '')
    command = id === 'brew' ? ['brew', 'update'] : ['uv', 'self', 'update', latest]
  } else {
    latest = json(await sys.run([via.type, 'view', id + '@latest', 'version', '--json']))
    command = via.type === 'npm' ? ['npm', 'install', '-g', id + '@' + latest] : ['pnpm', 'self-update', latest]
  }
  // A Homebrew git-describe suffix counts commits *after* a tag.
  const current = id === 'brew' ? version.replace(/-\d+-g[\da-f]+(?:-dirty)?$/i, '') : version
  if (!newer(latest, current)) return null
  return { label: name, current: version, latest, command }
}

export async function inventory(id, sys) {
  const file = sys.locate(id)
  const base = { id, name: managers[id], items: [] }
  if (!file) return { ...base, missing: true }
  const path = sys.realPath(file)
  const raw = await sys.run([id, '--version'])
  const version = raw.split(/\r?\n/)[0].replace(/^(Homebrew|cargo|uv) /, '').split(' ')[0]
  const via = await updateSource(id, path, sys).catch(() => null)
  const manager = { ...base, version, path: file, via, self: null }
  // Two different Rust nightly toolchains can have the same Cargo version.
  if (via?.type === 'rustup') manager.build = raw.trim()
  try {
    let items
    if (id === 'brew') {
      const data = json(await sys.run(['brew', 'info', '--json=v2', '--installed']))
      items = brewItems(data, (await sys.run(['brew', '--prefix'])).trim())
    } else if (id === 'cargo') items = cargoItems(await sys.run(['cargo', 'install', '--list']), sys)
    else if (id === 'uv') items = uvItems(await sys.run(['uv', 'tool', 'list', '--show-paths']), sys)
    else items = nodeItems(id, json(await sys.run([id, 'list', '-g', '--depth=0', '--json', '--long'])))
    manager.items = items.map(item => ({ ...item, id: id + ':' + item.kind + ':' + item.name, manager: id }))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    manager.error = '读取清单失败，' + error.message
  }
  return manager
}

// Only offer a stable upgrade. A registry's latest tag can also point to an older release.
function newer(latest, current) {
  if (typeof latest !== 'string' || !/^\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(latest)) return false
  const old = current.match(/^(\d+)\.(\d+)\.(\d+)([-+].*)?$/)
  if (!old) return false
  const parts = latest.split('+')[0].split('.')
  for (let i = 0; i < 3; i++) {
    const diff = Number(parts[i]) - Number(old[i + 1])
    if (diff) return diff > 0
  }
  return old[4]?.startsWith('-') || false
}

async function checkCrates(items, sys) {
  const queue = items.filter(i => !i.note && /^[a-zA-Z0-9][\w-]*$/.test(i.name))
  const signal = AbortSignal.any([sys.signal, AbortSignal.timeout(20000)])
  let failures = 0
  async function worker() {
    while (queue.length && !signal.aborted) {
      const item = queue.shift()
      const n = item.name.toLowerCase()
      const prefix = n.length < 3 ? n.length : n.length === 3 ? '3/' + n[0] : n.slice(0, 2) + '/' + n.slice(2, 4)
      try {
        const response = await fetch('https://index.crates.io/' + prefix + '/' + n, { signal, redirect: 'error' })
        if (!response.ok) throw new Error()
        for (const line of (await response.text()).trim().split('\n')) {
          const { vers, yanked } = json(line)
          if (!yanked && newer(vers, item.latest || item.version)) item.latest = vers
        }
      } catch { failures++ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  if (failures || queue.length) throw new Error('有 ' + (failures + queue.length) + ' 个包未能查询 crates.io。')
}

export async function checkUpdates({ id, items }, sys) {
  if (!items.length) return
  if (id === 'cargo') return checkCrates(items, sys)
  if (id === 'brew') {
    const data = json(await sys.run(['brew', 'outdated', '--json=v2']))
    const byName = list => new Map(list.map(row => [row.name, row]))
    const formulae = byName(data.formulae), casks = byName(data.casks)
    for (const item of items) {
      const rows = item.kind === 'Cask' ? casks : formulae
      const row = rows.get(item.ref) || rows.get(item.name)
      if (row?.pinned) item.note = '已由 Homebrew 锁定版本'
      item.latest = !item.note && row?.current_version && row.current_version !== item.version ? row.current_version : ''
    }
  } else if (id === 'uv') {
    const text = await sys.run(['uv', 'tool', 'list', '--outdated'])
    const byName = new Map(items.map(i => [i.name, i]))
    for (const [, name, version, latest] of text.matchAll(/^([\w.-]+) v(\S+) \[latest: ([^\]]+)\]/gm)) {
      const item = byName.get(name)
      if (item?.version === version && /^[0-9][\w.+-]*$/.test(latest)) item.latest = latest
    }
  } else {
    const data = json(await sys.run([id, 'outdated', '-g', '--json'], { outdated: true }))
    if (data.error?.code) throw new Error('无法读取软件源。')
    for (const item of items) {
      const latest = data[item.name]?.latest
      if (!item.protected && !item.note && newer(latest, item.version)) item.latest = latest
    }
  }
}

// Build argv only from a host inventory, never from request fields.
export function packageCommand(item, action) {
  const { manager, name, version, latest, kind } = item
  const update = action === 'update'
  if (item.protected || (update ? !latest || item.note : action !== 'remove')) return null
  if (manager === 'brew') {
    const ref = item.ref || name
    if (!/^(?:[\w][\w.-]*\/[\w][\w.-]*\/)?[\w][\w@+.-]*$/.test(ref)) return null
    return ['brew', update ? 'upgrade' : 'uninstall', kind === 'Cask' ? '--cask' : '--formula', ref]
  }
  if (manager === 'npm' || manager === 'pnpm') {
    if (!/^(?:@[\w.-]+\/)?[\w][\w.-]*$/.test(name)) return null
    if (!update) return [manager, 'uninstall', '-g', name]
    return [manager, manager === 'npm' ? 'install' : 'add', '-g', name + '@' + latest]
  }
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(name)) return null
  if (manager === 'uv') return ['uv', 'tool', update ? 'upgrade' : 'uninstall', update ? name + '==' + latest : name]
  if (manager === 'cargo') {
    if (!update) return ['cargo', 'uninstall', name + '@' + version]
    const args = ['cargo', 'install', name, '--version', '=' + latest, '--locked', '--registry', 'crates-io']
    if (item.allFeatures) args.push('--all-features')
    if (item.noDefault) args.push('--no-default-features')
    if (item.features?.length) args.push('--features', item.features.join(','))
    return args
  }
  return null
}

export function canReveal(item, sys) {
  return Boolean(item.location && isAbsolute(item.location) && sys.locate('open'))
}
