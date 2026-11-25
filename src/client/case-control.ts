/** Case commands use the existing authenticated server endpoint; status polling never executes work. */
import type { CaseControlStatus } from '../tacit/domain/case-control.ts'
import { caseControlLabel, renderCaseControlContent, renderCurrentWorkIcon, type WorkbenchStatus } from '../tacit/workbench-status.ts'
const pending = new WeakSet<Document>()
export function acceptsCaseStatus(document: Document, status: WorkbenchStatus): boolean {
  if (pending.has(document)) return false
  const button = document.querySelector<HTMLButtonElement>('[data-tacit-case-action]')
  if (!button || button.dataset.caseId !== status.caseId) return true
  const c = status.caseControl, revision = Number(button.dataset.controlRevision ?? 0)
  if (!c || c.revision < revision) return false
  return c.revision !== revision || !(button.dataset.controlPhase === 'stopped' && c.phase === 'stopping')
}
function showControl(document: Document, caseId: string, c: CaseControlStatus) {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-tacit-case-action]')) {
    if (button.dataset.caseId !== caseId) continue
    Object.assign(button.dataset, { tacitCaseAction: c.phase === 'stopped' ? 'resume' : 'stop', controlDigest: c.digest,
      controlRevision: String(c.revision), controlPhase: c.phase, unknownCount: String(c.pendingUnknown) })
    button.disabled = !c.canControl || c.phase === 'stopping' || c.phase === 'active' && c.canStop === false
    button.innerHTML = renderCaseControlContent(c.phase)
    button.title = caseControlLabel(c.phase); button.setAttribute('aria-label', caseControlLabel(c.phase))
    const card = button.closest('[data-tacit-live-status]')
    if (card && c.phase !== 'active') {
      card.classList.remove('running'); card.classList.add('paused')
      const icon = card.querySelector('.dt-work-dot'); if (icon) icon.innerHTML = renderCurrentWorkIcon({ tone: 'paused', caseControl: c })
      card.querySelector('.dt-work-heading strong')!.textContent = c.phase === 'stopped' ? '已停止' : '正在停止'
      card.querySelector('.dt-work-description')!.textContent = c.phase === 'stopped'
        ? '本事项已停止，原件、成果及检查点保留。点击“继续事项”从已有进度恢复。'
        : '正在结束本事项的协调、模型请求与工具执行，原件、成果及检查点保留。'
      card.querySelector('.dt-work-strip-actions')?.remove()
    }
  }
}
export function attachCaseControl(document: Document, refresh: () => void, notice: (text: string) => void): () => void {
  let alive = true
  const clicked = async (event: Event) => {
    const target = event.target as Element | null
    const button = target?.closest<HTMLButtonElement>('button[data-tacit-case-action]')
    if (!button || button.disabled || pending.has(document)) return
    event.preventDefault()
    const { caseId, controlDigest: expectedDigest, tacitCaseAction: action } = button.dataset
    if (!caseId || !expectedDigest || !['stop', 'resume'].includes(action ?? '')) return
    const count = Number(button.dataset.unknownCount ?? 0)
    if (action === 'resume' && count && !document.defaultView!.confirm('本事项有 ' + count + ' 笔结果或费用未知的调用。是否保留全部记录，并继续这些原任务？不会重新读取已完成材料。')) return
    const old = { html: button.innerHTML, phase: button.dataset.controlPhase, title: button.title, label: button.getAttribute('aria-label') }
    pending.add(document); button.disabled = true
    button.innerHTML = action === 'stop' ? renderCaseControlContent('stopping') : '正在继续'
    if (action === 'stop') button.dataset.controlPhase = 'stopping'
    button.title = action === 'stop' ? '正在停止' : '正在继续'; button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-busy', 'true')
    try {
      const response = await fetch(new URL('/tacit/api/case-control', document.URL), { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'x-tacit-request': '1' }, body: JSON.stringify({ key: 'case-control-' + crypto.randomUUID(), caseId, action, expectedDigest,
          ...(action === 'resume' && count ? { confirmation: 'retain-unknown-and-continue' } : {}) }) })
      const value = await response.json()
      if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : '操作未完成，请重新检查状态。')
      const c = value.control as CaseControlStatus
      if (!c || !['active', 'stopping', 'stopped'].includes(c.phase) || !Number.isSafeInteger(c.revision) || !/^[a-f0-9]{64}$/.test(c.digest)) throw new Error('状态回执异常，请重新检查；不要重复提交。')
      if (alive) { showControl(document, caseId, c); notice(action === 'stop' ? c.phase === 'stopped' ? '事项已停止，已有进度和记录保留。' : '正在停止事项，确认执行结束后将显示“已停止”。' : '事项已继续，将从已有进度衔接。') }
    } catch (error) {
      if (alive) { button.innerHTML = old.html; button.dataset.controlPhase = old.phase ?? 'active'; button.title = old.title;
        if (old.label) button.setAttribute('aria-label', old.label); else button.removeAttribute('aria-label'); button.disabled = old.phase === 'stopping'; notice(String(error instanceof Error ? error.message : error).slice(0, 500)) }
    } finally {
      pending.delete(document); button.removeAttribute('aria-busy'); if (alive) refresh()
    }
  }
  document.addEventListener('click', clicked)
  return () => { alive = false; document.removeEventListener('click', clicked); pending.delete(document) }
}
