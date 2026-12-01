/** Auditable arguments inside immutable knowledge revisions. These are not another knowledge store. */
import { z } from 'zod'
import { CitationSchema } from '../execution/refs.ts'
import type { Finding } from '../execution/types.ts'
import type { DomainRepository } from './repository.ts'
import { isDeepStrictEqual } from 'node:util'

const text = z.string().trim().min(1).max(3000), id = z.string().trim().min(1).max(160)
const citations = z.array(CitationSchema).max(20)
const guidance = z.string().trim().min(1).max(600)
const application = z.object({
  question: z.string().trim().min(1).max(240).describe('The concrete decision a user needs to make with this knowledge'),
  branches: z.array(z.object({
    id, kind: z.enum(['normal', 'exception', 'missing_input']),
    when: guidance, decision: guidance, next: guidance, citations: citations.min(1).max(5),
  }).strict()).min(2).max(12),
}).strict().superRefine(({ branches }, ctx) => {
  if (new Set(branches.map(branch => branch.id)).size !== branches.length)
    ctx.addIssue({ code: 'custom', path: ['branches'], message: 'Decision scenario IDs must be unique' })
  if (!branches.some(branch => branch.kind === 'normal') || !branches.some(branch => branch.kind !== 'normal'))
    ctx.addIssue({ code: 'custom', path: ['branches'], message: 'Include a normal decision and an evidence-backed exception or missing-input branch' })
})
export const DiscoverySchema = z.object({ schema: z.literal('deeptacit.knowledge-discovery.v1'),
  method: z.enum(['material_explicit', 'cross_material_derivation', 'case_induction']),
  rationale: text.describe('Concise reviewable argument connecting evidence to the rule, not a confidence claim'),
  premises: z.array(z.object({ id, statement: text, citations, role: z.enum(['rule_basis', 'runtime_input']).optional(), inputKey: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional() }).strict()).min(1).max(20),
  alternatives: z.array(z.object({ id, explanation: text, distinction: text, citations }).strict()).max(20),
  counterexamples: z.array(z.object({ id, observation: text, effect: z.enum(['limits', 'refutes', 'unresolved']), citations }).strict()).max(20),
  search: z.array(z.object({ query: text, outcome: text, citations }).strict()).min(1).max(20),
  boundaries: z.array(text).min(1).max(20), openQuestions: z.array(text).max(20),
  application: application.optional(),
  evidenceVersions: z.array(z.object({ sourceId: id, materialRevisionId: z.string().min(1).max(200), sourceHash: z.string().min(1).max(200) }).strict()).max(200).optional(),
}).strict().superRefine((record, ctx) => {
  if (record.premises.some(item => (item.role === 'runtime_input') !== !!item.inputKey)) ctx.addIssue({ code: 'custom', message: 'Runtime premises require an explicit input key; core premises cannot masquerade as runtime inputs' })
  for (const items of [record.premises, record.alternatives, record.counterexamples])
    if (new Set(items.map(item => item.id)).size !== items.length) ctx.addIssue({ code: 'custom', message: 'Duplicate argument item ID' })
  if (record.method !== 'material_explicit' && !record.alternatives.length)
    ctx.addIssue({ code: 'custom', message: 'Derived rules require an alternative explanation to test' })
})
export type Discovery = z.infer<typeof DiscoverySchema>
export function discoveryCitations(record?: Discovery) {
  return record ? [...record.premises, ...record.alternatives, ...record.counterexamples, ...record.search, ...record.application?.branches ?? []]
    .flatMap(item => item.citations) : []
}
/** Versions are bound by the server after normal evidence/authorization/read checks. */
export function bindDiscovery(repository: DomainRepository, caseId: string, finding: Finding): Finding {
  if (!finding.discovery) return finding
  const refs = [...finding.citations, ...finding.counterEvidence, ...discoveryCitations(finding.discovery)]
  const evidenceVersions = [...new Set(refs.map(ref => ref.sourceId))].sort().map(sourceId => {
    const revision = repository.latest(caseId, sourceId)
    if (revision?.kind !== 'material') throw new Error('Unknown discovery source version')
    return { sourceId, materialRevisionId: revision.id, sourceHash: (revision.value as { hash: string }).hash }
  })
  if (finding.discovery.evidenceVersions && !isDeepStrictEqual(finding.discovery.evidenceVersions, evidenceVersions))
    throw new Error('Discovery evidence versions are server-bound')
  return { ...finding, discovery: { ...finding.discovery, evidenceVersions } }
}

const itemCheck = z.object({ id, verdict: z.enum(['supported', 'bounded', 'unresolved', 'refuted']), rationale: text, citations }).strict()
const prerequisiteScenario = { scenario: guidance, nextAction: guidance, citations: citations.min(1) }
const applicationCoverage = z.discriminatedUnion('verdict', [
  z.object({ verdict: z.literal('covered'), ...prerequisiteScenario, pendingBranchId: id, completedBranchId: id }).strict(),
  z.object({ verdict: z.literal('missing'), ...prerequisiteScenario }).strict(),
  z.object({ verdict: z.literal('not_applicable'), rationale: guidance, citations: citations.min(1) }).strict(),
]).describe('Use independent source evidence to test the most consequential prerequisite when actual inputs are available but the required operation is still pending. Match a distinct actionable branch before and after the operation, report missing with the needed action, or explain why this decision has no such prerequisite. The scenario itself is not source evidence.')
export const ReasoningAssessment = z.object({ schema: z.literal('deeptacit.reasoning-assessment.v1'),
  premiseChecks: z.array(itemCheck).min(1).max(20), alternativeChecks: z.array(itemCheck).max(20).describe('supported means evidence justifies ruling out the alternative for this rule; bounded means the alternative is confined by explicit scope. An unresolved or favored competing explanation cannot support the rule.'),
  counterexampleChecks: z.array(itemCheck).max(20).describe('Assess whether the current rule accounts for each counterexample within its stated boundary; do not certify an unchanged refuted rule.'),
  caseComparisons: z.array(z.object({ description: text, outcome: z.enum(['supports', 'limits', 'refutes']), citations: citations.min(1) }).strict()).min(1).max(20),
  counterexampleSearch: z.array(z.object({ query: text, result: text, citations }).strict()).min(1).max(20),
  applicationChecks: z.array(itemCheck).max(12).optional().describe('Independently check each application branch by exact ID, with original evidence for its condition, decision and next step'),
  applicationCoverage: applicationCoverage.optional(),
  scopeRationale: text, evidenceBasis: z.enum(['business_material', 'model_agreement', 'synthetic_only']),
}).strict()
export type ReasoningAssessment = z.infer<typeof ReasoningAssessment>
export function assessmentCitations(assessment?: ReasoningAssessment) {
  return assessment ? [...assessment.premiseChecks, ...assessment.alternativeChecks, ...assessment.counterexampleChecks,
    ...assessment.caseComparisons, ...assessment.counterexampleSearch, ...assessment.applicationChecks ?? [],
    ...(assessment.applicationCoverage ? [assessment.applicationCoverage] : [])].flatMap(item => item.citations) : []
}
/** Structural and reference checks supplement independent semantic review; they cannot prove business truth. */
export function assertReasoningSupported(record: Discovery, assessment?: ReasoningAssessment, guardedInputs: readonly string[] = [],
  { requireApplicationCoverage = false } = {}) {
  if (record.counterexamples.some(item => item.effect === 'refutes')) throw new Error('A refuted rule needs a new narrowed or corrected knowledge revision before support')
  if (!assessment || assessment.evidenceBasis !== 'business_material') throw new Error('Inference support requires independent business evidence and a reasoning assessment')
  const exact = (items: { id: string }[], checks: ReasoningAssessment['premiseChecks']) => items.length === checks.length
    && new Set(checks.map(item => item.id)).size === checks.length && items.every(item => checks.some(check => check.id === item.id))
  if (!exact(record.premises, assessment.premiseChecks) || !exact(record.alternatives, assessment.alternativeChecks)
    || !exact(record.counterexamples, assessment.counterexampleChecks)) throw new Error('Assess every exact premise, alternative and counterexample')
  const branches = record.application?.branches ?? [], branchChecks = assessment.applicationChecks ?? []
  if (!exact(branches, branchChecks) || branchChecks.some(check => check.verdict !== 'supported' || !check.citations.length))
    throw new Error('Assess and support all decision scenarios with independently read evidence. Preserve unsupported scenarios as insufficient or contradicted.')
  const coverage = assessment.applicationCoverage
  if (record.application && requireApplicationCoverage && !coverage)
    throw new Error('Decision guide coverage is required. Test the scenario with inputs available and a required operation pending, or explain why it does not apply.')
  if (coverage?.verdict === 'missing')
    throw new Error('Decision guide coverage has a missing scenario. Submit insufficient and retain the independent scenario and required action.')
  if (coverage?.verdict === 'covered' && (coverage.pendingBranchId === coverage.completedBranchId
    || ![coverage.pendingBranchId, coverage.completedBranchId].every(id => branches.some(branch => branch.id === id))))
    throw new Error('Decision guide coverage must identify distinct existing branches for the pending operation and its completion.')
  const unresolvedPremises = assessment.premiseChecks.filter(item => { const premise = record.premises.find(premise => premise.id === item.id)!; return !item.citations.length
    || item.verdict !== 'supported' && !(item.verdict === 'bounded' && premise.role === 'runtime_input' && guardedInputs.includes(premise.inputKey!)) })
  const unresolvedAlternatives = assessment.alternativeChecks.filter(item => !['supported', 'bounded'].includes(item.verdict) || !item.citations.length)
  const unresolvedCounterexamples = assessment.counterexampleChecks.filter(item => !['supported', 'bounded'].includes(item.verdict) || !item.citations.length)
  const refutingCases = assessment.caseComparisons.flatMap((item, index) => item.outcome === 'refutes' ? [index + 1] : [])
  if (unresolvedPremises.length || unresolvedAlternatives.length || unresolvedCounterexamples.length || refutingCases.length)
    throw new Error('Core premises, alternatives or counterexamples remain unresolved or refuted: ' + [
      ...unresolvedPremises.map(item => `premise ${item.id} (${item.verdict}, ${record.premises.find(premise => premise.id === item.id)!.role ?? 'rule_basis'}${!item.citations.length ? ', no citations' : ''})`),
      ...unresolvedAlternatives.map(item => `alternative ${item.id} (${item.verdict})`),
      ...unresolvedCounterexamples.map(item => `counterexample ${item.id} (${item.verdict})`),
      ...refutingCases.map(index => 'refuting case ' + index),
    ].join('; ') + '. Preserve negative conclusions; do not relabel core premises as runtime inputs merely to pass.')
  // The semantic checker evaluates independence and explanatory power; arbitrary citation counts cannot prove support.
}
