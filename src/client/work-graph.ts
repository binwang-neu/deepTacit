import { knowledgeGraphLaneLabel, knowledgeKindLabel } from '../tacit/knowledge-labels.ts'

/** Local SVG presentation and navigation. */
export function attachWorkCanvas(document: Document, navigate: (target: string) => void = () => {}, location?: () => string, scope: Document | HTMLElement = document): () => void {
  const child = document.defaultView
  if (!child) return () => {}
  const attached = new Map<HTMLElement, () => void>()
  const reconcile = () => {
    for (const [root, release] of attached) if (!root.isConnected) { release(); attached.delete(root) }
    for (const root of scope.querySelectorAll<HTMLElement>('[data-work-explorer]')) if (!(scope === document && root.closest('.dt-drawer')) && !attached.has(root)) attached.set(root, attachCanvasRoot(document, root, navigate, location))
  }
  reconcile()
  // Knowledge lifecycle edits and live snapshots can replace an inline graph.
  const observer = new child.MutationObserver(reconcile)
  observer.observe(scope === document ? document.body : scope, { childList: true, subtree: true })
  return () => { observer.disconnect(); for (const release of attached.values()) release(); attached.clear() }
}

/** Upgrade old workbench documents using the exact record already shown in each node's inspector. */
function applyLegacyKnowledgeLabels(svg: SVGSVGElement, list: HTMLElement, panels: HTMLElement[], nodes: SVGAElement[]) {
  const lane = Array.from(svg.querySelectorAll('.wg-lane')).find(heading => heading.textContent === '规则与判断')
  if (!lane) return
  lane.textContent = knowledgeGraphLaneLabel
  const byId = new Map(panels.map(panel => [panel.dataset.workPanel, panel]))
  const summaries = new Map(Array.from(list.querySelectorAll<HTMLElement>('[data-work-select]')).map(link =>
    [link.dataset.workSelect, link.closest('details')?.querySelector('summary')]))
  for (const node of nodes) {
    const title = node.querySelector('.wg-node-kind'), previous = title?.textContent
    if (!title || !previous?.startsWith('规则 / 知识 · r') || !node.classList.contains('knowledge')) continue
    const panel = byId.get(node.dataset.node), raw = panel?.querySelector(':scope > details:last-child > pre')?.textContent
    if (!panel || !raw) continue
    let kind: string
    try { kind = knowledgeKindLabel((JSON.parse(raw) as { kind?: unknown } | null)?.kind) } catch { continue }
    const label = previous.replace('规则 / 知识', kind)
    for (const element of [title, node.querySelector('title'), summaries.get(node.dataset.node)])
      if (element?.textContent) element.textContent = element.textContent.replace(previous, label)
    for (const attr of ['aria-label', 'data-search']) {
      const value = node.getAttribute(attr)
      if (value) node.setAttribute(attr, value.replace(previous, label))
    }
    const eyebrow = panel.querySelector(':scope > .eyebrow')
    if (eyebrow?.textContent === '规则 / 知识') eyebrow.textContent = kind
  }
}
function attachCanvasRoot(document: Document, root: HTMLElement, navigate: (target: string) => void, location?: () => string): () => void {
  const child = document.defaultView
  const inline = !!root.closest('[data-output-graph]')
  const svg = root?.querySelector<SVGSVGElement>('[data-work-svg]'), viewport = root?.querySelector<HTMLElement>('[data-work-viewport]')
  if (!root || !svg || !viewport || !child) return () => {}
  const context: Record<string, string> = JSON.parse(root.dataset.workContext ?? '{}')
  const list = root.querySelector<HTMLElement>('[data-work-list]')!
  const panels = Array.from(root.querySelectorAll<HTMLElement>('[data-work-panel]'))
  const nodes = Array.from(root.querySelectorAll<SVGAElement>('[data-node]'))
  applyLegacyKnowledgeLabels(svg, list, panels, nodes)
  const edges = Array.from(root.querySelectorAll<SVGAElement>('[data-from][data-to]'))
  const outgoing = new Map<string, SVGAElement[]>(), incoming = new Map<string, SVGAElement[]>()
  for (const edge of edges) {
    for (const [index, id] of [[outgoing, edge.dataset.from!], [incoming, edge.dataset.to!]] as const) {
      const links = index.get(id) ?? []; links.push(edge); index.set(id, links)
    }
  }
  const search = root.querySelector<HTMLInputElement>('[data-work-search]')!
  const focus = root.querySelector<HTMLButtonElement>('[data-work-focus]')!
  const expand = root.querySelector<HTMLButtonElement>('[data-work-expand]')!
  const fit = root.querySelector<HTMLButtonElement>('[data-work-fit]')!
  const enabled = [search, focus, expand, fit].map(control => ({ control, disabled: control.disabled }))
  enabled.forEach(({ control }) => { control.disabled = false })
  const width = Number(svg.dataset.width), height = Number(svg.dataset.height)
  if (!(width > 0 && height > 0)) return () => { enabled.forEach(({ control, disabled }) => { control.disabled = disabled }) }
  let scale = Math.max(.25, Math.min(1.5, Number(svg.getAttribute('width')) / width))
  let selected = root.dataset.selected!, focused = false, mode = root.dataset.mode ?? 'canvas'
  let drag: { pointer: number; x: number; y: number; left: number; top: number } | undefined
  const updateUrl = () => {
    if (inline) return // Overview controls never navigate away or rewrite its workspace target.
    const url = new URL(location?.() ?? child.location.href)
    for (const [key, value] of Object.entries(context)) url.searchParams.set(key, value)
    url.searchParams.set('selected', selected); url.searchParams.set('graphView', mode); url.searchParams.set('scale', String(Math.round(scale * 100) / 100))
    if (!location) child.history.replaceState(child.history.state, '', url.pathname + url.search + url.hash)
    navigate(url.pathname + url.search + url.hash)
  }
  const highlight = () => {
    const query = search.value.trim().toLocaleLowerCase()
    const matches = new Set(nodes.filter(node => (node.dataset.search ?? '').toLocaleLowerCase().includes(query)).map(node => node.dataset.node!))
    const activeEdge = edges.find(edge => (edge.dataset.workSelect ?? edge.dataset.graphRecord) === selected)
    const related = new Set<string>(), relatedEdges = new Set<string>()
    // Walk each direction separately. A shared source is an endpoint, not a
    // bridge to unrelated sibling skills. Visited nodes also bound cyclic data.
    const walk = (seed: string, index: Map<string, SVGAElement[]>, endpoint: 'from' | 'to') => {
      const pending = [seed], visited = new Set<string>(pending)
      for (let i = 0; i < pending.length; i++) {
        const id = pending[i]!; related.add(id)
        for (const edge of index.get(id) ?? []) {
          relatedEdges.add((edge.dataset.workSelect ?? edge.dataset.graphRecord)!)
          const next = edge.dataset[endpoint]!
          if (!visited.has(next)) { visited.add(next); pending.push(next) }
        }
      }
    }
    if (focused) {
      walk(activeEdge?.dataset.from ?? selected, incoming, 'from')
      walk(activeEdge?.dataset.to ?? selected, outgoing, 'to')
      if (activeEdge) relatedEdges.add(selected)
    }
    for (const node of nodes) {
      node.classList.toggle('is-selected', node.dataset.node === selected)
      node.classList.toggle('is-match', !!query && matches.has(node.dataset.node!))
      node.classList.toggle('is-muted', focused ? !related.has(node.dataset.node!) : !!query && !matches.has(node.dataset.node!))
    }
    for (const edge of edges) {
      edge.classList.toggle('is-selected', (edge.dataset.workSelect ?? edge.dataset.graphRecord) === selected)
      edge.classList.toggle('is-muted', focused ? !relatedEdges.has((edge.dataset.workSelect ?? edge.dataset.graphRecord)!)
        : !!query && !matches.has(edge.dataset.from!) && !matches.has(edge.dataset.to!))
    }
    const count = root.querySelector<HTMLElement>('[data-work-count]')!
    count.textContent = (focused ? '关联链：' + related.size + ' 个节点 · ' + relatedEdges.size + ' 条连线' : nodes.length + ' 个节点 · ' + edges.length + ' 条有记录的连线')
      + (query ? ' · ' + matches.size + ' 个匹配节点 / ' + nodes.length + ' 个节点' : '')
  }
  const select = (id: string) => {
    if (!panels.some(panel => panel.dataset.workPanel === id)) return
    selected = id; root.dataset.selected = id
    for (const panel of panels) panel.hidden = panel.dataset.workPanel !== id
    const title = panels.find(panel => !panel.hidden)?.querySelector('h3')?.textContent ?? '记录'
    root.querySelector<HTMLElement>('[data-work-announcement]')!.textContent = '已显示：' + title
    root.querySelector<HTMLElement>('.wg-inspector')!.scrollTop = 0
    highlight(); updateUrl()
  }
  const showMode = (next: string) => {
    mode = next === 'list' ? 'list' : 'canvas'; root.dataset.mode = mode
    viewport.hidden = mode !== 'canvas'; list.hidden = mode !== 'list'
    root.querySelectorAll<HTMLElement>('[data-work-mode]').forEach(link => link.setAttribute('aria-pressed', String(link.dataset.workMode === mode)))
    updateUrl()
  }
  const zoom = (value: number) => {
    const old = scale; scale = Math.max(.25, Math.min(1.5, value))
    const x = (viewport.scrollLeft + viewport.clientWidth / 2) / old, y = (viewport.scrollTop + viewport.clientHeight / 2) / old
    svg.setAttribute('width', String(width * scale)); svg.setAttribute('height', String(height * scale))
    viewport.scrollLeft = Math.max(0, x * scale - viewport.clientWidth / 2); viewport.scrollTop = Math.max(0, y * scale - viewport.clientHeight / 2)
    root.querySelector<HTMLOutputElement>('[data-work-scale]')!.value = Math.round(scale * 100) + '%'
    updateUrl()
  }
  const expanded = (value: boolean) => {
    root.classList.toggle('is-expanded', value); expand.setAttribute('aria-pressed', String(value)); expand.textContent = value ? '收起画布' : '展开画布'
  }
  const clicked = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const element = event.target as Element | null
    const record = inline ? element?.closest<HTMLElement>('[data-graph-record]') : undefined
    if (record && root.contains(record)) {
      selected = record.dataset.graphRecord!; root.dataset.selected = selected; highlight()
      // While focusing, node/edge selection changes the association chain only.
      // The document-level evidence drawer honors this consumed click.
      if (focused) event.preventDefault()
      return
    }
    const control = element?.closest?.<HTMLElement>('[data-work-select],[data-work-mode],[data-work-zoom],[data-work-fit],[data-work-focus],[data-work-expand]')
    if (!control || !root.contains(control) || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    // Leave native links intact when they refer to another case, snapshot, or page.
    const raw = control.getAttribute('href')
    if (raw && !inline) {
      const next = new URL(raw, child.location.href), current = new URL(location?.() ?? child.location.href)
      if (next.origin !== current.origin || next.pathname !== current.pathname
        || ['case', 'view', 'trace', 'asOf', 'page', 'candidate', 'package', 'skillScope'].some(key => next.searchParams.get(key) !== (current.searchParams.get(key) ?? context[key] ?? null))) return
    }
    event.preventDefault()
    if (control.dataset.workSelect) select(control.dataset.workSelect)
    else if (control.dataset.workMode) showMode(control.dataset.workMode)
    else if (control.dataset.workZoom) zoom(scale + (control.dataset.workZoom === 'in' ? .15 : -.15))
    else if (control.hasAttribute('data-work-fit')) zoom((viewport.clientWidth - 16) / width)
    else if (control.hasAttribute('data-work-focus')) { focused = !focused; focus.setAttribute('aria-pressed', String(focused)); highlight() }
    else if (control.hasAttribute('data-work-expand')) expanded(!root.classList.contains('is-expanded'))
  }
  const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && root.classList.contains('is-expanded')) { expanded(false); expand.focus() } }
  const wheel = (event: WheelEvent) => { if (event.ctrlKey) { event.preventDefault(); zoom(scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1)) } }
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || (event.target as Element | null)?.closest?.('a')) return
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop }
    viewport.setPointerCapture?.(event.pointerId); viewport.classList.add('is-panning')
  }
  const move = (event: PointerEvent) => { if (drag && drag.pointer === event.pointerId) { viewport.scrollLeft = drag.left + drag.x - event.clientX; viewport.scrollTop = drag.top + drag.y - event.clientY } }
  const up = () => { drag = undefined; viewport.classList.remove('is-panning') }
  root.addEventListener('click', clicked); root.addEventListener('keydown', keydown); search.addEventListener('input', highlight)
  viewport.addEventListener('wheel', wheel, { passive: false }); viewport.addEventListener('pointerdown', down)
  viewport.addEventListener('pointermove', move); viewport.addEventListener('pointerup', up); viewport.addEventListener('pointercancel', up)
  highlight()
  return () => {
    root.removeEventListener('click', clicked); root.removeEventListener('keydown', keydown); search.removeEventListener('input', highlight)
    viewport.removeEventListener('wheel', wheel); viewport.removeEventListener('pointerdown', down)
    viewport.removeEventListener('pointermove', move); viewport.removeEventListener('pointerup', up); viewport.removeEventListener('pointercancel', up)
    enabled.forEach(({ control, disabled }) => { control.disabled = disabled }); up(); expanded(false)
  }
}
