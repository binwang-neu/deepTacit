/** Resumable review working papers. Only checks.ts can create an authoritative skill_check. */
import { z } from 'zod'
import { canonical, domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { DomainToolContext } from '../domain/contracts.ts'
import { SkillCheckSubmission, skillCheckInput, submitSkillCheck, createSkillEvidenceReader } from './checks.ts'
import { procedureDigest, procedureReviewTargets } from './procedure.ts'
import { requireReviewContext } from './review-delivery.ts'

const shape = SkillCheckSubmission.shape
export const SkillCheckPart = z.discriminatedUnion('section', [
  z.object({ section: z.literal('checks'), value: shape.checks.element }).strict(),
  z.object({ section: z.literal('gapChecks'), value: shape.gapChecks.unwrap().element }).strict(),
  z.object({ section: z.literal('procedureChecks'), value: shape.procedureChecks.unwrap().element }).strict(),
])
export const SkillCheckBatch = z.object({ key: shape.key, expectedRevision: z.number().int().min(0),
  parts: z.array(SkillCheckPart).min(1).max(6) }).strict()
type Section = z.infer<typeof SkillCheckPart>['section']
type Submission = z.infer<typeof SkillCheckSubmission>
interface Draft {
  schema: 'deeptacit.skill-check-draft.v1'; requestRevisionId: string; candidateRevisionId: string; bundleDigest: string
  checkerSessionId: string; ticketId: string; mandateId: string; procedureDigest?: string
  checks: Submission['checks']; gapChecks: NonNullable<Submission['gapChecks']>; procedureChecks: NonNullable<Submission['procedureChecks']>
}
const sections: Section[] = ['checks', 'gapChecks', 'procedureChecks']
const entryId = (entry: { ruleId?: string; questionId?: string; targetId?: string }) => entry.ruleId ?? entry.questionId ?? entry.targetId!
const identity = (binding: DomainToolContext) => 'skill-check-draft-' + domainDigest([binding.skillReviewRequestRevisionId, binding.sessionId])
function current(repository: DomainRepository, stateDir: string, binding: DomainToolContext) {
  const context = repository.context(binding.sessionId, binding.idempotencyKey, 'check_skill')
  const input = skillCheckInput(repository, stateDir, context.skillReviewRequestRevisionId ?? '', context.mandateId)
  if (input.candidate.actor === context.sessionId) throw new Error('Rule checks require an independent Session')
  return { context, input }
}
function load(repository: DomainRepository, binding: DomainToolContext, input: ReturnType<typeof skillCheckInput>) {
  const revision = repository.latest(binding.caseId, identity(binding)), value = revision?.value as Draft | undefined
  if (revision && (revision.kind !== 'skill_check_draft' || revision.inputSnapshot !== input.revision.inputSnapshot
    || value?.checkerSessionId !== binding.sessionId || value.ticketId !== binding.ticketId || value.mandateId !== binding.mandateId
    || value.requestRevisionId !== input.revision.id || value.candidateRevisionId !== input.candidate.id
    || value.bundleDigest !== input.request.bundleDigest || value.procedureDigest !== (input.spec.procedure ? procedureDigest(input.spec.procedure) : undefined)))
    throw new Error('Review checkpoint binding changed; do not reuse another review')
  return revision
}
function targets(input: ReturnType<typeof skillCheckInput>): Record<Section, string[]> {
  return { checks: input.spec.rules.map(rule => rule.id), gapChecks: input.spec.schema === 'deeptacit.skill-spec.v3' ? input.spec.questions.map(q => q.id) : [],
    procedureChecks: input.spec.procedure ? procedureReviewTargets(input.spec.procedure, input.spec.delivery).map(target => target.id) : [] }
}
export function readSkillCheckDraft(repository: DomainRepository, stateDir: string, binding: DomainToolContext,
  section?: Section, id?: string, offset = 0, limit = 40) {
  const { context, input } = current(repository, stateDir, binding), revision = load(repository, context, input), value = revision?.value as Draft | undefined
  if (section && id) return { revision: revision?.revision ?? 0, revisionId: revision?.id, section, id,
    entry: value?.[section].find(item => entryId(item) === id) ?? null, notice: 'Working paper only; not a submitted verification.' }
  const expected = targets(input)
  const missing = sections.flatMap(section => expected[section].filter(id => !value?.[section].some(item => entryId(item) === id)).map(id => ({ section, id })))
  const page = missing.slice(offset, offset + limit)
  return { schema: 'deeptacit.skill-check-draft-summary.v1', revision: revision?.revision ?? 0, revisionId: revision?.id,
    submittedRevisionId: repository.latest(context.caseId, 'skill-check-' + input.revision.id)?.id,
    counts: Object.fromEntries(sections.map(section => [section, { saved: value?.[section].length ?? 0, required: expected[section].length }])),
    missing: page, totalMissing: missing.length, nextOffset: offset + page.length < missing.length ? offset + page.length : null,
    at: revision?.at, notice: 'Working paper only. Resume missing entries, correct exact affected entries, then commit the fixed revision through all original gates.' }
}
export function saveSkillCheckBatch(repository: DomainRepository, stateDir: string, binding: DomainToolContext, raw: unknown) {
  const result = SkillCheckBatch.parse(raw), { context, input } = current(repository, stateDir, binding)
  if (Buffer.byteLength(canonical(result.parts)) > 32000) throw new Error('Review batch exceeds 32000 bytes; save fewer concise items')
  return repository.toolWrite(context.caseId, 'skill-check-draft-save:' + result.key,
    { result, sessionId: context.sessionId, requestRevisionId: input.revision.id }, () => {
      if (repository.latest(context.caseId, 'skill-check-' + input.revision.id)) throw new Error('Review already submitted; retain the fixed result and checkpoints')
      requireReviewContext(repository, context)
      const previous = load(repository, context, input)
      if ((previous?.revision ?? 0) !== result.expectedRevision) throw new Error('Review checkpoint revision conflict')
      const value: Draft = previous ? structuredClone(previous.value as Draft) : {
        schema: 'deeptacit.skill-check-draft.v1', requestRevisionId: input.revision.id, candidateRevisionId: input.candidate.id,
        bundleDigest: input.request.bundleDigest, checkerSessionId: context.sessionId, ticketId: context.ticketId, mandateId: context.mandateId,
        ...(input.spec.procedure ? { procedureDigest: procedureDigest(input.spec.procedure) } : {}), checks: [], gapChecks: [], procedureChecks: [] }
      const expected = targets(input), seen = new Set<string>()
      const assertEvidenceRead = createSkillEvidenceReader(repository, context)
      for (const part of result.parts) {
        const id = entryId(part.value), key = part.section + ':' + id
        if (!expected[part.section].includes(id) || seen.has(key)) throw new Error('Unknown or duplicate checkpoint target: ' + key)
        seen.add(key)
        if (Buffer.byteLength(canonical(part)) > 24000) throw new Error('Review item exceeds 24000 bytes; keep reasoning and quotations concise')
        part.value.citations.forEach(citation => assertEvidenceRead(citation))
        // Draft validation is local. Final commit still reapplies the complete submission schema and all semantic gates.
        if (part.section === 'gapChecks' && part.value.verdict === 'supported'
          && (!part.value.meaningEstablished || !part.value.boundarySafe || !part.value.localitySupported || !part.value.citations.length))
          throw new Error('Supported gap requires established meaning, safe boundaries, supported locality and citations')
        const list = value[part.section] as { ruleId?: string; questionId?: string; targetId?: string }[], index = list.findIndex(item => entryId(item) === id)
        if (index < 0) list.push(part.value); else list[index] = part.value
      }
      return repository.write({ key: 'skill-check-draft-save:' + result.key, caseId: context.caseId, objectId: identity(context),
        kind: 'skill_check_draft', expectedRevision: result.expectedRevision, inputSnapshot: input.revision.inputSnapshot,
        actor: context.sessionId, origin: 'agent', value })
    })
}
export function commitSkillCheckDraft(repository: DomainRepository, stateDir: string, binding: DomainToolContext, key: string, expectedRevision: number) {
  const { context, input } = current(repository, stateDir, binding)
  return repository.toolWrite(context.caseId, 'skill-check-draft-commit:' + key,
    { sessionId: context.sessionId, requestRevisionId: input.revision.id, expectedRevision }, () => {
      const revision = load(repository, context, input)
      if (!revision || revision.revision !== expectedRevision) throw new Error('Review checkpoint revision conflict')
      const value = revision.value as Draft
      return submitSkillCheck(repository, stateDir, context, { key: 'checkpoint:' + key, checks: value.checks,
        ...(input.spec.schema === 'deeptacit.skill-spec.v3' ? { gapChecks: value.gapChecks } : {}),
        ...(input.spec.procedure ? { procedureDigest: value.procedureDigest, procedureChecks: value.procedureChecks } : {}) }, revision.id)
    })
}
