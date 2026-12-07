/** Same-case detail drawers with authenticated form submissions. */
import { attachKnowledgeManagement } from './knowledge-management.ts'
import { syncWorkbenchContent } from './workbench-refresh.ts'
import { restoreConversationLogos } from './conversation-branding.ts'
export { restoreConversationLogos } from './conversation-branding.ts'
import { REVALIDATION_HANDOFF, WORKBENCH, sourceCategories, workContinuationActions, workspaceTarget } from '../tacit/platform-navigation.ts'
import { attachWorkCanvas } from './work-graph.ts'
import { attachSkillCompilation } from './skill-compilation.ts'
import { isWorkbenchStatus, renderWorkbenchStatus } from '../tacit/workbench-status.ts'

/** Read-only receipt refresh never replaces forms, focuses a control or starts a model. */
export function attachSourceReceipts(document: Document, caseId: string) {
  const child = document.defaultView
  if (!child || !document.querySelector('[data-source-receipt]')) return () => {}
  const stop = new AbortController()
  let busy = false
  const refresh = async () => {
    if (busy || stop.signal.aborted) return
    busy = true
    try {
      const url = new URL('/tacit/observation/status', child.location.href); url.searchParams.set('case', caseId)
      const response = await fetch(url.href, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: stop.signal, headers: { Accept: 'application/json' } })
      const data = await response.json()
      if (!response.ok || data.caseId !== caseId || !Array.isArray(data.sources) || data.sources.length > 100) return
      const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '暂无'
      for (const source of data.sources) {
        if (!source || !['objectId', 'connection', 'processing', 'reason'].every(key => typeof source[key] === 'string' && source[key].length <= 1000) || !Number.isSafeInteger(source.pendingCount) || source.pendingCount < 0) continue
        const card = Array.from(document.querySelectorAll<HTMLElement>('[data-source-receipt]')).find(card => card.dataset.sourceObservation === source.objectId)
        const set = (selector: string, text: string) => { const field = card?.querySelector(selector); if (field) field.textContent = text }
        set('[data-source-connection]', source.connection); set('[data-source-processing]', source.processing); set('[data-source-reason]', source.reason)
        set('[data-source-times]', '最近收到 ' + time(source.lastReceivedAt) + ' · 已分析至 ' + time(source.lastClassifiedAt) + ' · ' + source.pendingCount + ' 条待分析')
      }
    } catch { /* Retain saved receipts and inputs; the next read retries. */ } finally { busy = false }
  }
  void refresh()
  const timer = child.setInterval(() => { void refresh() }, 10000)
  return () => { stop.abort(); child.clearInterval(timer) }
}

/** Matter order is presentation-only and persists in the current browser profile. */
export function attachMatterOrder(document: Document) {
  const child = document.defaultView, nav = document.querySelector<HTMLElement>('.dt-matters')
  if (!child || !nav) return () => {}
  const key = 'deeptacit.matter-order.v1'
  const items = () => Array.from(nav.querySelectorAll<HTMLAnchorElement>('a[data-matter-id]'))
  let dragging: HTMLAnchorElement | undefined, original: string[] = [], moved = false, suppressClickUntil = 0
  const reorder = (ids: string[]) => { const current = items(); for (const id of ids) { const item = current.find(item => item.dataset.matterId === id); if (item) nav.append(item) } }
  try {
    const saved: unknown = JSON.parse(child.localStorage.getItem(key) ?? '[]')
    if (Array.isArray(saved) && saved.length <= 10000 && saved.every(id => typeof id === 'string')) {
      const known = items().map(item => item.dataset.matterId!)
      reorder([...known.filter(id => !saved.includes(id)), ...new Set(saved.filter(id => known.includes(id)))])
    }
  } catch { /* Sorting remains usable with blocked or invalid storage. */ }
  for (const item of items()) { item.draggable = true; item.title = '拖动排序；Alt + ↑ / ↓ 移动'; item.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown') }
  const notice = document.createElement('span'); notice.className = 'dt-sr-only'; notice.setAttribute('role', 'status'); nav.after(notice)
  const save = () => { try { child.localStorage.setItem(key, JSON.stringify(items().map(item => item.dataset.matterId))) } catch { notice.textContent = '顺序已调整；当前浏览器无法保存排序'; return }; notice.textContent = '事项顺序已保存' }
  const target = (event: Event) => { const item = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[data-matter-id]'); return item && nav.contains(item) ? item : undefined }
  const clear = () => { for (const item of items()) item.classList.remove('is-dragging', 'is-drop-target') }
  const start = (event: DragEvent) => {
    dragging = target(event); if (!dragging) return
    original = items().map(item => item.dataset.matterId!); moved = false
    dragging.classList.add('is-dragging')
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', dragging.dataset.matterId!) }
  }
  const over = (event: DragEvent) => {
    const item = target(event); if (!dragging || !item || item === dragging) return
    event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    clear(); dragging.classList.add('is-dragging'); item.classList.add('is-drop-target')
    const after = event.clientY > item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2
    nav.insertBefore(dragging, after ? item.nextSibling : item); moved = true
  }
  const drop = (event: DragEvent) => {
    if (!dragging || !nav.contains(event.target as Node)) return
    event.preventDefault(); save(); clear(); dragging = undefined; suppressClickUntil = Date.now() + 400
  }
  const end = () => { if (dragging && moved) reorder(original); clear(); dragging = undefined }
  const click = (event: MouseEvent) => { if (Date.now() < suppressClickUntil) { event.preventDefault(); event.stopImmediatePropagation() } }
  const keys = (event: KeyboardEvent) => {
    const item = target(event); if (!item || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault(); const list = items(), index = list.indexOf(item), other = list[index + (event.key === 'ArrowUp' ? -1 : 1)]
    if (!other) return
    nav.insertBefore(item, event.key === 'ArrowUp' ? other : other.nextSibling); save(); item.focus({ preventScroll: true })
  }
  // A grip also supports ordinary pointer drags in embedded WebViews, whose
  // native HTML link drag/drop can be handled by the outer host instead.
  let pointer: { id: number; x: number; y: number; grip: HTMLElement } | undefined
  const pointerStart = (event: PointerEvent) => {
    const grip = (event.target as Element | null)?.closest<HTMLElement>('.dt-matter-grip'), item = target(event)
    if (!grip || !item || event.button !== 0) return
    event.preventDefault(); original = items().map(item => item.dataset.matterId!); moved = false; dragging = item
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, grip }
    grip.setPointerCapture?.(event.pointerId)
  }
  const pointerMove = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId || !dragging) return
    if (!moved && Math.hypot(event.clientX-pointer.x, event.clientY-pointer.y) < 5) return
    event.preventDefault(); const element = document.elementFromPoint(event.clientX,event.clientY)
    const item = element?.closest<HTMLAnchorElement>('a[data-matter-id]')
    if (!item || !nav.contains(item) || item === dragging) return
    clear(); dragging.classList.add('is-dragging'); item.classList.add('is-drop-target')
    const box = item.getBoundingClientRect()
    nav.insertBefore(dragging,event.clientY > box.top+box.height/2 ? item.nextSibling : item); moved = true
  }
  const pointerEnd = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId) return
    if (event.type === 'pointercancel') end()
    else { if (moved) save(); clear(); dragging = undefined }
    suppressClickUntil = Date.now()+400; pointer = undefined
  }
  nav.addEventListener('pointerdown',pointerStart); document.addEventListener('pointermove',pointerMove); document.addEventListener('pointerup',pointerEnd); document.addEventListener('pointercancel',pointerEnd)
  nav.addEventListener('dragstart', start); nav.addEventListener('dragover', over); nav.addEventListener('drop', drop); nav.addEventListener('dragend', end); nav.addEventListener('click', click, true); nav.addEventListener('keydown', keys)
  return () => { end(); pointer = undefined; nav.removeEventListener('pointerdown',pointerStart); document.removeEventListener('pointermove',pointerMove); document.removeEventListener('pointerup',pointerEnd); document.removeEventListener('pointercancel',pointerEnd); nav.removeEventListener('dragstart', start); nav.removeEventListener('dragover', over); nav.removeEventListener('drop', drop); nav.removeEventListener('dragend', end); nav.removeEventListener('click', click, true); nav.removeEventListener('keydown', keys); notice.remove() }
}

const drawerTitles: Record<string, string> = { materials: '信息源', progress: '当前工作', results: '成果与依据', questions: '待确认判断',
  work: '记录与依据', skills: '技能与依据', advanced: '核验与历史' }

function drawerLabel(url: URL, label?: string | null): string {
  const params = url.searchParams, view = params.get('view')!
  if (params.has('session')) return '会话详情'
  if (params.has('fromReview')) return '原结果与依据'
  if (params.get('skillAction') === 'trial') return '技能试用'
  if (view === 'progress' && !url.hash) return '当前工作'
  if (view === 'results' && url.hash === '#change-impact') return '成果复核'
  if (view === 'questions') return '待补充问题'
  if (view === 'materials') {
    if (params.get('sourceDetail') === 'coverage') return '材料读取与缺口'
    if (params.get('sourceDetail') === 'reception') return '持续收件设置'
    if (params.has('source')) return '材料预览'
    if (params.has('sourceChat')) return '群材料'
    const category = params.get('sourceCategory') as keyof typeof sourceCategories | null
    if (category) return category === 'feishu' ? '飞书会话' : sourceCategories[category]
  }
  return label ?? drawerTitles[view] ?? '详情'
}

export function detailTarget(raw: string, location: Location): URL | undefined {
  try {
    const url = new URL(raw, location.href)
    if (url.protocol !== location.protocol || url.host !== location.host || url.username || url.password
      || url.pathname !== WORKBENCH || !workspaceTarget(url.pathname + url.search + url.hash)
      || !Object.hasOwn(drawerTitles, url.searchParams.get('view') ?? '')
      || url.searchParams.get('case') !== new URL(location.href).searchParams.get('case') || !url.searchParams.get('case')) return
    url.searchParams.delete('panel')
    // Older reading-coverage bookmarks pointed into the sources landing page.
    if (url.hash === '#read-coverage' && url.searchParams.get('view') === 'materials'
      && !url.searchParams.has('sourceCategory') && !url.searchParams.has('sourceDetail'))
      url.searchParams.set('sourceDetail', 'coverage')
    return url
  } catch { return }
}

/** Keyboard and inline send share the original command, CSRF, validation and idempotency key. */
export function attachDelegationComposer(document: Document, options: { notice?: (text: string) => void; onSent?: () => void } = {}) {
  const child = document.defaultView
  if (!child) return () => {}
  const composing = new WeakSet<HTMLTextAreaElement>()
  const pending = new WeakMap<HTMLFormElement, string>(), busy = new WeakSet<HTMLFormElement>()
  let alive = true
  const notice = (text: string) => { if (alive) options.notice?.(text) }
  const showSources = (form: HTMLFormElement) => {
    const indicator = form.querySelector<HTMLElement>('[data-tacit-source-count]')
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!indicator || !button) return 0
    const source = form.querySelector<HTMLTextAreaElement>('textarea[name="source"]')
    const lines = new Set(source?.value.split('\n').map(line => line.trim()).filter(Boolean))
    const count = lines.size + Number(!!form.querySelector<HTMLInputElement>('[data-tacit-feishu-chip] [name=connection]')?.value)
    const label = button.dataset.tacitSendLabel ??= button.getAttribute('aria-label') ?? ''
    indicator.hidden = count === 0
    indicator.textContent = count ? `待发送 · ${count} 条` : ''
    button.setAttribute('aria-label', count ? `${label}（含 ${count} 条信息源）` : label)
    return count
  }
  const sourcesChanged = (event: Event) => {
    const target = event.target
    if (!(target instanceof child.Element)) return
    const form = target.matches('textarea[name="source"], form.wb-delegation-form')
      ? target.closest<HTMLFormElement>('form.wb-delegation-form') : null
    if (form) showSources(form)
  }
  const messageField = (target: EventTarget | null) => target instanceof child.HTMLTextAreaElement
    && target.matches('form.wb-delegation-form textarea[name="message"]') ? target : undefined
  const start = (event: Event) => { const field = messageField(event.target); if (field) composing.add(field) }
  const end = (event: Event) => { const field = messageField(event.target); if (field) composing.delete(field) }
  const keys = (event: KeyboardEvent) => {
    const field = messageField(event.target), form = field?.form
    if (!field || !form || event.defaultPrevented || event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
      || event.isComposing || event.keyCode === 229 || composing.has(field)) return
    const action = new URL(form.action, child.location.href)
    if (form.method.toLowerCase() !== 'post' || action.origin !== child.location.origin || action.pathname !== '/tacit/delegation/submit') return
    event.preventDefault()
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (event.repeat || field.disabled || field.readOnly || !button || button.disabled || !field.value.trim()) return
    form.requestSubmit(button)
  }
  const send = async (form: HTMLFormElement, caseId: string) => {
    const field = form.querySelector<HTMLTextAreaElement>('textarea[name="message"]')!, source = form.querySelector<HTMLTextAreaElement>('textarea[name="source"]')
    const controls = [...form.querySelectorAll<HTMLButtonElement>('button[type=submit]')].map(button => ({ button, disabled: button.disabled }))
    const fresh = new URLSearchParams([...new child.FormData(form)].map(([key, value]) => [key, String(value)])).toString()
    const payload = pending.get(form) ?? fresh, sent = new URLSearchParams(payload)
    if (pending.has(form) && payload !== fresh) notice('先核对上一条消息的发送结果；当前新输入会保留，不会自动发送。')
    pending.set(form, payload); busy.add(form); controls.forEach(({ button }) => { button.disabled = true }); form.setAttribute('aria-busy', 'true')
    let confirmed = false
    try {
      const response = await fetch(new URL('/tacit/delegation/submit', child.location.href), { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-tacit-request': '1' }, body: payload })
      if (!response.ok) {
        if (response.status < 500) pending.delete(form)
        let value: { error?: string } = {}; try { value = await response.json() } catch { /* Do not render an HTML login/error document. */ }
        throw new Error(value.error || (response.status === 401 ? '登录已失效，请恢复登录后再发送；输入已保留。' : '消息未确认发送，输入已保留。'))
      }
      const value = await response.json()
      const target = typeof value.target === 'string' && workspaceTarget(value.target), url = target && new URL(target, child.location.href)
      if (value.caseId !== caseId || !Number.isSafeInteger(value.caseRevision) || value.caseRevision < 1 || typeof value.messageRevisionId !== 'string'
        || !url || url.searchParams.get('case') !== caseId || url.pathname !== WORKBENCH) throw new Error('发送回执无法确认；原输入与提交标识保留，可重试核对。')
      confirmed = true; pending.delete(form)
      if (!alive || !form.isConnected) return
      if (field.value === sent.get('message')) field.value = ''
      if (source && source.value === sent.get('source')) source.value = ''
      for (const chip of form.querySelectorAll('[data-tacit-feishu-chip]')) {
        const connection = chip.querySelector<HTMLInputElement>('[name=connection]')
        const observe = chip.querySelector<HTMLInputElement>('[name=observe]')
        if (connection?.value === sent.get('connection') && (observe?.checked ? observe.value : null) === sent.get('observe')) chip.remove()
      }
      if (!showSources(form)) form.querySelector('[data-tacit-composer-sources]')?.removeAttribute('open')
      form.querySelector<HTMLInputElement>('[name=key]')!.value = child.crypto.randomUUID()
      form.querySelector<HTMLInputElement>('[name=expectedRevision]')!.value = String(value.caseRevision)
      try { await syncWorkbenchContent(document, target!, new AbortController().signal, () => alive && form.isConnected) }
      catch { notice('消息已保存，对话暂未同步；系统会继续更新，请勿重复发送。') }
      if (alive && document.activeElement === field) field.focus({ preventScroll: true })
      options.onSent?.()
    } catch (error) {
      if (!confirmed) notice((error instanceof Error ? error.message : '网络中断，发送结果待核对。') + (pending.has(form) ? ' 再次发送会使用原提交标识核对，不会重复派发。' : ''))
    } finally {
      busy.delete(form)
      if (alive) { form.removeAttribute('aria-busy'); controls.forEach(({ button, disabled }) => { button.disabled = disabled }) }
    }
  }
  const submitted = (event: Event) => {
    const form = event.target
    if (!(form instanceof child.HTMLFormElement) || !form.matches('form.wb-delegation-form') || event.defaultPrevented) return
    const action = new URL(form.action, child.location.href), caseId = form.querySelector<HTMLInputElement>('[name=caseId]')?.value
    // Creating a new workspace retains its existing navigation; follow-up messages stay in this document.
    if (!caseId || caseId !== new URL(child.location.href).searchParams.get('case') || form.method.toLowerCase() !== 'post'
      || action.origin !== child.location.origin || action.pathname !== '/tacit/delegation/submit') return
    event.preventDefault()
    if (busy.has(form) || !form.checkValidity()) return
    void send(form, caseId)
  }
  document.querySelectorAll<HTMLFormElement>('form.wb-delegation-form').forEach(showSources)
  document.addEventListener('input', sourcesChanged)
  document.addEventListener('submit', submitted); document.addEventListener('keydown', keys); document.addEventListener('compositionstart', start); document.addEventListener('compositionend', end)
  return () => { alive = false; document.removeEventListener('input', sourcesChanged); document.removeEventListener('submit', submitted); document.removeEventListener('keydown', keys); document.removeEventListener('compositionstart', start); document.removeEventListener('compositionend', end) }
}

/** Local presentation state only. Live snapshots can replace cards without replacing filters or message drafts. */
export function attachOutputWorkspace(document: Document) {
  const child = document.defaultView, workspace = document.querySelector<HTMLElement>('.dt-workspace'), results = document.querySelector<HTMLElement>('.dt-results')
  if (!child || !workspace || !results?.querySelector('[data-tacit-output-tab]')) return () => {}
  const media = child.matchMedia?.('(max-width:1100px)')
  const caseId = new URL(child.location.href).searchParams.get('case')
  const chatKey = caseId ? 'deeptacit.chat-open.v1:' + caseId : undefined
  let savedChat: string | null = null
  try { if (chatKey) savedChat = child.sessionStorage.getItem(chatKey) } catch { /* Presentation storage must never block messages. */ }
  let chat = savedChat === '1' ? true : savedChat === '0' ? false : child.location.hash === '#delegation-conversation' || !media?.matches
  let chatRevealed = chat, tab = 'knowledge', filter = 'all', lifecycle = 'active', search = '', lastSettingsTrigger: HTMLElement | undefined
  let searchOpen = false
  const modes: Record<string, string> = { knowledge: 'list', skills: 'list' }
  const chatPanel = document.querySelector<HTMLElement>('#dt-conversation-panel')
  const settings = document.querySelector<HTMLDialogElement>('.dt-settings-dialog')
  const apply = () => {
    workspace.classList.toggle('dt-chat-open', chat); workspace.classList.toggle('chat-open', chat); workspace.classList.toggle('dt-chat-collapsed', !chat); workspace.classList.toggle('chat-collapsed', !chat)
    document.querySelector('[data-tacit-chat-toggle]')?.setAttribute('aria-expanded', String(chat))
    for (const button of results.querySelectorAll<HTMLElement>('[data-tacit-output-tab]')) {
      const active = button.dataset.tacitOutputTab === tab
      button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1
    }
    for (const panel of results.querySelectorAll<HTMLElement>('[data-tacit-output-panel]')) panel.hidden = panel.dataset.tacitOutputPanel !== tab
    for (const controls of results.querySelectorAll<HTMLElement>('[data-output-view-controls]')) controls.hidden = controls.dataset.outputViewControls !== tab
    const tools = results.querySelector<HTMLElement>('.dt-output-tools'); if (tools) tools.hidden = tab !== 'knowledge' || modes.knowledge === 'graph'
    const field = results.querySelector<HTMLInputElement>('[data-tacit-knowledge-search]'); if (field) field.hidden = !searchOpen || modes.knowledge === 'graph'
    results.querySelector('[data-tacit-search-toggle]')?.setAttribute('aria-expanded', String(searchOpen))
    for (const item of results.querySelectorAll<HTMLElement>('[data-output-list]')) item.hidden = modes[item.dataset.outputList!] === 'graph'
    for (const item of results.querySelectorAll<HTMLElement>('[data-output-graph]')) item.hidden = modes[item.dataset.outputGraph!] !== 'graph'
    for (const item of results.querySelectorAll<HTMLElement>('[data-output-view]')) { const [kind, mode] = item.dataset.outputView!.split(':'); item.setAttribute('aria-pressed', String(modes[kind!] === mode)) }
    let visible = 0
    for (const card of results.querySelectorAll<HTMLElement>('[data-knowledge-state]')) {
      const matchesFilter = filter === 'verified' ? card.dataset.knowledgeState === 'verified'
        : filter !== 'partial' || card.hasAttribute('data-knowledge-needs-supplement')
      card.hidden = (card.dataset.knowledgeLifecycle ?? 'active') !== lifecycle || !matchesFilter || !(card.dataset.knowledgeSearch ?? '').toLocaleLowerCase().includes(search.toLocaleLowerCase())
      if (!card.hidden) visible++
    }
    for (const button of results.querySelectorAll<HTMLElement>('[data-knowledge-lifecycle-filter]')) button.setAttribute('aria-pressed', String(button.dataset.knowledgeLifecycleFilter === lifecycle))
    for (const button of results.querySelectorAll<HTMLElement>('[data-knowledge-filter]')) button.setAttribute('aria-pressed', String(button.dataset.knowledgeFilter === filter))
    const empty = results.querySelector<HTMLElement>('[data-tacit-no-matches]'); if (empty) empty.hidden = visible > 0 || !results.querySelector('[data-knowledge-state]')
  }
  const toggleChat = (open: boolean, focus = false) => {
    chat = open
    try { if (chatKey) child.sessionStorage.setItem(chatKey, open ? '1' : '0') } catch { /* Keep this page usable without storage. */ }
    apply()
    if (open && !chatRevealed) { const log = chatPanel?.querySelector('.wb-conversation'); if (log) log.scrollTop = log.scrollHeight; chatRevealed = true }
    if (focus) (open ? chatPanel?.querySelector<HTMLElement>('textarea[name="message"]') : document.querySelector<HTMLElement>('[data-tacit-chat-toggle]'))?.focus({ preventScroll: true })
  }
  const clicked = (event: MouseEvent) => {
    const target = event.target as Element | null
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const button = target?.closest<HTMLElement>('[data-tacit-search-toggle],[data-output-view],[data-tacit-output-tab],[data-knowledge-filter],[data-knowledge-lifecycle-filter],[data-tacit-chat-toggle],[data-tacit-chat-close],[data-tacit-use-knowledge],[data-tacit-open-settings],[data-tacit-close-settings]')
    if (!button) return
    event.preventDefault()
    if (button.hasAttribute('data-tacit-search-toggle')) { searchOpen = !searchOpen; apply(); if (searchOpen) results.querySelector<HTMLElement>('[data-tacit-knowledge-search]')?.focus({ preventScroll: true }); return }
    if (button.dataset.outputView) { const [kind, mode] = button.dataset.outputView.split(':'); if (kind && mode) modes[kind] = mode; apply(); return }
    if (button.hasAttribute('data-tacit-open-settings')) { lastSettingsTrigger = button; settings?.showModal(); return }
    if (button.hasAttribute('data-tacit-close-settings')) { settings?.close(); lastSettingsTrigger?.focus({ preventScroll: true }); return }
    if (button.hasAttribute('data-tacit-chat-toggle')) { toggleChat(!chat, true); return }
    if (button.hasAttribute('data-tacit-chat-close')) { toggleChat(false, true); return }
    if (button.dataset.tacitOutputTab) tab = button.dataset.tacitOutputTab
    if (button.dataset.knowledgeLifecycleFilter) lifecycle = button.dataset.knowledgeLifecycleFilter
    if (button.dataset.knowledgeFilter) filter = button.dataset.knowledgeFilter
    if (button.dataset.tacitUseKnowledge) {
      const field = chatPanel?.querySelector<HTMLTextAreaElement>('textarea[name="message"]')
      if (field) {
        // Append to an existing unsent message. Selecting knowledge never sends it or overwrites a draft.
        field.value = [field.value, button.dataset.tacitUseKnowledge].filter(Boolean).join('\n\n')
        field.dispatchEvent(new child.Event('input', { bubbles: true }))
        button.closest<HTMLDialogElement>('dialog.dt-drawer')?.close()
        toggleChat(true, true)
      }
    }
    apply()
  }
  const input = (event: Event) => { const field = event.target as HTMLInputElement; if (field.matches('[data-tacit-knowledge-search]')) { search = field.value.trim(); apply() } }
  const keys = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement
    if (event.key === 'Escape' && chat && media?.matches && !document.querySelector('dialog[open]')) { event.preventDefault(); toggleChat(false, true) }
    if (!target.matches('[data-tacit-output-tab]') || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const tabs = Array.from(results.querySelectorAll<HTMLElement>('[data-tacit-output-tab]')), index = tabs.indexOf(target)
    const next = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!
    tab = next.dataset.tacitOutputTab!; apply(); next.focus({ preventScroll: true })
  }
  const resize = () => toggleChat(!media?.matches)
  const observer = new child.MutationObserver(apply); observer.observe(results, { childList: true, subtree: true })
  document.addEventListener('click', clicked); document.addEventListener('input', input); document.addEventListener('keydown', keys); media?.addEventListener('change', resize)
  apply()
  return () => { observer.disconnect(); document.removeEventListener('click', clicked); document.removeEventListener('input', input); document.removeEventListener('keydown', keys); media?.removeEventListener('change', resize); if (settings?.open) settings.close() }
}

/** Keep exact node details and expose all directly recorded connections. */
function completeGraphDetail(detail: HTMLElement, graph: Element, id: string, trace: boolean, panelRoot: Element = graph) {
  const document = detail.ownerDocument
  const section = document.createElement('section'); section.setAttribute('data-graph-trace-content', '')
  const heading = (text: string) => { const h = document.createElement('h4'); h.textContent = text; section.append(h) }
  if (trace) heading('业务内容 · 引用原文')
  const excerpts = new Set<string>()
  for (const citation of trace ? detail.querySelectorAll('blockquote') : []) {
    const text = citation.querySelector('details > p')?.textContent ?? citation.querySelector('p:not(.meta)')?.textContent
    if (!text || excerpts.has(text)) continue
    excerpts.add(text)
    const quote = document.createElement('blockquote'), body = document.createElement('p'); body.textContent = text; quote.append(body)
    const locator = citation.querySelector('p.meta:nth-of-type(3)'), original = citation.querySelector('a')
    if (locator) quote.append(locator.cloneNode(true))
    if (original) quote.append(original.cloneNode(true))
    section.append(quote)
  }
  if (trace && !excerpts.size) { const p = document.createElement('p'); p.textContent = '该轨迹尚未附可展开的原文片段。'; section.append(p) }
  const related = new Set<string>()
  for (const edge of graph.querySelectorAll<HTMLElement>('[data-from][data-to]')) {
    const other = edge.dataset.from === id ? edge.dataset.to : edge.dataset.to === id ? edge.dataset.from : undefined
    if (other) related.add(other)
  }
  const panels = new Map(Array.from(panelRoot.querySelectorAll<HTMLElement>('[data-work-panel]'), panel => [panel.dataset.workPanel, panel]))
  for (const [kind, label] of [['trace', '关联业务轨迹'], ['event', '关联工作事件'], ['decision', '关联决策'], ['knowledge', '关联知识'], ['material', '引用材料与原件'], ['relation', '关联关系记录']]) {
    const nodes = Array.from(graph.querySelectorAll<HTMLElement>('[data-node]')).filter(node => node.classList.contains(kind!) && related.has(node.dataset.node!))
    if (!nodes.length) continue
    heading(label!)
    for (const node of nodes) {
      const panel = panels.get(node.dataset.node)
      if (!panel) continue
      const item = document.createElement('article'), title = document.createElement('strong')
      title.textContent = panel.querySelector('h3')?.textContent ?? '关联记录'; item.append(title)
      const body = Array.from(panel.querySelectorAll('h4')).find(h => h.textContent === '内容')?.nextElementSibling
      if (body) item.append(body.cloneNode(true))
      const more = document.createElement('details'), summary = document.createElement('summary')
      summary.textContent = '依据、限制与版本'; more.append(summary)
      const copy = panel.cloneNode(true) as HTMLElement; copy.hidden = false; copy.removeAttribute('data-work-panel'); more.append(copy); item.append(more)
      section.append(item)
    }
  }
  const anchor = detail.querySelector('.wg-freshness') ?? detail.querySelector('h3')
  if (trace && anchor) anchor.after(section); else detail.append(section)
}

const graphDrawerStyles = `
.dt-graph-drawer-host{position:relative}
.dt-shell .dt-drawer.dt-graph-drawer{position:absolute;inset:0 0 0 auto;margin:0;width:min(460px,70%);max-width:100%;height:100%;max-height:100%;min-height:0;box-sizing:border-box;border:0;border-left:1px solid #dce5d5;border-radius:0;background:#fff;box-shadow:-8px 0 24px #263d2914;z-index:5;overflow:hidden;animation:dt-graph-enter .18s ease-out}
.dt-shell .dt-drawer.dt-graph-drawer[open]{display:flex;flex-direction:column}
.dt-shell .dt-graph-drawer .dt-drawer-header{height:52px;padding:0 16px;flex:none}
.dt-shell .dt-graph-drawer .dt-drawer-header h2{font-size:13px}
.dt-shell .dt-graph-drawer .dt-drawer-content{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px;scrollbar-gutter:stable}
.dt-shell .dt-graph-drawer .dt-drawer-content>.wg-inspector{display:block!important;max-height:none!important;height:auto!important;overflow:visible;margin:0;padding:0;border:0}
.dt-shell .dt-graph-drawer .dt-drawer-content p,.dt-shell .dt-graph-drawer .dt-drawer-content li{overflow-wrap:anywhere;font-size:12px;line-height:1.8}
.dt-shell .dt-graph-drawer .dt-drawer-content pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:none}
@keyframes dt-graph-enter{from{transform:translateX(20px);opacity:0}to{transform:translateX(0);opacity:1}}
@media(prefers-reduced-motion:reduce){.dt-shell .dt-drawer.dt-graph-drawer{animation:none}}
`

export function attachConversationWorkspace(document: Document, hasDirectoryPicker = false, composerOptions: Parameters<typeof attachDelegationComposer>[1] = {}, onNavigate?: (target: string) => void) {
  const child = document.defaultView, root = document.documentElement
  const noop = { cleanup() {}, isInteracting: () => false }
  if (!child || !root.hasAttribute('data-tacit-surface')) return noop
  root.setAttribute('data-tacit-embedded', '')
  const logos = () => restoreConversationLogos(document)
  logos()
  const releaseMatterOrder = attachMatterOrder(document)
  const releaseOutputs = attachOutputWorkspace(document)
  const releaseComposer = attachDelegationComposer(document, composerOptions)
  const releaseKnowledge = attachKnowledgeManagement(document)
  const releaseSourceReceipts = attachSourceReceipts(document, new URL(child.location.href).searchParams.get('case') ?? '')
  const log = document.querySelector('.wb-conversation'); if (log) log.scrollTop = log.scrollHeight
  const dialog = document.querySelector<HTMLDialogElement>('.dt-drawer'), content = dialog?.querySelector<HTMLElement>('.dt-drawer-content')
  if (!document.querySelector('.dt-workspace') || !dialog || !content || typeof dialog.showModal !== 'function') return { ...noop, cleanup: () => { releaseMatterOrder(); releaseOutputs(); releaseComposer(); releaseKnowledge(); releaseSourceReceipts() } }
  const title = dialog.querySelector<HTMLElement>('#dt-drawer-title')!
  // Remove the former escape link on already-rendered documents as well.
  dialog.querySelector('[data-tacit-drawer-full]')?.remove()
  const closeButton = dialog.querySelector<HTMLButtonElement>('[data-tacit-drawer-close]')!
  const backButton = dialog.querySelector<HTMLButtonElement>('[data-tacit-drawer-back]')!
  const backLabel = backButton.querySelector('span')!
  const message = dialog.querySelector<HTMLElement>('.dt-drawer-message')!
  const home = document.createComment('graph drawer return position'); dialog.before(home)
  const drawerStyle = document.createElement('style'); drawerStyle.textContent = graphDrawerStyles; document.head.append(drawerStyle)
  let graphHost: HTMLElement | undefined
  let movingDrawer = false
  const restoreDrawer = () => {
    if (!graphHost) return
    if (dialog.open) { movingDrawer = true; dialog.close(); movingDrawer = false }
    home.after(dialog); graphHost.classList.remove('dt-graph-drawer-host'); graphHost = undefined
    dialog.classList.remove('dt-graph-drawer')
  }
  const openGraphDrawer = (graph: Element) => {
    const host = graph.querySelector<HTMLElement>('.wg-body') ?? graph as HTMLElement
    if (graphHost !== host) {
      restoreDrawer()
      if (dialog.open) { movingDrawer = true; dialog.close(); movingDrawer = false }
      graphHost = host; host.classList.add('dt-graph-drawer-host'); host.append(dialog)
      dialog.classList.add('dt-graph-drawer')
    }
    // Non-modal: the canvas stays usable and selecting another node replaces details.
    if (!dialog.open) dialog.show()
  }
  let alive = true, flight: AbortController | undefined, target = '', trigger: HTMLElement | undefined, release = () => {}, cue: ReturnType<typeof setTimeout> | undefined
  let continuingWork = false
  type DrawerPage = {
    id: number; url: URL; label: string; previous?: DrawerPage; graphLink?: HTMLAnchorElement
    scroll?: number; disclosures?: boolean[]; savedContent?: ChildNode[]
    scrollRegions?: number[]; returnActivity?: HTMLAnchorElement; returnLink?: { href: string; index: number }
    parent?: { url: URL; label: string }
  }
  const pages = new Map<number, DrawerPage>(), scope = String(Date.now()) + ':' + Math.random()
  let currentPage: DrawerPage | undefined, displayedPage: DrawerPage | undefined, nextPage = 0
  // Entries in the workbench iframe share the browser's normal Back/Forward history.
  // Keep its URL on the overview so restoring a drawer never reloads it.
  const recordHistory = (page: DrawerPage | undefined, push = false) => {
    const state = { ...child.history.state, tacitDrawer: { scope, id: page?.id ?? 0 } }
    if (push) child.history.pushState(state, '')
    else child.history.replaceState(state, '')
  }
  const dirty = () => Array.from(content.querySelectorAll('input,textarea,select')).some(element => {
    const field = element as HTMLInputElement
    if (field.type === 'hidden' || field.hasAttribute('data-work-ui') || field.closest('form[data-source-search]')) return false
    if (field.tagName === 'SELECT') { const select = element as HTMLSelectElement, defaults = Array.from(select.options).filter(option => option.defaultSelected); if (!select.multiple && !defaults.length && select.options[0]) defaults.push(select.options[0]); return JSON.stringify(Array.from(select.selectedOptions).map(option => option.value)) !== JSON.stringify(defaults.map(option => option.value)) }
    return field.type === 'checkbox' || field.type === 'radio' ? field.checked !== field.defaultChecked : field.value !== field.defaultValue
  })
  let hintTimer: ReturnType<typeof setTimeout> | undefined
  const clearHint = () => {
    clearTimeout(hintTimer)
    hintTimer = undefined
    message.hidden = true
    message.textContent = ''
  }
  const hint = (text: string, duration?: number) => {
    clearTimeout(hintTimer)
    hintTimer = undefined
    message.hidden = false
    message.textContent = text
    if (duration !== undefined) hintTimer = setTimeout(clearHint, duration)
  }
  const savePosition = () => {
    if (!displayedPage) return
    displayedPage.scroll = content.scrollTop
    displayedPage.scrollRegions = Array.from(content.querySelectorAll('.wb-activities,.coverage-gap-scroll,.materials-review-scroll'), node => node.scrollTop)
    displayedPage.disclosures = Array.from(content.querySelectorAll('details')).map(detail => detail.open)
    // Browser Back cannot be canceled. Keep edited fields attached to their
    // original DOM, and keep the exact work list open behind a session detail.
    displayedPage.savedContent = dirty() || displayedPage.returnActivity ? Array.from(content.childNodes) : undefined
  }
  const updateBack = () => {
    const previous = currentPage?.previous, parent = currentPage?.parent
    const label = (previous?.label === '信息源' ? '全部信息源' : previous?.label) ?? parent?.label ?? ''
    backButton.hidden = !label
    backLabel.textContent = label
    backButton.setAttribute('aria-label', label ? '返回「' + label + '」' : '')
  }
  const linksTo = (href: string) => Array.from(content.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(link => link.getAttribute('href') === href)
  const reveal = (hash: string) => {
    if (!hash) return
    let id: string; try { id = decodeURIComponent(hash.slice(1)) } catch { return }
    const node = Array.from(content.querySelectorAll<HTMLElement>('[id]')).find(item => item.id === id)
    if (!node) return
    if (id === 'knowledge-management' && node.hasAttribute('popover') && typeof node.showPopover === 'function') {
      if (!node.matches(':popover-open')) node.showPopover()
      return
    }
    for (let parent = node.parentElement; parent && parent !== content; parent = parent.parentElement) if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true
    node.scrollIntoView?.({ block: 'start' })
    if (['skill-draft-history', 'business-skills'].includes(id)) {
      const exact = id === 'business-skills' ? content.querySelector<HTMLElement>('#skill-draft-history') ?? node : node
      exact.classList.add('wb-anchor-highlight'); clearTimeout(cue); cue = setTimeout(() => exact.classList.remove('wb-anchor-highlight'), 5000)
    }
  }
  const remember = (url: URL) => { if (dialog.open) onNavigate?.(url.pathname + url.search + url.hash) }
  const mountContent = (caseId: string) => {
    logos()
    const graph = attachWorkCanvas(document, next => {
      const safe = detailTarget(next, child.location)
      if (safe) {
        target = safe.href
        if (displayedPage) displayedPage.url = safe
        remember(safe)
      }
    }, () => target, content)
    const compilation = attachSkillCompilation(document)
    const receipts = attachSourceReceipts(document, caseId)
    release = () => { graph(); compilation(); receipts() }
  }
  const restorePosition = (page: DrawerPage) => {
    content.querySelectorAll('details').forEach((detail, index) => {
      if (page.disclosures?.[index] !== undefined) detail.open = page.disclosures[index]!
    })
    content.scrollTop = page.scroll ?? 0
    content.querySelectorAll('.wb-activities,.coverage-gap-scroll,.materials-review-scroll').forEach((node, index) => {
      if (page.scrollRegions?.[index] !== undefined) node.scrollTop = page.scrollRegions[index]!
    })
  }
  const load = async (url: URL, label: string, refresh = false) => {
    const next = url.href
    const page = currentPage
    const graph = url.searchParams.has('graphRecord') && page?.graphLink?.isConnected ? page.graphLink.closest('[data-work-explorer]') : undefined
    if (!refresh) {
      if (graph) openGraphDrawer(graph)
      else restoreDrawer()
      release(); release = () => {}; clearTimeout(cue)
      displayedPage = undefined
      title.textContent = label; clearHint()
      content.innerHTML = '<p class="dt-drawer-loading" role="status">正在读取已保存的内容…</p>'
      if (!dialog.open) dialog.showModal()
    }
    flight?.abort()
    const request = new AbortController(); flight = request; target = next
    url = new URL(next); url.hash = ''; url.searchParams.set('panel', '1')
    try {
      const response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'text/html' }, signal: request.signal })
      if (!response.ok || !(response.headers.get('content-type') ?? '').includes('text/html')) throw new Error('detail unavailable')
      const parsed = new child.DOMParser().parseFromString(await response.text(), 'text/html')
      const main = parsed.querySelector('main[data-tacit-detail-view][data-tacit-detail-case]')
      if (!main || main.getAttribute('data-tacit-detail-case') !== url.searchParams.get('case') || main.getAttribute('data-tacit-detail-view') !== url.searchParams.get('view')
        || main.getAttribute('data-tacit-detail-session') !== url.searchParams.get('session')
        || main.querySelector('script,iframe,object,embed,base,meta,link,style') || Array.from(main.querySelectorAll('*')).some(node => Array.from(node.attributes).some(attr => /^on/i.test(attr.name)))) throw new Error('invalid detail document')
      // Older hosts omit status from progress panels. Use the same validated,
      // read-only status contract so a client-only upgrade keeps details live.
      if (url.searchParams.get('view') === 'progress' && !url.searchParams.has('session') && !main.querySelector('[data-tacit-live-status]')) {
        try {
          const statusUrl = new URL(WORKBENCH + '/status', url)
          statusUrl.searchParams.set('case', url.searchParams.get('case')!)
          const response = await fetch(statusUrl.href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' }, signal: request.signal })
          if (!response.ok) throw new Error('Status unavailable')
          const value: unknown = await response.json()
          const status = value && typeof value === 'object' && 'status' in value ? value.status : undefined
          if (!isWorkbenchStatus(status) || status.caseId !== url.searchParams.get('case')) throw new Error('Invalid detail status')
          const template = parsed.createElement('template'); template.innerHTML = renderWorkbenchStatus(status)
          main.prepend(template.content)
        } catch {
          if (request.signal.aborted) return
          hint('实时状态暂时无法读取，下面显示已保存工作记录。')
        }
      }
      if (!alive || request.signal.aborted) return
      const parentLink = main.querySelector<HTMLAnchorElement>('a[data-tacit-drawer-parent]')
      const parentHref = parentLink?.getAttribute('href'), parentLabel = parentLink?.getAttribute('data-tacit-drawer-parent')
      const parentUrl = parentHref ? detailTarget(parentHref, child.location) : undefined
      if (page) page.parent = parentUrl && parentLabel ? { url: parentUrl, label: parentLabel } : undefined
      parentLink?.remove()
      const scroll = content.scrollTop
      if (refresh) { release(); clearTimeout(cue) }
      content.replaceChildren(...Array.from(main.childNodes).map(node => document.importNode(node, true)))
      const relatedPanels = content.querySelector('[data-graph-related-panels]')
      const graphDetail = content.querySelector<HTMLElement>('[data-graph-detail]')
      if (graph && graphDetail && relatedPanels && graphDetail.dataset.graphDetail === url.searchParams.get('selected')) {
        graphDetail.classList.add('wg-inspector')
        completeGraphDetail(graphDetail, graph, graphDetail.dataset.graphDetail!, page?.graphLink?.classList.contains('trace') ?? false, relatedPanels)
      }
      relatedPanels?.remove()
      if (!hasDirectoryPicker) for (const button of content.querySelectorAll<HTMLButtonElement>('[data-tacit-directory-picker]')) { button.hidden = true; button.disabled = true; const hint = document.createElement('p'); hint.className = 'muted'; hint.textContent = '可在上方粘贴授权目录的完整路径。'; button.after(hint) }
      displayedPage = page
      updateBack()
      mountContent(url.searchParams.get('case')!)
      const visible = new URL(next)
      if (refresh && !url.searchParams.has('session')) content.scrollTop = scroll
      else if (page?.scroll !== undefined) restorePosition(page)
      else { content.scrollTop = 0; reveal(visible.hash) }
      remember(visible)
      const returned = !refresh && page?.returnLink && linksTo(page.returnLink.href)[page.returnLink.index]
      if (returned) returned.focus({ preventScroll: true })
      else if (!refresh && url.searchParams.has('session')) (content.querySelector<HTMLElement>('#work-session-heading') ?? closeButton).focus({ preventScroll: true })
      else if (dialog.open && !dialog.contains(document.activeElement)) closeButton.focus({ preventScroll: refresh })
      return true
    } catch {
      if (!alive || request.signal.aborted) return
      if (!refresh) {
        content.innerHTML = '<p role="alert">详情暂时无法读取，请关闭后重试。已有内容和任务没有改变。</p>'
        target = ''
      }
      return false
    } finally { if (flight === request) flight = undefined }
  }
  const refreshProgress = () => {
    if (!target || continuingWork || flight) return
    if (dirty()) { hint('请先提交或清空侧栏中尚未保存的内容，再刷新进度。'); return }
    const current = new URL(target)
    const subject = current.searchParams.has('session') ? '详情' : '进度'
    if (subject === '详情') savePosition()
    hint('正在刷新' + subject + '…')
    void load(current, title.textContent || '当前工作', true).then(loaded => {
      if (!alive || target !== current.href || loaded === undefined) return
      if (loaded) {
        hint(subject + '已刷新。', 2500)
        content.querySelector<HTMLElement>('a[data-tacit-refresh-progress], form[data-tacit-refresh-progress] button[type="submit"]')?.focus({ preventScroll: true })
      } else hint('暂时无法刷新' + subject + '，请稍后重试。')
    })
  }
  const submitRefresh = (event: SubmitEvent) => {
    const form = event.target
    if (event.defaultPrevented || !(form instanceof child.HTMLFormElement) || !form.matches('form[data-tacit-refresh-progress]') || form.method !== 'get' || !target) return
    event.preventDefault()
    refreshProgress()
  }
  const showPage = (page: DrawerPage) => {
    const graph = page.graphLink?.isConnected ? page.graphLink.closest('[data-work-explorer]') : undefined
    if (displayedPage === page && target === page.url.href && !flight) {
      if (graph) openGraphDrawer(graph)
      else if (!dialog.open) { restoreDrawer(); dialog.showModal() }
      restorePosition(page)
      remember(page.url)
      return
    }
    if (page.savedContent) {
      flight?.abort(); flight = undefined; release(); clearTimeout(cue)
      if (graph) openGraphDrawer(graph)
      else restoreDrawer()
      target = page.url.href; title.textContent = page.label; displayedPage = page
      clearHint()
      content.replaceChildren(...page.savedContent); page.savedContent = undefined
      mountContent(page.url.searchParams.get('case')!)
      if (!dialog.open) dialog.showModal()
      restorePosition(page); remember(page.url)
      const returned = page.returnActivity
      page.returnActivity = undefined
      ;(returned?.isConnected ? returned : closeButton).focus({ preventScroll: true })
      return
    }
    if (!graph || !page.graphLink || page.url.searchParams.has('graphRecord')) {
      if (flight && target === page.url.href) return
      void load(page.url, page.label)
      return
    }
    // Overview graph records already contain their exact revision's panel.
    const id = page.graphLink.getAttribute('data-graph-record')!
    const panel = Array.from(graph.querySelectorAll<HTMLElement>('[data-work-panel]')).find(panel => panel.dataset.workPanel === id)
    flight?.abort(); flight = undefined; release(); release = () => {}; clearTimeout(cue)
    target = page.url.href; displayedPage = page; title.textContent = page.label
    clearHint(); content.replaceChildren()
    if (panel) {
      const detail = panel.cloneNode(true) as HTMLElement
      detail.hidden = false; detail.removeAttribute('data-work-panel'); detail.classList.add('wg-inspector')
      detail.style.height = 'auto'; detail.style.border = '0'; detail.style.padding = '0'
      completeGraphDetail(detail, graph, id, page.graphLink.classList.contains('trace'))
      content.append(detail)
      for (const node of graph.querySelectorAll<HTMLElement>('[data-graph-record]')) node.classList.toggle('is-selected', node.getAttribute('data-graph-record') === id)
      graph.setAttribute('data-selected', id)
    } else hint('该节点的依据与版本暂时不可读取，请稍后重试。')
    openGraphDrawer(graph); restorePosition(page); remember(page.url)
    closeButton.focus({ preventScroll: true })
  }
  const visit = (url: URL, label: string, graphLink?: HTMLAnchorElement, initial = false) => {
    if (dirty() && url.href !== target) { hint('侧栏有尚未提交的内容，请先提交或清空修改后再切换。关闭侧栏会保留输入。'); return }
    if (currentPage?.url.href === url.href) {
      if (displayedPage === currentPage && dialog.open) reveal(url.hash)
      else showPage(currentPage)
      return
    }
    if (currentPage?.previous?.url.href === url.href) { child.history.back(); return }
    savePosition()
    const saved = displayedPage?.url.href === url.href ? displayedPage : undefined
    const page: DrawerPage = { ...saved, id: ++nextPage, url, label, graphLink, previous: initial ? undefined : currentPage }
    pages.set(page.id, page)
    currentPage = page; updateBack(); recordHistory(page, !initial)
    showPage(page)
  }
  const clicked = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const element = event.target as Element | null
    if (element?.closest('[data-tacit-drawer-close]')) { event.preventDefault(); dialog.close(); return }
    if (element?.closest('[data-tacit-drawer-back]')) {
      event.preventDefault()
      if (currentPage?.previous) child.history.back()
      else if (currentPage?.parent) visit(currentPage.parent.url, currentPage.parent.label, undefined, true)
      return
    }
    const link = element?.closest<HTMLAnchorElement>('a')
    // SVG <a>.target is an SVGAnimatedString in browsers, unlike HTML <a>.
    // Read the attribute so an absent SVG target does not bypass the drawer.
    const linkTarget = link?.getAttribute('target')
    if (!link || link.hasAttribute('download') || linkTarget && linkTarget !== '_self'
      || !link.hasAttribute('data-tacit-drawer') && !content.contains(link)) return
    const raw = link.getAttribute('href'); if (!raw) return
    const url = detailTarget(raw.startsWith('#') && target ? new URL(raw, target).href : raw, child.location)
    if (!url) return
    if (content.contains(link) && link.hasAttribute('data-tacit-refresh-progress') && target) {
      event.preventDefault()
      refreshProgress()
      return
    }
    event.preventDefault()
    if (!content.contains(link)) trigger = link
    else if (displayedPage && url.href !== target) {
      displayedPage.returnLink = { href: raw, index: linksTo(raw).indexOf(link) }
      if (displayedPage.url.searchParams.get('view') === 'progress' && !displayedPage.url.searchParams.has('session') && url.searchParams.has('session'))
        displayedPage.returnActivity = link
    }
    visit(url, drawerLabel(url, link.getAttribute('data-tacit-drawer')),
      link.hasAttribute('data-graph-record') ? link : undefined)
  }
  const returnToWorkbench = () => {
    onNavigate?.(child.location.pathname + child.location.search + child.location.hash)
    if (trigger?.isConnected && !document.activeElement?.closest('#dt-conversation-panel')) trigger.focus({ preventScroll: true })
  }
  const clearPage = () => {
    savePosition()
    currentPage = undefined; updateBack()
    if (flight) { flight.abort(); flight = undefined; if (!displayedPage) { target = ''; content.replaceChildren() } }
  }
  const closed = () => {
    if (movingDrawer || dialog.open || !currentPage) return
    clearPage(); recordHistory(undefined); returnToWorkbench()
  }
  const popped = (event: PopStateEvent) => {
    const item = event.state?.tacitDrawer
    if (item?.scope !== scope) return
    const page = pages.get(item.id)
    if (page === currentPage) return
    if (page) {
      savePosition()
      currentPage = page; updateBack(); showPage(page)
    } else {
      clearPage()
      if (dialog.open) dialog.close()
      returnToWorkbench()
    }
  }
  const graphKeys = (event: KeyboardEvent) => { if (event.key === 'Escape' && graphHost && dialog.open) { event.preventDefault(); dialog.close() } }
  const searchMaterials = (event: Event) => {
    const form = event.target
    if (!(form instanceof child.HTMLFormElement) || !content.contains(form) || !form.matches('form[data-source-search]')) return
    const url = new URL(form.action, child.location.href)
    url.search = new URLSearchParams([...new child.FormData(form)].map(([key, value]) => [key, String(value)])).toString()
    const safe = detailTarget(url.href, child.location)
    if (!safe) return
    event.preventDefault()
    visit(safe, drawerLabel(safe))
  }
  const saveReception = async (event: SubmitEvent) => {
    const form = event.target, choice = event.submitter
    if (!(form instanceof child.HTMLFormElement) || !form.matches('form[data-group-reception]') ||
      !(choice instanceof child.HTMLButtonElement) || choice.name !== 'listen') return
    event.preventDefault()
    const data = new URLSearchParams([...new child.FormData(form)].map(([key, value]) => [key, String(value)]))
    data.set('listen', choice.value)
    const buttons = Array.from(content.querySelectorAll<HTMLButtonElement>('[data-group-reception] button:not(:disabled)'))
    for (const button of buttons) button.disabled = true
    hint('正在保存接收方式…')
    try {
      const response = await fetch(form.action, { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { Accept: 'application/json', 'x-tacit-request': '1' }, body: data })
      if (!response.ok) throw new Error('保存失败，请重新打开飞书列表并重试。')
      const result = await response.json()
      if (result.listen !== choice.value || !Number.isSafeInteger(result.revision)) throw new Error('请重新打开飞书列表核对保存结果。')
      if (!content.contains(form)) return
      for (const input of content.querySelectorAll<HTMLInputElement>('[data-group-reception] [name=revision]')) input.value = String(result.revision)
      for (const button of form.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button === choice))
      hint('已保存' + (form.getAttribute('aria-label') ?? '接收方式') + '：' + choice.textContent)
    } catch (error) {
      if (content.contains(form)) hint(error instanceof Error ? error.message : '保存失败，请重试。')
    } finally {
      for (const button of buttons) button.disabled = false
    }
  }
  const submitContinuation = async (event: SubmitEvent) => {
    const form = event.target
    if (event.defaultPrevented || !(form instanceof child.HTMLFormElement) || !content.contains(form) || form.method !== 'post' || !target) return
    const action = new URL(form.action, child.location.href)
    const current = new URL(target)
    const revalidation = action.pathname === REVALIDATION_HANDOFF
    if ((revalidation ? !['results', 'advanced'].includes(current.searchParams.get('view') ?? '')
      : current.searchParams.get('view') !== 'progress' || !workContinuationActions.has(action.pathname))
      || action.protocol !== child.location.protocol || action.host !== child.location.host || action.username || action.password || action.search || action.hash) return
    event.preventDefault()
    if (continuingWork || flight || !form.checkValidity()) return
    const body = new URLSearchParams([...new child.FormData(form)].map(([name, value]) => [name, String(value)]))
    const caseId = current.searchParams.get('case')
    if (!caseId || body.get('caseId') !== caseId) { hint('事项已变化，请刷新进度后重新检查。'); return }
    const scopeOnly = action.pathname === '/tacit/delegation/continue' && body.get('scopeOnly') === 'true'
    const completed = revalidation ? '复核已交给主 Agent' : scopeOnly ? '材料范围已恢复' : '续跑请求已提交'
    continuingWork = true
    const buttons = Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"]:not(:disabled)'))
    buttons.forEach(button => { button.disabled = true })
    hint(revalidation ? '正在委托复核…' : scopeOnly ? '正在恢复材料范围…' : '正在提交续跑请求…')
    let accepted = false
    let failure = '未能确认提交结果，请先刷新进度核对。'
    try {
      const response = await fetch(action.href, { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { Accept: 'application/json', 'x-tacit-request': '1' }, body })
      const json = (response.headers.get('content-type') ?? '').includes('application/json') ? await response.json() : undefined
      if (response.status === 401) failure = '登录已失效，请重新登录后核对进度。'
      else if (response.status === 403) failure = revalidation ? '当前账号无权委托复核。' : '当前账号无权提交此项续跑。'
      else if (response.status === 400 && typeof json?.error === 'string' && json.error) failure = json.error
      if (!response.ok || json?.caseId !== caseId) throw new Error(failure)
      accepted = true
      if (!alive || target !== current.href || !content.contains(form)) return
      form.reset()
      hint(completed + '，正在刷新进度…')
      const refreshed = await load(current, revalidation ? title.textContent || '成果复核' : '当前工作', true)
      if (revalidation && alive) {
        const overview = WORKBENCH + '?' + new URLSearchParams({ case: caseId, view: 'overview' })
        void syncWorkbenchContent(document, overview, new AbortController().signal, () => alive).catch(() => {})
      }
      if (alive && target === current.href && refreshed !== undefined) {
        if (refreshed) hint(completed + '。', 5000)
        else hint(completed + (revalidation ? '。重新打开复核清单可查看进度。' : '。进度暂未刷新，请点“刷新进度”。'))
      }
    } catch {
      if (alive && target === current.href && content.contains(form)) hint(failure)
    } finally {
      continuingWork = false
      if (!accepted) buttons.forEach(button => { button.disabled = false })
    }
  }
  content.addEventListener('submit', submitContinuation)
  content.addEventListener('submit', submitRefresh)
  content.addEventListener('submit', saveReception)
  content.addEventListener('submit', searchMaterials)
  const sourcesChanged = () => {
    if (!dialog.open || !target || dirty()) return
    const url = new URL(target)
    if (url.searchParams.get('view') !== 'materials') return
    void load(url, title.textContent ?? '信息源', true)
  }
  document.addEventListener('tacit:sources-updated', sourcesChanged)
  document.addEventListener('click', clicked); dialog.addEventListener('close', closed)
  document.addEventListener('keydown', graphKeys)
  child.addEventListener('popstate', popped)
  const entry = document.querySelector<HTMLElement>('main[data-tacit-initial-detail]')?.dataset.tacitInitialDetail
  const initial = entry && detailTarget(entry + child.location.hash, child.location)
  if (initial) {
    const overview = WORKBENCH + '?' + new URLSearchParams({ case: initial.searchParams.get('case')!, view: 'overview' })
    child.history.replaceState(child.history.state, '', overview)
    visit(initial, drawerLabel(initial), undefined, true)
  } else recordHistory(undefined)
  return {
    isInteracting: () => dialog.open || !!flight || dirty(),
    cleanup: () => { content.removeEventListener('submit', submitContinuation); content.removeEventListener('submit', submitRefresh); content.removeEventListener('submit', saveReception); content.removeEventListener('submit', searchMaterials); alive = false; flight?.abort(); clearTimeout(cue); clearHint(); release(); releaseMatterOrder(); releaseOutputs(); releaseComposer(); releaseKnowledge(); releaseSourceReceipts(); document.removeEventListener('tacit:sources-updated', sourcesChanged); document.removeEventListener('click', clicked); document.removeEventListener('keydown', graphKeys); dialog.removeEventListener('close', closed); child.removeEventListener('popstate', popped); if (dialog.open) dialog.close(); restoreDrawer(); backButton.hidden = true; home.remove(); drawerStyle.remove() },
  }
}
