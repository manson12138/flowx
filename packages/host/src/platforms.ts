// A bare OS allows every architecture. A qualified target describes one build,
// so listing two builds never implies support for their cross product.
const target = /^(?:macos|windows|linux)(?:-(?:arm64|x64))?$/

export function validPlatforms(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
    value.every(item => typeof item === 'string' && target.test(item))
}

export function hostPlatform(platform: string = process.platform, arch: string = process.arch) {
  const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : platform
  return os + '-' + arch
}

export function platformError(platforms?: readonly string[], platform?: string, arch?: string) {
  if (platforms === undefined) return
  const host = hostPlatform(platform, arch)
  if (!platforms.includes(host.split('-')[0]) && !platforms.includes(host)) {
    return `当前主机为 ${host}，插件仅支持 ${platforms.join('、')}`
  }
}
