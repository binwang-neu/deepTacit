/** Browser-local UI history only; never authorizes, dispatches or retries business work. */
import { safeText } from '../tacit/data-policy.ts'
interface SystemMessage { id: string; text: string; at: number; read: boolean }
const storageKey = 'deeptacit.system-messages.v1'
/** Bounded per-browser-tab system notices, independent of authoritative business history. */
export class WorkbenchNotifications {
  messages: SystemMessage[] = []
  private topics = new Map<string, string>()
  private listeners = new Set<() => void>()
  constructor(private storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(storageKey) ?? '[]')
      if (Array.isArray(saved)) this.messages = saved.filter(item => item && typeof item.id === 'string' && item.id.length <= 100
        && typeof item.text === 'string' && item.text.length <= 2000 && Number.isFinite(item.at) && item.at >= 0 && item.at <= 8.64e15 && typeof item.read === 'boolean')
        .slice(0, 10).map(item => ({ id: item.id, text: safeText(item.text), at: item.at, read: item.read }))
    } catch { /* Private browsing/storage restrictions must not disable the workbench. */ }
  }
  /** Record transitions once, not every poll of the same failure. Reset lets a later recurrence be recorded. */
  update(topic: string, text?: string) {
    if (!text) { this.topics.delete(topic); return }
    if (this.topics.get(topic) === text) return
    this.topics.set(topic, text)
    const at = Date.now()
    this.messages = [{ id: at + '-' + Math.random().toString(36).slice(2, 10), text: safeText(text).slice(0, 2000), at, read: false }, ...this.messages].slice(0, 10)
    this.changed()
  }
  markRead() {
    if (!this.messages.some(message => !message.read)) return
    this.messages = this.messages.map(message => ({ ...message, read: true })); this.changed()
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private changed() {
    try { this.storage?.setItem(storageKey, JSON.stringify(this.messages)) } catch { /* Keep in-memory history. */ }
    for (const listener of this.listeners) listener()
  }
}

export function attachNotificationCenter(document: Document, history: WorkbenchNotifications): () => void {
  const center = document.querySelector<HTMLDetailsElement>('[data-tacit-notification-center]')
  if (!center) return () => {}
  const list = center.querySelector('[data-tacit-notification-list]')!, badge = center.querySelector<HTMLElement>('[data-tacit-notification-badge]')!
  const render = () => {
    list.replaceChildren()
    if (!history.messages.length) { const empty = document.createElement('li'); empty.textContent = '暂无系统消息'; list.append(empty) }
    for (const message of history.messages) {
      const item = document.createElement('li'), text = document.createElement('p'), time = document.createElement('time')
      text.textContent = message.text; time.dateTime = new Date(message.at).toISOString()
      time.textContent = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(message.at)
      item.append(text, time); list.append(item)
    }
    const unread = history.messages.filter(message => !message.read).length
    badge.textContent = String(unread); badge.hidden = !unread
  }
  const toggled = () => { if (center.open) history.markRead() }
  const outside = (event: Event) => { if (!center.contains(event.target as Node)) center.open = false }
  const escaped = (event: KeyboardEvent) => { if (event.key === 'Escape' && center.open) { center.open = false; center.querySelector('summary')?.focus() } }
  const unsub = history.subscribe(() => { render(); if (center.open) history.markRead() })
  render(); center.addEventListener('toggle', toggled); document.addEventListener('click', outside); document.addEventListener('keydown', escaped)
  return () => { unsub(); center.removeEventListener('toggle', toggled); document.removeEventListener('click', outside); document.removeEventListener('keydown', escaped) }
}
