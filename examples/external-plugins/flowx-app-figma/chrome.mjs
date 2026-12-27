import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { CaptureError } from './client.modules/design.js'

const execute = promisify(execFile)
const system = platform()

// 优先检查常用安装位置，再由系统定位移到其他目录的 Chrome。
function locations() {
  if (system === 'darwin') return [
    '/Applications/Google Chrome.app', join(homedir(), 'Applications', 'Google Chrome.app'),
  ]
  if (system === 'win32') {
    return [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
      .filter(Boolean).map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
  }
  return ['/opt/google/chrome/chrome', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome']
}

// 只接受本机安装或用户通过系统对话框指定的 Chrome，页面没有传入可执行路径的接口。
async function executable(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return
  try {
    if (system === 'darwin') {
      if (!path.endsWith('.app') || !(await stat(path)).isDirectory()) return
      const { stdout } = await execute('/usr/bin/plutil', [
        '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Contents', 'Info.plist'),
      ])
      if (stdout.trim() !== 'com.google.Chrome') return
      path = join(path, 'Contents', 'MacOS', 'Google Chrome')
    } else if (system === 'win32') {
      if (basename(path).toLowerCase() !== 'chrome.exe') return
    } else if (!['chrome', 'google-chrome', 'google-chrome-stable'].includes(basename(path))) return
    if (!(await stat(path)).isFile()) return
    await access(path, constants.X_OK)
    return path
  } catch {
    return undefined
  }
}

export async function findChrome(storage) {
  const saved = storage.get('chromePath')
  for (const path of new Set([saved, ...locations()])) {
    const chrome = await executable(path)
    if (chrome) return chrome
  }
  if (system === 'darwin') {
    // Launch Services 能找到改名或安装在其他卷上的应用，无需启动浏览器。
    const result = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
      'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier("com.google.Chrome").path)'],
      { timeout: 3000 }).catch(() => null)
    const chrome = await executable(result?.stdout.trim())
    if (chrome) return chrome
  }
  throw new CaptureError('CHROME_MISSING')
}

// 仅在用户点击选择时打开本机对话框。取消或选错时保留原设置，关闭登录页会中止等待。
export async function chooseChrome(storage, signal) {
  let path
  try {
    if (system === 'darwin') {
      const result = await execute('/usr/bin/osascript', ['-e', `try
        return POSIX path of (choose file with prompt "选择 Google Chrome" of type {"com.apple.application-bundle"})
      on error number -128
        return ""
      end try`], { signal })
      path = result.stdout.trim().replace(/\/$/, '')
    } else if (system === 'win32') {
      const result = await execute('powershell.exe', ['-NoProfile', '-STA', '-Command', `
        Add-Type -AssemblyName System.Windows.Forms
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        $dialog = New-Object System.Windows.Forms.OpenFileDialog
        $dialog.Filter = 'Google Chrome|chrome.exe'
        if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }
      `], { signal, windowsHide:true })
      path = result.stdout.trim()
    } else {
      const result = await execute('zenity', ['--file-selection', '--title=Google Chrome'], { signal })
      path = result.stdout.trim()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error.code === 'ENOENT' && system === 'linux') throw new CaptureError('CHROME_ZENITY')
    if (error.code === 1 && system === 'linux') throw new CaptureError('CHROME_MISSING')
    throw new CaptureError('CHROME_PICKER')
  }
  if (!path) throw new CaptureError('CHROME_MISSING')
  if (!(await executable(path))) throw new CaptureError('CHROME_INVALID')
  signal.throwIfAborted()
  storage.set('chromePath', path)
}
