import { expect, test, vi } from 'vitest'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { prepareDiscovery } from './fixtures/tacit/discovery.ts'
import type { Finding } from '../src/tacit/execution/types.ts'
import { ScopeSchema } from '../src/tacit/execution/types.ts'
import { SkillSpecSchema, type SkillSpec } from '../src/tacit/skills/contracts.ts'
import { skillDraft, saveSkillDraftBatch, draftScopeRepair } from '../src/tacit/skills/drafts.ts'
import { skillScopeGuidance } from '../src/tacit/skills/scope.ts'
import { continueSkillRepair, skillTaskRepairs } from '../src/tacit/domain/skill-recovery.ts'
import { delegationContinuationSection } from '../src/tacit/domain/delegation-continuation.ts'
import { workbenchStatus } from '../src/tacit/domain/workbench-view.ts'
import { renderCurrentWorkStatus } from '../src/tacit/workbench-status.ts'

async function multiProcess() {
  const f = skillFixture({ modern: true })
  const { knowledge } = prepareDiscovery(f)
  const scopes = ['生产与科研', '生产', '科研'].map(process => ({ ...f.spec.scope, process, product: '测试产品', stage: process, sopVersion: process }))
  const knowledgeItems = scopes.map((scope, i) => f.write('knowledge-' + i, 'knowledge', { ...knowledge.value as Finding, scope }))
  f.input.knowledgeRevisionIds = knowledgeItems.map(item => item.id)
  f.spec.scope = { ...f.spec.scope, process: '生产与科研', product: '测试产品' }
  f.spec.rules[0]!.knowledgeRevisionIds = knowledgeItems.map(item => item.id)
  const w = await f.start(), { inputs, outputs, rules, steps, questions, procedure, ...header } = f.spec
  let revision = saveSkillDraftBatch(f.repository, { ...w.binding, idempotencyKey: 'save' }, 'save', 0,
    [{ section: 'header', value: header }, ...Object.entries({ inputs, outputs, rules, steps, questions }).flatMap(([section, values]) => values.map(value => ({ section, value })))])
  if (procedure) {
    for (const flow of procedure.flows) {
      const parts = [{ section: 'procedure-flow', value: { id: flow.id, entryNodeId: flow.entryNodeId } },
        ...Object.entries({ 'procedure-condition': flow.conditions, 'procedure-node': flow.nodes, 'procedure-edge': flow.edges,
          'procedure-completion': flow.completionCriteria, 'procedure-path': flow.paths })
          .flatMap(([section, values]) => values.map(value => ({ section, flowId: flow.id, value })))]
      for (let i = 0; i < parts.length; i += 12) revision = saveSkillDraftBatch(f.repository, { ...w.binding, idempotencyKey: 'proc' }, 'proc-' + i, revision.revision, parts.slice(i, i + 12))
    }
  }
  return { f, w, revision, knowledgeItems, scopes }
}

test('multi-process v3 draft recovers with one immutable header edit, preserves exact scopes/inferences, and commits through original evidence gates', async () => {
  const { f, w, revision, knowledgeItems, scopes } = await multiProcess()
  try {
    const args = { key: 'commit', expectedDraftRevision: revision.revision, expectedRevision: 0 }
    await expect(w.run('tacit_skill_draft_commit', args)).rejects.toThrow(/scope must preserve/)
    const context = { ...w.binding, idempotencyKey: 'read' }
    expect(skillDraft(f.repository, context)!.id).toBe(revision.id)
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_candidate')).toHaveLength(0)
    const summary = await w.run('tacit_skill_draft', {}) as { scopeRepair: { routingScope: unknown } }
    const guidance = skillScopeGuidance(knowledgeItems)
    expect(summary.scopeRepair.routingScope).toEqual(guidance.routingScope)
    expect(guidance.routingScope).toMatchObject({ process: '', product: '测试产品', stage: '', sopVersion: '' })
    const repaired = await w.run('tacit_skill_draft_repair_scope', { key: 'repair', expectedRevision: revision.revision }) as { revision: number }
    expect(await w.run('tacit_skill_draft_repair_scope', { key: 'repair', expectedRevision: revision.revision })).toEqual(repaired)
    const saved = skillDraft(f.repository, context)!
    expect(saved.revision).toBe(revision.revision + 1)
    expect({ ...saved.value as object, header: undefined }).toEqual({ ...revision.value as object, header: undefined })
    expect(draftScopeRepair(f.repository, saved)).toBeUndefined()
    await expect(w.run('tacit_skill_draft_repair_scope', { key: 'stale', expectedRevision: revision.revision })).rejects.toThrow(/conflict/)
    const commit = { ...args, expectedDraftRevision: saved.revision }
    await expect(w.run('tacit_skill_draft_commit', commit)).rejects.toThrow(/Read every cited/)
    await w.read()
    const candidate = await w.run('tacit_skill_draft_commit', commit) as { value: { specRevisionId: string } }
    const spec = (f.repository.revision(candidate.value.specRevisionId)!.value as { spec: SkillSpec }).spec
    expect(spec.scope).toEqual(guidance.routingScope)
    expect(spec.rules[0]!.sourceScopes).toEqual(knowledgeItems.map((item, i) => ({ knowledgeRevisionId: item.id, scope: scopes[i] })))
    expect(spec.rules[0]!.nature).toBe('inference')
    expect(spec.procedure).toEqual(f.spec.procedure)
    for (const item of knowledgeItems) expect(f.repository.revision(item.id)).toEqual(item)
    expect(f.repository.revision(revision.id)).toEqual(revision)
  } finally { f.close() }
})

test('DeepTacit diagnoses and resumes the same blocked author; stale, duplicate, paused, unknown and foreign commands cannot restart it', async () => {
  const { f, w, revision } = await multiProcess()
  try {
    await w.run('tacit_report', { state: 'blocked', summary: '提交范围冲突' })
    const before = f.store.tickets.get(w.ticket.id)!
    const plans = skillTaskRepairs(f.runtime, f.repository, f.ledger, 'case')
    expect(plans).toHaveLength(1)
    const plan = plans[0]!
    expect(skillTaskRepairs(f.runtime, f.repository, f.ledger, 'foreign')).toEqual([])
    const state = { revision: 'fixture', paused: false, readOnly: false, configured: true, materials: 1, activeCalls: 0,
      tasks: 1, runningTasks: 0, failed: false, unresolvedUnknown: false, results: 1, questions: 0, published: 0, needsRevalidation: false,
      delegation: { state: 'active' as const, hasReply: true }, skillRepairs: plans }
    expect(renderCurrentWorkStatus(workbenchStatus(state, 'case'))).toContain('在工作详情的“修复与续跑”中')
    expect(delegationContinuationSection(state, { id: 'case' } as never, 'csrf')).toContain('修复草稿并继续')
    const input = { key: 'continue', caseId: 'case', ticketId: w.ticket.id, draftRevisionId: revision.id, actor: 'human' }
    expect(() => continueSkillRepair(f.runtime, f.repository, f.ledger, { ...input, draftRevisionId: 'stale' })).toThrow(/已变化/)
    const settings = f.store.settings()
    const pause = vi.spyOn(f.store, 'settings').mockReturnValue({ ...settings, paused: true })
    expect(() => continueSkillRepair(f.runtime, f.repository, f.ledger, input)).toThrow(/暂停/)
    pause.mockRestore()
    const budget = { id: 'budget', caseId: 'case', mode: 'meter-only', maxCalls: 100, maxInputTokens: 10000, maxOutputTokens: 10000 }
    f.ledger.configure(budget as never)
    f.ledger.reserve({ callId: 'unknown', caseId: 'case', budgetId: 'budget', sessionId: w.binding.sessionId }, 10, 5)
    f.ledger.dispatch('unknown', 'fixture', 'fixture'); f.ledger.unknown('unknown')
    expect(() => continueSkillRepair(f.runtime, f.repository, f.ledger, input)).toThrow(/未知调用/)
    expect(f.ledger.call('unknown')!.retryAuthorization).toBeUndefined()
    f.ledger.authorizeUnknownRetry('unknown', 'human', 'synthetic explicit consent')
    const result = continueSkillRepair(f.runtime, f.repository, f.ledger, input)
    expect(result.caseId).toBe('case')
    expect(continueSkillRepair(f.runtime, f.repository, f.ledger, input)).toEqual(result)
    const resumed = f.store.tickets.get(w.ticket.id)!
    expect(resumed.assignments).toHaveLength(before.assignments.length + 1)
    expect(resumed.assignments.at(-2)!.report!.state).toBe('blocked')
    expect(f.repository.revision(revision.id)).toEqual(revision)
    expect(skillTaskRepairs(f.runtime, f.repository, f.ledger, 'case')).toEqual([])
    expect(() => continueSkillRepair(f.runtime, f.repository, f.ledger, { ...input, key: 'duplicate' })).toThrow(/已变化/)
  } finally { f.close() }
})

test('empty process is limited to v3 Skill routing; legacy and source knowledge retain the original scope contract', () => {
  const f = skillFixture()
  try {
    expect(() => ScopeSchema.parse({ ...f.spec.scope, process: '' })).toThrow()
    expect(() => SkillSpecSchema.parse({ ...f.spec, scope: { ...f.spec.scope, process: '' } })).toThrow(/Legacy/)
  } finally { f.close() }
})
