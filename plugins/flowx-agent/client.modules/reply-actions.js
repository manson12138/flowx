import { createElement as h, useEffect, useRef, useState } from 'react'
import { ActionMenu, button, Copy, icon, sentTime } from './ui.js'

// Use the rendered reply only. Neither activity text, link destinations nor
// controls inside Markdown (including the copy buttons) belong in the audio.
function spokenText(trigger) {
  const body = trigger.closest('.ag-message').querySelector(':scope > .ag-md, :scope > .ag-literal')?.cloneNode(true)
  if (!body) return ''
  for (const node of body.querySelectorAll('header, button, .ag-md-image, [aria-hidden=true]')) node.remove()
  for (const node of body.querySelectorAll('p, h1, h2, h3, h4, h5, h6, br, pre, li, td, th, hr')) node.after(' ')
  return body.textContent.replace(/\s+/gu, ' ').trim()
}

function* chunks(text) {
  while (text.length > 4096) {
    const head = text.slice(0, 4096)
    const end = head.match(/^.*[。！？.!?]\s*/u)?.[0] || head.match(/^.*\s/u)?.[0] || head.replace(/[\uD800-\uDBFF]$/, '')
    yield end
    text = text.slice(end.length)
  }
  if (text) yield text
}

// Speech synthesis has a single queue per window, shared by all providers.
let playback
const noVoice = '未找到匹配的本地语音，请检查系统语音设置后重试'

function ReadAloud({ visit, fail }) {
  const [status, setStatus] = useState('idle')
  const control = useRef(null)
  const loading = status === 'loading'
  const active = status !== 'idle'
  useEffect(() => {
    if (!active) return
    const stop = () => control.current?.()
    if (visit?.aborted) return stop()
    visit?.addEventListener('abort', stop, { once: true })
    return () => {
      visit?.removeEventListener('abort', stop)
      stop()
    }
  }, [visit, active])
  function toggle(e) {
    if (control.current) return control.current()
    playback?.()
    const speech = window.speechSynthesis
    const text = spokenText(e.currentTarget)
    if (!text) return fail('未能朗读此回复')
    fail(previous => previous === '未能朗读此回复' || previous === noVoice ? '' : previous)
    const parts = chunks(text)
    const language = /\p{Script=Han}/u.test(text) ? 'zh-CN' : document.documentElement.lang || window.navigator.language
    function finish() {
      playback = control.current = null
      setStatus('idle')
    }
    function stop() {
      finish()
      speech.cancel()
    }
    function error() {
      if (playback !== stop) return
      finish()
      fail('未能朗读此回复')
    }
    function next() {
      if (playback !== stop) return
      const part = parts.next()
      if (part.done) return finish()
      try {
        // The browser's default voice can send the reply to a remote service.
        const locale = language.replace('_', '-').toLowerCase()
        const voices = speech.getVoices?.().filter(v => v.localService) ?? []
        const local = voices.find(v => v.lang.replace('_', '-').toLowerCase() === locale)
          ?? voices.find(v => v.lang.toLowerCase().split(/[-_]/)[0] === locale.split('-')[0])
        if (!local) {
          finish()
          return fail(noVoice)
        }
        const utterance = new window.SpeechSynthesisUtterance(part.value)
        utterance.lang = local.lang.replace('_', '-')
        utterance.voice = local
        utterance.onstart = () => { if (playback === stop) setStatus('playing') }
        utterance.onend = next
        utterance.onerror = error
        speech.speak(utterance)
      } catch { error() }
    }
    playback = control.current = stop
    setStatus('loading')
    next()
  }
  return button(loading ? '正在加载音频…' : active ? '停止朗读' : '朗读', toggle,
    loading ? h('span', { className: 'ag-speech-loading', 'aria-hidden': true }) : icon(active ? 'stop' : 'speaker', 16),
    { 'aria-pressed': active, 'aria-busy': loading })
}

function More({ turn, actions }) {
  const { branch, pending, visit, branchDisabled } = actions
  const [target, open] = useState(null)
  useEffect(() => {
    if (!target) return
    const close = () => open(null)
    visit?.addEventListener('abort', close, { once: true })
    return () => visit?.removeEventListener('abort', close)
  }, [target, visit])
  function show(e) {
    if (target) return open(null)
    const trigger = e.currentTarget
    const rect = trigger.getBoundingClientRect()
    open({ trigger, x: rect.left, y: rect.bottom + 4, above: rect.top - 4 })
  }
  const label = '在新聊天中创建分支'
  return h('div', { className: 'ag-menu' },
    button('更多操作', show, icon('more', 16), {
      'aria-haspopup': 'menu', 'aria-expanded': !!target, 'aria-busy': pending === turn,
    }),
    target && h(ActionMenu, { label: '更多操作', target, dismiss: open },
      button(label, () => {
        open(null)
        target.trigger.focus({ preventScroll: true })
        branch(turn)
      }, [icon('branch', 16), label], { role: 'menuitem', tabIndex: -1, disabled: branchDisabled, 'aria-busy': pending === turn })))
}

export function ReplyActions({ turn, latest, text, time, actions }) {
  const { visit, fail, branch } = actions ?? {}
  const hasText = !!text?.trim()
  if (!hasText && !branch) return null
  return h('div', { className: latest ? 'ag-reply-actions latest' : 'ag-reply-actions' },
    hasText && h(Copy, { text }),
    hasText && typeof window !== 'undefined' && window.speechSynthesis?.speak && window.SpeechSynthesisUtterance &&
      h(ReadAloud, { visit, fail }),
    branch && h(More, { turn, actions }),
    sentTime(time))
}
