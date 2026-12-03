/** DeepTacit business contracts. None of these records owns an execution loop. */
import { z } from 'zod'
export const DomainId = z.string().min(1).max(200)
export const InvestigationMandateSchema = z.object({
  id: DomainId, caseId: DomainId, objective: z.string().trim().min(1).max(8000),
  sourceIds: z.array(DomainId).max(10000), coordinationOnly: z.literal(true).optional(),
  parentId: DomainId.optional(),
  reviewApprovalId: DomainId.optional(),
  operations: z.array(z.enum(['read', 'propose', 'verify', 'author_skill', 'consume_skill', 'check_skill', 'judge_skill'])).min(1),
  budgetId: DomainId, actor: z.string().trim().min(1).max(200), active: z.boolean(),
}).strict().superRefine((value, ctx) => {
  if (!value.sourceIds.length && !value.coordinationOnly) ctx.addIssue({ code: 'custom', path: ['sourceIds'], message: 'Empty sources only permit coordination' })
})
export type InvestigationMandate = z.infer<typeof InvestigationMandateSchema>
export const EventKind = z.enum(['source.observed', 'delegation.submitted', 'investigation.requested', 'material.changed', 'candidate.submitted', 'verification.submitted', 'review.recorded', 'skill.requested', 'skill.candidate_submitted', 'skill.trial_requested', 'skill.trial_submitted', 'skill.check_requested', 'skill.check_submitted', 'skill.suite_frozen', 'skill.judgment_requested', 'skill.judgment_submitted'])
export const EventSchema = z.object({
  id: DomainId, caseId: DomainId, mandateId: DomainId, kind: EventKind,
  objectId: DomainId, revision: z.number().int().positive(), causeId: DomainId.optional(),
  source: z.enum(['user', 'material', 'agent', 'expert']), actor: DomainId,
  at: z.string().datetime(), summary: z.string().min(1).max(2000),
}).strict()
export type TacitDomainEvent = z.infer<typeof EventSchema>
export interface TaskBinding {
  ticketId: string; assignmentId: string; sessionId: string; caseId: string; mandateId: string
  matterId: string; role: 'investigator' | 'verifier' | 'skill_author' | 'skill_consumer' | 'skill_checker' | 'skill_judge'; skillReviewRequestRevisionId?: string; skillRequestRevisionId?: string; skillTrialRequestRevisionId?: string; inputSnapshot: string
  sourceIds?: string[]
  knowledgeReferenceIds?: string[]
  reportReferenceIds?: string[]
  revalidationRevisionId?: string
}
export interface DomainToolContext extends TaskBinding { idempotencyKey: string }
export type ObjectKind = 'case_title' | 'knowledge_lifecycle' | 'source_observation' | 'source_observation_message' | 'source_observation_review' | 'delegation' | 'delegation_message' | 'work_pilot_review' | 'work_trace' | 'work_event' | 'work_decision' | 'work_relation' | 'case' | 'material' | 'candidate' | 'verification' | 'review' | 'publication' | 'matter' | 'knowledge' | 'artifact' | 'question' | 'answer' | 'skill_request' | 'skill_draft' | 'skill_check_draft' | 'skill_spec' | 'skill_capability_bundle' | 'skill_change_set' | 'skill_registry_entry' | 'skill_candidate' | 'skill_trial_request' | 'skill_trial' | 'skill_check_request' | 'skill_check' | 'skill_suite' | 'skill_judgment_request' | 'skill_judgment'
export interface DomainRevision {
  id: string; caseId: string; objectId: string; kind: ObjectKind; revision: number; digest: string
  inputSnapshot: string; actor: string; origin: 'user' | 'agent' | 'expert' | 'legacy'
  at: string; value: unknown
}

/** An independent-assurance receipt keeps its target and cause set immutable. */
export function unchangedRevalidation(revision: DomainRevision) {
  if (revision.kind === 'candidate')
    return (revision.value as { unchangedRevalidation?: { targetRevisionId: string; changeDigest: string } } | null)?.unchangedRevalidation
}
export interface RunProjection {
  caseId: string; ticketId: string; assignmentId?: string; sessionId?: string
  status: 'pending' | 'running' | 'waiting' | 'ended' | 'completed' | 'blocked' | 'failed'; reason?: string
  revisionIds: string[]
}
