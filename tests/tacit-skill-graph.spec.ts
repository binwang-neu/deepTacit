/** Synthetic rendering and navigation checks, not business or model acceptance. */
import { expect, test, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { skillPreview } from '../src/tacit/skills/preview.ts'
import { allSkillGraphs, skillGraph } from '../src/tacit/skills/graph.ts'
import { readSkillBundle, readSkillOutput } from '../src/tacit/skills/service.ts'
import { skillDownloads } from '../src/tacit/skills/download-view.ts'
import { attachWorkCanvas } from '../src/client/work-graph.ts'
import type { SkillCandidate } from '../src/tacit/skills/contracts.ts'

// Real immutable compilation with synthetic evidence: no calls to a provider.
test('skills tab defaults to exact graph; original evidence remains fixed after material changes and reads have no side effects', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    f.write('source', 'material', { ...(f.source.value as object), title: 'updated source', hash: 'updated', regions: [{ id: 'r', text: 'new text', locator: 'line:1' }] })
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const bundle = readSkillBundle(f.repository, f.root, 'case', candidate.id)
    const graph = skillGraph(f.repository, 'case', candidate, bundle)
    expect(graph.nodes.map(n => n.id)).toContain(f.source.id)
    expect(graph.nodes.some(n => n.title === 'updated source')).toBe(false)
    expect(graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '使用规则', to: 'sg-rule-check-condition' }),
      expect.objectContaining({ label: '依据知识', to: f.knowledge.id }),
      expect.objectContaining({ label: '引用原文', to: f.source.id }),
    ]))
    const doc = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).window.document
    expect(doc.querySelector('#skill-graph[data-mode=canvas]')).not.toBeNull()
    expect(doc.querySelector('[data-work-panel="' + f.source.id + '"]')?.textContent).toContain('测试流程需核对条件')
    expect(doc.querySelector('.wb-skill-file')).not.toBeNull()
    expect(doc.body.textContent).toContain('依据已变化')
    expect(f.ledger.calls('case')).toHaveLength(0)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
  } finally { f.close() }
})

test('inference is separate from exact-candidate verification, with unsafe content escaped and foreign evidence excluded', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read()
    f.spec.rules[0]!.nature = 'inference'
    f.spec.rules[0]!.condition = '<script>bad()</script>'
    const candidate = await author.propose(), value = candidate.value as SkillCandidate
    f.write('unrelated-check', 'skill_check', { candidateRevisionId: 'other', bundleDigest: value.bundleDigest,
      checks: [{ ruleId: 'check-condition', verdict: 'supported', rationale: 'UNRELATED', citations: [] }] })
    let graph = skillGraph(f.repository, 'case', candidate, readSkillBundle(f.repository, f.root, 'case', candidate.id))
    expect(graph.nodes.find(n => n.id === 'sg-rule-check-condition')?.meta).toContain('推断产生 · 待独立核验')
    f.write('exact-check', 'skill_check', { candidateRevisionId: candidate.id, bundleDigest: value.bundleDigest,
      checks: [{ ruleId: 'check-condition', verdict: 'supported', rationale: '<img src=x onerror=bad()>', gaps: [], citations: [] }] })
    const doc = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).window.document
    expect(doc.querySelector('script, img')).toBeNull()
    expect(doc.body.textContent).toContain('推断产生 · 独立核验：支持')
    expect(doc.body.textContent).toContain('<img src=x onerror=bad()>')
    expect(doc.body.textContent).not.toContain('UNRELATED')
    const foreign = f.repository.write({ key: 'foreign', caseId: 'secret', objectId: 'source', kind: 'material', expectedRevision: 0,
      inputSnapshot: 'synthetic', actor: 'user', origin: 'user', value: { title: 'SECRET-OTHER-CASE', regions: [] } })
    // A broken historical spec must not be repaired against the latest or a different case.
    const original = f.repository.revision(value.specRevisionId)!
    const spec = { ...f.spec, rules: [{ ...f.spec.rules[0]!, knowledgeRevisionIds: [foreign.id], citations: [{ materialRevisionId: foreign.id, regionId: 'r', quote: 'secret' }] }] }
    const write = f.write('broken-spec', 'skill_spec', { spec })
    const broken = { ...candidate, value: { ...value, specRevisionId: write.id, schema: 'deeptacit.skill-candidate.v1' } }
    graph = skillGraph(f.repository, 'case', broken, { ...readSkillBundle(f.repository, f.root, 'case', candidate.id), manifest: {
      ...readSkillBundle(f.repository, f.root, 'case', candidate.id).manifest, schema: 'deeptacit.skill-package.v1' } } as never)
    expect(graph.nodes.some(n => n.id === foreign.id)).toBe(false)
    expect(JSON.stringify(graph)).not.toContain('SECRET-OTHER-CASE')
    expect(graph.warnings.join('')).toContain('未连接到其他案件')
    expect(original.caseId).toBe('case')
  } finally { f.close() }
})

test('graph navigation works on the default tab URL and preserves candidate/package through local controls; version changes remain native', async () => {
  const f = skillFixture({ modern: true }), fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const html = skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))
    const dom = new JSDOM(html, { url: 'http://localhost/tacit/workbench?case=case&view=skills' }), doc = dom.window.document
    const nav = vi.fn(), release = attachWorkCanvas(doc, nav)
    const click = (selector: string) => doc.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    click('[data-node="sg-rule-check-condition"]')
    expect(doc.querySelector('[data-work-panel="sg-rule-check-condition"]')?.hasAttribute('hidden')).toBe(false)
    expect(new URL(dom.window.location.href).searchParams.get('candidate')).toBe(candidate.id)
    expect(new URL(dom.window.location.href).searchParams.get('package')).toBe(f.spec.name)
    click('[data-work-mode=list]'); expect(doc.querySelector('[data-work-list]')?.hasAttribute('hidden')).toBe(false)
    click('[data-work-zoom=in]'); expect(doc.querySelector('output')?.textContent).toBe('90%')
    const search = doc.querySelector<HTMLInputElement>('[data-work-search]')!; search.value = 'none'; search.dispatchEvent(new dom.window.Event('input'))
    expect(doc.querySelector('[data-work-count]')?.textContent).toContain('0 个匹配')
    const link = doc.querySelector('[data-work-select]')!; link.setAttribute('href', '/tacit/workbench?case=case&view=skills&candidate=another&package=other')
    expect(link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled(); expect(nav).toHaveBeenCalled()
    release(); dom.window.close()
  } finally { fetchSpy.mockRestore(); f.close() }
})

test('selecting an independent package limits the graph to its declared capabilities', async () => {
  const f = skillFixture({ modern: true })
  try {
    Object.assign(f.input, { outputMode: 'pack' })
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'other' })
    f.spec.procedure!.flows.push({ ...f.spec.procedure!.flows[0]!, id: 'other' })
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const output = readSkillOutput(f.repository, f.root, 'case', candidate.id)
    const bundles = [...output.standalones, ...(output.standaloneDrafts ?? []).map(d => d.bundle)]
    expect(bundles.length).toBeGreaterThan(0)
    for (const bundle of bundles) {
      const graph = skillGraph(f.repository, 'case', candidate, bundle, output)
      const ids = bundle.manifest.schema === 'deeptacit.skill-package.v1' ? [] : bundle.manifest.capabilityIds
      expect(graph.nodes.filter(n => n.kind === 'event').map(n => n.id)).toEqual(ids.map(id => 'sg-cap-' + id))
      expect(graph.nodes.filter(n => n.kind === 'trace')).toHaveLength(1)
    }
  } finally { f.close() }
})

test('all-skills scope matches downloads, selects only latest revisions, namespaces rules and shares only exact evidence', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const first = await author.propose()
    const second = f.write('skill-candidate-second', 'skill_candidate', first.value)
    const updated = f.write(first.objectId, 'skill_candidate', first.value)
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const { canvas, count } = allSkillGraphs(f.repository, f.root, 'case')
    expect(count).toBe(2)
    expect(new JSDOM(skillDownloads(f.repository, 'case')).window.document.querySelectorAll('.wb-skill-download-row')).toHaveLength(count)
    expect(canvas.nodes.filter(n => n.kind === 'trace')).toHaveLength(2)
    expect(canvas.nodes.some(n => n.id.startsWith(first.id + ':'))).toBe(false)
    expect(canvas.nodes.filter(n => n.id.endsWith(':sg-rule-check-condition'))).toHaveLength(2)
    expect(canvas.nodes.filter(n => n.id === f.source.id)).toHaveLength(1)
    for (const revision of [second, updated]) {
      expect(canvas.edges.some(edge => edge.from === revision.id + ':sg-rule-check-condition' && edge.to === f.source.id)).toBe(true)
      expect(canvas.nodes.find(n => n.kind === 'trace' && n.id.startsWith(revision.id))?.detail).toContain('skillScope=single')
    }
    const roots = new Set(canvas.nodes.filter(n => n.kind === 'trace').map(n => n.id))
    expect(canvas.edges.some(edge => roots.has(edge.from) && roots.has(edge.to))).toBe(false)
    const doc = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams())).window.document
    expect(doc.body.textContent).toContain('本事项全部技能 · 2 组最新草案')
    expect(doc.querySelectorAll('.wg-node.trace')).toHaveLength(2)
    expect(doc.querySelectorAll('form')).toHaveLength(0)
    expect(f.ledger.calls('case')).toHaveLength(0)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
  } finally { f.close() }
})

test('overview local navigation retains all scope and drilldown to one version stays a normal navigation', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); await author.propose()
    const dom = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams()), { url: 'http://localhost/tacit/workbench?case=case&view=skills' })
    const doc = dom.window.document, release = attachWorkCanvas(doc)
    doc.querySelector('[data-node]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    const url = new URL(dom.window.location.href)
    expect(url.searchParams.get('skillScope')).toBe('all'); expect(url.searchParams.has('candidate')).toBe(false)
    const detail = doc.querySelector('[data-work-panel]:not([hidden]) a')!
    expect(detail.getAttribute('href')).toContain('skillScope=single')
    expect(detail.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true)
    release(); dom.window.close()
  } finally { f.close() }
})

test('overview encloses main and child packages within three distinct groups in canvas and list', async () => {
  const f = skillFixture({ modern: true })
  try {
    Object.assign(f.input, { outputMode: 'pack' })
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'other' })
    f.spec.procedure!.flows.push({ ...f.spec.procedure!.flows[0]!, id: 'other' })
    const author = await f.start(); await author.read(); const first = await author.propose()
    f.write('skill-candidate-second', 'skill_candidate', first.value)
    f.write('skill-candidate-third', 'skill_candidate', first.value)
    const { canvas } = allSkillGraphs(f.repository, f.root, 'case')
    expect(canvas.groups).toHaveLength(3)
    const groupedIds = canvas.groups!.flatMap(group => group.nodeIds)
    expect(groupedIds.length).toBeGreaterThan(3)
    expect(new Set(groupedIds).size).toBe(groupedIds.length)
    expect(groupedIds.sort()).toEqual(canvas.nodes.filter(n => n.kind === 'trace').map(n => n.id).sort())
    const doc = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams())).window.document
    const boxes = Array.from(doc.querySelectorAll('[data-skill-group]'))
    expect(boxes).toHaveLength(3)
    expect(doc.querySelectorAll('[data-skill-list-group]')).toHaveLength(3)
    let bottom = 0
    for (const group of canvas.groups!) {
      const box = doc.querySelector('[data-skill-group="' + group.id + '"] rect')!
      const top = Number(box.getAttribute('y')), height = Number(box.getAttribute('height'))
      expect(top).toBeGreaterThan(bottom); bottom = top + height
      for (const [index, id] of group.nodeIds.entries()) {
        const rect = doc.querySelector('[data-node="' + id + '"] rect')!
        const y = Number(rect.getAttribute('y')), x = Number(rect.getAttribute('x'))
        expect(y).toBeGreaterThan(top); expect(y + 94).toBeLessThan(bottom)
        expect(x).toBe(index === 0 ? 24 : 42)
      }
    }
    expect(doc.querySelector('.wg-group-summary')?.textContent).toContain('3 组技能')
  } finally { f.close() }
})

test('focusing a child draft follows compiled capability, rules and evidence without promoting it or including sibling groups', async () => {
  const f = skillFixture({ modern: true })
  try {
    Object.assign(f.input, { outputMode: 'pack' })
    f.spec.rules[0]!.nature = 'inference'
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const other = f.write('skill-candidate-other', 'skill_candidate', candidate.value)
    const output = readSkillOutput(f.repository, f.root, 'case', candidate.id)
    expect(output.standaloneDrafts?.length).toBeGreaterThan(0)
    const { canvas } = allSkillGraphs(f.repository, f.root, 'case')
    const binding = canvas.edges.find(edge => edge.id.startsWith(candidate.id + ':') && edge.label === '草案对应能力')!
    expect(binding.to).toBe(candidate.id + ':sg-cap-' + output.standaloneDrafts![0]!.capabilityId)
    expect(binding.detail).toContain('执行归属仍由主包路由决定')
    const dom = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ selected: binding.from })), { url: 'http://localhost/tacit/workbench?case=case&view=skills' })
    const doc = dom.window.document, release = attachWorkCanvas(doc)
    try {
      doc.querySelector('[data-work-focus]')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
      for (const id of [binding.from, binding.to, candidate.id + ':sg-rule-check-condition', f.knowledge.id, f.source.id])
        expect(doc.querySelector('[data-node="' + id + '"]')?.classList.contains('is-muted')).toBe(false)
      expect(Array.from(doc.querySelectorAll('[data-node]:not(.is-muted)')).some(n => n.getAttribute('data-node')!.startsWith(other.id + ':'))).toBe(false)
      expect(doc.querySelector('[data-node="' + binding.from + '"]')?.textContent).toContain('未晋级')
    } finally { release(); dom.window.close() }
  } finally { f.close() }
})
