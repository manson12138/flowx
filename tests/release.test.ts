import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { marker, releaseManifest, releaseTitle, repo, updaterConfig, validateRelease } from '../scripts/release.ts'

test('the numeric release job keeps its signing keychain alive through Tauri bundling', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const signing = workflow.split('      - name: Sign and bundle desktop downloads and updates')[1]?.split('      - name:')[0]
  assert.ok(signing)
  assert.match(signing, /exec 3>&1\s+source scripts\/sign-macos-cli\.sh >\/dev\/null 2>&1/)
  assert.ok(signing.indexOf('pnpm tauri bundle') > signing.indexOf('source scripts/sign-macos-cli.sh'))
  assert.match(workflow, /gh release create "\$GITHUB_REF_NAME" --verify-tag --latest/)
  const script = readFileSync(new URL('../scripts/sign-macos-cli.sh', import.meta.url), 'utf8')
  assert.match(script, /trap cleanup EXIT/)
  assert.match(script, /security delete-keychain "\$keychain"/)
})

test('only Intel Node gets executable memory for V8 and both signed runtimes start before bundling', () => {
  const keys = (suffix: string) => {
    const plist = readFileSync(new URL(`../scripts/node${suffix}.entitlements.plist`, import.meta.url), 'utf8')
    return Array.from(plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g), match => match[1])
  }
  const jit = 'com.apple.security.cs.allow-jit'
  assert.deepEqual(keys(''), [jit])
  assert.deepEqual(keys('-x64'), [jit, 'com.apple.security.cs.allow-unsigned-executable-memory'])
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.ok(workflow.includes('if [[ $arch == x64 ]]; then entitlements=scripts/node-x64.entitlements.plist; fi'))
  const sign = workflow.indexOf('sign Node dist/cli/bin/node --entitlements "$entitlements"')
  const start = workflow.indexOf('dist/cli/bin/node -p process.arch')
  assert.ok(sign >= 0 && sign < start && start < workflow.indexOf('pnpm tauri bundle'))
})

test('README downloads follow Latest and use the published desktop and CLI filenames', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const publish = workflow.slice(workflow.indexOf('gh release create'))
  for (const pattern of ['Flowx-darwin-{arm64,x64}.dmg', 'flowx-cli-darwin-{arm64,x64}.tar.gz']) {
    assert.ok(publish.includes('dist/release/' + pattern))
    for (const arch of ['arm64', 'x64']) {
      const file = pattern.replace('{arm64,x64}', arch)
      assert.ok(readme.includes('https://github.com/' + repo + '/releases/latest/download/' + file))
    }
  }
  assert.ok(publish.includes('dist/release/Flowx{,-x64}.app.tar.gz{,.sig}'))
  assert.ok(workflow.includes('bash scripts/verify-macos.sh'))
})

const signatures = { arm64: 'abc\n', x64: 'xyz\n' }

function release(tag_name: string, body: string | null = null) {
  return { tag_name, body, draft: false, prerelease: false }
}

test('RC labels the release but participates in the same numeric update sequence', () => {
  const notes = '## Flowx 0.1.0 RC\r\n\r\n首次发布'
  assert.equal(releaseTitle('v0.1.0', notes), 'Flowx v0.1.0 RC')
  assert.equal(releaseTitle('v0.1.1', '## Flowx 0.1.1\n修复 RC 问题'), 'Flowx v0.1.1')
  const first = releaseManifest('v0.1.0', notes, signatures, [])
  assert.equal(first.version, '0.1.0')
  assert.equal(first.minimumVersion, undefined)
  const history = [release('v0.1.0', notes)]
  const next = releaseManifest('v0.1.1', '修复', signatures, history)
  assert.equal(next.version, '0.1.1')
  assert.equal(next.minimumVersion, undefined)
  assert.throws(() => releaseManifest('v0.1.0', '重发', signatures, history), /newer/)
})

test('stable releases require a matching tag, notes and a standalone hidden marker', () => {
  assert.match(marker, /^<!-- flowx:force-update:v1:[a-f0-9]+ -->$/)
  for (const tag of ['v0.1.2', '1.2.3', 'v01.2.3', 'v1.2.3-beta', 'v1.2.3+dev']) {
    assert.throws(() => validateRelease(tag, '1.2.3', 'Notes'))
  }
  for (const notes of ['', marker, 'Notes ' + marker, 'Notes\n' + marker + '\n' + marker, 'Notes\n<!-- flowx:force-update -->']) {
    assert.throws(() => validateRelease('v1.2.3', '1.2.3', notes))
  }
  const notes = '新功能\r\n\r\n' + marker
  const update = releaseManifest('v1.2.3', notes, signatures, [])
  assert.equal(update.version, '1.2.3')
  assert.equal(update.minimumVersion, '1.2.3')
  assert.equal(update.notes, notes)
  assert.deepEqual(update.platforms['darwin-aarch64'], {
    signature: 'abc', url: 'https://github.com/wwog/flowx/releases/download/v1.2.3/Flowx.app.tar.gz',
  })
  assert.deepEqual(update.platforms['darwin-x86_64'], {
    signature: 'xyz', url: 'https://github.com/wwog/flowx/releases/download/v1.2.3/Flowx-x64.app.tar.gz',
  })
})

test('updates preserve the highest mandatory stable version; drafts and prereleases are ignored', () => {
  const history = [
    release('v1.10.0', marker), release('v1.9.0', marker), release('v1.11.0'),
    { ...release('v3.0.0', marker), draft: true },
    { ...release('v4.0.0', marker), prerelease: true },
    release('v1.12.0-rc.1', marker),
  ]
  const update = (tag: string) => releaseManifest(tag, '修复', signatures, history)
  assert.equal(update('v1.12.0').minimumVersion, '1.10.0')
  assert.throws(() => update('v1.9.1'), /newer/)
  assert.throws(() => update('v1.11.0'), /newer/)
  assert.equal(releaseManifest('v1.0.0', '普通更新', signatures, []).minimumVersion, undefined)
  for (const invalid of [{ arm64: '', x64: 'b' }, { arm64: 'a', x64: ' ' }, { arm64: 'a', x64: 'a\n' }]) {
    assert.throws(() => releaseManifest('v1.0.0', '普通更新', invalid, []), /signature/)
  }
})

test('release builds require a public key, signed versions and the stable feed', () => {
  assert.throws(() => updaterConfig(''), /TAURI_UPDATER_PUBLIC_KEY/)
  const secret = Buffer.from('untrusted comment: minisign encrypted secret key').toString('base64')
  assert.throws(() => updaterConfig(secret), /TAURI_UPDATER_PUBLIC_KEY/)
  const key = Buffer.from('untrusted comment: minisign public key: test\npublic-key-data').toString('base64')
  const config = updaterConfig(key)
  assert.equal(config.plugins.updater.pubkey, key)
  assert.equal(config.plugins.updater.requireSignedVersion, true)
  assert.equal(config.bundle.createUpdaterArtifacts, true)
  assert.deepEqual(config.plugins.updater.endpoints, ['https://github.com/wwog/flowx/releases/latest/download/latest.json'])
})
