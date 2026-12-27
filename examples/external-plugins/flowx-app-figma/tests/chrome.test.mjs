import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { findChrome } from '../chrome.mjs'

// 只创建文件夹和占位文件，不启动浏览器，也不要求测试机已安装 Chrome。
test('优先使用手选位置，失效后回到自动查找', async t => {
  const root = await mkdtemp(join(tmpdir(), 'flowx-browser-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const storage = new Map()
  let selected = join(root, 'Custom Chrome', process.platform === 'win32' ? 'chrome.exe' : 'chrome')
  let binary = selected
  if (process.platform === 'darwin') {
    selected = join(root, 'Custom Chrome.app')
    binary = join(selected, 'Contents', 'MacOS', 'Google Chrome')
    await mkdir(join(selected, 'Contents', 'MacOS'), { recursive:true })
    await writeFile(join(selected, 'Contents', 'Info.plist'),
      '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.google.Chrome</string></dict></plist>')
  } else {
    await mkdir(join(root, 'Custom Chrome'))
  }
  await writeFile(binary, '', { mode:0o700 })
  storage.set('chromePath', selected)
  assert.equal(await findChrome(storage), binary)
  await rm(binary)
  const fallback = await findChrome(storage).catch(error => {
    assert.equal(error.code, 'CHROME_MISSING')
    return null
  })
  assert.notEqual(fallback, binary)
})
