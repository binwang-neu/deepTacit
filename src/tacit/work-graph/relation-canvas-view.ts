/** Shared script-free relation canvas. Domain adapters supply escaped inspector HTML and exact stored edges. */
import { escape as e } from '../page.ts'

export interface RelationNode {
  id: string; title: string; kind: string; label: string; meta: string; lane: number; search?: string; detail: string
}
export interface RelationEdge {
  id: string; from: string; to: string; label: string; type: string; detail: string
}
export interface RelationGroup { id: string; title: string; meta: string; nodeIds: string[] }
export interface RelationCanvas { nodes: RelationNode[]; edges: RelationEdge[]; warnings: string[]; groups?: RelationGroup[] }
export function relationCanvasView(canvas: RelationCanvas, params: URLSearchParams, options: {
  id: string; label: string; lanes: string[]; help: string; compactControls?: boolean; deferredDetails?: boolean
  spacing?: { column: number; row: number }; context?: Record<string, string>; href: (extra: Record<string, string>) => string
}): string {
  if (!canvas.nodes.length) return '<p class="wb-empty">尚无可显示的关系记录。</p>'
  const mode = params.get('graphView') === 'list' ? 'list' : 'canvas'
  const scale = Math.min(1.5, Math.max(.25, Number(params.get('scale')) || .75))
  const records = new Map([...canvas.nodes, ...canvas.edges].map(record => [record.id, record]))
  const nodesById = new Map(canvas.nodes.map(node => [node.id, node]))
  const selected = records.has(params.get('selected') ?? '') ? params.get('selected')! : canvas.nodes[0]!.id
  const href = (extra: Record<string, string>) => e(options.href({ graphView: mode, scale: String(scale), selected, ...extra }))
  const nodeWidth = 234, nodeHeight = 94
  const laneX = (lane: number) => 24 + lane * (nodeWidth + (options.spacing?.column ?? 50))
  const rowStep = nodeHeight + (options.spacing?.row ?? 24)
  const positions = new Map<string, { x: number; y: number; width: number }>(), rows = options.lanes.map(() => 0)
  const boxes: { id: string; title: string; meta: string; y: number; height: number; nodeIds: string[] }[] = []
  let groupBottom = 48
  for (const group of canvas.groups ?? []) {
    const members = group.nodeIds.map(id => nodesById.get(id)).filter((node): node is RelationNode => !!node && node.lane === 0)
    if (!members.length) continue
    const top = groupBottom
    for (const [index, node] of members.entries()) positions.set(node.id, { x: index ? 42 : 24, y: top + 46 + index * 108, width: index ? 216 : 234 })
    const height = 46 + members.length * 108
    boxes.push({ ...group, y: top, height }); groupBottom = top + height + 22
  }
  for (const node of canvas.nodes) if (!positions.has(node.id)) {
    const col = node.lane
    positions.set(node.id, { x: laneX(col), y: (col === 0 && boxes.length ? groupBottom : 62) + rows[col]! * rowStep, width: nodeWidth })
    rows[col]!++
  }
  const width = Math.max(1180, laneX(options.lanes.length - 1) + nodeWidth + 70)
  const height = Math.max(400, ...[...positions.values()].map(p => p.y + 130), groupBottom + 24)
  const wrap = (title: string) => {
    const chars = Array.from(title), lines: string[] = []; let current = '', size = 0
    for (const char of chars) { const next = /[\u0000-\u00ff]/.test(char) ? .55 : 1; if (size + next > 15) { lines.push(current); current = ''; size = 0 } current += char; size += next }
    if (current) lines.push(current)
    return lines.slice(0, 2).map((line, index) => e(index === 1 && lines.length > 2 ? line.slice(0, -1) + '…' : line))
  }
  const clip = (text: string, max: number) => {
    let result = '', size = 0
    for (const char of text) { size += /[\u0000-\u00ff]/.test(char) ? .55 : 1; if (size > max) return result + '…'; result += char }
    return result
  }
  const drawing = '<svg data-work-svg role="group" aria-label="' + e(options.label) + '" viewBox="0 0 ' + width + ' ' + height + '" width="' + width * scale + '" height="' + height * scale + '" data-width="' + width + '" data-height="' + height + '">' +
    '<defs><marker id="wg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke"/></marker></defs>' +
    options.lanes.map((label, index) => '<text class="wg-lane" x="' + laneX(index) + '" y="28">' + e(label) + '</text>').join('') +
    boxes.map(box => '<g class="wg-skill-group" data-skill-group="' + e(box.id) + '" role="group" aria-label="' + e(box.title + ' · ' + box.meta) + '"><title>' + e(box.title + ' · ' + box.meta) + '</title><rect x="12" y="' + box.y + '" width="262" height="' + box.height + '" rx="14"/><text x="24" y="' + (box.y + 19) + '">' + e(clip(box.title, 23)) + '</text><text class="wg-group-meta" x="24" y="' + (box.y + 35) + '">' + e(clip(box.meta, 28)) + '</text></g>').join('') +
    canvas.edges.map((edge, index) => {
      const from = positions.get(edge.from)!, to = positions.get(edge.to)!
      const fromNode = nodesById.get(edge.from)!, toNode = nodesById.get(edge.to)!
      const sameLane = fromNode.lane === toNode.lane, right = !sameLane && to.x > from.x
      const x1 = from.x + (right || sameLane ? from.width : 0), x2 = to.x + (right ? 0 : to.width), y1 = from.y + 48, y2 = to.y + 48
      const bend = sameLane ? from.x + 260 + index % 3 * 12 : (x1 + x2) / 2
      const path = `M${x1},${y1} C${bend},${y1} ${bend},${y2} ${x2},${y2}`
      return '<a class="wg-edge ' + edge.type + (edge.id === selected ? ' is-selected' : '') + '" data-work-select="' + e(edge.id) + '" data-from="' + e(edge.from) + '" data-to="' + e(edge.to) + '" href="' + href({ selected: edge.id }) + '" aria-label="' + e(edge.label + '：' + fromNode.title + ' → ' + toNode.title) + '"><title>' + e(edge.label) + '</title><path class="wg-edge-hit" d="' + path + '"/><path class="wg-edge-line" d="' + path + '" marker-end="url(#wg-arrow)"/>' + ('<text x="' + (sameLane ? bend : (x1 + x2) / 2) + '" y="' + ((y1 + y2) / 2 - 6) + '">' + e(edge.label) + '</text>') + '</a>'
    }).join('') +
    canvas.nodes.map(node => {
      const p = positions.get(node.id)!, lines = wrap(node.title)
      return '<a class="wg-node ' + node.kind + (node.id === selected ? ' is-selected' : '') + '" data-work-select="' + e(node.id) + '" data-node="' + e(node.id) + '" data-search="' + e(node.title + ' ' + node.label + ' ' + (node.search ?? '')) + '" href="' + href({ selected: node.id }) + '" aria-label="' + e(node.label + '：' + node.title) + '"><title>' + e(node.label + ' · ' + node.title + ' · ' + node.meta) + '</title><rect x="' + p.x + '" y="' + p.y + '" width="' + p.width + '" height="' + nodeHeight + '" rx="12"/><text class="wg-node-kind" x="' + (p.x + 14) + '" y="' + (p.y + 20) + '">' + e(clip(node.label, 23)) + '</text>' + lines.map((line, i) => '<text class="wg-node-title" x="' + (p.x + 14) + '" y="' + (p.y + 43 + i * 18) + '">' + line + '</text>').join('') + '<text class="wg-node-meta" x="' + (p.x + 14) + '" y="' + (p.y + 81) + '">' + e(clip(node.meta, 24)) + '</text></a>'
    }).join('') + '</svg>'
  const controls = '<div class="wg-controls"><a data-work-zoom="out" aria-label="缩小画布" href="' + href({ scale: String(Math.max(.25, scale - .15)) }) + '">−</a><output data-work-scale>' + Math.round(scale * 100) + '%</output><a data-work-zoom="in" aria-label="放大画布" href="' + href({ scale: String(Math.min(1.5, scale + .15)) }) + '">＋</a><button type="button" class="secondary" data-work-fit disabled>适合宽度</button><button type="button" class="secondary" data-work-expand disabled aria-pressed="false">展开画布</button></div>'
  const modes = '<div class="wg-modes" role="group" aria-label="图谱显示方式"><a class="button secondary" data-work-mode="canvas" href="' + href({ graphView: 'canvas' }) + '" aria-pressed="' + (mode === 'canvas') + '">关系画布</a><a class="button secondary" data-work-mode="list" href="' + href({ graphView: 'list' }) + '" aria-pressed="' + (mode === 'list') + '">记录列表</a></div>'
  return '<section id="' + e(options.id) + '" class="wg-explorer" data-work-explorer data-work-context="' + e(JSON.stringify(options.context ?? {})) + '" data-mode="' + mode + '" data-selected="' + e(selected) + '">' +
    (options.compactControls ? '' : '<header class="wg-toolbar">' + modes + controls + '</header>') +
    '<div class="wg-search">' + (boxes.length ? '<strong class="wg-group-summary">' + boxes.length + ' 组技能 · ' + boxes.reduce((n, box) => n + box.nodeIds.length, 0) + ' 个草案包</strong>' : '') + '<label>查找节点<input type="search" data-work-search data-work-ui placeholder="标题、规则或节点 ID" disabled></label><button type="button" class="secondary" data-work-focus disabled aria-pressed="false" title="选中后，点击节点只聚焦关联；取消后点击节点查看详情">聚焦关联</button><span data-work-count class="meta">' + canvas.nodes.length + ' 个节点 · ' + canvas.edges.length + ' 条有记录的连线</span>' + (options.compactControls ? controls : '') + '</div>' +
    '<p class="wg-help">' + e(options.help) + '</p>' +
    (canvas.warnings.map(warning => '<p class="notice">' + e(warning) + '</p>').join('')) +
    '<div class="wg-body"><div class="wg-surface"><div class="wg-viewport" data-work-viewport tabindex="0" aria-label="关系画布，可横向和纵向滚动"' + (mode === 'list' ? ' hidden' : '') + '>' + drawing + '</div><div class="wg-list" data-work-list' + (mode !== 'list' ? ' hidden' : '') + '>' +
    (canvas.groups ?? []).map(group => '<details class="wg-group-list" data-skill-list-group="' + e(group.id) + '" open><summary>' + e(group.title + ' · ' + group.meta) + '</summary>' +
      group.nodeIds.map(id => nodesById.get(id)).filter((node): node is RelationNode => !!node).map(node => '<p><a data-work-select="' + e(node.id) + '" href="' + href({ selected: node.id, graphView: 'list' }) + '">' + e(node.label + ' · ' + node.title) + '</a></p>').join('') + '</details>').join('') +
    canvas.nodes.filter(node => !(canvas.groups ?? []).some(group => group.nodeIds.includes(node.id))).map(node => '<details><summary>' + e(node.label) + ' · ' + e(node.title) + '</summary><p class="meta">' + e(node.meta) + '</p><a class="button secondary" data-work-select="' + e(node.id) + '" href="' + href({ selected: node.id, graphView: 'list' }) + '">在侧栏核读证据与版本 →</a></details>').join('') +
    canvas.edges.map(edge => '<details><summary>关系 · ' + e(edge.label) + '</summary><a class="button secondary" data-work-select="' + e(edge.id) + '" href="' + href({ selected: edge.id, graphView: 'list' }) + '">核读该关系的依据 →</a></details>').join('') + '</div></div>' +
    '<aside class="wg-inspector" aria-label="图谱证据侧栏" tabindex="-1"><p class="wg-inspector-label">依据与版本 <span>只读 · 不调用 AI</span></p><div data-work-announcement class="wg-sr" role="status" aria-live="polite"></div>' +
    (options.deferredDetails ? '' : [...records].map(([id, record]) => '<section data-work-panel="' + e(id) + '"' + (selected !== id ? ' hidden' : '') + '>' + record.detail + '</section>').join('')) + '</aside></div></section>'
}
