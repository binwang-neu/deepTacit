/** Synthetic read-only rendering fixtures, not real business acceptance. */
import { expect, test, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import type { ObjectKind } from '../src/tacit/domain/contracts.ts'
import { workGraph } from '../src/tacit/work-graph/repository.ts'
import { workCanvas } from '../src/tacit/work-graph/canvas.ts'
import { workCanvasView } from '../src/tacit/work-graph/canvas-view.ts'
import { attachWorkCanvas } from '../src/client/work-graph.ts'
import { attachConversationWorkspace } from '../src/client/conversation-workspace.ts'
import { relationCanvasView } from '../src/tacit/work-graph/relation-canvas-view.ts'
import { workbenchKnowledge, workbenchKnowledgeDetail } from '../src/tacit/domain/workbench-results.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'work-canvas-')), store = new Store(join(root, 'store.sqlite'))
  const effects: unknown[] = [], repository = new DomainRepository(store, { enqueue(...args: unknown[]) { effects.push(args) } } as never)
  let n = 0
  const write = (objectId: string, kind: ObjectKind, value: unknown, caseId = 'c') => repository.write({ key: 'w' + n++, caseId, objectId, kind,
    expectedRevision: repository.latest(caseId, objectId)?.revision ?? 0, inputSnapshot: 'snapshot', actor: 'synthetic', origin: 'agent', value })
  write('c', 'case', { title: 'synthetic' })
  const source = write('s', 'material', { id: 's', title: '<img src=x onerror=alert(1)>', hash: domainDigest('original'), kind: 'txt', paths: [], parents: [], blob: '',
    regions: [{ id: 'p', locator: 'paragraph:1', text: '前文。仅等待实际选择的参验者。后文。' }], warnings: [] })
  const citation = { sourceId: 's', regionId: 'p', quote: '仅等待实际选择的参验者' }
  const base = { title: '动态参验', basis: 'inference', uncertainty: '缺少真实验收实例', citations: [citation], materialRevisionIds: [source.id] }
  const trace = write('trace', 'work_trace', { ...base, schema: 'deeptacit.work-trace.v1', traceType: 'requirement_evolution', relatedTraceRevisionIds: [], identityGaps: ['轮次未知'], identity: { stage: null } })
  const event = write('event', 'work_event', { ...base, traceRevisionId: trace.id, schema: 'deeptacit.work-event.v1', description: '讨论实际选人' })
  const knowledge = write('rule', 'knowledge', { ...base, key: 'k', kind: 'inference', statement: '仅等待实际选择的参验者', scope: {}, workGraphRevisionIds: [event.id], counterEvidence: [citation] })
  return { repository, store, effects, write, trace, event, source, knowledge, base, close() { store.close(); rmSync(root, { force: true, recursive: true }) } }
}

test.each(['server rendering', 'older embedded canvas'])('the same knowledge carries its type in list, graph, search and inspector (%s)', rendering => {
  const f = fixture()
  try {
    const report = f.write('report', 'knowledge', { ...f.knowledge.value as object, key: 'report', title: '收到流程更新通知', kind: 'implementation_report' })
    const cards = new JSDOM(workbenchKnowledge(f.repository, 'c').html)
    const detail = workbenchKnowledgeDetail(f.repository, 'c', report.id)!
    let graph = workCanvasView(f.repository, workGraph(f.repository, 'c'), new URLSearchParams())
    if (rendering === 'older embedded canvas') graph = graph.replace('知识、决策与关系', '规则与判断')
      .replaceAll('执行陈述', '规则 / 知识').replaceAll('推断知识', '规则 / 知识')
    const dom = new JSDOM(graph, { url: 'http://localhost/tacit/workbench?case=c&view=work' })
    const doc = dom.window.document, release = attachWorkCanvas(doc)
    try {
      expect(cards.window.document.querySelector('[data-knowledge-object="report"] .tag.neutral')?.textContent).toBe('执行陈述')
      expect(detail).toContain('当前知识 · 执行陈述 · r1')
      expect([...doc.querySelectorAll('.wg-lane')].map(lane => lane.textContent)).toEqual(['业务轨迹', '工作事件', '知识、决策与关系', '证据材料'])
      const node = doc.querySelector('[data-node="' + report.id + '"]')!
      expect(node.querySelector('.wg-node-kind')?.textContent).toBe('执行陈述 · r1')
      expect(node.getAttribute('aria-label')).toContain('执行陈述 · r1')
      expect(doc.querySelector('[data-work-panel="' + report.id + '"] .eyebrow')?.textContent).toBe('执行陈述')
      expect(doc.querySelector('[data-work-list] a[data-work-select="' + report.id + '"]')?.closest('details')?.querySelector('summary')?.textContent).toContain('执行陈述 · r1')
      const search = doc.querySelector<HTMLInputElement>('[data-work-search]')!
      search.value = '执行陈述'; search.dispatchEvent(new dom.window.Event('input'))
      expect(doc.querySelectorAll('[data-node].is-match')).toHaveLength(1)
      expect(node.classList.contains('is-match')).toBe(true)
    } finally { release(); dom.window.close(); cards.window.close() }
  } finally { f.close() }
})

test('canvas uses exact membership, knowledge dependencies and original citations without inventing causality; reads are pure', () => {
  const f = fixture()
  try {
    const before = f.repository.revisions('c').map(r => r.id), queued = f.effects.length
    const canvas = workCanvas(f.repository, workGraph(f.repository, 'c'))
    expect(canvas.nodes.map(n => n.id)).toEqual(expect.arrayContaining([f.trace.id, f.event.id, f.knowledge.id, f.source.id]))
    expect(canvas.edges.map(e => e.type)).not.toContain('business')
    expect(canvas.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: f.trace.id, to: f.event.id, label: '所属轨迹' }),
      expect.objectContaining({ from: f.knowledge.id, to: f.event.id, label: '依据依赖' }),
      expect.objectContaining({ from: f.knowledge.id, to: f.source.id, label: '反证引用' }),
    ]))
    expect(canvas.nodes.find(n => n.id === f.event.id)).toMatchObject({ basis: 'inference', machineVerified: false, expertConfirmation: false })
    const html = workCanvasView(f.repository, workGraph(f.repository, 'c'), new URLSearchParams())
    expect(html).toContain('data-mode="canvas"'); expect(html).toContain('反证 / 需要对照的材料')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;'); expect(html).not.toContain('<img src=x')
    expect(f.repository.revisions('c').map(r => r.id)).toEqual(before); expect(f.effects).toHaveLength(queued)
  } finally { f.close() }
})

test('the results canvas leaves room between cards and includes the last column in fit-to-width', () => {
  const f = fixture()
  try {
    const nextEvent = f.write('event-2', 'work_event', f.event.value)
    const dom = new JSDOM(workCanvasView(f.repository, workGraph(f.repository, 'c'), new URLSearchParams(), true))
    try {
      const svg = dom.window.document.querySelector('svg[data-work-svg]')!
      const card = (id: string) => svg.querySelector(`[data-node="${id}"] > rect`)!
      const attr = (element: Element, name: string) => Number(element.getAttribute(name))
      const trace = card(f.trace.id), [first, second] = [card(f.event.id), card(nextEvent.id)].sort((a, b) => attr(a, 'y') - attr(b, 'y'))
      const last = card(f.source.id)
      expect(attr(first!, 'x') - attr(trace, 'x') - attr(trace, 'width')).toBe(72)
      expect(attr(second!, 'y') - attr(first!, 'y') - attr(first!, 'height')).toBe(44)
      expect(attr(svg, 'data-width')).toBeGreaterThan(attr(last, 'x') + attr(last, 'width'))
      expect(attr(svg, 'width')).toBe(attr(svg, 'data-width') * 0.75)
    } finally { dom.window.close() }
  } finally { f.close() }
})

test('the canvas displays up to 1000 nodes and omits edges to nodes beyond that limit', () => {
  const f = fixture()
  try {
    for (let i = 0; i < 996; i++) f.write('extra-' + i, 'knowledge', f.knowledge.value)
    const atLimit = workCanvas(f.repository, workGraph(f.repository, 'c'))
    expect(atLimit.nodes).toHaveLength(1000)
    expect(atLimit.warnings).toEqual([])

    f.write('overflow', 'knowledge', f.knowledge.value)
    const truncated = workCanvas(f.repository, workGraph(f.repository, 'c'))
    const visible = new Set(truncated.nodes.map(node => node.id))
    expect(truncated.nodes).toHaveLength(1000)
    expect(truncated.edges.every(edge => visible.has(edge.from) && visible.has(edge.to))).toBe(true)
    expect(truncated.warnings).toEqual(['本页证据子图最多显示 1000 个节点，超出的节点及其连线未显示。'])
  } finally { f.close() }
})

test('changed sources retain old revision and quotations; historical queries exclude future knowledge', async () => {
  const f = fixture()
  try {
    const asOf = new Date().toISOString()
    await new Promise(resolve => setTimeout(resolve, 5))
    const changed = f.write('s', 'material', { ...(f.source.value as object), hash: domainDigest('changed'), regions: [{ id: 'p', locator: 'paragraph:1', text: '新原文' }] })
    const later = f.write('later', 'knowledge', { ...f.base, title: '未来知识', workGraphRevisionIds: [f.trace.id] })
    const canvas = workCanvas(f.repository, workGraph(f.repository, 'c'))
    expect(canvas.nodes.find(n => n.id === f.event.id)?.evidence[0]).toMatchObject({ materialRevisionId: f.source.id, quote: '仅等待实际选择的参验者' })
    expect(canvas.nodes.find(n => n.id === f.event.id)?.freshness).toBe('needs_revalidation')
    expect(canvas.nodes.some(n => n.id === changed.id)).toBe(false)
    const old = workCanvas(f.repository, workGraph(f.repository, 'c', { asOf }))
    expect(old.nodes.some(n => n.id === later.id)).toBe(false)
    expect(old.nodes.find(n => n.id === f.event.id)?.freshness).toBe('historical_snapshot')
  } finally { f.close() }
})

test('missing or cross-case relation endpoints remain gaps and never leak other case contents', () => {
  const f = fixture()
  try {
    const foreign = f.write('secret', 'work_trace', { ...f.base, title: 'SECRET-OTHER-CASE' }, 'other')
    f.write('broken', 'work_relation', { ...f.base, schema: 'deeptacit.work-relation.v1', fromRevisionId: f.event.id, toRevisionId: foreign.id, relation: 'supports' })
    const graph = workGraph(f.repository, 'c'), canvas = workCanvas(f.repository, graph)
    expect(canvas.warnings.join('')).toContain('未补造节点')
    expect(canvas.nodes.some(n => n.id === foreign.id)).toBe(false)
    expect(workCanvasView(f.repository, graph, new URLSearchParams())).not.toContain('SECRET-OTHER-CASE')
  } finally { f.close() }
})

test('node and edge selections, list view, search, zoom, focus and expansion are local and clean up', () => {
  const f = fixture()
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    const html = workCanvasView(f.repository, workGraph(f.repository, 'c'), new URLSearchParams())
    const dom = new JSDOM(html, { url: 'http://localhost/tacit/workbench?case=c&view=work' }), document = dom.window.document
    const navigate = vi.fn(), release = attachWorkCanvas(document, navigate)
    const click = (selector: string) => document.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    click('[data-node="' + f.event.id + '"]')
    expect(document.querySelector('[data-work-explorer]')?.getAttribute('data-selected')).toBe(f.event.id)
    expect(document.querySelector('[data-work-panel="' + f.event.id + '"]')?.hasAttribute('hidden')).toBe(false)
    const edge = document.querySelector('[data-from][data-to]')!
    edge.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(document.querySelector('[data-work-explorer]')?.getAttribute('data-selected')).toBe(edge.getAttribute('data-work-select'))
    expect(document.querySelector('[data-work-panel]:not([hidden])')?.textContent).toContain('连线依据')
    click('[data-work-mode=list]'); expect(document.querySelector('[data-work-list]')?.hasAttribute('hidden')).toBe(false)
    click('[data-work-mode=canvas]'); expect(document.querySelector('[data-work-viewport]')?.hasAttribute('hidden')).toBe(false)
    const search = document.querySelector('input')!; search.value = '不存在'; search.dispatchEvent(new dom.window.Event('input'))
    expect(document.querySelector('[data-work-count]')?.textContent).toContain('0 个匹配')
    click('[data-work-zoom=in]'); expect(document.querySelector('output')?.textContent).toBe('90%')
    click('[data-work-focus]'); expect(document.querySelector('[data-work-focus]')?.getAttribute('aria-pressed')).toBe('true')
    click('[data-work-expand]'); expect(document.querySelector('.is-expanded')).not.toBeNull()
    document.querySelector('[data-work-explorer]')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.querySelector('.is-expanded')).toBeNull()
    expect(navigate).toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled()
    release(); navigate.mockClear(); click('[data-work-zoom=in]'); expect(navigate).not.toHaveBeenCalled()
    dom.window.close()
  } finally { fetchSpy.mockRestore(); f.close() }
})

test('focus follows complete upstream and downstream paths without crossing shared evidence into sibling skills', () => {
  const ids = ['skill', 'capability', 'rule', 'knowledge', 'material', 'other-skill', 'other-rule', 'unrelated']
  const links = [['skill', 'capability'], ['capability', 'rule'], ['rule', 'knowledge'], ['knowledge', 'material'],
    ['other-skill', 'other-rule'], ['other-rule', 'material']]
  const html = relationCanvasView({ nodes: ids.map((id, i) => ({ id, title: id, kind: 'event', label: id, meta: '', lane: i % 4, detail: '<h3>' + id + '</h3>' })),
    edges: links.map(([from, to], i) => ({ id: 'edge-' + i, from: from!, to: to!, label: 'depends', type: 'dependency', detail: '<h3>edge</h3>' })), warnings: [] },
  new URLSearchParams({ selected: 'skill' }), { id: 'graph', label: 'graph', lanes: ['Skill', '能力', '规则', '依据'], help: '', href: () => '/tacit/workbench' })
  const dom = new JSDOM(html, { url: 'http://localhost/tacit/workbench' }), doc = dom.window.document
  const release = attachWorkCanvas(doc)
  const click = (selector: string) => doc.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  const visible = () => Array.from(doc.querySelectorAll('[data-node]:not(.is-muted)')).map(n => n.getAttribute('data-node'))
  const visibleEdges = () => Array.from(doc.querySelectorAll('[data-from]:not(.is-muted)')).map(n => n.getAttribute('data-work-select'))
  try {
    click('[data-work-focus]')
    expect(visible()).toEqual(ids.slice(0, 5)); expect(visibleEdges()).toEqual(['edge-0', 'edge-1', 'edge-2', 'edge-3'])
    // A middle node retains both its complete caller chain and evidence chain.
    click('[data-node=rule]'); expect(visible()).toEqual(ids.slice(0, 5))
    // Search marks matching text without dimming the rest of a focused chain.
    const search = doc.querySelector<HTMLInputElement>('input')!; search.value = 'rule'; search.dispatchEvent(new dom.window.Event('input'))
    expect(visible()).toEqual(ids.slice(0, 5)); expect(doc.querySelector('[data-node=rule]')?.classList.contains('is-match')).toBe(true)
    click('[data-work-select=edge-2]'); expect(visible()).toEqual(ids.slice(0, 5)); expect(visibleEdges()).toHaveLength(4)
    // Selecting shared evidence intentionally reveals all actual consumers.
    click('[data-node=material]'); expect(visible()).toEqual(ids.slice(0, 7)); expect(visibleEdges()).toHaveLength(6)
    click('[data-node=unrelated]'); expect(visible()).toEqual(['unrelated']); expect(visibleEdges()).toHaveLength(0)
    search.value = ''; search.dispatchEvent(new dom.window.Event('input')); click('[data-work-focus]')
    expect(visible()).toEqual(ids); expect(visibleEdges()).toHaveLength(6)
    expect(doc.querySelector('[data-work-count]')?.textContent).toContain('8 个节点')
  } finally { release(); dom.window.close() }
})

test('focus terminates on cycles and includes every recorded edge along the paths', () => {
  const html = relationCanvasView({ nodes: ['a', 'b', 'c', 'outside'].map(id => ({ id, title: id, kind: 'event', label: id, meta: '', lane: 0, detail: '<h3>' + id + '</h3>' })),
    edges: [['a', 'b'], ['b', 'a'], ['b', 'c']].map(([from, to], i) => ({ id: 'e' + i, from: from!, to: to!, label: 'depends', type: 'dependency', detail: '' })), warnings: [] },
  new URLSearchParams({ selected: 'a' }), { id: 'graph', label: 'graph', lanes: ['nodes'], help: '', href: () => '/tacit/workbench' })
  const dom = new JSDOM(html, { url: 'http://localhost/tacit/workbench' }), doc = dom.window.document, release = attachWorkCanvas(doc)
  try {
    doc.querySelector('[data-work-focus]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(doc.querySelectorAll('[data-node]:not(.is-muted)')).toHaveLength(3)
    expect(doc.querySelectorAll('[data-from].is-muted')).toHaveLength(0)
  } finally { release(); dom.window.close() }
})

test('overview graph tools stay local, scope independent graphs and reattach after live replacement', async () => {
  const canvas = (id: string) => relationCanvasView({nodes:['a','b','other'].map((name,i)=>({id:name,title:name,kind:'event',label:name,meta:'',lane:i,detail:'<h3>'+name+'</h3>'})),
    edges:[{id:'ab',from:'a',to:'b',label:'related',type:'dependency',detail:'<h3>related</h3>'}],warnings:[]},new URLSearchParams(),
    {id,label:id,lanes:['A','B','C'],help:'',href:extra=>'/tacit/workbench?'+new URLSearchParams({case:'c',view:'work',...extra})})
    .replace(/data-work-select=/g,'data-tacit-drawer="依据与版本" data-graph-record=')
  const dom=new JSDOM('<div data-output-graph="knowledge">'+canvas('one')+'</div><div data-output-graph="skills">'+canvas('two')+'</div>',{url:'http://localhost/tacit/workbench?case=c&view=overview'})
  const doc=dom.window.document,navigate=vi.fn(),release=attachWorkCanvas(doc,navigate)
  const roots=doc.querySelectorAll<HTMLElement>('[data-work-explorer]'),one=roots[0]!,two=roots[1]!
  const click=(root:Element,selector:string)=>root.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true,cancelable:true}))
  try {
    expect(click(one,'[data-work-zoom=in]')).toBe(false)
    expect(one.querySelector('output')!.textContent).toBe('90%');expect(two.querySelector('output')!.textContent).toBe('75%')
    const search=one.querySelector('input')!;search.value='b';search.dispatchEvent(new dom.window.Event('input'))
    expect(one.querySelector('[data-node=b]')!.classList.contains('is-match')).toBe(true)
    expect(two.querySelector('.is-match')).toBeNull()
    click(one,'[data-graph-record=ab]');click(one,'[data-work-focus]')
    expect(one.querySelector('[data-work-count]')!.textContent).toContain('关联链：2 个节点 · 1 条连线')
    expect(one.querySelector('[data-node=other]')!.classList.contains('is-muted')).toBe(true)
    click(one,'[data-work-expand]');expect(one.classList.contains('is-expanded')).toBe(true)
    one.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));expect(one.classList.contains('is-expanded')).toBe(false)
    expect(navigate).not.toHaveBeenCalled();expect(dom.window.location.search).toBe('?case=c&view=overview')
    one.parentElement!.innerHTML=canvas('replacement');await Promise.resolve()
    const fresh=doc.querySelector('[data-work-explorer]')!
    expect(fresh.querySelector<HTMLButtonElement>('[data-work-expand]')!.disabled).toBe(false)
    click(fresh,'[data-work-zoom=out]');expect(fresh.querySelector('output')!.textContent).toBe('60%')
    release();click(fresh,'[data-work-zoom=in]');expect(fresh.querySelector('output')!.textContent).toBe('60%')
  } finally {release();dom.window.close()}
})

test('overview and drawer canvas mounts do not register duplicate control handlers', () => {
  const graph=(id:string)=>relationCanvasView({nodes:[{id:'a',title:'a',kind:'event',label:'a',meta:'',lane:0,detail:'<h3>a</h3>'}],edges:[],warnings:[]},new URLSearchParams(),{id,label:id,lanes:['A'],help:'',href:()=>'/tacit/workbench'})
  const dom=new JSDOM('<div data-output-graph>'+graph('overview')+'</div><dialog class="dt-drawer"><div id="drawer-content">'+graph('detail')+'</div></dialog>',{url:'http://localhost/tacit/workbench'})
  const doc=dom.window.document,content=doc.querySelector<HTMLElement>('#drawer-content')!
  const first=attachWorkCanvas(doc),second=attachWorkCanvas(doc,()=>{},()=>dom.window.location.href,content)
  try {
    for (const root of doc.querySelectorAll('[data-work-explorer]')) {
      root.querySelector('[data-work-zoom=in]')!.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true,cancelable:true}))
      expect(root.querySelector('output')!.textContent).toBe('90%')
    }
    second()
    const main=doc.querySelector('[data-output-graph]')!
    main.querySelector('[data-work-zoom=out]')!.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true,cancelable:true}))
    expect(main.querySelector('output')!.textContent).toBe('75%')
  } finally {second();first();dom.window.close()}
})

test('focused overview node and edge selection update the chain without opening the evidence drawer', () => {
  const canvas=relationCanvasView({nodes:['a','b','other'].map((id,i)=>({id,title:id,kind:'event',label:id,meta:'',lane:i,detail:'<h3>'+id+'</h3>'})),
    edges:[{id:'ab',from:'a',to:'b',label:'related',type:'dependency',detail:'<h3>related</h3>'}],warnings:[]},new URLSearchParams(),
    {id:'graph',label:'graph',lanes:['A','B','C'],help:'',href:extra=>'/tacit/workbench?'+new URLSearchParams({case:'c',view:'work',...extra})})
    .replace(/data-work-select=/g,'data-tacit-drawer="依据与版本" data-graph-record=')
  const dom=new JSDOM('<div class="dt-workspace"><div data-output-graph="knowledge">'+canvas+'</div></div><dialog class="dt-drawer"><button data-tacit-drawer-back hidden><span></span></button><h2 id="dt-drawer-title"></h2><a data-tacit-drawer-full></a><button data-tacit-drawer-close>关闭</button><p class="dt-drawer-message" hidden></p><div class="dt-drawer-content"></div></dialog>',{url:'http://localhost/tacit/workbench?case=c&view=overview'})
  const doc=dom.window.document,dialog=doc.querySelector('dialog')!
  doc.documentElement.setAttribute('data-tacit-surface','')
  Object.defineProperty(dialog,'showModal',{value(){this.open=true}})
  Object.defineProperty(dialog,'show',{value(){this.open=true}})
  Object.defineProperty(dialog,'close',{value(){this.open=false;this.dispatchEvent(new dom.window.Event('close'))}})
  const release=attachWorkCanvas(doc),workspace=attachConversationWorkspace(doc)
  const click=(selector:string)=>doc.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true,cancelable:true}))
  try {
    click('[data-work-focus]')
    click('[data-node=other]')
    expect(dialog.open).toBe(false)
    expect(doc.querySelector('[data-work-explorer]')!.getAttribute('data-selected')).toBe('other')
    expect(doc.querySelector('[data-work-count]')!.textContent).toContain('关联链：1 个节点 · 0 条连线')
    click('[data-graph-record=ab]')
    expect(dialog.open).toBe(false)
    expect(doc.querySelector('[data-work-count]')!.textContent).toContain('关联链：2 个节点 · 1 条连线')
    click('[data-work-focus]');click('[data-node=b]')
    expect(dialog.open).toBe(true)
    expect(doc.querySelector('.dt-drawer-content h3')!.textContent).toBe('b')
  } finally {workspace.cleanup();release();dom.window.close()}
})
