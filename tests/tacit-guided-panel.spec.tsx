// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TacitPanel, type PickDirectory } from '../src/client/tacit.tsx'
import { zh } from '../src/client/locales.ts'
import type { T } from '../src/client/text.ts'
import { renderCurrentWorkStatus, renderWorkbenchStatus, type WorkbenchStatus } from '../src/tacit/workbench-status.ts'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const t = ((key: keyof typeof zh) => zh[key] ?? key) as T
let root: Root | undefined, container: HTMLDivElement
const path = '/tacit/workbench?case=production'
const directoryForm = `<main><form method="post" action="/tacit/investigation/start"><input type="hidden" name="token" value="csrf"><input name="directory" value="/approved/typed"><button type="button" data-tacit-directory-picker data-tacit-root="/approved">Choose</button><button type="submit">Run</button></form></main>`
const polled = (inside = '', url = '/tacit/workbench/status?case=production') => `<main data-tacit-poll-url="${url}" data-tacit-revision="before">${inside}</main>`
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }) }
async function mount(html: string, picker?: PickDirectory, location = path) {
  await act(async () => { root!.render(<TacitPanel t={t} openSession={async () => {}} pickDirectory={picker} />) })
  const iframe = container.querySelector('iframe')!
  const child = await load(iframe, html, location)
  return { iframe, child }
}
async function load(iframe: HTMLIFrameElement, html: string, location = path) {
  iframe.contentWindow!.history.replaceState(null, '', location)
  const child = iframe.contentDocument!
  child.open(); child.write('<html><body>' + html + '</body></html>')
  await act(async () => { iframe.dispatchEvent(new Event('load')) })
  return child
}
const tick = async (ms = 10000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const click = async (element: Element) => { await act(async () => { (element as HTMLElement).click() }); await flush() }
beforeEach(() => {
  vi.useFakeTimers(); window.history.replaceState(null, '', '/')
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ revision: 'before' })))
})
afterEach(() => {
  act(() => { root?.unmount() }); root = undefined; container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

test('without a picker hides the dead affordance and leaves full-path paste and native fields intact', async () => {
  const { child } = await mount(directoryForm)
  expect(child.querySelector<HTMLButtonElement>('[data-tacit-directory-picker]')!.hidden).toBe(true)
  expect(child.querySelector('[data-tacit-picker-fallback]')!.textContent).toContain('完整目录路径')
  const directory = child.querySelector<HTMLInputElement>('[name=directory]')!
  directory.value = '/approved/pasted'; directory.dispatchEvent(new Event('input', { bubbles: true }))
  expect(directory.value).toBe('/approved/pasted')
  expect(child.querySelector<HTMLInputElement>('[name=token]')!.value).toBe('csrf')
  expect(child.querySelector('form')!.getAttribute('action')).toBe('/tacit/investigation/start')
})

test.each([null, '/approved/selected'])('picker cancellation/success never submit (%s)', async selected => {
  const picker = vi.fn(async () => selected), { child } = await mount(directoryForm, picker)
  const submitted = vi.fn(); child.addEventListener('submit', submitted)
  await click(child.querySelector('[data-tacit-directory-picker]')!)
  expect(picker).toHaveBeenCalledTimes(1); expect(submitted).not.toHaveBeenCalled()
  expect(child.querySelector<HTMLInputElement>('[name=directory]')!.value).toBe(selected ?? '/approved/typed')
  expect(child.querySelector<HTMLButtonElement>('[data-tacit-directory-picker]')!.disabled).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

test.each(['/other/selected', '/approved-evil/selected', '/approved/../other', 'relative'])('out-of-range picker selection preserves manual input (%s)', async selected => {
  const { child } = await mount(directoryForm, async () => selected)
  await click(child.querySelector('[data-tacit-directory-picker]')!)
  expect(child.querySelector<HTMLInputElement>('[name=directory]')!.value).toBe('/approved/typed')
  expect(container.querySelector('[role=alert]')!.textContent).toContain('获批范围')
})

test('picker failures are readable, disable the unavailable chooser and keep manual input', async () => {
  const { child } = await mount(directoryForm, () => { throw new Error('Host chooser unavailable') })
  await click(child.querySelector('[data-tacit-directory-picker]')!)
  expect(container.querySelector('[role=alert]')!.textContent).toContain('Host chooser unavailable')
  expect(child.querySelector<HTMLButtonElement>('[data-tacit-directory-picker]')!.disabled).toBe(true)
  expect(child.querySelector('[data-tacit-picker-fallback]')).not.toBeNull()
  expect(child.querySelector<HTMLInputElement>('[name=directory]')!.value).toBe('/approved/typed')
})

test('pending picker is single-flight and cannot overwrite typing made while choosing', async () => {
  let resolve!: (path: string | null) => void
  const picker = vi.fn(() => new Promise<string | null>(ok => { resolve = ok })), { child } = await mount(directoryForm, picker)
  const button = child.querySelector<HTMLButtonElement>('[data-tacit-directory-picker]')!
  await click(button); await click(button)
  const directory = child.querySelector<HTMLInputElement>('[name=directory]')!; directory.value = '/approved/newer'
  directory.dispatchEvent(new Event('input', { bubbles: true }))
  await act(async () => { resolve('/approved/selected') }); await flush()
  expect(picker).toHaveBeenCalledTimes(1); expect(directory.value).toBe('/approved/newer')
  expect(container.querySelector('[role=alert]')!.textContent).toContain('已保留新输入')
})

test('no poll marker means no state requests or timer', async () => {
  await mount('<main>Static document</main>'); await tick(30000)
  expect(fetch).not.toHaveBeenCalled()
})

test('an early empty workbench load waits for the host and retries the exact view without reloading the shell', async () => {
  const target = path + '&view=results#change-impact'
  window.history.replaceState(null, '', '/?' + new URLSearchParams({ tacit: target }))
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Host restarting'))
    .mockResolvedValueOnce(Response.json({ alive: true, runtime: 'superagent+harness' }))
  const { iframe } = await mount('<pre>Service unavailable</pre>', undefined, target)
  expect(container.querySelector('[data-tacit-frame-recovery]')?.textContent).toContain('正在重新连接')
  await tick(1500)
  expect(container.querySelector('iframe')).toBe(iframe)
  await tick(1500)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch).toHaveBeenLastCalledWith('/tacit/api/liveness', expect.objectContaining({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' }))
  const reopened = container.querySelector('iframe')!
  expect(reopened).not.toBe(iframe)
  expect(reopened.getAttribute('src')).toBe(target)
  await load(reopened, '<main>Restored</main>', target)
  expect(container.querySelector('[data-tacit-frame-recovery]')).toBeNull()
  expect(new URLSearchParams(window.location.search).get('tacit')).toBe(target)
  await tick(6000)
  expect(container.querySelector('iframe')).toBe(reopened)
})

test('frame recovery stops on an authentication error and keeps native login recovery visible', async () => {
  vi.mocked(fetch).mockResolvedValue(new Response('', { status: 401 }))
  const { iframe } = await mount('<pre>Service unavailable</pre>')
  const navigate = vi.spyOn(iframe, 'setAttribute')
  await tick(1500)
  expect(container.querySelector('[data-tacit-frame-recovery]')?.textContent).toContain('本机启动入口登录')
  await tick(10000)
  expect(fetch).toHaveBeenCalledOnce()
  expect(navigate).not.toHaveBeenCalled()
  await load(iframe, '<main data-tacit-login-required>需要重新登录</main>')
  expect(container.querySelector('[data-tacit-frame-recovery]')).toBeNull()
  expect(iframe.contentDocument!.querySelector('main')?.textContent).toBe('需要重新登录')
})

test('history link reveals collapsed destination, keeps the shell URL and highlights for five seconds on every click', async () => {
  const location = path + '&view=advanced'
  const { child, iframe } = await mount('<main><a href="' + location + '#skill-draft-history">History</a><details><summary>Skills</summary><article id="business-skills"><div id="skill-draft-history">History contents</div></article></details></main>', undefined, location)
  const target = child.getElementById('skill-draft-history')!, link = child.querySelector('a')!
  const navigate = vi.spyOn(iframe, 'setAttribute')
  await click(link)
  expect(child.querySelector('details')!.open).toBe(true)
  expect(target.classList.contains('wb-anchor-highlight')).toBe(true)
  expect(new URLSearchParams(window.location.search).get('tacit')).toBe(location + '#skill-draft-history')
  expect(child.getElementById('business-skills')!.classList.contains('wb-anchor-highlight')).toBe(false)
  await tick(4999); expect(target.classList.contains('wb-anchor-highlight')).toBe(true)
  await tick(1); expect(target.classList.contains('wb-anchor-highlight')).toBe(false)
  await click(link); expect(target.classList.contains('wb-anchor-highlight')).toBe(true)
  expect(navigate).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled()
  await load(iframe, '<main>Another page</main>')
  expect(target.classList.contains('wb-anchor-highlight')).toBe(false)
})

test('arriving from another page at the history fragment automatically opens the containing details', async () => {
  const { child } = await mount('<main><details><summary>Skills</summary><article id="business-skills"><div id="skill-draft-history">History</div></article></details></main>', undefined, path + '&view=advanced#business-skills')
  expect(child.querySelector('details')!.open).toBe(true)
  expect(child.getElementById('business-skills')!.classList.contains('wb-anchor-highlight')).toBe(false)
  expect(child.getElementById('skill-draft-history')!.classList.contains('wb-anchor-highlight')).toBe(true)
  await tick(5000)
  expect(child.getElementById('skill-draft-history')!.classList.contains('wb-anchor-highlight')).toBe(false)
  expect(fetch).not.toHaveBeenCalled()
})

test.each(['https://evil.invalid/tacit/workbench/status?case=production', '//evil.invalid/tacit/workbench/status?case=production',
  '/tacit/api/budget?case=production', '/tacit/workbench/status/?case=production', '/tacit/workbench/status?case=other',
  '/tacit/workbench/status?case=production&case=other', '/tacit/workbench/status?case=production&redirect=https://evil.invalid',
  '/tacit/workbench/status?case=production#fragment', 'javascript:alert(1)'])('untrusted status URL is never fetched: %s', async url => {
  await mount(polled('', url)); await tick(20000); expect(fetch).not.toHaveBeenCalled()
})

test('status polling is same-origin read-only, no-change preserves the page', async () => {
  const { iframe } = await mount(polled())
  const navigate = vi.spyOn(iframe, 'setAttribute'); await tick()
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, options] = vi.mocked(fetch).mock.calls[0]!
  expect(new URL(String(url)).pathname).toBe('/tacit/workbench/status')
  expect(options).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
  expect(options!.signal).toBeInstanceOf(AbortSignal)
  expect(navigate).not.toHaveBeenCalled()
})

test('changed revision never reloads the document; status-only pages continue read-only polling', async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ revision: 'after' }))
  const { iframe } = await mount(polled())
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick(); expect(navigate).not.toHaveBeenCalled()
  // Polling no longer depends on a document navigation.
  await tick(20000); expect(fetch).toHaveBeenCalledTimes(3)
})

test('the same waiting request updates its elapsed time on unchanged revisions without reloading or losing a message', async () => {
  const status: WorkbenchStatus = { ...activityStatus(), activities: [{ ...activityStatus().activities[0]!, state: 'running',
    since: new Date(Date.now()).toISOString(), step: '正在修正成果：核对原文引用；等待模型响应' }] }
  const { child, iframe } = await mount(polled(renderCurrentWorkStatus(status) + '<textarea></textarea>'))
  const input = child.querySelector('textarea')!; input.value = '保留未发送内容'
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status }))
  await tick(20000)
  expect(child.querySelector('.dt-work-description')!.textContent).toContain('本次请求已等待 20 秒')
  expect(input.value).toBe('保留未发送内容'); expect(navigate).not.toHaveBeenCalled()
})

test('dirty inputs survive progress updates without a manual refresh button', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after' }))
  const { iframe, child } = await mount(polled('<form><textarea name="answer"></textarea></form>'))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {}), answer = child.querySelector('textarea')!
  answer.value = 'unsubmitted human answer'; answer.dispatchEvent(new Event('input', { bubbles: true }))
  await tick(); expect(navigate).not.toHaveBeenCalled(); expect(answer.value).toBe('unsubmitted human answer')
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
  expect(container.querySelector('[data-tacit-notice]')).toBeNull()
})

test('in-place updates continue polling and show a later interrupted state without navigation', async () => {
  const { iframe, child } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)))
  vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'running-step', status: activityStatus() }))
  await tick()
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'interrupted', status: interruptedStatus() }))
  await tick(20000)
  expect(fetch).toHaveBeenCalledTimes(3)
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('模型连接中断，结果待核对')
  expect(child.querySelector('[data-tacit-live-status]')?.classList.contains('running')).toBe(false)
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
})

test('browser-restored input before load is an unsaved draft even without an input event', async () => {
  const { iframe, child } = await mount(polled('<input name="answer" value="saved">'))
  child.querySelector<HTMLInputElement>('input')!.value = 'restored unsent answer'
  await act(async () => { iframe.dispatchEvent(new Event('load')) })
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after' }))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick(); expect(navigate).not.toHaveBeenCalled()
  expect(child.querySelector<HTMLInputElement>('input')!.value).toBe('restored unsent answer')
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
})

test('focused editing and later blur never cause a document reload', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after' }))
  const { iframe, child } = await mount(polled('<textarea></textarea>'))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  child.querySelector('textarea')!.focus(); await tick(); child.querySelector('textarea')!.blur(); await tick()
  expect(navigate).not.toHaveBeenCalled(); expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
})

test('native POST remains valid, double-submit is synchronous and progress cannot reload during submit', async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ revision: 'after' }))
  const form = '<form method="post" action="/tacit/investigation/start"><input name="directory" value="/approved"><button type="submit">Run</button></form>'
  const { iframe, child } = await mount(polled(form)), element = child.querySelector('form')!
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  const one = new Event('submit', { bubbles: true, cancelable: true }), two = new Event('submit', { bubbles: true, cancelable: true })
  await act(async () => { element.dispatchEvent(one); element.dispatchEvent(two) })
  expect(one.defaultPrevented).toBe(false); expect(two.defaultPrevented).toBe(true)
  await tick(); expect(navigate).not.toHaveBeenCalled()
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
})

test('POST error-page retained drafts cannot auto-refresh even when their new default values match', async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ revision: 'after' }))
  const html = polled('<input name="directory" value="/approved/missing">').replace('<main ', `<main data-tacit-submit-error data-tacit-return-target="${path}" `)
  const { iframe, child } = await mount(html, undefined, '/tacit/investigation/start')
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick(); expect(navigate).not.toHaveBeenCalled()
  expect(child.querySelector<HTMLInputElement>('input')!.value).toBe('/approved/missing')
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
})

test('poll is single-flight and unmount aborts the request and clears its interval', async () => {
  vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
  await mount(polled()); await tick(); await tick(20000)
  expect(fetch).toHaveBeenCalledTimes(1)
  const signal = vi.mocked(fetch).mock.calls[0]![1]!.signal!
  act(() => { root!.unmount() }); root = undefined
  expect(signal.aborted).toBe(true)
  await tick(20000); expect(fetch).toHaveBeenCalledTimes(1)
})

test('document navigation releases old poll request and prevents late picker adoption', async () => {
  let resolve!: (path: string | null) => void
  vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
  const { iframe, child } = await mount(polled(directoryForm), () => new Promise(ok => { resolve = ok }))
  await click(child.querySelector('[data-tacit-directory-picker]')!); await tick()
  const signal = vi.mocked(fetch).mock.calls[0]![1]!.signal!
  await load(iframe, '<main>Next static page</main>')
  expect(signal.aborted).toBe(true)
  await act(async () => { resolve('/approved/late') }); await tick(20000)
  expect(fetch).toHaveBeenCalledTimes(1); expect(iframe.contentDocument!.body.textContent).toBe('Next static page')
})

test('invalid status or rejected redirect never navigates and does not mutate input', async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ revision: 'after', redirect: 'https://evil.invalid' }))
  const { iframe } = await mount(polled('<input value="kept">')), navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick(); expect(navigate).not.toHaveBeenCalled(); expect(container.textContent).toContain(zh.tacitProgressCheckFailed)
})

const activityStatus = (title = '独立核验动态参验规则') => ({ caseId: 'production', title: 'AI 正在处理', description: '下方是实际执行活动', tone: 'running', configured: true,
  needsRevalidation: false, revalidationCount: 0, activities: [{ ticketId: 'ticket', sessionId: 'worker', title, role: '独立核验', state: 'running', step: '读取原图', at: '2026-11-12T03:40:00Z' }] })
const interruptedStatus = (): WorkbenchStatus => ({ ...activityStatus(), title: '模型连接中断，结果待核对', description: '当前请求已中断，已有成果保留。', tone: 'warning',
  activities: [{ ...activityStatus().activities[0]!, state: 'failed', step: '请求中断', at: '2026-11-12T04:00:00Z' }] })

test.each([false, true])('a focused detailed activity report never freezes status, including an open disclosure (%s)', async open => {
  const running = activityStatus() as WorkbenchStatus
  running.activities[0]!.progress = '完整核验汇报'.repeat(60)
  const html = polled(renderWorkbenchStatus(running) + '<textarea></textarea>')
  const { iframe, child } = await mount(html)
  const details = child.querySelector('details')!, summary = details.querySelector('summary')!
  details.open = open; summary.focus()
  const input = child.querySelector('textarea')!; input.value = '保留未发送的更正'
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: { ...interruptedStatus(), activities: [{ ...interruptedStatus().activities[0]!, progress: running.activities[0]!.progress }] } }))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick()
  const card = child.querySelector('[data-tacit-live-status]')!
  expect(card.classList.contains('running')).toBe(false)
  expect(card.textContent).toContain('模型连接中断，结果待核对')
  expect(card.textContent).not.toContain('读取原图')
  expect(card.querySelector('.wb-status-spinner')).toBeNull()
  expect(card.querySelector('details')!.open).toBe(open)
  expect(child.activeElement).toBe(card.querySelector('summary'))
  expect(input.value).toBe('保留未发送的更正'); expect(navigate).not.toHaveBeenCalled()
  await tick()
  expect(child.querySelector('details')!.open).toBe(open)
  expect(child.activeElement).toBe(child.querySelector('summary'))
})

test('compact detail link retains focus while live progress updates without expanding the conversation header', async () => {
  const { child } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus) + '<textarea>保留未发送的更正</textarea>'))
  const card = child.querySelector('.dt-work-card')!
  const link = child.querySelector<HTMLAnchorElement>('.dt-work-detail')!; link.focus()
  const running = activityStatus() as WorkbenchStatus
  running.activities[0]!.step = '读取更新依据'
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status: running }))
  await tick()
  expect(child.querySelector('.dt-work-card.running')).toBe(card)
  expect(card.textContent).toContain('读取更新依据')
  expect(child.activeElement).toBe(card.querySelector('.dt-work-detail'))
  vi.mocked(fetch).mockRejectedValue(new Error('network unavailable'))
  await tick()
  expect(card.hasAttribute('data-tacit-status-stale')).toBe(true)
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status: interruptedStatus() }))
  await tick()
  expect(child.querySelector('.dt-work-card.warning')).toBe(card)
  expect(card.textContent).toContain('模型连接中断')
  expect(card.hasAttribute('data-tacit-status-stale')).toBe(false)
  expect(child.querySelector('.dt-work-card details')).toBeNull()
  expect(child.activeElement).toBe(child.querySelector('.dt-work-detail'))
  expect(child.querySelector('textarea')!.value).toBe('保留未发送的更正')
})

test('the open work drawer and compact strip both receive live status without replacing drawer inputs', async () => {
  const running = activityStatus() as WorkbenchStatus
  const { child } = await mount(polled(renderCurrentWorkStatus(running) + '<dialog open><input value="原值">' + renderWorkbenchStatus(running) + '</dialog>'))
  const input = child.querySelector('dialog input') as HTMLInputElement; input.value = '尚未提交的核对意见'
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: interruptedStatus() }))
  await tick()
  const cards = Array.from(child.querySelectorAll('[data-tacit-live-status]'))
  expect(cards).toHaveLength(2)
  expect(cards.every(card => card.textContent!.includes('模型连接中断'))).toBe(true)
  expect(child.querySelector('dialog')!.open).toBe(true)
  expect(input.isConnected).toBe(true); expect(input.value).toBe('尚未提交的核对意见')
  vi.mocked(fetch).mockRejectedValue(new Error('network unavailable'))
  await tick()
  expect(child.querySelectorAll('[data-tacit-status-stale]')).toHaveLength(2)
})

test('focused session links and expanded reports remain usable while failed and completed activities update', async () => {
  const running = activityStatus() as WorkbenchStatus
  running.activities[0]!.progress = '完整核验汇报'.repeat(60)
  const { child } = await mount(polled(renderWorkbenchStatus(running)).replace('<main ', '<main data-tacit-poll-mode="status" '))
  for (const details of child.querySelectorAll('details')) details.open = true
  const link = child.querySelector<HTMLAnchorElement>('[data-tacit-session-detail]')!
  const destination = link.getAttribute('href')
  expect(destination).toBe(path + '&view=progress&session=worker')
  link.focus()
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: { ...interruptedStatus(), activities: [{ ...interruptedStatus().activities[0]!, progress: running.activities[0]!.progress }] } }))
  await tick()
  expect(child.querySelector('[data-tacit-task]')!.textContent).toContain('请求中断')
  expect(Array.from(child.querySelectorAll('details')).every(detail => detail.open)).toBe(true)
  expect(child.activeElement?.getAttribute('href')).toBe(destination)
  expect(child.activeElement?.hasAttribute('data-tacit-session-detail')).toBe(true)
})

test('failed status checks mark the old running card as stale and a successful check clears it', async () => {
  const { child } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)).replace('<main ', '<main data-tacit-poll-mode="status" '))
  vi.mocked(fetch).mockRejectedValue(new Error('network unavailable'))
  await tick()
  expect(child.querySelector('[data-tacit-live-status]')!.hasAttribute('data-tacit-status-stale')).toBe(true)
  expect(child.querySelector('[data-tacit-status-freshness]')!.getAttribute('aria-label')).toContain('不能确认任务仍在运行')
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: interruptedStatus() }))
  await tick()
  expect(child.querySelector('[data-tacit-status-stale]')).toBeNull()
  expect(child.querySelector('[data-tacit-status-freshness]')).toBeNull()
  expect(child.querySelector('[data-tacit-live-status]')!.textContent).toContain('模型连接中断')
})

test('a stalled read-only status request times out and the next check can recover without starting a task', async () => {
  vi.mocked(fetch).mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('aborted')))))
  const { child } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)).replace('<main ', '<main data-tacit-poll-mode="status" '))
  await tick(); await tick()
  expect(child.querySelector('[data-tacit-status-freshness]')).not.toBeNull()
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: interruptedStatus() }))
  await tick()
  expect(child.querySelector('[data-tacit-live-status]')!.textContent).toContain('模型连接中断')
  expect(vi.mocked(fetch).mock.calls.every(([url, options]) => new URL(String(url)).pathname === '/tacit/workbench/status' && options?.method === 'GET')).toBe(true)
})

test('returning to the visible workbench checks status immediately rather than waiting for a suspended timer', async () => {
  const { iframe, child } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)))
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status: interruptedStatus() }))
  await act(async () => { iframe.contentWindow!.dispatchEvent(new Event('focus')) })
  expect(fetch).toHaveBeenCalledOnce()
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('模型连接中断')
})
test('graph status updates in place while preserving selection, scroll container and unsent human edits', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: activityStatus() }))
  const html = polled('<section data-tacit-live-status>旧状态</section><svg data-selected="rev-1"><g transform="scale(.85)"></g></svg><textarea>saved</textarea>')
    .replace('<main ', '<main data-tacit-poll-mode="status" ')
  const { iframe, child } = await mount(html), svg = child.querySelector('svg')!, answer = child.querySelector('textarea')!
  answer.value = '尚未提交'; answer.dispatchEvent(new Event('input', { bubbles: true }))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick()
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('独立核验动态参验规则')
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('当前步骤：读取原图')
  expect(child.querySelector('svg')).toBe(svg); expect(svg.getAttribute('data-selected')).toBe('rev-1')
  expect(svg.querySelector('g')?.getAttribute('transform')).toBe('scale(.85)')
  expect(answer.value).toBe('尚未提交'); expect(navigate).not.toHaveBeenCalled()
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: { ...activityStatus(), activities: [] } }))
  await tick(); expect(child.querySelector('[data-tacit-task]')).toBeNull()
  expect(navigate).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledTimes(2)
})
test('new activity with unchanged domain fingerprint refreshes only status, never reloads progress', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status: activityStatus('<script>unsafe</script>') }))
  const { iframe, child } = await mount(polled('<section data-tacit-live-status>旧状态</section>'))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  await tick(); expect(navigate).not.toHaveBeenCalled()
  expect(child.querySelector('script')).toBeNull()
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('<script>unsafe</script>')
})
test('a status response from another case cannot replace the current activity', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'after', status: { ...activityStatus(), caseId: 'other' } }))
  const { child } = await mount(polled('<section data-tacit-live-status>保留</section>'))
  await tick(); expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('保留')
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).not.toContain('独立核验动态参验规则')
  expect(child.querySelector('[data-tacit-status-freshness]')).not.toBeNull()
  expect(container.textContent).toContain(zh.tacitProgressCheckFailed)
})

test('checkpoint progress refreshes in the main card without reload or losing a typed message', async () => {
  const status: WorkbenchStatus = { ...activityStatus(), activities: [{ ...activityStatus().activities[0]!, state: 'running', verificationProgress: {
    rules: { saved: 5, total: 5 }, gaps: { saved: 8, total: 8 }, procedure: { saved: 144, total: 160 }, submitted: false } }] }
  const { child, iframe } = await mount(polled(renderCurrentWorkStatus(status) + '<textarea></textarea>'))
  const input = child.querySelector('textarea')!; input.value = '未发送的补充'; input.dispatchEvent(new Event('input', { bubbles: true }))
  const navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  vi.mocked(fetch).mockImplementation(async () => Response.json({ revision: 'before', status: { ...status, activities: [{ ...status.activities[0],
    verificationProgress: { ...status.activities[0]!.verificationProgress, procedure: { saved: 150, total: 160 } } }] } }))
  await tick()
  expect(child.querySelector('.dt-work-card > [data-tacit-verification-progress] progress')?.getAttribute('value')).toBe('150')
  expect(input.value).toBe('未发送的补充'); expect(navigate).not.toHaveBeenCalled()
})

test('system notices float without resizing the frame, dismiss automatically and remain in the bell history', async () => {
  const center = '<details data-tacit-notification-center><summary aria-label="消息中心">铃铛<span data-tacit-notification-badge hidden></span></summary><ol data-tacit-notification-list></ol></details>'
  const { child, iframe } = await mount(polled(center + renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)))
  vi.mocked(fetch).mockRejectedValue(new Error('offline'))
  await tick()
  const notices = container.querySelector<HTMLElement>('[data-tacit-notices]')!
  expect(notices.style.position).toBe('absolute')
  expect(notices.querySelector('[data-tacit-notice]')?.textContent).toContain(zh.tacitProgressCheckFailed)
  expect(iframe.style.flex).toBe('1 1 0%')
  expect(child.querySelector('[data-tacit-notification-list]')?.textContent).toContain(zh.tacitProgressCheckFailed)
  expect(child.querySelector('[data-tacit-status-freshness]')?.textContent).toBe('状态未同步')
  await tick(8000)
  expect(notices.querySelector('[data-tacit-notice]')).toBeNull()
  expect(child.querySelector('[data-tacit-notification-list]')?.textContent).toContain(zh.tacitProgressCheckFailed)
  expect(child.querySelector('[data-tacit-status-freshness]')).not.toBeNull()
  await tick(2000)
  expect(notices.querySelector('[data-tacit-notice]')).toBeNull()
})

test('dialogue and Skill results sync automatically while an unsent message stays focused and no update notice appears', async () => {
  window.sessionStorage.clear()
  const message = (text: string) => '<article class="wb-message assistant"><p>' + text + '</p><small>17:00</small></article>'
  const surfaces = (text: string) => '<div class="wb-conversation" role="log">' + message('已有消息') + (text ? message(text) : '') + '</div><aside class="dt-results"><article id="skill-result">' + (text ? '可装载 Skill 已生成' : '成果准备中') + '</article></aside>'
  const { child, iframe } = await mount(polled(surfaces('') + '<form><textarea></textarea></form>'))
  const input = child.querySelector('textarea')!, old = child.querySelector('.wb-message')!
  input.value = '未发送的业务更正'; input.focus(); input.setSelectionRange(2, 5)
  const navigate = vi.spyOn(iframe, 'setAttribute')
  vi.mocked(fetch).mockImplementation(async (_url, options) => options?.headers && (options.headers as Record<string, string>).Accept === 'text/html'
    ? new Response(polled(surfaces('新核验已提交')).replace('data-tacit-revision="before"', 'data-tacit-revision="after"'), { headers: { 'Content-Type': 'text/html' } })
    : Response.json({ revision: 'after', status: activityStatus() }))
  await tick()
  expect(child.querySelector('.wb-conversation')?.textContent).toContain('新核验已提交')
  expect(child.querySelector('.wb-message')).toBe(old)
  expect(child.querySelector('.dt-results')?.textContent).toContain('可装载 Skill 已生成')
  expect(child.activeElement).toBe(input); expect(input.value).toBe('未发送的业务更正')
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5])
  await tick(30000)
  expect(child.querySelectorAll('.wb-message')).toHaveLength(2)
  expect(fetch).toHaveBeenCalledTimes(5) // four status checks, one content snapshot
  expect(vi.mocked(fetch).mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  expect(navigate).not.toHaveBeenCalled()
  expect(child.querySelector('[data-tacit-refresh-latest]')).toBeNull()
  expect(container.querySelector('[data-tacit-notice]')).toBeNull()
})

test('a failed content sync retries on the next status check without replacing the draft or losing later activity', async () => {
  const { child } = await mount(polled('<div class="wb-conversation"><article class="wb-message">已有</article></div><textarea></textarea>' + renderCurrentWorkStatus(activityStatus() as WorkbenchStatus)))
  const input = child.querySelector('textarea')!; input.value = '未发送'
  let broken = true
  vi.mocked(fetch).mockImplementation(async (_url, options) => {
    if ((options?.headers as Record<string, string>).Accept === 'text/html') {
      if (broken) throw Error('offline')
      return new Response(polled('<div class="wb-conversation"><article class="wb-message">已有</article><article class="wb-message">新增</article></div>').replace('data-tacit-revision="before"', 'data-tacit-revision="after"'), { headers: { 'Content-Type': 'text/html' } })
    }
    return Response.json({ revision: 'after', status: interruptedStatus() })
  })
  await tick()
  expect(input.value).toBe('未发送'); expect(child.querySelector('.wb-conversation')?.textContent).toBe('已有')
  expect(child.querySelector('[data-tacit-status-stale]')).toBeNull()
  expect(container.querySelector('[data-tacit-notice]')?.textContent).toContain(zh.tacitContentSyncFailed)
  broken = false; await tick()
  expect(child.querySelector('.wb-conversation')?.textContent).toContain('新增')
  expect(child.querySelector('[data-tacit-live-status]')?.textContent).toContain('模型连接中断')
  expect(input.value).toBe('未发送')
  expect(container.querySelector('[data-tacit-notice]')).toBeNull()
})

test('expired browser login offers recovery without dropping unsent content; restored login resumes only read-only synchronization', async () => {
  const { child, iframe } = await mount(polled(renderCurrentWorkStatus(activityStatus() as WorkbenchStatus) + '<textarea>未发送的业务纠正</textarea>'))
  const input = child.querySelector('textarea')!, navigate = vi.spyOn(iframe, 'setAttribute').mockImplementation(() => {})
  vi.mocked(fetch).mockResolvedValue(new Response('unauthorized', { status: 401 }))
  await tick()
  expect(container.textContent).toContain('登录已失效')
  const link = container.querySelector<HTMLAnchorElement>('a[target="_blank"]')!
  expect(new URL(link.href).searchParams.get('tacit')).toBe(path)
  expect(link.textContent).toBe('查看恢复方法'); expect(link.rel).toBe('noreferrer')
  expect(child.querySelector('textarea')).toBe(input); expect(input.value).toBe('未发送的业务纠正'); expect(navigate).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValue(Response.json({ revision: 'before', status: interruptedStatus() }))
  await tick()
  expect(container.textContent).not.toContain('登录已失效')
  expect(child.querySelector('textarea')).toBe(input); expect(input.value).toBe('未发送的业务纠正'); expect(navigate).not.toHaveBeenCalled()
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

test('explicit case source chooser retains a new absolute folder outside the default root without auto-submitting', async () => {
  const html = directoryForm.replace('<form ', '<form data-tacit-case-local-source ')
  const { child } = await mount(html, async () => '/Users/example/Documents/new-source')
  await click(child.querySelector('[data-tacit-directory-picker]')!)
  expect(child.querySelector<HTMLInputElement>('[name=directory]')!.value).toBe('/Users/example/Documents/new-source')
  expect(fetch).not.toHaveBeenCalled(); expect(container.querySelector('[role=alert]')).toBeNull()
})


test('reference workspace gear shows a local explanation without navigation or task requests', async () => {
  const { iframe, child } = await mount('<main><button type="button" class="side-settings" data-tacit-workspace-info aria-label="工作空间说明">齿轮</button></main>')
  const navigate = vi.spyOn(iframe, 'setAttribute')
  await click(child.querySelector('[data-tacit-workspace-info]')!)
  expect(container.querySelector('[data-tacit-notice]')!.textContent).toContain('当前为个人工作空间')
  expect(child.querySelector('dialog')).toBeNull()
  expect(navigate).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled()
})
