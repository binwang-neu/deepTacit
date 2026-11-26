import { z } from 'zod'
import { MASK, safeText } from '../data-policy.ts'
import type { Finding, Material, Output } from '../execution/types.ts'
import type { DomainRevision, TacitDomainEvent } from './contracts.ts'
import { revisionChanges } from './impact.ts'
import { knowledgeLifecycle } from './knowledge-lifecycle.ts'
import { materialPages, materialSnapshot } from './materials.ts'
import { eventCandidate } from './outcomes.ts'
import type { ClaimCheck } from './publication.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

export const DEFAULT_CASE_TITLE = '根据信息源挖掘潜在知识'
const namingObject = 'case-title'
type CaseName = {
  title: string
  state: 'exploring' | 'focused' | 'final' | 'manual'
  reason: string
  candidateRevisionId?: string
  knowledgeRevisionIds?: string[]
  verificationRevisionId?: string
  evidenceUnits?: string[]
}

export function caseName(repository: DomainRepository, caseId: string) {
  const revision = repository.latest(caseId, namingObject)
  return revision?.kind === 'case_title' ? { revision, value: revision.value as CaseName } : undefined
}

export function caseNameHistory(repository: DomainRepository, caseId: string) {
  const revisions = repository.revisions(caseId, 'case_title')
  return revisions.slice(-10).reverse().map(revision => {
    const { title, state, reason, knowledgeRevisionIds } = revision.value as CaseName
    return { title, state, reason, at: revision.at, knowledgeRevisionIds }
  })
}

export function initializeCaseName(repository: DomainRepository, caseId: string, actor: string) {
  return repository.write({ key: 'case-title-initial', caseId, objectId: namingObject, kind: 'case_title', expectedRevision: 0,
    inputSnapshot: domainDigest(DEFAULT_CASE_TITLE), actor, origin: 'user',
    value: { title: DEFAULT_CASE_TITLE, state: 'exploring', reason: '等待核读信息源并形成知识候选。' } satisfies CaseName })
}

export function saveManualCaseName(repository: DomainRepository, caseId: string, title: string, actor: string, key: string, presentedRevision?: number) {
  const current = caseName(repository, caseId)
  if (!current) return false
  const presented = presentedRevision === undefined ? current.revision : repository.objectRevision(caseId, namingObject, presentedRevision)
  if (presented?.kind !== 'case_title') throw new Error('名称版本已失效，请刷新事项设置')
  if (title !== (presented.value as CaseName).title) repository.write({
    key: 'case-title-manual:' + key, caseId, objectId: namingObject, kind: 'case_title', expectedRevision: current.revision.revision,
    inputSnapshot: current.revision.id, actor, origin: 'user',
    value: { title, state: 'manual', reason: '用户手工修改事项名称。' } satisfies CaseName,
  })
  return true
}

const safeName = (value: string) => !value.includes(MASK) && !/[\r\n<>]/.test(value) && !/https?:|@|\/Users\//i.test(value) && safeText(value) === value
const normalized = (title: string) => title.normalize('NFKC').replace(/\s+/g, '').toLowerCase()

export const CaseNamingCommand = z.object({
  eventId: z.string().min(1).max(200),
  expectedRevision: z.number().int().positive(),
  action: z.enum(['refine', 'finalize']),
  title: z.string().trim().min(2).max(48).refine(safeName, '名称应为简短业务主题'),
  reason: z.string().trim().min(1).max(300).refine(safeName, '命名依据须为简洁业务说明'),
  knowledgeRevisionIds: z.array(z.string().min(1).max(200)).min(1).max(12),
}).strict()
type CaseNamingInput = z.infer<typeof CaseNamingCommand>

function namingEvidence(repository: DomainRepository, event: TacitDomainEvent, history: DomainRevision[], goalIndex: number) {
  const { caseId } = event, current = caseName(repository, caseId)
  if (!current || !['exploring', 'focused'].includes(current.value.state) || !['candidate.submitted', 'verification.submitted'].includes(event.kind)) return
  const candidate = eventCandidate(repository, event)
  const index = candidate ? history.findIndex(revision => revision.id === candidate.id) : -1
  const previous = history.findIndex(revision => revision.id === current.value.candidateRevisionId)
  if (!candidate || index < goalIndex || index <= previous || candidate.origin !== 'agent' ||
    repository.latest(caseId, candidate.objectId)?.id !== candidate.id || revisionChanges(repository, caseId, candidate.id).length) return
  const value = candidate.value as { output?: Output; inputSourceIds?: string[]; componentRevisionIds?: string[]; readReceiptIds?: string[] }
  const mandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
  if (!mandateId || !value.readReceiptIds?.length || candidate.inputSnapshot !== materialSnapshot(repository, caseId, value.inputSourceIds)) return
  const verification = repository.latest(caseId, 'verification-' + candidate.id)
  const review = verification?.value as { candidateRevisionId?: string; checks?: ClaimCheck[] } | undefined
  const independent = verification?.kind === 'verification' && verification.origin === 'agent' && verification.actor !== candidate.actor &&
    verification.inputSnapshot === candidate.inputSnapshot && review?.candidateRevisionId === candidate.id &&
    repository.latest(caseId, verification.objectId)?.id === verification.id && !revisionChanges(repository, caseId, verification.id).length
  if (event.kind === 'verification.submitted' && (!independent || verification?.objectId !== event.objectId || verification.revision !== event.revision)) return
  const receiptIds = new Set(value.readReceiptIds)
  const reads = new Set(repository.store.db.prepare(`SELECT id,value FROM tacit_read_receipt WHERE case_id=?
    AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.inputSnapshot')=?`).all(caseId, candidate.actor, candidate.inputSnapshot)
    .filter(row => receiptIds.has(String(row.id))).map(row => {
      const read = JSON.parse(String(row.value)) as { sourceId: string; locator: string; contentHash: string }
      return domainDigest([read.sourceId, read.locator, read.contentHash])
    }))
  const findings = new Map((value.output?.knowledge ?? []).map(finding => [finding.key, finding]))
  const used = new Set(current.value.evidenceUnits ?? [])
  const eligible = (value.componentRevisionIds ?? []).flatMap(id => {
    const item = repository.revision(id), finding = item?.value as Finding | undefined
    if (item?.kind !== 'knowledge' || item.caseId !== caseId || item.actor !== candidate.actor || item.inputSnapshot !== candidate.inputSnapshot ||
      repository.latest(caseId, item.objectId)?.id !== id || knowledgeLifecycle(repository, caseId, item.objectId).state !== 'active' ||
      !finding || finding.relation === 'contradicts' || finding.kind === 'conflict' || domainDigest(findings.get(finding.key) ?? null) !== domainDigest(finding)) return []
    const units = (finding.citations ?? []).flatMap(citation => {
      if (!repository.sourceAllowed(mandateId, citation.sourceId)) return []
      const material = repository.latest(caseId, citation.sourceId)?.value as Material | undefined
      const region = material?.regions?.find(region => region.id === citation.regionId)
      if (!material || !region || material.supersededBy?.length || !region.text.includes(citation.quote) ||
        !materialPages({ ...material, regions: [region] }).every(page => reads.has(domainDigest([citation.sourceId, page.locator, page.hash])))) return []
      return [domainDigest(region.text.normalize('NFKC').replace(/\s+/g, ' ').trim())]
    })
    if (!units.length || units.length !== finding.citations.length) return []
    const check = review?.checks?.find(check => check.group === 'knowledge' && check.key === finding.key)
    return [{ id, title: finding.title, statement: finding.statement, units,
      fresh: units.some(unit => !used.has(unit)), verdict: independent ? check?.verdict : undefined,
      verified: event.kind === 'verification.submitted' && !!independent && check?.verdict === 'supported' && check.citations.length > 0 }]
  })
  return { current, candidate, verification, eligible, used }
}

export function caseNamingOpportunity(repository: DomainRepository, event: TacitDomainEvent, history: DomainRevision[], goalIndex: number) {
  const evidence = namingEvidence(repository, event, history, goalIndex)
  if (!evidence?.eligible.some(item => item.fresh && item.verdict !== 'contradicted')) return
  const { current, candidate, eligible } = evidence
  return { eventId: event.id, expectedRevision: current.revision.revision, title: current.value.title, state: current.value.state,
    candidateRevisionId: candidate.id, mayFinalize: current.value.state === 'focused' && eligible.some(item => item.fresh && item.verified),
    knowledge: eligible.slice(0, 20).map(({ units: _units, statement, ...item }) => ({ ...item, statement: safeText(statement).slice(0, 480) })) }
}

export function updateCaseName(repository: DomainRepository, event: TacitDomainEvent, goalIndex: number, actor: string, input: CaseNamingInput) {
  const { caseId } = event
  return repository.toolWrite(caseId, 'case-title-decision:' + domainDigest(input), input, () => {
    const history = repository.revisions(caseId), evidence = namingEvidence(repository, event, history, goalIndex)
    if (!evidence || evidence.current.revision.revision !== input.expectedRevision) throw new Error('事项命名依据或版本已变化，请重新查看')
    const { current, candidate, verification, eligible, used } = evidence
    const selected = [...new Set(input.knowledgeRevisionIds)].map(id => eligible.find(item => item.id === id))
    if (selected.some(item => !item || item.verdict === 'contradicted') || !selected.some(item => item?.fresh))
      throw new Error('名称需要当前知识修订及实质新增的已核读依据')
    const unchanged = normalized(current.value.title) === normalized(input.title)
    if (input.action === 'refine' ? unchanged || normalized(DEFAULT_CASE_TITLE) === normalized(input.title)
      : !unchanged || current.value.state !== 'focused' || selected.some(item => !item?.verified))
      throw new Error('改名须提出更贴切的主题；定版须由后续新增证据及独立核验共同支持现名')
    for (const item of selected) for (const unit of item!.units) used.add(unit)
    return repository.write({ key: 'case-title-write:' + domainDigest(input), caseId, objectId: namingObject, kind: 'case_title',
      expectedRevision: input.expectedRevision, inputSnapshot: candidate.inputSnapshot, origin: 'agent', actor,
      value: { title: input.action === 'finalize' ? current.value.title : input.title,
        state: input.action === 'finalize' ? 'final' : 'focused', reason: input.reason, candidateRevisionId: candidate.id,
        knowledgeRevisionIds: [...new Set(input.knowledgeRevisionIds)], evidenceUnits: [...used].sort(),
        ...(input.action === 'finalize' ? { verificationRevisionId: verification!.id } : {}) } satisfies CaseName })
  })
}
