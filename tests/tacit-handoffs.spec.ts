import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { TacitBindings } from '../src/tacit/domain/bindings.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import { delegationResultSummary } from '../src/tacit/domain/workbench-results.ts'
import { delegationConversation } from '../src/tacit/domain/delegation-view.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { caseOutcomes } from '../src/tacit/domain/outcomes.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { currentDelegation, delegationGoal, delegationRoutingBlockers, delegationDelivery, withDelegationRoute } from '../src/tacit/domain/delegation.ts'
import { workbenchState } from '../src/tacit/domain/workbench-state.ts'
import { workbenchStatus } from '../src/tacit/domain/workbench-view.ts'
import { continueDelegation, delegationContinuationSection } from '../src/tacit/domain/delegation-continuation.ts'
import { skillResultCards } from '../src/tacit/skills/download-view.ts'
import { blockedTaskContinuations, continueBlockedTask } from '../src/tacit/domain/skill-recovery.ts'
import type { DomainRevision, TacitDomainEvent } from '../src/tacit/domain/contracts.ts'
import type { Material, Output } from '../src/tacit/execution/types.ts'
import { proposalCheckpoint, restoreRejectedProposal } from '../src/tacit/domain/proposal-recovery.ts'
import { workbenchActivities } from '../src/tacit/domain/workbench-activity.ts'
import { revalidationItems } from '../src/tacit/domain/revalidation.ts'

async function fixture(delegated = false) {
  const root = mkdtempSync(join(tmpdir(), 'tacit-handoffs-')), store = new Store(join(root, 'orchestrator.sqlite'))
  const repository = new DomainRepository(store, { enqueue() {} } as never), ledger = new BudgetLedger(store)
  const policy: Policy = { version: 'handoff', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
    gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
    assessor: { request() {} }, executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  const runtime = { store, engine, machine: { stateDir: root }, lifetime: new AbortController().signal, sessions: { relay: vi.fn() } } as unknown as Runtime
  const commands = new DomainCommands(runtime, repository, ledger, root)
  const bindings = new TacitBindings(); Object.assign(bindings, { runtime, repository })
  let n = 0
  repository.authorize({ id: 'mandate', caseId: 'case', objective: '调查生产', sourceIds: ['source', 'other'],
    operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'human', active: true })
  const initial = repository.write({ key: 'start', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: 0, inputSnapshot: 'initial',
    actor: 'human', origin: 'user', value: { title: '生产', objective: '调查生产', scope: '', mandateId: 'mandate' },
    event: { kind: 'investigation.requested', mandateId: 'mandate', source: 'user', actor: 'human', summary: '调查' } })
  const material = (id: string, text = '投料需工艺单') => repository.write({ key: 'source-' + n++, caseId: 'case', objectId: id, kind: 'material',
    expectedRevision: repository.latest('case', id)?.revision ?? 0, inputSnapshot: 'raw', actor: 'human', origin: 'user',
    value: { id, hash: domainDigest([id, text]), title: id, kind: 'txt', paths: [], parents: [], blob: join(root, 'private-original'),
      importedAt: initial.at, coverage: 'complete', regions: [{ id: 'r', locator: 'line:1', text }], warnings: [], links: [], images: [], attachments: [] } satisfies Material })
  const source = material('source'); material('other', '其他业务')
  const eventFor = (revision: DomainRevision, kind: TacitDomainEvent['kind']) => repository.event('evt-' + domainDigest([revision.id, kind]))!
  const mainTools = domainTools(runtime, repository, {} as never, { id: 'main' } as never, undefined, false, commands)
  const main = async (name: string, args: unknown) => {
    const tool = mainTools.find(tool => tool.name === name)!
    return tool.execute(tool.schema.parse(args), runtime.lifetime)
  }
  const start = async (event: TacitDomainEvent, role: 'investigator' | 'verifier', extra: object = {}) => {
    engine.receive(domainTrigger(event))
    const result = await main('tacit_route', { triggerId: event.id, decision: 'accept', role, title: role, reason: '核读', ...extra }) as { ticketId: string }
    const ticket = store.tickets.get(result.ticketId)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
    bindings.beforeLaunch(ticket, assignment)
    engine.assignmentStarted(ticket.id, assignment.id)
    const { matterId, sourceIds, revalidationRevisionId } = repository.binding(ticket.id, assignment.id)!
    const scope = { matterId, sourceIds, ...(revalidationRevisionId ? { revalidationRevisionId } : {}) }
    const tools = domainTools(runtime, repository, {} as never, { id: sessionId } as never, ticket)
    const run = async (name: string, input: unknown) => {
      const tool = tools.find(tool => tool.name === name)!
      return tool.execute(tool.schema.parse(input), runtime.lifetime)
    }
    return { sessionId, scope, ticket, run, read: () => run('tacit_read', { sourceId: 'source', regionId: 'r' }) }
  }
  const delegatedMessage = delegated ? commands.delegate({ key: 'initial-goal', caseId: 'case', expectedRevision: 1, actor: 'human', message: '梳理生产投料规则，生成 Skill' }) : undefined
  const investigator = await start(delegatedMessage ? eventFor(delegatedMessage, 'delegation.submitted') : eventFor(initial, 'investigation.requested'), 'investigator', { matterId: 'feeding', sourceIds: ['source'] })
  await investigator.read()
  const citation = { sourceId: 'source', regionId: 'r', quote: '投料需工艺单' }
  const output: Output = { matters: [{ key: 'feeding', title: '投料', understanding: '按工艺单投料', state: 'open', citations: [citation] }],
    knowledge: [], artifacts: [], questions: [], limitations: ['固定文字范围'] }
  const propose = { key: 'proposal', objectId: 'candidate-production', expectedRevision: 0, output }
  const candidate = await investigator.run('tacit_propose', propose) as DomainRevision
  const candidateEvent = eventFor(candidate, 'candidate.submitted')
  const verifyInput = { key: 'check', candidateRevisionId: candidate.id, verdict: 'supported', reason: '独立原文支持', citations: [citation],
    checks: [{ group: 'matters', key: 'feeding', verdict: 'supported', reasoning: '原文直接说明', citations: [citation] }] }
  return { root, store, repository, ledger, engine, runtime, commands, source, material, eventFor, main, start, investigator, candidate, candidateEvent, propose, verifyInput,
    close: () => { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('an exact material read uses the current authorized revision without scanning case history', async () => {
  const f = await fixture()
  try {
    const revisions = vi.spyOn(f.repository, 'revisions')
    await expect(f.investigator.read()).resolves.toMatchObject({ sourceId: 'source', text: '投料需工艺单' })
    await expect(f.investigator.run('tacit_read', { sourceId: 'other', regionId: 'r' })).rejects.toThrow(/Unknown authorized source/)
    expect(revisions).not.toHaveBeenCalled()
  } finally { f.close() }
})

test.each([true, false])('a knowledge-guided material update preserves only authorized rule evidence (authorized: %s)', async allowed => {
  const f = await fixture(true)
  try {
    const original = f.verifyInput.citations[0]!
    const learned = structuredClone(f.propose.output)
    learned.knowledge.push({ key: 'feeding-rule', title: '投料前置要求', statement: '投料需工艺单', kind: 'requirement',
      scope: { process: '投料', product: '', stage: '', node: '', batch: '', sopVersion: '' },
      citations: [original], counterEvidence: [], uncertainty: '按适用工艺执行', relation: 'new', relatedKey: '', verification: 'candidate' })
    const prior = await f.investigator.run('tacit_propose', { ...f.propose, key: 'learned-rule', expectedRevision: 1, output: learned }) as DomainRevision
    const reference = f.repository.revisions('case', 'knowledge')[0]!
    const unrelated = f.repository.write({ key: 'external-rule', caseId: 'another-case', objectId: 'private-rule', kind: 'knowledge',
      expectedRevision: 0, inputSnapshot: 'external', actor: 'agent', origin: 'agent', value: { ...learned.knowledge[0],
        statement: '另一个事项的判断', citations: [{ ...original, sourceId: 'other' }] } })
    const oldVerifier = await f.start(f.eventFor(prior, 'candidate.submitted'), 'verifier')
    await oldVerifier.read()
    await oldVerifier.run('tacit_verify', { ...f.verifyInput, key: 'learned-check', candidateRevisionId: prior.id,
      checks: [...f.verifyInput.checks, { group: 'knowledge', key: 'feeding-rule', verdict: 'supported', reasoning: '原文规定投料前置条件', citations: [original] }] })
    const request = f.commands.delegate({ key: 'use-rule', caseId: 'case', expectedRevision: f.repository.latest('case', 'case')!.revision,
      actor: 'human', message: '核对新工单是否具备投料条件。\n引用知识修订：' + reference.id + '\n引用知识修订：' + unrelated.id + '\n我的目标：确认本工单' })
    f.material('new-order', '本批工单已登记')
    const current = f.repository.latest('case', 'case')!
    const previous = f.repository.mandate((current.value as { mandateId: string }).mandateId)!
    const grant = f.repository.authorize({ ...previous, id: 'new-order-intake', sourceIds: [...allowed ? ['source'] : [], 'other', 'new-order'] })
    const intake = f.repository.write({ key: grant.id, caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: current.revision,
      inputSnapshot: materialSnapshot(f.repository, 'case'), actor: 'source', origin: 'agent',
      value: { ...current.value as object, mandateId: grant.id, changedSourceIds: ['new-order'] },
      event: { kind: 'material.changed', mandateId: grant.id, source: 'material', actor: 'source', summary: '新工单已导入' } })
    const update = f.eventFor(intake, 'material.changed')
    const actions = await f.main('tacit_delegation', { eventId: f.eventFor(request, 'delegation.submitted').id }) as
      { nextActions: { arguments: { triggerId: string; sourceIds?: string[] } }[] }
    const action = actions.nextActions.find(item => item.arguments.triggerId === update.id)!
    expect(action.arguments.sourceIds).toEqual(['new-order'])
    const reviewer = await f.start(update, 'investigator', { sourceIds: action.arguments.sourceIds })
    const expectedScope = allowed ? ['new-order', 'source'] : ['new-order']
    expect(reviewer.scope.sourceIds).toEqual(expectedScope)
    await expect(reviewer.run('tacit_read', { sourceId: 'other', regionId: 'r' })).rejects.toThrow(/Unknown authorized source/)
    const readReferences = async (worker: typeof reviewer) => {
      const result = await worker.run('tacit_candidate', { view: 'references' }) as { text: string }
      const [local, external] = JSON.parse(result.text)
      expect(external).toEqual({ revisionId: unrelated.id, status: 'unavailable' })
      return local
    }
    if (!allowed) {
      expect(await readReferences(reviewer)).toEqual({ revisionId: reference.id, status: 'evidence_unavailable' })
      await expect(reviewer.read()).rejects.toThrow(/Unknown authorized source/)
      return
    }
    const boundReference = { revisionId: reference.id, status: 'available', assurance: 'verified',
      finding: { statement: '投料需工艺单' }, sourceIds: ['source'] }
    expect(await readReferences(reviewer)).toMatchObject(boundReference)
    await reviewer.read()
    await reviewer.run('tacit_read', { sourceId: 'new-order', regionId: 'r' })
    const order = { sourceId: 'new-order', regionId: 'r', quote: '本批工单已登记' }
    const citations = [original, order]
    const review = await reviewer.run('tacit_propose', { key: 'order-review', objectId: 'candidate-order-review', expectedRevision: 0,
      output: { ...f.propose.output, matters: [{ ...f.propose.output.matters[0], citations }] } }) as DomainRevision
    const verifier = await f.start(f.eventFor(review, 'candidate.submitted'), 'verifier')
    expect(verifier.scope.sourceIds).toEqual(expectedScope)
    expect(await readReferences(verifier)).toMatchObject(boundReference)
    const verify = { ...f.verifyInput, key: 'order-check', candidateRevisionId: review.id, citations, checks: [{ ...f.verifyInput.checks[0], citations }] }
    await expect(verifier.run('tacit_verify', verify)).rejects.toThrow(/Read each cited region/)
    await verifier.read()
    await verifier.run('tacit_read', { sourceId: 'new-order', regionId: 'r' })
    await expect(verifier.run('tacit_verify', verify)).resolves.toMatchObject({ value: { verdict: 'supported' } })
    f.commands.revoke('case', grant.id)
    await expect(reviewer.run('tacit_candidate', { view: 'references' })).rejects.toThrow(/No active authorized task/)
  } finally { f.close() }
})

test('an exact published report is available to both comparison workers within the pinned material scope', async () => {
  const f = await fixture(true)
  try {
    const original = f.verifyInput.citations[0]!
    const report: Output['artifacts'][number] = { key: 'first-report', title: '第一轮审核意见', kind: 'report_draft',
      content: '历史报告的确切正文：必须核对工艺单。', citations: [original], findingKeys: [], status: 'draft', execution: 'not_run' }
    const output = { ...f.propose.output, artifacts: [report] }
    const prior = await f.investigator.run('tacit_propose', { ...f.propose, key: 'prior-report', expectedRevision: 1, output }) as DomainRevision
    const reference = f.repository.revisions('case', 'artifact').find(item => (item.value as { key?: string }).key === report.key)!
    const priorVerifier = await f.start(f.eventFor(prior, 'candidate.submitted'), 'verifier')
    await priorVerifier.read()
    const verified = await priorVerifier.run('tacit_verify', { ...f.verifyInput, key: 'prior-report-check', candidateRevisionId: prior.id,
      checks: [...f.verifyInput.checks, { group: 'artifacts', key: report.key, verdict: 'supported', reasoning: '核对原文', citations: [original] }] }) as DomainRevision
    const published = await f.main('tacit_publish', { key: 'publish-prior-report', caseId: 'case', candidateRevisionId: prior.id, expectedRevision: 0 }) as DomainRevision
    await f.investigator.run('tacit_propose', { ...f.propose, key: 'unpublished-draft', expectedRevision: 2,
      output: { ...output, artifacts: [{ ...report, content: '尚未发布的后续草稿。' }] } })
    const unpublished = f.repository.latest('case', reference.objectId)!
    const outside = f.repository.write({ key: 'outside-report', caseId: 'other-case', objectId: 'other-report', kind: 'artifact',
      expectedRevision: 0, inputSnapshot: 'outside', actor: 'agent', origin: 'agent', value: report })

    const referenceLines = [reference.id, unpublished.id, outside.id].map(id => '引用报告修订：' + id).join('\n')
    const request = f.commands.delegate({ key: 'compare-published-report', caseId: 'case', expectedRevision: f.repository.latest('case', 'case')!.revision,
      actor: 'human', message: '请按明确范围对照前轮成果。\n' + referenceLines })
    f.material('new-order', '工艺单尚未提交。')
    const current = f.repository.latest('case', 'case')!
    const previous = f.repository.mandate((current.value as { mandateId: string }).mandateId)!
    const mandate = f.repository.authorize({ ...previous, id: 'compare-report-intake', sourceIds: ['source', 'new-order', 'other'] })
    const intake = f.repository.write({ key: mandate.id, caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: current.revision,
      inputSnapshot: materialSnapshot(f.repository, 'case'), actor: 'source', origin: 'agent',
      value: { ...current.value as object, mandateId: mandate.id, changedSourceIds: ['new-order'] },
      event: { kind: 'material.changed', mandateId: mandate.id, source: 'material', actor: 'source', summary: '当轮材料入库' } })
    const action = (await f.main('tacit_delegation', { eventId: f.eventFor(request, 'delegation.submitted').id }) as
      { nextActions: { arguments: { triggerId: string; sourceIds: string[] } }[] }).nextActions.find(item => item.arguments.triggerId === f.eventFor(intake, 'material.changed').id)!
    const worker = await f.start(f.eventFor(intake, 'material.changed'), 'investigator', { sourceIds: action.arguments.sourceIds })
    expect(worker.scope.sourceIds).toEqual(['new-order', 'source'])
    const assertReference = async (task: typeof worker) => {
      const page = await task.run('tacit_candidate', { view: 'references' }) as { text: string; nextOffset: number | null }
      expect(page.nextOffset).toBeNull()
      expect(JSON.parse(page.text)).toEqual([
        expect.objectContaining({ revisionId: reference.id, status: 'available', sourceIds: ['source'], report,
          publicationRevisionId: published.id, candidateRevisionId: prior.id, verificationRevisionId: verified.id, assurance: 'verified_at_publication' }),
        { revisionId: unpublished.id, status: 'unavailable' }, { revisionId: outside.id, status: 'unavailable' },
      ])
      await expect(task.run('tacit_read', { sourceId: 'other', regionId: 'r' })).rejects.toThrow(/Unknown authorized source/)
    }
    await assertReference(worker)
    await worker.read()
    await worker.run('tacit_read', { sourceId: 'new-order', regionId: 'r' })
    const citations = [original, { sourceId: 'new-order', regionId: 'r', quote: '工艺单尚未提交。' }]
    const candidate = await worker.run('tacit_propose', { key: 'comparison', objectId: 'candidate-comparison', expectedRevision: 0,
      output: { ...f.propose.output, matters: [{ ...f.propose.output.matters[0], citations }] } }) as DomainRevision
    const verifier = await f.start(f.eventFor(candidate, 'candidate.submitted'), 'verifier')
    await assertReference(verifier)
    const review = { ...f.verifyInput, key: 'comparison-check', candidateRevisionId: candidate.id, citations, checks: [{ ...f.verifyInput.checks[0], citations }] }
    await expect(verifier.run('tacit_verify', review)).rejects.toThrow(/Read each cited region/)
    await verifier.read()
    await verifier.run('tacit_read', { sourceId: 'new-order', regionId: 'r' })
    await expect(verifier.run('tacit_verify', review)).resolves.toMatchObject({ value: { verdict: 'supported' } })

    const pinned = f.commands.requestWorkTask({ key: 'bounded-report-comparison', caseId: 'case', purpose: 'investigation',
      expectedRevision: f.repository.latest('case', 'case')!.revision, actor: 'human', sourceIds: ['new-order', 'source'],
      note: '只核读本轮及前轮材料。\n' + referenceLines })
    const pinnedEvent = f.eventFor(pinned, 'investigation.requested')
    await expect(f.main('tacit_delegation', { eventId: pinnedEvent.id })).resolves.toMatchObject({
      nextActions: expect.arrayContaining([expect.objectContaining({ tool: 'tacit_route', arguments: expect.objectContaining({
        triggerId: pinnedEvent.id, decision: 'accept', role: 'investigator' }) })]),
    })
    for (const changes of [{ matterId: worker.scope.matterId }, { sourceIds: ['source'] }])
      await expect(f.main('tacit_route', { triggerId: pinnedEvent.id, decision: 'accept', role: 'investigator',
        title: '改变历史对照范围', reason: '测试', ...changes })).rejects.toThrow(/exact requested material scope/)
    const pinnedWorker = await f.start(pinnedEvent, 'investigator')
    expect(pinnedWorker.scope.matterId).not.toEqual(pinned.caseId)
    expect(pinnedWorker.scope.sourceIds).toEqual(['new-order', 'source'])
    await expect(pinnedWorker.run('tacit_candidate', {})).resolves.toMatchObject({ submission: { expectedRevision: 0 } })
    await assertReference(pinnedWorker)

    const latest = f.repository.latest('case', 'case')!
    f.repository.authorize({ ...mandate, id: 'without-prior-source', sourceIds: ['new-order', 'other'] })
    f.repository.write({ key: 'restrict-sources', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: latest.revision,
      inputSnapshot: latest.inputSnapshot, actor: 'human', origin: 'user', value: { ...latest.value as object, mandateId: 'without-prior-source' } })
    const restricted = await verifier.run('tacit_candidate', { view: 'references' }) as { text: string }
    expect(JSON.parse(restricted.text)[0]).toEqual({ revisionId: reference.id, status: 'evidence_unavailable' })
  } finally { f.close() }
})

test('proposal failures retain content, identify exact quote paths and commit only local patches through the original evidence gates', async () => {
  const f = await fixture()
  try {
    const output = structuredClone(f.propose.output)
    output.matters[0]!.title = '新的候选版本'
    output.matters[0]!.citations[0]!.quote = '并非原文'
    output.artifacts.push({ key: 'report', title: '报告', kind: 'report_draft', content: '保留的正文', findingKeys: [],
      citations: [{ sourceId: 'source', regionId: 'r', quote: '另一处错误' }], status: 'draft', execution: 'not_run' })
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'bad-quotes', expectedRevision: 1, output })).rejects.toThrow('/output/matters/0/citations/0/quote')
    const status = await f.investigator.run('tacit_proposal', {}) as any
    expect(status.failure).toContain('/output/artifacts/0/citations/0/quote')
    expect(f.repository.latest('case', f.candidate.objectId)!.id).toBe(f.candidate.id)
    await expect(f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: status.revision })).rejects.toThrow('均未变化')
    const saved = await f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision, changes: [
      { path: '/output/matters/0/citations/0/quote', value: '投料需工艺单' }, { path: '/output/artifacts/0/citations/0/quote', value: '投料需工艺单' },
      { path: '/output/artifacts/0/sections', value: { 验收: '核对原件' } },
    ] }) as any
    await expect(f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision, changes: [{ path: '/objectId', value: 'elsewhere' }] })).rejects.toThrow('版本已变化')
    const next = await f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: saved.revision }) as DomainRevision
    expect(next.kind).toBe('candidate'); expect(next.revision).toBe(2)
    expect((next.value as any).output.artifacts[0].content).toBe('保留的正文')
    expect((next.value as any).output.artifacts[0].sections).toEqual({ 验收: '核对原件' })
    expect((next.value as any).readReceiptIds.length).toBeGreaterThan(0)
    const done = await f.investigator.run('tacit_proposal', {}) as any
    expect(done.status).toBe('submitted')
    expect(await f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: done.revision })).toEqual(next)
  } finally { f.close() }
})

test('a case ID cannot be overwritten by a proposal; the native target and patch tool recover it without rewriting output', async () => {
  const f = await fixture()
  try {
    const info = await f.investigator.run('tacit_candidate', {}) as any
    expect(info.submission).toMatchObject({ objectId: f.candidate.objectId, expectedRevision: 1 })
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'case-is-not-candidate', objectId: 'case', expectedRevision: 1 })).rejects.toThrow('/objectId')
    const status = await f.investigator.run('tacit_proposal', {}) as any
    const saved = await f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision,
      changes: [{ path: '/objectId', value: info.submission.objectId }, { path: '/expectedRevision', value: info.submission.expectedRevision }] }) as any
    expect(await f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: saved.revision })).toEqual(f.candidate)
    expect(f.repository.latest('case', 'case')!.kind).toBe('case')
  } finally { f.close() }
})

test('scope errors name the exact field and rollback graph writes; correcting its actual scope preserves the remaining proposal', async () => {
  const f = await fixture()
  try {
    const citation = f.propose.output.matters[0]!.citations[0]!
    const output = structuredClone(f.propose.output)
    const scope = { process: 'feeding', stage: 'planning', product: '', batch: '', sopVersion: '', node: '' }
    output.workGraph = { schema: 'deeptacit.work-graph-proposal.v1', traces: [{ schema: 'deeptacit.work-trace.v1', key: 'trace', expectedRevision: 0,
      title: '方案', scope, basis: 'material_explicit', uncertainty: '未执行', citations: [citation], traceType: 'requirement_evolution',
      identity: { project: null, model: null, stage: 'planning', batch: null, inspectionBatch: null, acceptanceRound: null, sopVersion: null },
      identityGaps: ['项目批次未知'], relatedTraceRevisionIds: [] }], events: [{ schema: 'deeptacit.work-event.v1', key: 'event', expectedRevision: 0,
      title: '要求', scope: { ...scope, stage: 'execution' }, basis: 'material_explicit', uncertainty: '未执行', citations: [citation], traceRevisionId: 'trace',
      eventType: 'requirement', description: '按工艺单', participants: [], businessTime: null, inputs: [], outputs: [], outcome: 'unknown' }], decisions: [], relations: [] }
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'scope-mismatch', expectedRevision: 1, output })).rejects.toThrow('/output/workGraph/events/0/scope/stage')
    expect(f.repository.revisions('case').filter(r => r.kind === 'work_trace')).toHaveLength(0)
    const status = await f.investigator.run('tacit_proposal', {}) as any
    const patched = await f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision,
      changes: [{ path: '/output/workGraph/events/0/scope/stage', value: 'planning' }] }) as any
    const next = await f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: patched.revision }) as DomainRevision
    expect(next.kind).toBe('candidate'); expect(f.repository.revisions('case').filter(r => r.kind === 'work_trace')).toHaveLength(1)
    const trace = f.repository.revisions('case').find(r => r.kind === 'work_trace')!
    const missingBindings = structuredClone(f.propose.output)
    missingBindings.knowledge = [0, 1].map(index => ({ key: 'rule-' + index, title: '规则', statement: '投料需工艺单', kind: 'rule', scope,
      citations: [citation], counterEvidence: [], uncertainty: '仅合成文字', relation: 'new', relatedKey: '', verification: 'candidate',
      rule: { schema: 'deeptacit.work-rule.v1', conditions: ['投料'], requiredInputs: ['工艺单'], exceptions: [], guidance: '按单核对', validFrom: null, validUntil: null } }))
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'missing-rule-refs', expectedRevision: 2, output: missingBindings })).rejects.toThrow('/output/knowledge/0/workGraphRevisionIds')
    const missing = await f.investigator.run('tacit_proposal', {}) as any
    expect(missing.failure).toContain('/output/knowledge/1/workGraphRevisionIds')
    const linked = await f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: missing.revision, changes: [
      { path: '/output/knowledge/0/workGraphRevisionIds', value: [trace.id] }, { path: '/output/knowledge/1/workGraphRevisionIds', value: [trace.id] },
    ] }) as any
    const linkedCandidate = await f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: linked.revision }) as DomainRevision
    expect((linkedCandidate.value as any).output.knowledge.every((item: any) => item.workGraphRevisionIds[0] === trace.id)).toBe(true)
  } finally { f.close() }
})

test('proposal recovery denies prototype paths, unchanged edits, unrelated original reads and verifier writes', async () => {
  const f = await fixture()
  try {
    const output = structuredClone(f.propose.output)
    output.matters[0]!.citations[0] = { sourceId: 'other', regionId: 'r', quote: '其他业务' }
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'foreign-source', expectedRevision: 1, output })).rejects.toThrow('unknown_authorized_source')
    const status = await f.investigator.run('tacit_proposal', {}) as any
    for (const path of ['/output/__proto__/polluted', '/sessionId', '/key'])
      await expect(f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision, changes: [{ path, value: 'bad' }] })).rejects.toThrow('不能修改授权')
    await expect(f.investigator.run('tacit_proposal', { action: 'patch', expectedRevision: status.revision, changes: [{ path: '/objectId', value: f.candidate.objectId }] })).rejects.toThrow('没有改变')
    const verifier = await f.start(f.candidateEvent, 'verifier')
    await expect(verifier.run('tacit_proposal', {})).rejects.toThrow()
    expect(({} as any).polluted).toBeUndefined()
  } finally { f.close() }
})

test('the same native Session can recover its last actual failed submission and the work strip reports correction while waiting', async () => {
  const f = await fixture()
  try {
    const binding = f.repository.context(f.investigator.sessionId, 'recover', 'propose')
    restoreRejectedProposal(f.repository, binding, [
      { type: 'tool/call', data: { name: 'tacit_propose', callId: 'failed-native', arguments: JSON.stringify({ ...f.propose, expectedRevision: 1 }) } },
      { type: 'tool/result', data: { message: { toolCallId: 'failed-native', isError: true, content: [{ type: 'text', text: '成果引用未匹配固定来源区域。' }] } } },
    ])
    expect(proposalCheckpoint(f.repository, binding)!.value.input.output).toEqual(f.propose.output)
    const activities = workbenchActivities(f.runtime, f.repository, 'case', [{ ticketId: binding.ticketId, assignmentId: binding.assignmentId, sessionId: binding.sessionId, status: 'running' } as any],
      [{ sessionId: binding.sessionId, state: 'dispatched', at: new Date().toISOString() } as any])
    expect(activities[0]!.step).toContain('正在修正成果')
    expect(activities[0]!.lastAction).toContain('已保存')
    expect(activities[0]!.lastAction).not.toContain('核验通过')
    expect(proposalCheckpoint(f.repository, { ...binding, sessionId: 'someone-else' })).toBeUndefined()
  } finally { f.close() }
})

test('successful full resubmission also settles its old correction checkpoint, rather than leaving a false repairing status', async () => {
  const f = await fixture()
  try {
    const wrong = structuredClone(f.propose.output); wrong.matters[0]!.citations[0]!.quote = '错误引文'
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'fail-before-full-success', expectedRevision: 1, output: wrong })).rejects.toThrow('成果引用')
    await f.investigator.run('tacit_propose', { ...f.propose, key: 'full-success', expectedRevision: 1 })
    expect((await f.investigator.run('tacit_proposal', {}) as any).status).toBe('submitted')
  } finally { f.close() }
})

test('a legacy stale-graph checkpoint can revalidate once using the corrected policy and its saved output', async () => {
  const f = await fixture()
  try {
    const binding = f.repository.context(f.investigator.sessionId, 'checkpoint', 'propose')
    const output = structuredClone(f.propose.output)
    output.matters[0]!.title = '使用现有原文的新成果'
    restoreRejectedProposal(f.repository, binding, [
      { type: 'tool/call', data: { name: 'tacit_propose', callId: 'graph-stale', arguments: JSON.stringify({ ...f.propose, expectedRevision: 1, output }) } },
      { type: 'tool/result', data: { message: { toolCallId: 'graph-stale', isError: true, content: [{ type: 'text', text: 'Graph reference is stale; rebuild from current evidence' }] } } },
    ])
    const draft = proposalCheckpoint(f.repository, binding)!
    expect(await f.investigator.run('tacit_proposal', {})).toMatchObject({ canCommit: false })
    await expect(f.investigator.run('tacit_proposal', { action: 'commit', expectedRevision: draft.revision.revision })).rejects.toThrow('未变化')
    const reads = f.store.db.prepare("SELECT id FROM tacit_read_receipt WHERE case_id=? AND json_extract(value,'$.sessionId')=? ORDER BY id").all('case', binding.sessionId)
    const legacy = f.repository.write({ key: 'legacy-graph-checkpoint', caseId: 'case', objectId: draft.revision.objectId, kind: 'artifact',
      actor: binding.sessionId, origin: 'agent', expectedRevision: draft.revision.revision, inputSnapshot: binding.inputSnapshot,
      value: { ...draft.value, fingerprint: domainDigest([draft.value.input, reads, f.candidate.id]) } })
    expect(await f.investigator.run('tacit_proposal', {})).toMatchObject({ revision: legacy.revision, canCommit: true })
    const commit = { action: 'commit', expectedRevision: legacy.revision }
    const next = await f.investigator.run('tacit_proposal', commit) as DomainRevision
    expect(next).toMatchObject({ kind: 'candidate', revision: 2, value: { output } })
    const submitted = proposalCheckpoint(f.repository, binding)!
    expect(submitted.value).toMatchObject({ status: 'submitted', candidateRevisionId: next.id })
    expect(await f.investigator.run('tacit_proposal', { ...commit, expectedRevision: submitted.revision.revision })).toEqual(next)
  } finally { f.close() }
})

test('product recovery resumes the exact blocked worker once, retaining history and guarding stale, foreign, paused and unknown calls', async () => {
  const f = await fixture(true)
  try {
    await f.investigator.run('tacit_report', { state: 'blocked', summary: '提交校验失败，输出保留；需修复后提交' })
    const before = f.store.tickets.get(f.investigator.ticket.id)!
    const plans = blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')
    expect(plans).toHaveLength(1)
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'foreign')).toEqual([])
    const input = { key: 'resume-blocked', actor: 'human', caseId: 'case', ticketId: before.id, expectedDigest: plans[0]!.expectedDigest }
    const state = { revision: 'fixture', paused: false, readOnly: false, configured: true, materials: 1, activeCalls: 0,
      tasks: 1, runningTasks: 0, failed: false, unresolvedUnknown: false, results: 1, questions: 0, published: 0, needsRevalidation: false,
      delegation: { state: 'active' as const, hasReply: true }, taskContinuations: plans }
    expect(workbenchStatus(state, 'case')).toMatchObject({ tone: 'warning', canContinue: true })
    expect(delegationContinuationSection(state, { id: 'case' } as never, 'csrf')).toContain('/tacit/tasks/continue')
    expect(delegationContinuationSection(state, { id: 'case' } as never, 'csrf')).toContain('继续原任务')
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, { ...input, expectedDigest: 'a'.repeat(64) })).toThrow(/已变化/)
    const pause = vi.spyOn(f.store, 'settings').mockReturnValue({ ...f.store.settings(), paused: true })
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, input)).toThrow(/暂停/)
    pause.mockRestore()
    f.ledger.configure({ id: 'budget', caseId: 'case', mode: 'meter-only', maxCalls: 100, maxInputTokens: 10000, maxOutputTokens: 10000 } as never)
    f.ledger.reserve({ callId: 'unknown-worker', caseId: 'case', budgetId: 'budget', sessionId: f.investigator.sessionId }, 10, 5)
    f.ledger.dispatch('unknown-worker', 'fixture', 'fixture'); f.ledger.unknown('unknown-worker')
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, input)).toThrow(/未知调用/)
    expect(f.ledger.call('unknown-worker')!.retryAuthorization).toBeUndefined()
    // Synthetic test consent; product recovery itself cannot grant consent.
    f.ledger.authorizeUnknownRetry('unknown-worker', 'human', 'fixture-only explicit consent')
    const result = continueBlockedTask(f.runtime, f.repository, f.ledger, input)
    expect(continueBlockedTask(f.runtime, f.repository, f.ledger, input)).toEqual(result)
    expect(result.value).toMatchObject({ ticketId: before.id })
    const after = f.store.tickets.get(before.id)!
    expect(after.assignments).toHaveLength(before.assignments.length + 1)
    expect(workerSessionId(after.id)).toBe(f.investigator.sessionId)
    expect(after.assignments.at(-2)!.report).toEqual(before.assignments.at(-1)!.report)
    expect(f.repository.revision(f.candidate.id)).toEqual(f.candidate)
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')).toEqual([])
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, { ...input, key: 'double-click' })).toThrow(/已变化/)
  } finally { f.close() }
})

test('the coordinator can recover a recognized investigator submission failure once through the original Engine and Session', async () => {
  const f = await fixture(true)
  try {
    await f.investigator.run('tacit_report', { state: 'blocked', summary: 'Structured work rules require a source work trace or decision' })
    const eventId = f.investigator.ticket.origin.triggerId
    const inspected = await f.main('tacit_task_recovery', { eventId, action: 'inspect' }) as any
    const plan = inspected.plans.find((p: any) => p.repair === 'proposal_checkpoint')
    expect(plan).toMatchObject({ ticketId: f.investigator.ticket.id, attempted: false })
    const before = f.store.tickets.get(plan.ticketId)!.assignments.length
    await f.main('tacit_task_recovery', { eventId, action: 'recover', ticketId: plan.ticketId, repair: 'proposal_checkpoint' })
    const after = f.store.tickets.get(plan.ticketId)!
    expect(after.assignments).toHaveLength(before + 1)
    expect(workerSessionId(after.id)).toBe(f.investigator.sessionId)
    await expect(f.main('tacit_task_recovery', { eventId, action: 'recover', ticketId: plan.ticketId, repair: 'proposal_checkpoint' })).rejects.toThrow('没有新的可执行修复')
  } finally { f.close() }
})

test('blocked task recovery waits for native execution and hands changed materials to a current scoped request', async () => {
  const f = await fixture(true)
  try {
    await f.investigator.run('tacit_report', { state: 'blocked', summary: '需条件修复' })
    f.runtime.sessions.activity = (() => ({ running: true })) as never
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')).toEqual([])
    f.runtime.sessions.activity = (() => ({ running: false })) as never
    f.material('source', '新版本材料')
    const plan = blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')[0]!
    expect(plan.blocked).toBeUndefined()
    expect(plan.scopeChange).toMatchObject({ addedSourceCount: 0, sourceIds: ['source'] })
    const oldTicket = f.store.tickets.get(plan.ticketId)!
    const receipt = continueBlockedTask(f.runtime, f.repository, f.ledger, { key: 'changed', actor: 'human', caseId: 'case', ticketId: plan.ticketId, expectedDigest: plan.expectedDigest })
    const request = f.repository.revision((receipt.value as { requestRevisionId: string }).requestRevisionId)!
    const event = f.repository.event('evt-' + domainDigest([request.id, 'investigation.requested']))!
    expect(f.repository.mandate(event.mandateId)?.sourceIds).toEqual(['source'])
    expect(f.repository.mandate((request.value as { mandateId: string }).mandateId)?.sourceIds).toEqual(['source', 'other'])
    expect(f.store.tickets.get(plan.ticketId)).toEqual(oldTicket)
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')).toEqual([])
  } finally { f.close() }
})

test('main event handoff reads case history once and sees changes on the next invocation', async () => {
  const f = await fixture()
  try {
    const prepare = vi.spyOn(f.store.db, 'prepare')
    const historyReads = () => prepare.mock.calls.filter(([sql]) => sql === 'SELECT value FROM tacit_revision WHERE case_id=? ORDER BY rowid').length
    const first = await f.main('tacit_event', { eventId: f.candidateEvent.id }) as { impact: { affectedCount: number } }
    expect(historyReads()).toBe(1)
    invalidateDependents(f.repository, 'case', [f.source.id], f.candidate.id, '原件待重新核验')
    prepare.mockClear()
    const next = await f.main('tacit_event', { eventId: f.candidateEvent.id }) as { impact: { affectedCount: number } }
    expect(historyReads()).toBe(1)
    expect(next.impact.affectedCount).toBeGreaterThan(first.impact.affectedCount)
    prepare.mockRestore()
  } finally { f.close() }
})

test('verification routing exposes bounded unresolved targets without copying full reasoning or granting source reads', async () => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier')
    await verifier.read()
    const verification = await verifier.run('tacit_verify', { ...f.verifyInput, verdict: 'insufficient', reason: '需要定向核对字段版本',
      checks: [{ ...f.verifyInput.checks[0], verdict: 'insufficient', reasoning: '此字段的适用版本尚未确认。'.repeat(100) }] }) as DomainRevision
    const event = f.eventFor(verification, 'verification.submitted')
    const context = await f.main('tacit_event', { eventId: event.id }) as { reviewRouting: { checked: number; unresolved: number; detailsOmitted: boolean; issues: { group: string; key: string; reasoning: string }[]; notice: string } }
    expect(context.reviewRouting).toMatchObject({ checked: 1, unresolved: 1, detailsOmitted: true, issues: [{ group: 'matters', key: 'feeding' }] })
    expect(context.reviewRouting.issues[0]!.reasoning.length).toBeLessThanOrEqual(500)
    expect(context.reviewRouting.notice).toContain('not original evidence')
    expect((f.repository.revision(verification.id)!.value as { checks: { reasoning: string }[] }).checks[0]!.reasoning.length).toBeGreaterThan(500)
    expect(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_read_receipt WHERE json_extract(value,'$.sessionId')=?").get('main')!.n).toBe(0)
    const card = delegationResultSummary(f.repository, new DomainWorkspace(f.runtime, f.repository, f.ledger), 'case')
    expect(card).toContain('部分判断证据不足')
    expect(card).toContain('按工艺单投料')
    expect(card).toContain('审阅完整成果与依据')
    expect(card).not.toContain('此字段的适用版本尚未确认。'.repeat(100))
    expect(card).not.toContain('独立核验：支持本版本')
  } finally { f.close() }
})

test('candidate and verifier handoffs inherit the business matter and exact sources through the real shared Engine', async () => {
  const f = await fixture()
  try {
    const route = { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '逐项核对' }
    await expect(f.main('tacit_route', { ...route, matterId: 'wrong' })).rejects.toThrow(/original business matter/)
    await expect(f.main('tacit_route', { ...route, sourceIds: ['source', 'other'] })).rejects.toThrow(/material scope/)
    const verifier = await f.start(f.candidateEvent, 'verifier')
    expect(verifier.scope).toEqual({ matterId: 'feeding', sourceIds: ['source'] })
    expect(verifier.sessionId).not.toBe(f.investigator.sessionId)
    await expect(verifier.run('tacit_verify', f.verifyInput)).rejects.toThrow(/Read each/)
    await verifier.read()
    const verification = await verifier.run('tacit_verify', f.verifyInput) as DomainRevision
    const event = f.eventFor(verification, 'verification.submitted')
    const context = await f.main('tacit_event', { eventId: event.id }) as { subject: { matterId: string; sourceIds: string[]; outcome: { publication: { publishable: boolean; expectedRevision: number } } } }
    expect(context.subject).toMatchObject({ matterId: 'feeding', sourceIds: ['source'], outcome: { publication: { publishable: true, expectedRevision: 0 } } })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ publication: { publishable: true, current: false }, expert: { confirmed: false } })
    const follow = await f.start(event, 'investigator')
    expect(follow.scope).toEqual({ matterId: 'feeding', sourceIds: ['source'] })
    const followCandidate = await follow.run('tacit_candidate', {}) as DomainRevision
    expect(followCandidate.id).toBe(f.candidate.id)
    const followPage = await follow.run('tacit_candidate', { view: 'revision', offset: 0, limit: 8000 }) as { text: string }
    expect(JSON.parse(followPage.text)).toEqual(f.candidate)
    // Handoff access is not an original-source read and does not inherit the prior worker's receipts.
    await expect(follow.run('tacit_propose', { ...f.propose, key: 'follow-unread', expectedRevision: 1 })).rejects.toThrow(/missing read:.*tacit_read.*source.*r/)
    await expect(f.main('tacit_route', { triggerId: event.id, decision: 'attach', role: 'investigator', title: '错投', reason: '测试', ticketId: f.investigator.ticket.id,
      matterId: 'wrong' })).rejects.toThrow(/original business matter/)
    await f.main('tacit_publish', { key: 'publish', caseId: 'case', candidateRevisionId: f.candidate.id, expectedRevision: context.subject.outcome.publication.expectedRevision })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ publication: { current: true }, expert: { confirmed: false } })
    await verifier.run('tacit_report', { state: 'ready', summary: '核验已提交' })
  } finally { f.close() }
})

test('initial investigator candidate absence is a structured tool result, never null', async () => {
  const f = await fixture()
  try { expect(await f.investigator.run('tacit_candidate', {})).toMatchObject({ candidate: null, reason: expect.any(String) }) }
  finally { f.close() }
})

test('task ready is distinct from verification passed and expert confirmation; latest human decision controls current endorsement', async () => {
  const f = await fixture()
  try {
    await f.investigator.run('tacit_report', { state: 'progress', summary: '读取中' })
    expect(f.runtime.sessions.relay).not.toHaveBeenCalled()
    await f.investigator.run('tacit_report', { state: 'ready', summary: '已提交候选' })
    expect(f.runtime.sessions.relay).toHaveBeenCalledTimes(1)
    expect(JSON.parse((f.runtime.sessions.relay as ReturnType<typeof vi.fn>).mock.calls[0]![1])).toMatchObject({ kind: 'worker_report', state: 'ready', trigger_id: f.investigator.ticket.origin.triggerId })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ verification: { targets: 1, checked: 0 }, publication: { publishable: false }, expert: { confirmed: false } })
    const verifier = await f.start(f.candidateEvent, 'verifier')
    const verification = await verifier.run('tacit_verify', { ...f.verifyInput, verdict: 'insufficient', citations: [], checks: [] }) as DomainRevision
    await verifier.run('tacit_report', { state: 'ready', summary: '核验结束，证据不足' })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ verification: { verdict: 'insufficient' }, publication: { publishable: false } })
    const current = { caseId: 'case', candidateRevisionId: f.candidate.id, expectedDigest: f.candidate.digest, actor: '工艺负责人', reason: '依据实际业务审阅' }
    f.commands.review({ ...current, key: 'confirm', decision: 'confirm' })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ expert: { confirmed: true }, publication: { publishable: false } })
    f.commands.review({ ...current, key: 'withdraw', decision: 'needs_evidence' })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ expert: { confirmed: false, confirmationRecorded: true, decision: 'needs_evidence', reviewCount: 2 } })
    // The follow-up cannot discard the original source or invent another business matter.
    const event = f.eventFor(verification, 'verification.submitted')
    await expect(f.start(event, 'investigator', { sourceIds: ['other'] })).rejects.toThrow(/cannot drop/)
    const follow = await f.start(event, 'investigator', { sourceIds: ['source', 'other'] })
    expect(follow.scope).toEqual({ matterId: 'feeding', sourceIds: ['other', 'source'] })
  } finally { f.close() }
})

test('old source snapshots and invalidated proposals cannot report ready, be silently reused or enter verification', async () => {
  const f = await fixture()
  try {
    invalidateDependents(f.repository, 'case', [f.candidate.id], f.source.id, '结论存在新反证')
    await expect(f.investigator.run('tacit_report', { state: 'ready', summary: '忽略反证' })).rejects.toThrow(/Submit the assigned/)
    const before = f.repository.revisions('case').length
    await expect(f.investigator.run('tacit_propose', { ...f.propose, key: 'repeat', expectedRevision: 1 })).rejects.toThrow(/Unchanged proposal/)
    expect(f.repository.revisions('case').filter(r => !r.objectId.startsWith('proposal-checkpoint-'))).toHaveLength(before)
    await expect(f.start(f.candidateEvent, 'verifier')).rejects.toThrow(/stale/)
    f.material('source', '更正：投料还需要质量审批')
    await expect(f.investigator.run('tacit_report', { state: 'ready', summary: '旧快照完成' })).rejects.toThrow(/snapshot changed/)
    await f.investigator.run('tacit_report', { state: 'waiting', summary: '等待包含最新来源的新任务' })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ needsRevalidation: true, publication: { publishable: false } })
  } finally { f.close() }
})

test('a saved investigator submission can report completion after another task advances the same candidate', async () => {
  const f = await fixture()
  try {
    const replacement = f.repository.write({ key: 'parallel-submission', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate',
      expectedRevision: f.candidate.revision, inputSnapshot: f.candidate.inputSnapshot, actor: 'another-worker', origin: 'agent',
      value: { ...f.candidate.value as object, output: { ...f.propose.output, limitations: ['另一项独立工作的结果'] } } })
    expect(replacement.revision).toBe(f.candidate.revision + 1)
    await f.investigator.run('tacit_report', { state: 'ready', summary: '原调查候选已提交' })
    expect(f.store.tickets.get(f.investigator.ticket.id)?.ended?.outcome).toBe('completed')
    expect(f.repository.latest('case', f.candidate.objectId)?.id).toBe(replacement.id)
    await expect(f.start(f.candidateEvent, 'verifier')).rejects.toThrow(/superseded/)
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ publication: { publishable: false } })
  } finally { f.close() }
})

test('a changed in-scope source hands off only the same revalidation target and exposes the old draft as read-only', async () => {
  const f = await fixture(true)
  try {
    const target = f.candidate
    invalidateDependents(f.repository, 'case', [target.id], f.source.id, '原文有新变更')
    const request = f.commands.requestWorkTask({ key: 'exact-review', caseId: 'case',
      expectedRevision: f.repository.latest('case', 'case')!.revision, actor: 'human',
      purpose: 'build_work_graph', revalidationRevisionId: target.id, note: '' })
    const old = await f.start(f.eventFor(request, 'investigation.requested'), 'investigator')
    f.material('source', '投料需工艺单，并由质量员确认')
    f.material('unrelated-arrival', '另一条刚到的业务消息')
    const current = f.repository.latest('case', 'case')!
    const parent = f.repository.mandate((current.value as { mandateId: string }).mandateId)!
    const expanded = f.repository.authorize({ ...parent, id: 'case-with-unrelated-arrival', parentId: undefined, sourceIds: [...parent.sourceIds, 'unrelated-arrival'] })
    f.repository.write({ key: 'save-unrelated-arrival', caseId: 'case', objectId: 'case', kind: 'case',
      expectedRevision: current.revision, inputSnapshot: current.inputSnapshot, actor: 'human', origin: 'user',
      value: { ...current.value as object, mandateId: expanded.id } })
    await expect(old.run('tacit_propose', { ...f.propose, key: 'stale-review', expectedRevision: target.revision })).rejects.toThrow(/Material snapshot changed/)
    await old.run('tacit_report', { state: 'waiting', summary: '材料快照发生变化' })
    const plan = blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case').find(p => p.ticketId === old.ticket.id)!
    expect(plan.scopeChange).toMatchObject({ revalidationRevisionId: target.id, sourceIds: ['source'] })
    const input = { key: 'handoff-exact-review', caseId: 'case', ticketId: old.ticket.id, expectedDigest: plan.expectedDigest, actor: 'human' }
    const receipt = continueBlockedTask(f.runtime, f.repository, f.ledger, input)
    expect(continueBlockedTask(f.runtime, f.repository, f.ledger, input)).toEqual(receipt)
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, { ...input, key: 'repeat-handoff' })).toThrow(/已变化/)
    const replacement = f.repository.revision((receipt.value as { requestRevisionId: string }).requestRevisionId)!
    const worker = await f.start(f.eventFor(replacement, 'investigation.requested'), 'investigator')
    expect(worker.scope).toMatchObject({ revalidationRevisionId: target.id, sourceIds: ['source'] })
    const status = await worker.run('tacit_proposal', {})
    expect(status).toMatchObject({ historicalDraft: true, canCommit: false })
    const draft = await worker.run('tacit_proposal', { action: 'read', path: '/output/matters/0/understanding' })
    expect(draft).toMatchObject({ draft: { text: '"按工艺单投料"' }, historicalDraft: true })
    await expect(worker.run('tacit_propose', { ...f.propose, key: 'remaining-review', expectedRevision: target.revision })).rejects.toThrow(/Read each/)
    f.material('other', '无关来源的更新')
    await worker.read()
    const revised = await worker.run('tacit_propose', { ...f.propose, key: 'current-review', expectedRevision: target.revision }) as DomainRevision
    expect(revised).toMatchObject({ revision: target.revision + 1, value: { revalidationRevisionId: target.id } })
    await worker.run('tacit_report', { state: 'ready', summary: '当前材料复核草稿已提交' })
    const verifier = await f.start(f.eventFor(revised, 'candidate.submitted'), 'verifier')
    const verify = { ...f.verifyInput, candidateRevisionId: revised.id }
    await expect(verifier.run('tacit_verify', verify)).rejects.toThrow(/Read each/)
    await verifier.read()
    await verifier.run('tacit_verify', verify)
    await verifier.run('tacit_report', { state: 'ready', summary: '独立核验已提交' })
    expect(caseOutcomes(f.repository, 'case').items[0]).toMatchObject({ verification: { verdict: 'supported', independent: true } })
  } finally { f.close() }
})

test('a newer verification or candidate prevents replay of old handoffs and obsolete tasks cannot report ready', async () => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier')
    await verifier.read()
    const old = await verifier.run('tacit_verify', { ...f.verifyInput, verdict: 'insufficient', citations: [], checks: [] }) as DomainRevision
    await verifier.run('tacit_verify', { ...f.verifyInput, key: 'supported' })
    await expect(f.start(f.eventFor(old, 'verification.submitted'), 'investigator')).rejects.toThrow(/Verification handoff is superseded/)
    f.material('source', '已修订工艺单')
    await expect(verifier.run('tacit_verify', { ...f.verifyInput, key: 'late' })).rejects.toThrow(/stale/)
    f.repository.write({ key: 'new-candidate', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: materialSnapshot(f.repository, 'case', ['source']), actor: 'new-investigator', origin: 'agent', value: { ...(f.candidate.value as object), extraContext: '新修订' } })
    await expect(f.main('tacit_route', { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '重放', reason: '旧事件' })).rejects.toThrow(/superseded/)
    const summary = caseOutcomes(f.repository, 'case')
    expect(summary.items).toHaveLength(1)
    expect(summary.items[0]!.verification.revisionId).toBeUndefined()
    expect(summary.items[0]!.expert.confirmed).toBe(false)
  } finally { f.close() }
})

test.each(['matter', 'sources', 'snapshot'])('recovered verifier bindings with mismatched %s cannot submit a verdict', async field => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier'); await verifier.read()
    const assignment = verifier.ticket.assignments.at(-1)!, binding = f.repository.binding(verifier.ticket.id, assignment.id)!
    // Simulate a binding persisted by an older host, without changing actual Engine ownership.
    const altered = { ...binding, ...(field === 'matter' ? { matterId: f.candidate.objectId } : field === 'sources' ? { sourceIds: ['source', 'other'] } : { inputSnapshot: 'old' }) }
    f.store.db.prepare('UPDATE tacit_task_binding SET value=? WHERE ticket_id=? AND assignment_id=?').run(JSON.stringify(altered), verifier.ticket.id, assignment.id)
    await expect(verifier.run('tacit_verify', f.verifyInput)).rejects.toThrow(/independent Session with the original/)
    expect(caseOutcomes(f.repository, 'case').items[0]!.verification.revisionId).toBeUndefined()
  } finally { f.close() }
})

test('candidate replacement with unchanged source bytes prevents an old verifier from reporting ready', async () => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier'); await verifier.read()
    await verifier.run('tacit_verify', f.verifyInput)
    f.repository.write({ key: 'replace', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: f.candidate.inputSnapshot, actor: 'new-worker', origin: 'agent', value: { ...(f.candidate.value as object), changedUnderstanding: '业务解释已更正' } })
    await expect(verifier.run('tacit_report', { state: 'ready', summary: '旧核验完成' })).rejects.toThrow(/Assigned candidate has changed/)
    await verifier.run('tacit_report', { state: 'waiting', summary: '候选已替换，等待新修订核验' })
  } finally { f.close() }
})

test('publication cannot reuse a verifier record from a different input snapshot', async () => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier'); await verifier.read()
    const valid = await verifier.run('tacit_verify', f.verifyInput) as DomainRevision
    f.repository.write({ key: 'legacy-mismatch', caseId: 'case', objectId: valid.objectId, kind: 'verification', expectedRevision: 1,
      inputSnapshot: 'different-snapshot', actor: verifier.sessionId, origin: 'legacy', value: valid.value })
    await expect(f.main('tacit_publish', { key: 'publish', caseId: 'case', candidateRevisionId: f.candidate.id, expectedRevision: 0 })).rejects.toThrow(/different input snapshot/)
    expect(caseOutcomes(f.repository, 'case').items[0]!.publication.publishable).toBe(false)
  } finally { f.close() }
})

test('publication records a conversation handoff before the coordinator makes another model call', async () => {
  const f = await fixture(true)
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier'); await verifier.read()
    await verifier.run('tacit_verify', f.verifyInput)
    const command = { key: 'publish-with-handoff', caseId: 'case', candidateRevisionId: f.candidate.id, expectedRevision: 0 }
    const published = await f.main('tacit_publish', command) as DomainRevision
    await expect(f.main('tacit_publish', command)).resolves.toEqual(published)
    const handoffs = f.repository.revisions('case').filter(item => item.kind === 'delegation_message'
      && (item.value as { action?: string }).action === 'publication')
    expect(handoffs).toHaveLength(1)
    expect(handoffs[0]!.value).toMatchObject({ role: 'assistant', resultRevisionId: published.id,
      text: expect.stringContaining('投料') })
    expect(f.ledger.calls('case')).toHaveLength(0)
    const mandateId = currentDelegation(f.repository, 'case')!.value.mandateId
    const budgetId = f.repository.mandate(mandateId)!.budgetId
    const attribution = { callId: 'after-delivery', caseId: 'case', sessionId: 'main', budgetId }
    f.ledger.reserve(attribution, 10, 5)
    f.ledger.dispatch(attribution.callId, 'fixture', 'fixture')
    f.ledger.unknown(attribution.callId, { reason: 'response stream interrupted' })
    const workCase = new DomainWorkspace(f.runtime, f.repository, f.ledger).workCase('workspace', 'case')!
    expect(delegationConversation(f.repository, 'case', 'csrf', workCase)).toContain('已完成独立核验并发布本轮成果。')
    expect(f.ledger.call(attribution.callId)).toMatchObject({ state: 'unknown' })
    expect(f.ledger.call(attribution.callId)!.retryAuthorization).toBeUndefined()
  } finally { f.close() }
})

test('an independent verifier records an uncovered prerequisite before a corrected decision guide can pass', async () => {
  const f = await fixture()
  try {
    const citations = f.verifyInput.citations
    const output = structuredClone(f.propose.output)
    output.knowledge.push({ key: 'feeding-guide', title: '怎样确定可以投料', statement: '核对工艺单后才可判断能否投料。',
      kind: 'requirement', scope: { process: '投料', product: '', stage: '', node: '', batch: '', sopVersion: '' }, citations,
      counterEvidence: [], uncertainty: '实际工艺单以本轮记录为准。', relation: 'new', relatedKey: '', verification: 'candidate',
      discovery: { schema: 'deeptacit.knowledge-discovery.v1', method: 'material_explicit', rationale: '原文将工艺单列为准备条件。',
        premises: [{ id: 'requirement', statement: '投料需工艺单。', citations }], alternatives: [], counterexamples: [],
        search: [{ query: '投料', outcome: '找到工艺单要求。', citations }], boundaries: ['适用于工艺单要求覆盖的投料。'], openQuestions: [],
        application: { question: '我现在能投料吗？', branches: [
          { id: 'ready', kind: 'normal', when: '已有工艺单且已核对', decision: '可按工艺单操作', next: '按工艺单投料', citations },
          { id: 'missing', kind: 'missing_input', when: '工艺单缺失', decision: '待补输入', next: '取得工艺单', citations },
        ] } } })
    const submit = async (expectedRevision: number) => {
      const candidate = await f.investigator.run('tacit_propose', { ...f.propose, key: 'guide-' + expectedRevision, expectedRevision, output }) as DomainRevision
      const verifier = await f.start(f.eventFor(candidate, 'candidate.submitted'), 'verifier'); await verifier.read()
      return { candidate, submitReview: (verdict: 'supported' | 'insufficient', applicationCoverage?: object) => verifier.run('tacit_verify', {
        ...f.verifyInput, key: 'guide-review-' + expectedRevision + '-' + verdict, candidateRevisionId: candidate.id, verdict,
        checks: [...f.verifyInput.checks, { group: 'knowledge', key: 'feeding-guide', verdict, reasoning: '独立核对工艺单要求和操作场景。', citations,
          reasoningAssessment: { schema: 'deeptacit.reasoning-assessment.v1', evidenceBasis: 'business_material', scopeRationale: '限本轮投料。',
            premiseChecks: [{ id: 'requirement', verdict: 'supported', rationale: '已核读工艺单要求。', citations }], alternativeChecks: [], counterexampleChecks: [],
            caseComparisons: [{ description: '原文要求工艺单。', outcome: 'supports', citations }], counterexampleSearch: [{ query: '投料', result: '发现工艺单要求。', citations }],
            applicationChecks: output.knowledge[0]!.discovery!.application!.branches.map(branch => ({ id: branch.id, verdict: 'supported', rationale: '与工艺单要求一致。', citations })),
            ...(applicationCoverage ? { applicationCoverage } : {}) } }] }) }
    }
    const first = await submit(1)
    await expect(first.submitReview('supported')).rejects.toThrow(/coverage/)
    const pending = { scenario: '已取得工艺单，尚未核对。', nextAction: '执行工艺单核对并按结果判断。', citations }
    await expect(first.submitReview('supported', { ...pending, verdict: 'missing' })).rejects.toThrow(/coverage/)
    await expect(first.submitReview('insufficient', { ...pending, verdict: 'missing' })).resolves.toMatchObject({ value: { verdict: 'insufficient' } })
    expect(caseOutcomes(f.repository, 'case').items.find(item => item.candidateRevisionId === first.candidate.id)?.publication.publishable).toBe(false)
    output.knowledge[0]!.discovery!.application!.branches.push({ id: 'check', kind: 'normal', when: '工艺单已取得但尚未核对',
      decision: '先核对，等待结果后再判断能否投料', next: pending.nextAction, citations })
    const corrected = await submit(2)
    await expect(corrected.submitReview('supported', { ...pending, verdict: 'covered', pendingBranchId: 'ready', completedBranchId: 'ready' })).rejects.toThrow(/coverage/)
    await expect(corrected.submitReview('supported', { ...pending, verdict: 'covered', pendingBranchId: 'check', completedBranchId: 'ready' })).resolves.toMatchObject({ value: { verdict: 'supported' } })
    expect(caseOutcomes(f.repository, 'case').items.find(item => item.candidateRevisionId === corrected.candidate.id)?.publication.publishable).toBe(true)
  } finally { f.close() }
})

test('outcome projection is read-only and version-stable; evidence changes retain publication and confirmation history', async () => {
  const f = await fixture()
  try {
    const verifier = await f.start(f.candidateEvent, 'verifier'); await verifier.read()
    await verifier.run('tacit_verify', f.verifyInput)
    await f.main('tacit_publish', { key: 'publish', caseId: 'case', candidateRevisionId: f.candidate.id, expectedRevision: 0 })
    f.commands.review({ key: 'confirm', caseId: 'case', candidateRevisionId: f.candidate.id, expectedDigest: f.candidate.digest, actor: 'expert', decision: 'confirm', reason: '核对原件' })
    const original = caseOutcomes(f.repository, 'case'), rows = f.repository.revisions('case').length
    expect(original.items[0]).toMatchObject({ publication: { current: true }, expert: { confirmed: true } })
    invalidateDependents(f.repository, 'case', [f.source.id], f.candidate.id, '工艺原件更正')
    const changed = caseOutcomes(f.repository, 'case')
    expect(changed.digest).not.toBe(original.digest)
    expect(changed.items[0]).toMatchObject({ needsRevalidation: true, publication: { current: false }, expert: { confirmed: false, confirmationRecorded: true } })
    expect(changed.items[0]!.publication.revisionId).toBe(original.items[0]!.publication.revisionId)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    const count = f.store.db.prepare('SELECT total_changes() n').get()!.n
    expect(caseOutcomes(f.repository, 'case')).toEqual(changed)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(count)
    expect(f.repository.revisions('case')).toHaveLength(rows)
    expect(JSON.stringify(changed)).not.toContain('private-original')
  } finally { f.close() }
})


test('large handoffs stay bounded and paged candidate data reconstructs its exact immutable revision', async () => {
  const f = await fixture()
  try {
    const large = f.repository.write({ key: 'large', caseId: 'case', objectId: 'large', kind: 'candidate', expectedRevision: 0,
      inputSnapshot: f.candidate.inputSnapshot, actor: f.investigator.sessionId, origin: 'agent',
      value: { ...(f.candidate.value as object), padding: '"\\业务'.repeat(15000) },
      event: { kind: 'candidate.submitted', mandateId: 'mandate', source: 'agent', actor: f.investigator.sessionId, summary: '大候选' } })
    const event = f.eventFor(large, 'candidate.submitted')
    const summary = await f.main('tacit_event', { eventId: event.id }) as any
    expect(JSON.stringify(summary).length).toBeLessThan(12000)
    expect(summary.revision.value).toBeUndefined()
    expect(summary.subject).toMatchObject({ matterId: 'feeding', sourceIds: ['source'] })
    const verifier = await f.start(event, 'verifier')
    const candidate = await verifier.run('tacit_candidate', {}) as any
    expect(candidate).toMatchObject({ id: large.id, valueOmitted: true, checkTargetCount: 1 })
    const claims = await verifier.run('tacit_candidate', { view: 'claims' }) as { text: string; nextOffset: number | null }
    expect(claims.nextOffset).toBeNull()
    expect(JSON.parse(claims.text)).toEqual(f.propose.output)
    let offset: number | null = 0, serialized = ''
    while (offset !== null) {
      const page = await verifier.run('tacit_candidate', { view: 'revision', offset, limit: 8000 }) as any
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(12000)
      expect(page.offset).toBe(offset)
      serialized += page.text; offset = page.nextOffset
    }
    expect(JSON.parse(serialized)).toEqual(large)
    await expect(verifier.run('tacit_verify', { ...f.verifyInput, candidateRevisionId: large.id })).rejects.toThrow(/Read each/)
    const page = await f.main('tacit_event', { eventId: event.id, view: 'revision' }) as any
    expect(page.nextOffset).not.toBeNull()
  } finally { f.close() }
})


test('maximal authorization and event summaries cannot clip routing identifiers or expand inherited scope', async () => {
  const f = await fixture()
  try {
    f.repository.authorize({ id: 'large-mandate', caseId: 'case', objective: '目标'.repeat(4000),
      sourceIds: Array.from({ length: 30 }, (_, index) => String(index).padEnd(200, 's')), operations: ['read', 'propose', 'verify'], budgetId: 'b', actor: 'human', active: true })
    const revision = f.repository.write({ key: 'large-event', caseId: 'case', objectId: 'large-event', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'scope', actor: 'human', origin: 'user', value: { objective: 'large' },
      event: { kind: 'investigation.requested', mandateId: 'large-mandate', source: 'user', actor: 'human', summary: '事件'.repeat(1000) } })
    const event = f.eventFor(revision, 'investigation.requested')
    const summary = await f.main('tacit_event', { eventId: event.id }) as any
    expect(JSON.stringify(summary).length).toBeLessThanOrEqual(12000)
    expect(summary.event.id).toBe(event.id)
    expect(summary.mandate).toMatchObject({ id: 'large-mandate', sourceCount: 30, sourceIdsOmitted: true })
    expect(summary.retrieval.arguments.eventId).toBe(event.id)
  } finally { f.close() }
})

test('bare continuation adopts preserved same-goal candidates through Engine, once, with independent reads and unchanged history', async () => {
  const f = await fixture(true)
  try {
    const candidateBefore = JSON.stringify(f.repository.revision(f.candidate.id)), boundary = delegationGoal(f.repository, 'case')!.revision.id
    const msg = f.commands.delegate({ key: 'continue', caseId: 'case', expectedRevision: 2, actor: 'human', message: '继续' })
    const current = currentDelegation(f.repository, 'case')!
    expect(delegationGoal(f.repository, 'case')!.revision.id).toBe(boundary)
    const context = await f.main('tacit_delegation', { eventId: f.candidateEvent.id, view: 'details' }) as { text: string }
    expect(context.text).toContain(f.eventFor(msg, 'delegation.submitted').id)
    const verifier = await f.start(f.candidateEvent, 'verifier')
    expect(verifier.scope).toEqual({ matterId: 'feeding', sourceIds: ['source'] })
    expect(verifier.sessionId).not.toBe(f.investigator.sessionId)
    const duplicate = await f.main('tacit_route', { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '同一候选' }) as { ticketId: string }
    expect(duplicate.ticketId).toBe(verifier.ticket.id)
    await expect(verifier.run('tacit_verify', f.verifyInput)).rejects.toThrow(/Read each/)
    await verifier.read()
    const checked = await verifier.run('tacit_verify', f.verifyInput) as DomainRevision
    expect((checked.value as { candidateRevisionId: string }).candidateRevisionId).toBe(f.candidate.id)
    expect(JSON.stringify(f.repository.revision(f.candidate.id))).toBe(candidateBefore)
    const receipts = f.repository.revisions('case').filter(r => (r.value as { routing?: { delegationRevisionId: string } }).routing?.delegationRevisionId === current.revision.id)
    expect(receipts).toHaveLength(1)
    expect(delegationRoutingBlockers(f.repository, 'case')).toEqual([])
  } finally { f.close() }
})

test('real goal correction followed by continuation cannot adopt unrelated earlier candidates and shows an actionable blockage', async () => {
  const f = await fixture(true)
  try {
    f.commands.delegate({ key: 'new-goal', caseId: 'case', expectedRevision: 2, actor: 'human', message: '只调查销售退款 Skill，不再处理生产投料' })
    f.commands.delegate({ key: 'continue', caseId: 'case', expectedRevision: 3, actor: 'human', message: '继续' })
    const route = { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '旧候选' }
    for (let i = 0; i < 2; i++) await expect(f.main('tacit_route', route)).rejects.toThrow('委托已更新')
    expect(delegationRoutingBlockers(f.repository, 'case')).toHaveLength(1)
    expect(delegationRoutingBlockers(f.repository, 'case')[0]).toMatchObject({ code: 'delegation_changed', status: 'blocked' })
    // End only the synthetic investigator so the idle-blocked projection is observable.
    await f.investigator.run('tacit_report', { state: 'ready', summary: '合成候选已保存' })
    const state = workbenchState(f.runtime, f.repository, f.ledger, 'case', true), status = workbenchStatus(state, 'case')
    expect(status).toMatchObject({ title: '任务衔接受阻，尚未完成', tone: 'warning', canContinue: true })
    const current = { id: 'case', revision: 4 } as never
    const section = delegationContinuationSection(state, current, 'fixture-csrf')
    expect(section).toContain('继续已保存任务'); expect(section).toContain('/tacit/delegation/continue')
    expect(f.repository.revisions('case').filter(r => r.kind === 'verification')).toHaveLength(0)
  } finally { f.close() }
})

test('continuation retains snapshot, supersession, original and current source revocation checks', async () => {
  for (const change of ['snapshot', 'original-grant', 'current-grant', 'narrow-current-sources', 'pause'] as const) {
    const f = await fixture(true)
    try {
      f.commands.delegate({ key: 'continue', caseId: 'case', expectedRevision: 2, actor: 'human', message: '继续任务' })
      const current = currentDelegation(f.repository, 'case')!
      if (change === 'snapshot') f.material('source', '本轮更正后的工艺单')
      if (change === 'original-grant') f.repository.revoke(f.candidateEvent.mandateId)
      if (change === 'current-grant') f.repository.revoke(current.value.mandateId)
      if (change === 'narrow-current-sources') {
        const prior = f.repository.latest('case', 'case')!
        f.repository.authorize({ ...f.repository.mandate(current.value.mandateId)!, id: 'narrowed', sourceIds: ['other'] })
        f.repository.write({ key: 'narrow-sources', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: prior.revision,
          inputSnapshot: prior.inputSnapshot, origin: 'user', actor: 'human', value: { ...(prior.value as object), mandateId: 'narrowed' } })
      }
      if (change === 'pause') f.commands.delegationState({ key: 'pause', caseId: 'case', expectedRevision: current.revision.revision, state: 'paused', actor: 'human' })
      await expect(f.main('tacit_route', { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '保留检查' })).rejects.toThrow(/stale|revoked|有效|authorization|暂停/)
      expect(f.repository.projections('case').filter(p => f.repository.binding(p.ticketId, p.assignmentId!)?.role === 'verifier')).toHaveLength(0)
    } finally { f.close() }
  }
})

test('delivery excludes prior-goal Skills even when their late independent checks complete in the current goal', async () => {
  const f = await fixture(true)
  try {
    const old = f.repository.write({ key: 'old-skill', caseId: 'case', objectId: 'ic-skill', kind: 'skill_candidate', expectedRevision: 0,
      actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { bundleDigest: 'fixture-bundle' } })
    f.commands.delegate({ key: 'power-goal', caseId: 'case', expectedRevision: 2, actor: 'human', message: '梳理电源模块生产规则，生成 Skill' })
    f.commands.delegate({ key: 'continue', caseId: 'case', expectedRevision: 3, actor: 'human', message: '继续' })
    f.repository.write({ key: 'late-ic-check', caseId: 'case', objectId: 'old-check', kind: 'skill_check', expectedRevision: 0,
      actor: 'synthetic-checker', origin: 'agent', inputSnapshot: 'fixture', value: { candidateRevisionId: old.id, bundleDigest: 'fixture-bundle', status: 'needs_evidence' } })
    expect(delegationDelivery(f.repository, 'case')).toMatchObject({ requestedSkill: true, candidateCount: 0, needsEvidenceCount: 0, stage: 'discovery', pending: true })
    expect(skillResultCards(f.repository, 'case')).toMatch(/^<details class="dt-historical-skills"><summary>此前目标的 Skill · 1/)
  } finally { f.close() }
})

test('product continuation is CAS/idempotent and never authorizes unknown fees or interrupts active work', async () => {
  const f = await fixture(true)
  try {
    const input = { key: 'product-continue', caseId: 'case', expectedRevision: 2, actor: 'human' }
    expect(() => continueDelegation(f.runtime, f.repository, f.ledger, f.commands, input)).toThrow('工作状态已变化')
    await f.investigator.run('tacit_report', { state: 'ready', summary: '合成候选已保存' })
    // One delegated budget is sufficient to exercise the existing reservation protection.
    const budget = f.ledger.forCase('case')[0]!
    const attribution = { callId: 'fixture-unknown', caseId: 'case', budgetId: budget.id, sessionId: 'main' }
    Object.assign(f.runtime, { masterId: 'main' })
    f.ledger.reserve(attribution, 10, 5); f.ledger.dispatch(attribution.callId, 'synthetic', 'fixture'); f.ledger.unknown(attribution.callId)
    expect(() => continueDelegation(f.runtime, f.repository, f.ledger, f.commands, input)).toThrow('未知调用')
    expect(f.ledger.call(attribution.callId)?.retryAuthorization).toBeUndefined()
    f.ledger.authorizeUnknownRetry(attribution.callId, 'human', 'Synthetic fixture explicit recovery')
    const receipt = continueDelegation(f.runtime, f.repository, f.ledger, f.commands, input)
    expect(continueDelegation(f.runtime, f.repository, f.ledger, f.commands, input)).toEqual(receipt)
    expect(() => continueDelegation(f.runtime, f.repository, f.ledger, f.commands, { ...input, key: 'second-tab' })).toThrow(/版本已变化/)
  } finally { f.close() }
})

test.each(['blocked', 'waiting'] as const)('new authorized sources resume a %s investigation through one current-scope handoff', async state => {
  const f = await fixture(true)
  try {
    await f.investigator.run('tacit_report', { state, summary: '原任务尚未绑定新增群来源' })
    const ticket = f.store.tickets.get(f.investigator.ticket.id)!, assignment = ticket.assignments.at(-1)!
    const original = f.repository.binding(ticket.id, assignment.id)!
    const eventId = f.investigator.ticket.origin.triggerId
    const input = { eventId, action: 'recover', ticketId: ticket.id, repair: 'source_scope' }
    const actions = async () => (await f.main('tacit_delegation', { eventId }) as { nextActions: { tool: string; arguments: unknown }[] }).nextActions
    const scopeAction = { tool: 'tacit_task_recovery', arguments: input }
    expect(await actions()).not.toContainEqual(expect.objectContaining(scopeAction))
    f.material('new-group', '群内真实补充')
    f.repository.authorize({ ...f.repository.mandate('mandate')!, id: 'new-scope', sourceIds: ['source', 'other', 'new-group'] })
    const current = f.repository.latest('case', 'case')!
    f.repository.write({ key: 'new-scope-case', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: current.revision,
      inputSnapshot: materialSnapshot(f.repository, 'case'), actor: 'human', origin: 'user', value: { ...current.value as object, mandateId: 'new-scope' } })
    const inspect = await f.main('tacit_task_recovery', { eventId, action: 'inspect' }) as any
    expect(inspect.plans.find((p: any) => p.repair === 'source_scope')).toMatchObject({ ticketId: ticket.id, scopeChange: { addedSourceCount: 1, sourceIds: ['new-group', 'source'] } })
    const ready = await actions()
    expect(ready[0]).toMatchObject({ tool: 'tacit_route', arguments: { triggerId: f.candidateEvent.id, role: 'verifier' } })
    expect(ready).toContainEqual(expect.objectContaining(scopeAction))
    const receipt = await f.main('tacit_task_recovery', input) as DomainRevision
    expect(f.repository.binding(ticket.id, assignment.id)).toEqual(original)
    expect(f.repository.revision(f.candidate.id)).toEqual(f.candidate)
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case')).toEqual([])
    await expect(f.main('tacit_task_recovery', input)).rejects.toThrow('没有新的可执行修复')
    const request = f.repository.revision((receipt.value as { requestRevisionId: string }).requestRevisionId)!
    const requested = f.eventFor(request, 'investigation.requested')
    const pending = await actions()
    expect(pending).not.toContainEqual(expect.objectContaining(scopeAction))
    expect(pending).toContainEqual(expect.objectContaining({ tool: 'tacit_route', arguments: expect.objectContaining({ triggerId: requested.id, role: 'investigator' }) }))
    const worker = await f.start(requested, 'investigator')
    expect(worker.scope.sourceIds).toEqual(['new-group', 'source'])
    expect(worker.scope.matterId).toBe(original.matterId)
    const read = await worker.run('tacit_read', { sourceId: 'new-group', regionId: 'r' }) as any
    expect(JSON.stringify(read)).toContain('群内真实补充')
    expect(workbenchState(f.runtime, f.repository, f.ledger, 'case', true).activities?.some(a => a.ticketId === ticket.id)).toBe(false)
  } finally { f.close() }
})

test('a bare continuation still routes every unread material update in its goal and deduplicates superseded updates', async () => {
  const f = await fixture(true)
  try {
    const add = (sourceId: string, content: string) => {
      f.material(sourceId, content)
      const current = f.repository.latest('case', 'case')!
      const previous = f.repository.mandate((current.value as { mandateId: string }).mandateId)!
      const grant = f.repository.authorize({ ...previous, id: 'material-intake-' + current.revision, sourceIds: [...new Set([...previous.sourceIds, sourceId])] })
      const intake = f.repository.write({ key: grant.id, caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: current.revision,
        inputSnapshot: materialSnapshot(f.repository, 'case'), actor: 'source', origin: 'agent',
        value: { ...current.value as object, mandateId: grant.id, changedSourceIds: [sourceId] },
        event: { kind: 'material.changed', mandateId: grant.id, source: 'material', actor: 'source', summary: '新收飞书正文' } })
      return f.eventFor(intake, 'material.changed')
    }
    const older = add('group-a', '第一条消息的初版')
    const other = add('group-b', '第二条消息的原文')
    const latest = add('group-a', '第一条消息的修订正文')
    const continued = f.commands.delegate({ key: 'user-continues', caseId: 'case', expectedRevision: f.repository.latest('case', 'case')!.revision,
      actor: 'human', message: '继续' })
    const eventId = f.eventFor(continued, 'delegation.submitted').id
    const next = async () => (await f.main('tacit_delegation', { eventId }) as { nextActions: { arguments: { sourceIds?: string[]; triggerId: string } }[] }).nextActions
    expect((await next()).filter(item => item.arguments.sourceIds).map(item => [item.arguments.triggerId, item.arguments.sourceIds]))
      .toEqual([[latest.id, ['group-a']], [other.id, ['group-b']]])
    const worker = await f.start(latest, 'investigator', { sourceIds: ['group-a'] })
    expect(worker.scope.sourceIds).toEqual(['group-a'])
    expect(JSON.stringify(await worker.run('tacit_read', { sourceId: 'group-a', regionId: 'r' }))).toContain('第一条消息的修订正文')
    const remaining = (await next()).map(item => item.arguments.triggerId)
    expect(remaining).toContain(other.id)
    expect(remaining).not.toContain(latest.id)
    expect(remaining).not.toContain(older.id)
  } finally { f.close() }
})

test.each(['parser metadata only', 'changed evidence'])('a prior stale verification stays retryable only when the exact evidence is current (%s)', async kind => {
  const f = await fixture(true)
  try {
    const triggerId = f.candidateEvent.id
    expect(() => withDelegationRoute(f.repository, { triggerId, decision: 'accept', role: 'verifier' }, () => {
      throw new Error('Candidate handoff is stale; investigate current evidence before verification')
    })).toThrow('Candidate handoff is stale')
    if (kind === 'changed evidence') f.material('source', '更正后的工艺材料')
    else f.repository.write({ key: 'parser-only', caseId: 'case', objectId: f.source.objectId, kind: 'material',
      expectedRevision: f.source.revision, inputSnapshot: f.source.inputSnapshot, actor: 'human', origin: 'user',
      value: { ...f.source.value as Material, parserVersion: 6 } })
    const eventId = f.investigator.ticket.origin.triggerId
    const actions = await f.main('tacit_delegation', { eventId }) as { nextActions: { arguments: { triggerId?: string } }[]; blockedWork: unknown[] }
    expect(actions.nextActions.some(item => item.arguments.triggerId === triggerId)).toBe(kind === 'parser metadata only')
    if (kind === 'changed evidence') {
      expect(actions.blockedWork).toContainEqual(expect.objectContaining({ triggerId, code: 'stale_input' }))
      return
    }
    const verifier = await f.start(f.candidateEvent, 'verifier')
    expect(verifier.sessionId).not.toBe(f.investigator.sessionId)
    await verifier.read()
    const check = await verifier.run('tacit_verify', f.verifyInput) as DomainRevision
    expect(check.value).toMatchObject({ candidateRevisionId: f.candidate.id, verdict: 'supported' })
  } finally { f.close() }
})

test('the coordinator can create an exact revalidation binding through DT tools without reading or rewriting the target', async () => {
  const f = await fixture(true)
  try {
    const target = f.repository.write({ key: 'original-knowledge', caseId: 'case', objectId: 'original-knowledge', kind: 'knowledge', expectedRevision: 0,
      inputSnapshot: f.candidate.inputSnapshot, actor: f.investigator.sessionId, origin: 'agent', value: { key: 'original-knowledge', title: '待复核原知识', scope: {}, citations: [] } })
    f.repository.write({ key: 'original-owner-with-knowledge', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: f.candidate.inputSnapshot, actor: f.investigator.sessionId, origin: 'agent', value: { ...f.candidate.value as object, componentRevisionIds: [target.id] } })
    const cause = f.material('source', '投料需新版工艺单')
    invalidateDependents(f.repository, 'case', [target.id], cause.id, '真实来源更正')
    const eventId = f.investigator.ticket.origin.triggerId
    await f.investigator.run('tacit_report', { state: 'waiting', summary: '本任务缺少确切复核绑定：' + target.id })
    const actions = await f.main('tacit_delegation', { eventId }) as any
    expect(actions.nextActions).toContainEqual(expect.objectContaining({ tool: 'tacit_advance', arguments: expect.objectContaining({ action: 'revalidate', targetRevisionId: target.id }) }))
    const input = { eventId, action: 'revalidate', targetRevisionId: target.id, message: '定向复核原对象' }
    const result = await f.main('tacit_advance', input) as { result: DomainRevision }
    expect(result.result.kind).toBe('case')
    expect((result.result.value as any).workRequest.revalidationRevisionId).toBe(target.id)
    expect(await f.main('tacit_advance', input)).toMatchObject({ replayed: true })
    const worker = await f.start(f.eventFor(result.result, 'investigation.requested'), 'investigator')
    const summary = await worker.run('tacit_revalidation', {}) as any
    expect(summary.targetRevisionId ?? summary.target?.id).toBe(target.id)
    expect(f.repository.revision(f.candidate.id)).toEqual(f.candidate)
    await expect(f.main('tacit_advance', { ...input, targetRevisionId: 'rev-foreign' })).rejects.toThrow(/目标/)

    const citations = [{ sourceId: 'source', regionId: 'r', quote: '投料需新版工艺单' }]
    const receiptInput = { key: 'unchanged', targetRevisionId: target.id, reason: '更正后原结论的适用条件仍成立', citations }
    await expect(worker.run('tacit_revalidation_unchanged', receiptInput)).rejects.toThrow(/Read each cited region/)
    await worker.read()
    const receipt = await worker.run('tacit_revalidation_unchanged', receiptInput) as DomainRevision
    expect(await worker.run('tacit_revalidation_unchanged', receiptInput)).toEqual(receipt)
    expect(f.repository.latest('case', target.objectId)?.id).toBe(target.id)
    expect(f.repository.latest('case', f.candidate.objectId)?.revision).toBe(2)
    await worker.run('tacit_report', { state: 'ready', summary: '已提交无变化复核回执' })
    expect(revalidationItems(f.repository, 'case').find(item => item.revisionId === target.id)?.status).toBe('verifying')
    const verifier = await f.start(f.eventFor(receipt, 'candidate.submitted'), 'verifier')
    expect(await verifier.run('tacit_revalidation', {})).toMatchObject({ unchanged: { targetRevisionId: target.id } })
    const verify = { ...f.verifyInput, key: 'verify-unchanged', candidateRevisionId: receipt.id, citations,
      checks: [{ ...f.verifyInput.checks[0], key: 'unchanged-revalidation', citations }] }
    await expect(verifier.run('tacit_verify', verify)).rejects.toThrow(/Read each cited region/)
    await verifier.read()
    await verifier.run('tacit_verify', verify)
    expect(revalidationItems(f.repository, 'case').some(item => item.revisionId === target.id)).toBe(false)
    expect(caseOutcomes(f.repository, 'case').items.some(item => item.candidateRevisionId === receipt.id)).toBe(false)
    await expect(f.main('tacit_publish', { key: 'publish-receipt', caseId: 'case', expectedRevision: 0, candidateRevisionId: receipt.id })).rejects.toThrow(/no-change review receipt/)
    f.material('source', '再次更正投料规则')
    expect(revalidationItems(f.repository, 'case').some(item => item.revisionId === target.id)).toBe(true)
  } finally { f.close() }
})

test('ordinary business candidates appear in coordinator actions and an accepted pending verifier is not dispatched again', async () => {
  const f = await fixture(true)
  try {
    const eventId = f.investigator.ticket.origin.triggerId
    const initial = await f.main('tacit_delegation', { eventId }) as any
    const next = initial.nextActions.find((a: any) => a.arguments.triggerId === f.candidateEvent.id)
    expect(next).toMatchObject({ tool: 'tacit_route', arguments: { role: 'verifier' } })
    f.engine.receive(domainTrigger(f.candidateEvent))
    const accepted = await f.main(next.tool, next.arguments) as any
    const after = await f.main('tacit_delegation', { eventId }) as any
    expect(after.nextActions.some((a: any) => a.arguments.triggerId === f.candidateEvent.id)).toBe(false)
    expect(after.waitingFor).toContainEqual(expect.objectContaining({ ticketId: accepted.ticketId, state: 'pending' }))
  } finally { f.close() }
})

test('a superseded candidate routing failure stays in history without blocking the current revision', async () => {
  const f = await fixture(true)
  try {
    await expect(f.main('tacit_route', { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '合成错误范围', matterId: 'wrong' })).rejects.toThrow(/original business matter/)
    expect(delegationRoutingBlockers(f.repository, 'case')).toHaveLength(1)
    f.repository.write({ key: 'current-candidate', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: f.candidate.inputSnapshot, actor: f.candidate.actor, origin: 'agent', value: { ...f.candidate.value as object, output: { ...f.propose.output, limitations: ['新版合成边界'] } } })
    expect(delegationRoutingBlockers(f.repository, 'case')).toEqual([])
    expect(f.repository.revisions('case').some(r => r.kind === 'delegation_message' && (r.value as any).routing?.status === 'blocked')).toBe(true)
  } finally { f.close() }
})

test('a superseded blocked verifier is not offered an unchanged retry and the current candidate gets its own exact review', async () => {
  const f = await fixture(true)
  try {
    const worker = await f.start(f.candidateEvent, 'verifier')
    await worker.run('tacit_report', { state: 'blocked', summary: 'Candidate revision is missing or stale' })
    f.repository.write({ key: 'new-business-result', caseId: 'case', objectId: f.candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: f.candidate.inputSnapshot, actor: f.candidate.actor, origin: 'agent', value: { ...f.candidate.value as object, output: { ...f.propose.output, limitations: ['新版合成边界'] } },
      event: { kind: 'candidate.submitted', source: 'agent', actor: f.candidate.actor, mandateId: f.investigator.ticket.mandate.basis.source === 'tacit' ? f.repository.binding(f.investigator.ticket.id, f.investigator.ticket.assignments.at(-1)!.id)!.mandateId : 'mandate', summary: '新业务候选' } })
    expect(blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case').some(plan => plan.ticketId === worker.ticket.id)).toBe(false)
    expect(workbenchState(f.runtime, f.repository, f.ledger, 'case', true).taskContinuations).toEqual([])
    const actions = await f.main('tacit_delegation', { eventId: f.investigator.ticket.origin.triggerId }) as any
    expect(actions.nextActions.some((action: any) => action.arguments.role === 'verifier' && action.arguments.triggerId !== f.candidateEvent.id)).toBe(true)
  } finally { f.close() }
})

test('routing blocked by a processing pause becomes actionable once readiness changes, without duplicating a pending review', async () => {
  const f = await fixture(true)
  try {
    const settings = f.store.settings(), pause = vi.spyOn(f.store, 'settings').mockReturnValue({ ...settings, paused: true })
    const input = { triggerId: f.candidateEvent.id, decision: 'accept', role: 'verifier', title: '核验', reason: '读取确切候选' }
    await expect(f.main('tacit_route', input)).rejects.toThrow(/暂停/)
    pause.mockRestore()
    f.engine.receive(domainTrigger(f.candidateEvent))
    const actions = await f.main('tacit_delegation', { eventId: f.investigator.ticket.origin.triggerId }) as any
    const next = actions.nextActions.find((a: any) => a.arguments.triggerId === f.candidateEvent.id)
    expect(next).toBeDefined()
    await f.main(next.tool, next.arguments)
    const after = await f.main('tacit_delegation', { eventId: f.investigator.ticket.origin.triggerId }) as any
    expect(after.nextActions.some((a: any) => a.arguments.triggerId === f.candidateEvent.id)).toBe(false)
    expect(delegationRoutingBlockers(f.repository, 'case')).toEqual([])
  } finally { f.close() }
})
