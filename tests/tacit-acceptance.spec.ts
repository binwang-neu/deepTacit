import { expect, test } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectCaseCoverage, inspectPublicationLineage, realResponsesCall, type AcceptanceRecords, type LinkAccessRecord } from '../src/tacit/domain/acceptance.ts'
import type { DomainRevision } from '../src/tacit/domain/contracts.ts'
import type { Material } from '../src/tacit/execution/types.ts'
import { materialSetSnapshot } from '../src/tacit/domain/materials.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { KV } from '../src/kv.ts'
import { inspectRelease } from '../scripts/tacit-release.ts'
import { inspectBusinessCase } from '../scripts/tacit-evaluate.ts'
import { businessFixture, businessSuite, completeBusinessReview } from './fixtures/tacit/shared-evaluation.ts'

import { fixture, time } from './fixtures/tacit/shared-acceptance.ts'

const inspect = (records: AcceptanceRecords) => inspectPublicationLineage(records, 'pilot', 'published-rev1')
const redigest = (revision: DomainRevision) => { revision.digest = domainDigest([revision.kind, revision.inputSnapshot, revision.value]) }

test('same-case source, Trigger, Ticket, Assignment, independent Sessions and Responses calls form a verifiable lineage', () => {
  expect(inspect(fixture())).toMatchObject({ passed: true, callIds: ['call-0', 'call-1', 'call-2'] })
})

test.each([
  ['injected HTTPS success', (r: AcceptanceRecords) => { r.calls.forEach(call => { call.request!.transport = 'injected' }) }],
  ['unattributed legacy success', (r: AcceptanceRecords) => { r.calls.forEach(call => { delete call.request!.transport }) }],
  ['unrelated case success', (r: AcceptanceRecords) => { r.calls.forEach(call => { call.caseId = 'other' }) }],
  ['wrong assignment success', (r: AcceptanceRecords) => { r.calls[0]!.assignmentId = 'different' }],
  ['successful call after proposal', (r: AcceptanceRecords) => { r.calls[0]!.settledAt = time(30) }],
  ['text-only completion without proposal tool', (r: AcceptanceRecords) => { r.calls[0]!.result!.tools = [] }],
  ['missing tool continuation', (r: AcceptanceRecords) => { r.calls[1]!.request!.toolResultCount = 0 }],
  ['wrong main Session', (r: AcceptanceRecords) => { r.masterId = 'other-main' }],
  ['missing original Trigger', (r: AcceptanceRecords) => { r.triggers.pop() }],
  ['forged human authorization', (r: AcceptanceRecords) => { r.triggers[1]!.human = true }],
  ['missing Assignment', (r: AcceptanceRecords) => { r.tickets[0]!.assignments = [] }],
  ['cross-case verifier revision', (r: AcceptanceRecords) => { r.revisions[2]!.caseId = 'other' }],
  ['stale publication after counterevidence', (r: AcceptanceRecords) => { r.invalidations.push({ revision_id: 'candidate-rev1' }) }],
  ['upstream source invalidation without old downstream rows', (r: AcceptanceRecords) => { r.invalidations.push({ revision_id: r.revisions[0]!.id }) }],
  ['investigator receipts reused by verifier', (r: AcceptanceRecords) => { r.reads.pop() }],
  ['reads recorded after verification', (r: AcceptanceRecords) => { r.reads[1]!.at = time(30) }],
  ['exact source silently changed', (r: AcceptanceRecords) => { (r.revisions[0]!.value as Material).regions[0]!.text += '更正' }],
  ['missing output structure', (r: AcceptanceRecords) => { (r.revisions[1]!.value as any).output = {} }],
  ['false expert confirmation', (r: AcceptanceRecords) => { (r.revisions[3]!.value as any).expertConfirmation = true; redigest(r.revisions[3]!) }],
] as const)('release rejects %s', (_name, mutate) => {
  const records = fixture(); mutate(records)
  expect(inspect(records).passed).toBe(false)
})

test('native image reads require that exact image to be sent through each verifier Responses Session', () => {
  const records = fixture(), source = records.revisions[0]!.value as Material
  source.kind = 'png'
  records.reads.push({ ...records.reads[1]!, locator: 'image', contentHash: source.hash })
  expect(inspect(records).problems.some(problem => problem.includes('source/read evidence'))).toBe(true)
  records.calls[1]!.request!.imageHashes = [source.hash]
  expect(inspect(records).passed).toBe(true)
  records.calls[1]!.request!.imageHashes = ['different-image']
  expect(inspect(records).passed).toBe(false)
})

test('a local fixture or historical call cannot be relabeled as a real accepted provider request by endpoint alone', () => {
  const call = fixture().calls[0]!
  for (const endpoint of ['http://127.0.0.1:4310/v1/responses', 'https://localhost/v1/responses', 'https://fixture.invalid/v1/responses']) {
    expect(realResponsesCall({ ...call, request: { ...call.request!, endpoint } })).toBe(false)
  }
  expect(realResponsesCall({ ...call, result: undefined })).toBe(false)
})

test('coverage separates discovered, fetched and actually read linked material; report contains no raw URL credentials', () => {
  const records = fixture(), source = records.revisions[0]!.value as Material
  const url = 'https://example.test/document?access_token=private-value'
  source.links = [{ url, locator: 'paragraph:2' }]
  let coverage = inspectCaseCoverage(records, 'pilot', [])
  expect(coverage.summary).toMatchObject({ sources: 1, reviewedSources: 1, links: 1, reviewedLinks: 0 })
  expect(coverage.requiredGapIds).toHaveLength(1)
  const remote = { ...source, id: 'remote', kind: 'remote', links: [], parents: [{ sourceId: 'source', locator: 'paragraph:2' }] }
  records.revisions.push({ ...records.revisions[0]!, id: 'remote-rev1', objectId: 'remote', value: remote })
  const accesses: LinkAccessRecord[] = [{ id: domainDigest(['pilot', source.id, source.hash, url]),
    value: { sourceId: source.id, url, state: 'recorded', coverage: 'complete', materialId: 'remote' } }]
  coverage = inspectCaseCoverage(records, 'pilot', accesses)
  expect(coverage.summary.reviewedLinks).toBe(0)
  expect(coverage.requiredGapIds).toHaveLength(2)
  records.reads.push({ ...records.reads[0]!, sourceId: 'remote' })
  coverage = inspectCaseCoverage(records, 'pilot', accesses)
  expect(coverage.summary.reviewedLinks).toBe(1)
  expect(coverage.requiredGapIds).toEqual([])
  expect(JSON.stringify(coverage)).not.toContain('private-value')
  accesses[0]!.value.coverage = 'permission_required'
  expect(inspectCaseCoverage(records, 'pilot', accesses).summary.reviewedLinks).toBe(0)
})

test('partial parsing and missing pages remain gaps even when some source text has been read', () => {
  const records = fixture(), source = records.revisions[0]!.value as Material
  source.coverage = 'partial'
  expect(inspectCaseCoverage(records, 'pilot', []).summary.reviewedSources).toBe(0)
  source.coverage = 'complete'
  source.regions[0]!.text = '长原文'.repeat(6000)
  const snapshot = materialSetSnapshot([source])
  records.bindings.forEach(binding => { binding.inputSnapshot = snapshot })
  records.reads[0] = { ...records.reads[0]!, inputSnapshot: snapshot, locator: 'paragraph:1:0', contentHash: domainDigest(source.regions[0]!.text.slice(0, 8000)) }
  expect(inspectCaseCoverage(records, 'pilot', []).materials[0]).toMatchObject({ reviewed: false, pages: 3, readPages: 1 })
})

test('offline release evidence is case-bound, becomes stale after read/invalidation changes, and rejects damaged originals', () => {
  const root = mkdtempSync(join(tmpdir(), 'tacit-release-gate-')), store = new Store(join(root, 'orchestrator.sqlite'))
  try {
    new DomainRepository(store, { enqueue() {} } as any)
    new BudgetLedger(store)
    const records = businessFixture(), source = records.revisions[0]!.value as Material
    source.blob = join(root, 'original.txt'); writeFileSync(source.blob, '投料需工艺单。')
    for (const revision of records.revisions) store.db.prepare('INSERT INTO tacit_revision VALUES(?,?,?,?,?)')
      .run(revision.id, revision.caseId, revision.objectId, revision.revision, JSON.stringify(revision))
    records.tickets.forEach(ticket => store.tickets.save(ticket))
    records.triggers.forEach(trigger => store.triggers.save(trigger))
    store.set(KV.runtime.masterId, 'main')
    for (const event of records.events) store.db.prepare('INSERT INTO tacit_domain_event VALUES(?,?,?)').run(event.id, event.caseId, JSON.stringify(event))
    for (const binding of records.bindings) store.db.prepare('INSERT INTO tacit_task_binding VALUES(?,?,?,?,?)')
      .run(binding.ticketId, binding.assignmentId, binding.sessionId, binding.caseId, JSON.stringify(binding))
    for (const [i, read] of records.reads.entries()) store.db.prepare('INSERT INTO tacit_read_receipt VALUES(?,?,?)').run('read-' + i, read.caseId, JSON.stringify(read))
    for (const call of records.calls) store.db.prepare('INSERT INTO tacit_model_call VALUES(?,?,?,?,?,?)')
      .run(call.callId, call.budgetId, call.state, call.inputTokens, call.outputTokens, JSON.stringify(call))
    store.db.prepare('INSERT INTO tacit_legacy_record VALUES(?,?,?,?,?)').run('test-archive', 'table', 'record', 'digest', '{}')
    const gate = inspectRelease(root, undefined, 'pilot'), artifact = join(root, 'synthetic.txt'), evidenceFile = join(root, 'evidence.json')
    writeFileSync(artifact, 'Synthetic gate test only; not a real acceptance report.')
    const suiteFile = join(root, 'suite.json'), reviewFile = join(root, 'review.json')
    writeFileSync(suiteFile, JSON.stringify(businessSuite(records)))
    const packet = inspectBusinessCase(root, suiteFile).packet
    writeFileSync(reviewFile, JSON.stringify(completeBusinessReview(packet)))
    const evidence = { schema: 'deeptacit.acceptance.v3', sourceDigest: gate.sourceDigest, stateDigest: gate.stateDigest,
      pilot: { caseId: 'pilot', publicationIds: ['published-rev1'], coverageGaps: [] },
      businessEvaluation: { suite: { path: 'suite.json', sha256: createHash('sha256').update(JSON.stringify(businessSuite(records))).digest('hex') },
        review: { path: 'review.json', sha256: createHash('sha256').update(JSON.stringify(completeBusinessReview(packet))).digest('hex') } },
      checks: ['architecture', 'business', 'reliability', 'migration'].map(category => ({ category, status: 'passed', actor: 'synthetic-human', details: 'Gate behavior test',
        artifacts: [{ path: 'synthetic.txt', sha256: createHash('sha256').update('Synthetic gate test only; not a real acceptance report.').digest('hex') }] })),
      legacyWriters: [{ pid: 2147483647, stopped: true }] }
    writeFileSync(evidenceFile, JSON.stringify(evidence))
    expect(inspectRelease(root, evidenceFile, 'pilot').problems).toEqual([])
    const originalReview = JSON.parse(JSON.stringify(evidence.businessEvaluation.review))
    writeFileSync(reviewFile, JSON.stringify({ passed: true }))
    expect(inspectRelease(root, evidenceFile, 'pilot').problems).toContain('Business evaluation artifacts are missing, changed or invalid')
    writeFileSync(reviewFile, JSON.stringify(completeBusinessReview(packet)))
    evidence.businessEvaluation.review = originalReview
    const failedReview = completeBusinessReview(packet)
    failedReview.judgments[0]!.verdict = 'fail'
    writeFileSync(reviewFile, JSON.stringify(failedReview))
    evidence.businessEvaluation.review.sha256 = createHash('sha256').update(readFileSync(reviewFile)).digest('hex')
    writeFileSync(evidenceFile, JSON.stringify(evidence))
    expect(inspectRelease(root, evidenceFile, 'pilot').businessEvaluation?.status).toBe('failed')
    expect(inspectRelease(root, evidenceFile, 'pilot').passed).toBe(false)
    writeFileSync(reviewFile, JSON.stringify(completeBusinessReview(packet)))
    evidence.businessEvaluation.review = originalReview
    writeFileSync(evidenceFile, JSON.stringify({ ...evidence, schema: 'deeptacit.acceptance.v2' }))
    expect(inspectRelease(root, evidenceFile, 'pilot').problems).toContain('Acceptance evidence is unreadable or invalid')
    writeFileSync(evidenceFile, JSON.stringify(evidence))
    expect(inspectRelease(root, evidenceFile, 'other').passed).toBe(false)
    store.db.prepare('DELETE FROM tacit_read_receipt WHERE id=?').run('read-1')
    const changed = inspectRelease(root, evidenceFile, 'pilot')
    expect(changed.stateDigest).not.toBe(gate.stateDigest)
    expect(changed.problems).toContain('Acceptance report is stale for current code/data')
    expect(changed.lineages[0]!.passed).toBe(false)
    store.db.prepare('INSERT INTO tacit_invalidation VALUES(?,?,?)').run('candidate-rev1', 'counterevidence', '{}')
    expect(inspectRelease(root, evidenceFile, 'pilot').lineages[0]!.problems.some(problem => problem.includes('invalidation'))).toBe(true)
    writeFileSync(source.blob, '原件被覆盖')
    expect(inspectRelease(root, evidenceFile, 'pilot').problems).toContain('Original snapshot is missing or changed: source')
  } finally { store.close(); rmSync(root, { recursive: true, force: true }) }
})
