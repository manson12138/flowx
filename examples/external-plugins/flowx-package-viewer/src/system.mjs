import { spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

// Desktop launches may not inherit the login shell's PATH. Never source shell profiles.
function searchPath(home) {
  const env = process.env
  const paths = (env.PATH || '').split(delimiter).filter(p => isAbsolute(p) && !p.endsWith('/node_modules/.bin'))
  const pnpm = env.PNPM_HOME || join(home, process.platform === 'darwin' ? 'Library/pnpm' : '.local/share/pnpm')
  const nvm = join(env.NVM_DIR || join(home, '.nvm'), 'versions/node')
  try {
    const versions = readdirSync(nvm).filter(v => /^v\d+\.\d+\.\d+$/.test(v))
    if (versions.length === 1) paths.push(join(nvm, versions[0], 'bin'))
  } catch { /* nvm is optional. */ }
  return [...new Set([...paths, join(env.CARGO_HOME || join(home, '.cargo'), 'bin'),
    join(home, '.local/bin'), pnpm, join(pnpm, 'bin'), '/opt/homebrew/bin',
    '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin', '/usr/bin', '/bin'].filter(p => p && isAbsolute(p)))]
}

function failure(binary, code, detail) {
  if (/EACCES|permission denied|not writable|sudo/i.test(detail)) return new Error('权限不足，请检查安装目录的权限。')
  if (/ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONN|connect|network|timed out/i.test(detail)) return new Error('无法连接软件源，请检查网络。')
  if (/required by|depends on/i.test(detail)) return new Error('其他软件包依赖此包，管理器拒绝了操作。')
  if (/EBADENGINE|unsupported engine/i.test(detail)) return new Error('当前 Node.js 版本不支持此版本。')
  // CLI diagnostics may contain registry credentials, private URLs or environment values.
  return new Error(binary + ' 命令失败（' + code + '），请在终端检查管理器状态。')
}

export function createSystem(signal, onChild) {
  const home = homedir()
  const paths = searchPath(home)
  function locate(name) {
    if (name === 'open') return process.platform === 'darwin' ? '/usr/bin/open' : null
    for (const dir of paths) {
      const file = join(dir, name)
      try {
        accessSync(file, constants.X_OK)
        return file
      } catch { /* Try the next directory. */ }
    }
    return null
  }

  function run([name, ...args], { write = false, outdated = false, rustupCheck = false } = {}) {
    signal.throwIfAborted()
    const file = locate(name)
    if (!file) throw new Error('没有找到 ' + name)
    const env = {
      ...process.env, PATH: paths.join(delimiter), NO_COLOR: '1', CI: '1', GIT_TERMINAL_PROMPT: '0',
      HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1', npm_config_update_notifier: 'false',
      npm_config_fetch_retries: '1', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    }
    return new Promise((resolve, reject) => {
      const group = process.platform !== 'win32'
      const child = spawn(file, args, { cwd: home, env, detached: group, stdio: ['ignore', 'pipe', 'pipe'] })
      if (child.pid) onChild?.(child.pid, true)
      let output = '', detail = '', error
      function stop(reason) {
        error = reason
        if (!child.pid) return
        try {
          if (group) process.kill(-child.pid, 'SIGKILL')
          else child.kill('SIGKILL')
        } catch { /* Already exited. */ }
      }
      const abort = () => stop(new Error('插件已停用'))
      signal.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(() => stop(new Error(name + ' 命令超时，请检查本机状态。')), write ? 1800000 : 25000)
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if (write || error) return
        output += chunk
        if (output.length > 32 * 1024 * 1024) stop(new Error(name + ' 的输出过大'))
      })
      child.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-4096) })
      child.once('error', cause => { error = failure(name, cause.code, cause.message) })
      child.once('close', code => {
        if (child.pid) onChild?.(child.pid, false)
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (error) return reject(error)
        // npm and pnpm can return 1 with a valid nonempty list of outdated packages.
        if (code === 1 && outdated) {
          try {
            const items = Object.values(JSON.parse(output))
            if (items.length && items.every(i => typeof i?.latest === 'string')) return resolve(output)
          } catch { /* Fall through to the diagnostic. */ }
        }
        if (rustupCheck && code === 100) return resolve(output)
        if (code !== 0) return reject(failure(name, code, detail))
        resolve(output)
      })
    })
  }

  return {
    locate, run, signal, realPath: realpathSync,
    sameFile(a, b) {
      const first = statSync(a), second = statSync(b)
      return first.dev === second.dev && first.ino === second.ino
    },
    cargoRoot: process.env.CARGO_INSTALL_ROOT || process.env.CARGO_HOME || join(home, '.cargo'),
    readJSON(path) {
      try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
    },
  }
}
