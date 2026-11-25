/** Pilot configuration and final human business acceptance. No orchestration or model calls. */
import { z } from 'zod'
import { HostSignatureSchema, storedSignature } from '../domain/access.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import { revisionChanges } from '../domain/impact.ts'
import { claimTargets, validateChecks, type ClaimCheck } from '../domain/publication.ts'
import { requestSkill } from '../skills/service.ts'
import type { DomainRevision } from '../domain/contracts.ts'
import type { Output } from '../execution/types.ts'
import type { WorkEvent, WorkTrace } from './contracts.ts'
import { BudgetLedger, realModelCall } from '../domain/budget.ts'

export const PILOT_CAPABILITIES = ['acceptance-precheck', 'implementation-audit'] as const
export const PILOT_OBJECTIVE = `为集成电路生产编制两个辅助判断能力。同一 Bundle 的两个步骤 ID 必须为 acceptance-precheck、implementation-audit，分别声明 inputKeys、outputKeys。
acceptance-precheck：按本次实际选择的参验者、阶段、批次、验收轮次核对记录缺项、重复、混用和版本冲突；未知必须追问，不能默认固定岗位或把过程记录当正式报告。
implementation-audit：还原业务要求与更正，逐项对应实施说明、业务复测及未关闭事项；不把自报完成、图确认或按钮出现当业务验收通过。
两项均给出具体建议、证据和缺口，不执行生产操作。关键规则未核定时保留限制，不编造业务事实。`

const id = z.string().trim().min(1).max(200), text = z.string().trim().min(1).max(4000)
export const WorkSkillRequestCommand = z.object({ key: id, caseId: id, expectedRevision: z.number().int().min(0),
  knowledgeRevisionIds: z.array(id).min(1).max(100), actor: id }).strict()
export function requestWorkSkills(repository: DomainRepository, raw: unknown) {
  const input = WorkSkillRequestCommand.parse(raw)
  return requestSkill(repository, { ...input, name: 'deeptacit-ic-acceptance-work', objective: PILOT_OBJECTIVE,
    outputMode: 'pack', pilot: 'ic-acceptance.v1' })
}
const measurement = z.number().finite().min(0)
export const WorkPilotReviewCommand = z.object({ key: id, caseId: id, candidateRevisionId: id,
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), expectedRevision: z.number().int().min(0), actor: id,
  evaluationSuiteRevisionId: id.optional(), referenceAnswersReviewed: z.boolean().default(false),
  decision: z.enum(['approve', 'reject', 'needs_evidence']), reason: text, signature: HostSignatureSchema,
  examples: z.array(z.object({ traceRevisionId: id, trialRevisionId: id, usable: z.boolean(), criticalErrors: z.number().int().min(0),
    withoutSkillMs: measurement, withSkillMs: measurement, manualEditsBefore: measurement.int(), manualEditsAfter: measurement.int(),
    omissions: z.array(text).max(30), falsePositives: z.array(text).max(30), explanation: text }).strict()).max(30),
}).strict()

/** Material-backed machine verification is distinct from the human judgment below. */
function verifiedGraphRevision(repository: DomainRepository, caseId: string, revisionId: string) {
  const revision = repository.revision(revisionId)
  if (!revision || revision.caseId !== caseId || repository.latest(caseId, revision.objectId)?.id !== revision.id || revisionChanges(repository, caseId, revision.id).length) return false
  return repository.revisions(caseId).some(candidate => {
    const value = candidate.value as { graphRevisionIds?: string[]; output?: Output }
    if (candidate.kind !== 'candidate' || !value.graphRevisionIds?.includes(revisionId) || !value.output) return false
    const check = repository.latest(caseId, 'verification-' + candidate.id)
    const verification = check?.value as { verdict: string; checks: ClaimCheck[] } | undefined
    if (!check || check.actor === candidate.actor || check.inputSnapshot !== candidate.inputSnapshot || verification?.verdict !== 'supported'
      || repository.latest(caseId, candidate.objectId)?.id !== candidate.id || revisionChanges(repository, caseId, candidate.id).length
      || revisionChanges(repository, caseId, check.id).length) return false
    try { validateChecks(value.output, 'supported', verification.checks); return claimTargets(value.output).length > 0 } catch { return false }
  })
}

export function reviewWorkPilot(repository: DomainRepository, raw: unknown) {
  const input = WorkPilotReviewCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'work-pilot-review:' + input.key, input, () => {
    const candidate = repository.revision(input.candidateRevisionId), value = candidate?.value as { requestRevisionId?: string } | undefined
    const request = value?.requestRevisionId ? repository.revision(value.requestRevisionId) : undefined
    if (candidate?.kind !== 'skill_candidate' || candidate.caseId !== input.caseId || candidate.digest !== input.expectedDigest
      || repository.latest(input.caseId, candidate.objectId)?.id !== candidate.id || (request?.value as { pilot?: string })?.pilot !== 'ic-acceptance.v1')
      throw new Error('Final pilot review requires the exact current pilot Skill candidate')
    const dependencies = new Set<string>(), types: string[] = [], all = repository.revisions(input.caseId), ledger = new BudgetLedger(repository.store)
    if (new Set(input.examples.map(example => example.traceRevisionId)).size !== input.examples.length) throw new Error('Business examples must reference distinct traces')
    if (new Set(input.examples.map(example => example.trialRevisionId)).size !== input.examples.length) throw new Error('Each business example requires a separate attributed trial')
    for (const example of input.examples) {
      const trace = repository.revision(example.traceRevisionId), trial = repository.revision(example.trialRevisionId)
      if (trace?.kind !== 'work_trace' || trace.caseId !== input.caseId || trial?.kind !== 'skill_trial' || trial.caseId !== input.caseId)
        throw new Error('Business examples need this case’s exact trace and actual trial output')
      dependencies.add(trace.id); dependencies.add(trial.id)
      const context = trace.value as WorkTrace
      types.push(context.traceType)
      if (input.decision !== 'approve') continue
      if (context.basis !== 'material_explicit' || !context.citations.length || !verifiedGraphRevision(repository, input.caseId, trace.id))
        throw new Error('Business instance needs current independently verified original evidence')
      const trialValue = trial.value as { requestRevisionId: string; candidateRevisionId: string; mode: string; modelTransport: string; modelCallIds: string[]; execution: { sessionId: string } }
      const trialRequest = repository.revision(trialValue.requestRevisionId), trialContext = (trialRequest?.value as { workContext?: { traceRevisionId: string } })?.workContext
      if (trialRequest?.caseId !== input.caseId || trialRequest.kind !== 'skill_trial_request' || trialContext?.traceRevisionId !== trace.id)
        throw new Error('Business trial must consume the exact reviewed work trace')
      if (trialValue.candidateRevisionId !== candidate.id || trialValue.mode !== 'loaded' || trialValue.modelTransport !== 'network'
        || revisionChanges(repository, input.caseId, trial.id).length || !trialValue.modelCallIds.length
        || trialValue.modelCallIds.some(id => { const call = ledger.call(id); return !call || !realModelCall(call)
          || call.caseId !== input.caseId || call.sessionId !== trialValue.execution?.sessionId || call.sessionId !== trial.actor }))
        throw new Error('Business acceptance requires real settled model trials of this candidate')
      const events = all.filter(item => item.kind === 'work_event' && (item.value as WorkEvent).traceRevisionId === trace.id
        && verifiedGraphRevision(repository, input.caseId, item.id))
      const observed = new Set(events.map(item => (item.value as WorkEvent).eventType))
      const required = context.traceType === 'acceptance_instance' ? ['acceptance_started', 'participants_selected', 'record_created']
        : ['requirement', 'implementation_report']
      if (required.some(type => !observed.has(type as WorkEvent['eventType'])) || context.traceType === 'requirement_evolution'
        && !['business_retest', 'correction', 'clarification'].some(type => observed.has(type as WorkEvent['eventType'])))
        throw new Error('Business example lacks the required original event chain')
      if (context.traceType === 'acceptance_instance' && ['project', 'stage', 'batch', 'acceptanceRound'].some(field => !context.identity[field as keyof WorkTrace['identity']]))
        throw new Error('Actual acceptance instance still lacks its identity or round')
      for (const event of events) dependencies.add(event.id)
      if (!example.usable || example.criticalErrors || !example.withSkillMs || !example.withoutSkillMs) throw new Error('Business acceptance cannot contain unusable examples or critical errors')
    }
    if (input.decision === 'approve' && (revisionChanges(repository, input.caseId, candidate.id).length
      || ['acceptance_instance', 'requirement_evolution'].some(type => types.filter(item => item === type).length < 3)))
      throw new Error('Final approval requires three real examples of each capability and current inputs')
    if (input.decision === 'approve') {
      const suite = input.evaluationSuiteRevisionId ? repository.revision(input.evaluationSuiteRevisionId) : undefined
      if (!input.referenceAnswersReviewed || suite?.kind !== 'skill_suite' || suite.caseId !== input.caseId
        || (suite.value as { candidateRevisionId?: string }).candidateRevisionId !== candidate.id || revisionChanges(repository, input.caseId, suite.id).length)
        throw new Error('Final review must include the exact evaluation suite and its provisional reference answers')
      dependencies.add(suite.id)
    }
    const { signature, ...command } = input
    const result = repository.write({ key: 'work-pilot-review:' + input.key, caseId: input.caseId,
      objectId: 'work-pilot-review-' + candidate.id, kind: 'work_pilot_review', expectedRevision: input.expectedRevision,
      inputSnapshot: candidate.digest, actor: input.actor, origin: 'expert', value: { ...command, signature: storedSignature(signature),
        dependencies: [...dependencies].sort(), expertConfirmation: input.decision === 'approve' } })
    repository.store.db.prepare('INSERT INTO tacit_signature_audit VALUES(?,?,?,?)').run(result.id, signature.principalId, signature.peerId, JSON.stringify(signature))
    return result
  })
}

export function requireWorkPilotApproval(repository: DomainRepository, candidate: DomainRevision): DomainRevision | undefined {
  const request = repository.revision((candidate.value as { requestRevisionId: string }).requestRevisionId)
  if (!(request?.value as { pilot?: string })?.pilot) return undefined
  const review = repository.latest(candidate.caseId, 'work-pilot-review-' + candidate.id)
  if (!review || review.origin !== 'expert' || (review.value as { decision?: string }).decision !== 'approve'
    || revisionChanges(repository, candidate.caseId, review.id).length) throw new Error('Pilot business acceptance is incomplete or stale')
  return review
}
