export const inject = ['nodes']

export function apply(ctx) {
  const z = ctx.nodes.z
  ctx.nodes.register({
    name: 'my.upper', title: 'Uppercase', description: 'Convert text to uppercase.', effect: 'pure',
    input: z.object({ text: z.string().describe('Source text') }),
    output: z.object({ text: z.string() }),
    execute({ text }, exec) {
      exec.signal.throwIfAborted()
      return { text: text.toUpperCase() }
    },
  })
}
