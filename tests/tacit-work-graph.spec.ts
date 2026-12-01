/** Synthetic engineering fixtures; these are not the IC business holdout or real-model acceptance. */
import { expect, test } from 'vitest'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { claimTargets, publication } from '../src/tacit/domain/publication.ts'
import { persistWorkGraph, workGraph, bindKnowledgeGraph } from '../src/tacit/work-graph/repository.ts'
import { WorkGraphProposalSchema, type WorkGraphProposal } from '../src/tacit/work-graph/contracts.ts'
import { revisionChanges, revisionDependencies, invalidateDependents } from '../src/tacit/domain/impact.ts'
import { revalidationItems } from '../src/tacit/domain/revalidation.ts'
import { revalidationVerificationContext, revalidationDependencyIndex, reviewableRevalidationCandidate, reviewableRevalidationVerification } from '../src/tacit/domain/revalidation-context.ts'
import { revalidationSection } from '../src/tacit/domain/workbench-revalidation.ts'
import { workbenchState } from '../src/tacit/domain/workbench-state.ts'
import { workbenchStatus } from '../src/tacit/domain/workbench-view.ts'
import { isWorkbenchStatus, renderCurrentWorkStatus, renderWorkbenchStatus } from '../src/tacit/workbench-status.ts'
import { workGraphSection } from '../src/tacit/work-graph/view.ts'
import { workspaceTarget } from '../src/tacit/platform-navigation.ts'
import { JSDOM } from 'jsdom'
import { skillInputs } from '../src/tacit/skills/service.ts'
import { workGraphBaseline } from '../src/tacit/work-graph/baseline.ts'
import { requestWorkTask } from '../src/tacit/work-graph/tasks.ts'
import { capabilityEvaluationGroups } from '../src/tacit/skills/evaluation-groups.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { compileSkillOutput } from '../src/tacit/skills/delivery.ts'
import { migrateTacitSchema } from '../src/tacit/domain/schema.ts'
import { requireWorkPilotApproval, reviewWorkPilot } from '../src/tacit/work-graph/pilot.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { TacitBindings } from '../src/tacit/domain/bindings.ts'
import { continueDomainTask } from '../src/tacit/domain/task-actions.ts'
import { BudgetLedger, realModelCall, type CallReservation } from '../src/tacit/domain/budget.ts'
import { DatabaseSync } from 'node:sqlite'
import type { DomainRevision, DomainToolContext, ObjectKind } from '../src/tacit/domain/contracts.ts'
import type { Material, Finding, Output } from '../src/tacit/execution/types.ts'
import type { Runtime } from '../src/app/runtime.ts'
import type { SkillSpec } from '../src/tacit/skills/contracts.ts'

const scope = { process: '集成电路生产', product: 'IC', stage: '封装', batch: 'b1', sopVersion: 'V1', node: 'S-0077' }
const citation = { sourceId: 's', regionId: 'p', quote: '实际选择参验者并汇合本次记录' }
const base = { title: '合成工程场景', scope, basis: 'material_explicit' as const, uncertainty: '仅合成测试，未确认业务', citations: [citation] }

test('real-model gates reject loopback fixtures, injected calls, missing results and xAI Chat receipts', () => {
  const call: CallReservation = { callId: 'synthetic', budgetId: 'b', caseId: 'c', sessionId: 's', inputTokens: 1, outputTokens: 1,
    at: new Date().toISOString(), settledAt: new Date().toISOString(), state: 'settled', provider: 'xai', model: 'synthetic',
    request: { transport: 'network', protocol: 'responses', endpoint: 'https://synthetic.example.com/v1/responses', digest: domainDigest('input'), policyEvents: [] },
    result: { digest: domainDigest('result'), tools: [] } }
  expect(realModelCall(call)).toBe(true) // schema-level fabricated fixture, no network used
  for (const endpoint of ['http://127.0.0.1:9999/responses', 'https://localhost/responses', 'https://provider.invalid/responses'])
    expect(realModelCall({ ...call, request: { ...call.request!, endpoint } })).toBe(false)
  expect(realModelCall({ ...call, result: undefined })).toBe(false)
  expect(realModelCall({ ...call, request: { ...call.request!, transport: 'injected' } })).toBe(false)
  expect(realModelCall({ ...call, request: { ...call.request!, protocol: 'chat' } })).toBe(false)
  expect(realModelCall({ ...call, state: 'unknown' })).toBe(false)
})
function proposal(): WorkGraphProposal {
  return WorkGraphProposalSchema.parse({ schema: 'deeptacit.work-graph-proposal.v1',
    traces: [{ ...base, key: 'trace', expectedRevision: 0, schema: 'deeptacit.work-trace.v1', traceType: 'acceptance_instance',
      identity: { project: null, model: null, stage: '封装', batch: 'b1', inspectionBatch: null, acceptanceRound: null, sopVersion: 'V1' },
      identityGaps: ['缺项目和本轮验收标识'], relatedTraceRevisionIds: [] }],
    events: [{ ...base, key: 'event', expectedRevision: 0, schema: 'deeptacit.work-event.v1', traceRevisionId: 'trace',
      eventType: 'participants_selected', description: citation.quote, participants: ['检验员'], businessTime: null,
      inputs: ['本次选择'], outputs: ['参验名单'], outcome: 'reported' }],
    decisions: [{ ...base, key: 'decision', expectedRevision: 0, schema: 'deeptacit.work-decision.v1', traceRevisionId: 'trace', eventRevisionIds: ['event'],
      question: '等待谁', knownConditions: ['本次实际选择'], choice: '仅等待已选择人员', statedReason: null, outcome: null, unresolved: ['缺少真实台账'] }],
    relations: [{ ...base, key: 'relation', expectedRevision: 0, schema: 'deeptacit.work-relation.v1', fromRevisionId: 'decision', toRevisionId: 'event', relation: 'depends_on' }],
  })
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-work-graph-')), path = join(root, 'orchestrator.sqlite'), store = new Store(path)
  const effects: unknown[] = [], repository = new DomainRepository(store, { enqueue(...args: unknown[]) { effects.push(args) } } as never)
  let n = 0
  const write = (objectId: string, kind: ObjectKind, value: unknown, caseId = 'c') => repository.write({ key: 'write-' + n++, caseId, objectId, kind,
    expectedRevision: repository.latest(caseId, objectId)?.revision ?? 0, inputSnapshot: 'snapshot', actor: 'fixture', origin: 'agent', value })
  repository.authorize({ id: 'm', caseId: 'c', objective: '工程图谱测试', sourceIds: ['s', 'other'], operations: ['read', 'propose', 'verify'], budgetId: 'b', actor: 'human', active: true })
  const material: Material = { id: 's', hash: domainDigest('source'), kind: 'txt', title: '合成原文', paths: [], parents: [], blob: '', importedAt: new Date().toISOString(),
    coverage: 'complete', regions: [{ id: 'p', locator: 'paragraph:1', text: citation.quote }], warnings: [], links: [], images: [], attachments: [] }
  write('s', 'material', material); write('other', 'material', { ...material, id: 'other', hash: domainDigest('other') })
  const initial = repository.write({ key: 'case', caseId: 'c', objectId: 'c', kind: 'case', expectedRevision: 0, inputSnapshot: materialSnapshot(repository, 'c'), actor: 'human', origin: 'user',
    value: { title: '测试', objective: '工作图谱', scope: 'IC', mandateId: 'm' },
    event: { kind: 'investigation.requested', source: 'user', actor: 'human', mandateId: 'm', summary: '工程测试' } })
  const policy: Policy = { version: 'test', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
    gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) }, assessor: { request() {} },
    executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  const runtime = { store, engine, machine: { stateDir: root } } as Runtime
  const worker = (eventId: string, role: 'investigator' | 'verifier' = 'investigator', sources = ['s']) => {
    const event = repository.event(eventId)!
    engine.receive(domainTrigger(event))
    const decision = engine.decide(eventId, { kind: 'accept', title: '图谱测试', scope: '工程', name: role, reason: 'test' })
    const ticket = store.tickets.get(decision.ticketId!)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
    engine.assignmentStarted(ticket.id, assignment.id)
    const binding: DomainToolContext = { caseId: 'c', mandateId: event.mandateId, ticketId: ticket.id, assignmentId: assignment.id, sessionId, matterId: 'acceptance',
      role, sourceIds: sources, inputSnapshot: materialSnapshot(repository, 'c', sources), idempotencyKey: 'test' }
    repository.bind(binding)
    const tools = domainTools(runtime, repository, {} as never, { id: sessionId } as never, ticket)
    const call = async (name: string, input: unknown) => { const tool = tools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    return { binding, call }
  }
  const worker1 = worker('evt-' + domainDigest([initial.id, 'investigation.requested']))
  const submit = async (graph = proposal(), key = 'propose') => {
    await worker1.call('tacit_read', { sourceId: 's', regionId: 'p' })
    const output: Output = { matters: [], knowledge: [], artifacts: [], questions: [], limitations: ['合成'], workGraph: graph }
    return await worker1.call('tacit_propose', { key, objectId: 'candidate', expectedRevision: repository.latest('c', 'candidate')?.revision ?? 0, output }) as DomainRevision
  }
  return { root, path, store, repository, runtime, engine, write, initial, material, effects, worker, worker1, submit, close() { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('current knowledge refinement binds exact owner and CAS without fabricating an invalidation', async () => {
  const f = fixture()
  try {
    const original: Output = { matters: [], knowledge: [{ key: 'bounded-rule', title: '合成待深化规则', statement: citation.quote,
      kind: 'rule', scope, citations: [citation], counterEvidence: [], uncertainty: '需要补充论证', relation: 'new', relatedKey: '', verification: 'candidate' }],
      artifacts: [], questions: [], limitations: ['合成工程测试'] }
    await f.worker1.call('tacit_read', { sourceId: 's', regionId: 'p' })
    const owner = await f.worker1.call('tacit_propose', { key: 'refine-original', objectId: 'refine-owner', expectedRevision: 0, output: original }) as DomainRevision
    const target = f.repository.revision((owner.value as { componentRevisionIds: string[] }).componentRevisionIds[0]!)!
    const command = { key: 'refine', caseId: 'c', expectedRevision: f.initial.revision, actor: 'human', purpose: 'investigation',
      note: '补充证据论证而不改业务身份', refinementRevisionId: target.id }
    expect(() => requestWorkTask(f.repository, { ...command, key: 'both', revalidationRevisionId: target.id })).toThrow(/not both/)
    expect(() => requestWorkTask(f.repository, { ...command, key: 'wrong-role', purpose: 'build_work_graph' })).toThrow(/Refinement/)
    expect(() => requestWorkTask(f.repository, { ...command, key: 'foreign', caseId: 'other' })).toThrow()
    const request = requestWorkTask(f.repository, command)
    expect(requestWorkTask(f.repository, { ...command, key: 'same-refinement' }).id).toBe(request.id)
    expect(revisionChanges(f.repository, 'c', target.id)).toEqual([])
    const eventId = 'evt-' + domainDigest([request.id, 'investigation.requested'])
    f.engine.receive(domainTrigger(f.repository.event(eventId)!))
    const main = domainTools(f.runtime, f.repository, {} as never, { id: 'main' } as never)
    const mainCall = async (name: string, input: unknown) => { const tool = main.find(item => item.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    expect(await mainCall('tacit_event', { eventId })).toMatchObject({ revalidation: { purpose: 'refinement', targetRevisionId: target.id } })
    const decision = await mainCall('tacit_route', { triggerId: eventId, decision: 'accept', role: 'investigator', title: '定向论证', reason: '工程测试' }) as { ticketId: string }
    const ticket = f.store.tickets.get(decision.ticketId)!, assignment = ticket.assignments.at(-1)!
    const bindings = new TacitBindings(); Object.assign(bindings, { repository: f.repository, runtime: f.runtime })
    bindings.beforeLaunch(ticket, assignment); f.engine.assignmentStarted(ticket.id, assignment.id)
    const binding = f.repository.binding(ticket.id, assignment.id)!
    expect(binding).toMatchObject({ matterId: 'acceptance', revalidationRevisionId: target.id, sourceIds: ['s'] })
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: binding.sessionId } as never, f.store.tickets.get(ticket.id)!)
    const call = async (name: string, input: unknown) => { const tool = tools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    expect(JSON.parse((await call('tacit_revalidation', { view: 'target' }) as { text: string }).text)).toEqual(target)
    expect(JSON.parse((await call('tacit_revalidation', { view: 'owner' }) as { text: string }).text).id).toBe(owner.id)
    const revised = structuredClone(original); revised.knowledge[0]!.uncertainty = '补充适用边界，仍非专家批准'
    await expect(call('tacit_propose', { key: 'wrong-owner', objectId: 'new-owner', expectedRevision: 0, output: revised })).rejects.toThrow(/assigned owner/)
    await expect(call('tacit_propose', { key: 'unread', objectId: owner.objectId, expectedRevision: owner.revision, output: revised })).rejects.toThrow(/Read each/)
    await call('tacit_read', { sourceId: 's', regionId: 'p' })
    const updated = await call('tacit_propose', { key: 'refined', objectId: owner.objectId, expectedRevision: owner.revision, output: revised }) as DomainRevision
    expect(updated).toMatchObject({ objectId: owner.objectId, revision: 2, value: { revalidationRevisionId: target.id } })
    const component = f.repository.revision((updated.value as { componentRevisionIds: string[] }).componentRevisionIds[0]!)!
    expect(component).toMatchObject({ objectId: target.objectId, revision: 2 })
    const verifier = f.worker('evt-' + domainDigest([updated.id, 'candidate.submitted']), 'verifier')
    expect(verifier.binding.sessionId).not.toBe(binding.sessionId)
    expect(JSON.parse((await verifier.call('tacit_revalidation', { view: 'target' }) as { text: string }).text).id).toBe(target.id)
    await expect(verifier.call('tacit_verify', { key: 'unread-verify', candidateRevisionId: updated.id, verdict: 'supported', reason: '合成', citations: [citation],
      checks: claimTargets(revised).map(item => ({ ...item, verdict: 'supported', reasoning: '合成', citations: [citation] })) })).rejects.toThrow(/Read each/)
    expect(f.repository.revision(target.id)).toEqual(target)
    expect(() => requestWorkTask(f.repository, { ...command, key: 'stale-target', expectedRevision: request.revision })).toThrow(/Refinement/)
  } finally { f.close() }
})

test('targeted revalidation passes Intake, exact binding, same-object CAS and independent verification before reducing warnings', async () => {
  const f = fixture()
  try {
    const priorRule = f.write('prior-rule', 'knowledge', { key: 'prior-rule', scope, citations: [citation] })
    f.write('prior-owner', 'candidate', { matterId: 'acceptance', componentRevisionIds: [priorRule.id] })
    const original: Output = { matters: [], knowledge: [{ key: 'dynamic-roles', title: '动态参验', statement: citation.quote,
      kind: 'rule', scope, citations: [citation], counterEvidence: [], uncertainty: '合成旧解释', relation: 'supports', relatedKey: 'prior-rule', verification: 'candidate' }],
      artifacts: [], questions: [], limitations: ['工程合成数据，不代表真实验收'] }
    await f.worker1.call('tacit_read', { sourceId: 's', regionId: 'p' })
    // Preserve a legacy proposal whose support dependency must be inspected separately
    // from the replacement; current proposal validation need not recreate old flaws.
    const target = f.write('knowledge-' + domainDigest(['acceptance', 'dynamic-roles', scope]), 'knowledge', original.knowledge[0])
    const old = f.write('original-candidate', 'candidate', { matterId: 'acceptance', inputSourceIds: ['s'],
      componentRevisionIds: [target.id], output: original })
    const cause = f.write('change', 'knowledge', { title: '需要纠正旧解释' })
    invalidateDependents(f.repository, 'c', [target.id], cause.id, '合成反证')
    const untouched = f.write('untouched-skill', 'skill_candidate', { knowledgeRevisionIds: [target.id] })
    const before = revalidationItems(f.repository, 'c').length
    const newMaterial = f.write('new-actual-source', 'material', { ...f.repository.latest('c', 's')!.value as Material, id: 'new-actual-source', hash: domainDigest('new-real-source') })
    const originalGrant = f.repository.mandate('m')!
    f.repository.authorize({ ...originalGrant, id: 'm-new', sourceIds: [...originalGrant.sourceIds, newMaterial.objectId] })
    const currentCase = f.repository.latest('c', 'c')!
    f.repository.write({ key: 'new-material-case', caseId: 'c', objectId: 'c', kind: 'case', expectedRevision: currentCase.revision, inputSnapshot: materialSnapshot(f.repository, 'c'), actor: 'human', origin: 'user', value: { ...currentCase.value as object, mandateId: 'm-new' } })
    const command = { key: 'recheck-1', caseId: 'c', expectedRevision: f.repository.latest('c', 'c')!.revision, actor: 'human', purpose: 'build_work_graph', note: '仅复核动态规则', revalidationRevisionId: target.id }
    const request = requestWorkTask(f.repository, command)
    expect(requestWorkTask(f.repository, { ...command, key: 'recheck-2' }).id).toBe(request.id)
    expect(revalidationItems(f.repository, 'c').find(item => item.revisionId === target.id)?.status).toBe('queued')
    const eventId = 'evt-' + domainDigest([request.id, 'investigation.requested']), event = f.repository.event(eventId)!
    expect(f.engine.receive(domainTrigger(event))).toBe('stored')
    expect(f.engine.receive(domainTrigger(event))).toBe('duplicate')
    // The active original investigator must not acquire a new mandate's follow-up input.
    expect(f.store.tickets.get(f.worker1.binding.ticketId)!.inputs.some(item => item.kind === 'trigger' && item.triggerId === eventId)).toBe(false)
    const main = domainTools(f.runtime, f.repository, {} as never, { id: 'main' } as never)
    const mainCall = async (name: string, input: unknown) => { const tool = main.find(item => item.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    const card = await mainCall('tacit_event', { eventId }) as { revalidation: { matterId: string; targetRevisionId: string } }
    expect(card.revalidation).toMatchObject({ matterId: 'acceptance', targetRevisionId: target.id })
    const route = { triggerId: eventId, decision: 'accept', role: 'investigator', title: '复核', reason: '工程测试' }
    await expect(mainCall('tacit_route', { ...route, matterId: 'wrong' })).rejects.toThrow(/exact current target/)
    const decision = await mainCall('tacit_route', route) as { ticketId: string }
    const ticket = f.store.tickets.get(decision.ticketId)!, assignment = ticket.assignments.at(-1)!
    const bindings = new TacitBindings(); Object.assign(bindings, { repository: f.repository, runtime: f.runtime })
    bindings.beforeLaunch(ticket, assignment)
    f.engine.assignmentStarted(ticket.id, assignment.id)
    const binding = f.repository.binding(ticket.id, assignment.id)!
    expect(binding).toMatchObject({ matterId: 'acceptance', sourceIds: ['new-actual-source', 's'], revalidationRevisionId: target.id, mandateId: event.mandateId })
    expect(binding.sessionId).not.toBe(f.worker1.binding.sessionId)
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: binding.sessionId } as never, f.store.tickets.get(ticket.id)!)
    const call = async (name: string, input: unknown) => { const tool = tools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    const targetPage = await call('tacit_revalidation', { view: 'target' }) as { text: string }
    expect(JSON.parse(targetPage.text)).toEqual(target)
    const ownerPage = await call('tacit_revalidation', { view: 'owner' }) as { text: string }
    expect(JSON.parse(ownerPage.text).id).toBe(old.id)
    expect(await call('tacit_candidate', {})).toMatchObject({ id: old.id })
    expect(revalidationItems(f.repository, 'c').find(item => item.revisionId === target.id)?.status).toBe('running')
    const revised = structuredClone(original); revised.knowledge[0] = { ...revised.knowledge[0]!, relation: 'corrects', relatedKey: 'dynamic-roles', uncertainty: '保留合成场景未知条件' }
    await expect(call('tacit_propose', { key: 'new-object', objectId: 'unrelated', expectedRevision: 0, output: revised })).rejects.toThrow(/assigned owner/)
    await expect(call('tacit_propose', { key: 'unread', objectId: old.objectId, expectedRevision: old.revision, output: revised })).rejects.toThrow(/Read each/)
    await call('tacit_read', { sourceId: 's', regionId: 'p' })
    const different = structuredClone(revised); different.knowledge[0]!.key = 'unrelated'
    await expect(call('tacit_propose', { key: 'different', objectId: old.objectId, expectedRevision: old.revision, output: different })).rejects.toThrow(/component key and scope/)
    const selfSupport = structuredClone(revised); selfSupport.knowledge[0]!.relation = 'supports'
    await expect(call('tacit_propose', { key: 'self-support', objectId: old.objectId, expectedRevision: old.revision, output: selfSupport })).rejects.toThrow(/cannot support its own key/)
    expect(f.repository.latest('c', old.objectId)?.id).toBe(old.id)
    const updated = await call('tacit_propose', { key: 'revised', objectId: old.objectId, expectedRevision: old.revision, output: revised }) as DomainRevision
    expect(updated.objectId).toBe(old.objectId); expect(updated.revision).toBe(2)
    expect(revalidationItems(f.repository, 'c').map(item => item.revisionId)).toContain(target.id)
    expect(revalidationItems(f.repository, 'c')).toHaveLength(before) // proposal is not verification
    await call('tacit_report', { state: 'ready', summary: '新候选待独立核验' })
    // A later partial package must not discard an unchanged component's exact
    // independent review. Publication of that older whole package stays forbidden.
    const partial = f.repository.write({ key: 'later-partial', caseId: 'c', objectId: updated.objectId, kind: 'candidate', expectedRevision: updated.revision,
      inputSnapshot: updated.inputSnapshot, actor: 'other-author', origin: 'agent', value: { ...updated.value as object, revalidationRevisionId: undefined, componentRevisionIds: [], graphRevisionIds: [],
        output: { matters: [], knowledge: [], artifacts: [], questions: [], limitations: ['仅后续部分成果'] } } })
    invalidateDependents(f.repository, 'c', [updated.id], partial.id, '候选已有较新修订，原发布不能作为当前结论')
    expect(() => publication(f.repository, 'c', updated.id, updated.inputSnapshot)).toThrow(/superseded/)
    const verifier = f.worker('evt-' + domainDigest([updated.id, 'candidate.submitted']), 'verifier', ['new-actual-source', 's'])
    const beforePage = await verifier.call('tacit_revalidation', { view: 'target' }) as { text: string }
    expect(JSON.parse(beforePage.text).id).toBe(target.id)
    const previousOwner = await verifier.call('tacit_revalidation', { view: 'owner' }) as { text: string }
    expect(JSON.parse(previousOwner.text).id).toBe(old.id) // not the already updated owner alias
    let contextText = '', offset: number | null = 0
    while (offset !== null) {
      const page = await verifier.call('tacit_revalidation', { view: 'context', offset }) as { text: string; nextOffset: number | null }
      contextText += page.text; offset = page.nextOffset
    }
    const comparison = JSON.parse(contextText)
    expect(comparison.proposed.id).toBe(updated.id)
    const revisedComponent = comparison.components.find((item: DomainRevision) => item.objectId === target.objectId)
    expect(revisedComponent).toMatchObject({ revision: 2, value: { key: 'dynamic-roles', scope } })
    // The original context remains historical; the new revision's actual dependency
    // graph proves removal of the support edge, independently of its text label.
    expect(comparison.dependencies).toContainEqual({ revisionId: target.id, dependsOn: priorRule.id, relation: 'knowledge_support' })
    const proposedContext = comparison.proposedContext
    expect(proposedContext.schema).toBe('deeptacit.revalidation-proposal-context.v1')
    expect(proposedContext.revisionIds).toEqual(expect.arrayContaining([updated.id, revisedComponent.id]))
    expect(proposedContext.dependencies).toContainEqual({ revisionId: updated.id, dependsOn: revisedComponent.id, relation: 'component' })
    const materialRevisionId = f.repository.latest('c', 's')!.id
    expect(proposedContext.dependencies).toContainEqual({ revisionId: revisedComponent.id, dependsOn: materialRevisionId, relation: 'evidence' })
    expect(proposedContext.dependencies.some((item: { dependsOn: string }) => [priorRule.id, target.id].includes(item.dependsOn))).toBe(false)
    expect(proposedContext.changes).toContainEqual(expect.objectContaining({ revisionId: updated.id, reason: '候选已有较新修订，原发布不能作为当前结论' }))
    expect(proposedContext.states).toEqual(expect.arrayContaining([{ revisionId: updated.id, current: false, affected: true },
      { revisionId: revisedComponent.id, current: true, affected: false }]))
    expect(proposedContext.revisions.map((item: DomainRevision) => item.id)).toContain(materialRevisionId)
    const summary = await verifier.call('tacit_revalidation', {})
    expect(summary).toMatchObject({ proposedDependencyCount: proposedContext.dependencies.length, proposedChangeCount: proposedContext.changes.length,
      proposedContextSchema: proposedContext.schema, dependencyCount: comparison.dependencies.length })
    let indexText = '', indexOffset: number | null = 0
    while (indexOffset !== null) {
      const page = await verifier.call('tacit_revalidation', { view: 'dependencyIndex', offset: indexOffset, limit: 2000 }) as { text: string; nextOffset: number | null }
      indexText += page.text; indexOffset = page.nextOffset
    }
    const index = JSON.parse(indexText)
    expect(index.schema).toBe('deeptacit.revalidation-dependency-index.v1')
    expect(index.original.dependencies).toEqual(comparison.dependencies)
    expect(index.original.changes).toEqual(comparison.changes)
    expect(index.proposed.dependencies).toEqual(proposedContext.dependencies)
    expect(index.proposed.states).toEqual(proposedContext.states)
    expect(index.proposed.components.find((item: DomainRevision) => item.objectId === target.objectId)).toMatchObject({
      id: revisedComponent.id, revision: 2, digest: revisedComponent.digest, valueOmitted: true,
      componentIdentity: { key: 'dynamic-roles', scope } })
    expect([...index.original.revisions, ...index.proposed.revisions].every(item => !('value' in item))).toBe(true)
    expect(index.proposed.revisions.map((item: DomainRevision) => item.id)).toEqual(proposedContext.revisions.map((item: DomainRevision) => item.id))
    // A large original snapshot cannot force a second full material read through
    // the metadata handoff. The legacy context and exact evidence remain intact.
    const exactContext = revalidationVerificationContext(f.repository, f.repository.event('evt-' + domainDigest([updated.id, 'candidate.submitted']))!)!
    const largeSnapshot = structuredClone(exactContext)
    const material = largeSnapshot.proposedContext.revisions.find(item => item.id === materialRevisionId)!
    material.value = { original: 'large-original-snapshot'.repeat(50000) }
    const compact = revalidationDependencyIndex(largeSnapshot)
    expect(JSON.stringify(compact).length).toBeLessThan(30000)
    expect(JSON.stringify(compact)).not.toContain('large-original-snapshot')
    expect(JSON.stringify(largeSnapshot)).toContain('large-original-snapshot')
    await expect(verifier.call('tacit_verify', { key: 'context-is-not-evidence', candidateRevisionId: updated.id,
      verdict: 'supported', reason: '只读服务端交接不构成独立核读', citations: [citation],
      checks: claimTargets(revised).map(item => ({ ...item, verdict: 'supported', reasoning: '合成', citations: [citation] })) })).rejects.toThrow(/Read each/)
    await verifier.call('tacit_read', { sourceId: 's', regionId: 'p' })
    await verifier.call('tacit_verify', { key: 'recheck-insufficient', candidateRevisionId: updated.id, verdict: 'insufficient', reason: '合成缺失条件，需补证', citations: [citation],
      checks: claimTargets(revised).map(item => ({ ...item, verdict: 'insufficient', reasoning: '合成缺失条件', citations: [] })) })
    expect(revalidationItems(f.repository, 'c')).toHaveLength(before)
    await verifier.call('tacit_report', { state: 'ready', summary: '本轮不足结论已提交' })
    expect(revalidationItems(f.repository, 'c').find(item => item.revisionId === target.id)).toMatchObject({ status: 'waiting', statusReason: '合成缺失条件，需补证' })
    const resumed = continueDomainTask(f.runtime, f.repository, 'c', verifier.binding.ticketId, '修复服务端核验交接后继续原核验')
    const resumedAssignment = resumed.assignments.at(-1)!
    expect(resumed.ended).toBeUndefined()
    expect(resumedAssignment.id).not.toBe(verifier.binding.assignmentId)
    f.repository.bind({ ...verifier.binding, assignmentId: resumedAssignment.id })
    f.engine.assignmentStarted(resumed.id, resumedAssignment.id)
    expect(f.repository.binding(resumed.id, resumedAssignment.id)?.sessionId).toBe(verifier.binding.sessionId)
    expect(revalidationItems(f.repository, 'c').find(item => item.revisionId === target.id)).toMatchObject({ status: 'running', statusLabel: '独立核验中' })
    expect(() => continueDomainTask(f.runtime, f.repository, 'wrong-case', resumed.id, '跨案件')).toThrow(/authorization/)
    expect(() => continueDomainTask(f.runtime, f.repository, 'c', decision.ticketId, '重新调查')).toThrow(/agent-completed exact verification/)
    await verifier.call('tacit_verify', { key: 'recheck-verify', candidateRevisionId: updated.id, verdict: 'supported', reason: '合成独立核读', citations: [citation],
      checks: claimTargets(revised).map(item => ({ ...item, verdict: 'supported', reasoning: '合成逐项核验', citations: [citation] })) })
    const after = revalidationItems(f.repository, 'c')
    expect(after.map(item => item.revisionId)).not.toContain(target.id)
    expect(after).toHaveLength(before - 2) // revised knowledge and its owner candidate
    expect(after.map(item => item.revisionId)).toContain(untouched.id)
    expect(revisionChanges(f.repository, 'c', target.id).length).toBeGreaterThan(0)
    expect(f.repository.revision(target.id)).toEqual(target) // history never cleared
    expect(() => publication(f.repository, 'c', updated.id, updated.inputSnapshot)).toThrow(/superseded/)
    expect(reviewableRevalidationCandidate(f.repository, updated)).toBe(true)
    const verified = f.repository.latest('c', 'verification-' + updated.id)!
    expect(reviewableRevalidationVerification(f.repository, verified)).toBe(true)
    invalidateDependents(f.repository, 'c', [verified.id], partial.id, '独立核验本身受到质疑')
    expect(reviewableRevalidationVerification(f.repository, verified)).toBe(false)
    await expect(verifier.call('tacit_report', { state: 'ready', summary: '不能绕过核验质疑' })).rejects.toThrow(/Submit the assigned/)
    const componentUpdate = f.repository.write({ key: 'changed-component', caseId: 'c', objectId: revisedComponent.objectId, kind: revisedComponent.kind,
      expectedRevision: revisedComponent.revision, inputSnapshot: revisedComponent.inputSnapshot, actor: 'other-author', origin: 'agent', value: { ...revisedComponent.value as object, uncertainty: '另有修改尚未核验' } })
    expect(componentUpdate.id).not.toBe(revisedComponent.id)
    expect(reviewableRevalidationCandidate(f.repository, updated)).toBe(false)
    await expect(verifier.call('tacit_report', { state: 'ready', summary: '不能绕过组件更新' })).rejects.toThrow(/Assigned candidate has changed/)
    f.engine.stopTicket(resumed.id, '合成人工停止')
    expect(() => continueDomainTask(f.runtime, f.repository, 'c', resumed.id, '不能绕过停止')).toThrow(/stopped tasks require/)
    expect(() => f.engine.continueCompletedTicket(resumed.id, '不能绕过停止')).toThrow()
  } finally { f.close() }
})

test('proposal dependency handoff detects later evidence changes and rejects foreign components without rewriting history', () => {
  const f = fixture()
  try {
    const target = f.write('rule', 'knowledge', { key: 'rule', scope, citations: [citation] })
    f.write('owner', 'candidate', { matterId: 'acceptance', inputSourceIds: ['s'], componentRevisionIds: [target.id] })
    const request = requestWorkTask(f.repository, { key: 'refine-dependencies', caseId: 'c', actor: 'human',
      expectedRevision: f.initial.revision, purpose: 'investigation', refinementRevisionId: target.id })
    const cause = f.repository.event('evt-' + domainDigest([request.id, 'investigation.requested']))!
    const fresh = f.write('rule', 'knowledge', { key: 'rule', scope, citations: [citation], uncertainty: '边界补充' })
    const proposed = f.repository.write({ key: 'new-owner', caseId: 'c', objectId: 'owner', kind: 'candidate', expectedRevision: 1,
      inputSnapshot: materialSnapshot(f.repository, 'c', ['s']), actor: 'investigator', origin: 'agent',
      value: { matterId: 'acceptance', inputSourceIds: ['s'], componentRevisionIds: [fresh.id], revalidationRevisionId: target.id },
      event: { kind: 'candidate.submitted', causeId: cause.id, mandateId: cause.mandateId, actor: 'investigator', source: 'agent', summary: '合成新修订' } })
    const event = f.repository.event('evt-' + domainDigest([proposed.id, 'candidate.submitted']))!
    const first = revalidationVerificationContext(f.repository, event)!
    expect(first.proposedContext.changes).toEqual([])
    const changed = f.write('s', 'material', { ...f.material, hash: domainDigest('changed') })
    const second = revalidationVerificationContext(f.repository, event)!
    expect(second.proposedContext.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ revisionId: fresh.id, causeId: changed.id }),
      expect.objectContaining({ revisionId: proposed.id, causeId: changed.id }),
    ]))
    expect(second.proposedContext.revisions.map(item => item.id)).toContain(changed.id)
    expect(second.proposedContext.states).toContainEqual({ revisionId: fresh.id, current: true, affected: true })
    expect(f.repository.revision(proposed.id)).toEqual(proposed)
    expect(first.proposedContext.changes).toEqual([]) // prior response remains a snapshot
    const foreign = f.write('foreign', 'knowledge', { key: 'foreign', scope }, 'other-case')
    const invalid = f.repository.write({ key: 'foreign-owner', caseId: 'c', objectId: 'owner', kind: 'candidate', expectedRevision: 2,
      inputSnapshot: proposed.inputSnapshot, actor: 'investigator', origin: 'agent',
      value: { ...(proposed.value as object), componentRevisionIds: [foreign.id] },
      event: { kind: 'candidate.submitted', causeId: cause.id, mandateId: cause.mandateId, actor: 'investigator', source: 'agent', summary: '合成越权' } })
    expect(() => revalidationVerificationContext(f.repository, f.repository.event('evt-' + domainDigest([invalid.id, 'candidate.submitted']))!))
      .toThrow(/component lineage/)
  } finally { f.close() }
})

test.each(['none', 'evidence', 'component', 'review', 'verification', 'snapshot', 'same-session'] as const)('partial package revisions preserve only current independently verified component assurance: %s', async change => {
  const f = fixture()
  try {
    let seq = 0
    const write = (objectId: string, kind: ObjectKind, value: unknown, actor = 'investigator', snapshot = materialSnapshot(f.repository, 'c', ['s'])) =>
      f.repository.write({ key: 'partial-' + seq++, caseId: 'c', objectId, kind, expectedRevision: f.repository.latest('c', objectId)?.revision ?? 0,
        inputSnapshot: snapshot, actor, origin: 'agent', value })
    const finding: Output['knowledge'][number] = { key: 'dynamic-roles', title: '动态参验', statement: citation.quote, kind: 'rule', scope, citations: [citation],
      counterEvidence: [], uncertainty: '合成规则', relation: 'new', relatedKey: '', verification: 'candidate' }
    const originalKnowledge = write('same-knowledge', 'knowledge', finding)
    const originalArtifact = write('same-artifact', 'artifact', { key: 'scenarios', title: '场景草案', citations: [citation], findingKeys: [finding.key], status: 'draft' })
    const output = { matters: [], knowledge: [finding], artifacts: [originalArtifact.value], questions: [], limitations: ['合成工程数据'] } as Output
    const original = write('same-package', 'candidate', { output, inputSourceIds: ['s'], componentRevisionIds: [originalKnowledge.id, originalArtifact.id] })
    const cause = f.write('counter-evidence', 'knowledge', { title: '旧解释需要纠正' })
    invalidateDependents(f.repository, 'c', [originalKnowledge.id], cause.id, '合成反证')
    const oldSkill = f.write('old-skill', 'skill_candidate', { knowledgeRevisionIds: [originalKnowledge.id] })
    const request = (id: string) => requestWorkTask(f.repository, { key: 'request-' + seq++, caseId: 'c', expectedRevision: f.repository.latest('c', 'c')!.revision,
      actor: 'human', purpose: 'build_work_graph', note: '合成定向修订', revalidationRevisionId: id })
    request(originalKnowledge.id)
    const newKnowledge = write(originalKnowledge.objectId, 'knowledge', { ...finding, uncertainty: '收窄后仍有未知' })
    const knowledgeOutput: Output = { ...output, knowledge: [newKnowledge.value as typeof finding], artifacts: [] }
    const second = write(original.objectId, 'candidate', { output: knowledgeOutput, inputSourceIds: ['s'], componentRevisionIds: [newKnowledge.id], revalidationRevisionId: originalKnowledge.id })
    const verify = (candidate: DomainRevision, candidateOutput: Output, actor = 'independent-verifier', snapshot = candidate.inputSnapshot) =>
      write('verification-' + candidate.id, 'verification', { candidateRevisionId: candidate.id, verdict: 'supported', reason: '合成逐项原件核验', citations: [citation],
        checks: claimTargets(candidateOutput).map(target => ({ ...target, verdict: 'supported', reasoning: '合成有据', citations: [citation] })) }, actor, snapshot)
    verify(second, knowledgeOutput, change === 'same-session' ? second.actor : 'independent-verifier', change === 'snapshot' ? 'wrong-snapshot' : second.inputSnapshot)
    request(originalArtifact.id)
    const newArtifact = write(originalArtifact.objectId, 'artifact', { ...(originalArtifact.value as object), findingKeys: [], title: '独立原件支持的场景草案' })
    const artifactOutput: Output = { ...output, knowledge: [], artifacts: [newArtifact.value as Output['artifacts'][number]] }
    const third = write(original.objectId, 'candidate', { output: artifactOutput, inputSourceIds: ['s'], componentRevisionIds: [newArtifact.id], revalidationRevisionId: originalArtifact.id })
    // An unverified sibling update cannot undo the earlier knowledge check, but cannot clear its own target either.
    expect(revalidationItems(f.repository, 'c').some(item => item.revisionId === originalKnowledge.id)).toBe(['snapshot', 'same-session'].includes(change))
    expect(revalidationItems(f.repository, 'c').some(item => item.revisionId === originalArtifact.id)).toBe(true)
    verify(third, artifactOutput)
    if (change === 'evidence') f.write('s', 'material', { ...f.material, hash: domainDigest('changed'), regions: [{ ...f.material.regions[0]!, text: '新的相反原文' }] })
    if (change === 'component') write(newKnowledge.objectId, 'knowledge', { ...finding, uncertainty: '又一次未核验修订' })
    if (change === 'review') write('reject-second', 'review', { candidateRevisionId: second.id, decision: 'needs_evidence', reason: '需要补证' }, 'human')
    if (change === 'verification') write('verification-' + second.id, 'verification', { candidateRevisionId: second.id, verdict: 'insufficient', reason: '补核发现缺口', checks: [] }, 'independent-verifier')
    const pending = revalidationItems(f.repository, 'c')
    expect(pending.some(item => item.revisionId === originalKnowledge.id)).toBe(change !== 'none')
    if (change === 'none') {
      expect(pending.map(item => item.revisionId)).toEqual([oldSkill.id])
      expect(() => publication(f.repository, 'c', second.id, second.inputSnapshot)).toThrow(/superseded/)
      expect(f.repository.revision(originalKnowledge.id)).toEqual(originalKnowledge)
      expect(revisionChanges(f.repository, 'c', second.id).length).toBeGreaterThan(0) // historical package remains superseded
    }
  } finally { f.close() }
})

test('graph candidate, exact references and independent checks use real Engine bindings and one transaction', async () => {
  const f = fixture()
  try {
    const output: Output = { matters: [], knowledge: [], artifacts: [], questions: [], limitations: ['test'], workGraph: proposal() }
    await expect(f.worker1.call('tacit_propose', { key: 'unread', objectId: 'candidate', expectedRevision: 0, output })).rejects.toThrow(/Read each/)
    expect(f.repository.revisions('c').filter(item => item.kind.startsWith('work_'))).toHaveLength(0)
    const candidate = await f.submit(), value = candidate.value as { output: Output; graphRevisionIds: string[] }
    expect(value.graphRevisionIds).toHaveLength(4)
    const event = f.repository.revision(value.graphRevisionIds[1]!)!
    expect((event.value as { traceRevisionId: string }).traceRevisionId).toBe(value.graphRevisionIds[0])
    expect(f.effects).toHaveLength(2) // user request and candidate only, no per-node jobs
    const verifier = f.worker('evt-' + domainDigest([candidate.id, 'candidate.submitted']), 'verifier')
    const checks = claimTargets(value.output).map(target => ({ ...target, verdict: 'supported', reasoning: '核读合成原文', citations: [citation] }))
    await expect(verifier.call('tacit_verify', { key: 'v', candidateRevisionId: candidate.id, verdict: 'supported', reason: '独立核读', citations: [citation], checks })).rejects.toThrow(/Read each/)
    await verifier.call('tacit_read', { sourceId: 's', regionId: 'p' })
    await expect(verifier.call('tacit_verify', { key: 'incomplete', candidateRevisionId: candidate.id, verdict: 'supported', reason: '缺项', citations: [citation], checks: checks.slice(1) })).rejects.toThrow(/every publishable/)
    await verifier.call('tacit_verify', { key: 'v', candidateRevisionId: candidate.id, verdict: 'supported', reason: '独立核读', citations: [citation], checks })
    expect(publication(f.repository, 'c', candidate.id, candidate.inputSnapshot)).toMatchObject({ status: 'machine_verified', expertConfirmation: false })
    expect(workGraph(f.repository, 'c').items.every(item => item.machineVerified && !item.expertConfirmation)).toBe(true)
    await expect(verifier.call('tacit_propose', { key: 'bad-role', objectId: 'c2', expectedRevision: 0, output })).rejects.toThrow(/role/)
  } finally { f.close() }
})

test('duplicate proposals are no-ops, stale CAS and malformed endpoints roll back all graph changes', async () => {
  const f = fixture()
  try {
    const first = await f.submit(), graph = proposal()
    for (const item of [...graph.traces, ...graph.events, ...graph.decisions, ...graph.relations]) item.expectedRevision = 1
    const second = await f.submit(graph, 'same-content')
    expect(second.id).toBe(first.id)
    expect(f.effects).toHaveLength(2)
    await expect(f.submit(proposal(), 'stale')).rejects.toThrow(/Revision conflict/)
    const broken = proposal(); broken.traces[0]!.key = 'new'; broken.events[0]!.traceRevisionId = 'new'; broken.relations[0]!.toRevisionId = 'nonexistent'
    await expect(f.submit(broken, 'bad-ref')).rejects.toThrow()
    expect(f.repository.revisions('c').filter(item => item.kind.startsWith('work_'))).toHaveLength(4)
  } finally { f.close() }
})

test('unknown identity, repeated node numbers and acceptance rounds never auto-collapse', () => {
  const f = fixture()
  try {
    const graph = proposal(); graph.events = []; graph.decisions = []; graph.relations = []
    graph.traces.push({ ...graph.traces[0]!, key: 'other-stage', scope: { ...scope, stage: '中测修调' }, identity: { ...graph.traces[0]!.identity, stage: '中测修调' } },
      { ...graph.traces[0]!, key: 'another-round', identity: { ...graph.traces[0]!.identity, acceptanceRound: '2' } })
    const result = f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'identity', graph))
    expect(new Set(result.revisions.map(item => item.objectId)).size).toBe(3)
    expect(workGraph(f.repository, 'c').gaps).toHaveLength(3)
    const bad = proposal(); bad.traces[0]!.identityGaps = []
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'unknown-gap', bad))).toThrow(/retain its gaps/)
  } finally { f.close() }
})

test('discussions cannot turn into actual records and implementation reports cannot claim acceptance', () => {
  const f = fixture()
  try {
    const graph = proposal(); graph.traces[0]!.traceType = 'requirement_evolution'
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'discussion', graph)))
      .toThrow('event "' + graph.events[0]!.key + '" (' + graph.events[0]!.eventType + ') is bound to trace "'
        + graph.traces[0]!.key + '" (requirement_evolution)')
    expect(workGraph(f.repository, 'c').items).toHaveLength(0)
    graph.events[0]!.eventType = 'implementation_report'; graph.events[0]!.outcome = 'passed'
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'reported', graph))).toThrow(/not business acceptance/)
    graph.events[0]!.outcome = 'reported'
    const result = f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'reported-only', graph))
    expect((result.revisions[2]!.value as { statedReason: unknown }).statedReason).toBeNull()
    expect(workGraph(f.repository, 'c').items.find(item => item.kind === 'work_event')!.value).toMatchObject({ outcome: 'reported', businessTime: null })
  } finally { f.close() }
})

test('cross-case and unauthorized source references cannot be queried or used for knowledge', () => {
  const f = fixture()
  try {
    const other = f.write('foreign', 'work_trace', proposal().traces[0], 'foreign')
    const graph = proposal(); graph.events[0]!.traceRevisionId = other.id
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'foreign', graph))).toThrow(/unauthorized/)
    const privateMaterial = f.write('private', 'material', { ...f.material, id: 'private' })
    const privateTrace = f.write('private-trace', 'work_trace', { ...proposal().traces[0], materialRevisionIds: [privateMaterial.id] })
    expect(workGraph(f.repository, 'c', {}, f.worker1.binding).items).toEqual([])
    graph.events[0]!.traceRevisionId = privateTrace.id
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'private', graph))).toThrow(/unauthorized/)
    expect(() => workGraph(f.repository, 'c', { limit: 101 })).toThrow()
    expect(() => workGraph(f.repository, 'c', { asOf: 'not-a-time' })).toThrow()
  } finally { f.close() }
})

test('exact work dependencies reach knowledge and Skill without invalidating unrelated sources', async () => {
  const f = fixture()
  try {
    await f.submit()
    const decision = f.repository.revisions('c').find(item => item.kind === 'work_decision')!
    const finding: Finding = { key: 'rule', title: '合成规则', statement: '仅等实际参验者', kind: 'rule', scope, citations: [citation],
      counterEvidence: [], uncertainty: '未确认', relation: 'new', relatedKey: '', verification: 'candidate', workGraphRevisionIds: [decision.id] }
    const knowledge = f.write('knowledge', 'knowledge', finding)
    const input = skillInputs(f.repository, 'c', [knowledge.id], 'm', ['s'])
    expect(input.dependencies.some(item => item.id === decision.id)).toBe(true)
    expect(input.dependencies.some(item => item.objectId === 'other')).toBe(false)
    const candidate = f.write('skill', 'skill_candidate', { knowledgeRevisionIds: [knowledge.id] })
    f.write('other', 'material', { ...f.material, id: 'other', warnings: ['unrelated'] })
    expect(revisionChanges(f.repository, 'c', candidate.id)).toEqual([])
    f.write('s', 'material', { ...f.material, warnings: ['original changed'] })
    expect(revisionChanges(f.repository, 'c', candidate.id).length).toBeGreaterThan(0)
    expect(revisionChanges(f.repository, 'c', decision.id).length).toBeGreaterThan(0)
    expect(revisionDependencies(f.repository.revisions('c'))).toContainEqual({ revisionId: knowledge.id, dependsOn: decision.id, relation: 'work_context' })
    expect(() => skillInputs(f.repository, 'c', [knowledge.id], 'm', ['s'])).toThrow(/current knowledge/)
    const inferred = f.write('inferred', 'work_decision', { ...decision.value as object, basis: 'inference' })
    expect(() => bindKnowledgeGraph({ ...finding, workGraphRevisionIds: [inferred.id] }, () => inferred)).toThrow(/explicit rule/)
  } finally { f.close() }
})

test('asOf query retains old exact graph endpoints and source versions after restart', async () => {
  const f = fixture()
  try {
    await f.submit()
    const old = workGraph(f.repository, 'c'), trace = f.repository.revisions('c').find(item => item.kind === 'work_trace')!
    const next = f.write(trace.objectId, 'work_trace', { ...trace.value as object, title: 'new revision' })
    const before = new Date(Date.parse(next.at) - 1).toISOString()
    f.store.db.prepare("UPDATE tacit_revision SET value=json_set(value,'$.at',?) WHERE id=?").run('2026-01-01T00:00:00.000Z', trace.id)
    expect(workGraph(f.repository, 'c', { asOf: before }).items.find(item => item.kind === 'work_trace')?.id).toBe(trace.id)
    expect(workGraph(f.repository, 'c', { trace: next.objectId }).items.some(item => item.kind === 'work_event')).toBe(true)
    const reopened = new Store(f.path)
    try { expect(workGraph(new DomainRepository(reopened, { enqueue() {} } as never), 'c').total).toBe(old.total) } finally { reopened.close() }
  } finally { f.close() }
})

test('graph schema migration backs up existing data, is idempotent and refuses a future version', () => {
  const f = fixture()
  try {
    f.store.db.prepare("DELETE FROM tacit_domain_meta WHERE key='work_graph_schema'").run()
    const before = f.repository.revisions('c')
    const migrated = migrateTacitSchema(f.store, f.root)
    expect(migrated.backup).toBeTruthy(); expect(readdirSync(join(f.root, 'backups'))).toHaveLength(1)
    const restored = new DatabaseSync(migrated.backup!)
    try {
      expect(restored.prepare('PRAGMA integrity_check').get()!.integrity_check).toBe('ok')
      expect(restored.prepare('SELECT value FROM tacit_revision ORDER BY rowid').all().map(row => JSON.parse(String(row.value)))).toEqual(before)
      expect(restored.prepare("SELECT value FROM tacit_domain_meta WHERE key='work_graph_schema'").get()).toBeUndefined()
    } finally { restored.close() }
    expect(migrateTacitSchema(f.store, f.root)).toEqual({ from: 2, to: 2 })
    expect(f.repository.revisions('c')).toEqual(before)
    f.store.db.prepare("UPDATE tacit_domain_meta SET value='999' WHERE key='work_graph_schema'").run()
    expect(() => migrateTacitSchema(f.store, f.root)).toThrow(/future work graph/)
  } finally { f.close() }
})

test('identity merges keep exact history and invalidate both old identities without making new identity stale', () => {
  const f = fixture()
  try {
    const graph = proposal(); graph.events = []; graph.decisions = []; graph.relations = []
    graph.traces.push({ ...graph.traces[0]!, key: 'other-identity' })
    const prior = f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'identities', graph)).revisions
    const merged = proposal(); merged.events = []; merged.decisions = []; merged.relations = []
    merged.traces[0]!.key = 'merged'; merged.traces[0]!.basis = 'inference'
    merged.traces[0]!.identityChange = { kind: 'merge', previousRevisionIds: [prior[0]!.id, prior[1]!.id], reason: '合成身份判断，保留推断性质' }
    const result = f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'merge', merged)).revisions[0]!
    expect(revisionChanges(f.repository, 'c', result.id)).toHaveLength(0)
    expect(prior.every(item => revisionChanges(f.repository, 'c', item.id).some(change => change.causeId === result.id))).toBe(true)
    expect((result.value as { identityChange: { previousRevisionIds: string[] } }).identityChange.previousRevisionIds).toEqual(prior.map(item => item.id))
    merged.traces[0]!.key = 'bad-merge'; merged.traces[0]!.identityChange.previousRevisionIds = [prior[0]!.id, prior[0]!.id]
    expect(() => f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'bad-merge', merged))).toThrow(/distinct prior/)
    const split = proposal(); split.events = []; split.decisions = []; split.relations = []
    split.traces = ['split-a', 'split-b'].map(key => ({ ...split.traces[0]!, key,
      identityChange: { kind: 'split', previousRevisionIds: [result.id], reason: '合成拆分，保存旧业务身份映射' } }))
    const children = f.store.atomic(() => persistWorkGraph(f.repository, f.worker1.binding, 'split', split)).revisions
    expect(children).toHaveLength(2)
    expect(children.every(item => revisionChanges(f.repository, 'c', item.id).length === 0)).toBe(true)
    expect(revisionChanges(f.repository, 'c', result.id)).toHaveLength(2)
  } finally { f.close() }
})

test('baseline inventory never promotes parsing or links to business readiness', () => {
  const f = fixture()
  try {
    const baseline = workGraphBaseline([{ ...f.material, links: [{ url: 'https://example.com/sop', locator: 'p' }] }])
    expect(baseline.records[0]!.links[0]!.access).toBe('not_attempted')
    expect(baseline.businessReadiness.acceptanceInstances.verifiedCount).toBe(0)
    expect(workGraphBaseline([f.material]).inputDigest).toBe(workGraphBaseline([f.material]).inputDigest)
  } finally { f.close() }
})

test('work commands use source events with idempotency, current scope and the original budget', () => {
  const f = fixture()
  try {
    const command = { key: 'work', caseId: 'c', expectedRevision: f.initial.revision, actor: 'human', purpose: 'acceptance_precheck', note: '本批缺少岗位记录', sourceIds: ['s'] }
    const result = requestWorkTask(f.repository, command)
    expect(requestWorkTask(f.repository, command).id).toBe(result.id)
    expect(result.value).toMatchObject({ mandateId: 'm' })
    expect(f.repository.sourceAllowed('m', 'other')).toBe(true)
    const event = f.repository.event('evt-' + domainDigest([result.id, 'investigation.requested']))!
    const mandate = f.repository.mandate(event.mandateId)!
    expect(mandate).toMatchObject({ budgetId: 'b', parentId: 'm', sourceIds: ['s'] })
    expect(f.repository.sourceAllowed(mandate.id, 'other')).toBe(false)
    expect(f.effects).toHaveLength(2)
    expect(() => requestWorkTask(f.repository, { ...command, note: 'different' })).toThrow(/idempotency/)
  } finally { f.close() }
})

test('targeted revalidation preserves scope, budget, immutable warnings and event idempotency', () => {
  const f = fixture()
  try {
    const rule = f.write('rule', 'knowledge', { title: '动态参验规则' }), cause = f.write('correction', 'knowledge', { title: '原依据已更正' })
    invalidateDependents(f.repository, 'c', [rule.id], cause.id, '参验意见不能从底色推断')
    const command = { key: 'targeted', caseId: 'c', expectedRevision: f.initial.revision, actor: 'human', purpose: 'build_work_graph', note: '仅复核此项', revalidationRevisionId: rule.id }
    const result = requestWorkTask(f.repository, command)
    expect(requestWorkTask(f.repository, command).id).toBe(result.id)
    const mandate = f.repository.mandate(f.repository.event('evt-' + domainDigest([result.id, 'investigation.requested']))!.mandateId)!
    expect(mandate).toMatchObject({ parentId: 'm', budgetId: 'b', sourceIds: ['s', 'other'], operations: ['read', 'propose', 'verify'] })
    expect(mandate.objective).toContain(rule.id); expect(mandate.objective).toContain('参验意见不能从底色推断')
    expect(mandate.objective).toContain('独立 Session'); expect(mandate.objective).toContain('不直接清除')
    expect((result.value as { workRequest: { revalidationRevisionId: string } }).workRequest.revalidationRevisionId).toBe(rule.id)
    expect(revalidationItems(f.repository, 'c').map(item => item.revisionId)).toContain(rule.id)
    expect(f.repository.revision(rule.id)).toEqual(rule)
    expect(f.effects).toHaveLength(2)
    expect(f.repository.event('evt-' + domainDigest([result.id, 'investigation.requested']))?.source).toBe('user')
  } finally { f.close() }
})

test('generic follow-up preserves source scope and budget without importing acceptance-specific instructions', () => {
  const f = fixture()
  try {
    f.repository.write({ key: 'generic-case', caseId: 'c', objectId: 'c', kind: 'case', expectedRevision: 1,
      inputSnapshot: 'snapshot', actor: 'human', origin: 'user',
      value: { title: '教学视频', objective: '旧目标'.repeat(3000), mandateId: 'm' } })
    const input = { key: 'follow-up', caseId: 'c', expectedRevision: 2, actor: 'human', purpose: 'investigation',
      note: '只核对已保存视频的操作变体及替代解释，不重复导入。' }
    const revision = requestWorkTask(f.repository, input)
    expect(requestWorkTask(f.repository, input).id).toBe(revision.id)
    const mandate = f.repository.mandate(f.repository.event('evt-' + domainDigest([revision.id, 'investigation.requested']))!.mandateId)!
    expect(mandate).toMatchObject({ sourceIds: ['s', 'other'], budgetId: 'b', parentId: 'm', operations: ['read', 'propose', 'verify'] })
    expect(mandate.objective).toContain(input.note)
    expect(mandate.objective).not.toContain('实际验收轨迹')
    expect(mandate.objective).toContain('先用授权检索')
    expect(f.repository.event('evt-' + domainDigest([revision.id, 'investigation.requested']))?.source).toBe('user')
    expect(() => requestWorkTask(f.repository, { ...input, key: 'stale' })).toThrow(/changed/)
    expect(f.repository.revision(f.initial.id)).toEqual(f.initial)
  } finally { f.close() }
})

test('cross-case, unaffected and superseded revalidation targets cannot create authorization or tasks', () => {
  const f = fixture()
  try {
    const rule = f.write('rule', 'knowledge', { title: '旧规则' }), cause = f.write('correction', 'knowledge', { title: '变化来源' })
    invalidateDependents(f.repository, 'c', [rule.id], cause.id, '规则变化')
    const foreign = f.write('foreign', 'knowledge', { title: '别的案件' }, 'other-case')
    const command = { key: 'invalid', caseId: 'c', expectedRevision: f.initial.revision, actor: 'human', purpose: 'build_work_graph', note: '' }
    const before = f.repository.revisions('c').length
    for (const id of [foreign.id, cause.id]) expect(() => requestWorkTask(f.repository, { ...command, revalidationRevisionId: id })).toThrow(/复核目标/)
    expect(() => requestWorkTask(f.repository, { ...command, purpose: 'acceptance_precheck', revalidationRevisionId: rule.id })).toThrow(/定向复核/)
    f.write('rule', 'knowledge', { title: '已形成新规则' })
    expect(() => requestWorkTask(f.repository, { ...command, revalidationRevisionId: rule.id })).toThrow(/复核目标/)
    expect(f.repository.revisions('c')).toHaveLength(before + 1)
    expect(f.effects).toHaveLength(1)
  } finally { f.close() }
})

test('stale verified follow-up prepares the current revision and accepts exactly one safe continuation', () => {
  const f = fixture()
  try {
    const original = f.write('gate-rule', 'knowledge', { title: '原门禁规则', citations: [citation] })
    const cause = f.write('earlier-correction', 'knowledge', { title: '已有更正' })
    invalidateDependents(f.repository, 'c', [original.id], cause.id, '规则依据变化')
    const request = { key: 'first-check', caseId: 'c', expectedRevision: f.initial.revision, actor: 'human',
      purpose: 'build_work_graph', note: '核对门禁', revalidationRevisionId: original.id }
    const first = requestWorkTask(f.repository, request)
    const currentRule = f.write('gate-rule', 'knowledge', { title: '现行门禁规则', citations: [citation] })
    const snapshot = materialSnapshot(f.repository, 'c', ['s', 'other'])
    const built = f.repository.write({ key: 'submitted-follow-up', caseId: 'c', objectId: 'follow-up', kind: 'candidate',
      expectedRevision: 0, inputSnapshot: snapshot, actor: 'investigator', origin: 'agent', value: {
        revalidationRevisionId: original.id, componentRevisionIds: [currentRule.id], inputSourceIds: ['s', 'other'],
        output: { matters: [], knowledge: [{ key: 'gate', title: '现行门禁规则' }], artifacts: [], questions: [], limitations: [] },
      } })
    f.repository.write({ key: 'verify-follow-up', caseId: 'c', objectId: 'verification-' + built.id, kind: 'verification',
      expectedRevision: 0, inputSnapshot: snapshot, actor: 'another-session', origin: 'agent', value: { candidateRevisionId: built.id,
        verdict: 'supported', checks: [{ group: 'knowledge', key: 'gate', verdict: 'supported', reasoning: '独立核对', citations: [citation] }] } })
    expect(revalidationItems(f.repository, 'c').find(item => item.objectId === original.objectId)?.retry).toBeUndefined()

    const priorMaterial = f.repository.latest('c', 's')!.value as Material
    f.write('s', 'material', { ...priorMaterial, hash: domainDigest('changed source') })
    const before = f.effects.length
    const list = new JSDOM(revalidationSection(f.repository, 'c')).window.document
    const retry = [...list.querySelectorAll<HTMLAnchorElement>('a.button')].find(link => link.textContent?.includes('按当前修订继续复核'))!
    expect(workspaceTarget(retry.getAttribute('href')!)).toBe(retry.getAttribute('href'))
    const query = new URL(retry.href, 'http://local').searchParams
    expect(query.get('recheck')).toBe(currentRule.id)
    const state = workbenchState(f.runtime, f.repository, new BudgetLedger(f.store), 'c', true)
    const status = workbenchStatus(state, 'c')
    expect(isWorkbenchStatus(status)).toBe(true)
    const overview = new JSDOM(renderCurrentWorkStatus(status)).window.document
    expect(overview.querySelector('.dt-revalidation-links')).toBeNull()
    expect(overview.querySelector('.dt-work-strip a[href*="recheck="]')).toBeNull()
    expect(overview.querySelector('.dt-work-detail')?.textContent).toBe('详情 ↗')
    const progress = new JSDOM(renderWorkbenchStatus(status)).window.document
    expect(progress.querySelector('a[href*="recheck="]')).toBeNull()
    expect(progress.querySelector('.dt-work-revalidation-link')?.getAttribute('href')).toBe('/tacit/workbench?case=c&view=results#change-impact')
    expect(retry.closest('details')).toBeNull()
    expect(retry.closest('.wb-revalidation-item')).toBe(list.querySelector('.wb-revalidation-item'))
    const viewer = workbenchState(f.runtime, f.repository, new BudgetLedger(f.store), 'c', true, undefined, false)
    expect(renderWorkbenchStatus(workbenchStatus(viewer, 'c'))).not.toContain('dt-revalidation-links')
    const view = new JSDOM(workGraphSection(f.repository, 'c', 'csrf', query)).window.document
    const form = view.querySelector('#work-revalidation form')!
    expect(view.querySelector('#work-revalidation h2')?.textContent).toBe('现行门禁规则')
    expect(view.querySelector('#work-context, .wg-surface')).toBeNull()
    expect(form.querySelector('button[type=submit]')?.textContent).toBe('提交此项复核（调用 AI）')
    expect(form.querySelector('details')?.open).toBe(false)
    expect(form.querySelector('input[name=purpose]')?.getAttribute('value')).toBe('build_work_graph')
    expect(form.querySelector('input[name=revalidationRevisionId]')?.getAttribute('value')).toBe(currentRule.id)
    expect(form.querySelector('input[name=retryFromResultId]')?.getAttribute('value')).toBe(built.id)
    const blocked = new JSDOM(workGraphSection(f.repository, 'c', 'csrf', query, viewer.revalidationBlockedReason)).window.document
    expect(blocked.body.textContent).toContain('需要操作员权限')
    expect(blocked.querySelector('form')).toBeNull()
    expect(f.effects).toHaveLength(before)

    const continuation = { ...request, key: 'latest-retry', expectedRevision: first.revision,
      revalidationRevisionId: currentRule.id, retryFromResultId: built.id }
    expect(() => requestWorkTask(f.repository, { ...continuation, retryFromResultId: 'wrong-candidate' })).toThrow(/已提交或依据已变化/)
    expect(() => requestWorkTask(f.repository, { ...continuation, revalidationRevisionId: original.id })).toThrow(/复核目标/)
    const saved = requestWorkTask(f.repository, continuation)
    expect(saved.value).toMatchObject({ workRequest: { revalidationRevisionId: currentRule.id, retryFromResultId: built.id } })
    const event = f.repository.event('evt-' + domainDigest([saved.id, 'investigation.requested']))!
    expect(f.repository.mandate(event.mandateId)).toMatchObject({ parentId: 'm', sourceIds: ['s', 'other'] })
    expect(requestWorkTask(f.repository, continuation).id).toBe(saved.id)
    expect(() => requestWorkTask(f.repository, { ...continuation, key: 'other-tab', expectedRevision: saved.revision })).toThrow(/已提交或依据已变化/)
    expect(revalidationItems(f.repository, 'c').find(item => item.objectId === original.objectId)?.retry).toBeUndefined()
    expect(new JSDOM(workGraphSection(f.repository, 'c', 'csrf', query)).window.document.querySelector('form')).toBeNull()
    expect(f.effects).toHaveLength(before + 1)
  } finally { f.close() }
})

test('impact links prepare an escaped exact-revision form without creating events or model reads', () => {
  const f = fixture()
  try {
    const rule = f.write('rule', 'knowledge', { title: '<img src=x onerror=alert(1)>' }), cause = f.write('correction', 'knowledge', { title: 'S-0175更正' })
    invalidateDependents(f.repository, 'c', [rule.id], cause.id, '保留未知，不推断确认意见')
    const before = f.repository.revisions('c').length, effects = f.effects.length
    const list = new JSDOM(revalidationSection(f.repository, 'c')).window.document
    expect(list.querySelector('img')).toBeNull(); expect(list.body.textContent).toContain('保留未知')
    const link = list.querySelector<HTMLAnchorElement>('a.button[href$="#work-revalidation"]')!.getAttribute('href')!
    expect(workspaceTarget(link)).toBe(link)
    const params = new URL(link, 'http://local').searchParams
    expect(params.get('recheck')).toBe(rule.id)
    const page = new JSDOM(workGraphSection(f.repository, 'c', 'csrf', params)).window.document
    const form = page.querySelector('#work-revalidation form')!
    expect(form.getAttribute('action')).toBe('/tacit/work-graph/tasks')
    expect(form.querySelector('input[name=revalidationRevisionId]')?.getAttribute('value')).toBe(rule.id)
    expect(form.querySelector('textarea')?.textContent).toContain(rule.id)
    expect(form.textContent).toContain('提交此项复核（调用 AI）')
    expect(page.querySelector('img')).toBeNull()
    const invalid = new JSDOM(workGraphSection(f.repository, 'c', 'csrf', new URLSearchParams({ recheck: 'not-in-case' }))).window.document
    expect(invalid.body.textContent).toContain('复核目标已变化')
    expect(invalid.querySelector('input[name=revalidationRevisionId]')).toBeNull()
    expect(f.repository.revisions('c')).toHaveLength(before); expect(f.effects).toHaveLength(effects)
  } finally { f.close() }
})

test('two explicit capability contracts compile as a router and two independent Skills', () => {
  const rule = (id: string) => ({ id, condition: '合成条件', instruction: '输出辅助判断', exceptions: [], nature: 'evidence_based' as const, critical: true,
    knowledgeRevisionIds: ['knowledge'], citations: [{ materialRevisionId: 'source', regionId: 'r', quote: '合成原文' }] })
  const spec: SkillSpec = { schema: 'deeptacit.skill-spec.v1', name: 'deeptacit-test-work', title: '工程测试', description: '工程测试', purpose: '工程测试', scope, level: 'advisory',
    appliesTo: ['合成场景'], notApplicableTo: ['生产操作'], inputs: [{ key: 'records', description: '记录', required: true }], outputs: [{ key: 'precheck', description: '缺项', required: true }, { key: 'audit', description: '对应关系', required: true }],
    rules: [rule('r1'), rule('r2')], steps: [{ id: 'acceptance-precheck', instruction: '检查', ruleIds: ['r1'], inputKeys: ['records'], outputKeys: ['precheck'] },
      { id: 'implementation-audit', instruction: '核对', ruleIds: ['r2'], inputKeys: ['records'], outputKeys: ['audit'] }], questions: [], limitations: ['合成'], toolDependencies: [] }
  const bundle = buildCapabilityBundle(spec, 'skill_' + '1'.repeat(32), 'spec')
  const output = compileSkillOutput(bundle, domainDigest('input'), 'pack')
  expect(output.standalones).toHaveLength(2)
  expect(output.standalones.map(item => item.files.find(file => file.path === 'templates/check-result.md')!.content)).toEqual(expect.arrayContaining([expect.stringContaining('## precheck'), expect.stringContaining('## audit')]))
})

test('per-capability evaluation cannot hide a failing capability behind aggregate improvement', () => {
  const groups = capabilityEvaluationGroups([
    { capabilityKey: 'acceptance-precheck', critical: true, scores: { loaded: true, baseline: false } },
    { capabilityKey: 'implementation-audit', critical: true, scores: { loaded: false, baseline: false } },
  ])
  expect(groups[0]!.thresholdsPassed).toBe(true); expect(groups[1]!.thresholdsPassed).toBe(false)
})

test('final business approval cannot be inferred from artifacts or signed without real examples', () => {
  const f = fixture()
  try {
    const request = f.write('skill-request', 'skill_request', { pilot: 'ic-acceptance.v1' }), candidate = f.write('skill-candidate', 'skill_candidate', { requestRevisionId: request.id })
    expect(() => requireWorkPilotApproval(f.repository, candidate)).toThrow(/incomplete/)
    const review = { key: 'approve', caseId: 'c', candidateRevisionId: candidate.id, expectedDigest: candidate.digest, expectedRevision: 0,
      actor: 'human', decision: 'approve', reason: '合成签名仅用于阻断测试', examples: [],
      signature: { principalId: 'human', principalLabel: 'human', peerId: 'test-peer', authenticator: 'harness-browser-session', assurance: 'authenticated_local_operator', signedAt: new Date().toISOString() } }
    expect(() => reviewWorkPilot(f.repository, review)).toThrow(/three real examples/)
    expect(f.repository.revisions('c').filter(item => item.kind === 'work_pilot_review')).toEqual([])
    const rejected = reviewWorkPilot(f.repository, { ...review, decision: 'needs_evidence' })
    expect(rejected.origin).toBe('expert'); expect(() => requireWorkPilotApproval(f.repository, candidate)).toThrow(/incomplete/)
  } finally { f.close() }
})

test('human disagreement invalidates exact graph and knowledge components consumed by Skills atomically', async () => {
  const f = fixture()
  try {
    const candidate = await f.submit(), components = (candidate.value as { graphRevisionIds: string[] }).graphRevisionIds
    const knowledge = f.write('human-reviewed-knowledge', 'knowledge', { workGraphRevisionIds: [components[0]] })
    const skill = f.write('human-reviewed-skill', 'skill_candidate', { knowledgeRevisionIds: [knowledge.id] })
    const commands = new DomainCommands({ store: f.store } as Runtime, f.repository, {} as never, f.root)
    const input = { key: 'human-review', caseId: 'c', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
      actor: 'human', decision: 'needs_evidence', reason: '合成审阅：缺少本轮记录' }
    expect(() => f.store.atomic(() => { commands.review(input); throw new Error('rollback review') })).toThrow(/rollback review/)
    expect(revisionChanges(f.repository, 'c', skill.id)).toHaveLength(0)
    expect(f.repository.revisions('c').some(item => item.kind === 'review')).toBe(false)
    const review = commands.review(input)
    expect(commands.review(input).id).toBe(review.id)
    for (const id of [candidate.id, ...components, knowledge.id, skill.id])
      expect(revisionChanges(f.repository, 'c', id).some(change => change.causeId === review.id)).toBe(true)
    expect(() => commands.review({ ...input, key: 'cannot-confirm', decision: 'confirm' })).toThrow(/反证或依赖/)
  } finally { f.close() }
})

test('synthetic final-review contract requires six separately bound trials and retains a suite-specific signed approval', async () => {
  const f = fixture()
  try {
    // All records and billing rows in this test are fabricated. No external model
    // request or business acceptance is claimed by this successful contract test.
    const graph = proposal(); graph.traces = []; graph.events = []; graph.decisions = []; graph.relations = []
    for (let i = 0; i < 6; i++) {
      const trace = { ...proposal().traces[0]!, key: 'trace-' + i, traceType: i < 3 ? 'acceptance_instance' as const : 'requirement_evolution' as const,
        identity: { project: 'synthetic', model: 'IC', stage: '封装', batch: 'b1', inspectionBatch: 'ib1', acceptanceRound: String(i + 1), sopVersion: 'V1' },
        identityGaps: [], scope: { ...scope, acceptanceRound: String(i + 1) } }
      graph.traces.push(trace)
      for (const type of i < 3 ? ['acceptance_started', 'participants_selected', 'record_created'] as const : ['requirement', 'implementation_report', 'business_retest'] as const)
        graph.events.push({ ...proposal().events[0]!, key: i + '-' + type, traceRevisionId: trace.key, scope: trace.scope, eventType: type })
    }
    const candidate = await f.submit(graph), verifier = f.worker('evt-' + domainDigest([candidate.id, 'candidate.submitted']), 'verifier')
    await verifier.call('tacit_read', { sourceId: 's', regionId: 'p' })
    await verifier.call('tacit_verify', { key: 'v', candidateRevisionId: candidate.id, verdict: 'supported', reason: '合成契约核验', citations: [citation],
      checks: claimTargets((candidate.value as { output: Output }).output).map(target => ({ ...target, verdict: 'supported', reasoning: '合成契约核验', citations: [citation] })) })
    const request = f.write('pilot-request', 'skill_request', { pilot: 'ic-acceptance.v1' }), skill = f.write('pilot-skill', 'skill_candidate', { requestRevisionId: request.id })
    const suite = f.write('pilot-suite', 'skill_suite', { candidateRevisionId: skill.id })
    const ledger = new BudgetLedger(f.store)
    ledger.configure({ id: 'b', caseId: 'c', maxCalls: 20, maxInputTokens: 100000, maxOutputTokens: 100000 })
    const traces = f.repository.revisions('c').filter(item => item.kind === 'work_trace')
    const examples = traces.map((trace, i) => {
      const trialRequest = f.write('trial-request-' + i, 'skill_trial_request', { workContext: { traceRevisionId: trace.id } })
      const sessionId = 'synthetic-consumer-' + i, callId = 'synthetic-call-' + i
      ledger.reserve({ callId, budgetId: 'b', caseId: 'c', sessionId }, 10, 10, 1)
      ledger.dispatch(callId, 'synthetic', 'fixture', { protocol: 'responses', endpoint: 'https://synthetic.example.com/v1/responses', transport: 'network', digest: domainDigest('fixture'), policyEvents: [] })
      ledger.settle(callId, 10, 10, { digest: domainDigest('synthetic-result'), tools: [] })
      const trial = f.repository.write({ key: 'trial-' + i, caseId: 'c', objectId: 'trial-' + i, kind: 'skill_trial', expectedRevision: 0,
        inputSnapshot: 'synthetic', actor: sessionId, origin: 'agent', value: { requestRevisionId: trialRequest.id, candidateRevisionId: skill.id,
          mode: 'loaded', modelTransport: 'network', modelCallIds: [callId], execution: { sessionId } } })
      return { traceRevisionId: trace.id, trialRevisionId: trial.id, usable: true, criticalErrors: 0, withoutSkillMs: 1000, withSkillMs: 500,
        manualEditsBefore: 2, manualEditsAfter: 1, omissions: [], falsePositives: [], explanation: '合成契约测试，仅验证门禁结构' }
    })
    const input = { key: 'synthetic-review', caseId: 'c', candidateRevisionId: skill.id, expectedDigest: skill.digest, expectedRevision: 0,
      evaluationSuiteRevisionId: suite.id, referenceAnswersReviewed: true, actor: 'synthetic-reviewer', decision: 'approve', reason: '合成契约测试', examples,
      signature: { principalId: 'synthetic-reviewer', principalLabel: '合成审阅者', peerId: 'test', authenticator: 'harness-browser-session', assurance: 'authenticated_local_operator', signedAt: new Date().toISOString() } }
    expect(() => reviewWorkPilot(f.repository, { ...input, examples: [examples[0], ...examples.slice(1).map(item => ({ ...item, trialRevisionId: examples[0]!.trialRevisionId }))] })).toThrow(/separate attributed trial/)
    expect(() => reviewWorkPilot(f.repository, { ...input, examples: examples.map((item, i) => ({ ...item, trialRevisionId: examples[(i + 1) % 6]!.trialRevisionId })) })).toThrow(/exact reviewed work trace/)
    const review = reviewWorkPilot(f.repository, input)
    expect(reviewWorkPilot(f.repository, input).id).toBe(review.id)
    expect(requireWorkPilotApproval(f.repository, skill)?.id).toBe(review.id)
    expect((review.value as { evaluationSuiteRevisionId: string }).evaluationSuiteRevisionId).toBe(suite.id)
    f.write('pilot-suite', 'skill_suite', { candidateRevisionId: skill.id, changed: true })
    expect(() => requireWorkPilotApproval(f.repository, skill)).not.toThrow() // suites are immutable snapshots; no latest-alias authority
    reviewWorkPilot(f.repository, { ...input, key: 'synthetic-disagreement', expectedRevision: 1, decision: 'needs_evidence', examples: [] })
    expect(() => requireWorkPilotApproval(f.repository, skill)).toThrow(/incomplete/)
  } finally { f.close() }
})
