// @vitest-environment jsdom
import { act, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, caller, usePoll } from '../src/client/api.ts'
import { apply } from '../src/client/index.tsx'
import { zh } from '../src/client/locales.ts'
import { SettingsSchema } from '../src/policy.ts'
import { followWorkbenchTheme } from '../src/client/tacit-theme.ts'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Entry = { options: { name: string; id?: string; key?: string; order?: number; locale?: string; label?: () => string }; component: ComponentType<Record<string, unknown>> }
const t = ((key: keyof typeof zh) => zh[key] ?? key) as never
function fixture(listed: string[]) {
  const entries: Entry[] = []
  const dictionaries: Record<string, unknown> = {}
  const ctx = {
    slots: { inject: (_name: string, register: () => void) => register(), register: (options: Entry['options'], component: Entry['component']) => { entries.push({ options, component }); return () => {} },
      entries: (name: string) => entries.filter(entry => entry.options.name === name), subscribe: () => () => {} },
    locale: { register: (ns: string, value: unknown) => { dictionaries[ns] = value; return () => {} }, bind: () => t },
    effect: (effect: () => unknown) => { effect() },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: Object.fromEntries(listed.map(id => [id, {}])) }) }, refresh: vi.fn(async () => {}) },
    uiWorkspace: { openSession: vi.fn() },
    layout: { selectPanel: vi.fn() },
    // Omit config form service so Deployment renders read-only.
    get: () => undefined,
  }
  apply(ctx as never)
  const entry = (name: string, id: string) => entries.find(item => item.options.name === name && (item.options.id ?? item.options.key) === id)!
  return { ctx, entries, dictionaries, main: entry('main', 'deeptacit-operations'), nav: entry('sidebar.panellist', 'deeptacit-operations'), tacit: entry('main', 'deeptacit') }
}
async function render(entry: Entry, props: Record<string, unknown>) {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(<entry.component {...props} />) })
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  return { container, dispose: () => { act(() => { root.unmount() }); container.remove() } }
}
const openMaster = async (container: HTMLElement) => {
  const button = [...container.querySelectorAll('button')].find(item => item.textContent === zh.openMaster)!
  await act(async () => { button.click() })
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
const serve = () => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const path = new URL(url, 'http://127.0.0.1').pathname.replace('/orchestrator/api/', '')
  if (path === 'overview') return Response.json({ problems: [], person: [], executor: { running: 0, queued: 0, maxWorkers: 3, idle: 0 }, flow: { triggers: 0, filtered: 0, judged: 0, accepted: 0, evaluating: 0 }, policyVersion: 'v' })
  if (path === 'state') return Response.json({ masterId: 'master', settings: SettingsSchema.parse({}), revisions: { policy: 0, eval: 0, executor: 0 }, sources: [], policy_version: 'v', health: {}, outgoing: [], load: { running: 0, queued: 0 },
    setup: { machine: { stateDir: '/srv/state', worktreeRoot: '/srv/state/worktrees', blockedCommands: [], promptMaxChars: 100000, admissionContextMaxPages: 10, admissionContextTimeoutMs: 15000 }, problem: null, feishuProblem: null, accounts: null } })
  return Response.json({ error: 'unavailable' }, { status: 503 })
}))
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

it('keeps the business document in the host theme across palette changes and releases observers', async () => {
  const child = document.implementation.createHTMLDocument('business')
  const bodyStyle = document.body.getAttribute('style'), rootStyle = document.documentElement.getAttribute('style')
  const dark = document.body.hasAttribute('data-ds-dark-theme')
  let stop = () => {}
  try {
    document.body.style.setProperty('--dsw-alias-bg-base', '#151517')
    document.body.style.setProperty('--dsw-alias-label-primary', '#f9fafb')
    document.body.setAttribute('data-ds-dark-theme', '')
    document.documentElement.style.colorScheme = 'dark'
    stop = followWorkbenchTheme(child)
    expect(child.documentElement.style.getPropertyValue('--dsw-alias-bg-base')).toBe('#151517')
    expect(child.documentElement.style.colorScheme).toBe('dark')
    expect(child.documentElement.hasAttribute('data-ds-dark-theme')).toBe(true)
    document.body.style.setProperty('--dsw-alias-bg-base', '#ffffff')
    document.body.style.removeProperty('--dsw-alias-label-primary')
    document.body.removeAttribute('data-ds-dark-theme')
    document.documentElement.style.colorScheme = 'light'
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(child.documentElement.style.getPropertyValue('--dsw-alias-bg-base')).toBe('#ffffff')
    expect(child.documentElement.style.getPropertyValue('--dsw-alias-label-primary')).toBe('')
    expect(child.documentElement.style.colorScheme).toBe('light')
    expect(child.documentElement.hasAttribute('data-ds-dark-theme')).toBe(false)
    stop()
    document.body.style.setProperty('--dsw-alias-bg-base', '#000000')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(child.documentElement.style.getPropertyValue('--dsw-alias-bg-base')).toBe('#ffffff')
  } finally {
    stop()
    if (bodyStyle === null) document.body.removeAttribute('style'); else document.body.setAttribute('style', bodyStyle)
    if (rootStyle === null) document.documentElement.removeAttribute('style'); else document.documentElement.setAttribute('style', rootStyle)
    document.body.toggleAttribute('data-ds-dark-theme', dark)
  }
})

it('registers only its localized panels and Plugin Manager row without taking over host brand or navigation', () => {
  const { entries, dictionaries, main, nav } = fixture([])
  expect(entries.map(entry => entry.options.name)).toEqual(['main', 'sidebar.panellist', 'main', 'sidebar.panellist', 'plugins.row.config'])
  expect(entries[4]!.options).toMatchObject({ key: 'deeptacit#deeptacit', locale: 'deeptacit' })
  expect(entries.some(entry => entry.options.name.startsWith('sidebar.brand.'))).toBe(false)
  expect(entries.some(entry => entry.options.name === 'conversation.hero.brand.mark')).toBe(false)
  expect(entries.some(entry => entry.options.id === 'plugins')).toBe(false)
  expect(Object.keys(dictionaries)).toEqual(['deeptacit'])
  expect(main.options).toMatchObject({ key: 'deeptacit-operations', locale: 'deeptacit' })
  expect(nav.options).toMatchObject({ id: 'deeptacit-operations', order: -20, locale: 'deeptacit' })
  expect(nav.options.label?.()).toBe('运行管理')
  expect(entries[1]!.options.label?.()).toBe('工作台')
})

it('opens a business deep link inside the Harness panel and forwards its Session link through the workspace', async () => {
  window.history.replaceState(null, '', '/?tacit=' + encodeURIComponent('/tacit/workbench?case=production'))
  const { ctx, tacit } = fixture(['master'])
  expect(ctx.layout.selectPanel).toHaveBeenCalledWith('deeptacit')
  const view = await render(tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!
    expect(iframe.getAttribute('src')).toBe('/tacit/workbench?case=production')
    expect(iframe.title).toBe('工作台')
    iframe.contentDocument!.write('<html><body><a data-tacit-session="master" href="/?tacitSession=master">打开主会话</a></body></html>')
    await act(async () => { iframe.dispatchEvent(new Event('load')) })
    await act(async () => { iframe.contentDocument!.querySelector('a')!.click() })
    expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('master')
  } finally { view.dispose() }
})

const investigationForm = `<main><form method="post" action="/tacit/investigation/start">
  <input name="directory" required value="/isolated/do-not-read"><input type="hidden" name="token" value="retained-token">
  <textarea name="note">retain all fields</textarea><button type="submit">开始调查</button>
  <button type="submit" name="mode" value="collect">只读取材料</button><button type="submit" disabled>不可用</button>
</form></main>`
async function frameDocument(iframe: HTMLIFrameElement, html = investigationForm, path = '/tacit/workbench/investigation?case=production') {
  iframe.contentWindow!.history.replaceState(null, '', path)
  iframe.contentDocument!.open(); iframe.contentDocument!.write('<html><body>' + html + '</body></html>')
  await act(async () => { iframe.dispatchEvent(new Event('load')) })
  return iframe.contentDocument!
}
const nativeSubmit = (form: HTMLFormElement, submitter: HTMLButtonElement | HTMLInputElement | null = null) => {
  const event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter })
  form.dispatchEvent(event)
  return event
}

it('announces native investigation submits immediately, blocks consecutive submits and retains every successful field', async () => {
  const view = await render(fixture([]).tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!, child = await frameDocument(iframe)
    const form = child.querySelector('form')!, buttons = form.querySelectorAll('button')
    const named = buttons[1]!, expected = [...new FormData(form, named).entries()]
    let first!: SubmitEvent, second!: SubmitEvent
    await act(async () => { first = nativeSubmit(form, named); second = nativeSubmit(form, named) })
    expect(first.defaultPrevented).toBe(false)
    expect(second.defaultPrevented).toBe(true)
    const status = view.container.querySelector('[role="status"]')!
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.textContent).toContain(zh.tacitInvestigationSubmitting)
    expect(status.textContent).toContain('本地读取目录')
    expect(status.textContent).toContain('OCR')
    expect(status.textContent).toContain('数分钟')
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('true')
    expect([...new FormData(form, named).entries()]).toEqual(expected)
    expect(new FormData(form, named).get('mode')).toBe('collect')
    expect(new FormData(form).get('directory')).toBe('/isolated/do-not-read')
    expect(new FormData(form).get('token')).toBe('retained-token')
    expect(child.querySelector<HTMLInputElement>('input[name="directory"]')!.disabled).toBe(false)
    expect(child.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false)
    expect(named.disabled).toBe(false)
    expect(buttons[0]!.disabled).toBe(true)
    await act(async () => { iframe.contentWindow!.dispatchEvent(new Event('pageshow')) })
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('false')
    expect(buttons[0]!.disabled).toBe(false)
    expect(buttons[2]!.disabled).toBe(true)
    await act(async () => { expect(nativeSubmit(form, buttons[0]!).defaultPrevented).toBe(false) })
    expect(view.container.querySelector('[role="status"]')).not.toBeNull()
  } finally { view.dispose() }
})

it('does not click-lock invalid forms or intercept GET, foreign, non-workbench and already canceled submits', async () => {
  const view = await render(fixture([]).tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!, child = await frameDocument(iframe, `<main>
      <form id="invalid" method="post" action="/tacit/investigation/start"><input name="directory" required><button>开始</button></form>
      <form id="get" method="get" action="/tacit/workbench"><button>查询</button></form>
      <form id="foreign" method="post" action="https://foreign.example/tacit/investigation/start"><button>外站</button></form>
      <form id="other" method="post" action="/other/save"><button>其他</button></form>
      <form id="canceled" method="post" action="/tacit/cases/save"><button>取消</button></form>
      <form id="override" method="post" action="/tacit/cases/save"><button formmethod="get">查询</button></form>
    </main>`)
    await act(async () => { child.querySelector<HTMLButtonElement>('#invalid button')!.click() })
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    for (const id of ['get', 'foreign', 'other', 'override']) {
      const form = child.querySelector<HTMLFormElement>('#' + id)!
      await act(async () => { expect(nativeSubmit(form, form.querySelector('button')).defaultPrevented).toBe(false) })
    }
    const canceled = child.querySelector<HTMLFormElement>('#canceled')!
    canceled.addEventListener('submit', event => { event.preventDefault() })
    await act(async () => { expect(nativeSubmit(canceled).defaultPrevented).toBe(true) })
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    expect(view.container.firstElementChild?.getAttribute('aria-busy')).toBe('false')
    expect([...child.querySelectorAll('button')].every(button => !button.disabled)).toBe(true)
  } finally { view.dispose() }
})

it('resets on loads and errors, removes stale listeners and restores buttons on unmount', async () => {
  const view = await render(fixture([]).tacit, { t })
  let disposed = false
  try {
    const iframe = view.container.querySelector('iframe')!, child = await frameDocument(iframe)
    const form = child.querySelector('form')!, button = form.querySelector('button')!
    await act(async () => { nativeSubmit(form) })
    expect(button.disabled).toBe(true)
    await act(async () => { iframe.dispatchEvent(new Event('load')); iframe.dispatchEvent(new Event('load')) })
    expect(button.disabled).toBe(false)
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    // Exactly one listener survives repeated load events: the first submit remains native.
    await act(async () => { expect(nativeSubmit(form).defaultPrevented).toBe(false) })
    await act(async () => { iframe.dispatchEvent(new Event('error')) })
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(zh.tacitFrameError)
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    expect(button.disabled).toBe(false)
    await act(async () => { expect(nativeSubmit(form).defaultPrevented).toBe(false) })
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    await act(async () => { iframe.dispatchEvent(new Event('load')); nativeSubmit(form) })
    expect(button.disabled).toBe(true)
    view.dispose(); disposed = true
    expect(button.disabled).toBe(false)
    expect(form.querySelectorAll('button')[2]!.disabled).toBe(true)
    expect(nativeSubmit(form).defaultPrevented).toBe(false)
  } finally { if (!disposed) view.dispose() }
})

it('uses generic status for ordinary native forms and safely retries the marked investigation POST error page', async () => {
  const view = await render(fixture([]).tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!
    let child = await frameDocument(iframe, '<main><form method="post" action="/tacit/cases/save"><button>保存</button></form></main>')
    await act(async () => { expect(nativeSubmit(child.querySelector('form')!).defaultPrevented).toBe(false) })
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain(zh.tacitFormSubmitting)
    const target = '/tacit/workbench/investigation?case=production'
    child = await frameDocument(iframe, investigationForm.replace('<main>', '<main data-tacit-submit-error data-tacit-return-target="' + target + '">'), '/tacit/investigation/start')
    expect(new URLSearchParams(window.location.search).get('tacit')).toBe(target)
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    expect(view.container.querySelector('[role="alert"]')).toBeNull()
    const form = child.querySelector('form')!
    await act(async () => { expect(nativeSubmit(form).defaultPrevented).toBe(false) })
    expect(view.container.querySelector('[role="status"]')?.textContent).toContain(zh.tacitInvestigationSubmitting)
    await act(async () => { expect(nativeSubmit(form).defaultPrevented).toBe(true) })
    const before = window.location.href
    await frameDocument(iframe, investigationForm, '/tacit/investigation/start')
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(zh.tacitFrameError)
    expect(view.container.querySelector('[role="status"]')).toBeNull()
    expect(window.location.href).toBe(before)
  } finally { view.dispose() }
})

it.each([
  ['/tacit/investigation/start', 'https://foreign.example/tacit/workbench'],
  ['/tacit/investigation/start', '/tacit/workbench?redirect=foreign'],
  ['/tacit/cases/save', '/tacit/workbench/investigation?case=production'],
])('does not trust a POST-error marker at %s returning to %s', async (path, returned) => {
  const view = await render(fixture([]).tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!, before = window.location.href
    const child = await frameDocument(iframe, investigationForm.replace('<main>', '<main data-tacit-submit-error data-tacit-return-target="' + returned + '">'), path)
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(zh.tacitFrameError)
    expect(window.location.href).toBe(before)
    await act(async () => { expect(nativeSubmit(child.querySelector('form')!).defaultPrevented).toBe(false) })
    expect(view.container.querySelector('[role="status"]')).toBeNull()
  } finally { view.dispose() }
})

it('resolves historical root links inside the platform and reports missing Session links', async () => {
  window.history.replaceState(null, '', '/?case=old-case&result=old-result')
  const { ctx, tacit } = fixture([])
  expect(ctx.layout.selectPanel).toHaveBeenCalledWith('deeptacit')
  const view = await render(tacit, { t })
  try {
    const iframe = view.container.querySelector('iframe')!
    expect(iframe.getAttribute('src')).toBe('/tacit/legacy?case=old-case&result=old-result')
    iframe.contentDocument!.write('<html><body><a data-tacit-session="missing" href="#">打开会话</a></body></html>')
    await act(async () => { iframe.dispatchEvent(new Event('load')) })
    await act(async () => { iframe.contentDocument!.querySelector('a')!.click() })
    expect(ctx.uiWorkspace.openSession).not.toHaveBeenCalled()
    expect(view.container.textContent).toContain(zh.sessionNotListed)
  } finally { view.dispose() }
})

it('opens a Session deep link from a new platform tab and ignores untrusted workspace destinations', async () => {
  window.history.replaceState(null, '', '/?tacit=' + encodeURIComponent('/tacit/workbench?case=production') + '&tacitSession=master')
  const { ctx, tacit } = fixture(['master'])
  const view = await render(tacit, { t })
  expect(ctx.uiWorkspace.openSession).toHaveBeenCalledWith('master')
  view.dispose()
  window.history.replaceState(null, '', '/?tacit=' + encodeURIComponent('https://example.com/'))
  expect(fixture([]).ctx.layout.selectPanel).not.toHaveBeenCalled()
})

it('opens a listed Session through the workspace from the main panel', async () => {
  serve()
  const { ctx, main } = fixture(['master'])
  const view = await render(main, { t })
  await openMaster(view.container)
  expect(ctx.uiWorkspace.openSession).toHaveBeenCalledExactlyOnceWith('master')
  view.dispose()
})

it('reports a Session missing from the catalog in the interface language', async () => {
  serve()
  const { ctx, main } = fixture([])
  const view = await render(main, { t })
  await openMaster(view.container)
  expect(ctx.uiWorkspace.openSession).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(zh.sessionNotListed)
  view.dispose()
})

it('polls one request at a time, keeps the data while new dependencies load, and polls less while hidden', async () => {
  vi.useFakeTimers()
  const calls: { limit: number; done: (value: string[]) => void }[] = []
  let shown: { data?: string[]; limit: number } = { limit: 0 }
  let setLimit = (_limit: number) => {}
  function Harness() {
    const [limit, update] = useState(1)
    setLimit = update
    const { data } = usePoll(() => new Promise<string[]>(done => { calls.push({ limit, done }) }), [limit], 1000)
    shown = { ...data ? { data } : {}, limit }
    return null
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => { root.render(<Harness />) })
  expect(calls).toHaveLength(1)
  // A slow response holds the next poll back instead of overlapping.
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(calls).toHaveLength(1)
  await act(async () => { calls[0]!.done(['a']) })
  expect(shown.data).toEqual(['a'])
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(calls).toHaveLength(2)
  await act(async () => { setLimit(2) })
  expect(shown).toEqual({ data: ['a'], limit: 2 })
  await act(async () => { calls[2]!.done(['a', 'b']) })
  expect(shown.data).toEqual(['a', 'b'])
  // A late response to the superseded request must not replace the newer result.
  await act(async () => { calls[1]!.done(['stale']) })
  expect(shown.data).toEqual(['a', 'b'])
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  await act(async () => { calls[3]!.done(['a', 'b']) })
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(calls).toHaveLength(4)
  hidden.mockRestore()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(calls).toHaveLength(5)
  act(() => { root.unmount() })
  vi.useRealTimers()
})

it('tells a dsh-superagent that does not answer from a record it does not have, and words each failure by what failed', async () => {
  const messages = { offline: 'offline', notRunning: 'not running', serverError: (status: number) => `server ${status}`,
    requestFailed: (status: number) => `request ${status}`, setup: () => 'setup', user: ({ code }: { code: string }) => `user ${code}` }
  const call = caller(() => messages)
  const failure = async (answer: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(answer))
    const error = await call('GET tickets/:id', { id: 't1' }).then(() => undefined, (thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(ApiError)
    const { message, status, missing, details } = error as ApiError
    return { message, status, missing, unreachable: !!details.unreachable }
  }
  expect(await failure(async () => { throw new TypeError('Failed to fetch') })).toEqual({ message: 'offline', status: 0, missing: false,
    unreachable: true })
  // DSH's web server answers an empty 404 while dsh-superagent's routes are unregistered.
  expect(await failure(async () => new Response(null, { status: 404 }))).toEqual({ message: 'not running', status: 404, missing: false,
    unreachable: true })
  expect(await failure(async () => new Response(null, { status: 502 }))).toEqual({ message: 'server 502', status: 502, missing: false,
    unreachable: true })
  expect(await failure(async () => new Response('<html>Bad request</html>', { status: 400 }))).toEqual({ message: 'request 400',
    status: 400, missing: false, unreachable: false })
  expect(await failure(async () => Response.json({ error: 'Unknown ticket', code: 'unknownTicket' }, { status: 404 }))).toEqual({
    message: 'user unknownTicket', status: 404, missing: true, unreachable: false })
})
