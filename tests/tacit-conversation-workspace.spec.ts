// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { attachSourceReceipts, attachConversationWorkspace, attachDelegationComposer, attachOutputWorkspace, detailTarget } from '../src/client/conversation-workspace.ts'
import { followWorkbenchTheme } from '../src/client/tacit-theme.ts'
import { workspaceTarget } from '../src/tacit/platform-navigation.ts'
import { renderCurrentWorkStatus } from '../src/tacit/workbench-status.ts'

let release = () => {}
const page = '<div class="dt-workspace"><a data-tacit-drawer="来源" href="/tacit/workbench?case=a&view=materials">来源</a><span data-tacit-logo>DT</span></div><dialog class="dt-drawer"><header class="dt-drawer-header"><button data-tacit-drawer-back hidden><span></span></button><h2 id="dt-drawer-title"></h2><button data-tacit-drawer-close>关闭</button></header><a data-tacit-drawer-full></a><p class="dt-drawer-message" hidden></p><div class="dt-drawer-content"></div></dialog>'
const response = (body = '<form method="post" action="/tacit/delegation/submit"><input type="hidden" name="token" value="fixture-csrf"><input type="hidden" name="expectedRevision" value="7"><textarea name="message"></textarea><button>提交</button></form><a href="/tacit/workbench?case=a&view=results">成果</a>') => new Response('<main data-tacit-detail-view="materials" data-tacit-detail-case="a">' + body + '</main>', { headers: { 'Content-Type': 'text/html' } })
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
beforeEach(() => {
  window.history.replaceState(null, '', '/tacit/workbench?case=a')
  window.sessionStorage.clear()
  document.documentElement.setAttribute('data-tacit-surface', '')
  document.body.innerHTML = page
  const dialog = document.querySelector('dialog')!
  Object.defineProperty(dialog, 'showModal', { value() { this.open = true } })
  Object.defineProperty(dialog, 'show', { value() { this.open = true } })
  Object.defineProperty(dialog, 'close', { value() { this.open = false; this.dispatchEvent(new Event('close')) } })
  vi.stubGlobal('fetch', vi.fn(async () => response()))
})
afterEach(() => { release(); release = () => {}; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-tacit-surface'); document.documentElement.removeAttribute('data-tacit-embedded'); document.body.innerHTML = '' })

test.each(['https://other.example/tacit/workbench?case=a&view=materials', '/tacit/workbench?case=b&view=materials', '/tacit/api/cases?case=a', '/tacit/workbench?case=a&view=overview', '/tacit/workbench?case=a&view=materials&case=b', '/tacit/workbench?case=a&view=materials&redirect=evil'])('drawer rejects foreign or unrecognized targets: %s', value => {
  expect(detailTarget(value, window.location)).toBeUndefined()
})

test('the questions drawer shows only the header back button and restores the review entry on return', async () => {
  const results = '/tacit/workbench?case=a&view=results#change-impact'
  const questions = '/tacit/workbench?case=a&view=questions#necessary-questions'
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.href = results
  vi.mocked(fetch).mockImplementation(async raw => {
    const view = new URL(String(raw)).searchParams.get('view')
    const body = view === 'questions' ? '<article id="necessary-questions"><a data-tacit-drawer-parent="成果复核" href="' + results + '">‹ 成果复核</a></article>'
      : '<article id="change-impact"><a href="' + questions + '">查看需要补充的问题</a></article>'
    return new Response('<main data-tacit-detail-view="' + view + '" data-tacit-detail-case="a">' + body + '</main>',
      { headers: { 'Content-Type': 'text/html' } })
  })
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  const content = document.querySelector('.dt-drawer-content')!
  content.querySelector('a')!.click(); await flush()
  expect(navigate).toHaveBeenLastCalledWith(questions)
  const back = document.querySelector<HTMLButtonElement>('.dt-drawer-header > [data-tacit-drawer-back]')!
  expect(back.hidden).toBe(false)
  expect(back.textContent).toBe('成果复核')
  expect(content.querySelector('a')).toBeNull()
  back.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(results))
  expect(document.querySelector('dialog')?.open).toBe(true)
  expect(document.activeElement).toBe(content.querySelector('a'))
})

test('opening a material bookmark restores its drawer, fragment and category over the overview', async () => {
  const detail = '/tacit/workbench?case=a&view=materials&sourceCategory=links&source=article'
  window.history.replaceState(null, '', detail + '#material-preview')
  const main = document.createElement('main'); main.dataset.tacitInitialDetail = detail; document.body.prepend(main)
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  await flush()
  expect(window.location.search).toBe('?case=a&view=overview')
  expect(document.querySelector('dialog')?.open).toBe(true)
  expect(document.querySelector('#dt-drawer-title')?.textContent).toBe('材料预览')
  expect(fetch).toHaveBeenCalledWith(window.location.origin + detail + '&panel=1', expect.objectContaining({ method: 'GET' }))
  expect(navigate).toHaveBeenLastCalledWith(detail + '#material-preview')
  document.querySelector<HTMLButtonElement>('[data-tacit-drawer-close]')!.click()
  expect(navigate).toHaveBeenLastCalledWith('/tacit/workbench?case=a&view=overview')
})

test('a saved reading-coverage bookmark opens the deferred details', async () => {
  const old = '/tacit/workbench?case=a&view=materials'
  const detail = old + '&sourceDetail=coverage'
  window.history.replaceState(null, '', old + '#read-coverage')
  const main = document.createElement('main'); main.dataset.tacitInitialDetail = old; document.body.prepend(main)
  vi.mocked(fetch).mockResolvedValueOnce(response('<article id="read-coverage">读取缺口</article>'))
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  await flush()
  expect(fetch).toHaveBeenCalledWith(window.location.origin + detail + '&panel=1', expect.objectContaining({ method: 'GET' }))
  expect(navigate).toHaveBeenLastCalledWith(detail + '#read-coverage')
  expect(document.querySelector('dialog #read-coverage')).not.toBeNull()
})

test.each([
  ['progress&session=worker', 'progress', '当前工作'],
  ['work&selected=exact&fromReview=1', 'results#change-impact', '成果复核'],
  ['questions#necessary-questions', 'results#change-impact', '成果复核'],
  ['materials&sourceCategory=links', 'materials', '全部信息源'],
  ['materials&sourceCategory=feishu&sourceChat=oc_team', 'materials&sourceCategory=feishu', '飞书会话'],
])('direct drawer %s has one back button to its parent', async (target, destination, label) => {
  const base = '/tacit/workbench?case=a&view=', detail = base + target, parent = base + destination
  const detailUrl = new URL(detail, window.location.href); detailUrl.hash = ''
  window.history.replaceState(null, '', detail)
  const main = document.createElement('main'); main.dataset.tacitInitialDetail = detail; document.body.prepend(main)
  vi.mocked(fetch).mockImplementation(async raw => {
    const url = new URL(String(raw)), params = url.searchParams
    params.delete('panel')
    const session = params.get('session'), view = params.get('view')!
    return new Response('<main data-tacit-detail-view="' + view + '" data-tacit-detail-case="a"' + (session ? ' data-tacit-detail-session="' + session + '"' : '') + '>' +
      (url.href === detailUrl.href ? '<a data-tacit-drawer-parent="' + label + '" href="' + parent + '">‹ ' + label + '</a>' : '') +
      '<section data-tacit-live-status><h2>页面内容</h2></section></main>', { headers: { 'Content-Type': 'text/html' } })
  })
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  await flush()
  const back = document.querySelector<HTMLButtonElement>('.dt-drawer-header > [data-tacit-drawer-back]')!
  expect(back.hidden).toBe(false)
  expect(back.textContent).toBe(label)
  expect(document.querySelector('dialog a[data-tacit-drawer-parent]')).toBeNull()
  back.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(parent))
  expect(back.hidden).toBe(true)
})

test('drawer fetch is a single same-case authenticated GET, preserving native write payloads and draft across close', async () => {
  const workspace = attachConversationWorkspace(document); release = workspace.cleanup
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith('http://localhost:3000/tacit/workbench?case=a&view=materials&panel=1', expect.objectContaining({ method: 'GET', credentials: 'same-origin', redirect: 'error' }))
  expect(document.querySelector('[data-tacit-logo] svg')).not.toBeNull()
  const form = document.querySelector<HTMLFormElement>('dialog form')!
  expect(form.getAttribute('action')).toBe('/tacit/delegation/submit')
  expect(form.querySelector<HTMLInputElement>('[name=token]')!.value).toBe('fixture-csrf')
  expect(form.querySelector<HTMLInputElement>('[name=expectedRevision]')!.value).toBe('7')
  const field = form.querySelector('textarea')!; field.value = '未提交的纠正'
  document.querySelector<HTMLAnchorElement>('dialog .dt-drawer-content a')!.click(); await flush()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(document.querySelector('.dt-drawer-message')!.textContent).toContain('尚未提交')
  document.querySelector<HTMLButtonElement>('[data-tacit-drawer-close]')!.click()
  expect(workspace.isInteracting()).toBe(true)
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  expect(document.querySelector('dialog textarea')).toBe(field)
  expect(field.value).toBe('未提交的纠正')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('nested drawers return one step, restoring the previous disclosure and scroll without leaving the workbench', async () => {
  const results = '/tacit/workbench?case=a&view=results#change-impact'
  const original = '/tacit/workbench?case=a&view=work&selected=exact&fromReview=1#work-context'
  const resultsBody = '<article id="change-impact"><details><summary>受影响条目</summary><div class="coverage-gap-scroll"><a href="' + original + '">原结果</a></div></details></article>'
  const transport = vi.mocked(fetch)
  transport.mockImplementation(async raw => {
    const view = new URL(String(raw)).searchParams.get('view')
    if (view === 'materials') return response('<a href="' + results + '">成果</a>')
    return new Response('<main data-tacit-detail-view="' + view + '" data-tacit-detail-case="a">' +
      (view === 'results' ? resultsBody : '<article id="work-context">原结果详情</article>') + '</main>', { headers: { 'Content-Type': 'text/html' } })
  })
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  const dialog = document.querySelector('dialog')!, content = dialog.querySelector<HTMLElement>('.dt-drawer-content')!
  const back = dialog.querySelector<HTMLButtonElement>('[data-tacit-drawer-back]')!
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  expect(back.hidden).toBe(true)
  content.querySelector('a')!.click(); await flush()
  content.querySelector('details')!.open = true; content.scrollTop = 126; content.querySelector('.coverage-gap-scroll')!.scrollTop = 85
  content.querySelector('a')!.click(); await flush()
  expect(navigate).toHaveBeenLastCalledWith(original)
  expect(back.hidden).toBe(false)
  expect(back.textContent).toBe('成果复核')
  back.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(results))
  expect(content.querySelector('details')?.open).toBe(true)
  expect(content.scrollTop).toBe(126)
  expect(content.querySelector('.coverage-gap-scroll')!.scrollTop).toBe(85)
  expect(document.activeElement).toBe(content.querySelector('a'))
  expect(dialog.open).toBe(true)
  window.history.forward()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(original))
  expect(content.querySelector('#work-context')?.textContent).toBe('原结果详情')
})

test('browser Back closes the first drawer and Forward restores an unsent draft', async () => {
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  const dialog = document.querySelector('dialog')!, draft = dialog.querySelector('textarea')!
  draft.value = '未发送的内容'
  window.history.back()
  await vi.waitFor(() => expect(dialog.open).toBe(false))
  expect(navigate).toHaveBeenLastCalledWith('/tacit/workbench?case=a')
  window.history.forward()
  await vi.waitFor(() => expect(dialog.open).toBe(true))
  expect(dialog.querySelector('textarea')).toBe(draft)
  expect(draft.value).toBe('未发送的内容')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('session detail keeps the work drawer open and returns to the same task, scroll and disclosures', async () => {
  const progress = '/tacit/workbench?case=a&view=progress'
  const detail = progress + '&session=worker'
  document.querySelector('[data-tacit-drawer]')?.setAttribute('href', progress)
  const transport = vi.mocked(fetch).mockImplementation(async raw => {
    const session = new URL(String(raw)).searchParams.get('session')
    const body = session ? '<article><a data-tacit-drawer-parent="当前工作" href="' + progress + '">‹ 当前工作</a><h2 id="work-session-heading" tabindex="-1">本次任务</h2></article>'
      : '<section data-tacit-live-status><ul class="wb-activities"><li><details><summary>历史任务</summary><a data-tacit-session-detail data-tacit-drawer="会话详情" href="' + detail + '">查看会话详情</a></details></li></ul></section>'
    return new Response('<main data-tacit-detail-view="progress" data-tacit-detail-case="a"' + (session ? ' data-tacit-detail-session="worker"' : '') + '>' + body + '</main>',
      { headers: { 'Content-Type': 'text/html' } })
  })
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  const dialog = document.querySelector('dialog')!, content = dialog.querySelector<HTMLElement>('.dt-drawer-content')!
  const list = content.querySelector('.wb-activities')!, disclosure = list.querySelector('details')!, entry = list.querySelector('a')!
  disclosure.open = true; content.scrollTop = 120; list.scrollTop = 88
  entry.click(); await flush()
  expect(dialog.open).toBe(true)
  expect(navigate).toHaveBeenLastCalledWith(detail)
  expect(document.activeElement).toBe(content.querySelector('h2'))
  const back = dialog.querySelector<HTMLButtonElement>('[data-tacit-drawer-back]')!
  expect(back.textContent).toBe('当前工作')
  expect(content.querySelector('[data-tacit-drawer-parent]')).toBeNull()
  back.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(progress))
  expect(content.querySelector('.wb-activities')).toBe(list)
  expect(disclosure.open).toBe(true)
  expect(content.scrollTop).toBe(120)
  expect(list.scrollTop).toBe(88)
  expect(document.activeElement).toBe(entry)
  expect(transport).toHaveBeenCalledTimes(2)
})

test.each([
  { action: '/tacit/tasks/continue' },
  { action: '/tacit/delegation/continue' },
  { action: '/tacit/delegation/continue', scopeOnly: true },
  { action: '/tacit/skills/repair-and-continue' },
  { action: '/tacit/recovery/continue' },
  { action: '/tacit/recovery/continue-group' },
  { action: '/tacit/recovery/shared-coordinator' },
])('submitting $action refreshes the same open work drawer at its current scroll position', async ({ action, scopeOnly }) => {
  vi.useFakeTimers()
  const link = document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!
  link.href = '/tacit/workbench?case=a&view=progress'; link.dataset.tacitDrawer = '当前工作'
  const panel = (body: string) => new Response('<main data-tacit-detail-view="progress" data-tacit-detail-case="a"><section data-tacit-live-status></section>' + body + '</main>', { headers: { 'Content-Type': 'text/html' } })
  const submitted = Promise.withResolvers<Response>(), refreshed = Promise.withResolvers<Response>()
  const transport = vi.mocked(fetch)
  const scope = scopeOnly ? '<input type="hidden" name="scopeOnly" value="true">' : ''
  transport.mockResolvedValueOnce(panel(`<form method="post" action="${action}"><input type="hidden" name="caseId" value="a"><input type="hidden" name="token" value="fixture-csrf"><input type="hidden" name="key" value="one">${scope}<label><input type="checkbox" name="confirmation" value="retain-unknown-and-continue" required>确认</label><button type="submit">继续</button></form>`))
    .mockReturnValueOnce(submitted.promise).mockReturnValueOnce(refreshed.promise)
  release = attachConversationWorkspace(document).cleanup
  link.click(); await flush()
  const dialog = document.querySelector('dialog')!, content = dialog.querySelector<HTMLElement>('.dt-drawer-content')!, form = content.querySelector('form')!
  const button = form.querySelector('button')!
  const request = () => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }))
  expect(request()).toBe(false)
  expect(transport).toHaveBeenCalledTimes(1)
  form.querySelector<HTMLInputElement>('[name=confirmation]')!.checked = true
  content.scrollTop = 120
  expect(request()).toBe(false); expect(request()).toBe(false)
  expect(transport).toHaveBeenCalledTimes(2)
  expect(transport.mock.calls[1]![0]).toBe(window.location.origin + action)
  const [, options] = transport.mock.calls[1]!
  expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error', headers: { Accept: 'application/json', 'x-tacit-request': '1' } })
  expect(String(options?.body)).toBe('caseId=a&token=fixture-csrf&key=one' + (scopeOnly ? '&scopeOnly=true' : '') + '&confirmation=retain-unknown-and-continue')
  expect(dialog.open).toBe(true); expect(button.disabled).toBe(true)
  submitted.resolve(Response.json({ caseId: 'a' })); await flush()
  expect(transport).toHaveBeenCalledTimes(3)
  expect(dialog.open).toBe(true); expect(content.querySelector('form')).toBe(form)
  refreshed.resolve(panel('<p>原任务已排队</p>')); await flush()
  expect(document.querySelector('dialog')).toBe(dialog)
  expect(dialog.open).toBe(true); expect(content.scrollTop).toBe(120)
  expect(content.textContent).toContain('原任务已排队')
  const message = dialog.querySelector<HTMLElement>('.dt-drawer-message')!
  expect(message.textContent).toBe(scopeOnly ? '材料范围已恢复。' : '续跑请求已提交。')
  vi.advanceTimersByTime(4999)
  expect(message.hidden).toBe(false)
  vi.advanceTimersByTime(1)
  expect(message.hidden).toBe(true)
  expect(dialog.open).toBe(true); expect(content.scrollTop).toBe(120)
  expect(content.textContent).toContain('原任务已排队')
  expect(window.location.pathname + window.location.search).toBe('/tacit/workbench?case=a')
})

test('a rejected continuation stays in the work drawer and explains the rejection without resending', async () => {
  vi.useFakeTimers()
  const link = document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!
  link.href = '/tacit/workbench?case=a&view=progress'; link.dataset.tacitDrawer = '当前工作'
  const transport = vi.mocked(fetch)
  transport.mockResolvedValueOnce(new Response('<main data-tacit-detail-view="progress" data-tacit-detail-case="a"><section data-tacit-live-status></section><form method="post" action="/tacit/tasks/continue"><input type="hidden" name="caseId" value="a"><button type="submit">继续原任务</button></form></main>', { headers: { 'Content-Type': 'text/html' } }))
    .mockResolvedValueOnce(Response.json({ error: '工作状态已变化，请刷新进度。' }, { status: 400 }))
  release = attachConversationWorkspace(document).cleanup
  link.click(); await flush()
  const dialog = document.querySelector('dialog')!, form = dialog.querySelector('form')!, button = form.querySelector('button')!
  button.click(); await flush()
  expect(transport).toHaveBeenCalledTimes(2)
  expect(dialog.open).toBe(true); expect(button.disabled).toBe(false)
  expect(dialog.querySelector('form')).toBe(form)
  const message = dialog.querySelector<HTMLElement>('.dt-drawer-message')!
  vi.advanceTimersByTime(5000)
  expect(message.hidden).toBe(false)
  expect(message.textContent).toBe('工作状态已变化，请刷新进度。')
})

test('review controls refresh with GET and open and return from questions in the same drawer', async () => {
  const results = '/tacit/workbench?case=a&view=results#change-impact'
  const questions = '/tacit/workbench?case=a&view=questions#necessary-questions'
  const link = document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!
  link.href = results; link.dataset.tacitDrawer = '成果待复核'
  const panel = (view: string, body: string) => new Response('<main data-tacit-detail-view="' + view + '" data-tacit-detail-case="a">' + body + '</main>', { headers: { 'Content-Type': 'text/html' } })
  const controls = '<form method="get" data-tacit-refresh-progress><button type="submit">刷新复核进度</button></form><a href="' + questions + '">查看需要补充的问题 →</a>'
  const transport = vi.mocked(fetch)
  transport.mockResolvedValueOnce(panel('results', controls)).mockResolvedValueOnce(panel('results', '<p>复核中 2 项</p>' + controls))
    .mockResolvedValueOnce(panel('questions', '<article id="necessary-questions"><a data-tacit-drawer-parent="成果复核" href="' + results + '">‹ 成果复核</a></article>'))
    .mockResolvedValueOnce(panel('results', controls))
  const navigate = vi.fn()
  release = attachConversationWorkspace(document, false, {}, navigate).cleanup
  link.click(); await flush()
  const dialog = document.querySelector('dialog')!, content = dialog.querySelector('.dt-drawer-content')!
  const refresh = () => content.querySelector<HTMLButtonElement>('form button')!
  refresh().click(); await flush()
  expect(transport).toHaveBeenNthCalledWith(2, window.location.origin + results.split('#')[0] + '&panel=1', expect.objectContaining({ method: 'GET' }))
  expect(content.textContent).toContain('复核中 2 项')
  expect(document.activeElement).toBe(refresh())
  expect(navigate).toHaveBeenLastCalledWith(results)
  content.querySelector('a')!.click(); await flush()
  expect(navigate).toHaveBeenLastCalledWith(questions)
  dialog.querySelector<HTMLButtonElement>('[data-tacit-drawer-back]')!.click()
  await vi.waitFor(() => expect(navigate).toHaveBeenLastCalledWith(results))
  expect(dialog.open).toBe(true)
  expect(transport).toHaveBeenCalledTimes(4)
})

test('a single Router handoff leaves the workbench open and refreshes the review receipt in place', async () => {
  const link = document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!
  link.href = '/tacit/workbench?case=a&view=results#change-impact'; link.dataset.tacitDrawer = '成果复核'
  const panel = (body: string) => new Response('<main data-tacit-detail-view="results" data-tacit-detail-case="a"><article id="change-impact">' + body + '</article></main>', { headers: { 'Content-Type': 'text/html' } })
  const transport = vi.mocked(fetch)
  transport.mockResolvedValueOnce(panel('<form method="post" action="/tacit/delegation/revalidation"><input type="hidden" name="caseId" value="a"><input type="hidden" name="digest" value="fixture-digest"><button type="submit">交给主 Agent 复核</button></form>'))
    .mockResolvedValueOnce(Response.json({ caseId: 'a' })).mockResolvedValueOnce(panel('<p>3 项已交给主 Agent，等待安排复核。</p>'))
  release = attachConversationWorkspace(document).cleanup
  link.click(); await flush()
  const dialog = document.querySelector('dialog')!, button = dialog.querySelector('form button') as HTMLButtonElement
  button.click(); button.click(); await flush()
  expect(transport).toHaveBeenCalledTimes(3)
  expect(transport.mock.calls[1]![0]).toBe(window.location.origin + '/tacit/delegation/revalidation')
  expect(String(transport.mock.calls[1]![1]?.body)).toBe('caseId=a&digest=fixture-digest')
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('.dt-drawer-message')?.textContent).toBe('复核已交给主 Agent。')
  expect(dialog.querySelector('#change-impact')?.textContent).toContain('3 项已交给主 Agent')
})

test('graph records open exact local evidence in the drawer without fetching or navigating to legacy pages', async () => {
  document.querySelector('.dt-workspace')!.insertAdjacentHTML('beforeend', '<section data-work-explorer><div data-work-viewport><svg><a class="wg-node event" data-node="event-1" data-tacit-drawer="依据与版本" data-graph-record="event-1" href="/tacit/workbench?case=a&view=work&selected=event-1#work-explorer"><text>事件一</text></a><a class="wg-node" data-node="event-2" data-tacit-drawer="依据与版本" data-graph-record="event-2" href="/tacit/workbench?case=a&view=work&selected=event-2#work-explorer"><text>事件二</text></a></svg></div><aside><section data-work-panel="event-1" hidden><h3>岗位编排与人工门禁</h3><p>第一版原文依据</p><a href="/tacit/api/material?case=a&revision=original-1">固定原件</a></section><section data-work-panel="event-2" hidden><h3>更正事件</h3><p>第二版原文依据</p></section></aside></section>')
  const originalUrl = window.location.href, viewport = document.querySelector('[data-work-viewport]')!
  viewport.scrollTop = 240; viewport.scrollLeft = 130
  release = attachConversationWorkspace(document).cleanup
  const nodes = document.querySelectorAll<SVGAElement>('[data-graph-record]')
  // jsdom omits this browser SVG API. Model it explicitly so this test catches
  // accidental HTMLAnchorElement assumptions in real SVG node navigation.
  for (const node of nodes) Object.defineProperty(node, 'target', { value: { baseVal: '', animVal: '' } })
  nodes[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  expect(document.querySelector('dialog')!.open).toBe(true)
  expect(document.querySelector('dialog')!.classList.contains('dt-graph-drawer')).toBe(true)
  expect(document.querySelector('[data-work-explorer]')!.contains(document.querySelector('dialog'))).toBe(true)
  expect(document.querySelector('#dt-drawer-title')!.textContent).toBe('依据与版本')
  expect(document.querySelector('.dt-drawer-content')!.textContent).toContain('第一版原文依据')
  expect(document.querySelector('.dt-drawer-content [data-work-explorer]')).toBeNull()
  expect(document.querySelector('[data-tacit-drawer-full]')).toBeNull()
  expect(document.querySelector('.dt-drawer-content a')!.getAttribute('href')).toContain('revision=original-1')
  nodes[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  expect(document.querySelector('.dt-drawer-content')!.textContent).toContain('第二版原文依据')
  expect(document.querySelector('.dt-drawer-content')!.textContent).not.toContain('第一版原文依据')
  expect(nodes[1]!.classList.contains('is-selected')).toBe(true)
  expect(nodes[0]!.classList.contains('is-selected')).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
  expect(window.location.href).toBe(originalUrl)
  expect([viewport.scrollTop, viewport.scrollLeft]).toEqual([240, 130])
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  expect(document.querySelector('dialog')!.open).toBe(false)
  nodes[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  expect(document.querySelector('dialog')!.open).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-tacit-drawer-close]')!.click()
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[data-tacit-drawer-full]')).toBeNull()
  expect(document.querySelector('dialog')!.classList.contains('dt-graph-drawer')).toBe(false)
  expect(document.querySelector('[data-work-explorer]')!.contains(document.querySelector('dialog'))).toBe(false)
})

test('graph fetches only the selected record and ignores an older response after switching to a link', async () => {
  const recordUrl = (id: string) => '/tacit/workbench?case=a&view=work&graphRecord=1&selected=' + id
  const graph = document.createElement('section')
  graph.setAttribute('data-work-explorer', '')
  graph.innerHTML = `<svg>
    <a class="wg-node trace" data-node="t" data-tacit-drawer data-graph-record="t" href="${recordUrl('t')}"><text>轨迹</text></a>
    <a class="wg-node event" data-node="e"><text>事件</text></a>
    <a data-from="t" data-to="e"></a>
    <a data-tacit-drawer data-graph-record="te" href="${recordUrl('te')}"><text>连线</text></a>
    <a data-tacit-drawer data-graph-record="new" href="${recordUrl('new')}"><text>新选中记录</text></a>
    <a data-tacit-drawer data-graph-record="next" href="${recordUrl('next')}"><text>下一条记录</text></a></svg>`
  document.querySelector('.dt-workspace')!.append(graph)
  release = attachConversationWorkspace(document).cleanup
  const panel = (id: string, title: string, related = '') => new Response(
    `<main data-tacit-detail-view="work" data-tacit-detail-case="a"><article data-graph-detail="${id}"><h3>${title}</h3></article><div data-graph-related-panels hidden>${related}</div></main>`,
    { headers: { 'Content-Type': 'text/html' } })
  let finishOlder!: (response: Response) => void
  vi.mocked(fetch)
    .mockResolvedValueOnce(panel('t', '轨迹记录', '<section data-work-panel="e"><h3>关联事件</h3><h4>内容</h4><p>原文内容</p></section>'))
    .mockResolvedValueOnce(panel('te', '连线记录'))
    .mockImplementationOnce(() => new Promise(resolve => { finishOlder = resolve }))
    .mockResolvedValueOnce(panel('next', '最新选中依据'))
  const click = (id: string) => graph.querySelector('[data-graph-record="' + id + '"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  const content = document.querySelector('.dt-drawer-content')!
  expect(graph.querySelector('[data-work-panel]')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  click('t')
  expect(graph.querySelector('dialog[open].dt-graph-drawer')).not.toBeNull()
  await flush()
  expect(fetch).toHaveBeenCalledExactlyOnceWith(window.location.origin + recordUrl('t') + '&panel=1', expect.objectContaining({ method: 'GET' }))
  expect(content.querySelector('[data-graph-trace-content]')?.textContent).toContain('原文内容')
  expect(content.querySelector('[data-graph-related-panels]')).toBeNull()
  click('te'); await flush()
  expect(content.textContent).toContain('连线记录')
  click('new'); click('next'); await flush()
  const olderRequest = vi.mocked(fetch).mock.calls[2]?.[1]
  expect(olderRequest?.signal?.aborted).toBe(true)
  finishOlder(panel('new', '已取消的轨迹'))
  await flush()
  expect(content.textContent).toContain('最新选中依据')
})

test('trace drawer surfaces cited context and exact related records without filling unknown identities or unrelated projects', () => {
  document.querySelector('.dt-workspace')!.insertAdjacentHTML('beforeend', `<section data-work-explorer>
    <svg><a class="wg-node trace" data-node="t" data-tacit-drawer="依据与版本" data-graph-record="t" href="/tacit/workbench?case=a&view=work&selected=t"><text>同源需求</text></a>
    <a class="wg-node event" data-node="e"></a><a class="wg-node knowledge" data-node="k"></a><a class="wg-node event" data-node="unrelated"></a>
    <a data-from="t" data-to="e"></a><a data-from="k" data-to="t"></a><a data-from="t" data-to="e"></a></svg>
    <section data-work-panel="t"><h3>同源需求</h3><p class="wg-freshness">待复核</p><h4>限制与未知</h4><p>不能与其他项目自动合并</p><dl><dt>项目</dt><dd>未知</dd></dl>
    <blockquote><p class="meta">支持材料</p><p>同一份网表</p><p class="meta">P0250 · source</p><a href="/tacit/api/material?case=a&revision=original-r1">固定原件</a><details><summary>附近原文</summary><p>设计和仿真两条线共用同一份网表、焊盘与叠层。</p></details></blockquote></section>
    <section data-work-panel="e"><h3>提出同源校验要求</h3><h4>内容</h4><p>以数据比对验收，不以渲染代替。</p><h4>限制</h4><p>真实工程未复测</p></section>
    <section data-work-panel="k"><h3>同源规则</h3><h4>内容</h4><p>最终全物理验证保留。</p></section>
    <section data-work-panel="unrelated"><h3>不相关项目</h3><h4>内容</h4><p>不得混入该轨迹</p></section></section>`)
  release = attachConversationWorkspace(document).cleanup
  document.querySelector('[data-graph-record="t"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  const content = document.querySelector('.dt-drawer-content')!, top = content.querySelector('[data-graph-trace-content]')!
  expect(top.textContent).toContain('设计和仿真两条线共用同一份网表、焊盘与叠层。')
  expect(top.textContent).toContain('以数据比对验收，不以渲染代替。')
  expect(top.textContent).toContain('最终全物理验证保留。')
  expect(top.textContent).not.toContain('不得混入该轨迹')
  expect(top.querySelectorAll('article')).toHaveLength(2)
  expect(top.querySelector('a')!.getAttribute('href')).toContain('revision=original-r1')
  expect(content.querySelector('dd')!.textContent).toBe('未知')
  expect(content.textContent).toContain('不能与其他项目自动合并')
  expect(fetch).not.toHaveBeenCalled()
  expect(document.querySelector('[data-work-panel="t"] [data-graph-trace-content]')).toBeNull()
  document.querySelector('[data-node="e"]')!.setAttribute('data-tacit-drawer', '依据与版本')
  document.querySelector('[data-node="e"]')!.setAttribute('data-graph-record', 'e')
  document.querySelector('[data-node="e"]')!.setAttribute('href', '/tacit/workbench?case=a&view=work&selected=e')
  document.querySelector('[data-node="e"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  expect(content.textContent).toContain('真实工程未复测')
  expect(content.textContent).toContain('关联业务轨迹')
  expect(content.textContent).toContain('同源需求')
  expect(content.textContent).toContain('P0250 · source')
  expect(fetch).not.toHaveBeenCalled()
})

test.each([true, false])('older progress panels load validated live status without losing their saved records (same case: %s)', async sameCase => {
  const link = document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!
  link.href = '/tacit/workbench?case=a&view=progress'; link.dataset.tacitDrawer = '当前工作'
  vi.mocked(fetch).mockImplementation(async url => String(url).includes('/status?')
    ? Response.json({ revision: 'new', status: { caseId: sameCase ? 'a' : 'foreign', title: '独立核验', description: '正在核对', tone: 'running',
      configured: true, needsRevalidation: false, revalidationCount: 0, activities: [] } })
    : new Response('<main data-tacit-detail-view="progress" data-tacit-detail-case="a"><p>已保存的工作记录</p></main>', { headers: { 'Content-Type': 'text/html' } }))
  release = attachConversationWorkspace(document).cleanup
  link.click(); await flush(); await flush()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetch).mock.calls.every(([, options]) => options?.method === 'GET' && options.credentials === 'same-origin' && options.redirect === 'error')).toBe(true)
  expect(document.querySelector('.dt-drawer-content')!.textContent).toContain('已保存的工作记录')
  expect(!!document.querySelector('dialog [data-tacit-live-status]')).toBe(sameCase)
  if (!sameCase) expect(document.querySelector('.dt-drawer-message')!.textContent).toContain('实时状态暂时无法读取')
})

test.each(['<main data-tacit-detail-view="materials" data-tacit-detail-case="b">foreign</main>', '<main data-tacit-detail-view="materials" data-tacit-detail-case="a"><img onerror="bad()"></main>'])('rejects incorrect case and executable detail response', async html => {
  vi.mocked(fetch).mockResolvedValue(new Response(html, { headers: { 'Content-Type': 'text/html' } }))
  release = attachConversationWorkspace(document).cleanup
  document.querySelector<HTMLAnchorElement>('[data-tacit-drawer]')!.click(); await flush()
  expect(document.querySelector('dialog [role=alert]')!.textContent).toContain('暂时无法读取')
  expect(document.querySelector('dialog img')).toBeNull()
})

test('approved surface remains light even when host is dark; compact status keeps actual unknown-call warning', () => {
  document.body.setAttribute('data-ds-dark-theme', '')
  const cleanup = followWorkbenchTheme(document)
  expect(document.documentElement.hasAttribute('data-ds-dark-theme')).toBe(false); cleanup()
  const html = renderCurrentWorkStatus({ caseId: 'a', title: '模型连接中断，结果待核对', description: '保留未知费用记录，不重复提交。', tone: 'warning', configured: true, revalidationCount: 0, needsRevalidation: false, activities: [], callHistory: { unknownCount: 1, authorizedUnknownCount: 0, terminalCount: 0 } })
  expect(html).toContain('模型连接中断'); expect(html).toContain('未知费用'); expect(html).toContain('详情 ↗')
  expect(html).not.toContain('查看待恢复工作')
  expect(html).not.toContain('dt-work-card running')
  expect(html).toContain('dt-work-strip')
  expect(html).not.toContain('wb-call-history')
  expect(html).toContain('data-tacit-drawer="当前工作"')
  document.body.removeAttribute('data-ds-dark-theme')
})

test('panel query is constrained to explicit detail views and current case', () => {
  expect(workspaceTarget('/tacit/workbench?case=a&view=materials&panel=1')).toBeDefined()
  for (const target of ['/tacit/history?case=a&view=materials&panel=1', '/tacit/workbench?view=materials&panel=1', '/tacit/workbench?case=a&panel=1', '/tacit/workbench?case=a&view=materials&panel=2']) expect(workspaceTarget(target)).toBeUndefined()
})

test('output tabs, search, responsive conversation and knowledge reuse preserve drafts without submitting', async () => {
  const { attachOutputWorkspace } = await import('../src/client/conversation-workspace.ts')
  document.body.innerHTML = '<button data-tacit-chat-toggle></button><div class="dt-workspace"><section class="dt-results"><div role="tablist"><button data-tacit-output-tab="knowledge">知识</button><button data-tacit-output-tab="skills">技能</button></div><div class="dt-output-tools"><button data-knowledge-filter="all"></button><button data-knowledge-filter="verified"></button><input data-tacit-knowledge-search></div><div data-tacit-output-panel="knowledge"><article data-knowledge-state="verified" data-knowledge-search="版本核对"><button data-tacit-use-knowledge="引用知识 r2"></button></article><article data-knowledge-state="pending" data-knowledge-search="字段未知"></article><p data-tacit-no-matches hidden></p></div><div data-tacit-output-panel="skills">没有技能</div></section><section id="dt-conversation-panel"><button data-tacit-chat-close></button><form><textarea name="message">未发送目标</textarea></form></section></div>'
  const submitted = vi.fn(); document.addEventListener('submit', submitted)
  const cleanup = attachOutputWorkspace(document)
  try {
    document.querySelector<HTMLButtonElement>('[data-tacit-output-tab="skills"]')!.click()
    expect(document.querySelector<HTMLElement>('[data-tacit-output-panel="knowledge"]')!.hidden).toBe(true)
    const skills = document.querySelector<HTMLButtonElement>('[data-tacit-output-tab="skills"]')!
    skills.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    expect(document.querySelector('[data-tacit-output-tab="knowledge"]')!.getAttribute('aria-selected')).toBe('true')
    document.querySelector<HTMLButtonElement>('[data-knowledge-filter="verified"]')!.click()
    expect(document.querySelector<HTMLElement>('[data-knowledge-state="pending"]')!.hidden).toBe(true)
    const input = document.querySelector<HTMLInputElement>('[data-tacit-knowledge-search]')!
    input.value = '不存在'; input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(document.querySelector<HTMLElement>('[data-tacit-no-matches]')!.hidden).toBe(false)
    document.querySelector<HTMLButtonElement>('[data-tacit-use-knowledge]')!.click()
    expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('未发送目标\n\n引用知识 r2')
    expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(true)
    document.querySelector<HTMLButtonElement>('[data-tacit-chat-close]')!.click()
    expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-collapsed')).toBe(true)
    document.body.insertAdjacentHTML('beforeend', '<dialog class="dt-drawer" open><button type="button" data-tacit-use-knowledge="补充知识 r2" data-tacit-supplement-in-chat>在对话中补充</button></dialog>')
    const drawer = document.querySelector<HTMLDialogElement>('dialog.dt-drawer')!
    Object.defineProperty(drawer, 'close', { value() { this.open = false } })
    drawer.querySelector('button')!.click()
    const draft = document.querySelector<HTMLTextAreaElement>('textarea')!
    expect(drawer.open).toBe(false)
    expect(document.activeElement).toBe(draft)
    expect(draft.value).toBe('未发送目标\n\n引用知识 r2\n\n补充知识 r2')
    drawer.open = true
    drawer.innerHTML = '<button type="button" data-tacit-use-knowledge="按判断表核对 r2">在对话中核对适用性</button>'
    drawer.querySelector('button')!.click()
    expect(drawer.open).toBe(false)
    expect(document.activeElement).toBe(draft)
    expect(draft.value).toBe('未发送目标\n\n引用知识 r2\n\n补充知识 r2\n\n按判断表核对 r2')
    expect(submitted).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled()
    document.querySelector('[data-tacit-output-panel="knowledge"]')!.insertAdjacentHTML('beforeend', '<article data-knowledge-state="verified" data-knowledge-search="不存在"></article>')
    await flush()
    expect(input.value).toBe('不存在')
    expect(document.querySelector<HTMLElement>('[data-tacit-no-matches]')!.hidden).toBe(true)
    expect(document.querySelector('[data-tacit-output-tab="knowledge"]')!.getAttribute('aria-selected')).toBe('true')
  } finally { cleanup(); document.removeEventListener('submit', submitted) }
})

test('the supplement filter follows evidence gaps independently of verification status', () => {
  document.body.innerHTML = '<div class="dt-workspace"><div class="dt-results"><button data-tacit-output-tab="knowledge">知识</button><button data-knowledge-filter="all">全部</button><button data-knowledge-filter="partial">局部待补充</button>' +
    '<article id="pending" data-knowledge-state="pending"></article><article id="pending-gap" data-knowledge-state="pending" data-knowledge-needs-supplement></article>' +
    '<article id="changed" data-knowledge-state="changed"></article><article id="partial" data-knowledge-state="partial" data-knowledge-needs-supplement></article></div></div>'
  release = attachOutputWorkspace(document)
  document.querySelector<HTMLButtonElement>('[data-knowledge-filter=partial]')!.click()
  const visible = () => [...document.querySelectorAll('[data-knowledge-state]:not([hidden])')].map(card => card.id)
  expect(visible()).toEqual(['pending-gap', 'partial'])
  document.querySelector<HTMLButtonElement>('[data-knowledge-filter=all]')!.click()
  expect(visible()).toEqual(['pending', 'pending-gap', 'changed', 'partial'])
})

test('reference search toggle and inline graph preserve the two-tab layout and never run a task', async () => {
  const { attachOutputWorkspace } = await import('../src/client/conversation-workspace.ts')
  document.body.innerHTML = '<div class="dt-workspace"><section class="dt-results"><button data-tacit-output-tab="knowledge"></button><button data-tacit-output-tab="skills"></button><div data-tacit-output-panel="knowledge"><button data-output-view="knowledge:list"></button><button data-output-view="knowledge:graph"></button><div class="dt-output-tools"><button data-tacit-search-toggle aria-expanded="false"></button><input data-tacit-knowledge-search hidden></div><div data-output-list="knowledge">真实知识</div><div data-output-graph="knowledge" hidden>真实图谱</div></div><div data-tacit-output-panel="skills" hidden></div></section><section id="dt-conversation-panel"><textarea name="message">已有草稿</textarea></section></div>'
  const cleanup = attachOutputWorkspace(document)
  try {
    const field = document.querySelector<HTMLInputElement>('[data-tacit-knowledge-search]')!
    expect(field.hidden).toBe(true)
    document.querySelector<HTMLButtonElement>('[data-tacit-search-toggle]')!.click()
    expect(field.hidden).toBe(false); expect(document.activeElement).toBe(field)
    field.value = '规则'; field.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector<HTMLButtonElement>('[data-output-view="knowledge:graph"]')!.click()
    expect(document.querySelector<HTMLElement>('[data-output-list]')!.hidden).toBe(true)
    expect(document.querySelector<HTMLElement>('[data-output-graph]')!.hidden).toBe(false)
    document.querySelector<HTMLButtonElement>('[data-output-view="knowledge:list"]')!.click()
    expect(field.value).toBe('规则'); expect(field.hidden).toBe(false)
    expect(document.querySelector('textarea')!.value).toBe('已有草稿')
    expect(fetch).not.toHaveBeenCalled()
  } finally { cleanup() }
})


const composer = '<form class="wb-delegation-form" method="post" action="/tacit/delegation/submit"><input name="token" type="hidden" value="unchanged-csrf"><input name="key" type="hidden" value="same-key"><textarea name="message" required></textarea><textarea name="source"></textarea><button type="submit">发送并继续</button></form>'
test('Enter submits the existing message form once with native validation and its exact source/CSRF payload', () => {
  document.body.innerHTML = composer
  const form = document.querySelector('form')!, field = form.querySelector<HTMLTextAreaElement>('[name=message]')!
  const submitted = vi.fn((event: Event) => event.preventDefault()); form.addEventListener('submit', submitted)
  release = attachDelegationComposer(document)
  field.value = '业务补充'; form.querySelector<HTMLTextAreaElement>('[name=source]')!.value = '授权目录'
  const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  field.dispatchEvent(key)
  expect(key.defaultPrevented).toBe(true); expect(submitted).toHaveBeenCalledTimes(1)
  expect(new FormData(form).get('message')).toBe('业务补充'); expect(new FormData(form).get('source')).toBe('授权目录')
  expect(new FormData(form).get('token')).toBe('unchanged-csrf'); expect(new FormData(form).get('key')).toBe('same-key')
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }))
  expect(submitted).toHaveBeenCalledTimes(1)
  expect(fetch).not.toHaveBeenCalled()
})

test('Shift+Enter, input-method confirmation, source fields, blanks and disabled controls do not send', () => {
  document.body.innerHTML = composer
  const form = document.querySelector('form')!, field = form.querySelector<HTMLTextAreaElement>('[name=message]')!
  const submit = vi.spyOn(form, 'requestSubmit'); release = attachDelegationComposer(document); field.value = '还在选字'
  for (const options of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }]) {
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }); field.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(false)
  }
  field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  form.querySelector('[name=source]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  field.value = '   '; field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  field.value = '有效补充'; form.querySelector('button')!.disabled = true
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(submit).not.toHaveBeenCalled()
  release(); form.querySelector('button')!.disabled = false
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(submit).not.toHaveBeenCalled()
})

const outputChat = '<button data-tacit-chat-toggle>对话</button><div class="dt-workspace"><section class="dt-results"><button data-tacit-output-tab="knowledge">知识</button><div data-tacit-output-panel="knowledge"></div></section><section id="dt-conversation-panel"><button data-tacit-chat-close>关闭对话</button>' + composer + '</section></div>'
test('narrow-screen conversation stays open after native message navigation and remains scoped to the same case', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  document.body.innerHTML = outputChat; let dispose = attachOutputWorkspace(document)
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(false)
  document.querySelector<HTMLButtonElement>('[data-tacit-chat-toggle]')!.click()
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(true)
  dispose()
  window.history.replaceState(null, '', '/tacit/workbench?case=a#delegation-conversation')
  document.body.innerHTML = outputChat; dispose = attachOutputWorkspace(document)
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-tacit-chat-close]')!.click(); dispose()
  document.body.innerHTML = outputChat; dispose = attachOutputWorkspace(document)
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(false); dispose()
  window.history.replaceState(null, '', '/tacit/workbench?case=b'); document.body.innerHTML = outputChat
  release = attachOutputWorkspace(document)
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(false)
})

test('direct message redirect opens conversation even when presentation storage is unavailable', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage unavailable') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable') })
  window.history.replaceState(null, '', '/tacit/workbench?case=a#delegation-conversation')
  document.body.innerHTML = outputChat; release = attachOutputWorkspace(document)
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-tacit-chat-close]')!.click()
  expect(document.querySelector('.dt-workspace')!.classList.contains('dt-chat-open')).toBe(false)
})

function inlinePage() {
  document.body.innerHTML = '<main data-tacit-poll-url="/tacit/workbench/status?case=a" data-tacit-revision="old"><div class="wb-conversation"></div><div class="dt-results"><p>已有成果</p></div>'
    + composer.replace('<input name="token"', '<input name="caseId" type="hidden" value="a"><input name="expectedRevision" type="hidden" value="2"><input name="token"') + '</main>'
  return document.querySelector('form')!
}
const messageReceipt = () => Response.json({ caseId: 'a', caseRevision: 3, messageRevisionId: 'message-revision', target: '/tacit/workbench?case=a&view=overview#delegation-conversation' })
const liveMessage = () => new Response('<main data-tacit-poll-url="/tacit/workbench/status?case=a" data-tacit-revision="new"><div class="wb-conversation"><article class="wb-message user">已保存的消息</article></div><div class="dt-results"><p>已有成果</p></div></main>', { headers: { 'content-type': 'text/html' } })
test('sources stay visible as a pending count, go in the send payload, and clear only after confirmation', async () => {
  const form = inlinePage(), message = form.querySelector<HTMLTextAreaElement>('[name=message]')!
  const source = form.querySelector<HTMLTextAreaElement>('[name=source]')!, button = form.querySelector('button')!
  source.insertAdjacentHTML('beforebegin', '<details open data-tacit-composer-sources><summary>附上信息来源<span data-tacit-source-count hidden></span></summary></details>')
  const panel = form.querySelector('details')!, count = panel.querySelector<HTMLElement>('[data-tacit-source-count]')!
  panel.append(source)
  button.setAttribute('aria-label', '发送并继续')
  release = attachDelegationComposer(document)
  message.value = '业务补充'
  source.value = '来源甲\n\n来源乙'
  source.dispatchEvent(new Event('input', { bubbles: true }))
  expect(count.hidden).toBe(false)
  expect(count.textContent).toContain('2 条')
  expect(button.getAttribute('aria-label')).toBe('发送并继续（含 2 条信息源）')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: '请核对来源' }, { status: 400 }))
  form.requestSubmit(button); await flush()
  expect(source.value).toBe('来源甲\n\n来源乙')
  expect(panel.open).toBe(true)
  const payload = new URLSearchParams(vi.mocked(fetch).mock.calls[0]![1]!.body as string)
  expect(payload.get('source')).toBe(source.value)
  panel.open = false
  vi.mocked(fetch).mockResolvedValueOnce(messageReceipt()).mockResolvedValueOnce(liveMessage())
  form.requestSubmit(button); await flush(); await flush()
  expect(source.value).toBe('')
  expect(count.hidden).toBe(true)
  expect(button.getAttribute('aria-label')).toBe('发送并继续')
  expect(vi.mocked(fetch).mock.calls[1]![1]!.body).toContain('source=')
  expect(new URLSearchParams(vi.mocked(fetch).mock.calls[1]![1]!.body as string).get('source')).toBe(payload.get('source'))
})

test('existing-case send uses an idempotent asynchronous POST and merges messages without navigation, focus loss or clearing new typing', async () => {
  const form = inlinePage(), field = form.querySelector<HTMLTextAreaElement>('[name=message]')!, notice = vi.fn(), onSent = vi.fn()
  const deferred = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockImplementationOnce(() => deferred.promise).mockImplementationOnce(async () => liveMessage())
  release = attachDelegationComposer(document, { notice, onSent }); field.value = '已发送的消息'; field.focus()
  const here = location.href
  form.requestSubmit(form.querySelector('button')!); form.requestSubmit(form.querySelector('button')!)
  expect(fetch).toHaveBeenCalledTimes(1); expect(fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ method: 'POST', credentials: 'same-origin', redirect: 'error', headers: expect.objectContaining({ 'x-tacit-request': '1', Accept: 'application/json' }) }))
  const payload = new URLSearchParams(vi.mocked(fetch).mock.calls[0]![1]!.body as string)
  expect(payload.get('token')).toBe('unchanged-csrf'); expect(payload.get('key')).toBe('same-key')
  field.value = '发送期间新输入的内容'; deferred.resolve(messageReceipt()); await flush(); await flush()
  expect(onSent).toHaveBeenCalledTimes(1); expect(document.querySelector('.wb-message')?.textContent).toBe('已保存的消息')
  expect(location.href).toBe(here); expect(document.querySelector('form')).toBe(form); expect(document.activeElement).toBe(field)
  expect(field.value).toBe('发送期间新输入的内容'); expect(form.querySelector<HTMLInputElement>('[name=expectedRevision]')!.value).toBe('3')
  expect(form.querySelector<HTMLInputElement>('[name=key]')!.value).not.toBe('same-key'); expect(form.querySelector('button')!.disabled).toBe(false)
})

test('lost send response retains the exact request for explicit reconciliation and never silently resends new input', async () => {
  const form = inlinePage(), field = form.querySelector<HTMLTextAreaElement>('[name=message]')!, notice = vi.fn()
  vi.mocked(fetch).mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(messageReceipt()).mockResolvedValueOnce(liveMessage())
  release = attachDelegationComposer(document, { notice }); field.value = '原消息'; form.requestSubmit(form.querySelector('button')!); await flush()
  expect(field.value).toBe('原消息'); expect(form.querySelector('button')!.disabled).toBe(false)
  const first = vi.mocked(fetch).mock.calls[0]![1]!.body
  field.value = '后续草稿'; form.requestSubmit(form.querySelector('button')!); await flush(); await flush()
  expect(vi.mocked(fetch).mock.calls[1]![1]!.body).toBe(first); expect(field.value).toBe('后续草稿')
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('先核对上一条消息'))
})

test('rejected inline message keeps the draft and reports error in place', async () => {
  const form = inlinePage(), field = form.querySelector<HTMLTextAreaElement>('[name=message]')!, notice = vi.fn()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: '来源需要修正' }, { status: 400 }))
  release = attachDelegationComposer(document, { notice }); field.value = '保留的消息'; form.requestSubmit(form.querySelector('button')!); await flush()
  expect(field.value).toBe('保留的消息'); expect(notice).toHaveBeenCalledWith(expect.stringContaining('来源需要修正'))
  expect(form.querySelector('button')!.disabled).toBe(false); expect(document.querySelector('form')).toBe(form)
})


test('source receipts refresh without replacing authorization forms or conversation drafts', async () => {
  document.body.innerHTML += '<article data-source-receipt data-source-observation="watch"><p data-source-connection></p><p data-source-processing></p><p data-source-times></p><p data-source-reason></p><form><textarea>未提交</textarea></form></article>'
  const field = document.querySelector('textarea')!
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({caseId:'a',sources:[{objectId:'watch',connection:'在线收件',processing:'事项已停止 · 仅保存消息，不执行任务',reason:'只保存',lastReceivedAt:'2026-11-25T03:00:00Z',lastClassifiedAt:null,pendingCount:2}]}),{headers:{'Content-Type':'application/json'}})))
  release = attachSourceReceipts(document,'a'); await flush()
  expect(document.querySelector('[data-source-connection]')!.textContent).toBe('在线收件')
  expect(document.querySelector('[data-source-processing]')!.textContent).toContain('已停止')
  expect(document.querySelector('[data-source-times]')!.textContent).toContain('2 条待分析')
  expect(document.querySelector('textarea')).toBe(field)
  expect(field.value).toBe('未提交')
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/tacit/observation/status?case=a'),expect.objectContaining({credentials:'same-origin',redirect:'error'}))
})

test('matter keyboard ordering persists across page reattachment without changing links or triggering work', async () => {
  const { attachMatterOrder } = await import('../src/client/conversation-workspace.ts')
  localStorage.clear()
  const markup='<nav class="dt-matters"><a href="?case=a" data-matter-id="a">A</a><a href="?case=b" data-matter-id="b">B</a><a href="?case=c" data-matter-id="c">C</a></nav>'
  document.body.innerHTML=markup
  let dispose=attachMatterOrder(document)
  const b=document.querySelector<HTMLAnchorElement>('[data-matter-id=b]')!;b.focus();b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',altKey:true,bubbles:true,cancelable:true}))
  expect(Array.from(document.querySelectorAll('[data-matter-id]')).map(e=>e.getAttribute('data-matter-id'))).toEqual(['b','a','c'])
  expect(b.getAttribute('href')).toBe('?case=b')
  expect(document.activeElement).toBe(b)
  dispose();document.body.innerHTML=markup;dispose=attachMatterOrder(document)
  expect(Array.from(document.querySelectorAll('[data-matter-id]')).map(e=>e.getAttribute('data-matter-id'))).toEqual(['b','a','c'])
  dispose();localStorage.clear()
})

test('matter drag drop persists, cancellation restores order and dropping does not navigate', async () => {
  const { attachMatterOrder } = await import('../src/client/conversation-workspace.ts')
  localStorage.clear()
  document.body.innerHTML='<nav class="dt-matters"><a href="?case=a" data-matter-id="a">A</a><a href="?case=b" data-matter-id="b">B</a><a href="?case=c" data-matter-id="c">C</a></nav>'
  release=attachMatterOrder(document)
  const [a,b,c]=Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-matter-id]'))
  const ids=()=>Array.from(document.querySelectorAll('[data-matter-id]')).map(e=>e.getAttribute('data-matter-id'))
  a!.dispatchEvent(new Event('dragstart',{bubbles:true}))
  c!.dispatchEvent(new MouseEvent('dragover',{bubbles:true,cancelable:true,clientY:1}))
  expect(ids()).toEqual(['b','c','a'])
  a!.dispatchEvent(new Event('dragend',{bubbles:true}))
  expect(ids()).toEqual(['a','b','c'])
  expect(localStorage.getItem('deeptacit.matter-order.v1')).toBeNull()
  c!.dispatchEvent(new Event('dragstart',{bubbles:true}))
  a!.dispatchEvent(new MouseEvent('dragover',{bubbles:true,cancelable:true,clientY:0}))
  a!.dispatchEvent(new Event('drop',{bubbles:true,cancelable:true}))
  c!.dispatchEvent(new Event('dragend',{bubbles:true}))
  expect(ids()).toEqual(['c','a','b'])
  expect(JSON.parse(localStorage.getItem('deeptacit.matter-order.v1')!)).toEqual(['c','a','b'])
  expect(c!.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))).toBe(false)
  release();release=()=>{};localStorage.clear()
})

test('receipt refresh rejects foreign case data and stops polling when disposed', async () => {
  document.body.innerHTML='<article data-source-receipt data-source-observation="watch"><p data-source-connection>原状态</p></article>'
  const fetcher=vi.fn(async(_url: unknown,_options?: RequestInit)=>Response.json({caseId:'other',sources:[{objectId:'watch',connection:'错误状态',processing:'active',reason:'x',pendingCount:0}]}))
  vi.stubGlobal('fetch',fetcher)
  const clear=vi.spyOn(window,'clearInterval')
  release=attachSourceReceipts(document,'a');await flush()
  expect(document.querySelector('[data-source-connection]')!.textContent).toBe('原状态')
  const signal=fetcher.mock.calls[0]![1]!.signal as AbortSignal
  release();release=()=>{}
  expect(signal.aborted).toBe(true);expect(clear).toHaveBeenCalledTimes(1)
})

test('embedded pointer grip drag saves order without native link navigation', async () => {
  const { attachMatterOrder } = await import('../src/client/conversation-workspace.ts')
  localStorage.clear()
  document.body.innerHTML='<nav class="dt-matters"><a href="?case=a" data-matter-id="a">A<span class="dt-matter-grip">⠿</span></a><a href="?case=b" data-matter-id="b">B<span class="dt-matter-grip">⠿</span></a></nav>'
  const a=document.querySelector<HTMLAnchorElement>('[data-matter-id=a]')!,b=document.querySelector<HTMLAnchorElement>('[data-matter-id=b]')!
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>b})
  release=attachMatterOrder(document)
  const pointer=(type:string,y:number)=>new PointerEvent(type,{bubbles:true,cancelable:true,pointerId:1,button:0,clientX:10,clientY:y})
  a.querySelector('span')!.dispatchEvent(pointer('pointerdown',0))
  document.dispatchEvent(pointer('pointermove',20));document.dispatchEvent(pointer('pointerup',20))
  expect(JSON.parse(localStorage.getItem('deeptacit.matter-order.v1')!)).toEqual(['b','a'])
  expect(a.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))).toBe(false)
  release();release=()=>{};localStorage.clear();delete (document as any).elementFromPoint
})

test('header display controls follow the selected outcome tab and retain each view mode', () => {
  document.body.innerHTML='<div class="dt-workspace"><section class="dt-results"><header><button data-tacit-output-tab="knowledge">知识</button><button data-tacit-output-tab="skills">Skill</button><div data-output-view-controls="knowledge"><button data-output-view="knowledge:list">列表</button><button data-output-view="knowledge:graph">图谱</button></div><div data-output-view-controls="skills"><button data-output-view="skills:list">列表</button><button data-output-view="skills:graph">图谱</button></div></header><section data-tacit-output-panel="knowledge"><div data-output-list="knowledge"></div><div data-output-graph="knowledge"></div></section><section data-tacit-output-panel="skills"><div data-output-list="skills"></div><div data-output-graph="skills"></div></section></section></div>'
  release=attachOutputWorkspace(document)
  const click=(selector:string)=>document.querySelector<HTMLButtonElement>(selector)!.click()
  const controls=(kind:string)=>document.querySelector<HTMLElement>('[data-output-view-controls="'+kind+'"]')!
  expect(controls('knowledge').hidden).toBe(false);expect(controls('skills').hidden).toBe(true)
  click('[data-output-view="knowledge:graph"]');click('[data-tacit-output-tab="skills"]')
  expect(controls('knowledge').hidden).toBe(true);expect(controls('skills').hidden).toBe(false)
  expect(document.querySelector('[data-output-view="skills:list"]')!.getAttribute('aria-pressed')).toBe('true')
  click('[data-tacit-output-tab="knowledge"]')
  expect(controls('knowledge').hidden).toBe(false)
  expect(document.querySelector('[data-output-view="knowledge:graph"]')!.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector<HTMLElement>('[data-output-graph="knowledge"]')!.hidden).toBe(false)
})
