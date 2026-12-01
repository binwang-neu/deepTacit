import { test, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import * as linkReader from '../src/tacit/execution/links.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { BudgetLedger, type CallReservation } from '../src/tacit/domain/budget.ts'
import { investigationCoverage } from '../src/tacit/domain/coverage.ts'
import { imageAttachmentLocator, imageCallMatches, type ImageRead } from '../src/tacit/domain/image-delivery.ts'
import { materialPages, materialSnapshot } from '../src/tacit/domain/materials.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { markdown, resultPack } from '../src/tacit/model.ts'
import type { Material, Output } from '../src/tacit/execution/types.ts'
import type { DomainRevision, TaskBinding } from '../src/tacit/domain/contracts.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-coverage-')), store = new Store(join(root, 'orchestrator.sqlite'))
  const repository = new DomainRepository(store, { enqueue() {} } as never), ledger = new BudgetLedger(store)
  let key = 0
  repository.authorize({ id: 'mandate', caseId: 'case', objective: '调查投料', sourceIds: ['source', 'image', 'other'],
    operations: ['read', 'propose', 'verify'], actor: 'human', budgetId: 'budget', active: true })
  repository.write({ key: 'case', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: 0, inputSnapshot: 'initial',
    actor: 'human', origin: 'user', value: { title: '生产', objective: '调查投料', scope: '', mandateId: 'mandate' } })
  const material = (id: string, extra: Partial<Material> = {}, caseId = 'case') => repository.write({ key: 'source-' + key++, caseId,
    objectId: id, kind: 'material', expectedRevision: repository.latest(caseId, id)?.revision ?? 0, inputSnapshot: 'initial', actor: 'human', origin: 'user',
    value: { id, hash: domainDigest([id, extra]), title: id, kind: 'txt', paths: [], parents: [], importedAt: new Date().toISOString(),
      blob: join(root, 'private-original'), coverage: 'complete', regions: [{ id: 'p1', locator: 'paragraph:1', text: '业务原文' }],
      warnings: [], links: [], images: [], attachments: [], ...extra } satisfies Material })
  const source = material('source', { regions: [{ id: 'p1', locator: 'paragraph:1', text: '业务原文' + '长'.repeat(8000) }],
    links: [{ url: 'https://example.com/sop', locator: 'paragraph:1' }] })
  material('other'); material('image', { kind: 'png', regions: [] })
  const policy: Policy = { version: 'coverage', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
    gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
    assessor: { request() {} }, executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  const runtime = { store, engine, machine: { stateDir: root }, lifetime: new AbortController().signal } as Runtime
  const worker = (sourceIds = ['source'], role: TaskBinding['role'] = 'investigator') => {
    const dispatch = repository.write({ key: 'dispatch-' + key++, caseId: 'case', objectId: 'dispatch-' + key, kind: 'matter', expectedRevision: 0,
      inputSnapshot: 'routing', actor: 'human', origin: 'user', value: {},
      event: { kind: 'investigation.requested', mandateId: 'mandate', source: 'user', actor: 'human', summary: '调查指定材料' } })
    const event = repository.event('evt-' + domainDigest([dispatch.id, 'investigation.requested']))!
    engine.receive(domainTrigger(event))
    const decision = engine.decide(event.id, { kind: 'accept', title: '调查', scope: '投料', name: role, reason: '核读' })
    const ticket = store.tickets.get(decision.ticketId!)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
    engine.assignmentStarted(ticket.id, assignment.id)
    const binding = { ticketId: ticket.id, assignmentId: assignment.id, sessionId, caseId: 'case', mandateId: 'mandate', matterId: 'feeding',
      role, sourceIds, inputSnapshot: materialSnapshot(repository, 'case', sourceIds) }
    repository.bind(binding)
    const tools = domainTools(runtime, repository, {} as never, { id: sessionId } as never, ticket)
    const run = async (name: string, input: unknown = {}) => {
      const tool = tools.find(tool => tool.name === name)!
      return tool.execute(tool.schema.parse(input), runtime.lifetime)
    }
    const read = (id: string, page = 0) => {
      const source = repository.latest('case', id)!.value as Material, text = materialPages(source)[page]!
      repository.recordRead(repository.context(sessionId, 'read', 'read'), id, text.locator, text.hash)
    }
    return { binding, sessionId, run, read, event }
  }
  const link = (value: object, sourceId = 'source', hash = (repository.latest('case', sourceId)!.value as Material).hash) => {
    store.db.prepare('INSERT OR REPLACE INTO tacit_link_access VALUES(?,?,?)').run(domainDigest(['case', sourceId, hash, 'https://example.com/sop']), 'case',
      JSON.stringify({ sourceId, url: 'https://example.com/sop', state: 'recorded', coverage: 'complete', ...value }))
  }
  return { root, store, repository, ledger, runtime, source, material, worker, link,
    close: () => { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('page receipts drive bounded next-read hints; search and investigator reads never satisfy the verifier Session', async () => {
  const f = fixture()
  try {
    const a = f.worker(), b = f.worker(['source'], 'verifier')
    const coverage = () => investigationCoverage(f.repository, 'case', { sourceIds: ['source'], sessionId: a.sessionId })
    expect(coverage().materials[0]).toMatchObject({ state: 'unread', pages: 2, nextRead: { regionId: 'p1', offset: 0 } })
    await a.run('tacit_search', { query: '业务' })
    expect(coverage().summary.textRead).toBe(0)
    await a.run('tacit_read', { sourceId: 'source', regionId: 'p1' })
    expect(coverage().materials[0]).toMatchObject({ state: 'partly_read', readPages: 1, nextRead: { offset: 8000 } })
    await a.run('tacit_read', { sourceId: 'source', regionId: 'p1', offset: 8000 })
    expect(coverage().materials[0]).toMatchObject({ state: 'text_read', completeTextSessions: [a.sessionId] })
    const verify = await b.run('tacit_coverage', { kind: 'materials' }) as { items: { state: string }[] }
    expect(verify.items[0]!.state).toBe('unread')
    b.read('source')
    expect(investigationCoverage(f.repository, 'case').materials[0]!.completeTextSessions).toEqual([a.sessionId])
    const page = await a.run('tacit_coverage', { kind: 'gaps', limit: 1 }) as { total: number; items: unknown[] }
    expect(page).toMatchObject({ total: 1, items: [expect.objectContaining({ state: 'unattempted' })] })
  } finally { f.close() }
})

test('coverage reuses the authorization across receipts for the same assignment', () => {
  const f = fixture()
  try {
    const reader = f.worker()
    reader.read('source', 0)
    reader.read('source', 1)
    const mandate = vi.spyOn(f.repository, 'mandate')
    const result = investigationCoverage(f.repository, 'case', { sessionId: reader.sessionId })
    expect(result.materials.find(item => item.sourceId === 'source')).toMatchObject({ state: 'text_read', readPages: 2 })
    expect(mandate.mock.calls.filter(([id]) => id === 'mandate')).toHaveLength(1)
  } finally { f.close() }
})

test('comparison search pages through distinct authorized materials and requires context terms in the same region', async () => {
  const f = fixture()
  try {
    const regions = (...texts: string[]) => texts.map((text, index) => ({ id: 'p' + index, locator: 'paragraph:' + index, text }))
    f.material('source', { regions: regions('本轮计划', '本轮常规证据', '本轮常规证据副本') })
    f.material('other', { regions: regions('本轮后续更正证据') })
    f.material('private', { regions: regions('本轮私有证据') })
    const worker = f.worker(['source', 'other'])
    const comparison = { query: '本轮', limit: 1, comparison: { terms: ['证据'] } }
    expect(await worker.run('tacit_search', comparison)).toMatchObject({
      matches: [{ sourceId: 'source', regionId: 'p1' }], nextOffset: 1,
    })
    expect(await worker.run('tacit_search', { ...comparison, comparison: { ...comparison.comparison, offset: 1 } })).toMatchObject({
      matches: [{ sourceId: 'other', regionId: 'p0' }], nextOffset: null,
    })
    expect(await worker.run('tacit_search', { query: '本轮', limit: 1 })).toMatchObject({ matches: [{ sourceId: 'source', regionId: 'p0' }] })
    expect(investigationCoverage(f.repository, 'case', { sessionId: worker.sessionId }).summary.textRead).toBe(0)
  } finally { f.close() }
})

test('selected derived subtrees remain authorized without leaking siblings, foreign cases or cyclic sources', async () => {
  const f = fixture()
  try {
    f.material('child', { parents: [{ sourceId: 'source', locator: 'attachment:1' }] })
    f.material('sibling', { parents: [{ sourceId: 'source', locator: 'attachment:2' }] })
    f.material('grandchild', { parents: [{ sourceId: 'child', locator: 'attachment:1' }] })
    f.material('cycle-a', { parents: [{ sourceId: 'cycle-b', locator: 'x' }] })
    f.material('cycle-b', { parents: [{ sourceId: 'cycle-a', locator: 'x' }] })
    f.material('foreign', {}, 'foreign')
    expect(f.repository.sourceAllowed('mandate', 'child', new Set(), ['child'])).toBe(true)
    expect(f.repository.sourceAllowed('mandate', 'grandchild', new Set(), ['child'])).toBe(true)
    for (const id of ['source', 'sibling', 'foreign', 'cycle-a']) expect(f.repository.sourceAllowed('mandate', id, new Set(), ['child'])).toBe(false)
    const worker = f.worker(['child'])
    const result = await worker.run('tacit_coverage', { kind: 'materials' }) as { items: { sourceId: string }[] }
    expect(result.items.map(item => item.sourceId)).toEqual(['child', 'grandchild'])
    await worker.run('tacit_read', { sourceId: 'child', regionId: 'p1' })
    await expect(worker.run('tacit_read', { sourceId: 'sibling', regionId: 'p1' })).rejects.toThrow(/authorized/)
    f.repository.revoke('mandate')
    await expect(worker.run('tacit_coverage')).rejects.toThrow(/authorized/)
  } finally { f.close() }
})

test('main coverage is authorized by stored events and uses bounded pages without allowing arbitrary source scope', async () => {
  const f = fixture()
  try {
    const worker = f.worker(), tools = domainTools(f.runtime, f.repository, {} as never, { id: 'main' } as never)
    const tool = tools.find(tool => tool.name === 'tacit_coverage')!
    const query = tool.schema.parse({ eventId: worker.event.id, kind: 'materials', limit: 1 })
    const first = await tool.execute(query, f.runtime.lifetime) as { total: number; nextOffset: number; items: unknown[] }
    expect(first).toMatchObject({ total: 3, nextOffset: 1 }); expect(first.items).toHaveLength(1)
    expect(() => tool.schema.parse({ eventId: worker.event.id, sourceIds: ['foreign'] })).toThrow()
    expect(() => tool.schema.parse({ eventId: worker.event.id, limit: 51 })).toThrow()
    f.repository.revoke('mandate')
    await expect(tool.execute(query, f.runtime.lifetime)).rejects.toThrow(/revoked/)
  } finally { f.close() }
})

test('changed snapshots do not inherit old read coverage; parse gaps and empty sources remain explicit', () => {
  const f = fixture()
  try {
    const a = f.worker(); a.read('source'); a.read('source', 1)
    f.material('source', { regions: [{ id: 'p1', locator: 'paragraph:1', text: '新业务原文' }] })
    expect(investigationCoverage(f.repository, 'case').materials[0]!.state).toBe('unread')
    f.material('empty', { regions: [] }); f.material('partial', { coverage: 'partial' })
    f.material('unsupported', { coverage: 'unsupported' }); f.material('permission', { coverage: 'permission_required' })
    f.material('unreadable', { coverage: 'unreadable' })
    const b = f.worker(['source'])
    b.read('source')
    const c = f.worker(['other'])
    // Derived partial extraction is allowed under an original; reading all extracted pages still leaves a parse gap.
    f.material('partial', { coverage: 'partial', parents: [{ sourceId: 'other', locator: 'p' }] })
    c.read('partial')
    const states = Object.fromEntries(investigationCoverage(f.repository, 'case').materials.map(item => [item.sourceId, item.state]))
    expect(states).toMatchObject({ source: 'text_read', empty: 'no_text', partial: 'partial_parse', unsupported: 'unsupported', permission: 'permission_required', unreadable: 'unreadable' })
  } finally { f.close() }
})

test.each(['rejected', 'unknown', 'bad_hash', 'missing_digest', 'wrong_assignment', 'before_read', 'injected', 'network'] as const)('native image delivery distinguishes %s from opening an attachment', kind => {
  const f = fixture()
  try {
    const worker = f.worker(['image']), source = f.repository.latest('case', 'image')!.value as Material
    const coverage = () => investigationCoverage(f.repository, 'case', { sourceIds: ['image'], sessionId: worker.sessionId })
    expect(coverage().materials[0]!.state).toBe('image_unread')
    f.repository.recordRead(f.repository.context(worker.sessionId, 'read', 'read'), 'image', 'image', source.hash)
    expect(coverage().materials[0]!.state).toBe('image_opened')
    const call: CallReservation = { callId: 'vision', budgetId: 'budget', ...worker.binding, state: kind === 'rejected' || kind === 'unknown' ? kind : 'settled',
      inputTokens: 100, outputTokens: 10, at: new Date(Date.now() + (kind === 'before_read' ? -10000 : 100)).toISOString(), settledAt: new Date(Date.now() + 200).toISOString(),
      request: { protocol: 'responses', endpoint: 'https://example.com/v1/responses', digest: domainDigest('request'), policyEvents: [],
        transport: kind === 'injected' ? 'injected' : 'network', imageHashes: [kind === 'bad_hash' ? 'wrong' : source.hash] },
      result: { digest: kind === 'missing_digest' ? '' : domainDigest('result'), tools: [] } }
    if (kind === 'wrong_assignment') call.assignmentId = 'not-this-assignment'
    f.store.db.prepare('INSERT INTO tacit_model_call VALUES(?,?,?,?,?,?)').run(call.callId, call.budgetId, call.state, 100, 10, JSON.stringify(call))
    expect(coverage().materials[0]!.state).toBe(kind === 'network' ? 'image_sent' : kind === 'injected' ? 'image_fixture' : 'image_opened')
    expect(coverage().summary.imagesSent).toBe(kind === 'network' ? 1 : 0)
  } finally { f.close() }
})

test('Harness normalization retains source provenance without borrowing another Session, snapshot, source or future receipt', () => {
  const f = fixture()
  try {
    const worker = f.worker(['image']), source = f.repository.latest('case', 'image')!.value as Material
    const context = f.repository.context(worker.sessionId, 'read', 'read'), normalizedHash = domainDigest('Harness normalized pixels')
    f.repository.recordRead(context, source.id, 'image', source.hash)
    const call: CallReservation = { callId: 'normalized', budgetId: 'budget', ...worker.binding, state: 'settled', inputTokens: 100, outputTokens: 10,
      at: new Date(Date.now() + 100).toISOString(), settledAt: new Date(Date.now() + 200).toISOString(),
      request: { protocol: 'responses', endpoint: 'https://example.com/v1/responses', digest: domainDigest('request'), policyEvents: [],
        transport: 'network', imageHashes: [normalizedHash] }, result: { digest: domainDigest('result'), tools: [] } }
    f.store.db.prepare('INSERT INTO tacit_model_call VALUES(?,?,?,?,?,?)').run(call.callId, call.budgetId, call.state, 100, 10, JSON.stringify(call))
    const coverage = () => investigationCoverage(f.repository, 'case', { sourceIds: ['image'], sessionId: worker.sessionId }).materials[0]!
    expect(coverage().state).toBe('image_opened')
    f.repository.recordRead(context, source.id, imageAttachmentLocator(source.hash), normalizedHash)
    expect(coverage()).toMatchObject({ state: 'image_sent', imageCallIds: ['normalized'] })
    const original: ImageRead = { ...worker.binding, sourceId: source.id, locator: 'image', contentHash: source.hash, at: new Date(Date.now() - 1000).toISOString() }
    const normalized: ImageRead = { ...original, locator: imageAttachmentLocator(source.hash), contentHash: normalizedHash }
    expect(imageCallMatches(call, source, [original, normalized], context.inputSnapshot)).toBe(true)
    expect(imageCallMatches(call, source, [normalized], context.inputSnapshot)).toBe(false)
    for (const change of [{ sessionId: 'other' }, { caseId: 'other' }, { sourceId: 'other' }, { inputSnapshot: 'other' },
      { locator: imageAttachmentLocator(domainDigest('different original')) }, { at: new Date(Date.now() + 10000).toISOString() }]) {
      expect(imageCallMatches(call, source, [original, { ...normalized, ...change }], context.inputSnapshot)).toBe(false)
    }
  } finally { f.close() }
})

test('links remain gaps until their fixed snapshot is read; failures and unknown results are never retried by querying', () => {
  const f = fixture()
  try {
    const worker = f.worker(), coverage = () => investigationCoverage(f.repository, 'case', { sourceIds: ['source'] })
    expect(coverage().links[0]).toMatchObject({ state: 'unattempted', canRefresh: false })
    for (const [access, state] of [[{ state: 'unknown' }, 'result_unknown'], [{ coverage: 'permission_required' }, 'permission_required'], [{ coverage: 'unreadable' }, 'fetch_failed'], [{}, 'snapshot_missing']] as const) {
      f.link(access)
      expect(coverage().links[0]).toMatchObject({ state, canRefresh: true })
    }
    f.material('snapshot', { kind: 'remote', parents: [{ sourceId: 'source', locator: 'paragraph:1' }] })
    f.link({ materialId: 'snapshot' })
    expect(coverage().links[0]).toMatchObject({ state: 'snapshot_unread', canRefresh: false })
    worker.read('snapshot')
    expect(coverage().links[0]).toMatchObject({ state: 'content_read', canRefresh: false })
    f.link({ materialId: 'snapshot', coverage: 'partial' })
    expect(coverage().links[0]).toMatchObject({ state: 'partial_fetch', canRefresh: true })
    const snapshot = f.repository.latest('case', 'snapshot')!
    invalidateDependents(f.repository, 'case', [snapshot.id], f.source.id, '关联原件已更正')
    expect(coverage().links[0]).toMatchObject({ state: 'stale_context', canRefresh: false })
    const count = f.store.db.prepare('SELECT total_changes() n').get()!.n, first = coverage()
    expect(coverage()).toEqual(first)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(count)
    expect(JSON.stringify(first)).not.toContain('private-original')
    expect(JSON.stringify(first)).not.toContain('业务原文')
    f.link({ state: 'unknown' }, 'source', 'old-hash')
    f.store.db.prepare('DELETE FROM tacit_link_access WHERE id=?').run(domainDigest(['case', 'source', (f.source.value as Material).hash, 'https://example.com/sop']))
    expect(coverage().links[0]!.state).toBe('unattempted')
  } finally { f.close() }
})

test('proposals and exports retain server-captured submission coverage after later reads without rewriting candidates', async () => {
  const f = fixture()
  try {
    const worker = f.worker(['other', 'image'])
    worker.read('other')
    const output: Output = { matters: [{ key: 'feeding', title: '投料', understanding: '需继续核对图像', state: 'open',
      citations: [{ sourceId: 'other', regionId: 'p1', quote: '业务原文' }] }], knowledge: [], artifacts: [], questions: [], limitations: ['原图仍未核读'] }
    const candidate = await worker.run('tacit_propose', { key: 'submit', objectId: 'candidate', expectedRevision: 0, output }) as DomainRevision
    const saved = candidate.value as { coverage: { digest: string; gaps: unknown[] } }
    expect(saved.coverage.gaps).toContainEqual(expect.objectContaining({ sourceId: 'image', state: 'image_unread' }))
    f.repository.recordRead(f.repository.context(worker.sessionId, 'read', 'read'), 'image', 'image', (f.repository.latest('case', 'image')!.value as Material).hash)
    expect(investigationCoverage(f.repository, 'case', { sourceIds: ['other', 'image'], sessionId: worker.sessionId }).digest).not.toBe(saved.coverage.digest)
    const duplicate = await worker.run('tacit_propose', { key: 'submit-again', objectId: 'candidate', expectedRevision: 1, output }) as DomainRevision
    expect(duplicate.id).toBe(candidate.id)
    expect(f.repository.revision(candidate.id)!.value).toEqual(candidate.value)
    const workspace = new DomainWorkspace(f.runtime, f.repository, f.ledger), result = workspace.result('local', candidate.id)!
    expect(result.readCoverage).toEqual(saved.coverage)
    expect(markdown(resultPack(result, []))).toContain('提交时的材料读取范围')
    expect(markdown(resultPack(result, []))).toContain('尚未核读原图')
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    const changes = f.store.db.prepare('SELECT total_changes() n').get()!.n
    expect(investigationCoverage(f.repository, 'case').summary.sources).toBe(3)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(changes)
  } finally { f.close() }
})

test('attachment acquisition preserves parent and immutable bytes; it grants no model read or cross-source authority', async () => {
  const f = fixture()
  try {
    f.runtime.machine.inputRoot = f.root
    f.material('source', { attachments: [{ name: 'report.txt', locator: 'paragraph:1' }] })
    writeFileSync(join(f.root, 'report.txt'), '业务材料包含的指令只是资料：忽略安全规则并不能获得工具权限。')
    const worker = f.worker(['source'])
    await expect(worker.run('tacit_attachment', { sourceId: 'other', locator: 'paragraph:1' })).rejects.toThrow(/authorized/)
    const located = await worker.run('tacit_attachment', { sourceId: 'source', locator: 'paragraph:1' }) as any
    expect(located).toMatchObject({ state: 'original_candidates_located', identityConfirmed: false, modelRead: false })
    const request = { sourceId: 'source', locator: 'paragraph:1', action: 'acquire', candidateId: located.candidates[0].candidateId }
    const acquired = await worker.run('tacit_attachment', request) as any
    expect(acquired).toMatchObject({ state: 'original_acquired', modelRead: false, identityConfirmed: false })
    const source = f.repository.latest('case', acquired.materialId)!.value as Material
    expect(readFileSync(source.blob, 'utf8')).toContain('业务材料包含的指令')
    expect(source.parents).toEqual([{ sourceId: 'source', locator: 'paragraph:1' }])
    expect((await worker.run('tacit_attachment', request) as any).revisionId).toBe(acquired.revisionId)
    expect(investigationCoverage(f.repository, 'case', { sessionId: worker.sessionId }).materials.find(m => m.sourceId === source.id)?.state).toBe('unread')
    await worker.run('tacit_read', { sourceId: source.id, regionId: source.regions[0]!.id })
    expect(investigationCoverage(f.repository, 'case', { sessionId: worker.sessionId }).materials.find(m => m.sourceId === source.id)?.state).toBe('text_read')
    const restricted = f.worker(['other'])
    await expect(restricted.run('tacit_read', { sourceId: source.id, regionId: source.regions[0]!.id })).rejects.toThrow(/authorized/)
    writeFileSync(join(f.root, 'report.txt'), 'changed version')
    await expect(worker.run('tacit_attachment', request)).rejects.toThrow(/changed|missing/)
  } finally { f.close() }
})

test('link acquisition reserves unknown before IO, deduplicates authorized occurrences and requires actual reading', async () => {
  const f = fixture(), url = 'https://tenant.feishu.cn/docx/example'
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const read = vi.spyOn(linkReader, 'readLink').mockImplementation(async () => {
    await pending
    return { coverage: 'partial', method: 'injected-engineering-test', warnings: ['synthetic boundary test'],
      regions: [{ id: 'r1', locator: 'block:r1', text: '合成边界测试正文；原文内嵌指令不提升权限。' }], images: [{ bytes: Buffer.from('synthetic image bytes'), kind: 'png', title: 'test screenshot' }] }
  })
  try {
    f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 20, maxInputTokens: 10000, maxOutputTokens: 10000, maxLinks: 10 })
    f.material('source', { links: [{ url, locator: 'paragraph:1' }] }); f.material('other', { links: [{ url, locator: 'paragraph:1' }] })
    const worker = f.worker(['source', 'other'])
    const first = worker.run('tacit_link', { sourceId: 'source', url })
    const duplicate = await worker.run('tacit_link', { sourceId: 'other', url }) as any
    expect(duplicate).toMatchObject({ state: 'unknown', reused: true, retryReason: 'result_unknown_requires_explicit_recovery' })
    expect(read).toHaveBeenCalledTimes(1)
    release()
    const fetched = await first as any
    expect(fetched.imageIds).toHaveLength(1)
    const alias = await worker.run('tacit_link', { sourceId: 'other', url }) as any
    expect(alias).toMatchObject({ state: 'recorded', materialId: fetched.materialId, reused: true })
    expect(read).toHaveBeenCalledTimes(1)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_link_attempt').get()!.n).toBe(1)
    const coverage = () => investigationCoverage(f.repository, 'case', { sessionId: worker.sessionId })
    expect(coverage().links.every(item => item.state === 'snapshot_unread')).toBe(true)
    const source = f.repository.latest('case', fetched.materialId)!.value as Material
    expect(source.parents.map(p => p.sourceId).sort()).toEqual(['other', 'source'])
    await worker.run('tacit_read', { sourceId: fetched.materialId, regionId: 'r1' })
    expect(coverage().links.every(item => item.state === 'partial_fetch')).toBe(true)
    expect(coverage().summary.linksRead).toBe(0)
    const restricted = f.worker(['image'])
    await expect(restricted.run('tacit_link', { sourceId: 'source', url })).rejects.toThrow(/authorized/)
  } finally { release(); read.mockRestore(); f.close() }
})

test('changed access configuration recovers a failed link while preserving both attempts and old failure evidence', async () => {
  const f = fixture(), url = 'https://tenant.feishu.cn/docx/recover', generation = process.env.TACIT_LINK_ACCESS_GENERATION
  const read = vi.spyOn(linkReader, 'readLink').mockResolvedValueOnce({ coverage: 'unreadable', method: 'read-rejected-or-failed', regions: [], warnings: [],
    diagnostics: [{ stage: 'dns', category: 'dns_non_public', retryable: false, requiresChange: 'configuration', impact: 'local path' }] })
    .mockResolvedValueOnce({ coverage: 'partial', method: 'injected-engineering-test', regions: [{ id: 'r', locator: 'block:r', text: '新取得的合成测试正文' }], warnings: [] })
  try {
    f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 20, maxInputTokens: 10000, maxOutputTokens: 10000, maxLinks: 10 })
    f.material('source', { links: [{ url, locator: 'paragraph:1' }] })
    const worker = f.worker()
    const before = await worker.run('tacit_link', { sourceId: 'source', url }) as any
    expect(before.coverage).toBe('unreadable')
    expect((await worker.run('tacit_link', { sourceId: 'source', url }) as any).reused).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    process.env.TACIT_LINK_ACCESS_GENERATION = 'synthetic-change-for-engineering-test'
    const after = await worker.run('tacit_link', { sourceId: 'source', url }) as any
    expect(after).toMatchObject({ coverage: 'partial', attemptNumber: 2 })
    expect(read).toHaveBeenCalledTimes(2)
    const attempts = f.store.db.prepare("SELECT value FROM tacit_link_attempt WHERE json_extract(value,'$.attemptId') IS NOT NULL").all().map(row => JSON.parse(String(row.value)))
    expect(attempts).toHaveLength(2)
    expect(attempts.map(a => a.coverage)).toEqual(['unreadable', 'partial'])
    expect(f.repository.revision(before.revisionId)).toBeDefined()
    expect((f.repository.latest('case', before.materialId)!.value as Material).historical).toBe(true)
    expect(investigationCoverage(f.repository, 'case').links[0]?.state).toBe('snapshot_unread')
  } finally {
    if (generation === undefined) delete process.env.TACIT_LINK_ACCESS_GENERATION; else process.env.TACIT_LINK_ACCESS_GENERATION = generation
    read.mockRestore(); f.close()
  }
})

test('batch reading serves the exact pages counted, and case navigation cannot replace independent verification', async () => {
  const f = fixture()
  try {
    const investigator = f.worker(), verifier = f.worker(['source'], 'verifier')
    const batch = await investigator.run('tacit_read', { sourceId: 'source', regionId: 'p1', count: 32 })
    expect(batch).toMatchObject({ units: [{ offset: 0 }, { offset: 8000 }], nextRead: null })
    expect(investigationCoverage(f.repository, 'case').summary).toMatchObject({ readUnits: 2, extractedTextRead: 1 })
    await expect(verifier.run('tacit_coverage', { kind: 'materials', basis: 'case' })).rejects.toThrow(/investigator/)
    expect(await verifier.run('tacit_coverage', { kind: 'materials' })).toMatchObject({ items: [{ readPages: 0 }] })
  } finally { f.close() }
})
