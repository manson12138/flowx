import { readFileSync } from 'node:fs'
import { blockedCommand, blockedToolCommand } from '@flowx/sdk/commands'

// Invoked by the app-server before dispatch, including in approvalPolicy=never.
// A non-JSON hook response or a general error can fail open. Deny explicitly.
try {
  const { hook_event_name, tool_name, tool_input } = JSON.parse(readFileSync(0, 'utf8'))
  if (hook_event_name !== 'PreToolUse') throw new Error()
  if (tool_name === 'Bash' ? blockedCommand(tool_input?.command) : blockedToolCommand(tool_input)) throw new Error()
} catch {
  console.error('Flowx blocked a prohibited or unverifiable command. Do not retry it via another tool.')
  process.exitCode = 2
}
