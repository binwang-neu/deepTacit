import { preserveWorkbenchScroll } from './workbench-refresh.ts'

/** Archive/delete only the selected knowledge; preserve the conversation and open drawer. */
export function attachKnowledgeManagement(document: Document) {
  const child = document.defaultView
  if (!child) return () => {}
  const busy = new WeakSet<HTMLElement>()
  const readingPositions = new WeakMap<HTMLElement, { drawer: HTMLElement; top: number }>()
  let placePopup: (() => void) | undefined
  const resized = () => placePopup?.()
  let alive = true
  const rememberReadingPosition = (event: Event) => {
    const popup = event.target
    if (!(popup instanceof child.HTMLElement) || popup.id !== 'knowledge-management' || (event as ToggleEvent).newState !== 'open') return
    const drawer = popup.closest<HTMLElement>('.dt-drawer-content')
    if (drawer) readingPositions.set(popup, { drawer, top: drawer.scrollTop })
    const panel = popup.closest('.dt-drawer')
    placePopup = panel ? () => {
      const { top, right, bottom, left } = panel.getBoundingClientRect()
      const insets = { top, right: child.innerWidth - right, bottom: child.innerHeight - bottom, left }
      for (const [edge, offset] of Object.entries(insets))
        popup.style.setProperty('--dt-knowledge-inset-' + edge, Math.max(0, offset) + 'px')
    } : undefined
    placePopup?.()
  }
  const focusPopup = (event: Event) => {
    const popup = event.target
    if (!(popup instanceof child.HTMLElement) || popup.id !== 'knowledge-management') return
    const open = (event as ToggleEvent).newState === 'open'
    if (open) popup.querySelector<HTMLButtonElement>('[popovertargetaction=hide]')?.focus({ preventScroll: true })
    const position = readingPositions.get(popup)
    if (position) position.drawer.scrollTop = position.top
    if (!open) {
      readingPositions.delete(popup)
      placePopup = undefined
    }
  }
  const submitted = (event: SubmitEvent) => {
    const form = event.target
    if (!(form instanceof child.HTMLFormElement) || !form.matches('form[data-tacit-knowledge-manage]')) return
    event.preventDefault()
    const section = form.closest<HTMLElement>('.dt-knowledge-management')
    const current = section?.closest<HTMLElement>('#knowledge-detail')
    if (!section || !current || busy.has(section) || !form.checkValidity()) return
    const message = section.querySelector<HTMLElement>('[data-knowledge-action-status]')
    // The hidden field named "action" shadows the form's native action property.
    const endpoint = '/tacit/knowledge/manage'
    if (form.getAttribute('method')?.toLowerCase() !== 'post' || form.getAttribute('action') !== endpoint) {
      if (message) message.textContent = '无法提交知识管理操作，请重新打开弹窗。'
      return
    }
    const here = new URL(child.location.href), action = new URL(endpoint, here)
    const data = new child.FormData(form), caseId = data.get('caseId')
    if (!caseId || caseId !== here.searchParams.get('case')) {
      if (message) message.textContent = '事项已变化，请重新打开要管理的知识。'
      return
    }
    busy.add(section)
    const resultNotice = current.querySelector<HTMLElement>('[data-knowledge-save-result]')
    if (resultNotice) resultNotice.textContent = ''
    const buttons = Array.from(section.querySelectorAll<HTMLButtonElement>('button[type=submit]'))
    buttons.forEach(button => button.disabled = true)
    if (message) message.textContent = '正在保存…'
    void (async () => {
      try {
        const response = await fetch(action.href, { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
          headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'x-tacit-request': '1' },
          body: new URLSearchParams(Array.from(data.entries()).map(([k,v]) => [k,String(v)])) })
        const result = await response.json()
        if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : '保存失败，请重试')
        if (result.caseId !== caseId || !['active', 'archived', 'deleted'].includes(result.state) || typeof result.detail !== 'string' || typeof result.knowledge?.html !== 'string' || !Number.isSafeInteger(result.knowledge.count)) throw new Error('返回内容无效，请重新打开知识确认状态')
        if (!alive || !current.isConnected) return
        const parsed = new child.DOMParser().parseFromString(result.detail + (typeof result.knowledgeGraph === 'string' ? '<div data-knowledge-graph-response>' + result.knowledgeGraph + '</div>' : '') + '<div data-knowledge-list-response>' + result.knowledge.html + '</div>', 'text/html')
        if (parsed.querySelector('script,iframe,object,embed,base,meta,link,style') || Array.from(parsed.querySelectorAll('*')).some(node => Array.from(node.attributes).some(a=>/^on/i.test(a.name) || a.name === 'srcdoc' || ['href','src','action','formaction'].includes(a.name) && /^\s*(javascript|data|vbscript):/i.test(a.value)))) throw new Error('返回内容无效')
        const next = parsed.querySelector<HTMLElement>('#knowledge-detail')
        if (!next || typeof result.knowledgeObjectId !== 'string' || next.dataset.knowledgeObject !== result.knowledgeObjectId
          || current.dataset.knowledgeObject !== result.knowledgeObjectId) throw new Error('知识对象已变化，请重新打开')
        const saved = result.state === 'active' ? '已恢复到当前知识' : result.state === 'archived' ? '已归档，可在“已归档”中恢复' : '已删除，可在“已删除”中恢复'
        const actions = section.querySelector('.dt-knowledge-management-actions')
        const nextActions = next.querySelector('.dt-knowledge-management-actions')
        const list = document.querySelector('[data-output-list="knowledge"]')
        const incoming = parsed.querySelector('[data-knowledge-list-response]')!
        const cardOf = (root: Element | null) => Array.from(root?.querySelectorAll<HTMLElement>('[data-knowledge-object]') ?? [])
          .find(card => card.dataset.knowledgeObject === result.knowledgeObjectId)
        const card = cardOf(list), nextCard = cardOf(incoming)
        const graph = document.querySelector('[data-output-graph="knowledge"]'), nextGraph = parsed.querySelector('[data-knowledge-graph-response]')
        preserveWorkbenchScroll(document, () => {
          actions?.replaceChildren(...Array.from(nextActions?.childNodes ?? [], node => document.importNode(node, true)))
          const currentLabel = current.querySelector('.eyebrow'), nextLabel = next.querySelector('.eyebrow')
          if (currentLabel && nextLabel) currentLabel.textContent = nextLabel.textContent
          const supplement = current.querySelector('#knowledge-supplement')
          const nextSupplement = next.querySelector('#knowledge-supplement')
          if (nextSupplement) {
            const replacement = document.importNode(nextSupplement, true)
            if (supplement) supplement.replaceWith(replacement)
            else section.after(replacement)
          } else supplement?.remove()
          const verify = current.querySelector<HTMLElement>('#knowledge-verify')
          if (verify) verify.hidden = result.state !== 'active'
          if (message) message.textContent = ''
          if (resultNotice) resultNotice.textContent = saved
          if (card && nextCard) card.replaceWith(document.importNode(nextCard, true))
          if (graph && nextGraph) graph.replaceChildren(...Array.from(nextGraph.childNodes, node => document.importNode(node, true)))
          const count = document.querySelector('#dt-tab-knowledge .result-count')
          if (count) count.textContent = String(result.knowledge.count)
          if (typeof section.hidePopover === 'function' && section.matches(':popover-open')) {
            section.hidePopover()
            current.querySelector<HTMLButtonElement>('.dt-knowledge-detail-heading [popovertarget="knowledge-management"]')?.focus({ preventScroll: true })
          }
        })
      } catch (error) {
        if (alive && message?.isConnected) message.textContent = error instanceof Error ? error.message : '保存失败，请重试'
      } finally { busy.delete(section); buttons.forEach(button => button.disabled = false) }
    })()
  }
  document.addEventListener('submit', submitted, true)
  document.addEventListener('beforetoggle', rememberReadingPosition, true)
  document.addEventListener('toggle', focusPopup, true)
  child.addEventListener('resize', resized)
  return () => {
    alive = false
    document.removeEventListener('submit', submitted, true)
    document.removeEventListener('beforetoggle', rememberReadingPosition, true)
    document.removeEventListener('toggle', focusPopup, true)
    child.removeEventListener('resize', resized)
  }
}
