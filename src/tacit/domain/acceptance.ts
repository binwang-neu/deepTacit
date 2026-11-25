/** Offline evidence checks only. This module cannot advance or retry execution. */
import type { Ticket, Trigger } from '../../core/index.ts'
import { workerSessionId } from '../../executor/dsh.ts'
import type { Material, Output } from '../execution/types.ts'
import { OutputSchema } from '../execution/types.ts'
import type { CallReservation } from './budget.ts'
import type { DomainRevision, TacitDomainEvent, TaskBinding } from './contracts.ts'
import { citationEvidence } from './evidence.ts'
import { materialSetSnapshot, materialPages } from './materials.ts'
import { candidateOutput, validateChecks, type ClaimCheck } from './publication.ts'
import { domainDigest } from './repository.ts'
import { domainTrigger } from './source.ts'
import { revisionDependencies, traceImpact } from './impact.ts'
import { imageCallMatches } from './image-delivery.ts'

export interface AcceptanceRecords {
  revisions: DomainRevision[]; calls: CallReservation[]; bindings: TaskBinding[]; tickets: Ticket[]
  events: TacitDomainEvent[]; triggers: Trigger[]; masterId?: string
  invalidations: { revision_id: string }[]
  reads: { caseId: string; sessionId: string; inputSnapshot: string; sourceId: string; locator: string; contentHash: string; at: string }[]
}
/** Legacy calls with no transport/result evidence deliberately cannot close real acceptance. */
export function realResponsesCall(call: CallReservation): boolean {
  try {
    const url = new URL(call.request!.endpoint)
    return call.state === 'settled' && !call.completionStatus && call.provider === 'xai' && call.request?.protocol === 'responses'
      && call.request.transport === 'network' && url.protocol === 'https:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !/\.(invalid|test|localhost)$/.test(url.hostname)
      && /^[a-f0-9]{64}$/.test(call.result?.digest ?? '') && Number.isFinite(Date.parse(call.settledAt ?? ''))
  } catch { return false }
}
export interface LinkAccessRecord { id: string; value: { sourceId: string; url: string; state: string; coverage?: string; materialId?: string } }
/** Inventory gaps are explicit; a failed fetch or discovered URL is never counted as reading its content. */
export function inspectCaseCoverage(records: AcceptanceRecords, caseId: string, accesses: LinkAccessRecord[]) {
  const current = new Map<string, DomainRevision>()
  for (const revision of records.revisions.filter(revision => revision.caseId === caseId && revision.kind === 'material')) {
    if ((current.get(revision.objectId)?.revision ?? 0) < revision.revision) current.set(revision.objectId, revision)
  }
  const allSources = [...current.values()].map(revision => revision.value as Material)
  const sources = allSources.filter(source => !source.supersededBy?.length)
  const bindings = records.bindings.filter(binding => binding.caseId === caseId && binding.inputSnapshot === materialSetSnapshot(allSources, binding.sourceIds))
  const reads = records.reads.filter(read => read.caseId === caseId && bindings.some(binding => binding.sessionId === read.sessionId && binding.inputSnapshot === read.inputSnapshot))
  const calls = records.calls.filter(call => call.caseId === caseId && realResponsesCall(call) && bindings.some(binding => binding.sessionId === call.sessionId
    && binding.ticketId === call.ticketId && binding.assignmentId === call.assignmentId))
  const materials = sources.map(source => {
    const exactReads = reads.filter(read => read.sourceId === source.id)
    const pages = materialPages(source)
    const readPages = pages.filter(page => exactReads.some(read => read.locator === page.locator && read.contentHash === page.hash)).length
    const image = /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(source.kind)
    const imageRoles = (['investigator', 'verifier'] as const).filter(role => bindings.some(binding => binding.role === role
      && exactReads.some(read => read.sessionId === binding.sessionId && read.locator === 'image' && read.contentHash === source.hash)
      && calls.some(call => call.sessionId === binding.sessionId && imageCallMatches(call, source, records.reads, binding.inputSnapshot))))
    return { id: 'material:' + source.id, sourceId: source.id, hash: source.hash, kind: source.kind, coverage: source.coverage,
      pages: pages.length, readPages, imageRoles, reviewed: source.coverage === 'complete' && (image ? imageRoles.length > 0 : pages.length > 0 && pages.length === readPages) }
  })
  const links = sources.flatMap(source => source.links.map(link => {
    const id = domainDigest([caseId, source.id, source.hash, link.url])
    const access = accesses.find(access => access.id === id)?.value
    return { id: 'link:' + domainDigest([source.id, source.hash, link.url, link.locator]), sourceId: source.id, locator: link.locator,
      attempt: access?.state ?? 'unattempted', coverage: access?.coverage,
      reviewed: access?.state === 'recorded' && access.coverage === 'complete' && materials.some(material => material.sourceId === access.materialId && material.reviewed) }
  }))
  return { caseId, materials, links, requiredGapIds: [...materials, ...links].filter(item => !item.reviewed).map(item => item.id).sort(),
    summary: { sources: materials.length, reviewedSources: materials.filter(item => item.reviewed).length,
      links: links.length, reviewedLinks: links.filter(item => item.reviewed).length,
      independentImageSamples: materials.filter(item => item.imageRoles.length === 2).length } }
}
export function inspectPublicationLineage(records: AcceptanceRecords, caseId: string, publicationId: string) {
  const problems: string[] = [], usedCalls = new Set<string>()
  const revisions = records.revisions.filter(revision => revision.caseId === caseId)
  const changed = new Set(traceImpact(revisionDependencies(revisions), records.invalidations.filter(item => revisions.some(revision => revision.id === item.revision_id))
    .map(item => ({ revisionId: item.revision_id, causeId: item.revision_id, reason: 'Evidence invalidation' }))).map(item => item.revisionId))
  const latest = (objectId: string) => revisions.filter(revision => revision.objectId === objectId).sort((a, b) => b.revision - a.revision)[0]
  const exact = (id?: string) => revisions.find(revision => revision.id === id)
  const published = exact(publicationId)
  const result = () => ({ caseId, publicationId, passed: problems.length === 0, problems, callIds: [...usedCalls].sort() })
  if (!published || published.kind !== 'publication' || published.origin !== 'agent') {
    problems.push('Missing agent publication in selected pilot case'); return result()
  }
  const value = published.value as { candidateRevisionId?: string; verificationRevisionId?: string; output?: Output; expertConfirmation?: boolean; status?: string; evidenceDigest?: string }
  const candidate = exact(value.candidateRevisionId), verification = exact(value.verificationRevisionId)
  if (!candidate || candidate.kind !== 'candidate' || !verification || verification.kind !== 'verification') {
    problems.push('Publication candidate/verification must belong to the same case'); return result()
  }
  if (!OutputSchema.safeParse(candidateOutput(candidate)).success || !OutputSchema.safeParse(value.output).success) {
    problems.push('Publication requires the five structured business output groups'); return result()
  }
  for (const revision of [published, candidate, verification]) {
    if (revision.origin !== 'agent' || latest(revision.objectId)?.id !== revision.id) problems.push('Publication references a superseded/non-agent revision: ' + revision.id)
    if (changed.has(revision.id)) problems.push('Unresolved evidence invalidation: ' + revision.id)
    if (revision.digest !== domainDigest([revision.kind, revision.inputSnapshot, revision.value])) problems.push('Revision content digest mismatch: ' + revision.id)
  }
  const materials = revisions.filter(revision => revision.kind === 'material' && latest(revision.objectId)?.id === revision.id).map(revision => revision.value as Material)
  const scope = (candidate.value as { inputSourceIds?: string[] }).inputSourceIds
  if (!scope?.length || scope.some(id => !materials.some(source => source.id === id))) problems.push('Candidate has no resolvable explicit input scope')
  if (candidate.inputSnapshot !== materialSetSnapshot(materials, scope)
    || verification.inputSnapshot !== candidate.inputSnapshot || published.inputSnapshot !== candidate.inputSnapshot) problems.push('Publication input snapshot is stale or inconsistent')
  const check = verification.value as { candidateRevisionId?: string; verdict?: string; checks?: ClaimCheck[] }
  if (check.candidateRevisionId !== candidate.id || check.verdict !== 'supported' || candidate.actor === verification.actor)
    problems.push('Independent verification of the exact candidate is required')
  if (value.status !== 'machine_verified' || value.expertConfirmation !== false || value.evidenceDigest !== domainDigest(candidate.value)
    || domainDigest(value.output) !== domainDigest(candidateOutput(candidate))) problems.push('Publication content/status does not match its verified candidate')
  try { validateChecks(candidateOutput(candidate), 'supported', check.checks ?? []) }
  catch { problems.push('Incomplete per-item independent verification'); return result() }
  const tools = { investigator: 'tacit_propose', verifier: 'tacit_verify' } as const
  const bindings: TaskBinding[] = []
  for (const [revision, role] of [[candidate, 'investigator'], [verification, 'verifier']] as const) {
    const binding = records.bindings.find(binding => binding.caseId === caseId && binding.role === role
      && binding.sessionId === revision.actor && binding.inputSnapshot === candidate.inputSnapshot
      && records.tickets.some(ticket => ticket.id === binding.ticketId && ticket.assignments.some(assignment => assignment.id === binding.assignmentId
        && Date.parse(assignment.startedAt ?? '') <= Date.parse(revision.at)
        && (!assignment.endedAt || Date.parse(assignment.endedAt) >= Date.parse(revision.at)))))
    if (!binding || binding.sessionId !== workerSessionId(binding.ticketId)) { problems.push('Missing ' + role + ' Ticket/Assignment/Session lineage'); continue }
    bindings.push(binding)
    const ticket = records.tickets.find(ticket => ticket.id === binding.ticketId)!
    const event = records.events.find(event => event.id === ticket.origin.triggerId && event.caseId === caseId && event.mandateId === binding.mandateId)
    const trigger = records.triggers.find(trigger => trigger.id === event?.id)
    if (!event || !trigger || domainDigest(trigger) !== domainDigest(domainTrigger(event))) problems.push('Missing canonical domain event/Trigger for ' + role)
    if (role === 'verifier' && (event?.kind !== 'candidate.submitted' || event.objectId !== candidate.objectId || event.revision !== candidate.revision))
      problems.push('Verifier is bound to a different candidate revision')
    const calls = records.calls.filter(call => realResponsesCall(call) && call.caseId === caseId && call.sessionId === revision.actor
      && call.ticketId === binding.ticketId && call.assignmentId === binding.assignmentId && Date.parse(call.settledAt!) <= Date.parse(revision.at)
      && Date.parse(call.at) >= Date.parse(ticket.assignments.find(assignment => assignment.id === binding.assignmentId)!.startedAt!))
    calls.forEach(call => usedCalls.add(call.callId))
    if (!calls.some(call => call.result!.tools.some(tool => tool.name === tools[role]))) problems.push('No real Responses proposal/verification call for ' + role)
    if (!calls.some(call => (call.request?.toolResultCount ?? 0) > 0)) problems.push('No real Responses tool continuation for ' + role)
  }
  if (bindings.length === 2 && (bindings[0]!.ticketId === bindings[1]!.ticketId || bindings[0]!.mandateId !== bindings[1]!.mandateId))
    problems.push('Investigation and verification require separate Tickets under the same mandate')
  const masterCalls = records.calls.filter(call => realResponsesCall(call) && call.caseId === caseId && call.sessionId === records.masterId
    && call.sessionId === published.actor && Date.parse(call.settledAt!) <= Date.parse(published.at) && Date.parse(call.at) >= Date.parse(verification.at))
  masterCalls.forEach(call => usedCalls.add(call.callId))
  if (!masterCalls.some(call => call.result!.tools.some(tool => tool.name === 'tacit_publish'))) problems.push('No real main Session publication call for this case')
  const output = candidateOutput(candidate)
  const citations = [...output.matters, ...output.knowledge, ...output.artifacts, ...output.questions].flatMap(item => item.citations)
    .concat(output.knowledge.flatMap(item => item.counterEvidence), output.questions.flatMap(item => item.answer?.citations ?? []),
      output.investigationRequests?.flatMap(item => item.citations) ?? [], output.investigationResolution?.citations ?? [])
  for (const [revision, refs] of [[candidate, citations], [verification, (check.checks ?? []).flatMap(check => check.citations)]] as const) {
    for (const citation of refs) {
      try {
        const evidence = citationEvidence(citation, { sources: materials }), source = materials.find(source => source.id === citation.sourceId)!
        const region = source.regions.find(region => region.id === citation.regionId)!
        const reads = records.reads.filter(read => read.caseId === caseId && read.sessionId === revision.actor && read.inputSnapshot === candidate.inputSnapshot
          && read.sourceId === source.id && Date.parse(read.at) <= Date.parse(revision.at))
        const read = (locator: string, hash: string) => reads.some(read => read.locator === locator && read.contentHash === hash)
        if (region.text.length <= 8000) {
          if (!read(evidence.locator, domainDigest(region.text))) throw new Error('Unread region')
        } else for (let offset = 0; offset < region.text.length; offset += 8000) {
          if (!read(evidence.locator + ':' + offset, domainDigest(region.text.slice(offset, offset + 8000)))) throw new Error('Unread page')
        }
        if (revision === verification && /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(source.kind) && !read('image', source.hash)) throw new Error('Unread original image')
        const images = region.method === 'vision_model' ? source.parents.map(parent => materials.find(source => source.id === parent.sourceId))
          : /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(source.kind) ? [source] : []
        if (region.method === 'vision_model' || revision === verification) for (const image of images) {
          if (!image || !records.reads.some(read => read.caseId === caseId && read.sessionId === revision.actor
            && read.inputSnapshot === candidate.inputSnapshot && read.sourceId === image.id && read.locator === 'image'
            && read.contentHash === image.hash && Date.parse(read.at) <= Date.parse(revision.at))) throw new Error('Unread visual parent')
          if (!records.calls.some(call => usedCalls.has(call.callId) && call.sessionId === revision.actor
            && imageCallMatches(call, image, records.reads, candidate.inputSnapshot))) throw new Error('Image was not sent to this real Session')
        }
      } catch { problems.push('Missing exact source/read evidence for ' + revision.id + ':' + citation.sourceId + ':' + citation.regionId) }
    }
  }
  return result()
}
