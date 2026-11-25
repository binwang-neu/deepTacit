/** Material-driven work context. These records never own task or Session state. */
import { z } from 'zod'
import { CitationSchema, ScopeSchema } from '../execution/refs.ts'

const id = z.string().trim().min(1).max(200), text = z.string().trim().min(1).max(4000)
const refs = z.array(id).max(100), citations = z.array(CitationSchema).max(30)
const common = { key: id, title: text.max(200), scope: ScopeSchema,
  basis: z.enum(['material_explicit', 'inference', 'unknown']), uncertainty: text, citations }
export const WorkIdentitySchema = z.object({
  project: id.nullable(), model: id.nullable(), stage: id.nullable(), batch: id.nullable(),
  inspectionBatch: id.nullable(), acceptanceRound: id.nullable(), sopVersion: id.nullable(),
}).strict()
export const WorkTraceSchema = z.object({ ...common, schema: z.literal('deeptacit.work-trace.v1'),
  traceType: z.enum(['requirement_evolution', 'acceptance_instance']), identity: WorkIdentitySchema,
  identityGaps: z.array(text).max(30), relatedTraceRevisionIds: refs,
  identityChange: z.object({ kind: z.enum(['merge', 'split']), previousRevisionIds: refs.min(1), reason: text }).strict().optional(),
}).strict()
export const WorkEventSchema = z.object({ ...common, schema: z.literal('deeptacit.work-event.v1'), traceRevisionId: id,
  eventType: z.enum(['requirement', 'clarification', 'correction', 'implementation_report', 'business_retest',
    'acceptance_started', 'participants_selected', 'record_created', 'records_merged', 'disposition']),
  description: text, participants: z.array(id).max(100), businessTime: z.string().datetime({ offset: true }).nullable(),
  inputs: z.array(text).max(50), outputs: z.array(text).max(50), outcome: z.enum(['reported', 'passed', 'failed', 'unknown']),
}).strict()
export const WorkDecisionSchema = z.object({ ...common, schema: z.literal('deeptacit.work-decision.v1'), traceRevisionId: id,
  eventRevisionIds: refs, question: text, knownConditions: z.array(text).max(50), choice: text,
  statedReason: text.nullable(), outcome: text.nullable(), unresolved: z.array(text).max(30),
}).strict()
export const WorkRelationSchema = z.object({ ...common, schema: z.literal('deeptacit.work-relation.v1'),
  fromRevisionId: id, toRevisionId: id,
  relation: z.enum(['participates', 'produces', 'depends_on', 'supports', 'contradicts', 'corrects', 'replaces', 'verifies', 'precedes', 'possibly_same']),
}).strict()
const cas = { expectedRevision: z.number().int().min(0) }
export const WorkGraphProposalSchema = z.object({ schema: z.literal('deeptacit.work-graph-proposal.v1'),
  traces: z.array(WorkTraceSchema.extend(cas)).max(50), events: z.array(WorkEventSchema.extend(cas)).max(150),
  decisions: z.array(WorkDecisionSchema.extend(cas)).max(50), relations: z.array(WorkRelationSchema.extend(cas)).max(150),
}).strict()
export const WorkRuleSchema = z.object({ schema: z.literal('deeptacit.work-rule.v1'),
  conditions: z.array(text).min(1).max(30), requiredInputs: z.array(text).min(1).max(30), exceptions: z.array(text).max(30),
  guidance: text, validFrom: z.string().datetime({ offset: true }).nullable(), validUntil: z.string().datetime({ offset: true }).nullable(),
}).strict()
export const WorkPurposeSchema = z.enum(['investigation', 'build_work_graph', 'acceptance_precheck', 'implementation_audit'])
export type WorkPurpose = z.infer<typeof WorkPurposeSchema>
export type WorkTrace = z.infer<typeof WorkTraceSchema>
export type WorkEvent = z.infer<typeof WorkEventSchema>
export type WorkDecision = z.infer<typeof WorkDecisionSchema>
export type WorkRelation = z.infer<typeof WorkRelationSchema>
export type WorkGraphProposal = z.infer<typeof WorkGraphProposalSchema>
export type WorkObject = WorkTrace | WorkEvent | WorkDecision | WorkRelation
export const WORK_KINDS = ['work_trace', 'work_event', 'work_decision', 'work_relation'] as const
export type WorkKind = typeof WORK_KINDS[number]
export const graphItems = (graph?: WorkGraphProposal) => graph ? [...graph.traces, ...graph.events, ...graph.decisions, ...graph.relations] : []
