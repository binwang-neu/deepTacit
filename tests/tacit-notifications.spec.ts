// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { attachNotificationCenter, WorkbenchNotifications } from '../src/client/workbench-notifications.ts'

test('system history keeps the latest ten messages across refresh, deduplicates unchanged failures and masks credentials', () => {
  const data = new Map<string, string>(), storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
  const history = new WorkbenchNotifications(storage)
  for (let n = 0; n < 12; n++) history.update('poll', '系统提示 ' + n)
  expect(history.messages).toHaveLength(10)
  expect(history.messages.map(item => item.text)).toEqual(Array.from({ length: 10 }, (_, n) => '系统提示 ' + (11 - n)))
  history.update('poll', '系统提示 11'); expect(history.messages).toHaveLength(10)
  history.update('poll'); history.update('poll', '系统提示 11')
  expect(history.messages.slice(0, 2).map(item => item.text)).toEqual(['系统提示 11', '系统提示 11'])
  history.update('error', 'access_token=SECRET_VALUE_NOT_FOR_HISTORY')
  expect(JSON.stringify([...data.values()])).not.toContain('SECRET_VALUE_NOT_FOR_HISTORY')
  history.markRead()
  const restored = new WorkbenchNotifications(storage)
  expect(restored.messages).toEqual(history.messages)
  expect(restored.messages.every(item => item.read)).toBe(true)
  expect(() => new WorkbenchNotifications({ getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('blocked') } }).update('test', '可用')).not.toThrow()
})

test('bell opens ten safe messages, marks them read, closes on Escape or outside click and detaches cleanly', () => {
  document.body.innerHTML = '<details data-tacit-notification-center><summary aria-label="消息中心">铃铛<span data-tacit-notification-badge hidden></span></summary><ol data-tacit-notification-list></ol></details><button id="outside">其他</button>'
  const history = new WorkbenchNotifications(), release = attachNotificationCenter(document, history)
  history.update('error', '<img src=x onerror=alert(1)>')
  expect(document.querySelector('img')).toBeNull()
  expect(document.querySelector('li')?.textContent).toContain('<img')
  expect(document.querySelector<HTMLElement>('[data-tacit-notification-badge]')?.hidden).toBe(false)
  const center = document.querySelector('details')!
  center.open = true; center.dispatchEvent(new Event('toggle'))
  expect(history.messages[0]?.read).toBe(true)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(center.open).toBe(false); expect(document.activeElement).toBe(center.querySelector('summary'))
  center.open = true; document.querySelector<HTMLButtonElement>('#outside')!.click(); expect(center.open).toBe(false)
  const before = document.querySelector('ol')!.textContent
  release(); history.update('next', '不再改旧页面')
  expect(document.querySelector('ol')!.textContent).toBe(before)
  document.body.replaceChildren()
})

test('malformed stored messages cannot inject markup or unbounded history', () => {
  const getItem = vi.fn(() => JSON.stringify([{ id: 'bad', text: 'x', at: 'NaN', read: false }, { id: 'invalid', text: 'x', at: 1, read: 'false' }]))
  expect(new WorkbenchNotifications({ getItem, setItem: vi.fn() }).messages).toEqual([])
})
