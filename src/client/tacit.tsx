import { acceptsCaseStatus, attachCaseControl } from './case-control.ts'
import { attachConversationWorkspace } from './conversation-workspace.ts'
import { attachConnectionSource, FeishuConnectionDialog } from './feishu-connection.tsx'
import { attachSkillCompilation } from './skill-compilation.ts'
import { attachWorkbenchAnchors } from './workbench-anchors.ts'
/** Existing server-rendered business forms in a same-origin Harness main panel. */
import { useEffect, useRef, useState } from 'react'
import { initialWorkspaceTarget, platformLink, WORKBENCH, workspaceTarget } from '../tacit/platform-navigation.ts'
import type { T } from './text.ts'
import { followWorkbenchTheme } from './tacit-theme.ts'
import { attachWorkCanvas } from './work-graph.ts'
import { isWorkbenchStatus, renderWorkbenchStatus, renderCurrentWorkStatus } from '../tacit/workbench-status.ts'
import { preserveWorkbenchScroll, syncWorkbenchContent } from './workbench-refresh.ts'
import { attachNotificationCenter, WorkbenchNotifications } from './workbench-notifications.ts'

export type PickDirectory = () => Promise<string | null>
const POLL_MS = 10_000
const FRAME_RETRY_MS = 1_500
const FRAME_RECOVERY_MS = 30_000

/** Overlay notices never resize the workbench or move its controls. */
function WorkbenchNotice({ text, closeLabel, alert = false, transient = false, action }: {
  text: string; closeLabel: string; alert?: boolean; transient?: boolean; action?: { href: string; label: string }
}) {
  const [dismissed, dismiss] = useState(false)
  useEffect(() => {
    if (!transient) return
    const timer = setTimeout(() => dismiss(true), 8000)
    return () => clearTimeout(timer)
  }, [transient])
  if (dismissed) return null
  return <div data-tacit-notice role={alert ? 'alert' : 'status'} aria-live={alert ? 'assertive' : 'polite'} style={{ pointerEvents: 'auto', padding: '13px 15px', border: '1px solid #dce5d5', borderRadius: 12,
    background: '#fffffb', color: '#354d3d', boxShadow: '0 8px 28px #203c2426', fontSize: 12, lineHeight: 1.8 }}>
    <div style={{ display: 'flex', alignItems: 'start', gap: 12 }}><span style={{ flex: 1 }}>{text}{action && <span style={{ display: 'block', marginTop: 6 }}><a href={action.href} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', maxInlineSize: '100%', minHeight: 28, padding: '0 10px', border: '1px solid #dce5d5', borderRadius: 6, color: '#2e5946', fontSize: 12, textDecoration: 'none' }}>{action.label}</a></span>}</span>
      <button type="button" aria-label={closeLabel} onClick={() => dismiss(true)} style={{ flex: 'none', border: 0, padding: '4px', background: 'transparent', color: '#718066', cursor: 'pointer' }}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13" /></svg>
      </button>
    </div>
  </div>
}

/** Only this read-only endpoint may be advertised by a business document. Never follow its redirects. */
function statusTarget(raw: string | null, location: Location): string | undefined {
  if (!raw) return
  try {
    const url = new URL(raw, location.href)
    if (url.protocol !== location.protocol || url.host !== location.host || url.username || url.password || url.hash
      || url.pathname !== '/tacit/workbench/status' || [...url.searchParams.keys()].some(key => key !== 'case')
      || url.searchParams.getAll('case').length !== 1 || !url.searchParams.get('case') || url.searchParams.get('case')!.length > 200) return
    const currentCase = new URL(location.href).searchParams.get('case')
    if (currentCase && currentCase !== url.searchParams.get('case')) return
    return url.href
  } catch { return }
}
/** Conservative UI hint only. The server still resolves paths/symlinks against its authoritative inputRoot. */
function permittedDirectory(path: string, root: string | undefined): boolean {
  const absolute = (value: string) => value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)
  if (!path || /[\x00-\x1f]/.test(path) || !absolute(path)) return false
  const normalized = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '') || '/'
  if (path.replaceAll('\\', '/').split('/').some(part => part === '..')) return false
  if (!root) return true
  if (!absolute(root)) return false
  let parent = normalized(root), selected = normalized(path)
  if (/^[A-Za-z]:/.test(parent)) { parent = parent.toLowerCase(); selected = selected.toLowerCase() }
  return parent === '/' ? selected.startsWith('/') : selected === parent || selected.startsWith(parent + '/')
}

/** Status is read-only: keep disclosures/focus, but never freeze a running label while it is being read. */
function replaceLiveStatus(current: Element, status: Parameters<typeof renderWorkbenchStatus>[0]) {
  const document = current.ownerDocument, active = document.activeElement
  if (!acceptsCaseStatus(document, status)) return
  const disclosureKey = (element: Element) => (element.closest('[data-tacit-task]')?.getAttribute('data-tacit-task') ?? 'status')
    + ':' + element.querySelector(':scope > summary')?.textContent
  const opened = new Map(Array.from(current.querySelectorAll('details')).map(detail => [disclosureKey(detail), detail.open]))
  const focused = active && current.contains(active) ? active : undefined
  const focusDisclosure = focused?.tagName === 'SUMMARY' && focused.parentElement?.tagName === 'DETAILS' ? disclosureKey(focused.parentElement) : undefined
  const focusLink = focused?.tagName === 'A' ? focused.getAttribute('href') : undefined
  const scroll = current.querySelector('.wb-activities')?.scrollTop
  const compact = current.hasAttribute('data-tacit-compact-status')
  const fragment = document.createElement('template')
  fragment.innerHTML = compact ? renderCurrentWorkStatus(status) : renderWorkbenchStatus(status)
  let next = fragment.content.firstElementChild!
  for (const detail of next.querySelectorAll('details')) if (opened.has(disclosureKey(detail))) detail.open = opened.get(disclosureKey(detail))!
  if (compact) {
    // The card owns the running animation, so keep it mounted between status checks.
    if (current.className !== next.className) current.className = next.className
    current.removeAttribute('data-tacit-status-stale')
    current.replaceChildren(...next.childNodes)
    next = current
  } else current.replaceWith(next)
  if (scroll !== undefined) { const list = next.querySelector('.wb-activities'); if (list) list.scrollTop = scroll }
  if (focused) {
    const restored = focusDisclosure !== undefined ? Array.from(next.querySelectorAll('details')).find(detail => disclosureKey(detail) === focusDisclosure)?.querySelector('summary')
      : focusLink !== undefined ? Array.from(next.querySelectorAll('a')).find(link => link.getAttribute('href') === focusLink) : undefined
    ;(restored ?? next.querySelector<HTMLElement>('summary,a'))?.focus({ preventScroll: true })
  }
}

function markStatusStale(main: Element | null) {
  for (const card of main?.querySelectorAll('[data-tacit-live-status]') ?? []) {
    card.setAttribute('data-tacit-status-stale', '')
    if (card.querySelector('[data-tacit-status-freshness]')) continue
    const warning = card.ownerDocument.createElement('span')
    warning.setAttribute('data-tacit-status-freshness', ''); warning.setAttribute('role', 'status')
    warning.textContent = '状态未同步'
    warning.title = '状态更新中断，以下是上次记录，不能确认任务仍在运行。'
    warning.setAttribute('aria-label', warning.title)
    const heading = card.querySelector('.dt-work-heading')
    if (heading) heading.append(warning)
    else card.prepend(warning)
  }
}

export function TacitPanel({ t, openSession, pickDirectory }: { t: T; openSession: (id: string) => Promise<void>; pickDirectory?: PickDirectory }) {
  const frame = useRef<HTMLIFrameElement>(null), cleanup = useRef<(() => void) | undefined>(undefined)
  const picker = useRef(pickDirectory); picker.current = pickDirectory
  const [target] = useState(() => initialWorkspaceTarget(window.location.search, window.location.hash) ?? WORKBENCH)
  const [frameNavigation, setFrameNavigation] = useState({ target, attempt: 0 })
  const [frameState, setFrameState] = useState<'loading' | 'recovering' | 'ready' | 'unavailable' | 'sign-in'>('loading')
  const frameReady = useRef(false)
  const [error, setError] = useState(''), [pollFailed, setPollFailed] = useState(false), [contentFailed, setContentFailed] = useState(false)
  const [controlNotice, setControlNotice] = useState<{ text: string; at: number }>()
  const [authRequired, setAuthRequired] = useState(false)
  const [connectionTarget, setConnectionTarget] = useState<string>()
  const sourceForm = useRef<HTMLFormElement | null>(null)
  const [submission, setSubmission] = useState<'investigation' | 'form'>()
  const [notifications] = useState(() => {
    try { return new WorkbenchNotifications(window.sessionStorage) } catch { return new WorkbenchNotifications() }
  })
  useEffect(() => {
    notifications.update('error', error)
    notifications.update('auth', authRequired ? '登录已失效，请通过本机启动入口重新登录。已有任务与未发送内容保留。' : undefined)
    notifications.update('case-control', controlNotice?.text)
    notifications.update('poll', pollFailed ? t('tacitProgressCheckFailed') : undefined)
    notifications.update('content', contentFailed ? t('tacitContentSyncFailed') : undefined)
    notifications.update('submission', submission ? t(submission === 'investigation' ? 'tacitInvestigationSubmitting' : 'tacitFormSubmitting') : undefined)
  }, [notifications, controlNotice, authRequired, error, pollFailed, contentFailed, submission, t])
  const submitting = useRef(false), disabledButtons = useRef<[HTMLButtonElement | HTMLInputElement, boolean][]>([])
  const pending = useRef(0)
  const requestedSession = useRef(new URLSearchParams(window.location.search).get('tacitSession'))
  const resetSubmission = (update = true) => {
    submitting.current = false
    for (const [button, disabled] of disabledButtons.current) button.disabled = disabled
    disabledButtons.current = []
    if (update) setSubmission(undefined)
  }
  useEffect(() => () => { cleanup.current?.(); cleanup.current = undefined; pending.current++ }, [])
  useEffect(() => {
    const id = requestedSession.current
    requestedSession.current = null
    if (id) { const attempt = ++pending.current; void openSession(id).catch(error => {
      if (attempt === pending.current) setError(error instanceof Error ? error.message : t('tacitFrameError'))
    }) }
  }, [openSession, t])
  useEffect(() => {
    if (frameState === 'loading') {
      const timeout = setTimeout(() => { if (!frameReady.current) setFrameState('recovering') }, POLL_MS)
      return () => clearTimeout(timeout)
    }
    if (frameState !== 'recovering') return
    let request: AbortController | undefined, requestTimeout: ReturnType<typeof setTimeout> | undefined, lastNavigation = -Infinity
    const deadline = setTimeout(() => {
      request?.abort()
      if (!frameReady.current) setFrameState('unavailable')
    }, FRAME_RECOVERY_MS)
    const interval = setInterval(async () => {
      if (request || frameReady.current || Date.now() - lastNavigation < FRAME_RETRY_MS * 3) return
      const probe = request = new AbortController()
      requestTimeout = setTimeout(() => probe.abort(), 4000)
      try {
        const response = await fetch('/tacit/api/liveness', { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: probe.signal })
        if (probe.signal.aborted || frameReady.current) return
        if (response.status === 401) { setFrameState('sign-in'); return }
        if (!response.ok) return
        const value = await response.json()
        if (probe.signal.aborted || frameReady.current || value?.alive !== true || value.runtime !== 'superagent+harness') return
        lastNavigation = Date.now()
        const reopen = initialWorkspaceTarget(window.location.search, window.location.hash) ?? target
        setFrameNavigation(previous => ({ target: reopen, attempt: previous.attempt + 1 }))
      } catch { /* Retry a connection failure while this workbench is still loading. */ }
      finally { clearTimeout(requestTimeout); request = undefined }
    }, FRAME_RETRY_MS)
    return () => { clearInterval(interval); clearTimeout(deadline); clearTimeout(requestTimeout); request?.abort() }
  }, [frameState, target])
  const failed = (allowRetry = !submitting.current) => {
    frameReady.current = false
    cleanup.current?.(); cleanup.current = undefined; resetSubmission(); setPollFailed(false); setContentFailed(false)
    if (!allowRetry) setError(t('tacitFrameError'))
    setFrameState(current => !allowRetry || current === 'unavailable' ? 'unavailable' : 'recovering')
  }
  useEffect(() => {
    const element = frame.current
    const onError = () => failed()
    element?.addEventListener('error', onError)
    return () => { element?.removeEventListener('error', onError) }
  }, [frameNavigation.attempt, t])
  const loaded = () => {
    const nativeSubmit = submitting.current
    cleanup.current?.(); cleanup.current = undefined; resetSubmission(); setError(''); setPollFailed(false); setContentFailed(false); setAuthRequired(false)
    const child = frame.current?.contentWindow, document = frame.current?.contentDocument
    if (!child || !document) { failed(!nativeSubmit); return }
    let current: string | undefined
    try {
      if (child.location.protocol !== window.location.protocol || child.location.host !== window.location.host) throw new Error('Foreign workbench document')
      current = workspaceTarget(child.location.pathname + child.location.search + child.location.hash)
      // Only this known POST error page may recover a canonical navigation target.
      // Never make arbitrary POST endpoints valid workbench destinations.
      if (!current && ['/tacit/investigation/start', '/tacit/delegation/submit', '/tacit/delegation/continue', '/tacit/tasks/continue', '/tacit/skills/repair-and-continue'].includes(child.location.pathname)) {
        const marker = document.querySelector('main[data-tacit-submit-error][data-tacit-return-target]')
        const returned = marker?.getAttribute('data-tacit-return-target')
        if (returned) current = workspaceTarget(returned)
      }
    } catch { failed(!nativeSubmit); return }
    // Error documents can fire iframe load at the requested URL. Require actual workbench content before attaching.
    const content = document.querySelector('main')
    if (!current || !content) { failed(!nativeSubmit && !content); return }
    frameReady.current = true
    setFrameState('ready')
    if (document.querySelector('main[data-tacit-login-required]')) return
    const releaseTheme = followWorkbenchTheme(document)
    const releaseNotifications = attachNotificationCenter(document, notifications)
    const releaseSkillCompilation = attachSkillCompilation(document)
    window.history.replaceState(window.history.state, '', platformLink(current))
    const releaseGraph = attachWorkCanvas(document, target => {
      const next = workspaceTarget(target)
      if (next) { current = next; window.history.replaceState(window.history.state, '', platformLink(next)) }
    })
    const releaseAnchors = attachWorkbenchAnchors(document, target => {
      const next = workspaceTarget(target)
      if (next) { current = next; window.history.replaceState(window.history.state, '', platformLink(next)) }
    })
    const workspace = attachConversationWorkspace(document, !!picker.current, { notice: text => setControlNotice({ text, at: Date.now() }), onSent: () => { void checkStatus?.() } },
      detail => window.history.replaceState(window.history.state, '', platformLink(detail)))
    if (document.querySelector('main[data-tacit-initial-detail]')) current = workspaceTarget(child.location.pathname + child.location.search)
    let alive = true, picking = false, pickerUnavailable = false, polling = false
    let flight: AbortController | undefined, interval: ReturnType<typeof setInterval> | undefined
    const pickerButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[type="button"][data-tacit-directory-picker]'))
    const originalPickerStates = pickerButtons.map(button => ({ button, hidden: button.hidden, disabled: button.disabled }))
    const fallbackNodes: HTMLElement[] = []
    const showFallback = (button: HTMLButtonElement) => {
      if (button.parentElement?.querySelector('[data-tacit-picker-fallback]')) return
      const hint = document.createElement('p'); hint.className = 'muted'; hint.dataset.tacitPickerFallback = '1'
      hint.textContent = t('tacitDirectoryUnavailable'); button.after(hint); fallbackNodes.push(hint)
    }
    if (!picker.current) for (const button of pickerButtons) { button.hidden = true; button.disabled = true; showFallback(button) }
    const clicked = (event: MouseEvent) => {
      const element = event.target as Element | null
      if (element?.closest('[data-tacit-workspace-info]')) {
        event.preventDefault(); setControlNotice({ text: '当前为个人工作空间，事项与信息源在此空间内管理。', at: Date.now() }); return
      }
      const remove = element?.closest('[data-tacit-feishu-remove]')
      if (remove) {
        event.preventDefault()
        const form = remove.closest('form.wb-delegation-form')
        remove.closest('[data-tacit-feishu-chip]')?.remove()
        form?.dispatchEvent(new document.defaultView!.Event('input', { bubbles: true }))
        return
      }
      const connect = element?.closest<HTMLAnchorElement>('a[data-tacit-feishu-connect]')
      if (connect && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        const url = new URL(connect.href, child.location.href), safe = workspaceTarget(url.pathname + url.search)
        if (url.origin === child.location.origin && url.pathname === '/tacit/connections/feishu' && safe) {
          event.preventDefault(); sourceForm.current = connect.closest('form') ?? document.querySelector('form.wb-delegation-form')
          setConnectionTarget(safe); return
        }
      }
      const choose = element?.closest?.<HTMLButtonElement>('button[type="button"][data-tacit-directory-picker]')
      if (choose && choose.ownerDocument === document) {
        event.preventDefault()
        const form = choose.form, directory = form?.querySelector<HTMLInputElement>('input[name="directory"]')
        if (!picker.current || pickerUnavailable || picking || submitting.current || !directory || directory.disabled || directory.readOnly) return
        const before = directory.value, disabled = choose.disabled
        picking = true; choose.disabled = true; setError('')
        const select = picker.current
        void Promise.resolve().then(select).then(path => {
          if (!alive || submitting.current || !directory.isConnected || path === null) return
          if (directory.value !== before) { setError(t('tacitDirectoryDraftChanged')); return }
          const root = choose.dataset.tacitRoot ?? form?.dataset.tacitRoot ?? document.querySelector<HTMLElement>('main')?.dataset.tacitRoot
          if (!permittedDirectory(path, form?.hasAttribute('data-tacit-case-local-source') ? undefined : root)) { setError(t('tacitDirectoryOutsideRoot')); return }
          directory.value = path
          directory.dispatchEvent(new Event('input', { bubbles: true })); directory.dispatchEvent(new Event('change', { bubbles: true }))
          directory.focus()
        }).catch(failure => {
          if (!alive) return
          pickerUnavailable = true
          for (const button of pickerButtons) { button.disabled = true; showFallback(button) }
          const detail = failure instanceof Error ? failure.message.replace(/[\r\n]+/g, ' ').slice(0, 300) : ''
          setError(t('tacitDirectoryError') + (detail ? ' ' + detail : ''))
        }).finally(() => { picking = false; if (alive) { if (!pickerUnavailable) choose.disabled = disabled } })
        return
      }
      const link = element?.closest?.<HTMLAnchorElement>('a[data-tacit-session]')
      if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      const id = link.dataset.tacitSession
      if (!id) return
      event.preventDefault()
      const attempt = ++pending.current
      void openSession(id).catch(error => { if (attempt === pending.current) setError(error instanceof Error ? error.message : t('tacitFrameError')) })
    }
    const submitted = (event: Event) => {
      if (event.defaultPrevented) return
      const form = event.target as HTMLFormElement | null
      if (!form || form.tagName !== 'FORM' || form.ownerDocument !== document) return
      const candidate = (event as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null
      const submitter = candidate?.form === form ? candidate : null
      const method = submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get'
      if (method.toLowerCase() !== 'post') return
      let action: URL
      try { action = new URL(submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? child.location.href, document.baseURI) }
      catch { return }
      // Compare scheme and authority even for desktop carriers whose origin serializes as "null".
      if (action.protocol !== child.location.protocol || action.host !== child.location.host
        || !action.pathname.startsWith('/tacit/') || action.username || action.password) return
      if (!form.noValidate && !submitter?.formNoValidate && !form.checkValidity()) return
      if (submitting.current) { event.preventDefault(); return }
      // Occupy synchronously. The first valid submit remains native, preserving payload, CSP, CSRF and redirect.
      submitting.current = true
      setSubmission(action.pathname === '/tacit/investigation/start' ? 'investigation' : 'form')
      for (const control of Array.from(form.elements)) {
        const button = control as HTMLButtonElement | HTMLInputElement
        if (!['BUTTON', 'INPUT'].includes(button.tagName) || button.type !== 'submit' || button.hasAttribute('name')) continue
        disabledButtons.current.push([button, button.disabled]); button.disabled = true
      }
    }
    const main = document.querySelector('main[data-tacit-poll-url][data-tacit-revision]')
    const pollUrl = statusTarget(main?.getAttribute('data-tacit-poll-url') ?? null, child.location)
    let revision = main?.getAttribute('data-tacit-revision')
    let checkStatus: (() => Promise<void>) | undefined
    let refreshRequested = false
    if (pollUrl && revision && revision.length <= 256) {
      const poll = async () => {
        if (!alive || polling) return
        polling = true; const request = new AbortController(); flight = request
        // Only bounds this read-only UI request; model execution and its time limits are untouched.
        const timeout = setTimeout(() => request.abort(), POLL_MS)
        try {
          const response = await fetch(pollUrl, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json' }, signal: request.signal })
          if (response.status === 401) { if (alive) { setAuthRequired(true); setPollFailed(false); markStatusStale(main) }; return }
          if (!response.ok) throw new Error('Status unavailable')
          const value: unknown = await response.json()
          if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['revision', 'status'].includes(key))
            || !('revision' in value) || typeof value.revision !== 'string' || !value.revision || value.revision.length > 256) throw new Error('Invalid status')
          if ('status' in value && (!isWorkbenchStatus(value.status) || value.status.caseId !== new URL(pollUrl).searchParams.get('case'))) throw new Error('Invalid case status')
          if (!alive || request.signal.aborted) return
          setPollFailed(false); setAuthRequired(false)
          if ('status' in value && isWorkbenchStatus(value.status)) {
            const cards = Array.from(main?.querySelectorAll('[data-tacit-live-status]') ?? [])
            if (cards.length) preserveWorkbenchScroll(document, () => {
              for (const card of cards) if (card.isConnected) replaceLiveStatus(card, value.status as Parameters<typeof replaceLiveStatus>[1])
            })
          }
          if (value.revision !== revision && !submitting.current && !picking) {
            // Only the read-only dialogue/result surfaces change. Forms, drawers and graphs keep their DOM.
            try {
              const synced = await syncWorkbenchContent(document, current!, request.signal, () => alive && !submitting.current && !picking)
              if (!alive || request.signal.aborted) return
              if (synced) revision = synced
              else if (!document.querySelector('.wb-conversation,.dt-results')) revision = value.revision
              setContentFailed(false)
            } catch { if (alive) setContentFailed(true) }
          }
        } catch { if (alive) { setPollFailed(true); markStatusStale(main) } }
        finally { clearTimeout(timeout); polling = false; if (flight === request) flight = undefined
          if (alive && refreshRequested) { refreshRequested = false; void poll() }
        }
      }
      checkStatus = poll
      interval = setInterval(() => { if (!document.hidden) void poll() }, POLL_MS)
    }
    const releaseCaseControl = attachCaseControl(document, () => { flight?.abort(); if (polling) refreshRequested = true; else void checkStatus?.() }, text => setControlNotice({ text, at: Date.now() }))
    const resumed = () => { if (!document.hidden) void checkStatus?.() }
    const shown = () => { resetSubmission() }
    document.addEventListener('click', clicked); document.addEventListener('submit', submitted)
    child.addEventListener('pageshow', shown)
    child.addEventListener('focus', resumed); document.addEventListener('visibilitychange', resumed)
    cleanup.current = () => {
      alive = false; if (interval) clearInterval(interval); flight?.abort()
      document.removeEventListener('click', clicked); document.removeEventListener('submit', submitted)
      child.removeEventListener('pageshow', shown); resetSubmission(false); workspace.cleanup(); releaseTheme(); releaseGraph(); releaseSkillCompilation(); releaseAnchors()
      child.removeEventListener('focus', resumed); document.removeEventListener('visibilitychange', resumed); releaseNotifications(); releaseCaseControl()
      for (const { button, hidden, disabled } of originalPickerStates) { button.hidden = hidden; button.disabled = disabled }
      for (const node of fallbackNodes) node.remove()
    }
  }
  return <div data-tacit-full-workspace aria-busy={!!submission} style={{ position: 'fixed', inset: 0, zIndex: 100, height: '100dvh', minHeight: 0, display: 'flex', flexDirection: 'column', background: '#fff', paddingTop: 'var(--dsh-frame-top-clearance, 0px)' }}>
    <div data-tacit-notices style={{ position: 'absolute', zIndex: 1100, bottom: 20, right: 20, width: 'min(360px, calc(100% - 40px))', maxHeight: '50%', overflowY: 'auto', display: 'grid', gap: 8, pointerEvents: 'none' }}>
      {authRequired && <WorkbenchNotice key="auth-required" text="登录已失效，请通过本机启动入口重新登录。已有任务与未发送内容保留；登录恢复后会自动同步。" closeLabel={t('close')} action={{ href: platformLink(workspaceTarget(new URL(window.location.href).searchParams.get('tacit') ?? '') ?? WORKBENCH), label: '查看恢复方法' }} />}
      {controlNotice && <WorkbenchNotice key={'case-control:' + controlNotice.at} text={controlNotice.text} closeLabel={t('close')} transient />}
      {error && <WorkbenchNotice key={'error:' + error} text={error} closeLabel={t('close')} alert />}
      {pollFailed && <WorkbenchNotice key="poll-failed" text={t('tacitProgressCheckFailed')} closeLabel={t('close')} transient />}
      {contentFailed && <WorkbenchNotice key="content-failed" text={t('tacitContentSyncFailed')} closeLabel={t('close')} transient />}
      {submission && <WorkbenchNotice key={'submission:' + submission} text={t(submission === 'investigation' ? 'tacitInvestigationSubmitting' : 'tacitFormSubmitting')} closeLabel={t('close')} />}
    </div>
    <iframe key={frameNavigation.attempt} ref={frame} title={t('tacitPanel')} src={frameNavigation.target} onLoad={loaded}
      style={{ width: '100%', flex: 1, minHeight: 0, border: 0, background: 'var(--dsw-alias-bg-base)' }} />
    {frameState !== 'ready' && <div data-tacit-frame-recovery role={frameState === 'loading' || frameState === 'recovering' ? 'status' : undefined} style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 12,
      background: 'var(--dsw-alias-bg-base, #f8f9f6)', color: 'var(--dsw-alias-label-primary, #354d3d)', fontSize: 14 }}>
      <span>{t(frameState === 'loading' ? 'tacitFrameLoading' : frameState === 'recovering' ? 'tacitFrameReconnecting'
        : frameState === 'sign-in' ? 'tacitFrameSignIn' : 'tacitFrameUnavailable')}</span>
      {(frameState === 'unavailable' || frameState === 'sign-in') && <button type="button" className="dt-btn dt-btn-outline dt-btn-sm" onClick={() => setFrameState('recovering')}>{t('tacitFrameRetry')}</button>}
    </div>}
    {connectionTarget && <FeishuConnectionDialog target={connectionTarget} t={t} onClose={() => {
      setConnectionTarget(undefined)
      frame.current?.contentDocument?.dispatchEvent(new Event('tacit:sources-updated'))
    }} onHistoryChanged={() => frame.current?.contentDocument?.dispatchEvent(new Event('tacit:sources-updated'))} onUse={id => {
      const form = sourceForm.current
      if (form?.isConnected) attachConnectionSource(form, id)
      else {
        const selected = new URL(frame.current?.contentWindow?.location.href ?? window.location.href).searchParams.get('case')
        frame.current?.setAttribute('src', WORKBENCH + '?' + new URLSearchParams({ ...(selected ? { case: selected } : {}), view: 'overview', connection: id }))
      }
      setConnectionTarget(undefined)
    }} />}
  </div>
}
