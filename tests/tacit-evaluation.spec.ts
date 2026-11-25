import { expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { BusinessSuiteSchema, prepareBusinessEvaluation, assessBusinessEvaluation, businessReviewTemplate,
  businessSuiteContract, businessEvaluationMarkdown, type EvaluationContext } from '../src/tacit/domain/evaluation.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { Store } from '../src/app/store.ts'
import { KV } from '../src/kv.ts'
import { inspectBusinessCase, writeBusinessPacket, evaluationMain, defaultBusinessSuite } from '../scripts/tacit-evaluate.ts'
import { readAcceptanceState } from '../src/tacit/domain/audit.ts'
import type { Material, Output } from '../src/tacit/execution/types.ts'
import { businessFixture, businessSuite, completeBusinessReview } from './fixtures/tacit/shared-evaluation.ts'

function evaluation() {
  const records = businessFixture(), suite = businessSuite(records)
  const context: EvaluationContext = { caseId: 'pilot', records, links: [], stateDigest: 'a'.repeat(64), sourceDigest: 'b'.repeat(64),
    originals: [{ revisionId: records.revisions[0]!.id, valid: true }] }
  const packet = prepareBusinessEvaluation(context, suite), review = completeBusinessReview(packet)
  return { records, suite, context, packet, review, assess: () => assessBusinessEvaluation(packet, suite, review) }
}
test('a fixed suite requires all five business scenarios and one unambiguous evidence mapping for every assertion', () => {
  const suite = businessSuite()
  expect(BusinessSuiteSchema.safeParse(suite).success).toBe(true)
  for (const changed of [
    { ...suite, cases: suite.cases.slice(1) },
    { ...suite, cases: [...suite.cases, suite.cases[0]] },
    { ...suite, cases: suite.cases.map(item => ({ ...item, scenarios: ['multi_turn'] })) },
    { ...suite, cases: suite.cases.map(item => ({ ...item, anchors: [{ ...item.anchors[0], id: 'duplicated' }] })) },
  ]) expect(BusinessSuiteSchema.safeParse(changed).success).toBe(false)
  const fixed = JSON.parse(readFileSync(defaultBusinessSuite, 'utf8'))
  expect(BusinessSuiteSchema.parse(fixed).baseline.status).toBe('candidate')
  expect(fixed.cases).toHaveLength(8)
  expect(fixed.cases.flatMap((item: { anchors: unknown[] }) => item.anchors)).toHaveLength(29)
})
test('a semantic assessment requires human reasons, exact publication items, fixed evidence, and independent shared lineage', () => {
  const f = evaluation()
  expect(f.assess()).toMatchObject({ passed: true, status: 'passed', identityAssurance: 'local_self_attribution' })
  expect(f.packet).toEqual(prepareBusinessEvaluation(f.context, f.suite))
  expect(f.packet.publications[0]!.output!.knowledge[0]!.verification).toBe('candidate')
  expect((f.records.revisions[3]!.value as { expertConfirmation: boolean }).expertConfirmation).toBe(false)
  expect(businessEvaluationMarkdown(f.packet)).toContain('matters / feeding')
})
test.each([
  ['empty actor', (f: ReturnType<typeof evaluation>) => { f.review.actor = '' }],
  ['invalid review time', (f: ReturnType<typeof evaluation>) => { f.review.at = '' }],
  ['missing semantic reason', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.reason = '' }],
  ['unmapped outcome', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.outputRefs = [] }],
  ['cross-publication item', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.outputRefs[0]!.publicationId = 'other-case' }],
  ['unknown output key', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.outputRefs[0]!.key = 'missing' }],
  ['missing original evidence', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.evidenceIds = [] }],
  ['unrelated evidence', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.evidenceIds = ['unrelated'] }],
  ['duplicate evidence', (f: ReturnType<typeof evaluation>) => { f.review.judgments[0]!.evidenceIds.push(f.review.judgments[0]!.evidenceIds[0]!) }],
  ['duplicate judgment', (f: ReturnType<typeof evaluation>) => { f.review.judgments.push(f.review.judgments[0]!) }],
  ['removed failed assertion', (f: ReturnType<typeof evaluation>) => { f.review.judgments.pop() }],
  ['forged passed label', (f: ReturnType<typeof evaluation>) => { Object.assign(f.review, { passed: true }) }],
] as const)('business assessment refuses %s', (_name, mutate) => {
  const f = evaluation(); mutate(f)
  expect(f.assess().passed).toBe(false)
})
test('pending templates never self-attribute acceptance and a real human failure cannot be averaged away', () => {
  const f = evaluation(), pending = businessReviewTemplate(f.packet)
  expect(pending.actor).toBe('')
  expect(pending.judgments.every(item => item.verdict === 'pending' && !item.outputRefs.length)).toBe(true)
  expect(assessBusinessEvaluation(f.packet, f.suite, pending)).toMatchObject({ passed: false, status: 'pending', counts: { pending: 5 } })
  f.review.judgments[0]!.verdict = 'fail'
  expect(f.assess()).toMatchObject({ passed: false, status: 'failed', counts: { failed: 1 } })
})
test('reference approval preserves the frozen contract but cannot make an engineering candidate pass', () => {
  const f = evaluation(), candidate = { ...f.suite, baseline: { ...f.suite.baseline, status: 'candidate' as const, reviewedBy: undefined } }
  expect(businessSuiteContract(candidate)).toBe(businessSuiteContract(f.suite))
  candidate.baseline.assertions[0]!.description += '改写判定范围'
  expect(businessSuiteContract(candidate)).not.toBe(businessSuiteContract(businessSuite()))
  const packet = prepareBusinessEvaluation(f.context, candidate)
  expect(assessBusinessEvaluation(packet, candidate, completeBusinessReview(packet)).problems).toContain('Reference baseline requires business review')
})
test.each(['code', 'ledger', 'source bytes', 'reference', 'publication', 'invalidation', 'fixture transport'] as const)('fresh snapshot invalidates a review after %s changes', change => {
  const f = evaluation()
  if (change === 'code') f.context.sourceDigest = 'c'.repeat(64)
  if (change === 'ledger') f.context.stateDigest = 'c'.repeat(64)
  if (change === 'source bytes') f.context.originals[0]!.valid = false
  if (change === 'reference') f.suite.baseline.assertions[0]!.description += '调整'
  if (change === 'publication') (f.records.revisions[3]!.value as { output: Output }).output.matters[0]!.understanding += '更正'
  if (change === 'invalidation') f.records.invalidations.push({ revision_id: 'candidate-rev1' })
  if (change === 'fixture transport') f.records.calls.forEach(call => { call.request!.transport = 'injected' })
  const packet = prepareBusinessEvaluation(f.context, f.suite)
  expect(packet.digest).not.toBe(f.packet.digest)
  expect(assessBusinessEvaluation(packet, f.suite, f.review).passed).toBe(false)
})
test('a deleted original region and an empty result remain blockers even with freshly attributed passes', () => {
  const f = evaluation()
  ;(f.records.revisions[0]!.value as Material).regions = []
  const packet = prepareBusinessEvaluation(f.context, f.suite)
  expect(packet.assertions.every(item => item.anchors.every(ref => !ref.matched))).toBe(true)
  expect(assessBusinessEvaluation(packet, f.suite, completeBusinessReview(packet)).passed).toBe(false)
  f.records.revisions = f.records.revisions.filter(item => item.kind !== 'publication')
  expect(assessBusinessEvaluation(prepareBusinessEvaluation(f.context, f.suite), f.suite, f.review).problems).toContain('No current Agent publication to evaluate')
})

test('fixed image and link anchors require exact originals, retain access gaps, and redact URL credentials', () => {
  const f = evaluation(), source = f.records.revisions[0]!.value as Material
  const url = 'https://example.test/document?token=private-value'
  source.links = [{ url, locator: 'paragraph:2' }]
  source.regions[0]!.text += ' ' + url
  const image = { ...source, id: 'image', hash: 'd'.repeat(64), kind: 'png', regions: [], links: [] }
  f.records.revisions.push({ ...f.records.revisions[0]!, id: 'image-rev1', objectId: 'image', value: image })
  f.context.originals.push({ revisionId: 'image-rev1', valid: true })
  const fixed = f.suite.cases[0]!
  fixed.anchors = [
    { id: 'text', kind: 'text', sourceHash: source.hash, regionId: 'region', textDigest: domainDigest(source.regions[0]!.text) },
    { id: 'link', kind: 'link', sourceHash: source.hash, locator: 'paragraph:2', linkDigest: domainDigest(url) },
    { id: 'image', kind: 'image', sourceHash: image.hash },
  ]
  const packet = prepareBusinessEvaluation(f.context, f.suite)
  expect(packet.assertions[0]!.anchors.every(ref => ref.matched)).toBe(true)
  expect(packet.coverage.summary.reviewedLinks).toBe(0)
  expect(JSON.stringify(packet)).not.toContain('private-value')
  expect(businessEvaluationMarkdown(packet)).not.toContain('private-value')
  source.links[0]!.url += '-changed'
  f.context.originals.find(item => item.revisionId === 'image-rev1')!.valid = false
  expect(prepareBusinessEvaluation(f.context, f.suite).assertions[0]!.anchors.map(ref => ref.matched)).toEqual([true, false, false])
})

test('read-only CLI builds a reproducible packet, refuses overwriting reviews, and rechecks live state rather than a saved passed flag', () => {
  const root = mkdtempSync(join(tmpdir(), 'tacit-evaluation-')), state = join(root, 'state')
  const store = new Store(join(state, 'orchestrator.sqlite'))
  try {
    new DomainRepository(store, { enqueue() {} } as never); new BudgetLedger(store)
    const records = businessFixture(), source = records.revisions[0]!.value as Material
    source.blob = join(root, 'original.txt'); writeFileSync(source.blob, '投料需工艺单。')
    for (const revision of records.revisions) store.db.prepare('INSERT INTO tacit_revision VALUES(?,?,?,?,?)')
      .run(revision.id, revision.caseId, revision.objectId, revision.revision, JSON.stringify(revision))
    records.tickets.forEach(ticket => store.tickets.save(ticket)); records.triggers.forEach(trigger => store.triggers.save(trigger))
    store.set(KV.runtime.masterId, 'main')
    for (const event of records.events) store.db.prepare('INSERT INTO tacit_domain_event VALUES(?,?,?)').run(event.id, event.caseId, JSON.stringify(event))
    for (const binding of records.bindings) store.db.prepare('INSERT INTO tacit_task_binding VALUES(?,?,?,?,?)')
      .run(binding.ticketId, binding.assignmentId, binding.sessionId, binding.caseId, JSON.stringify(binding))
    for (const [i, read] of records.reads.entries()) store.db.prepare('INSERT INTO tacit_read_receipt VALUES(?,?,?)').run('read-' + i, read.caseId, JSON.stringify(read))
    for (const call of records.calls) store.db.prepare('INSERT INTO tacit_model_call VALUES(?,?,?,?,?,?)')
      .run(call.callId, call.budgetId, call.state, call.inputTokens, call.outputTokens, JSON.stringify(call))
    const suiteFile = join(root, 'suite.json'), output = join(root, 'packet'), report = join(root, 'report.json')
    writeFileSync(suiteFile, JSON.stringify(businessSuite(records)))
    const before = readAcceptanceState(store.db).stateDigest
    const data = inspectBusinessCase(state, suiteFile)
    expect(data.packet.digest).toBe(inspectBusinessCase(state, suiteFile).packet.digest)
    expect(readAcceptanceState(store.db).stateDigest).toBe(before)
    writeBusinessPacket(output, data, state)
    expect(statSync(join(output, 'review.json')).mode & 0o777).toBe(0o600)
    const reviewFile = join(output, 'review.json'), initial = readFileSync(reviewFile, 'utf8')
    expect(() => writeBusinessPacket(output, data, state)).toThrow()
    expect(readFileSync(reviewFile, 'utf8')).toBe(initial)
    expect(() => writeBusinessPacket(join(state, 'leaked-answers'), data, state)).toThrow(/outside/)
    expect(evaluationMain(['--state', state, '--suite', suiteFile, '--mode', 'check', '--review', reviewFile, '--report', report])).toBe(2)
    writeFileSync(reviewFile, JSON.stringify(completeBusinessReview(data.packet)))
    expect(inspectBusinessCase(state, suiteFile, JSON.parse(readFileSync(reviewFile, 'utf8'))).assessment.passed).toBe(true)
    writeFileSync(source.blob, '原件被覆盖')
    expect(inspectBusinessCase(state, suiteFile, JSON.parse(readFileSync(reviewFile, 'utf8'))).assessment.passed).toBe(false)
    // A packet is an export only: editing its label cannot affect a fresh check.
    writeFileSync(join(output, 'assessment.json'), JSON.stringify({ passed: true }))
    expect(evaluationMain(['--state', state, '--suite', suiteFile, '--mode', 'check', '--review', reviewFile])).toBe(2)
    expect(readAcceptanceState(store.db).stateDigest).toBe(before)
    const digest = createHash('sha256').update(readFileSync(source.blob)).digest('hex')
    expect(digest).not.toBe(source.hash)
  } finally { store.close(); rmSync(root, { recursive: true, force: true }) }
})
