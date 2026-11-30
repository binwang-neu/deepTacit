import { expect, test, vi } from 'vitest'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { skillAuthorHistory, skillAuthorFeedback } from '../src/tacit/skills/history.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { continueDomainTask } from '../src/tacit/domain/task-actions.ts'
import { currentSkillRequest } from '../src/tacit/skills/service.ts'
import { withReadProjection } from '../src/tacit/domain/read-projection.ts'

test('explicit draft seed reuses only authorized baseline text and never evidence receipts or verification', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start(); await first.read(); const prior = await first.propose()
    Object.assign(f.input, { key: 'seed-request', expectedRevision: 1, objective: '只修订工程方法' })
    const next = await f.start()
    const args = { key: 'seed-baseline' }
    const seeded = await next.run('tacit_skill_draft_seed', args)
    expect(seeded).toMatchObject({ revision: 1, seededFromRevisionId: prior.id })
    expect(await next.run('tacit_skill_draft_seed', args)).toEqual(seeded)
    await expect(next.run('tacit_skill_draft_seed', { key: 'overwrite' })).rejects.toThrow(/empty author draft/)
    await expect(next.run('tacit_skill_draft_seed', { key: 'foreign', candidateRevisionId: 'other' })).rejects.toThrow()
    await expect(next.run('tacit_skill_draft_commit', { key: 'unread', expectedDraftRevision: 1, expectedRevision: 1 })).rejects.toThrow(/Read every cited source/)
    expect(f.repository.latest('case', 'skill-candidate-' + f.spec.name)?.id).toBe(prior.id)
    await next.read()
    const candidate = await next.run('tacit_skill_draft_commit', { key: 'read-then-commit', expectedDraftRevision: 1, expectedRevision: 1 })
    expect(candidate).toMatchObject({ kind: 'skill_candidate', actor: next.binding.sessionId })
    expect((candidate as { value: { expertConfirmation: boolean } }).value.expertConfirmation).toBe(false)
  } finally { f.close() }
})

test('author history pages the exact prior draft and review without writes, evidence receipts or evaluation data', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start()
    await first.read()
    const candidate = await first.propose()
    const review = f.write('review', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, status: 'needs_evidence',
      checks: [{ ruleId: 'check-condition', verdict: 'insufficient', citations: [], rationale: '旧意见', gaps: ['条件未知'] }], blockers: ['条件未知'],
      trace: { mustNotLeak: 'private delivery' }, execution: { sessionId: 'old' } })
    f.write('suite', 'skill_suite', { candidateRevisionId: candidate.id, cases: [{ referenceAnswer: 'HIDDEN-REFERENCE', input: 'HIDDEN-SCENARIO' }] })
    Object.assign(f.input, { key: 'next-request', expectedRevision: 1, objective: '依据旧核验修订合成技能' })
    const next = await f.start(), before = f.repository.revisions('case').length
    const context = { ...next.binding, idempotencyKey: 'history' }
    const originalHash = domainDigest('测试流程需核对条件')
    expect(f.repository.hasRead(context, 'source', 'line:1', originalHash)).toBe(false)
    const pages: string[] = []; let offset = 0
    for (;;) {
      const page = await next.run('tacit_skill_context', { view: 'history', offset, limit: 1000 }) as { text: string; nextOffset: number | null }
      pages.push(page.text)
      if (page.nextOffset === null) break
      offset = page.nextOffset
    }
    const text = pages.join(''), history = JSON.parse(text)
    expect(history.baseline).toMatchObject({ id: candidate.id, spec: { schema: 'deeptacit.skill-spec.v2' }, checks: [{ id: review.id, status: 'needs_evidence' }] })
    expect(text).not.toMatch(/HIDDEN-|private delivery|"execution"/)
    expect(f.repository.revisions('case')).toHaveLength(before)
    expect(f.repository.hasRead(context, 'source', 'line:1', originalHash)).toBe(false)
    await expect(next.propose({ key: 'next-compile', expectedRevision: 1 })).rejects.toThrow(/Read every cited source/)
    // Results inserted after the request cannot alter its paginated baseline.
    f.write('late-review', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, status: 'supported', checks: [], blockers: [] })
    expect(skillAuthorHistory(f.repository, next.request.id, next.binding.mandateId)).toEqual(history)
    f.repository.revoke(next.binding.mandateId)
    await expect(next.run('tacit_skill_context', { view: 'history' })).rejects.toThrow()
  } finally { f.close() }
})

test('explicit same-lineage rename can seed the exact old procedure without replacing its candidate or inheriting reads', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start(); await first.read(); const prior = await first.propose()
    const oldName = f.spec.name
    Object.assign(f.input, { key: 'renamed-request', name: 'deeptacit-renamed-assistant', expectedRevision: 0, lineageRevisionId: first.request.id })
    const next = await f.start()
    const history = skillAuthorHistory(f.repository, next.request.id, next.binding.mandateId)
    expect(history.baseline).toMatchObject({ id: prior.id, spec: { name: oldName } })
    const seed = await next.run('tacit_skill_draft_seed', { key: 'rename-seed' })
    expect(seed).toMatchObject({ revision: 1, seededFromRevisionId: prior.id })
    await expect(next.run('tacit_skill_draft_commit', { key: 'unread-renamed', expectedDraftRevision: 1, expectedRevision: 0 })).rejects.toThrow(/Read every cited source/)
    await next.read()
    const candidate = await next.run('tacit_skill_draft_commit', { key: 'renamed-commit', expectedDraftRevision: 1, expectedRevision: 0 }) as { objectId: string; value: { specRevisionId: string } }
    expect(candidate.objectId).toBe('skill-candidate-deeptacit-renamed-assistant')
    expect(f.repository.revision(candidate.value.specRevisionId)!.value).toMatchObject({ spec: { name: 'deeptacit-renamed-assistant', procedure: f.spec.procedure } })
    expect(f.repository.latest('case', 'skill-candidate-' + oldName)?.id).toBe(prior.id)
  } finally { f.close() }
})

test('history excludes unrelated lineage, foreign references and prior evidence outside the current grant', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start()
    await first.read()
    const candidate = await first.propose()
    f.write('bad-review', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, status: 'supported', blockers: [],
      checks: [{ citations: [{ materialRevisionId: 'foreign-material' }], rationale: 'FORBIDDEN-REVIEW' }] })
    const unrelated = f.write('unrelated-request', 'skill_request', { ...first.request.value as object, lineageId: 'skill_' + 'f'.repeat(32) })
    f.write('unrelated-candidate', 'skill_candidate', { ...candidate.value as object, requestRevisionId: unrelated.id })
    Object.assign(f.input, { key: 'next-request', expectedRevision: 1, objective: '依据旧核验修订合成技能' })
    const next = await f.start()
    expect(skillAuthorHistory(f.repository, next.request.id, next.binding.mandateId).baseline).toMatchObject({ id: candidate.id, checks: [] })
    // A narrowed grant must not disclose an older draft whose original is excluded.
    const mandate = f.repository.mandate(next.binding.mandateId)!
    f.store.db.prepare('UPDATE tacit_mandate SET value=? WHERE id=?').run(JSON.stringify({ ...mandate, sourceIds: ['other-source'] }), mandate.id)
    expect(() => skillAuthorHistory(f.repository, next.request.id, mandate.id)).toThrow(/authorized scope/)
  } finally { f.close() }
})

test('history never presents a candidate generated by the current request as its own baseline', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start()
    await first.read()
    await first.propose()
    expect(skillAuthorHistory(f.repository, first.request.id, first.binding.mandateId).baseline).toBeNull()
  } finally { f.close() }
})

test('continuing authors can read exact later check feedback without changing frozen history or disclosing evaluations', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const check = f.write('later-check', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, status: 'needs_evidence', blockers: ['missing guard'],
      checks: [], gapChecks: [{ questionId: 'selection', citations: [], localitySupported: true }],
      procedureChecks: [], procedureDigest: 'exact-procedure', evaluationAnswers: 'must never escape the projection' })
    const feedback = skillAuthorFeedback(f.repository, author.request.id, author.binding.mandateId, check.id)
    expect(feedback.review).toMatchObject({ id: check.id, status: 'needs_evidence', gapChecks: [{ questionId: 'selection' }] })
    expect(JSON.stringify(feedback)).not.toContain('must never escape')
    expect(skillAuthorHistory(f.repository, author.request.id, author.binding.mandateId).baseline).toBeNull()
    const page = await author.run('tacit_skill_context', { view: 'feedback', reviewRevisionId: check.id, offset: 0, limit: 6000 })
    expect(JSON.stringify(page)).toContain(check.id)
    await expect(author.run('tacit_skill_context', { view: 'feedback' })).rejects.toThrow(/exact/)
    await expect(author.run('tacit_skill_context', { view: 'feedback', reviewRevisionId: check.id, caseId: 'other' })).rejects.toThrow()
    const judgment = f.write('private-evaluation', 'skill_judgment', { answer: 'private' })
    expect(() => skillAuthorFeedback(f.repository, author.request.id, author.binding.mandateId, judgment.id)).toThrow(/independent Skill check/)
    const foreign = f.write('foreign-request-check', 'skill_check', { ...check.value as object, candidateRevisionId: 'not-this-request' })
    expect(() => skillAuthorFeedback(f.repository, author.request.id, author.binding.mandateId, foreign.id)).toThrow(/this authoring request/)
    expect(f.repository.revision(check.id)).toEqual(check)
  } finally { f.close() }
})

test('exact feedback refuses an added check citation outside the author material grant', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const outside = f.write('outside-source', 'material', { ...f.source.value as object, id: 'outside-source' })
    const check = f.write('out-of-scope-check', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, status: 'needs_evidence', blockers: [],
      checks: [], gapChecks: [{ questionId: 'selection', citations: [{ materialRevisionId: outside.id, regionId: 'r', quote: '测试流程需核对条件' }] }] })
    expect(() => skillAuthorFeedback(f.repository, author.request.id, author.binding.mandateId, check.id)).toThrow(/outside.*scope/)
  } finally { f.close() }
})

test('a new narrower authorization hides older drafts with broader material scope', async () => {
  const f = skillFixture({ modern: true })
  try {
    f.repository.authorize({ id: 'expanded-parent', caseId: 'case', objective: '合成扩展范围', sourceIds: ['source', 'extra'],
      operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'human', active: true })
    f.write('case', 'case', { title: '合成业务', mandateId: 'expanded-parent' })
    Object.assign(f.input, { sourceIds: ['source', 'extra'] })
    const first = await f.start()
    await first.read()
    await first.propose()
    Object.assign(f.input, { key: 'narrow-request', expectedRevision: 1, sourceIds: ['source'], objective: '仅使用所选原件修订' })
    const next = await f.start()
    expect(skillAuthorHistory(f.repository, next.request.id, next.binding.mandateId).baseline).toBeNull()
    await expect(next.run('tacit_skill_context', { view: 'history', caseId: 'foreign' })).rejects.toThrow()
    await expect(next.run('tacit_skill_context', { view: 'history', candidateRevisionId: 'arbitrary' })).rejects.toThrow()
  } finally { f.close() }
})

test('explicit author continuation reuses the persisted Session and exact grant while preserving the submitted draft', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read()
    const candidate = await author.propose()
    await author.run('tacit_report', { state: 'ready', summary: '已保存候选，尚未发布' })
    const continued = continueDomainTask(f.runtime, f.repository, 'case', author.ticket.id, '修复历史上下文入口后补做历史核读')
    const assignment = continued.assignments.at(-1)!
    expect(continued.ended).toBeUndefined()
    expect(assignment.id).not.toBe(author.binding.assignmentId)
    f.runtime.engine.assignmentStarted(continued.id, assignment.id)
    f.repository.bind({ ...author.binding, assignmentId: assignment.id })
    expect(f.repository.context(author.binding.sessionId, 'read-resumed', 'author_skill')).toMatchObject({
      sessionId: author.binding.sessionId, mandateId: author.binding.mandateId, skillRequestRevisionId: author.request.id })
    expect(f.repository.revision(candidate.id)).toEqual(candidate)
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_request')).toHaveLength(1)
    f.runtime.engine.stopTicket(continued.id, '人工停止')
    expect(() => continueDomainTask(f.runtime, f.repository, 'case', continued.id, '不得绕过停止')).toThrow(/stopped tasks require/)
  } finally { f.close() }
})

test.each(['blocked', 'failed'] as const)('explicit user continuation delivers the reason after a %s report; ordinary notes stay held', async state => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start()
    await author.run('tacit_report', { state, summary: '等待服务端修复，不重跑已保存片段' })
    const before = f.store.tickets.get(author.ticket.id)!, old = before.assignments.at(-1)!
    const held = f.runtime.engine.note(author.ticket.id, '普通Agent注记')
    expect(held.assignments).toHaveLength(before.assignments.length)
    const input = held.inputs.find(input => input.kind === 'note' && input.text === '普通Agent注记')!
    expect(held.undelivered).not.toContain(input.id)

    const resumed = continueDomainTask(f.runtime, f.repository, 'case', author.ticket.id, '用户明确继续：服务端修复已验证')
    expect(resumed.assignments).toHaveLength(before.assignments.length + 1)
    expect(resumed.assignments.at(-2)).toMatchObject({ id: old.id, state: 'ended', report: { state }, endedReason: 'retried' })
    const reason = resumed.inputs.find(input => input.kind === 'note' && input.text === '用户明确继续：服务端修复已验证')!
    expect(resumed.undelivered).toContain(reason.id)
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_request')).toHaveLength(1)
    const repeated = continueDomainTask(f.runtime, f.repository, 'case', author.ticket.id, '正在接续，无需重复Assignment')
    expect(repeated.assignments).toHaveLength(resumed.assignments.length)
  } finally { f.close() }
})

test('task progress groups revision identities without parsing every historical draft once per Assignment', async () => {
  const f = skillFixture({ modern: true })
  try {
    const first = await f.start(); await first.read(); await first.propose()
    const expected = f.repository.revisions('case').filter(item => item.actor === first.binding.sessionId).map(item => item.id)
    const scan = vi.spyOn(f.repository, 'revisions')
    const projection = f.repository.projections('case').find(item => item.sessionId === first.binding.sessionId)!
    expect(projection.revisionIds).toEqual(expected)
    expect(scan).not.toHaveBeenCalled()
    projection.revisionIds.pop()
    expect(f.repository.projections('case').find(item => item.sessionId === first.binding.sessionId)!.revisionIds).toEqual(expected)
    expect(f.repository.projections('foreign')).toEqual([])
    const load = vi.spyOn(f.store.tickets, 'get')
    withReadProjection(f.repository, () => {
      const original = f.repository.projections('case')[0]!
      const originalStatus = original.status
      original.revisionIds.pop()
      original.status = 'failed'
      expect(f.repository.projections('case')[0]).toMatchObject({ status: originalStatus, revisionIds: expected })
      expect(load).toHaveBeenCalledTimes(1)
      const ticket = load.mock.results[0]!.value
      f.store.tickets.save({ ...ticket, ended: { at: new Date().toISOString(), by: 'human', outcome: 'stopped' } })
      expect(f.repository.projections('case')[0]?.status).toBe('ended')
      expect(load).toHaveBeenCalledTimes(2)
    })
  } finally { f.close() }
})

test('input closure reads one impact snapshot per synchronous check and still sees later evidence changes', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start()
    const scan = vi.spyOn(f.repository, 'revisions')
    const input = currentSkillRequest(f.repository, author.request.id, author.binding.mandateId)
    expect(input.inputDigest).toBe((author.request.value as { inputDigest: string }).inputDigest)
    expect(scan).toHaveBeenCalledTimes(1)
    f.write('source', 'material', { ...f.source.value as object, hash: domainDigest('新证据') })
    expect(() => currentSkillRequest(f.repository, author.request.id, author.binding.mandateId)).toThrow(/stale|revalidation|changes/)
  } finally { f.close() }
})

test.each(['revoked', 'superseded', 'changed-source', 'wrong-case'] as const)('author continuation rejects %s without creating an Assignment', async change => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); await author.propose()
    await author.run('tacit_report', { state: 'ready', summary: '已保存候选' })
    if (change === 'revoked') f.repository.revoke(author.binding.mandateId)
    if (change === 'superseded') f.commands.requestSkill({ ...f.input, key: 'new-request', objective: '新请求', expectedRevision: 1 })
    if (change === 'changed-source') f.write('source', 'material', { ...f.source.value as object, hash: domainDigest('新的原件内容') })
    const before = f.store.tickets.get(author.ticket.id)!
    expect(() => continueDomainTask(f.runtime, f.repository, change === 'wrong-case' ? 'foreign' : 'case', author.ticket.id, '继续')).toThrow()
    expect(f.store.tickets.get(author.ticket.id)).toEqual(before)
  } finally { f.close() }
})
