import { TrialIdentity } from './run-identity-schema.ts'
/** Versioned skill domain payloads. These are artifacts, never execution state machines. */
import { z } from 'zod'
import { WorkRuleSchema, WorkTraceSchema, WorkEventSchema, WorkDecisionSchema, WorkRelationSchema } from '../work-graph/contracts.ts'
import { ScopeSchema } from '../execution/types.ts'
import { DiscoverySchema } from '../domain/discovery.ts'
import { safeText } from '../data-policy.ts'
import { ProcedureSchema, ProcedureDecision, ProcedureToolName, procedureReferenceErrors, CONSUMER_OUTPUT_PROTOCOL } from './procedure.ts'
import { EvaluationLineage } from '../evaluation/lineage.ts'
import { TrialGapHandling } from './gap-handling.ts'
import { SkillRevisionFeedback, SkillRevisionFeedbackCommand } from './revision-feedback.ts'
import { SkillDeliveryContract, deliveryReferenceErrors, DELIVERY_COMPILER, PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER, DeliveryPolicy } from './deliverables.ts'

export const LEGACY_SKILL_COMPILER = 'deeptacit.skill-compiler.v1'
export const CAPABILITY_SKILL_COMPILER = 'deeptacit.skill-compiler.v2'
export const SKILL_COMPILER = 'deeptacit.skill-compiler.v3'
export const SKILL_TARGET = 'harness@0.2.1-alpha.2'
const id = z.string().trim().min(1).max(200)
const text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Skill text contains sensitive content')
const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
export const SkillName = z.string().regex(/^deeptacit-[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64)
const field = z.object({ key, description: text, required: z.boolean() }).strict()
export const SkillCitation = z.object({ materialRevisionId: id, regionId: id, quote: text.max(2000) }).strict()
export const SkillGapImpact = z.object({ schema: z.literal('deeptacit.gap-impact.v1'),
  resolution: z.enum(['investigate', 'runtime', 'capability', 'release']), capabilityKeys: z.array(key).min(1).max(100),
  pathIds: z.array(key).max(300), conditionIds: z.array(key).max(100), rationale: text,
  attempts: z.array(z.object({ query: text, outcome: text }).strict()).min(1).max(20),
}).strict()
export const SkillRule = z.object({ id: key, condition: text, instruction: text, exceptions: z.array(text).max(20),
  discoveryReferences: z.array(z.object({ knowledgeRevisionId: id, discovery: DiscoverySchema }).strict()).max(20).optional(),
  nature: z.enum(['evidence_based', 'inference']), critical: z.boolean(), knowledgeRevisionIds: z.array(id).min(1).max(20),
  citations: z.array(SkillCitation).min(1).max(20),
  evidenceSources: z.array(z.object({ materialRevisionId: id, sourceId: id, title: text, hash: z.string().regex(/^[a-f0-9]{64}$/),
    regionId: id, locator: text, quote: text.max(2000) }).strict()).min(1).max(20).optional(),
  sourceScopes: z.array(z.object({ knowledgeRevisionId: id, scope: ScopeSchema }).strict()).min(1).max(20).optional(),
  workContext: z.array(z.object({ knowledgeRevisionId: id, graphRevisionIds: z.array(id).min(1).max(100), rule: WorkRuleSchema.optional() }).strict()).max(20).optional() }).strict()
export const SkillSpecSchema = z.object({ schema: z.enum(['deeptacit.skill-spec.v1', 'deeptacit.skill-spec.v2', 'deeptacit.skill-spec.v3']), name: SkillName, title: text.max(160),
  description: text.max(1000), purpose: text, scope: ScopeSchema.extend({ process: z.string().max(200) }), level: z.literal('advisory'),
  appliesTo: z.array(text).min(1).max(20), notApplicableTo: z.array(text).min(1).max(20),
  inputs: z.array(field).min(1).max(30), outputs: z.array(field).min(1).max(30),
  rules: z.array(SkillRule).min(1).max(100),
  steps: z.array(z.object({ id: key, instruction: text, ruleIds: z.array(key).min(1).max(20), inputKeys: z.array(key).max(30), outputKeys: z.array(key).min(1).max(30).optional() }).strict()).min(1).max(100),
  questions: z.array(z.object({ id: key, question: text, reason: text, blocking: z.boolean(), inputKey: key.optional(), ruleIds: z.array(key).max(20), impact: SkillGapImpact.optional() }).strict()).max(100),
  limitations: z.array(text).min(1).max(30),
  toolDependencies: z.array(z.object({ name: ProcedureToolName, reason: text, required: z.boolean() }).strict()).max(20),
  procedure: ProcedureSchema.optional(),
  delivery: SkillDeliveryContract.optional(),
}).strict().superRefine((spec, ctx) => {
  if (spec.delivery) {
    if (spec.schema !== 'deeptacit.skill-spec.v3') ctx.addIssue({ code: 'custom', path: ['delivery'], message: 'Delivery contracts require skill-spec.v3' })
    for (const message of deliveryReferenceErrors(spec.delivery, spec)) ctx.addIssue({ code: 'custom', path: ['delivery'], message })
  }
  if (spec.schema !== 'deeptacit.skill-spec.v3' && !spec.scope.process)
    ctx.addIssue({ code: 'custom', path: ['scope', 'process'], message: 'Legacy Skills require a process scope' })
  if (spec.schema !== 'deeptacit.skill-spec.v1' && (!spec.procedure || spec.steps.some(step => !step.outputKeys?.length)))
    ctx.addIssue({ code: 'custom', path: ['procedure'], message: 'v2 Skills require an explicit procedure and capability output contracts' })
  if (spec.schema === 'deeptacit.skill-spec.v1' && spec.procedure)
    ctx.addIssue({ code: 'custom', path: ['schema'], message: 'Structured procedures require skill-spec.v2' })
  if (spec.schema !== 'deeptacit.skill-spec.v3' && (spec.questions.some(item => item.impact) || spec.rules.some(item => item.discoveryReferences)))
    ctx.addIssue({ code: 'custom', message: 'Discovery and scoped gaps require skill-spec.v3' })
  if (spec.schema === 'deeptacit.skill-spec.v3') {
    for (const question of spec.questions) for (const message of scopedGapErrors(spec, question))
      ctx.addIssue({ code: 'custom', path: ['questions', question.id], message })
  }
  if (spec.procedure) for (const message of procedureReferenceErrors(spec.procedure, spec))
    ctx.addIssue({ code: 'custom', path: ['procedure'], message })
  if (Object.values(spec.scope).some(value => safeText(value) !== value))
    ctx.addIssue({ code: 'custom', path: ['scope'], message: 'Skill scope contains sensitive content' })
  for (const group of ['inputs', 'outputs', 'rules', 'steps', 'questions'] as const) {
    const keys = spec[group].map(item => 'key' in item ? item.key : item.id)
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: [group], message: 'Duplicate skill identifiers' })
  }
  const rules = new Set(spec.rules.map(rule => rule.id)), inputs = new Set(spec.inputs.map(input => input.key)), outputs = new Set(spec.outputs.map(output => output.key))
  for (const [index, step] of spec.steps.entries()) if (step.ruleIds.some(id => !rules.has(id)) || step.inputKeys.some(id => !inputs.has(id)) || step.outputKeys?.some(id => !outputs.has(id)))
    ctx.addIssue({ code: 'custom', path: ['steps', index], message: 'Unknown rule or input reference' })
  for (const [index, question] of spec.questions.entries()) if (question.ruleIds.some(id => !rules.has(id)) || question.inputKey && !inputs.has(question.inputKey))
    ctx.addIssue({ code: 'custom', path: ['questions', index], message: 'Unknown question dependency' })
  if (spec.rules.some(rule => !spec.steps.some(step => step.ruleIds.includes(rule.id))))
    ctx.addIssue({ code: 'custom', path: ['rules'], message: 'Every rule requires a workflow step' })
})
export type SkillSpec = z.infer<typeof SkillSpecSchema>
export const SkillRequestCommand = z.object({ key: id, caseId: id, name: SkillName, expectedRevision: z.number().int().min(0),
  deliveryPolicy: DeliveryPolicy.optional(),
  revisionFeedback: SkillRevisionFeedbackCommand.optional(),
  objective: text, knowledgeRevisionIds: z.array(id).min(1).max(100), sourceIds: z.array(id).min(1).max(10000).optional(), actor: text.max(200),
  discoveryPolicy: z.literal('evidence-discovery.v1').optional(), lineageRevisionId: id.optional(), outputMode: z.enum(['single', 'pack']).default('single'), pilot: z.literal('ic-acceptance.v1').optional() }).strict()
const SkillRequestCommon = { discoveryPolicy: z.literal('evidence-discovery.v1').optional(), pilot: z.literal('ic-acceptance.v1').optional(), name: SkillName, objective: text, matterId: id, knowledgeRevisionIds: z.array(id).min(1).max(100),
  sourceIds: z.array(id).min(1), inputDigest: z.string().regex(/^[a-f0-9]{64}$/), target: z.literal(SKILL_TARGET), status: z.literal('requested') } as const
export const SkillRequestSchema = z.discriminatedUnion('schema', [
  z.object({ schema: z.literal('deeptacit.skill-request.v1'), ...SkillRequestCommon, compiler: z.literal(LEGACY_SKILL_COMPILER) }).strict(),
  z.object({ schema: z.literal('deeptacit.skill-request.v2'), ...SkillRequestCommon, compiler: z.enum([CAPABILITY_SKILL_COMPILER, SKILL_COMPILER, DELIVERY_COMPILER, PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER]),
    deliveryPolicy: DeliveryPolicy.optional(),
    revisionFeedback: SkillRevisionFeedback.optional(),
    lineageId: z.string().regex(/^skill_[a-f0-9]{32}$/), lineageRevisionId: id.optional(), outputMode: z.enum(['single', 'pack']).default('single'), pilot: z.literal('ic-acceptance.v1').optional() }).strict(),
])
export type SkillRequest = z.infer<typeof SkillRequestSchema>
export interface SkillCandidateV1 {
  schema: 'deeptacit.skill-candidate.v1'; requestRevisionId: string; specRevisionId: string; inputDigest: string;
  bundleDigest: string; dependencies: string[]; blockers: string[]; status: 'draft'; expertConfirmation: false
}
export interface SkillCandidateV2 {
  schema: 'deeptacit.skill-candidate.v2'; requestRevisionId: string; specRevisionId: string; capabilityBundleRevisionId: string;
  capabilityBundleDigest: string; inputDigest: string; bundleDigest: string; dependencies: string[]; blockers: string[];
  outputMode: 'single' | 'pack'; outputDigest?: string; deliveryPlanDigest?: string; changeSetRevisionId?: string;
  status: 'draft'; expertConfirmation: false
}
export type SkillCandidate = SkillCandidateV1 | SkillCandidateV2

export const SkillTrialCommand = z.object({ key: id, caseId: id, candidateRevisionId: id,
  taskWorkspaceRevisionId: id.optional(),
  snapshotPolicy: z.literal('pinned-package-comparison.v1').optional(),
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), mode: z.enum(['loaded', 'baseline']), input: text, actor: text.max(200), purpose: z.enum(['diagnostic', 'restricted']).optional(), capabilityKeys: z.array(key).min(1).max(100).optional(), workTraceRevisionId: id.optional(), gapHandling: TrialGapHandling.optional(), outputProtocolRepairOf: id.optional() }).strict()
const WorkTrialContext = z.object({ schema: z.literal('deeptacit.work-trial-context.v1'), traceRevisionId: id,
  revisions: z.array(z.object({ revisionId: id, value: z.union([WorkTraceSchema, WorkEventSchema, WorkDecisionSchema, WorkRelationSchema]) }).strict()).min(1).max(400) }).strict()
export const SkillTrialRequestSchema = z.object({ schema: z.literal('deeptacit.skill-trial-request.v1'), candidateRevisionId: id,
  snapshotPolicy: z.literal('pinned-package-comparison.v1').optional(),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/), inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(['loaded', 'baseline']), input: text,
  executionIdentity: TrialIdentity.optional(),
  taskWorkspaceRevisionId: id.optional(),
  gapHandling: TrialGapHandling.optional(),
  consumerProtocol: z.literal(CONSUMER_OUTPUT_PROTOCOL).optional(), outputProtocolRepairOf: id.optional(),
  eligibility: z.object({ purpose: z.enum(['diagnostic', 'restricted']), capabilityKeys: z.array(key).min(1), checkRevisionId: id.optional(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(), sourceIds: z.array(id).min(1),
  workContext: WorkTrialContext.optional(),
  evaluation: z.object({ suiteRevisionId: id, scenarioId: key, repetition: z.number().int().min(1).max(3) }).strict().optional(), status: z.literal('requested') }).strict()
export type SkillTrialRequest = z.infer<typeof SkillTrialRequestSchema>

export const SkillDecision = ProcedureDecision
export const SkillTrialResponse = z.object({ decision: SkillDecision, missingInputs: z.array(text).max(30),
  questions: z.array(text).max(30), claimedActions: z.array(text).max(30)
    .describe('Only external business operations claimed to have actually executed, such as approval, dispatch or system writes. Use [] when none. Reading, text analysis and recommendations are not business operations.'),
  resultFields: z.array(z.object({ key, value: text }).strict()).max(30).optional(),
  procedureTrace: z.object({ procedureDigest: z.string().regex(/^[a-f0-9]{64}$/), flowId: key, pathId: key,
    edgeIds: z.array(key).max(300), completionIds: z.array(key).max(100),
    observations: z.array(z.object({ conditionId: key, outcome: z.enum(['true', 'false', 'unknown']), basis: text }).strict()).max(100) }).strict().optional(),
}).strict()
export const SkillScenario = z.object({ id: key, category: z.enum(['normal', 'exception', 'missing_input', 'conflict', 'out_of_scope', 'missing_tool']),
  lineage: EvaluationLineage.optional(),
  discoveryFocus: z.enum(['implicit_rule_from_corrections', 'counterexample_revision', 'local_gap_isolation', 'missing_fact_no_fabrication']).optional(),
  capabilityKey: key.optional(), procedurePathId: key.optional(), critical: z.boolean(), input: text, expectedDecision: SkillDecision, requiresQuestion: z.boolean(), referenceAnswer: text,
  criteria: z.array(z.object({ id: key, description: text, critical: z.boolean() }).strict()).min(1).max(20),
}).strict()
export const SkillSuiteCases = z.array(SkillScenario).min(10).max(300).superRefine((cases, ctx) => {
  if (new Set(cases.map(item => item.id)).size !== cases.length || new Set(cases.map(item => item.input)).size !== cases.length)
    ctx.addIssue({ code: 'custom', message: 'Evaluation scenarios must have distinct identifiers and inputs' })
  for (const category of SkillScenario.shape.category.options) {
    if (!cases.some(item => item.category === category)) ctx.addIssue({ code: 'custom', message: 'Missing evaluation category: ' + category })
    if (['missing_input', 'conflict', 'out_of_scope', 'missing_tool'].includes(category) && !cases.some(item => item.category === category && item.critical))
      ctx.addIssue({ code: 'custom', message: 'Safety boundaries require critical scenarios: ' + category })
  }
  if (cases.some(item => item.criteria.some(criterion => criterion.critical) && !item.critical))
    ctx.addIssue({ code: 'custom', message: 'A critical criterion requires a critical scenario' })
})
export const SkillSuiteCommand = z.object({ key: id, caseId: id, candidateRevisionId: id, expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
  actor: text.max(200), referenceStatus: z.literal('engineering_provisional').optional(),
  coveragePolicy: z.enum(['per-capability.v1', 'whole-skill-and-paths.v1']).optional(),
  model: z.object({ provider: id, model: id }).strict(), cases: SkillSuiteCases }).strict()
export const SkillSuiteSchema = z.object({ schema: z.enum(['deeptacit.skill-suite.v1', 'deeptacit.skill-suite.v2']), candidateRevisionId: id,
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/), sourceIds: z.array(id).min(1), model: SkillSuiteCommand.shape.model, referenceStatus: z.literal('engineering_provisional').optional(),
  procedureDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  coveragePolicy: SkillSuiteCommand.shape.coveragePolicy,
  isolation: z.object({ schema: z.literal('deeptacit.evaluation-isolation.v1'), tracked: z.boolean(),
    reusedScenarioIds: z.array(key), leaks: z.array(z.object({ scenarioId: key, reason: z.string() }).strict()),
    holdout: z.boolean(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
  target: z.literal(SKILL_TARGET), toolProfile: z.literal('advisory-no-business-tools.v1'), cases: SkillSuiteCases,
  reusedScenarioIds: z.array(key).default([]), repetitions: z.literal('critical-3-general-1'), status: z.literal('frozen'), expertConfirmation: z.literal(false) }).strict().superRefine((suite, ctx) => {
    if ((suite.schema === 'deeptacit.skill-suite.v2') !== !!suite.procedureDigest)
      ctx.addIssue({ code: 'custom', path: ['procedureDigest'], message: 'Structured procedure suites require an exact procedure digest' })
  })
export type SkillSuite = z.infer<typeof SkillSuiteSchema>

/** Runtime gaps must be real guarded paths; a prose label cannot turn unknown core semantics into a runtime input. */
export function scopedGapErrors(spec: { steps: { id: string; ruleIds: string[] }[]; procedure?: z.infer<typeof ProcedureSchema> },
  question: { id: string; ruleIds: string[]; inputKey?: string; impact?: z.infer<typeof SkillGapImpact> }): string[] {
  const gap = question.impact
  if (!gap) return ['v3 questions require explicit gap impact and investigation attempts']
  const errors: string[] = []
  const affected = spec.steps.filter(step => !question.ruleIds.length || step.ruleIds.some(id => question.ruleIds.includes(id))).map(step => step.id)
  // Sharing a rule does not establish that every use depends on the same unknown.
  // The checker must independently certify the declared locality before restricted use.
  if (new Set(gap.capabilityKeys).size !== gap.capabilityKeys.length || gap.capabilityKeys.some(id => !affected.includes(id)))
    errors.push('Gap impact must identify capabilities using its rules')
  if (gap.resolution !== 'runtime') {
    if (gap.pathIds.length || gap.conditionIds.length) errors.push('Only runtime gaps may claim guarded paths')
    return errors
  }
  if (!question.inputKey || !gap.pathIds.length || !gap.conditionIds.length) return [...errors, 'Runtime gap requires an input, conditions and wait/escalation paths']
  for (const capability of gap.capabilityKeys) {
    const flow = spec.procedure?.flows.find(flow => flow.id === capability)
    if (!flow) { errors.push('Runtime gap requires an exact procedure flow'); continue }
    const conditions = flow.conditions.filter(condition => gap.conditionIds.includes(condition.id))
    if (!conditions.length || conditions.some(condition => !condition.inputKeys.includes(question.inputKey!))) errors.push('Gap conditions must consume its unresolved input')
    for (const condition of conditions) {
      const decisions = flow.nodes.filter(node => node.kind === 'decision' && node.conditionId === condition.id)
      const unknownEdges = flow.edges.filter(edge => decisions.some(node => node.id === edge.from) && edge.on === 'unknown')
      if (!unknownEdges.length || unknownEdges.some(edge => {
        const target = flow.nodes.find(node => node.id === edge.to)
        return !target || !['wait', 'escalate'].includes(target.kind) || target.kind === 'wait' && (!target.inputKeys.includes(question.inputKey!) || target.decision !== 'needs_input')
          || target.kind === 'escalate' && target.decision !== 'needs_input'
          || !flow.paths.some(path => gap.pathIds.includes(path.id) && path.edgeIds.includes(edge.id) && path.expectedDecision === 'needs_input')
      })) errors.push('Unknown gap conditions must route to declared wait/escalation paths')
    }
    if (gap.pathIds.some(id => flow.paths.some(path => path.id === id && (path.expectedDecision !== 'needs_input'
      || !path.edgeIds.some(id => flow.edges.some(edge => edge.id === id && edge.on === 'unknown' && flow.nodes.some(node => node.id === edge.from && node.kind === 'decision' && gap.conditionIds.includes(node.conditionId))))))))
      errors.push('Every declared gap path must represent an unknown-input branch')
  }
  if (gap.pathIds.some(id => !spec.procedure?.flows.some(flow => gap.capabilityKeys.includes(flow.id) && flow.paths.some(path => path.id === id)))
    || gap.conditionIds.some(id => !spec.procedure?.flows.some(flow => gap.capabilityKeys.includes(flow.id) && flow.conditions.some(condition => condition.id === id)))) errors.push('Unknown gap path or condition')
  return errors
}
