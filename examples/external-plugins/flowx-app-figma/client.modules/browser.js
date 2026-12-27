import { createElement as h, useEffect, useRef, useState } from 'react'
import { Canvas } from './canvas.js'
import { mergeMotion } from './motion.js'
import { canvasRequest } from './workspace.js'
import { action, friendly } from './model.js'
import { CaptureError } from './design.js'
import { messages } from './messages.js'

// 登录画面与导出画布分离。键鼠事件串行传递，只有主机确认文件工作区后才提交连接。
export function Login({ request, confirm }) {
  const [attempt, retry] = useState({ type:'start' })
  const [view, show] = useState()
  const [error, report] = useState()
  const send = useRef()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let token, timer, prompt, tail, manual = false, done = false, queue = Promise.resolve()
    show(null)
    report(null)
    function enqueue(input) {
      clearTimeout(timer)
      if (mergeMotion(tail, input)) return
      tail = input
      queue = queue.then(async () => {
        if (tail === input) tail = undefined
        if (done || signal.aborted || (manual && !['refresh', 'finishGoogle'].includes(input.type))) return
        if (prompt && !['confirmGoogle','cancelGoogle'].includes(input.type)) return
        if (input.type === 'confirmGoogle' && (!prompt || input.confirmation !== prompt)) return
        try {
          const result = await request('login', { ...input, token }, signal)
          token = result.token
          if (signal.aborted) return
          if (result.authenticated) {
            done = true
            token = undefined
            show(null)
            await confirm(result.webRevision)
            return
          }
          prompt = result.confirmation
          manual = result.manual
          show(result)
          clearTimeout(timer)
          if (prompt) return
          timer = setTimeout(() => enqueue({ type:'refresh' }), 1200)
        } catch (error) {
          if (signal.aborted) return
          done = true
          show(null)
          report(error)
        }
      })
    }
    // 系统可能在窗口切到后台后暂停计时器。返回时立即复查，无需重新发起登录。
    const resume = () => {
      if (manual && !document.hidden && !done) enqueue({ type:'refresh' })
    }
    send.current = enqueue
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    enqueue(attempt)
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      controller.abort()
      clearTimeout(timer)
      if (token) request('login', { token, type:'close' }).catch(() => {})
    }
  }, [attempt])
  if (view?.confirmation) return h('div', { className:'fg-box', role:'group', 'aria-label':'Google 登录确认' },
    h('strong', null, '使用 Google 登录 Figma'),
    h('p', null, '确认后会打开一个独立的 Chrome 窗口。请在新窗口中再次点击「Continue with Google」，看到项目列表后回到这里，点击「已登录，返回 Flowx」。'),
    h('div', { className:'fg-line fg-actions' },
      action('返回邮箱登录', () => send.current({ type:'cancelGoogle' })),
      action('确认打开独立浏览器', () => send.current({ type:'confirmGoogle', confirmation:view.confirmation }), false, 'fx-btn-primary')))
  if (view?.manual) return h('div', { className:'fg-box', role:'status' },
    h('strong', null, view.returning ? '正在返回 Flowx…' : '在独立窗口中登录 Figma'),
    h('p', null, view.manualHelp ? '请在专用登录窗口中退出该浏览器。Flowx 会继续检查登录状态。' :
      '看到 Figma 项目列表后，点击下方按钮。只会退出本次专用登录浏览器，不影响其他 Chrome 窗口。'),
    h('div', { className:'fg-line fg-actions' },
      action(view.returning ? '正在验证…' : '已登录，返回 Flowx', () => send.current({ type:'finishGoogle' }), view.returning, 'fx-btn-primary')))
  return h('div', { className:'fg-box' },
    error ? h('div', { role:'alert' }, h('p', null, friendly(error)),
      h('div', { className:'fg-line fg-actions' },
        ['CHROME_MISSING','CHROME_INVALID','CHROME_PICKER','CHROME_ZENITY','ENGINE'].includes(error.code) &&
          action('选择 Google Chrome', () => retry({ type:'chooseChrome' }), false, 'fx-btn-primary'),
        action('重试', () => retry({ type:'start' })))) :
    attempt.type==='chooseChrome' && !view ? h('p', { role:'status' }, '正在选择并打开 Chrome…') :
      h('p', { role:'status' }, view ? '点击邮箱框输入，或选择 Google 登录。验证成功后继续之前的操作。' : '正在验证 Figma 登录状态…'),
    view && h(Canvas, { login:true, view, send:input => send.current(input) }))
}

// 浏览器只负责可选的网页交互，切出本页后保留原始标签和选区。
export function Browser({ saved, request, add, download, back, login, exporting, purpose }) {
  const [waiting,setWaiting]=useState(Boolean(saved.view?.token))
  const [view,setView]=useState(saved.view)
  const [errors, report]=useState([])
  const [embed,setEmbed]=useState()
  const [showEmbed,toggleEmbed]=useState(false)
  function reportFailure(error) {
    if (error.code==='AUTH' || error.code==='CHROME_MISSING') {
      saved.next ??= viewport.current?.source
      login()
    }
    setEmbed(error.embed)
    report([friendly(error)])
  }
  const [status, announce] = useState('')
  const [job, setJob] = useState()
  const active = useRef()
  const viewport = useRef(saved.view)
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const tail = useRef()
  const settle = useRef()
  const dragging = useRef()
  const lifetime = useRef(new AbortController())
  const busy=Boolean(job)
  const urls=view?.urls??[]
  const count=view?.expected??urls.length
  // 预览帧可能只包含虚拟列表可见的一部分。等用户最后一次交互落定再核对选区。
  function useSelection(commit) {
    run('正在核对选区…',async signal=>{
      const current=viewport.current
      if (!current?.token) throw new CaptureError('STALE')
      const data=await request('canvas',{type:'selection',token:current.token},signal)
      signal.throwIfAborted()
      if (data.incomplete || !data.urls.length || data.urls.length!==count ||
          urls.some(url=>!data.urls.includes(url))) throw new CaptureError('INCOMPLETE')
      change(data)
      commit(data.urls)
    })
  }
  function change(next) {
    if (lifetime.current.signal.aborted) return
    saved.view = next
    viewport.current = next
    setView(next)
  }
  // 只释放本面板持有的页面。打开新地址失败时继续保留原来的画面。
  function closeView(token) {
    if (token) request('canvas', { type:'close', token }).catch(() => {})
  }
  useEffect(()=>{
    const next=saved.next
    const input=canvasRequest(viewport.current)
    if (next) openCanvas(next)
    else if (input?.type==='refresh') send(input)
    else if (input) openCanvas(input.url)
    return ()=>{
      lifetime.current.abort()
      clearTimeout(settle.current)
      active.current?.abort()
    }
  },[])
  async function run(label, work) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setJob(controller)
    setEmbed(undefined)
    announce(label)
    report([])
    try {
      await queue.current
      controller.signal.throwIfAborted()
      await work(controller.signal)
    } catch (error) {
      if (controller.signal.aborted) announce('已停止加载。')
      else { announce(''); reportFailure(error) }
    } finally {
      active.current = null
      setJob(null)
    }
  }
  function openCanvas(url) {
    run(url ? '正在打开设计…' : '正在打开 Figma 项目…', async signal => {
      saved.next=url
      const data = await request('canvas', url ? { type:'open', url } : { type:'home' }, signal)
      if (signal.aborted) closeView(data.token)
      signal.throwIfAborted()
      if (data.token !== viewport.current?.token) closeView(viewport.current?.token)
      delete saved.next
      change(data)
      setWaiting(false)
      announce('')
    })
  }
  function send(input) {
    const token = viewport.current?.token
    if (!token || active.current || (pending.current && input.type === 'refresh')) return
    clearTimeout(settle.current)
    // 已发出的请求不可重写，后续同类手势只占一个待发位置。点击和菜单保留原顺序。
    if (tail.current?.token === token && mergeMotion(tail.current.input, input)) return
    tail.current = { input, token }
    if (input.type === 'context' || input.phase === 'start') setWaiting(true)
    pending.current++
    queue.current = queue.current.then(async () => {
      if (tail.current?.input === input) tail.current = undefined
      const signal = lifetime.current.signal
      if (signal.aborted || token !== viewport.current?.token) return
      // 开始框选被拒绝或页面已切换时，后续移动不能重新触发框选或清掉原来的错误。
      if (input.type === 'drag' && input.phase !== 'start' && dragging.current !== token) return
      try {
        const data = await request('canvas', { ...input, token }, signal)
        if (signal.aborted || token !== viewport.current?.token) return
        if (input.phase === 'start') dragging.current = token
        change(data)
        if (input.type !== 'refresh') report(previous => previous.length ? [] : previous)
        // 最后一次滚动可能早于网页合成完成，停手后主动取一次清晰画面，避免等待常规轮询。
        if (input.type === 'wheel' && pending.current === 1) {
          settle.current = setTimeout(() => {
            if (!signal.aborted && token === viewport.current?.token && !document.hidden) send({ type:'refresh' })
          }, 110)
        }
      } catch (error) {
        if (input.type === 'drag' || error.code === 'STALE') {
          dragging.current = undefined
          setWaiting(false)
        }
        if (token === viewport.current?.token && !signal.aborted) {
          // 休眠或主机重启后只恢复网页，绝不重放过期的点击、键盘输入或右键下载。
          if (error.code === 'STALE') {
            change({ ...viewport.current, token:undefined, urls:[], menu:null })
            try {
              const data = await request('canvas', canvasRequest(viewport.current), signal)
              if (signal.aborted) return closeView(data.token)
              change(data)
              report([])
            } catch (failure) {
              if (!signal.aborted) {
                saved.next=viewport.current?.source
                change(null)
                reportFailure(failure)
              }
            }
          } else {
            reportFailure(error)
            if (input.type === 'context') change({ ...viewport.current, urls:[], menu:null })
          }
        }
      }
    }).finally(() => {
      pending.current--
      if (input.phase === 'end' || input.phase === 'cancel') dragging.current = undefined
      if (input.resume || input.type === 'context' || input.phase === 'end' || input.phase === 'cancel') setWaiting(false)
    })
  }
  useEffect(() => {
    if (busy || showEmbed || !view?.token) return
    const refresh = setInterval(() => {
      if (!document.hidden) send({ type:'refresh' })
    }, view.ready ? 2500 : 1000)
    return () => clearInterval(refresh)
  }, [showEmbed, view?.token, view?.ready, busy])


  if (showEmbed && embed) return h('div',{className:'fg-browser fg-embedded'},
    h('div',{className:'fg-toolbar fg-line'},action('返回',()=>toggleEmbed(false)),'仅供查看，预览使用独立的登录状态。'),
    h('iframe',{title:'Figma 预览',src:embed,sandbox:'allow-scripts allow-same-origin allow-forms',referrerPolicy:'no-referrer'}))
  return h('div',{className:'fg-browser'},
    h('div',{className:'fg-line fg-toolbar'},
      action('返回工作区',back),action(view?.files?'刷新项目':'返回项目',()=>openCanvas(null),busy),
      h('span',{className:'fg-title'},view?.title),
      action('加入选区 · '+count,()=>useSelection(add),busy||waiting||!count),
      action('下载选区 · '+purpose,()=>useSelection(download),busy||waiting||!count||exporting,'fx-btn-primary')),
    view&&h(Canvas,{key:view.token,view,change,send,download:()=>useSelection(download),busy,waiting:waiting||exporting}),
    !view&&!busy&&action('重新打开 Figma',()=>openCanvas(saved.next??saved.view?.source)),
    view?.incomplete&&h('small',null,count?'已选 '+count+' 项，直接加入或下载即可，无需展开图层。':messages.INCOMPLETE),
    (status||errors.length>0)&&h('div',{className:'fg-feedback fx-scroll'},
      status&&h('span',{role:'status'},status),
      errors.map(value=>h('div',{key:value,role:'alert'},value)),
      embed&&action('在 Flowx 预览',()=>toggleEmbed(true)),
      busy?action('停止',()=>job.abort()):action('收起',()=>{report([]);announce('')})))
}
