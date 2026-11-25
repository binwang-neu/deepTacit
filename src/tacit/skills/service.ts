import { knowledgeLifecycle } from '../domain/knowledge-lifecycle.ts'
import { scopeEnvelopeConflicts } from './scope.ts'
import { skillQualification } from './qualification.ts'
import { discoveryCitations } from '../domain/discovery.ts'
/** Skill artifacts use the shared domain repository, authorization and original source Effects. */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DomainRevision, DomainToolContext } from '../domain/contracts.ts'
import { canonical, domainDigest, type DomainRepository } from '../domain/repository.ts'
import { revisionChanges, caseImpact } from '../domain/impact.ts'
import { FindingSchema, type Finding, type Material } from '../execution/types.ts'
import { SKILL_COMPILER, SKILL_TARGET, SkillRequestCommand, SkillRequestSchema, SkillSpecSchema, type SkillCandidate, type SkillRequest } from './contracts.ts'
import { buildCapabilityBundle, capabilityBundleDigest, CapabilityBundleSchema } from './capabilities.ts'
import { buildSkillChangeSet, SkillChangeSetSchema } from './change-set.ts'
import { compileSkillOutput, skillOutputDigest, validateSkillOutput, type SkillOutput } from './delivery.ts'
import { bundleDigest, validateBundle, type SkillBundle } from './compiler.ts'
import { procedureDigest } from './procedure.ts'
import { bindSkillRevisionFeedback } from './revision-feedback.ts'
import { isDeliveryCompiler, deliveryCompiler } from './deliverables.ts'

function sameCase(repository: DomainRepository, caseId: string, id: string) {
  const revision = repository.revision(id)
  if (!revision || revision.caseId !== caseId) throw new Error('Skill dependency must belong to this case')
  return revision
}
const ruleEvidence = (finding: Finding, discoveryPolicy: boolean) => discoveryPolicy
  ? [...finding.citations, ...discoveryCitations(finding.discovery)] : finding.citations
/** Include exact transitive knowledge, original and derived source revisions. Historical contrasts retain provenance. */
export function skillInputs(repository: DomainRepository, caseId: string, knowledgeRevisionIds: string[], mandateId: string, sourceIds: string[], compiler = SKILL_COMPILER) {
  // This synchronous read cannot interleave a domain write. Compute the exact
  // dependency/impact projection once, rather than reloading every draft for
  // each edge of the transitive input closure. Nothing is retained across calls.
  const impact = caseImpact(repository, caseId), changed = new Set(impact.affected.map(item => item.revisionId))
  const knowledge = [...new Set(knowledgeRevisionIds)].sort().map(id => sameCase(repository, caseId, id))
  for (const item of knowledge) {
    if (item.kind !== 'knowledge' || repository.latest(caseId, item.objectId)?.id !== item.id || changed.has(item.id))
      throw new Error('Select current knowledge without unresolved evidence changes')
    FindingSchema.parse(item.value)
  }
  const edges = impact.dependencies, dependencies = new Map<string, DomainRevision>()
  const visit = (id: string, current: boolean, seen = new Set<string>()) => {
    if (seen.has(id)) return
    seen.add(id)
    const item = sameCase(repository, caseId, id)
    dependencies.set(id, item)
    if (current && (repository.latest(caseId, item.objectId)?.id !== id || changed.has(id)))
      throw new Error('Skill dependency is stale or requires revalidation')
    if (item.kind === 'material' && (!repository.sourceAllowed(mandateId, item.objectId, new Set(), sourceIds)
      || current && (item.value as Material).historical)) throw new Error('Skill evidence outside authorized scope or superseded')
    for (const edge of edges.filter(edge => edge.revisionId === id)) visit(edge.dependsOn, current && edge.propagates !== false, new Set(seen))
  }
  for (const item of knowledge) visit(item.id, true)
  const entries = [...dependencies.values()].sort((a, b) => a.id.localeCompare(b.id))
  for (const item of knowledge) for (const citation of (item.value as Finding).citations) {
    const source = entries.find(entry => entry.kind === 'material' && entry.objectId === citation.sourceId)?.value as Material | undefined
    if (!source?.regions.some(region => region.id === citation.regionId && region.text.includes(citation.quote)))
      throw new Error('Selected knowledge lacks resolvable original evidence')
  }
  const inputDigest = domainDigest({ compiler, target: SKILL_TARGET,
    knowledge: knowledge.map(item => item.id), sources: [...new Set(sourceIds)].sort(), dependencies: entries.map(({ id, digest }) => ({ id, digest })) })
  return { knowledge, dependencies: entries, inputDigest }
}

/** An operator command or its delegated coordinator action; the immutable grant cannot expand source or budget scope. */
export function requestSkill(repository: DomainRepository, raw: unknown, origin: 'user' | 'agent' = 'user'): DomainRevision {
  const input = SkillRequestCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'skill-request:' + input.key, input, () => {
    const caseRevision = repository.latest(input.caseId, input.caseId)
    const parentId = (caseRevision?.value as { mandateId?: string })?.mandateId
    const parent = parentId ? repository.mandate(parentId) : undefined
    if (caseRevision?.kind !== 'case' || !parent?.active) throw new Error('Skill request needs an active case authorization')
    const sourceIds = [...new Set(input.sourceIds ?? parent.sourceIds)].sort()
    const objectId = 'skill-request-' + input.name
    const priorRevision = input.lineageRevisionId ? sameCase(repository, input.caseId, input.lineageRevisionId) : repository.latest(input.caseId, objectId)
    if (priorRevision && priorRevision.kind !== 'skill_request') throw new Error('Skill lineage must reference a skill request')
    const priorRequest = priorRevision ? SkillRequestSchema.parse(priorRevision.value) : undefined
    const lineageId = priorRequest?.schema === 'deeptacit.skill-request.v2' ? priorRequest.lineageId
      : 'skill_' + domainDigest([input.caseId, priorRevision?.objectId ?? objectId, 'skill-lineage']).slice(0, 32)
    const revisionFeedback = input.revisionFeedback ? bindSkillRevisionFeedback(repository, input.caseId, lineageId, input.revisionFeedback) : undefined
    if (priorRequest?.pilot && input.pilot !== priorRequest.pilot) throw new Error('Pilot lineage cannot drop its business acceptance gate')
    if (input.pilot && input.outputMode !== 'pack') throw new Error('Work context pilot requires a router and two standalone Skills')
    const compiler = input.deliveryPolicy ? deliveryCompiler(input.deliveryPolicy) : SKILL_COMPILER
    if (input.knowledgeRevisionIds.some(id => { const item = repository.revision(id); return item?.caseId === input.caseId && knowledgeLifecycle(repository, input.caseId, item.objectId).state !== 'active' })) throw new Error('请先恢复已归档或已删除的知识，再用于新编制')
    const snapshot = skillInputs(repository, input.caseId, input.knowledgeRevisionIds, parent.id, sourceIds, compiler)
    if (input.pilot && snapshot.knowledge.some(item => !(item.value as Finding).workGraphRevisionIds?.length || !(item.value as Finding).rule))
      throw new Error('Pilot Skill knowledge requires structured rules grounded in work context')
    const mandateId = 'skill-mandate-' + domainDigest([input.caseId, input.key])
    repository.authorize({ id: mandateId, parentId: parent.id, caseId: input.caseId, objective: input.objective, sourceIds,
      operations: ['read', 'author_skill'], budgetId: parent.budgetId, actor: input.actor, active: true })
    const value: SkillRequest = { schema: 'deeptacit.skill-request.v2', discoveryPolicy: input.discoveryPolicy ?? 'evidence-discovery.v1', name: input.name, objective: input.objective,
      matterId: 'skill-matter-' + lineageId, knowledgeRevisionIds: snapshot.knowledge.map(item => item.id), sourceIds, inputDigest: snapshot.inputDigest,
      compiler, ...(input.deliveryPolicy ? { deliveryPolicy: input.deliveryPolicy } : {}), target: SKILL_TARGET, status: 'requested', lineageId, outputMode: input.outputMode, ...(input.pilot ? { pilot: input.pilot } : {}),
      ...(revisionFeedback ? { revisionFeedback } : {}),
      ...(input.lineageRevisionId ? { lineageRevisionId: input.lineageRevisionId } : {}) }
    return repository.write({ key: 'skill-request:' + input.key, caseId: input.caseId, objectId, kind: 'skill_request',
      expectedRevision: input.expectedRevision, inputSnapshot: snapshot.inputDigest, actor: input.actor, origin, value,
      event: { kind: 'skill.requested', mandateId, source: origin, actor: input.actor, summary: '编制辅助判断技能草案：' + input.objective.slice(0, 1500) } })
  })
}

export function currentSkillRequest(repository: DomainRepository, requestRevisionId: string, mandateId: string) {
  const mandate = repository.mandate(mandateId), revision = repository.revision(requestRevisionId)
  if (!mandate?.active || !mandate.operations.includes('author_skill') || revision?.kind !== 'skill_request'
    || revision.caseId !== mandate.caseId || repository.latest(revision.caseId, revision.objectId)?.id !== revision.id)
    throw new Error('Unknown, superseded or revoked skill request')
  const event = repository.event('evt-' + domainDigest([revision.id, 'skill.requested']))
  if (event?.mandateId !== mandateId) throw new Error('Skill request belongs to another authorization')
  const request = SkillRequestSchema.parse(revision.value)
  const snapshot = skillInputs(repository, revision.caseId, request.knowledgeRevisionIds, mandateId, request.sourceIds, request.compiler)
  if (snapshot.inputDigest !== request.inputDigest) throw new Error('Skill inputs changed; submit a new request')
  return { revision, request, ...snapshot }
}

/** Server-bound author identity; the model supplies neither case, source scope nor evidence version aliases. */
export function proposeSkill(repository: DomainRepository, stateDir: string, binding: DomainToolContext, key: string, raw: unknown, expectedRevision: number): DomainRevision {
  const context = repository.context(binding.sessionId, key, 'author_skill'), spec = SkillSpecSchema.parse(raw)
  return repository.toolWrite(context.caseId, 'skill-propose:' + key, { sessionId: context.sessionId, requestRevisionId: context.skillRequestRevisionId, spec, expectedRevision }, () => {
    if ((repository.latest(context.caseId, 'skill-candidate-' + spec.name)?.revision ?? 0) !== expectedRevision) throw new Error('Skill candidate revision conflict')
    const input = currentSkillRequest(repository, context.skillRequestRevisionId ?? '', context.mandateId)
    if (spec.name !== input.request.name) throw new Error('Skill name must match its assigned request')
    if (isDeliveryCompiler(input.request.compiler) && (!spec.delivery || spec.schema !== 'deeptacit.skill-spec.v3'))
      throw new Error('This request requires the v3 spec and per-capability delivery contracts')
    if (spec.delivery && (!isDeliveryCompiler(input.request.compiler) || input.request.schema !== 'deeptacit.skill-request.v2' || spec.delivery.schema !== input.request.deliveryPolicy))
      throw new Error('Delivery contracts require a new versioned request; never recompile a pinned historical request')
    if (input.request.compiler === SKILL_COMPILER && !['deeptacit.skill-spec.v2', 'deeptacit.skill-spec.v3'].includes(spec.schema))
      throw new Error('New Skill requests require skill-spec.v2 with an explicit evidence-bound operating procedure; historical v1 artifacts remain readable')
    if (input.request.pilot) {
      const keys = spec.steps.map(step => step.id).sort()
      if (canonical(keys) !== canonical(['acceptance-precheck', 'implementation-audit']) || spec.steps.some(step => !step.outputKeys?.length))
        throw new Error('Pilot needs two explicit capability input/output contracts: acceptance-precheck and implementation-audit')
      if (input.knowledge.some(item => !(item.value as Finding).workGraphRevisionIds?.length || !(item.value as Finding).rule))
        throw new Error('Pilot Skill knowledge requires structured rules grounded in work context')
    }
    for (const rule of spec.rules) {
      const knowledge = rule.knowledgeRevisionIds.map(id => input.knowledge.find(item => item.id === id))
      if (knowledge.some(item => !item)) throw new Error('Rule uses unselected knowledge')
      if (spec.schema === 'deeptacit.skill-spec.v3') {
        const discoveryReferences = knowledge.flatMap(item => { const discovery = (item!.value as Finding).discovery; return discovery ? [{ knowledgeRevisionId: item!.id, discovery }] : [] })
        if (rule.discoveryReferences && canonical(rule.discoveryReferences) !== canonical(discoveryReferences)) throw new Error('Rule discovery references are server-bound')
        if (knowledge.some(item => (item!.value as Finding).kind === 'inference' && !(item!.value as Finding).discovery)) throw new Error('Derived knowledge requires an auditable discovery revision before v3 compilation')
        if (discoveryReferences.length) rule.discoveryReferences = discoveryReferences
      }
      const workContext = knowledge.flatMap(item => { const finding = item!.value as Finding; return finding.workGraphRevisionIds?.length
        ? [{ knowledgeRevisionId: item!.id, graphRevisionIds: finding.workGraphRevisionIds, ...(finding.rule ? { rule: finding.rule } : {}) }] : [] })
      if (rule.workContext && canonical(rule.workContext) !== canonical(workContext)) throw new Error('Skill work context is server-bound to selected knowledge')
      if (workContext.length) rule.workContext = workContext
      if (knowledge.some(item => (item!.value as Finding).kind === 'inference') && rule.nature !== 'inference')
        throw new Error('Inferred knowledge cannot become an evidence-based skill rule')
      const sourceScopes = knowledge.map(item => ({ knowledgeRevisionId: item!.id, scope: (item!.value as Finding).scope }))
      if (rule.sourceScopes && canonical(rule.sourceScopes) !== canonical(sourceScopes)) throw new Error('Skill source scopes are server-bound')
      const mixed = sourceScopes.some(item => canonical(item.scope) !== canonical(spec.scope))
      if (mixed) {
        // A broad routing envelope is not permission to broaden individual rules.
        // v3 binds exact per-rule scopes and source revisions even without a work graph.
        // Legacy specs keep their original graph-grounded envelope requirement.
        if ((spec.schema !== 'deeptacit.skill-spec.v3' && knowledge.some(item => !(item!.value as Finding).rule || !(item!.value as Finding).workGraphRevisionIds?.length))
          || spec.schema !== 'deeptacit.skill-spec.v3' && !spec.scope.process
          || sourceScopes.some(item => scopeEnvelopeConflicts(spec.scope, item.scope)))
          throw new Error('Skill scope must preserve the selected knowledge scope; read tacit_skill_context authoring.scope or tacit_skill_draft scopeRepair, then repair only the routing envelope with tacit_skill_draft_repair_scope; never rewrite source knowledge')
        rule.sourceScopes = sourceScopes
      } else if (spec.schema === 'deeptacit.skill-spec.v3' || rule.sourceScopes) rule.sourceScopes = sourceScopes
      const evidenceSources: NonNullable<typeof rule.evidenceSources> = []
      for (const citation of rule.citations) {
        const revision = input.dependencies.find(item => item.id === citation.materialRevisionId)
        const source = revision?.kind === 'material' ? revision.value as Material : undefined
        const region = source?.regions.find(item => item.id === citation.regionId)
        if (!source || !region || !region.text.includes(citation.quote) || repository.latest(context.caseId, revision!.objectId)?.id !== revision!.id
          || !repository.sourceAllowed(context.mandateId, source.id, new Set(), context.sourceIds)
          || !knowledge.some(item => {
            return ruleEvidence(item!.value as Finding, spec.schema === 'deeptacit.skill-spec.v3')
              .some(ref => ref.sourceId === source.id && ref.regionId === region.id && ref.quote.includes(citation.quote))
          }))
          throw new Error('Rule citation must match selected knowledge and its exact current source: rule=' + rule.id
            + ', materialRevisionId=' + citation.materialRevisionId + ', regionId=' + citation.regionId)
        for (let offset = 0; offset < Math.max(1, region.text.length); offset += 8000) {
          const locator = region.text.length <= 8000 ? region.locator : region.locator + ':' + offset
          if (!repository.hasRead(context, source.id, locator, domainDigest(region.text.slice(offset, offset + 8000))))
            throw new Error('Read every cited source page in this author Session before proposing a Skill')
        }
        if (region.method === 'vision_model' || /^(png|jpe?g|webp|tiff?|bmp|gif)$/.test(source.kind)) {
          const images = region.method === 'vision_model' ? source.parents.map(parent => repository.latest(context.caseId, parent.sourceId)?.value as Material) : [source]
          if (!images.length || images.some(image => !image || !repository.hasRead(context, image.id, 'image', image.hash)))
            throw new Error('Read original images before compiling their rules')
        }
        evidenceSources.push({ materialRevisionId: revision!.id, sourceId: source.id, title: source.title, hash: source.hash,
          regionId: region.id, locator: region.locator, quote: citation.quote })
      }
      if (rule.evidenceSources && canonical(rule.evidenceSources) !== canonical(evidenceSources)) throw new Error('Skill source identity and version are server-bound')
      if (spec.delivery) rule.evidenceSources = evidenceSources
      if (knowledge.some(item => !ruleEvidence(item!.value as Finding, spec.schema === 'deeptacit.skill-spec.v3').some(ref => rule.citations.some(citation => {
        const source = repository.revision(citation.materialRevisionId)
        return source?.objectId === ref.sourceId && citation.regionId === ref.regionId && ref.quote.includes(citation.quote)
      })))) throw new Error('Every rule knowledge reference needs mapped evidence')
    }
    const common = { caseId: context.caseId, inputSnapshot: context.inputSnapshot, actor: context.sessionId, origin: 'agent' as const }
    const specObjectId = 'skill-spec-' + spec.name, oldSpec = repository.latest(context.caseId, specObjectId)
    const specRevision = repository.write({ ...common, key: 'skill-spec:' + key, objectId: specObjectId, kind: 'skill_spec',
      expectedRevision: oldSpec?.revision ?? 0, value: { spec, requestRevisionId: input.revision.id, dependencies: input.dependencies.map(item => item.id) } })
    const lineageId = input.request.schema === 'deeptacit.skill-request.v2' ? input.request.lineageId
      : 'skill_' + domainDigest([context.caseId, input.revision.objectId, 'skill-lineage']).slice(0, 32)
    const capabilityBundle = buildCapabilityBundle(spec, lineageId, specRevision.id), capabilityDigest = capabilityBundleDigest(capabilityBundle)
    const capabilityObjectId = 'capability-bundle-' + lineageId, oldCapability = repository.latest(context.caseId, capabilityObjectId)
    const capabilityRevision = repository.write({ ...common, key: 'capability-bundle:' + key, objectId: capabilityObjectId,
      kind: 'skill_capability_bundle', expectedRevision: oldCapability?.revision ?? 0, value: capabilityBundle })
    const changeSetObjectId = 'skill-change-set-' + lineageId, oldChangeSet = repository.latest(context.caseId, changeSetObjectId)
    const capabilityUnchanged = oldCapability?.digest === capabilityRevision.digest
    const changeSetRevision = capabilityUnchanged && oldChangeSet ? oldChangeSet : repository.write({ ...common, key: 'skill-change-set:' + key,
      objectId: changeSetObjectId, kind: 'skill_change_set', expectedRevision: oldChangeSet?.revision ?? 0,
      value: buildSkillChangeSet(oldCapability?.value, capabilityBundle, oldCapability?.id, capabilityRevision.id) })
    const outputMode = input.request.schema === 'deeptacit.skill-request.v2' ? input.request.outputMode : 'single'
    const inputDigest = domainDigest([input.request.inputDigest, capabilityDigest, outputMode])
    const output = compileSkillOutput(capabilityBundle, inputDigest, outputMode, true), bundle = output.router
    if (input.request.pilot && output.standalones.length + (output.standaloneDrafts?.length ?? 0) !== 2)
      throw new Error('Pilot requires two independently packaged capability drafts')
    const digest = bundleDigest(bundle), outputDigest = skillOutputDigest(output), directory = join(stateDir, 'blobs')
    const path = join(directory, digest + '.skill.json'), outputPath = join(directory, outputDigest + '.skill-output.json')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (!existsSync(path)) writeFileSync(path, canonical(bundle), { flag: 'wx', mode: 0o600 })
    if (readFileSync(path, 'utf8') !== canonical(bundle)) throw new Error('Skill bundle snapshot mismatch')
    if (!existsSync(outputPath)) writeFileSync(outputPath, canonical(output), { flag: 'wx', mode: 0o600 })
    if (readFileSync(outputPath, 'utf8') !== canonical(output)) throw new Error('Skill output snapshot mismatch')
    const value: SkillCandidate = { schema: 'deeptacit.skill-candidate.v2', requestRevisionId: input.revision.id,
      specRevisionId: specRevision.id, capabilityBundleRevisionId: capabilityRevision.id, capabilityBundleDigest: capabilityDigest,
      inputDigest, bundleDigest: digest, outputDigest, deliveryPlanDigest: domainDigest(output.plan), changeSetRevisionId: changeSetRevision.id,
      dependencies: input.dependencies.map(item => item.id), outputMode,
      blockers: bundle.manifest.blockers, status: 'draft', expertConfirmation: false }
    const objectId = 'skill-candidate-' + spec.name, old = repository.latest(context.caseId, objectId)
    return repository.write({ ...common, key: 'skill-candidate:' + key, objectId, kind: 'skill_candidate', expectedRevision: old?.revision ?? 0, value,
      event: { kind: 'skill.candidate_submitted', mandateId: context.mandateId, source: 'agent', actor: context.sessionId,
        causeId: 'evt-' + domainDigest([input.revision.id, 'skill.requested']), summary: '技能草案已编制，尚未核验、行为评测和发布：' + spec.title } })
  })
}

/** Downloads preserve historical drafts but never imply currentness or official release. */
export function readSkillBundle(repository: DomainRepository, stateDir: string, caseId: string, candidateRevisionId: string): SkillBundle {
  const revision = sameCase(repository, caseId, candidateRevisionId)
  if (revision.kind !== 'skill_candidate') throw new Error('Unknown skill candidate')
  const candidate = revision.value as SkillCandidate
  if (!/^[a-f0-9]{64}$/.test(candidate.bundleDigest)) throw new Error('Invalid bundle reference')
  const bundle = JSON.parse(readFileSync(join(stateDir, 'blobs', candidate.bundleDigest + '.skill.json'), 'utf8')) as SkillBundle
  validateBundle(bundle)
  if (bundleDigest(bundle) !== candidate.bundleDigest || bundle.manifest.inputDigest !== candidate.inputDigest) throw new Error('Skill candidate bundle mismatch')
  if (candidate.schema === 'deeptacit.skill-candidate.v2') {
    const capabilityRevision = sameCase(repository, caseId, candidate.capabilityBundleRevisionId)
    if (capabilityRevision.kind !== 'skill_capability_bundle') throw new Error('Skill candidate Capability Bundle is missing')
    const capabilityBundle = CapabilityBundleSchema.parse(capabilityRevision.value)
    if (capabilityBundleDigest(capabilityBundle) !== candidate.capabilityBundleDigest
      || bundle.manifest.schema === 'deeptacit.skill-package.v1' || bundle.manifest.capabilityBundleDigest !== candidate.capabilityBundleDigest)
      throw new Error('Skill candidate Capability Bundle mismatch')
    if (candidate.changeSetRevisionId) {
      const changeSetRevision = sameCase(repository, caseId, candidate.changeSetRevisionId)
      if (changeSetRevision.kind !== 'skill_change_set' || SkillChangeSetSchema.parse(changeSetRevision.value).toCapabilityBundleRevisionId !== capabilityRevision.id)
        throw new Error('Skill candidate change_set mismatch')
    }
  }
  return bundle
}

export function readSkillOutput(repository: DomainRepository, stateDir: string, caseId: string, candidateRevisionId: string): SkillOutput {
  const revision = sameCase(repository, caseId, candidateRevisionId)
  if (revision.kind !== 'skill_candidate') throw new Error('Unknown skill candidate')
  const candidate = revision.value as SkillCandidate
  if (candidate.schema !== 'deeptacit.skill-candidate.v2' || !candidate.outputDigest || !/^[a-f0-9]{64}$/.test(candidate.outputDigest))
    throw new Error('Historical candidate has no single/pack output snapshot')
  const output = JSON.parse(readFileSync(join(stateDir, 'blobs', candidate.outputDigest + '.skill-output.json'), 'utf8')) as SkillOutput
  validateSkillOutput(output)
  if (skillOutputDigest(output) !== candidate.outputDigest || output.mode !== candidate.outputMode
    || output.capabilityBundleDigest !== candidate.capabilityBundleDigest || bundleDigest(output.router) !== candidate.bundleDigest
    || domainDigest(output.plan) !== candidate.deliveryPlanDigest) throw new Error('Skill output snapshot mismatch')
  return output
}

/** Read-only view of the four compiled layers; never reconstruct missing historical business semantics. */
export function readSkillProcedure(repository: DomainRepository, stateDir: string, caseId: string, candidateRevisionId: string) {
  const bundle = readSkillBundle(repository, stateDir, caseId, candidateRevisionId), candidate = sameCase(repository, caseId, candidateRevisionId)
  const resource = (path: string) => JSON.parse(bundle.files.find(file => file.path === path)!.content)
  return { schema: 'deeptacit.skill-procedure-view.v1', caseId, candidateRevisionId,
    needsRevalidation: revisionChanges(repository, caseId, candidate.id).length > 0,
    bundleDigest: bundleDigest(bundle), manifest: bundle.manifest,
    ...(bundle.manifest.schema === 'deeptacit.skill-package.v3' ? { status: 'draft',
      procedure: resource('procedure/procedure.json'), provenance: resource('provenance/procedure-refs.json'),
      behaviorRequirements: resource('evaluation/behavior-requirements.json'), build: resource('BUILD_INFO.json') }
      : { status: 'legacy_without_procedure', notice: '历史包没有结构化业务规程；保留原样，重新编制后才能进行规程核验和新发布。' }) }
}

export function caseSkills(repository: DomainRepository, caseId: string) {
  if (repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
  const revisions = repository.revisions(caseId), latest = new Map(revisions.map(item => [item.objectId, item]))
  return { caseId, releaseAvailable: false, knowledge: [...latest.values()].filter(item => item.kind === 'knowledge' && knowledgeLifecycle(repository, caseId, item.objectId).state === 'active').map(item => ({ revisionId: item.id,
    title: (item.value as Finding).title, ...( (item.value as Finding).discovery ? { discovery: (item.value as Finding).discovery } : {}), needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 })),
    requests: [...latest.values()].filter(item => item.kind === 'skill_request'),
    capabilityBundles: revisions.filter(item => item.kind === 'skill_capability_bundle').map(item => {
      const bundle = CapabilityBundleSchema.parse(item.value)
      return { ...item, capabilityCount: bundle.capabilities.length, contentRouting: Object.fromEntries(
        ['verified', 'reference', 'needs_review', 'rejected'].map(disposition => [disposition, bundle.content.filter(content => content.disposition === disposition).length])),
        coverage: bundle.coverage, current: latest.get(item.objectId)?.id === item.id,
        needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 }
    }),
    changeSets: revisions.filter(item => item.kind === 'skill_change_set').map(item => ({ ...item, value: SkillChangeSetSchema.parse(item.value),
      current: latest.get(item.objectId)?.id === item.id })),
    registry: revisions.filter(item => item.kind === 'skill_registry_entry').map(item => ({ ...item,
      current: latest.get(item.objectId)?.id === item.id, needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0,
      activeForNewTasks: latest.get(item.objectId)?.id === item.id && revisionChanges(repository, caseId, item.id).length === 0 })),
    checkRequests: revisions.filter(item => item.kind === 'skill_check_request'),
    checks: revisions.filter(item => item.kind === 'skill_check').map(item => ({ ...item, needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 })),
    trialRequests: revisions.filter(item => item.kind === 'skill_trial_request'),
    trials: revisions.filter(item => item.kind === 'skill_trial').map(item => ({ ...item, needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 })),
    candidates: revisions.filter(item => item.kind === 'skill_candidate').map(item => {
      const spec = (repository.revision((item.value as SkillCandidate).specRevisionId)?.value as { spec?: { schema?: string; procedure?: import('./procedure.ts').OperatingProcedure } })?.spec
      return { ...item, ...(spec?.schema === 'deeptacit.skill-spec.v3' ? { qualification: skillQualification(repository, caseId, item.id) } : {}), ...(spec?.procedure ? { procedure: { digest: procedureDigest(spec.procedure), flows: spec.procedure.flows.map(flow => ({ id: flow.id,
        nodes: flow.nodes.length, branches: flow.edges.length, waits: flow.nodes.filter(node => node.kind === 'wait').length,
        escalations: flow.nodes.filter(node => node.kind === 'escalate').length, paths: flow.paths.length })) } } : {}),
        current: latest.get(item.objectId)?.id === item.id, needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 }
    }) }
}
