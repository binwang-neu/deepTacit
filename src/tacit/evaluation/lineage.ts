/** Evaluation provenance is metadata, never business truth or an execution controller. */
import { z } from 'zod'
import { domainDigest } from '../domain/repository.ts'
import type { DomainRevision } from '../domain/contracts.ts'

const id = z.string().trim().min(1).max(200)
export const EvaluationLineage = z.object({
  schema: z.literal('deeptacit.evaluation-lineage.v1'), taskId: id,
  origin: z.enum(['real_material_task', 'synthetic_boundary']),
  split: z.enum(['development', 'holdout', 'failure_regression']),
  partitionGroup: id, sourceFamily: id, businessInstance: id.nullable(),
  period: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).strict().refine(value => value.from <= value.to, 'Invalid source period').nullable(),
  sources: z.array(z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), locator: id }).strict()).min(1).max(100),
}).strict()
export type EvaluationLineage = z.infer<typeof EvaluationLineage>
export interface Exposure { input: string; lineage?: EvaluationLineage }

export const normalizedTask = (input: string) => input.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '')
/** High-overlap detector, not a semantic equivalence claim. Keep different decisions/numbers intact. */
export function nearDuplicateTask(a: string, b: string): boolean {
  const x = normalizedTask(a), y = normalizedTask(b)
  if (x === y) return true
  if (Math.min(x.length, y.length) < 40) return false
  const shingles = (value: string) => new Set(Array.from({ length: value.length - 3 }, (_, index) => value.slice(index, index + 4)))
  const xs = shingles(x), ys = shingles(y)
  const common = [...xs].filter(item => ys.has(item)).length
  return common / (xs.size + ys.size - common) >= .88
}
function samePartition(a: EvaluationLineage, b: EvaluationLineage): boolean {
  if (a.partitionGroup === b.partitionGroup) return true
  const sharesSource = a.sourceFamily === b.sourceFamily || a.sources.some(x => b.sources.some(y => x.sha256 === y.sha256))
  if (!sharesSource) return false
  // Changing an alias must not split an identical business instance or an unknown identity.
  if (a.businessInstance && b.businessInstance) return a.businessInstance === b.businessInstance
  // When identity is unknown, only independently disjoint source periods separate a shared source.
  return !a.period || !b.period || !(a.period.to < b.period.from || b.period.to < a.period.from)
}
export function evaluationIsolation(cases: { id: string; input: string; lineage?: EvaluationLineage }[], prior: Exposure[]) {
  const reused = new Set<string>(), leaks: { scenarioId: string; reason: string }[] = []
  for (const [index, item] of cases.entries()) {
    for (const previous of [...prior, ...cases.slice(0, index)]) {
      if (nearDuplicateTask(item.input, previous.input)) reused.add(item.id)
      if (item.lineage && previous.lineage && item.lineage.split !== previous.lineage.split && samePartition(item.lineage, previous.lineage))
        leaks.push({ scenarioId: item.id, reason: 'source_instance_time_partition_overlap' })
    }
    if (item.lineage?.split === 'holdout' && prior.some(previous => nearDuplicateTask(item.input, previous.input)))
      leaks.push({ scenarioId: item.id, reason: 'previously_exposed_input' })
  }
  return { schema: 'deeptacit.evaluation-isolation.v1' as const,
    tracked: cases.every(item => !!item.lineage), reusedScenarioIds: [...reused], leaks,
    holdout: cases.every(item => item.lineage?.split === 'holdout'),
    digest: domainDigest(cases.map(item => ({ id: item.id, fingerprint: domainDigest(normalizedTask(item.input)), lineage: item.lineage }))) }
}
/** Include requested trials, including failures: failing before output does not erase exposure. */
export function evaluationExposures(revisions: DomainRevision[]): Exposure[] {
  return revisions.flatMap(revision => {
    if (revision.kind === 'skill_suite') return (revision.value as { cases: Exposure[] }).cases
    if (revision.kind === 'skill_trial_request') return [{ input: (revision.value as { input: string }).input }]
    return []
  })
}
