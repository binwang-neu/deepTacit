/** The connection guide keeps the original composer mounted, including every unsent draft. */
import { useEffect, useRef, useState } from 'react'
import { Modal } from './controls.tsx'
import { PanelProvider } from './provider.tsx'
import { SettingsProvider } from './settings-kit.tsx'
import { SourceSettings } from './source.tsx'
import { workspaceTarget } from '../tacit/platform-navigation.ts'
import type { T } from './text.ts'

export function attachConnectionSource(form: HTMLFormElement, id: string) {
  if (!/^[a-f0-9]{24}$/.test(id)) return
  form.querySelector('[data-tacit-feishu-chip]')?.remove()
  const doc = form.ownerDocument, chip = doc.createElement('div'); chip.className = 'dt-feishu-chip'; chip.dataset.tacitFeishuChip = ''
  const hidden = doc.createElement('input'); hidden.type = 'hidden'; hidden.name = 'connection'; hidden.value = id
  const label = doc.createElement('span'); label.textContent = '飞书会话 · 读取可访问的业务历史'
  const observe = doc.createElement('label'), box = doc.createElement('input'); box.type = 'checkbox'; box.name = 'observe'; box.value = 'true'
  observe.append(box, '持续接收这个会话的新消息')
  const remove = doc.createElement('button'); remove.type = 'button'; remove.dataset.tacitFeishuRemove = ''; remove.textContent = '×'; remove.setAttribute('aria-label', '移除此委托的飞书来源')
  chip.append(hidden, label, observe, remove)
  form.insertBefore(chip, form.querySelector('.dt-composer-tools'))
  form.querySelector('[data-tacit-composer-sources]')?.removeAttribute('open')
  form.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }))
}

export function FeishuConnectionDialog({ target, t, onClose, onUse, onHistoryChanged }: { target: string; t: T; onClose: () => void; onUse: (id: string) => void; onHistoryChanged?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null), last = useRef(target), release = useRef<(() => void) | undefined>(undefined)
  const [settings, setSettings] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState('')
  useEffect(() => () => release.current?.(), [])
  const loaded = () => {
    setBusy('')
    release.current?.(); release.current = undefined
    const child = frame.current?.contentWindow, doc = frame.current?.contentDocument
    if (!child || !doc) return
    try {
      if (child.location.protocol !== window.location.protocol || child.location.host !== window.location.host || !child.location.pathname.startsWith('/tacit/connections/feishu')) throw new Error('连接页面地址无效')
      const next = workspaceTarget(child.location.pathname + child.location.search)
      if (next) last.current = next
    } catch { setError('连接页面无法打开，请重新进入。'); return }
    const history = doc.querySelector<HTMLElement>('[data-feishu-history]')
    const clicked = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest('a')
      if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      if (link.hasAttribute('data-tacit-connection-close')) { event.preventDefault(); onClose() }
      else if (link.hasAttribute('data-tacit-source-settings')) { event.preventDefault(); setSettings(true) }
      else if (link.hasAttribute('data-tacit-feishu-use')) {
        const id = link.getAttribute('data-tacit-feishu-use') ?? ''
        if (/^[a-f0-9]{24}$/.test(id)) { event.preventDefault(); onUse(id) }
      }
    }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    const submitted = (event: Event) => {
      const form = event.target as HTMLFormElement
      if (form.tagName === 'FORM' && form.checkValidity()) setBusy(form.action.endsWith('/application') || form.action.endsWith('/check') ? '正在检查飞书应用身份，请稍候…' : form.action.endsWith('/bind') ? '正在提交飞书来源…' : '正在保存接收设置…')
    }
    doc.addEventListener('click', clicked); doc.addEventListener('keydown', key); doc.addEventListener('submit', submitted)
    const controller = new AbortController()
    let nextPoll: ReturnType<typeof setTimeout> | undefined
    if (history && !['complete', 'failed'].includes(history.dataset.phase ?? '')) {
      const text = history.querySelector('[data-feishu-history-text]')!
      const receiving = history.querySelector<HTMLElement>('[data-feishu-history-receiving]')!
      const buttons = [...doc.querySelectorAll<HTMLButtonElement>('form[data-tacit-feishu-bind] button[type="submit"]')]
      buttons.forEach(button => { button.disabled = true })
      const poll = async () => {
        const endpoint = history.dataset.feishuHistory
        if (!endpoint?.startsWith('/tacit/connections/feishu/history-status?')) return
        try {
          const response = await fetch(endpoint, { credentials: 'same-origin', cache: 'no-store', redirect: 'error',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
          if (!response.ok) throw new Error('History status unavailable')
          const status = await response.json() as { phase: string; text: string; receiving: boolean; chatId: string }
          if (controller.signal.aborted) return
          if (text.textContent !== status.text) text.textContent = status.text
          if (status.receiving && receiving.hidden) {
            const label = [...doc.querySelectorAll('[data-feishu-observe]')].find(node => node.getAttribute('data-feishu-observe') === status.chatId)
            const checkbox = label?.querySelector('input'), title = label?.querySelector('span')
            if (checkbox) { checkbox.checked = true; checkbox.disabled = true }
            if (title) title.textContent = '持续收件已开启'
            receiving.hidden = false
            onHistoryChanged?.()
          }
          if (status.phase === 'complete' || status.phase === 'failed') {
            history.dataset.phase = status.phase
            buttons.forEach(button => { button.disabled = false })
            onHistoryChanged?.()
            return
          }
        } catch {
          if (controller.signal.aborted) return
          text.textContent = '暂时无法读取后台进度，正在重试。'
        }
        nextPoll = setTimeout(() => { void poll() }, 2500)
      }
      void poll()
    }
    release.current = () => {
      controller.abort(); clearTimeout(nextPoll)
      doc.removeEventListener('click', clicked); doc.removeEventListener('keydown', key); doc.removeEventListener('submit', submitted)
    }
  }
  return <PanelProvider t={t}>
    <style>{`.dt-feishu-modal{width:min(820px,calc(100vw - 40px));max-height:calc(100dvh - 40px);background:#f8faf5;color:#263d31}.dt-feishu-modal .dt-modal-body{padding:0;overflow:auto}.dt-feishu-modal iframe{display:block;border:0;width:100%;height:min(720px,calc(100dvh - 130px));background:#f8faf5}.dt-feishu-busy{margin:0;padding:12px 24px;background:#edf3e8;font-size:13px}.dt-feishu-busy span{display:inline-block;animation:fc-spin 1s linear infinite}@keyframes fc-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.dt-feishu-busy span{animation:none}}.dt-feishu-settings{padding:24px}.dt-feishu-settings>.dt-btn{margin-bottom:18px}.dt-feishu-modal .dt-modal-header{background:#f8faf5}.dt-feishu-modal .dt-card{background:#fff;color:#263d31}`}</style>
    <Modal open title="连接飞书" closeLabel="关闭接入向导" onClose={onClose} className="dt-feishu-modal">
      {busy && <p className="dt-feishu-busy" role="status"><span aria-hidden="true">◌</span> {busy}</p>}
      {error && <p role="alert">{error}</p>}
      {settings ? <div className="dt-feishu-settings"><button type="button" className="dt-btn dt-btn-outline dt-btn-sm" onClick={() => setSettings(false)}>← 返回接入指引并重新检查</button><SettingsProvider><SourceSettings only="feishu" /></SettingsProvider></div>
        : <iframe ref={frame} title="飞书接入指引" src={last.current} onLoad={loaded} />}
    </Modal>
  </PanelProvider>
}
