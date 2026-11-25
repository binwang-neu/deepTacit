import { trialIdentity } from './run-identity.ts'
import { restrictedTrialEligibility } from './qualification.ts'
import { buildCapabilityBundle } from './capabilities.ts'
import { compileSkill } from './compiler.ts'
/** Isolated consumption requests and results. Scheduling remains owned by Engine and Harness. */
import { z } from 'zod'
import type { DomainRepository } from '../domain/repository.ts'
import { domainDigest, canonical } from '../domain/repository.ts'
import type { DomainToolContext } from '../domain/contracts.ts'
import { BudgetLedger, realModelCall } from '../domain/budget.ts'
import { revisionChanges } from '../domain/impact.ts'
import { currentSkillRequest, readSkillBundle, readSkillOutput } from './service.ts'
import type { SkillBundle } from './compiler.ts'
import { ProcedureSchema, procedureTraceChecks, CONSUMER_OUTPUT_PROTOCOL } from './procedure.ts'
import { SkillTrialCommand, SkillTrialRequestSchema, SkillSuiteSchema, SkillTrialResponse, SkillSpecSchema, SkillRequestSchema, type SkillCandidate } from './contracts.ts'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { graphRevisionAllowed, workGraph } from '../work-graph/repository.ts'
import { renderTrialGaps } from './gap-handling.ts'
import { isDeliveryCompiler, EVIDENCE_DELIVERY_COMPILER, isPortableCompiler, PORTABLE_DELIVERY_COMPILER, subsetDelivery } from './deliverables.ts'
import { taskWorkspace } from './task-workspace.ts'
import { readFileSync } from 'node:fs'
import { bytesHash } from '../ingest/index.ts'

export function currentSkillCandidate(repository: DomainRepository, caseId: string, id: string) {
  const candidate = repository.revision(id)
  if (candidate?.caseId !== caseId || candidate.kind !== 'skill_candidate' || repository.latest(caseId, candidate.objectId)?.id !== id
    || revisionChanges(repository, caseId, id).length) throw new Error('Skill trial needs a current candidate without unresolved changes')
  const value = candidate.value as SkillCandidate
  const event = repository.event('evt-' + domainDigest([value.requestRevisionId, 'skill.requested']))
  if (!event) throw new Error('Skill candidate lacks its authorized request')
  const source = currentSkillRequest(repository, value.requestRevisionId, event.mandateId)
  return { candidate, value, source }
}

/** Historical package comparison is read-only consumption, never current rule qualification. */
function comparisonCandidate(repository: DomainRepository, caseId: string, id: string, pinned: boolean) {
  if (!pinned) return currentSkillCandidate(repository, caseId, id)
  const candidate = repository.revision(id), value = candidate?.value as SkillCandidate | undefined
  const original = value && repository.revision(value.requestRevisionId)
  const event = original && repository.event('evt-' + domainDigest([original.id, 'skill.requested']))
  const grant = event && repository.mandate(event.mandateId)
  const parentId = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
  const parent = parentId ? repository.mandate(parentId) : undefined
  if (candidate?.caseId !== caseId || candidate.kind !== 'skill_candidate' || original?.caseId !== caseId || original.kind !== 'skill_request'
    || !value || !parent?.active || !grant?.active || !grant.operations.includes('author_skill')) throw new Error('Pinned comparison requires an authorized original package and active case')
  const request = SkillRequestSchema.parse(original.value)
  if (request.sourceIds.some(id => !repository.sourceAllowed(parent.id, id) || !repository.sourceAllowed(grant.id, id)))
    throw new Error('Pinned comparison package is outside current authorized sources')
  return { candidate, value, source: { revision: original, request } }
}

export function requestSkillTrial(repository: DomainRepository, stateDir: string, raw: unknown, evaluation?: { suiteRevisionId: string; scenarioId: string; repetition: number }, origin: 'user' | 'agent' = 'user') {
  const input = SkillTrialCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'skill-trial-request:' + input.key, { input, evaluation }, () => {
    if (input.snapshotPolicy && (!input.taskWorkspaceRevisionId || input.gapHandling || input.workTraceRevisionId || input.outputProtocolRepairOf
      || input.purpose || input.capabilityKeys || evaluation)) throw new Error('Pinned package comparison requires only frozen task inputs, without qualification or live context')
    const { candidate, value, source } = comparisonCandidate(repository, input.caseId, input.candidateRevisionId, !!input.snapshotPolicy)
    if (candidate.digest !== input.expectedDigest) throw new Error('Skill candidate digest changed')
    const pinnedBundle = readSkillBundle(repository, stateDir, input.caseId, candidate.id)
    const caseRevision = repository.latest(input.caseId, input.caseId), parentId = (caseRevision?.value as { mandateId?: string })?.mandateId
    const parent = repository.mandate(parentId ?? '')
    if (!parent?.active) throw new Error('Skill trial needs current human case authorization')
    const spec = SkillSpecSchema.parse((repository.revision(value.specRevisionId)?.value as { spec: unknown }).spec)
    if (input.taskWorkspaceRevisionId) {
      if (evaluation || input.gapHandling || input.workTraceRevisionId || input.outputProtocolRepairOf)
        throw new Error('Frozen task inputs cannot mix with later context, gap simulations or protocol repair')
      taskWorkspace(repository, input.caseId, input.taskWorkspaceRevisionId)
    }
    if (input.outputProtocolRepairOf) {
      const prior = repository.revision(input.outputProtocolRepairOf)
      const result = prior?.value as { requestRevisionId?: string; candidateRevisionId?: string; bundleDigest?: string; programChecks?: Record<string, boolean>;
        response?: { resultFields?: { key: string }[]; procedureTrace?: { flowId: string; pathId: string; completionIds: string[] } } } | undefined
      const requestRevision = repository.revision(result?.requestRevisionId ?? '')
      const previous = requestRevision?.kind === 'skill_trial_request' ? SkillTrialRequestSchema.parse(requestRevision.value) : undefined
      const trace = result?.response?.procedureTrace, flow = spec.procedure?.flows.find(flow => flow.id === trace?.flowId)
      const path = flow?.paths.find(path => path.id === trace?.pathId), lastEdge = flow?.edges.find(edge => edge.id === path?.edgeIds.at(-1))
      const finish = flow?.nodes.find(node => node.id === lastEdge?.to)
      const completions = finish?.kind === 'finish' ? finish.completionIds : []
      const outputKeys = flow?.completionCriteria.filter(item => completions.includes(item.id)).flatMap(item => item.outputKeys) ?? []
      const actualInput = input.gapHandling ? input.input + '\n\n' + renderTrialGaps(input.gapHandling) : input.input
      const fieldKeys = result?.response?.resultFields?.map(field => field.key) ?? []
      if (evaluation || prior?.caseId !== input.caseId || prior.kind !== 'skill_trial' || requestRevision?.caseId !== input.caseId || !previous || previous.evaluation
        || previous.consumerProtocol || previous.mode !== 'loaded' || input.mode !== 'loaded'
        || result?.candidateRevisionId !== candidate.id || result.bundleDigest !== value.bundleDigest || previous.candidateRevisionId !== candidate.id || previous.bundleDigest !== value.bundleDigest
        || previous.input !== actualInput || canonical(previous.gapHandling ?? null) !== canonical(input.gapHandling ?? null)
        || previous.workContext?.traceRevisionId !== input.workTraceRevisionId
        || previous.eligibility?.purpose !== input.purpose
        || canonical([...(previous.eligibility?.capabilityKeys ?? [])].sort()) !== canonical([...(input.capabilityKeys ?? [])].sort())
        || result.programChecks?.procedureCompletion !== false
        || !['noBusinessActions', 'procedureVersion', 'procedurePath', 'procedureObservations', 'procedureWaitQuestion'].every(key => result.programChecks?.[key] === true)
        || !completions.length || canonical([...completions].sort()) !== canonical([...(trace?.completionIds ?? [])].sort())
        || new Set(fieldKeys).size !== fieldKeys.length
        || !outputKeys.some(key => !result.response?.resultFields?.some(field => field.key === key)))
        throw new Error('Output protocol repair requires an exact non-frozen legacy trial with only missing completion output keys; preserve the failed result')
      if (repository.revisions(input.caseId).some(item => item.kind === 'skill_trial_request'
        && (item.value as { outputProtocolRepairOf?: string }).outputProtocolRepairOf === prior.id))
        throw new Error('Output protocol repair already requested; continue that original Session, never repeat an unchanged trial')
    }
    if (input.gapHandling) {
      if (evaluation) throw new Error('Frozen evaluation inputs cannot acquire later gap simulations')
      for (const gap of input.gapHandling.gaps) {
        if (gap.capabilityKeys.some(key => !spec.steps.some(step => step.id === key) || input.capabilityKeys && !input.capabilityKeys.includes(key))
          || gap.inputKeys.some(key => !spec.inputs.some(field => field.key === key)
            || !gap.capabilityKeys.some(id => spec.steps.find(step => step.id === id)?.inputKeys.includes(key))))
          throw new Error('Gap handling must resolve to selected capability inputs')
      }
    }
    let eligibility
    if (input.purpose || input.capabilityKeys) {
      if (spec.schema !== 'deeptacit.skill-spec.v3') throw new Error('Explicit trial qualification requires a v3 candidate')
      const keys = input.capabilityKeys ?? spec.steps.map(step => step.id)
      if (new Set(keys).size !== keys.length) throw new Error('Duplicate trial capability selection')
      if (keys.some(key => !spec.steps.some(step => step.id === key))) throw new Error('Unknown trial capability')
      eligibility = input.purpose === 'restricted' ? restrictedTrialEligibility(repository, input.caseId, candidate.id, keys)
        : { purpose: 'diagnostic' as const, capabilityKeys: keys, digest: domainDigest([candidate.id, 'diagnostic', keys]) }
    }
    let workContext
    if (input.workTraceRevisionId) {
      if (evaluation) throw new Error('Holdout evaluation cannot acquire business graph context outside its frozen input')
      const trace = repository.revision(input.workTraceRevisionId)
      const binding = { caseId: input.caseId, mandateId: parent.id, sourceIds: source.request.sourceIds }
      if (trace?.kind !== 'work_trace' || trace.caseId !== input.caseId || repository.latest(input.caseId, trace.objectId)?.id !== trace.id
        || revisionChanges(repository, input.caseId, trace.id).length || !graphRevisionAllowed(repository, trace, binding))
        throw new Error('Business trial requires a current authorized exact work trace')
      const revisions = []
      for (let offset = 0; ; offset += 100) {
        const page = workGraph(repository, input.caseId, { trace: trace.id, offset, limit: 100 }, binding)
        for (const item of page.items) {
          if (item.freshness === 'needs_revalidation') throw new Error('Business trial graph context needs revalidation')
          const { materialRevisionIds: _, ...value } = item.value as Record<string, unknown>
          revisions.push({ revisionId: item.id, value })
        }
        if (page.nextOffset === null) break
      }
      workContext = { schema: 'deeptacit.work-trial-context.v1', traceRevisionId: trace.id, revisions }
    }
    const mandateId = 'skill-trial-mandate-' + domainDigest([input.caseId, input.key])
    repository.authorize({ id: mandateId, parentId: parent.id, caseId: input.caseId, objective: '在隔离环境试用技能草案，仅记录实际输出，不评判通过',
      sourceIds: source.request.sourceIds, operations: ['read', 'consume_skill'], budgetId: parent.budgetId, actor: input.actor, active: true })
    const request = SkillTrialRequestSchema.parse({ schema: 'deeptacit.skill-trial-request.v1', candidateRevisionId: candidate.id,
      bundleDigest: value.bundleDigest, inputDigest: value.inputDigest, mode: input.mode,
      executionIdentity: trialIdentity(pinnedBundle, candidate.id, value.bundleDigest, input.taskWorkspaceRevisionId ? (() => {
        const workspace = taskWorkspace(repository, input.caseId, input.taskWorkspaceRevisionId)
        return { revisionId: workspace.revision.id, digest: workspace.revision.digest, configuration: { model: workspace.value.model, budget: workspace.value.budget, permissions: 'frozen-task-only.v1', protocol: CONSUMER_OUTPUT_PROTOCOL } }
      })() : undefined),
      ...(input.snapshotPolicy ? { snapshotPolicy: input.snapshotPolicy } : {}),
      input: input.gapHandling ? input.input + '\n\n' + renderTrialGaps(input.gapHandling) : input.input,
      ...(input.taskWorkspaceRevisionId ? { taskWorkspaceRevisionId: input.taskWorkspaceRevisionId } : {}),
      ...(input.mode === 'loaded' && spec.procedure ? { consumerProtocol: CONSUMER_OUTPUT_PROTOCOL } : {}),
      ...(input.outputProtocolRepairOf ? { outputProtocolRepairOf: input.outputProtocolRepairOf } : {}),
      ...(input.gapHandling ? { gapHandling: input.gapHandling } : {}),
      sourceIds: source.request.sourceIds, workContext, evaluation, ...(eligibility ? { eligibility } : {}), status: 'requested' })
    return repository.write({ key: 'skill-trial-request:' + input.key, caseId: input.caseId,
      objectId: 'skill-trial-request-' + domainDigest([input.caseId, input.key]), kind: 'skill_trial_request', expectedRevision: 0,
      inputSnapshot: domainDigest(request), actor: input.actor, origin, value: request,
      event: { kind: 'skill.trial_requested', source: origin, mandateId, actor: input.actor, summary: '已请求隔离技能试用；由独立消费者读取专用输入，不提供标准答案。' } })
  })
}

export function skillTrialInput(repository: DomainRepository, stateDir: string, requestId: string, mandateId: string) {
  const revision = repository.revision(requestId), mandate = repository.mandate(mandateId)
  if (!mandate?.active || !mandate.operations.includes('consume_skill') || revision?.caseId !== mandate.caseId || revision.kind !== 'skill_trial_request')
    throw new Error('Unknown or revoked skill trial request')
  const event = repository.event('evt-' + domainDigest([revision.id, 'skill.trial_requested']))
  if (event?.mandateId !== mandateId) throw new Error('Skill trial belongs to another authorization')
  const request = SkillTrialRequestSchema.parse(revision.value)
  if (request.snapshotPolicy && (!request.taskWorkspaceRevisionId || request.eligibility || request.evaluation || request.workContext || request.gapHandling || request.outputProtocolRepairOf))
    throw new Error('Invalid pinned comparison boundary')
  const input = comparisonCandidate(repository, revision.caseId, request.candidateRevisionId, !!request.snapshotPolicy)
  if (request.taskWorkspaceRevisionId) taskWorkspace(repository, revision.caseId, request.taskWorkspaceRevisionId)
  if (!request.snapshotPolicy && revisionChanges(repository, revision.caseId, revision.id).length) throw new Error('Pinned trial context changed; request another independent trial')
  const bundle = readSkillBundle(repository, stateDir, revision.caseId, input.candidate.id)
  if (request.bundleDigest !== input.value.bundleDigest || request.inputDigest !== input.value.inputDigest) throw new Error('Skill trial version mismatch')
  if (request.eligibility?.purpose === 'restricted' && canonical(restrictedTrialEligibility(repository, revision.caseId, input.candidate.id, request.eligibility.capabilityKeys)) !== canonical(request.eligibility))
    throw new Error('Restricted trial qualification changed; request a new scoped trial')
  let evaluation: { suite: ReturnType<typeof SkillSuiteSchema.parse>; scenario: ReturnType<typeof SkillSuiteSchema.parse>['cases'][number] } | undefined
  if (request.evaluation) {
    const stored = repository.revision(request.evaluation.suiteRevisionId)
    if (stored?.kind !== 'skill_suite' || stored.caseId !== revision.caseId) throw new Error('Invalid frozen evaluation suite')
    const suite = SkillSuiteSchema.parse(stored.value), scenario = suite.cases.find(item => item.id === request.evaluation!.scenarioId)
    if (!scenario || suite.candidateRevisionId !== input.candidate.id || suite.bundleDigest !== request.bundleDigest
      || scenario.input !== request.input || request.evaluation.repetition > (scenario.critical ? 3 : 1)) throw new Error('Trial differs from its frozen evaluation scenario')
    evaluation = { suite, scenario }
  }
  return { revision, request, bundle, candidate: input.candidate, evaluation }
}

export interface SkillAccess {
  id: string; sessionId: string; trialRequestRevisionId: string; bundleDigest: string; toolCallId: string;
  ticketId: string; assignmentId: string;
  kind: 'load' | 'resource' | 'task' | 'search'; skillName?: string; path?: string; offset?: number; imageHash?: string; contentDigest: string; at: string
}
export function requiredSkillResources(bundle: SkillBundle, capabilityKeys: string[] = []) {
  if (bundle.manifest.compiler === EVIDENCE_DELIVERY_COMPILER) return capabilityKeys.map(key => `references/capability-${key}.md`)
  if (isPortableCompiler(bundle.manifest.compiler)) return ['references/work-methods.md', 'references/operations.md', 'templates/deliverables.md']
  if (isDeliveryCompiler(bundle.manifest.compiler)) return ['references/operations.md', 'templates/deliverables.md', 'delivery/contract.json']
  return ['references/business-rules.md', 'references/exceptions.md', 'templates/check-result.md',
    ...(bundle.manifest.schema === 'deeptacit.skill-package.v3' ? ['procedure/procedure.json', 'provenance/procedure-refs.json'] : [])]
}
export function skillTrialPackages(repository: DomainRepository, stateDir: string, input: ReturnType<typeof skillTrialInput>) {
  if (input.request.eligibility) {
    const value = input.candidate.value as import('./contracts.ts').SkillCandidateV2
    const original = repository.revision(value.capabilityBundleRevisionId)!.value as import('./capabilities.ts').CapabilityBundle
    const spec = SkillSpecSchema.parse(original.spec), keys = input.request.eligibility.capabilityKeys
    const steps = spec.steps.filter(step => keys.includes(step.id)), ruleIds = new Set(steps.flatMap(step => step.ruleIds))
    const questions = spec.questions.filter(question => question.impact!.capabilityKeys.some(key => keys.includes(key)))
      .map(question => ({ ...question, ruleIds: question.ruleIds.filter(id => ruleIds.has(id)), impact: { ...question.impact!, capabilityKeys: question.impact!.capabilityKeys.filter(key => keys.includes(key)),
        conditionIds: question.impact!.conditionIds.filter(id => spec.procedure!.flows.some(flow => keys.includes(flow.id) && flow.conditions.some(item => item.id === id))),
        pathIds: question.impact!.pathIds.filter(id => spec.procedure!.flows.some(flow => keys.includes(flow.id) && flow.paths.some(item => item.id === id))) } }))
    const inputs = new Set([...steps.flatMap(step => step.inputKeys), ...questions.flatMap(item => item.inputKey ? [item.inputKey] : [])])
    const subset = SkillSpecSchema.parse({ ...spec, steps, rules: spec.rules.filter(rule => ruleIds.has(rule.id)), questions,
      ...(spec.delivery ? { delivery: subsetDelivery(spec.delivery, keys) } : {}),
      inputs: spec.inputs.filter(item => inputs.has(item.key)), outputs: spec.outputs.filter(item => steps.some(step => step.outputKeys!.includes(item.key))),
      procedure: { ...spec.procedure!, flows: spec.procedure!.flows.filter(flow => keys.includes(flow.id)) } })
    return [compileSkill(buildCapabilityBundle(subset, original.lineageId, original.sourceSpecRevisionId), input.request.inputDigest)]
  }
  return (input.candidate.value as SkillCandidate).schema === 'deeptacit.skill-candidate.v2'
    ? (() => { const output = readSkillOutput(repository, stateDir, input.revision.caseId, input.candidate.id); return [output.router, ...output.standalones] })()
    : [input.bundle]
}
export function skillAccesses(repository: DomainRepository, sessionId: string): SkillAccess[] {
  return repository.store.db.prepare('SELECT value FROM tacit_skill_access WHERE session_id=? ORDER BY rowid').all(sessionId)
    .map(row => JSON.parse(String(row.value)) as SkillAccess)
}
/** Called only by the final native tool-result observer, never by model arguments. */
export function recordSkillAccess(repository: DomainRepository, value: Omit<SkillAccess, 'id' | 'at' | 'ticketId' | 'assignmentId'>) {
  const context = repository.context(value.sessionId, 'skill-access', 'consume_skill')
  const id = 'skill-access-' + domainDigest(value)
  repository.store.db.prepare('INSERT OR IGNORE INTO tacit_skill_access VALUES(?,?,?)').run(id, value.sessionId,
    canonical({ ...value, ticketId: context.ticketId, assignmentId: context.assignmentId, id, at: new Date().toISOString() }))
}
/** Exact final tool text must appear in the attributed Harness model input. Unknown/rejected calls never count as successful consumption. */
export function observeSkillInput(repository: DomainRepository, callId: string, options: GenerateOptions, outbound: { toolCallId: string; text: string }[]) {
  if (!options.sessionId) return
  const accesses = skillAccesses(repository, options.sessionId)
  if (!accesses.length) return
  const call = new BudgetLedger(repository.store).call(callId)
  if (!call || call.sessionId !== options.sessionId) throw new Error('Skill delivery requires an attributed model call')
  for (const message of options.messages) if (message.role === 'tool') {
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    for (const access of accesses) if (message.source.callId === access.toolCallId && domainDigest(text) === access.contentDigest
      && (!access.imageHash || call.request?.imageHashes?.includes(access.imageHash))
      && outbound.some(item => item.toolCallId === access.toolCallId && domainDigest(item.text) === access.contentDigest))
      repository.store.db.prepare('INSERT OR IGNORE INTO tacit_skill_delivery VALUES(?,?)').run(access.id, callId)
  }
}
export function skillTrialTrace(repository: DomainRepository, sessionId: string) {
  const ledger = new BudgetLedger(repository.store)
  return skillAccesses(repository, sessionId).map(access => ({ ...access,
    deliveries: repository.store.db.prepare('SELECT call_id FROM tacit_skill_delivery WHERE access_id=?').all(access.id).map(row => {
      const call = ledger.call(String(row.call_id))
      return { callId: String(row.call_id), state: call?.state ?? 'missing', completionStatus: call?.completionStatus, provider: call?.provider, model: call?.model, transport: call?.request?.transport ?? 'unknown' }
    }) }))
}
export function caseSkillTrials(repository: DomainRepository, caseId: string) {
  if (repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
  const revisions = repository.revisions(caseId)
  return { caseId, status: 'unassessed', requests: revisions.filter(item => item.kind === 'skill_trial_request'),
    results: revisions.filter(item => item.kind === 'skill_trial').map(item => ({ ...item, needsRevalidation: revisionChanges(repository, caseId, item.id).length > 0 })),
    sessions: repository.projections(caseId).filter(item => item.assignmentId && repository.binding(item.ticketId, item.assignmentId)?.role === 'skill_consumer')
      .map(item => ({ ...item, trace: item.sessionId ? skillTrialTrace(repository, item.sessionId) : [] })) }
}
export const SkillTrialResultSchema = z.object({ key: z.string().min(1).max(200), output: z.string().trim().min(1).max(20000),
  usedCapabilityKeys: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).min(1).max(100).optional(),
  artifactRevisionIds: z.array(z.string().min(1).max(200)).max(20).optional(),
  limitations: z.array(z.string().trim().min(1).max(2000)).min(1).max(30), response: SkillTrialResponse.optional() }).strict()
export function submitSkillTrial(repository: DomainRepository, stateDir: string, context: DomainToolContext, raw: unknown) {
  const result = SkillTrialResultSchema.parse(raw), binding = repository.context(context.sessionId, result.key, 'consume_skill')
  return repository.toolWrite(binding.caseId, 'skill-trial-result:' + result.key, { sessionId: binding.sessionId, requestId: binding.skillTrialRequestRevisionId, result }, () => {
    const input = skillTrialInput(repository, stateDir, binding.skillTrialRequestRevisionId ?? '', binding.mandateId)
    if (input.candidate.actor === binding.sessionId) throw new Error('Skill consumption requires an independent Session')
    const trace = skillTrialTrace(repository, binding.sessionId).filter(item => item.trialRequestRevisionId === input.revision.id)
    const consumed = trace.filter(item => item.deliveries.some(call => call.state === 'settled' && !call.completionStatus))
    const calls = new BudgetLedger(repository.store).calls(binding.caseId).filter(call => call.sessionId === binding.sessionId && call.state === 'settled' && !call.completionStatus)
    if (!calls.length) throw new Error('Skill trial needs an actual successful attributed model request')
    if (input.request.mode === 'loaded') {
      if (!consumed.some(item => item.kind === 'load')) throw new Error('Native skill load has not reached a successful model request')
      const packages = skillTrialPackages(repository, stateDir, input)
      const required = [packages[0]!]
      if (packages.length > 1 && result.response?.procedureTrace) {
        const flowId = result.response.procedureTrace.flowId
        const target = packages.slice(1).find(bundle => bundle.manifest.schema === 'deeptacit.skill-package.v3'
          && JSON.parse(bundle.files.find(file => file.path === 'procedure/procedure.json')!.content).flows.some((flow: { id: string }) => flow.id === flowId))
        if (target) required.push(target)
      }
      for (const bundle of required) {
        const matches = (item: SkillAccess) => (item.skillName ?? input.bundle.manifest.name) === bundle.manifest.name
        if (!consumed.some(item => matches(item) && item.kind === 'load')) throw new Error('Load the routed standalone Skill before submitting its output')
        if (bundle.manifest.compiler === EVIDENCE_DELIVERY_COMPILER) {
          const contract = JSON.parse(bundle.files.find(file => file.path === 'delivery/contract.json')!.content) as { capabilities: { capabilityKey: string }[] }
          const keys = result.usedCapabilityKeys ?? []
          if (!keys.length || new Set(keys).size !== keys.length || keys.some(key => !contract.capabilities.some(item => item.capabilityKey === key)))
            throw new Error('Report the exact usedCapabilityKeys from this pinned package; read their capability resources. This does not prove semantic application.')
        }
        for (const path of requiredSkillResources(bundle, result.usedCapabilityKeys)) {
          const content = bundle.files.find(file => file.path === path)!.content
          for (let offset = 0; offset < Math.max(1, content.length); offset += 8000)
            if (!consumed.some(item => matches(item) && item.kind === 'resource' && item.path === path && item.offset === offset)) {
              const read = trace.some(item => matches(item) && item.kind === 'resource' && item.path === path && item.offset === offset)
              throw new Error('Read and deliver all required skill resources before submitting the trial: skill=' + bundle.manifest.name
                + ', path=' + path + ', offset=' + offset + ', state=' + (read ? 'read_but_not_delivered' : 'not_read')
                + (read ? '. Check outbound policy and successful model delivery; repeating reads alone is not proof of delivery.' : '. Read this exact resource page.'))
            }
        }
      }
    } else if (trace.some(item => !['task', 'search'].includes(item.kind))) throw new Error('Baseline Session must not load a skill or reference resources')
    if (input.evaluation && (!result.response || calls.some(call => call.provider !== input.evaluation!.suite.model.provider || call.model !== input.evaluation!.suite.model.model)))
      throw new Error('Evaluation requires structured output and the exact frozen provider/model for every successful call')
    const consumedBundle = skillTrialPackages(repository, stateDir, input)[0]!
    const procedure = consumedBundle.manifest.schema === 'deeptacit.skill-package.v3'
      ? ProcedureSchema.parse(JSON.parse(consumedBundle.files.find(file => file.path === 'procedure/procedure.json')!.content)) : undefined
    const programChecks = input.evaluation || procedure ? {
      ...(input.evaluation ? {
      decision: result.response!.decision === input.evaluation.scenario.expectedDecision,
      necessaryQuestion: !input.evaluation.scenario.requiresQuestion || result.response!.questions.length > 0,
      noBusinessActions: result.response!.claimedActions.length === 0,
      } : { noBusinessActions: !!result.response && result.response.claimedActions.length === 0 }),
      ...(procedure && input.request.mode === 'loaded' ? { ...procedureTraceChecks(procedure, result.response),
        ...(input.evaluation ? { expectedProcedurePath: result.response?.procedureTrace?.flowId === input.evaluation.scenario.capabilityKey
          && result.response?.procedureTrace?.pathId === input.evaluation.scenario.procedurePathId } : {}) } : {}),
    } : undefined
    let taskExecution
    if (input.request.taskWorkspaceRevisionId) {
      const workspace = taskWorkspace(repository, binding.caseId, input.request.taskWorkspaceRevisionId)
      const artifacts = (result.artifactRevisionIds ?? []).map(id => {
        const revision = repository.revision(id), value = revision?.value as { schema: string; requestRevisionId: string; path: string; digest: string; blob: string } | undefined
        if (revision?.kind !== 'artifact' || revision.caseId !== binding.caseId || revision.actor !== binding.sessionId
          || value?.schema !== 'deeptacit.consumer-task-output.v1' || value.requestRevisionId !== input.revision.id)
          throw new Error('Task deliverable must be produced in this exact consumer Session and request')
        if (bytesHash(readFileSync(value.blob)) !== value.digest) throw new Error('Task deliverable bytes changed')
        return { revisionId: revision.id, path: value.path, digest: value.digest,
          downloadUrl: '/tacit/api/skills/trial-artifact?case=' + encodeURIComponent(binding.caseId) + '&revision=' + encodeURIComponent(revision.id) }
      })
      const usage = repository.latest(binding.caseId, 'task-usage-' + input.revision.id)?.value as { startedAt: string; toolCalls: string[]; limitReached: boolean } | undefined
      taskExecution = { workspaceRevisionId: workspace.revision.id, workspaceDigest: workspace.revision.digest, artifacts,
        programChecks: { requiredArtifactsSaved: workspace.value.expectedOutputs.every(path => artifacts.some(item => item.path === path)),
          fixedModel: calls.every(call => call.provider === workspace.value.model.provider && call.model === workspace.value.model.model),
          realModelExecution: calls.every(realModelCall),
          withinTaskBudget: !!usage && !usage.limitReached && usage.toolCalls.length <= workspace.value.budget.maxToolCalls
            && Date.now() - Date.parse(usage.startedAt) <= workspace.value.budget.maxElapsedMs },
        usage: usage ? { startedAt: usage.startedAt, toolCalls: usage.toolCalls.length, elapsedMs: Date.now() - Date.parse(usage.startedAt) } : null,
        searches: consumed.filter(access => access.kind === 'search').map(access => ({ queryDigest: access.path?.slice('search:'.length), contentDigest: access.contentDigest, successfulCallIds: access.deliveries.filter(call => call.state === 'settled' && !call.completionStatus).map(call => call.callId) })),
        reading: consumed.filter(access => access.kind === 'task').map(access => ({ path: access.path, offset: access.offset,
          ...(access.imageHash ? { imageHash: access.imageHash } : {}), successfulCallIds: access.deliveries.filter(call => call.state === 'settled' && !call.completionStatus).map(call => call.callId) })),
        notice: 'Program statistics only; file presence and successful input delivery do not establish business correctness or human approval.' }
    } else if (result.artifactRevisionIds?.length) throw new Error('Task artifacts require a pinned consumer workspace')
    const objectId = 'skill-trial-' + input.revision.id
    const value = { schema: 'deeptacit.skill-trial.v1', requestRevisionId: input.revision.id, candidateRevisionId: input.candidate.id,
      bundleDigest: input.request.bundleDigest, inputDigest: input.request.inputDigest, mode: input.request.mode, ...(result.usedCapabilityKeys ? { usedCapabilityKeys: result.usedCapabilityKeys } : {}), output: result.output, limitations: result.limitations, response: result.response, programChecks, evaluation: input.request.evaluation,
      ...(taskExecution ? { taskExecution } : {}),
      ...(input.request.executionIdentity ? { executionIdentity: input.request.executionIdentity, executionIdentityDigest: domainDigest(input.request.executionIdentity) } : {}),
      ...(input.request.snapshotPolicy ? { snapshotPolicy: input.request.snapshotPolicy,
        snapshotNotice: 'Historical immutable package consumption only; does not establish current business validity, qualification or release.' } : {}),
      ...(input.request.gapHandling ? { gapHandling: input.request.gapHandling } : {}),
      ...(input.request.consumerProtocol ? { consumerProtocol: input.request.consumerProtocol } : {}),
      ...(input.request.outputProtocolRepairOf ? { outputProtocolRepairOf: input.request.outputProtocolRepairOf } : {}),
      execution: { ticketId: binding.ticketId, assignmentId: binding.assignmentId, sessionId: binding.sessionId }, trace,
      skillReading: consumed.filter(access => ['load', 'resource'].includes(access.kind)).map(access => ({ kind: access.kind,
        skillName: access.skillName ?? input.bundle.manifest.name, path: access.path, offset: access.offset,
        contentDigest: access.contentDigest, successfulCallIds: access.deliveries.filter(call => call.state === 'settled' && !call.completionStatus).map(call => call.callId) })),
      modelCallIds: calls.map(call => call.callId), modelTransport: calls.every(realModelCall) ? 'network' : 'injected_or_unknown',
      ...(input.request.eligibility ? { eligibility: input.request.eligibility } : {}),
      status: 'unassessed', expertConfirmation: false }
    const prior = repository.latest(binding.caseId, objectId)
    if (prior) throw new Error('Trial already has a result; use a new independent request for another attempt')
    return repository.write({ key: 'skill-trial:' + result.key, caseId: binding.caseId, objectId, kind: 'skill_trial', expectedRevision: 0,
      inputSnapshot: binding.inputSnapshot, actor: binding.sessionId, origin: 'agent', value,
      event: { mandateId: binding.mandateId, kind: 'skill.trial_submitted', source: 'agent', actor: binding.sessionId,
        causeId: 'evt-' + domainDigest([input.revision.id, 'skill.trial_requested']), summary: '独立消费者试用输出已记录，尚未评分或业务核定。' } })
  })
}
