import { expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { ARCHIVE_CONTENT_DISCOVERED, caseImpact, invalidateDependents, revisionChanges, revisionDependencies, traceImpact } from '../src/tacit/domain/impact.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { publication } from '../src/tacit/domain/publication.ts'
import { markdown, resultPack } from '../src/tacit/model.ts'
import type { DomainRevision, ObjectKind } from '../src/tacit/domain/contracts.ts'
import type { Finding, Material, Output } from '../src/tacit/execution/types.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-impact-')), store = new Store(join(root, 'orchestrator.sqlite'))
  const repository = new DomainRepository(store, { enqueue() {} } as never), ledger = new BudgetLedger(store)
  const runtime = { store, machine: { stateDir: root } } as Runtime
  const commands = new DomainCommands(runtime, repository, ledger, root), workspace = new DomainWorkspace(runtime, repository, ledger)
  let n = 0
  const write = (objectId: string, kind: ObjectKind, value: unknown, inputSnapshot = 'snapshot', caseId = 'case') => repository.write({
    key: 'test-' + n++, caseId, objectId, kind, expectedRevision: repository.latest(caseId, objectId)?.revision ?? 0,
    inputSnapshot, actor: 'investigator', origin: 'agent', value })
  repository.authorize({ id: 'mandate', caseId: 'case', objective: '调查投料', sourceIds: ['source', 'independent'],
    operations: ['read', 'propose', 'verify'], actor: 'human', budgetId: 'budget', active: true })
  const initial = repository.write({ key: 'case', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: 0, inputSnapshot: 'snapshot',
    actor: 'human', origin: 'user', value: { title: '生产', objective: '调查投料', scope: 'IC', mandateId: 'mandate' },
    event: { kind: 'investigation.requested', mandateId: 'mandate', source: 'user', actor: 'human', summary: '调查投料' } })
  const material = (id: string, parents: string[] = [], extra: Partial<Material> = {}) => write(id, 'material', {
    id, hash: domainDigest(id), title: id, kind: 'txt', paths: [], parents: parents.map(sourceId => ({ sourceId, locator: 'attachment:1' })),
    importedAt: initial.at, blob: join(root, 'not-read'), coverage: 'complete', regions: [{ id: 'p1', locator: 'paragraph:1', text: '业务原文' }],
    warnings: [], links: [], images: [], attachments: [], ...extra,
  } satisfies Material)
  const source = material('source'), independent = material('independent')
  const scope = { process: '生产', product: 'IC', stage: '投料', batch: '', sopVersion: '', node: '' }
  const cite = (sourceId: string) => ({ sourceId, regionId: 'p1', quote: '业务原文' })
  const finding = (key: string, sourceId: string, extra: Partial<Finding> = {}): Finding => ({ key, title: key, statement: '按受控流程审批', kind: 'rule', scope,
    citations: [cite(sourceId)], counterEvidence: [], uncertainty: '待核验', relation: 'new', relatedKey: '', verification: 'candidate', ...extra })
  const candidate = (id: string, components: DomainRevision[], matterId = 'feeding', sourceIds = ['source']) => {
    const output: Output = { matters: [], knowledge: components.filter(item => item.kind === 'knowledge').map(item => item.value as Finding),
      artifacts: components.filter(item => item.kind === 'artifact').map(item => item.value as Output['artifacts'][number]),
      questions: components.filter(item => item.kind === 'question').map(item => item.value as Output['questions'][number]), limitations: ['固定证据测试'] }
    return write(id, 'candidate', { matterId, inputSourceIds: sourceIds, componentRevisionIds: components.map(item => item.id), output }, materialSnapshot(repository, 'case', sourceIds))
  }
  return { root, store, repository, ledger, runtime, commands, workspace, write, material, finding, candidate, source, independent, cite,
    close: () => { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('exact source → derived image → observation → knowledge support → draft → publication paths propagate, unrelated matters remain unchanged', () => {
  const f = fixture()
  try {
    const image = f.material('image', ['source']), observation = f.material('observation', ['image'], { kind: 'vision' })
    const base = f.write('base', 'knowledge', f.finding('approval', 'observation'))
    const first = f.candidate('candidate-1', [base])
    const support = f.write('support', 'knowledge', f.finding('controlled-approval', 'independent', { relation: 'supports', relatedKey: 'approval' }))
    const artifact = f.write('draft', 'artifact', { key: 'sop', title: '审批SOP草案', kind: 'sop_revision', content: '审批流程', findingKeys: ['controlled-approval'],
      citations: [f.cite('independent')], status: 'draft', execution: 'not_run' })
    const second = f.candidate('candidate-2', [support, artifact])
    const verification = f.write('verification-' + second.id, 'verification', { candidateRevisionId: second.id, verdict: 'supported' })
    const published = f.write('published', 'publication', { candidateRevisionId: second.id, verificationRevisionId: verification.id })
    const review = f.write('expert-review', 'review', { candidateRevisionId: second.id, expertConfirmation: true })
    const unrelatedKnowledge = f.write('unrelated', 'knowledge', f.finding('unrelated', 'independent', { relation: 'supports', relatedKey: 'approval' }))
    const unrelated = f.candidate('candidate-sales', [unrelatedKnowledge], 'sales', ['independent'])
    const cause = f.write('material-change', 'case', { reason: '新工艺单' })
    const before = f.repository.revisions('case').length
    const result = invalidateDependents(f.repository, 'case', [f.source.id], cause.id, '工艺单更新')
    const path = result.find(item => item.revisionId === artifact.id)!.path
    expect(path).toEqual([f.source.id, image.id, observation.id, base.id, support.id, artifact.id])
    for (const revision of [base, first, support, artifact, second, verification, published, review]) expect(result.some(item => item.revisionId === revision.id)).toBe(true)
    expect(result.some(item => item.revisionId === unrelated.id || item.revisionId === unrelatedKnowledge.id)).toBe(false)
    expect(revisionChanges(f.repository, 'case', artifact.id)[0]!.path).toEqual(path)
    expect(caseImpact(f.repository, 'case').objects.find(item => item.revisionId === artifact.id)).toMatchObject({ matterId: 'feeding', matterIds: ['feeding'] })
    const count = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_invalidation').get()!.n
    invalidateDependents(f.repository, 'case', [f.source.id], cause.id, '工艺单更新')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_invalidation').get()!.n).toBe(count)
    expect(f.repository.revisions('case')).toHaveLength(before)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(1)
    expect((f.repository.revision(review.id)!.value as { expertConfirmation: boolean }).expertConfirmation).toBe(true)
  } finally { f.close() }
})

test('support references never cross different product scopes even when keys and matter IDs match', () => {
  const f = fixture()
  try {
    const base = f.write('base', 'knowledge', f.finding('approval', 'source'))
    f.candidate('candidate-1', [base])
    const value = f.finding('derived', 'independent', { relation: 'supports', relatedKey: 'approval' })
    const otherScope = f.write('other-product', 'knowledge', { ...value, scope: { ...value.scope, product: 'Other IC' } })
    const other = f.candidate('candidate-other', [otherScope])
    const cause = f.write('change', 'case', {})
    invalidateDependents(f.repository, 'case', [base.id], cause.id, '更正同编号规则')
    expect(revisionChanges(f.repository, 'case', other.id)).toEqual([])
  } finally { f.close() }
})

test('a Feishu history refresh keeps fixed message attachments current while direct index citations and real message edits still invalidate', () => {
  const f = fixture()
  try {
    const remote = { version: 1 as const, provider: 'feishu' as const, chatId: 'oc_group', messageId: 'om_message' }
    const indexDetails = { remote, paths: ['feishu-chat://oc_group'], kind: 'json' }
    const index = f.material('old-index', [], indexDetails)
    const message = (indexId: string, extra: Partial<Material> = {}) => f.material('message', [], { remote,
      paths: ['feishu://oc_group/om_message'], kind: 'json', parents: [{ sourceId: indexId, locator: 'message:om_message' }], ...extra })
    const original = message(index.objectId)
    const attachment = f.material('attachment', ['message'], { kind: 'docx' })
    const indexFinding = f.write('index-finding', 'knowledge', f.finding('index-finding', index.objectId))
    const first = f.write('original-attachment-rule', 'knowledge', f.finding('original-attachment-rule', attachment.objectId))
    const replacement = f.material('new-index', [], indexDetails)
    f.material(index.objectId, [], { ...indexDetails, historical: true, supersededBy: [replacement.objectId] })
    message(replacement.objectId)
    const refresh = f.write('refresh', 'case', {})
    // Old installations persisted transitive invalidations. Reproject the root through the current graph.
    f.store.db.prepare('INSERT INTO tacit_invalidation VALUES(?,?,?)').run(attachment.id, refresh.id,
      JSON.stringify({ rootRevisionId: index.id, reason: '引用原件已有新内容', path: [index.id, original.id, attachment.id] }))
    const report = f.write('attachment-report', 'artifact', { key: 'report', citations: [f.cite(attachment.objectId)] })
    const submitted = f.candidate('attachment-revalidation', [report], 'feeding', [attachment.objectId])
    expect(revisionDependencies(f.repository.revisions('case'))).toContainEqual({
      revisionId: original.id, dependsOn: index.id, relation: 'derived_source', propagates: false,
    })
    for (const item of [attachment, first, report, submitted]) expect(revisionChanges(f.repository, 'case', item.id)).toEqual([])
    expect(revisionChanges(f.repository, 'case', indexFinding.id)).not.toEqual([])
    message(replacement.objectId, { regions: [{ id: 'p1', locator: 'paragraph:1', text: '原消息已编辑' }] })
    expect(revisionChanges(f.repository, 'case', submitted.id).some(change => change.rootRevisionId === original.id)).toBe(true)
  } finally { f.close() }
})

test('relocated blobs and Feishu message aliases keep identical evidence current, while edited passages invalidate it', () => {
  const f = fixture()
  try {
    const remote = { version: 1 as const, provider: 'feishu' as const, chatId: 'oc_same', messageId: 'om_same' }
    const oldParent = f.material('message-record', [], { kind: 'json', remote })
    const newParent = f.material('message-record-new', [], { kind: 'json', remote })
    const link = (sourceId: string) => [{ sourceId, locator: 'message:om_same' }]
    const attachment = f.material('attachment', [], { kind: 'docx', remote, parents: link(oldParent.objectId) })
    const rule = f.write('rule', 'knowledge', f.finding('rule', attachment.objectId))
    f.material(attachment.objectId, [], { kind: 'docx', remote, parents: link(newParent.objectId), blob: join(f.root, 'new-storage') })
    expect(revisionChanges(f.repository, 'case', rule.id)).toEqual([])
    f.material(attachment.objectId, [], { kind: 'docx', remote, parents: link(newParent.objectId), blob: join(f.root, 'new-storage'),
      regions: [{ id: 'p1', locator: 'paragraph:1', text: '业务更正' }] })
    expect(revisionChanges(f.repository, 'case', rule.id)).not.toEqual([])
  } finally { f.close() }
})

test('ZIP reparse keeps existing judgments stale and permits new work to cite the same message and unchanged attachment', () => {
  const f = fixture()
  try {
    const zip = f.material('zip', ['source'], { kind: 'zip', coverage: 'partial' })
    const body = f.material('zip-entry', ['zip'])
    const trace = { materialRevisionIds: [f.source.id, body.id] }
    const oldTrace = f.write('old-trace', 'work_trace', trace)
    const oldFinding = f.write('old-rule', 'knowledge', f.finding('old-rule', 'zip-entry', { workGraphRevisionIds: [oldTrace.id] }))
    f.material('zip', ['source'], { kind: 'zip', coverage: 'partial', parserVersion: 6 })
    const cause = f.write('reparsed-archive', 'case', { reason: ARCHIVE_CONTENT_DISCOVERED })
    invalidateDependents(f.repository, 'case', [f.source.id, zip.id], cause.id, ARCHIVE_CONTENT_DISCOVERED)

    const freshTrace = f.write('fresh-trace', 'work_trace', trace)
    const freshEvent = f.write('fresh-event', 'work_event', { traceRevisionId: freshTrace.id, materialRevisionIds: [body.id] })
    const freshFinding = f.write('updated-rule', 'knowledge', f.finding('updated-rule', 'zip-entry', { workGraphRevisionIds: [freshEvent.id] }))
    const newSkillWithOldRule = f.write('new-skill', 'skill_candidate', { knowledgeRevisionIds: [oldFinding.id] })
    expect(revisionChanges(f.repository, 'case', oldTrace.id)).toContainEqual(expect.objectContaining({ causeId: cause.id }))
    expect(revisionChanges(f.repository, 'case', oldFinding.id)).toContainEqual(expect.objectContaining({ causeId: cause.id }))
    expect(revisionChanges(f.repository, 'case', newSkillWithOldRule.id)).toContainEqual(expect.objectContaining({ causeId: cause.id }))
    for (const fresh of [freshTrace, freshEvent, freshFinding]) expect(revisionChanges(f.repository, 'case', fresh.id)).toHaveLength(0)

    const correctedBody = f.material('zip-entry', ['zip'], { hash: domainDigest('changed original bytes') })
    const lateUseOfOldBody = f.write('late-uses-obsolete-body', 'work_trace', { materialRevisionIds: [body.id] })
    for (const oldUse of [freshFinding, lateUseOfOldBody])
      expect(revisionChanges(f.repository, 'case', oldUse.id)).toContainEqual(expect.objectContaining({ causeId: correctedBody.id }))
  } finally { f.close() }
})

test('ZIP catalog and child parser-version updates leave extracted evidence current while real changes still invalidate it', () => {
  const f = fixture()
  try {
    const archive = f.material('zip', [], { kind: 'zip', coverage: 'partial', parserVersion: 5 })
    const entry = f.material('entry', ['zip'], { kind: 'docx', parserVersion: 5 })
    const rule = f.write('rule-on-docx', 'knowledge', f.finding('rule-on-docx', 'entry'))
    const candidate = f.candidate('docx-candidate', [rule], 'feeding', ['entry'])
    const catalogClaim = f.write('zip-catalog-claim', 'knowledge', f.finding('zip-catalog-claim', 'zip'))
    const updatedArchive = f.material('zip', [], { ...archive.value as Material, parserVersion: 6, warnings: ['解包后目录信息更新'] })
    f.material('entry', ['zip'], { ...entry.value as Material, parserVersion: 6 })
    expect(revisionChanges(f.repository, 'case', candidate.id)).toEqual([])
    expect(revisionChanges(f.repository, 'case', catalogClaim.id)).toContainEqual(expect.objectContaining({ causeId: updatedArchive.id }))
    const corrected = f.material('entry', ['zip'], { ...entry.value as Material, parserVersion: 6,
      regions: [{ id: 'p1', locator: 'paragraph:1', text: '更正后的正文' }] })
    expect(revisionChanges(f.repository, 'case', candidate.id)).toContainEqual(expect.objectContaining({ causeId: corrected.id }))
    const reverted = f.material('entry', ['zip'], { ...entry.value as Material, parserVersion: 7 })
    expect(revisionChanges(f.repository, 'case', candidate.id)).toContainEqual(expect.objectContaining({ causeId: reverted.id }))
  } finally { f.close() }
})

test('source references remain bound to creation-time revisions; new evidence and cross-case records are isolated', () => {
  const f = fixture()
  try {
    const old = f.write('old-knowledge', 'knowledge', f.finding('old', 'source'))
    f.candidate('old-result', [old])
    const updated = f.material('source', [], { hash: domainDigest('updated'), regions: [{ id: 'p1', locator: 'paragraph:1', text: '新业务原文' }] })
    const fresh = f.write('new-knowledge', 'knowledge', f.finding('fresh', 'source'))
    const current = f.candidate('new-result', [fresh])
    const foreign = f.write('foreign', 'candidate', { componentRevisionIds: [old.id] }, 'snapshot', 'other-case')
    const dependencies = revisionDependencies([...f.repository.revisions('case'), ...f.repository.revisions('other-case')])
    expect(dependencies).toContainEqual({ revisionId: old.id, dependsOn: f.source.id, relation: 'evidence' })
    expect(dependencies).toContainEqual({ revisionId: fresh.id, dependsOn: updated.id, relation: 'evidence' })
    expect(dependencies.some(edge => edge.revisionId === foreign.id)).toBe(false)
    const cause = f.write('change', 'case', {})
    invalidateDependents(f.repository, 'case', [f.source.id], cause.id, '旧来源更正')
    expect(revisionChanges(f.repository, 'case', current.id)).toEqual([])
    expect(() => invalidateDependents(f.repository, 'case', [foreign.id], cause.id, '跨案件')).toThrow(/same case/)
  } finally { f.close() }
})

test.each([false, true])('counter-evidence has historical contrast semantics only if superseded at creation time: %s', historical => {
  const f = fixture()
  try {
    const old = f.write('old', 'knowledge', f.finding('approval', 'source'))
    f.candidate('old-result', [old])
    if (historical) f.material('source', [], { historical: true, supersededBy: ['independent'] })
    const corrected = f.write('corrected', 'knowledge', f.finding('corrected', 'independent', {
      relation: 'corrects', relatedKey: 'approval', counterEvidence: [f.cite('source')],
    }))
    const current = f.candidate('new-result', [corrected], 'feeding', ['source', 'independent'])
    const cause = f.write('change', 'case', {})
    const sourceVersions = f.repository.revisions('case').filter(item => item.kind === 'material' && item.objectId === 'source')
    invalidateDependents(f.repository, 'case', sourceVersions.map(item => item.id), cause.id, '旧规则变更')
    expect(revisionChanges(f.repository, 'case', current.id).length > 0).toBe(!historical)
    expect(revisionDependencies(f.repository.revisions('case')).some(edge => edge.revisionId === corrected.id && edge.relation === 'knowledge_support')).toBe(false)
  } finally { f.close() }
})

test('legacy invalidation roots propagate read-only into gates and exports, with immutable content and changing export digests', () => {
  const f = fixture()
  try {
    const base = f.write('base', 'knowledge', f.finding('approval', 'source'))
    f.candidate('first', [base])
    const support = f.write('support', 'knowledge', f.finding('derived', 'independent', { relation: 'supports', relatedKey: 'approval' }))
    const candidate = f.candidate('second', [support])
    const before = f.workspace.result('local', candidate.id)!, digest = resultPack(before, []).id
    f.store.db.prepare('INSERT INTO tacit_invalidation VALUES(?,?,?)').run(base.id, 'old-release-event', JSON.stringify({ reason: '旧版只标记了基础知识' }))
    const rows = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_invalidation').get()!.n
    expect(() => f.commands.review({ key: 'confirm', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
      actor: 'expert', decision: 'confirm', reason: '不允许绕过基础知识变更' })).toThrow(/依赖变更/)
    expect(() => publication(f.repository, 'case', candidate.id, candidate.inputSnapshot)).toThrow(/unresolved/)
    const after = f.workspace.result('local', candidate.id)!
    expect(after.content).toBe(before.content)
    expect(after.freshness?.status).toBe('needs_revalidation')
    expect(resultPack(after, []).id).not.toBe(digest)
    expect(markdown(resultPack(after, []))).toContain('修订依赖路径：')
    expect(markdown(resultPack(after, []))).toContain('approval（修订 1）')
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(caseImpact(f.repository, 'case').objects.find(item => item.revisionId === candidate.id)?.status).toBe('needs_revalidation')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_invalidation').get()!.n).toBe(rows)
    expect(() => invalidateDependents(f.repository, 'case', [base.id], candidate.id, '只读')).toThrow(/read-only/)
  } finally { f.close() }
})

test('dependency cycles terminate with stable shortest paths, and failed domain transactions roll back all impact writes', () => {
  const edges = [{ revisionId: 'b', dependsOn: 'a', relation: 'supports' }, { revisionId: 'a', dependsOn: 'b', relation: 'supports' },
    { revisionId: 'c', dependsOn: 'b', relation: 'supports' }, { revisionId: 'c', dependsOn: 'a', relation: 'supports' }]
  const seeds = [{ revisionId: 'a', causeId: 'change', reason: 'test' }]
  expect(traceImpact(edges, seeds)).toHaveLength(3)
  expect(traceImpact(edges, seeds).find(item => item.revisionId === 'c')!.path).toEqual(['a', 'c'])
  const f = fixture()
  try {
    const base = f.write('base', 'knowledge', f.finding('approval', 'source'))
    const candidate = f.candidate('candidate', [base])
    expect(() => f.store.atomic(() => { invalidateDependents(f.repository, 'case', [base.id], candidate.id, 'rollback'); throw new Error('crash') })).toThrow(/crash/)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_invalidation').get()!.n).toBe(0)
  } finally { f.close() }
})

test('the main Session reads affected items in bounded pages through existing authorization', async () => {
  const f = fixture()
  try {
    const base = f.write('base', 'knowledge', f.finding('approval', 'source'))
    const candidate = f.candidate('candidate', [base])
    invalidateDependents(f.repository, 'case', [base.id], candidate.id, '更正')
    const event = JSON.parse(String(f.store.db.prepare('SELECT value FROM tacit_domain_event').get()!.value))
    const tool = domainTools(f.runtime, f.repository, {} as never, { id: 'main' } as never).find(tool => tool.name === 'tacit_impact')!
    const first = await tool.execute(tool.schema.parse({ eventId: event.id, limit: 1 }), new AbortController().signal) as { total: number; nextOffset: number; objects: unknown[] }
    expect(first.total).toBe(2); expect(first.objects).toHaveLength(1); expect(first.nextOffset).toBe(1)
    f.repository.revoke('mandate')
    await expect(tool.execute(tool.schema.parse({ eventId: event.id }), new AbortController().signal)).rejects.toThrow(/revoked/)
  } finally { f.close() }
})

test('identical visual observations can be revalidated against a new image context without duplicating unchanged observations', async () => {
  const f = fixture()
  try {
    const image = f.material('source', [], { kind: 'png' })
    const policy: Policy = { version: 'vision-impact', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
      gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
    const engine = new Engine({ repo: f.store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
      assessor: { request() {} }, executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
    const event = JSON.parse(String(f.store.db.prepare('SELECT value FROM tacit_domain_event').get()!.value))
    engine.receive(domainTrigger(event))
    const decision = engine.decide(event.id, { kind: 'accept', title: '图像核读', scope: '投料', name: 'investigator', reason: '核对原图' })
    const ticket = f.store.tickets.get(decision.ticketId!)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
    engine.assignmentStarted(ticket.id, assignment.id)
    f.repository.bind({ ticketId: ticket.id, assignmentId: assignment.id, sessionId, caseId: 'case', mandateId: 'mandate', matterId: 'feeding',
      role: 'investigator', sourceIds: ['source'], inputSnapshot: materialSnapshot(f.repository, 'case', ['source']) })
    f.repository.recordRead(f.repository.context(sessionId, 'native-image', 'read'), 'source', 'image', (image.value as Material).hash)
    const tool = domainTools({ ...f.runtime, engine } as Runtime, f.repository, {} as never, { id: sessionId } as never, ticket).find(tool => tool.name === 'tacit_observation')!
    const regions = [{ text: '工艺审批', bbox: [0, 0, 1, 1], confidence: 0.9 }]
    const first = await tool.execute(tool.schema.parse({ key: 'first', sourceId: 'source', regions }), new AbortController().signal) as DomainRevision
    const updatedImage = f.material('source', ['independent'], { kind: 'png' })
    invalidateDependents(f.repository, 'case', [image.id], updatedImage.id, '图像所在业务上下文更新')
    const second = await tool.execute(tool.schema.parse({ key: 'recapture', sourceId: 'source', regions }), new AbortController().signal) as DomainRevision
    expect(second.objectId).toBe(first.objectId)
    expect(second.revision).toBe(first.revision + 1)
    expect(revisionChanges(f.repository, 'case', first.id)).not.toHaveLength(0)
    expect(revisionChanges(f.repository, 'case', second.id)).toEqual([])
    const unchanged = await tool.execute(tool.schema.parse({ key: 'unchanged', sourceId: 'source', regions }), new AbortController().signal) as DomainRevision
    expect(unchanged.id).toBe(second.id)
  } finally { f.close() }
})
