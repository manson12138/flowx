// This is a denylist of literal shell operations, not a sandbox or an interpreter.
// Inspect command positions, not human-readable descriptions or arbitrary file contents.
export function blockedCommand(command: string): boolean {
  if (typeof command !== 'string' || !command.trim()) return true
  return inspect(command, 0)
}

// Only inspect explicit command fields. Search terms, file content and tool
// descriptions can contain examples of prohibited commands.
export function blockedToolCommand(input?: Record<string, unknown>): boolean {
  if (!input) return false
  const strings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(v => typeof v === 'string')
  const args = strings(input.args) ? input.args : []
  for (const command of [input.command, input.cmd]) {
    if (typeof command === 'string' && (blockedCommand(command) ||
        (args.length && invocation([command, ...args], 0)))) return true
    if (strings(command) && invocation(command, 0)) return true
  }
  return strings(input.argv) && invocation(input.argv, 0)
}

function destructive(name: string, args: string[]) {
  if (name === 'rm' || name === 'grm') {
    let recursive = false
    let force = false
    for (const arg of args) {
      if (arg === '--') break
      const short = /^-[a-zA-Z]+$/.test(arg)
      recursive ||= arg === '--recursive' || (short && /[rR]/.test(arg))
      force ||= arg === '--force' || (short && arg.includes('f'))
    }
    return recursive && force
  }
  if (/^(?:mkfs(?:\.[\w-]+)?|newfs(?:_\w+)?)$/.test(name)) return true
  if (name === 'diskutil') return /^(eraseDisk|eraseVolume|partitionDisk|zeroDisk|secureErase)$/i.test(args[0])
  if (name === 'wipefs') return args.some(a => a === '-a' || a === '--all')
  return name === 'dd' && args.some(a => /^of=\/dev\/(?:r?disk|[svh]d|nvme|mmcblk|mapper\/)/.test(a))
}

// Recognize command prefixes without treating every argument as executable.
// Only these flags consume a separate argument before the wrapped program.
const wrappers = new Map<string, string[]>([
  ['sudo', ['-u', '--user', '-g', '--group', '-h', '--host', '-C', '--close-from', '-D', '--chdir',
    '-p', '--prompt', '-R', '--chroot', '-T', '--command-timeout']],
  ['doas', ['-u', '-C']],
  ['env', ['-u', '--unset', '-C', '--chdir']],
  ['xargs', ['-n', '--max-args', '-P', '--max-procs', '-I', '-L', '-s', '-a', '-d']],
  ['nice', ['-n', '--adjustment']],
  ['timeout', ['-k', '--kill-after', '-s', '--signal']],
  ['time', ['-f', '--format', '-o', '--output']],
  ['exec', ['-a']], ['command', []], ['nohup', []],
])
const prefixes = new Set(['!', '{', 'then', 'if', 'elif', 'else', 'while', 'until', 'do', 'busybox', 'builtin', 'noglob'])

function invocation(words: string[], depth: number): boolean {
  if (depth > 16) return true
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (/^\w+=/.test(word)) continue
    const name = word.slice(word.lastIndexOf('/') + 1)
    if (prefixes.has(name)) continue
    const flags = wrappers.get(name)
    if (flags) {
      while (words[i + 1]?.startsWith('-')) {
        const flag = words[++i]
        if (flag === '--') break
        if (name === 'command' && /^-[vV]$/.test(flag)) return false
        if (flags.includes(flag)) i++
      }
      if (name === 'timeout') i++ // duration
      continue
    }
    const args = words.slice(i + 1)
    if (name === 'find') {
      for (let at = 0; at < args.length; at++) {
        if (!/^-(exec|execdir|ok|okdir)$/.test(args[at])) continue
        const start = ++at
        while (at < args.length && args[at] !== ';' && args[at] !== '+') at++
        if (invocation(args.slice(start, at), depth + 1)) return true
      }
      return false
    }
    if (['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish', 'ash', 'mksh'].includes(name)) {
      const at = args.findIndex(a => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a))
      return at >= 0 && inspect(args[at + 1] ?? '', depth + 1)
    }
    if (name === 'eval') return inspect(args.join(' '), depth + 1)
    return destructive(name, args)
  }
  return false
}

function inspect(source: string, depth: number): boolean {
  let i = 0
  // All nested groups advance the same cursor. A ')' in a quoted argument
  // or an inner group must not end the enclosing command substitution.
  function group(level: number, close?: string): boolean {
    if (level > 16) return true
    let quote = ''
    let word = ''
    let words: string[] = []
    let redirect = false
    function finishWord() {
      if (!word) return
      if (!redirect) words.push(word)
      redirect = false
      word = ''
    }
    while (i < source.length) {
      const c = source[i++]
      if (!quote && c === close) break
      if (c === '\\' && quote !== "'") {
        const next = source[i++]
        if (next && next !== '\n') word += next
      } else if (c === quote) quote = ''
      else if (quote !== "'" && (c === '`' || (c === '$' && source[i] === '('))) {
        if (c === '$') i++
        if (group(level + 1, c === '$' ? ')' : '`')) return true
      } else if (quote) word += c
      else if (c === '"' || c === "'") quote = c
      else if (c === '#' && !word) {
        const end = source.indexOf('\n', i)
        if (end < 0) { i = source.length; break }
        i = end
      } else if (c === '>' || c === '<' || (c === '&' && source[i] === '>')) {
        if (/^\d+$/.test(word)) word = ''
        finishWord()
        // A quoted here-document written by cat is literal data. Do not
        // skip it for shells, pipelines or unquoted (expanding) delimiters.
        if (c === '<' && source[i] === '<' && words[0] === 'cat') {
          const marker = /^<[ \t]*(['"])(\w+)\1[ \t]*\n/.exec(source.slice(i))
          if (marker) {
            i += marker[0].length
            while (i < source.length) {
              const end = source.indexOf('\n', i)
              if (end < 0) { i = source.length; break }
              if (source.slice(i, end) === marker[2]) { i = end; break }
              i = end + 1
            }
            continue
          }
        }
        while (i < source.length && '<>&|'.includes(source[i])) i++
        redirect = true
      } else if (';&|()\n'.includes(c)) {
        finishWord()
        if (invocation(words, level)) return true
        words = []
        redirect = false
        if (c === '(' && group(level + 1, ')')) return true
      } else if (/\s/.test(c)) finishWord()
      else word += c
    }
    finishWord()
    return invocation(words, level)
  }
  return group(depth)
}
