/** Auditable arguments inside immutable knowledge revisions. These are not another knowledge store. */
import { z } from 'zod'
import { CitationSchema } from '../execution/refs.ts'
import type { Finding } from '../execution/types.ts'
import type { DomainRepository } from './repository.ts'
import { isDeepStrictEqual } from 'node:util'

const text = z.string().trim().min(1).max(3000), id = z.string().trim().min(1).max(160)
const citations = z.array(CitationSchema).max(20)
export const DiscoverySchema = z.object({ schema: z.literal('deeptacit.knowledge-discovery.v1'),
  method: z.enum(['material_explicit', 'cross_material_derivation', 'case_induction']),
  rationale: text.describe('Concise reviewable argument connecting evidence to the rule, not a confidence claim'),
  premises: z.array(z.object({ id, statement: text, citations, role: z.enum(['rule_basis', 'runtime_input']).optional(), inputKey: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional() }).strict()).min(1).max(20),
  alternatives: z.array(z.object({ id, explanation: text, distinction: text, citations }).strict()).max(20),
  counterexamples: z.array(z.object({ id, observation: text, effect: z.enum(['limits', 'refutes', 'unresolved']), citations }).strict()).max(20),
  search: z.array(z.object({ query: text, outcome: text, citations }).strict()).min(1).max(20),
  boundaries: z.array(text).min(1).max(20), openQuestions: z.array(text).max(20),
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
  return record ? [...record.premises, ...record.alternatives, ...record.counterexamples, ...record.search].flatMap(item => item.citations) : []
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
export const ReasoningAssessment = z.object({ schema: z.literal('deeptacit.reasoning-assessment.v1'),
  premiseChecks: z.array(itemCheck).min(1).max(20), alternativeChecks: z.array(itemCheck).max(20).describe('supported means evidence justifies ruling out the alternative for this rule; bounded means the alternative is confined by explicit scope. An unresolved or favored competing explanation cannot support the rule.'),
  counterexampleChecks: z.array(itemCheck).max(20).describe('Assess whether the current rule accounts for each counterexample within its stated boundary; do not certify an unchanged refuted rule.'),
  caseComparisons: z.array(z.object({ description: text, outcome: z.enum(['supports', 'limits', 'refutes']), citations: citations.min(1) }).strict()).min(1).max(20),
  counterexampleSearch: z.array(z.object({ query: text, result: text, citations }).strict()).min(1).max(20),
  scopeRationale: text, evidenceBasis: z.enum(['business_material', 'model_agreement', 'synthetic_only']),
}).strict()
export type ReasoningAssessment = z.infer<typeof ReasoningAssessment>
export function assessmentCitations(assessment?: ReasoningAssessment) {
  return assessment ? [...assessment.premiseChecks, ...assessment.alternativeChecks, ...assessment.counterexampleChecks,
    ...assessment.caseComparisons, ...assessment.counterexampleSearch].flatMap(item => item.citations) : []
}
/** Structural and reference checks supplement independent semantic review; they cannot prove business truth. */
export function assertReasoningSupported(record: Discovery, assessment?: ReasoningAssessment, guardedInputs: readonly string[] = []) {
  if (record.counterexamples.some(item => item.effect === 'refutes')) throw new Error('A refuted rule needs a new narrowed or corrected knowledge revision before support')
  if (!assessment || assessment.evidenceBasis !== 'business_material') throw new Error('Inference support requires independent business evidence and a reasoning assessment')
  const exact = (items: { id: string }[], checks: ReasoningAssessment['premiseChecks']) => items.length === checks.length
    && new Set(checks.map(item => item.id)).size === checks.length && items.every(item => checks.some(check => check.id === item.id))
  if (!exact(record.premises, assessment.premiseChecks) || !exact(record.alternatives, assessment.alternativeChecks)
    || !exact(record.counterexamples, assessment.counterexampleChecks)) throw new Error('Assess every exact premise, alternative and counterexample')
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
