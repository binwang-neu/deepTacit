import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TacitStore } from '../src/tacit/store.ts'
import { Investigations } from '../src/tacit/execution/service.ts'
import { searchEvidence, refreshMaterialActivity, collectionReadiness, sourceOrigins, sourceLabel, locationContext } from '../src/tacit/execution/evidence-workspace.ts'
import { PARSER_VERSION } from '../src/tacit/ingest/discovery.ts'
import { startServer } from '../src/tacit/server.ts'
import type { Run } from '../src/tacit/execution/types.ts'
import type { LinkResult } from '../src/tacit/execution/links.ts'

const root = mkdtempSync(join(tmpdir(), 'tacit-evidence-'))
after(() => rmSync(root, { recursive: true, force: true }))
function fixture(name: string) {
  const state = join(root, name), input = join(state, 'input'); mkdirSync(input, { recursive: true })
  writeFileSync(join(input, 'records.txt'), 'S-0077 起草时选择参验人员。\n实施方：已改，尚未业务复测。\n文档：https://synthetic.feishu.cn/wiki/good\n补充文档：https://synthetic.feishu.cn/wiki/gap')
  const store = new TacitStore(join(state, 'tacit.sqlite')), project = 'synthetic'
  const workCase = store.save(project, { action: 'save', key: 'case', caseId: '', expectedRevision: 0, title: '合成材料',
    objective: '核对生产业务材料', scope: '合成生产流程', actor: '测试', note: '合成' }).workCase!
  const calls: string[] = []
  let answer = (url: string): LinkResult => url.endsWith('good') ? { coverage: 'complete', regions: [{ id: 'B1', locator: 'block:B1', text: '正式报告的参验人员规则。' }], method: 'synthetic', warnings: [] }
    : { coverage: 'permission_required', regions: [], method: 'synthetic', warnings: ['合成权限缺口'] }
  const service = new Investigations(store, project, { inputRoot: input, state: join(state, 'execution'),
    linkReader: async url => { calls.push(url); return answer(url) } })
  const request = { key: name, caseId: workCase.id, expectedRevision: 1, directory: input, mode: 'collect', runtime: 'bounded' }
  return { state, input, store, project, service, request, calls, setAnswer: (next: typeof answer) => { answer = next },
    run: async (extra: Record<string, unknown> = {}): Promise<Run> => { const run = service.start({ ...request, ...extra }); await service.idle(); return service.repository.get(project, run.id)! },
    close: async () => { await service.close(); store.close() } }
}
test('evidence search works on collect-only runs, normalizes node identifiers and preserves context', async () => {
  const f = fixture('search')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!
    source.regions[0]!.speaker = '业务专家'; source.regions[0]!.businessTime = '2026-10-20'
    const hits = searchEvidence(run, { q: 'S0077' })
    assert.equal(hits.total, 1); assert.equal(hits.hits[0]!.region.speaker, '业务专家')
    assert.equal(hits.hits[0]!.region.businessTime, '2026-10-20')
    assert.ok(hits.hits[0]!.context.some(r => r.text.includes('实施方')))
    assert.ok(searchEvidence(run, { q: '参验 人员' }).hits.length > 0)
    assert.equal(searchEvidence(run, { kind: 'remote', coverage: 'complete' }).sourceCount, 1)
    assert.equal(run.calls.length, 0)
    source.regions.push({ id: 'other-node', locator: 'other-node', text: 'S00770 是另一个节点。' })
    assert.equal(searchEvidence(run, { q: 'S0077' }).total, 1)
  } finally { await f.close() }
})
test('search excludes historical and sensitive regions by default and paginates without losing evidence locations', async () => {
  const f = fixture('pagination')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!
    source.regions = Array.from({ length: 45 }, (_, index) => ({ id: 'R' + index, locator: '行:' + index, text: '参验人员记录 ' + index }))
    source.regions.push({ id: 'secret', locator: '行:secret', text: '参验人员 password: synthetic-secret' })
    run.sources.push({ ...structuredClone(source), id: 'old-source', historical: true, regions: [{ id: 'old', locator: 'old', text: '参验人员旧版' }] })
    const first = searchEvidence(run, { q: '参验人员' }), second = searchEvidence(run, { q: '参验人员', offset: 20 })
    assert.equal(first.total, 46); assert.equal(first.hits.length, 20); assert.equal(first.nextOffset, 20)
    assert.equal(second.previousOffset, 0); assert.ok(second.hits.every(h => !first.hits.some(a => a.region.id === h.region.id)))
    assert.ok(!JSON.stringify(first).includes('synthetic-secret'))
    assert.equal(searchEvidence(run, { q: '参验人员', history: 'all' }).total, 47)
    assert.throws(() => searchEvidence(run, { offset: -1 }), /./)
  } finally { await f.close() }
})
test('collect-only baselines reuse link snapshots without new network calls or changed access timestamps', async () => {
  const f = fixture('reuse')
  try {
    const first = await f.run(), before = structuredClone(first)
    assert.equal(f.calls.length, 2)
    const next = await f.run({ key: 'reuse-next', parentRunId: first.id })
    assert.equal(f.calls.length, 2); assert.equal(next.calls.length, 0)
    assert.equal(next.reads.filter(r => r.url).length, 2)
    for (const read of next.reads.filter(r => r.url)) {
      assert.equal(read.reusedFromRunId, first.id); assert.equal(read.at, first.reads.find(r => r.url === read.url)!.at)
    }
    assert.equal(collectionReadiness(next).newLinkReads, 0)
    assert.equal(collectionReadiness(next).reusedLinks, 2)
    assert.deepEqual(f.service.repository.get(f.project, first.id), before)
  } finally { await f.close() }
})
test('incomplete refresh reads only the permission gap and keeps old snapshots and attempts', async () => {
  const f = fixture('refresh-gap')
  try {
    const first = await f.run()
    f.setAnswer(() => ({ coverage: 'complete', regions: [{ id: 'B1', locator: 'block:B1', text: '授权后的合成材料正文。' }], method: 'synthetic-authorized', warnings: [] }))
    const next = await f.run({ key: 'gap-next', parentRunId: first.id, refreshLinks: 'incomplete' })
    assert.equal(f.calls.length, 3); assert.ok(f.calls.at(-1)!.endsWith('gap'))
    assert.equal(next.reads.filter(r => r.url && !r.reusedFromRunId).length, 1)
    assert.equal(next.reads.findLast(r => r.url?.endsWith('gap'))!.coverage, 'complete')
    assert.ok(next.sources.some(s => s.coverage === 'permission_required' && s.historical))
    assert.equal(collectionReadiness(next).linksIncomplete, 0)
  } finally { await f.close() }
})
test('failed refresh preserves a readable previous snapshot and records the newest failure', async () => {
  const f = fixture('failed-refresh')
  try {
    const first = await f.run(), old = first.sources.find(s => s.kind === 'remote' && s.coverage === 'complete')!
    f.setAnswer(() => ({ coverage: 'permission_required', regions: [], method: 'synthetic-denied', warnings: ['访问失效'] }))
    const next = await f.run({ key: 'failed-next', parentRunId: first.id, refreshLinks: 'all' })
    const retained = next.sources.find(s => s.id === old.id)!
    assert.equal(retained.supersededBy?.length ?? 0, 0); assert.ok(retained.regions.length > 0)
    assert.equal(next.reads.findLast(r => r.url?.endsWith('good'))!.coverage, 'permission_required')
    assert.ok(f.service.gaps(next).some(g => g.includes('最新读取仍有缺口')))
    assert.deepEqual(f.service.repository.get(f.project, first.id)!.sources.find(s => s.id === old.id), old)
  } finally { await f.close() }
})
test('a partial viewport does not supersede a complete remote snapshot, while a complete new version does', async () => {
  const f = fixture('partial-refresh')
  try {
    const first = await f.run(), old = first.sources.find(s => s.kind === 'remote' && s.coverage === 'complete')!
    f.setAnswer(() => ({ coverage: 'partial', regions: [{ id: 'B1', locator: 'block:B1', text: '只读到一个局部。' }], method: 'synthetic-viewport', warnings: ['局部'] }))
    const partial = await f.run({ key: 'partial-next', parentRunId: first.id, refreshLinks: 'all' })
    assert.equal(partial.sources.find(s => s.id === old.id)!.supersededBy?.length ?? 0, 0)
    f.setAnswer(() => ({ coverage: 'complete', regions: [{ id: 'B1', locator: 'block:B1', text: '完整取得的新版正文。' }], method: 'synthetic-new', warnings: [] }))
    const full = await f.run({ key: 'full-next', parentRunId: partial.id, refreshLinks: 'all' })
    assert.ok(full.sources.find(s => s.id === old.id)!.supersededBy!.length)
    assert.equal(full.sources.find(s => s.id === old.id)!.historical, true)
  } finally { await f.close() }
})
test('cached reads do not consume new link budget and unexecuted refreshes remain explicit gaps', async () => {
  const f = fixture('link-budget')
  try {
    const first = await f.run()
    const next = await f.run({ key: 'budget-next', parentRunId: first.id, refreshLinks: 'all', budget: { maxLinks: 1 } })
    assert.equal(f.calls.length, 3)
    assert.equal(next.reads.filter(r => r.url && !r.reusedFromRunId).length, 1)
    assert.ok(f.service.gaps(next).some(g => g.includes('要求重读')))
  } finally { await f.close() }
})
test('new links receive a fresh read while unchanged links keep their source lineage across changed root files', async () => {
  const f = fixture('new-link')
  try {
    const first = await f.run()
    writeFileSync(join(f.input, 'records.txt'), '新版材料：https://synthetic.feishu.cn/wiki/good\n新文档：https://synthetic.feishu.cn/wiki/new')
    const next = await f.run({ key: 'new-link-next', parentRunId: first.id })
    assert.equal(f.calls.length, 3); assert.ok(f.calls.at(-1)!.endsWith('/new'))
    const currentRoot = next.sources.find(s => s.kind === 'txt' && !s.historical)!
    const retained = next.sources.find(s => s.kind === 'remote' && s.coverage === 'complete')!
    assert.ok(retained.parents.some(p => p.sourceId === currentRoot.id)); assert.equal(retained.historical, false)
  } finally { await f.close() }
})
test('activity propagates to current OCR descendants without reviving superseded parent versions', async () => {
  const f = fixture('activity')
  try {
    const run = await f.run(), original = run.sources.find(s => s.kind === 'txt')!
    run.sources.push({ ...structuredClone(original), id: 'image', parents: [{ sourceId: original.id, locator: 'P1' }], kind: 'png', historical: true })
    refreshMaterialActivity(run); assert.equal(run.sources.find(s => s.id === 'image')!.historical, false)
    original.supersededBy = ['new-source']; refreshMaterialActivity(run)
    assert.equal(run.sources.find(s => s.id === 'image')!.historical, true)
  } finally { await f.close() }
})
test('HTTP evidence browser is local, scoped, paginated and escapes arbitrary query text', async () => {
  const f = fixture('http')
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    const run = await f.run(); await f.service.close()
    server = await startServer(join(f.state, 'tacit.sqlite'), f.project, 0, { execution: { state: join(f.state, 'execution'), inputRoot: f.input } })
    const url = server.url + '/investigation/evidence.json?' + new URLSearchParams({ run: run.id, q: 'S0077' })
    const response = await fetch(url), result = await response.json() as ReturnType<typeof searchEvidence>
    assert.equal(response.status, 200); assert.equal(result.total, 1)
    assert.equal((await fetch(url + '&offset=-1')).status, 400)
    assert.equal((await fetch(server.url + '/investigation/evidence.json?run=foreign&q=参验')).status, 400)
    const page = await (await fetch(server.url + '/investigation?' + new URLSearchParams({ run: run.id, q: '"><script>bad</script>' }))).text()
    assert.match(page, /查看聊天、图片和附件原文/); assert.ok(!page.includes('<script>bad</script>')); assert.match(page, /沿用既有快照/)
    assert.match(page, /补充文件后，重新整理材料/)
    assert.equal(f.calls.length, 2)
  } finally { if (server) await server.close(); f.store.close() }
})
test('equal-relevance results alternate sources and paginate deterministically without losing region order', async () => {
  const f = fixture('diversity')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!
    source.regions = Array.from({ length: 41 }, (_, n) => ({ id: 'R' + n, locator: 'row:' + n, text: '报告 ' + n }))
    run.sources.push({ ...structuredClone(source), id: 'other', regions: [{ id: 'B1', locator: 'block:1', text: '报告 补充来源' }] })
    const pages = [0, 20, 40].flatMap(offset => searchEvidence(run, { q: '报告', offset }).hits)
    assert.equal(new Set(pages.slice(0, 3).map(h => h.sourceId)).size, 3)
    assert.equal(pages[0]!.sourceId, source.id); assert.equal(pages[3]!.sourceId, source.id)
    assert.deepEqual(pages.filter(h => h.sourceId === source.id).map(h => h.region.id), source.regions.map(r => r.id))
    assert.equal(new Set(pages.map(h => h.sourceId + '/' + h.region.id)).size, 43) // includes the remote report
  } finally { await f.close() }
})
test('image origins preserve all recorded chat parents and keep sensitive continuation lines masked', async () => {
  const f = fixture('origins')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!
    source.regions = [{ id: 'P1', locator: 'P1', text: '报告截图', speaker: '业务专家', businessTime: '2026-10-20' },
      { id: 'P2', locator: 'P2', text: '密码：' }, { id: 'P3', locator: 'P3', text: 'synthetic1234' }]
    run.sources.push({ ...structuredClone(source), id: 'image', kind: 'png', title: 'image1.png',
      parents: [{ sourceId: source.id, locator: 'P1' }, { sourceId: source.id, locator: 'P3' }],
      regions: [{ id: 'OCR1', locator: 'region:1', text: '报告截图文字' }] })
    const origins = sourceOrigins(run, 'image')
    assert.equal(origins.length, 2); assert.equal(origins[0]!.region!.speaker, '业务专家')
    assert.match(origins[1]!.region!.text, /已遮蔽/); assert.ok(!JSON.stringify(origins).includes('synthetic1234'))
    assert.match(sourceLabel(run, run.sources.at(-1)!), /records.txt · P1/)
    const hit = searchEvidence(run, { q: '报告', kind: 'image' }).hits[0]!
    assert.equal(hit.region.speaker, undefined); assert.equal(hit.origins[0]!.region!.speaker, '业务专家')
    source.parents = [{ sourceId: 'image', locator: 'region:1' }]
    assert.equal(sourceOrigins(run, 'image').length, 2)
  } finally { await f.close() }
})
test('incremental runs reparse obsolete link caches while preserving the old run and reusing current parser caches', async () => {
  const f = fixture('parser-cache')
  try {
    const first = await f.run(), source = first.sources.find(s => s.kind === 'txt')!
    delete source.parserVersion
    source.links = [{ url: 'https://synthetic.feishu.cn/wiki/good中文尾随', locator: 'L000003' }]
    f.service.repository.save(first)
    const next = await f.run({ key: 'parser-next', parentRunId: first.id })
    const parsed = next.sources.find(s => s.id === source.id)!
    assert.equal(parsed.parserVersion, PARSER_VERSION); assert.equal(parsed.links.length, 2)
    assert.ok(parsed.links.every(l => !l.url.includes('中文尾随')))
    assert.ok(!next.reads.find(r => r.sourceId === source.id && r.method.startsWith('parse:'))!.method.includes('cached'))
    assert.deepEqual(f.service.repository.get(f.project, first.id)!.sources.find(s => s.id === source.id), source)
    const cached = await f.run({ key: 'parser-cached', parentRunId: next.id })
    assert.match(cached.reads.find(r => r.sourceId === source.id && r.method.startsWith('parse:'))!.method, /cached/)
    assert.equal(f.calls.length, 2)
  } finally { await f.close() }
})
test('remote snapshots lose current status when reparsing removes their exact link edge, while old evidence stays intact', async () => {
  const f = fixture('removed-link-edge')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!, remote = run.sources.find(s => s.kind === 'remote' && s.coverage === 'complete')!
    const before = structuredClone(remote.regions)
    refreshMaterialActivity(run); assert.equal(remote.historical, false)
    source.links = source.links.filter(l => !remote.paths.includes(l.url))
    refreshMaterialActivity(run); assert.equal(remote.historical, true)
    assert.deepEqual(remote.regions, before)
    source.links.push({ url: remote.paths[0]!, locator: remote.parents[0]!.locator })
    refreshMaterialActivity(run); assert.equal(remote.historical, false)
  } finally { await f.close() }
})
test('image-only paragraph origins locate neighboring chat without attributing it to OCR or fabricating a text region', async () => {
  const f = fixture('empty-image-paragraph')
  try {
    const run = await f.run(), source = run.sources.find(s => s.kind === 'txt')!
    source.regions = [{ id: 'P0001', locator: 'P0001', text: '请核对中测规则', speaker: '专家甲', businessTime: '2026-10-20' },
      { id: 'P0003', locator: 'P0003', text: '截图见上方，待复测', speaker: '专家乙', businessTime: '2026-10-21' }]
    run.sources.push({ ...structuredClone(source), id: 'image-only', kind: 'png', parents: [{ sourceId: source.id, locator: 'P0002' }], regions: [] })
    const origin = sourceOrigins(run, 'image-only')[0]!
    assert.equal(origin.locator, 'P0002'); assert.equal(origin.region, undefined)
    assert.deepEqual(origin.context.map(r => r.id), ['P0001', 'P0003'])
    assert.deepEqual(origin.context.map(r => r.speaker), ['专家甲', '专家乙'])
    assert.equal(locationContext(source, 'unknown').length, 0)
  } finally { await f.close() }
})
