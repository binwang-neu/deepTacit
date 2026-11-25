/** Targeted author guidance references existing immutable failures; it is not evidence of rule correctness. */
import { z } from 'zod'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import { SkillSpecSchema, type SkillCandidate } from './contracts.ts'
import { BudgetLedger } from '../domain/budget.ts'
const id = z.string().trim().min(1).max(200)
export const SkillRevisionFeedbackCommand = z.object({ trialRevisionId: id,
  issue: z.enum(['task_boundary_mismatch', 'rule_application', 'condition_or_path', 'tool_dependency']),
  ruleIds: z.array(id).max(100), flowIds: z.array(id).min(1).max(100),
  conditionIds: z.array(id).max(100), pathIds: z.array(id).max(100),
}).strict()
export type SkillRevisionFeedbackCommand = z.infer<typeof SkillRevisionFeedbackCommand>
export const SkillRevisionFeedback = z.object({ schema: z.literal('deeptacit.skill-revision-feedback.v1'),
  basis: z.literal('engineering_diagnosis_not_business_truth'), trialRevisionId: id, trialDigest: z.string().regex(/^[a-f0-9]{64}$/),
  candidateRevisionId: id, requestRevisionId: id, issue: SkillRevisionFeedbackCommand.shape.issue,
  ruleIds: z.array(id), flowIds: z.array(id), conditionIds: z.array(id), pathIds: z.array(id),
  observed: z.object({ decision: z.string().nullable(), programChecks: z.record(z.string(), z.boolean()) }).strict(),
  isolation: z.literal('non_frozen_trial_metadata_only'), digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
export function bindSkillRevisionFeedback(repository: DomainRepository, caseId: string, lineageId: string, raw: SkillRevisionFeedbackCommand) {
  const input = SkillRevisionFeedbackCommand.parse(raw), trial = repository.revision(input.trialRevisionId)
  if (trial?.caseId !== caseId || trial.kind !== 'skill_trial') throw new Error('Repair feedback requires an exact same-case consumer result')
  const value = trial.value as { candidateRevisionId: string; requestRevisionId: string; response?: { decision: string }; programChecks: Record<string, boolean>;
    execution: { sessionId: string }; modelCallIds: string[] }
  const ledger = new BudgetLedger(repository.store)
  if (!value.execution?.sessionId || trial.actor !== value.execution.sessionId || !value.modelCallIds?.length
    || value.modelCallIds.some(id => { const call = ledger.call(id); return !call || call.state !== 'settled' || call.completionStatus || call.sessionId !== value.execution.sessionId }))
    throw new Error('Repair feedback requires recorded successful consumer execution')
  const request = repository.revision(value.requestRevisionId), requestValue = request?.value as { evaluation?: unknown; candidateRevisionId?: string } | undefined
  const candidate = repository.revision(value.candidateRevisionId), candidateValue = candidate?.value as SkillCandidate | undefined
  const authorRequest = candidateValue ? repository.revision(candidateValue.requestRevisionId) : undefined
  if (request?.caseId !== caseId || request.kind !== 'skill_trial_request' || requestValue?.evaluation
    || candidate?.caseId !== caseId || candidate.kind !== 'skill_candidate' || requestValue?.candidateRevisionId !== candidate.id
    || authorRequest?.kind !== 'skill_request' || authorRequest.caseId !== caseId
    || (authorRequest?.value as { lineageId?: string })?.lineageId !== lineageId)
    throw new Error('Repair feedback cannot use holdout outputs, another lineage or another case')
  const spec = SkillSpecSchema.parse((repository.revision(candidateValue!.specRevisionId)?.value as { spec: unknown }).spec)
  const flows = spec.procedure?.flows.filter(flow => input.flowIds.includes(flow.id)) ?? []
  if (input.flowIds.some(id => !flows.some(flow => flow.id === id)) || input.ruleIds.some(id => !spec.rules.some(rule => rule.id === id))
    || input.pathIds.some(id => !flows.some(flow => flow.paths.some(path => path.id === id)))
    || input.conditionIds.some(id => !flows.some(flow => flow.conditions.some(condition => condition.id === id))))
    throw new Error('Repair targets must resolve to exact rules and procedure elements')
  const data = { schema: 'deeptacit.skill-revision-feedback.v1', basis: 'engineering_diagnosis_not_business_truth',
    ...input, trialDigest: trial.digest, candidateRevisionId: candidate.id, requestRevisionId: request.id,
    observed: { decision: value.response?.decision ?? null, programChecks: value.programChecks }, isolation: 'non_frozen_trial_metadata_only' }
  return SkillRevisionFeedback.parse({ ...data, digest: domainDigest(data) })
}
