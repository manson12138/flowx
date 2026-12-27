import { parentPort } from 'node:worker_threads'
import { createViewer } from './viewer.mjs'
import { createSystem } from './system.mjs'

class ViewerError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
  }
}

const lifetime = new AbortController()
const sys = createSystem(lifetime.signal, (pid, started) => parentPort.postMessage({ pid, started }))
const viewer = createViewer(sys, ViewerError, {
  progress(progress) { parentPort.postMessage({ progress }) },
  publish(state) {
    if (lifetime.signal.aborted) return
    // Transfer the encoded response once. The host never parses the manager output,
    // clones the inventory or stringifies it on behalf of polling clients.
    const bytes = new TextEncoder().encode(JSON.stringify(state))
    parentPort.postMessage({ bytes, revision: state.revision, progress: state.progress }, [bytes.buffer])
  },
})

parentPort.on('message', async ({ id, method, body }) => {
  if (method === 'stop') {
    lifetime.abort()
    parentPort.close()
    return
  }
  try {
    if (method === 'refresh') viewer.refresh(body?.online === true)
    else if (method === 'action') viewer.action(body)
    else if (method === 'reveal') await viewer.reveal(body)
    parentPort.postMessage({ id })
  } catch (error) {
    const known = error instanceof ViewerError
    parentPort.postMessage({ id, status: known ? error.status : 500, error: known ? error.message : '无法处理软件包请求。' })
  }
})
