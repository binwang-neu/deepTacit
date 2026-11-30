import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { currentDelegation, delegationDelivery, delegationContext, delegationSources, handoffDelegatedRevalidation, DelegationCommand } from '../src/tacit/domain/delegation.ts'
import { domainTrigger, installDomainIngest } from '../src/tacit/domain/source.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import { delegationConversation } from '../src/tacit/domain/delegation-view.ts'
import { skillPreview } from '../src/tacit/skills/preview.ts'
import { statusText, guidedWorkbench } from '../src/tacit/domain/workbench-view.ts'
import { readableResults } from '../src/tacit/domain/workbench-results.ts'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { delegationSkillProgress } from '../src/tacit/domain/delegation-skill-progress.ts'
import { delegationActions } from '../src/tacit/domain/delegation-actions.ts'
import { caseName, caseNameHistory } from '../src/tacit/domain/case-naming.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { revalidationSection } from '../src/tacit/domain/workbench-revalidation.ts'
import { revalidationItems } from '../src/tacit/domain/revalidation.ts'
import { TacitBindings } from '../src/tacit/domain/bindings.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { installReviewDispatch, reviewDispatchIssue } from '../src/tacit/domain/review-dispatch.ts'
import { revalidationContext } from '../src/tacit/domain/revalidation-context.ts'
import { providerGeneration } from '../src/tacit/domain/provider-readiness.ts'
import { JSDOM } from 'jsdom'

let root: string, store: Store, repo: DomainRepository, ledger: BudgetLedger, commands: DomainCommands, runtime: Runtime
const signal = () => new AbortController().signal
const delegate = (overrides: object = {}) => commands.delegate({ key: 'goal', message: '恢复讨论中的隐性规则，生成可试用 Skill', source: '', actor: 'operator', expectedRevision: 0, ...overrides })
const eventOf = (item: { id: string }) => repo.event('evt-' + domainDigest([item.id, 'delegation.submitted']))!
test('native CRLF multiline sources and goals normalize before credential checking without masking Feishu identities', () => {
  const input = { key: 'crlf', expectedRevision: 0, actor: 'human', message: '核对规则\r\n保留更正', source: 'feishu:oc_abc123:om_def456\r\nfeishu:oc_abc123:om_xyz789' }
  const parsed = DelegationCommand.parse(input)
  expect(parsed.message).toBe('核对规则\n保留更正')
  expect(parsed.source).toBe(input.source.replace(/\r\n/g, '\n'))
  for (const source of ['[敏感信息已遮蔽]', 'feishu:oc_…:om_…', input.source + '\r\napi_key=synthetic-secret'])
    expect(DelegationCommand.safeParse({ ...input, source }).success).toBe(false)
})
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tacit-delegation-')); mkdirSync(join(root, 'inputs')); mkdirSync(join(root, 'state'))
  store = new Store(join(root, 'state', 'orchestrator.sqlite')); repo = new DomainRepository(store, { enqueue: vi.fn() }); ledger = new BudgetLedger(store)
  runtime = { store, machine: { stateDir: join(root, 'state') }, lifetime: signal() } as Runtime
  commands = new DomainCommands(runtime, repo, ledger, join(root, 'inputs'))
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }) })

test('one goal creates its internal case, immutable conversation, metered grant and ordinary source event, without inventing evidence', () => {
  const first = delegate(), event = eventOf(first), current = currentDelegation(repo, first.caseId)!
  expect(commands.delegate({ key: 'goal', message: '恢复讨论中的隐性规则，生成可试用 Skill', source: '', actor: 'operator', expectedRevision: 0 })).toEqual(first)
  expect(repo.revisions(first.caseId).map(item => item.kind)).toEqual(['delegation', 'case', 'case_title', 'delegation_message'])
  expect(new DomainWorkspace(runtime, repo, ledger).workCase('local', first.caseId)?.title).toBe('根据信息源挖掘潜在知识')
  expect(repo.mandate(current.value.mandateId)!.sourceIds).toEqual([])
  expect(ledger.forCase(first.caseId)[0]!.mode).toBe('meter-only')
  expect(domainTrigger(event)).toMatchObject({ source: 'tacit', human: true, addressed: 'direct' })
  expect(delegationContext(repo, event.id).conversation).toHaveLength(1)
  expect(repo.revisions(first.caseId).filter(item => item.kind === 'material')).toHaveLength(0)
  const html = readableResults(repo, new DomainWorkspace(runtime, repo, ledger), first.caseId)
  expect(html).toContain('成果准备中'); expect(html).not.toContain('去添加材料')
})

test('message corrections preserve earlier conversation, invalidate stale events and never grant sources from material text', () => {
  const first = delegate(), oldEvent = eventOf(first), caseId = first.caseId
  delegate({ key: 'correction', caseId, expectedRevision: 1, message: '只关注采购封装品；不要推定所有验收都一样' })
  expect(repo.revisions(caseId).filter(item => item.kind === 'delegation_message')).toHaveLength(2)
  expect(() => delegationContext(repo, oldEvent.id)).toThrow('委托已更新')
  expect(currentDelegation(repo, caseId)!.value.sourceInputs).toEqual([])
})

test('one revalidation handoff preserves the goal and sends only current impacted targets to the Router', async () => {
  const first = delegate({ message: '核对业务规则' }), caseId = first.caseId
  const currentCase = repo.latest(caseId, caseId)!
  const grant = repo.authorize({ id: 'review-material-grant', caseId, sourceIds: ['fixture-source'], operations: ['read', 'propose', 'verify'],
    objective: '保留授权材料', budgetId: ledger.forCase(caseId)[0]!.id, actor: 'operator', active: true })
  repo.write({ key: 'review-material-scope', caseId, objectId: caseId, kind: 'case', expectedRevision: currentCase.revision,
    inputSnapshot: 'test', actor: 'operator', origin: 'user', value: { ...(currentCase.value as object), mandateId: grant.id } })
  const write = (key: string, kind: 'knowledge' | 'candidate' | 'skill_candidate', value: unknown) => repo.write({
    key, caseId, objectId: key, kind, value, expectedRevision: 0, inputSnapshot: 'test', actor: 'fixture', origin: 'agent' })
  const rule = write('rule', 'knowledge', { title: '要复核的规则' })
  const sibling = write('sibling', 'knowledge', { title: '同一成果的另一条规则' })
  const other = write('other', 'knowledge', { title: '另一成果的规则' })
  const unaffected = write('unaffected', 'knowledge', { title: '未受影响' })
  const owner = write('owner', 'candidate', { output: { matters: [], knowledge: [], artifacts: [], questions: [], limitations: [] }, componentRevisionIds: [rule.id, sibling.id] })
  const skill = write('dependent-skill', 'skill_candidate', { title: '关联 Skill' })
  const cause = write('cause', 'knowledge', { title: '发生变化的依据' })
  invalidateDependents(repo, caseId, [rule.id, sibling.id, other.id, owner.id, skill.id], cause.id, '依据变化')
  const section = () => new JSDOM(revalidationSection(repo, caseId, { token: 'csrf' })).window.document
  const handoffForm = 'form[action="/tacit/delegation/revalidation"]'
  const form = section().querySelector<HTMLFormElement>(handoffForm)!
  expect(form.querySelector('p + button')?.textContent).toBe('交给主 Agent 复核')
  expect(form.textContent).toContain('安排 3 项尚未交办的定向复核')
  const input = { caseId, actor: 'operator', digest: form.querySelector<HTMLInputElement>('[name=digest]')!.value }
  expect(() => handoffDelegatedRevalidation(repo, { ...input, digest: 'a'.repeat(64) })).toThrow('受影响范围已变化')
  const before = currentDelegation(repo, caseId)!.revision.id
  const receipt = handoffDelegatedRevalidation(repo, input)
  expect(handoffDelegatedRevalidation(repo, input).id).toBe(receipt.id)
  expect(currentDelegation(repo, caseId)!.revision.id).toBe(before)
  expect(section().querySelector(handoffForm)).toBeNull()
  expect(section().body.textContent).toContain('3 项已交给主 Agent')
  const event = eventOf(receipt)
  const actions = () => delegationActions(repo, event.id, runtime, ledger).nextActions
  const reviewActions = () => actions().filter(item => item.arguments.action === 'revalidate')
  expect(reviewActions().map(item => item.arguments.targetRevisionId).sort()).toEqual([rule.id, other.id].sort())
  const command = reviewActions().find(item => item.arguments.targetRevisionId === rule.id)!.arguments
  await expect(commands.advanceDelegation({ ...command, targetRevisionId: unaffected.id }, signal())).rejects.toThrow('范围已变化')
  await commands.advanceDelegation(command, signal())
  await expect(commands.advanceDelegation({ ...command, targetRevisionId: sibling.id }, signal())).rejects.toThrow('同一成果')
  expect(actions().some(item => item.tool === 'tacit_route' && typeof item.arguments.triggerId === 'string')).toBe(true)
  expect(reviewActions().map(item => item.arguments.targetRevisionId)).toEqual([other.id])

  const savedCandidate = repo.write({ key: 'first-revalidation-result', caseId, objectId: owner.objectId, kind: 'candidate',
    expectedRevision: owner.revision, inputSnapshot: materialSnapshot(repo, caseId, ['fixture-source']), actor: 'fixture', origin: 'agent',
    value: { ...owner.value as object, componentRevisionIds: [], inputSourceIds: ['fixture-source'], revalidationRevisionId: rule.id } })
  const firstReview = () => revalidationItems(repo, caseId).find(item => item.revisionId === rule.id)
  expect(firstReview()?.status).toBe('verifying')
  expect(reviewActions().map(item => item.arguments.targetRevisionId)).toEqual([other.id])
  repo.write({ key: 'newer-package', caseId, objectId: owner.objectId, kind: 'candidate', expectedRevision: savedCandidate.revision,
    inputSnapshot: savedCandidate.inputSnapshot, actor: 'fixture', origin: 'agent', value: owner.value })
  expect(firstReview()).toMatchObject({ status: 'waiting', statusReason: expect.stringContaining('较新修订取代') })
  expect(reviewActions().map(item => item.arguments.targetRevisionId).sort()).toEqual([sibling.id, other.id].sort())

  const enqueue = vi.fn()
  const activity = vi.fn(() => ({ running: false, seq: 17, endReason: 'interrupted', inputEventIds: [event.id] }))
  const pendingRelayTriggers = vi.fn<() => string[]>(() => [])
  Object.assign(runtime, { masterId: 'fixture-master', effects: { enqueue }, sessions: { activity, pendingRelayTriggers } })
  const bindings = new TacitBindings()
  Object.assign(bindings, { runtime, repository: repo, ledger })
  const coordinatorId = bindings.coordinatorId(caseId)
  store.db.prepare('INSERT INTO tacit_domain_meta(key,value) VALUES(?,?)').run('case-coordinator:' + coordinatorId, caseId)
  const resolveAgent = vi.fn(async () => ({ agent: {} }))
  const ctx = { sessionController: { resolveAgent }, logger: { warn: vi.fn() } } as unknown as Parameters<typeof bindings.recoverInterruptedWork>[1]
  await bindings.recoverInterruptedWork(runtime, ctx)
  expect(resolveAgent).toHaveBeenCalledWith(coordinatorId)
  expect(enqueue).toHaveBeenCalledTimes(1)
  expect(enqueue).toHaveBeenCalledWith('relay', 'review-recovery:' + domainDigest([event.id, 17]),
    { eventId: event.id, text: expect.stringContaining('"kind":"case_recovery"') })
  activity.mockReturnValueOnce({ running: false, seq: 17, endReason: 'interrupted', inputEventIds: ['unrelated'] })
  await bindings.recoverInterruptedWork(runtime, ctx)
  pendingRelayTriggers.mockReturnValue([event.id])
  await bindings.recoverInterruptedWork(runtime, ctx)
  expect(enqueue).toHaveBeenCalledTimes(1)
  const continuation = eventOf(delegate({ key: 'resume-original', caseId, message: '继续', expectedRevision: repo.latest(caseId, caseId)!.revision }))
  expect(currentDelegation(repo, caseId)!.value.originalGoal).toBe('核对业务规则')
  const remaining = delegationActions(repo, continuation.id, runtime, ledger).nextActions.filter(item => item.arguments.handoffRevisionId === receipt.id)
  expect(remaining.map(item => item.arguments.targetRevisionId).sort()).toEqual([sibling.id, other.id].sort())
  pendingRelayTriggers.mockReturnValue([])
  activity.mockReturnValueOnce({ running: false, seq: 29, endReason: 'interrupted', inputEventIds: [continuation.id] })
  await bindings.recoverInterruptedWork(runtime, ctx)
  expect(enqueue).toHaveBeenLastCalledWith('relay', 'review-recovery:' + domainDigest([continuation.id, 29]),
    { eventId: continuation.id, text: expect.stringContaining('已送达的用户消息') })
  activity.mockReturnValueOnce({ running: false, seq: 29, endReason: 'completed', inputEventIds: [continuation.id] })
  await bindings.recoverInterruptedWork(runtime, ctx)
  expect(enqueue).toHaveBeenCalledTimes(2)
})

test('startup resumes exact handoffs, waits for existing same-owner review and respects model and budget gates', async () => {
  const first = delegate({ message: '核对已知业务规则' }), caseId = first.caseId
  const current = repo.latest(caseId, caseId)!, budgetId = ledger.forCase(caseId)[0]!.id
  const grant = repo.authorize({ id: 'review-grant', caseId, sourceIds: ['fixture-source'], operations: ['read', 'propose', 'verify'],
    objective: '固定材料授权', budgetId, actor: 'operator', active: true })
  repo.write({ key: 'review-scope', caseId, objectId: caseId, kind: 'case', expectedRevision: current.revision,
    inputSnapshot: 'test', actor: 'operator', origin: 'user', value: { ...(current.value as object), mandateId: grant.id } })
  const write = (key: string, kind: 'knowledge' | 'candidate' | 'verification', value: unknown, actor = 'worker') => repo.write({
    caseId, key, kind, objectId: key, expectedRevision: 0, inputSnapshot: materialSnapshot(repo, caseId, grant.sourceIds), actor, origin: 'agent', value })
  const a = write('a', 'knowledge', { title: '原规则 A' }), b = write('b', 'knowledge', { title: '原规则 B' })
  const unapproved = write('c', 'knowledge', { title: '尚未交办规则 C' })
  const output = { matters: [], knowledge: [], artifacts: [], questions: [], limitations: [] }
  write('owner', 'candidate', { output, componentRevisionIds: [a.id, b.id], inputSourceIds: grant.sourceIds })
  const cause = write('cause', 'knowledge', { title: '变化依据' })
  invalidateDependents(repo, caseId, [a.id, b.id], cause.id, '变化需要复核')
  const form = new JSDOM(revalidationSection(repo, caseId, { token: 'fixture' })).window.document.querySelector<HTMLInputElement>('input[name=digest]')!
  const handoff = handoffDelegatedRevalidation(repo, { caseId, digest: form.value, actor: 'operator' })
  invalidateDependents(repo, caseId, [unapproved.id], cause.id, '尚未交办的变化')
  const extraSource = 'later-unrelated-material'
  repo.write({ caseId, objectId: extraSource, key: extraSource, kind: 'material', expectedRevision: 0, inputSnapshot: 'test',
    actor: 'fixture', origin: 'user', value: { id: extraSource, title: '后续添加的无关材料', kind: 'text', parents: [], regions: [], links: [] } })
  const expanded = repo.authorize({ ...grant, id: 'expanded-review-grant', sourceIds: [...grant.sourceIds, extraSource] })
  const beforeExpansion = repo.latest(caseId, caseId)!
  repo.write({ caseId, objectId: caseId, key: 'expand-review-case', kind: 'case', expectedRevision: beforeExpansion.revision, inputSnapshot: 'test',
    actor: 'operator', origin: 'user', value: { ...(beforeExpansion.value as object), mandateId: expanded.id } })

  // Attach the real durable runner after the approval, as when starting an existing installation.
  let effects = new Effects(store, new HealthBoard())
  repo = new DomainRepository(store, effects)
  const config = { model: 'review-fixture', timeoutMs: 1000, maxOutputTokens: 10, apiKey: 'synthetic-fixture' }
  const sessionId = 'review-master'
  const emitted = vi.fn(trigger => store.triggers.save(trigger))
  const install = () => {
    Object.assign(runtime, { effects, masterId: sessionId })
    installDomainIngest(effects, repo, emitted, () => runtime.store.settings().paused)
    installReviewDispatch(runtime, repo, ledger, () => config)
  }
  install()
  const cycle = async () => {
    store.db.prepare("UPDATE effect SET due=0 WHERE kind='review_dispatch'").run()
    effects.kick()
    await effects.idle()
  }
  const requests = () => repo.revisions(caseId, 'case').flatMap(revision => {
    const revisionId = (revision.value as { workRequest?: { revalidationRevisionId?: string } }).workRequest?.revalidationRevisionId
    return revisionId ? [{ revisionId, eventId: 'evt-' + domainDigest([revision.id, 'investigation.requested']) }] : []
  })
  try {
    ledger.reserve({ caseId, sessionId, budgetId, callId: 'unknown-review-call' }, 1, 1)
    ledger.dispatch('unknown-review-call', 'fixture', 'fixture')
    ledger.unknown('unknown-review-call')
    effects.start()
    await effects.idle()
    expect(requests()).toEqual([])
    expect(ledger.call('unknown-review-call')?.retryAuthorization).toBeUndefined()
    ledger.authorizeUnknownRetry('unknown-review-call', 'operator', 'Synthetic explicit recovery')
    ledger.waitForProvider(providerGeneration(config), 'AUTH')
    await cycle()
    expect(requests()).toEqual([])
    expect(reviewDispatchIssue(repo, caseId)).toContain('提供商认证失败')
    ledger.releaseProviderWait(providerGeneration(config), 'operator', 'Synthetic credential recovery')
    await cycle()
    expect(requests().map(request => request.revisionId)).toEqual([a.id])
    const event = repo.event(requests()[0]!.eventId)!
    expect(event).toMatchObject({ kind: 'investigation.requested', caseId })
    expect(revalidationContext(repo, event)?.sourceIds).toEqual(grant.sourceIds)
    expect(repo.mandate(event.mandateId)).toMatchObject({ parentId: expanded.id, reviewApprovalId: grant.id })
    expect(repo.sourceAllowed(event.mandateId, extraSource)).toBe(false)
    expect(emitted).toHaveBeenCalledWith(domainTrigger(event))
    expect(store.triggers.get(event.id)?.meta.kind).toBe('investigation.requested')
    expect(delegationActions(repo, eventOf(handoff).id, runtime, ledger).nextActions).toContainEqual(expect.objectContaining({
      tool: 'tacit_route', arguments: expect.objectContaining({ triggerId: event.id, role: 'investigator' }),
    }))
    await cycle()
    expect(requests()).toHaveLength(1)
    const candidate = write('revalidation-a', 'candidate', { output, componentRevisionIds: [], inputSourceIds: grant.sourceIds, revalidationRevisionId: a.id })
    await cycle()
    expect(requests()).toHaveLength(1)
    await effects.drain()
    effects = new Effects(store, new HealthBoard())
    repo = new DomainRepository(store, effects)
    install()
    effects.start()
    await cycle()
    expect(requests()).toHaveLength(1)
    expect(emitted).toHaveBeenCalledTimes(1)
    write('verification-' + candidate.id, 'verification', { candidateRevisionId: candidate.id, verdict: 'insufficient', checks: [] }, 'independent')
    const budget = ledger.get(budgetId)!
    ledger.adjust({ ...budget, mode: 'limited', maxCalls: 1 }, domainDigest(budget), 'limit-fixture', 'operator', 'Synthetic budget limit')
    await cycle()
    expect(requests()).toHaveLength(1)
    expect(reviewDispatchIssue(repo, caseId)).toContain('预算')
    const limited = ledger.get(budgetId)!
    ledger.adjust(budget, domainDigest(limited), 'restore-fixture', 'operator', 'Synthetic budget restoration')
    await cycle()
    expect(requests().map(request => request.revisionId)).toEqual([a.id, b.id])
    await cycle()
    expect(effects.pending('review_dispatch', caseId)).toBe(false)
    expect(repo.revisions(caseId, 'delegation_message').filter(revision => revision.origin === 'user')).toEqual([first, handoff])
    expect(ledger.calls(caseId)).toHaveLength(1)
    repo.revoke(grant.id)
    expect(repo.mandate(event.mandateId)?.active).toBe(false)
    expect(repo.mandate(expanded.id)?.active).toBe(true)
  } finally { await effects.drain() }
})

test('a paused handoff waits and a replacement case grant cannot revive a revoked handoff', async () => {
  const first = delegate({ message: '核对已知业务规则' }), caseId = first.caseId
  const effects = new Effects(store, new HealthBoard())
  repo = new DomainRepository(store, effects)
  commands = new DomainCommands(runtime, repo, ledger, join(root, 'inputs'))
  Object.assign(runtime, { effects, masterId: 'review-master' })
  const grant = (id: string) => {
    const current = repo.latest(caseId, caseId)!
    const scope = repo.authorize({ id, caseId, sourceIds: ['fixture-source'], operations: ['read', 'propose', 'verify'],
      objective: '授权材料', budgetId: ledger.forCase(caseId)[0]!.id, actor: 'operator', active: true })
    repo.write({ key: id, caseId, objectId: caseId, kind: 'case', expectedRevision: current.revision,
      inputSnapshot: 'test', actor: 'operator', origin: 'user', value: { ...(current.value as object), mandateId: scope.id } })
    return scope.id
  }
  const originalGrant = grant('original-review-grant')
  const knowledge = (id: string) => repo.write({ key: id, caseId, objectId: id, kind: 'knowledge', value: { title: id },
    expectedRevision: 0, inputSnapshot: 'test', actor: 'fixture', origin: 'agent' })
  invalidateDependents(repo, caseId, [knowledge('target').id], knowledge('change').id, '变化需要复核')
  const digest = () => new JSDOM(revalidationSection(repo, caseId, { token: 'fixture' })).window.document.querySelector<HTMLInputElement>('input[name=digest]')!.value
  const firstHandoff = handoffDelegatedRevalidation(repo, { caseId, digest: digest(), actor: 'operator' })
  let duringConfiguration = () => {
    commands.delegationState({ key: 'pause-review', caseId, actor: 'operator', expectedRevision: 1, state: 'paused' })
  }
  const configuration = vi.fn(async () => {
    duringConfiguration()
    return { model: 'review-fixture', timeoutMs: 1000, apiKey: 'synthetic-fixture' }
  })
  installReviewDispatch(runtime, repo, ledger, configuration)
  const requestCount = () => repo.revisions(caseId, 'case').filter(revision => (revision.value as { workRequest?: unknown }).workRequest).length
  try {
    effects.start()
    await effects.idle()
    expect(configuration).toHaveBeenCalledTimes(1)
    expect(currentDelegation(repo, caseId)?.value.state).toBe('paused')
    expect(requestCount()).toBe(0)
    expect(effects.pending('review_dispatch', caseId)).toBe(true)
    commands.delegationState({ key: 'resume-review', caseId, actor: 'operator', expectedRevision: 2, state: 'active' })
    grant('replacement-review-grant')
    duringConfiguration = () => repo.revoke(originalGrant)
    store.db.prepare("UPDATE effect SET due=0 WHERE kind='review_dispatch'").run()
    effects.kick()
    await effects.idle()
    expect(configuration).toHaveBeenCalledTimes(2)
    expect(requestCount()).toBe(0)
    expect(reviewDispatchIssue(repo, caseId)).toContain('原复核所需的材料权限')
    duringConfiguration = () => {}
    const reapproved = handoffDelegatedRevalidation(repo, { caseId, digest: digest(), actor: 'operator' })
    expect(reapproved.id).not.toBe(firstHandoff.id)
    await effects.idle()
    expect(requestCount()).toBe(1)
    expect(reviewDispatchIssue(repo, caseId)).toBeUndefined()
  } finally { await effects.drain() }
})

test('large material grants are inherited on the server instead of repeated in every coordination page', () => {
  const first = delegate(), sources = Array.from({ length: 417 }, (_, i) => 'synthetic-source-' + i)
  repo.authorize({ id: 'fixture-grant', caseId: first.caseId, sourceIds: sources, operations: ['read', 'propose', 'verify'],
    objective: 'synthetic fixture', budgetId: ledger.forCase(first.caseId)[0]!.id, actor: 'operator', active: true })
  const current = repo.latest(first.caseId, first.caseId)!
  const changed = repo.write({ key: 'fixture-materials', caseId: first.caseId, objectId: first.caseId, kind: 'case', expectedRevision: current.revision,
    inputSnapshot: 'fixture-snapshot', actor: 'operator', origin: 'user', value: { ...(current.value as object), mandateId: 'fixture-grant' },
    event: { kind: 'material.changed', mandateId: 'fixture-grant', source: 'material', actor: 'operator', summary: 'synthetic change' } })
  const event = repo.event('evt-' + domainDigest([changed.id, 'material.changed']))!
  const context = delegationContext(repo, event.id)
  expect(context.mandate).toMatchObject({ sourceCount: 417, sourceIdsOmitted: true })
  expect('sourceIds' in context.mandate).toBe(false)
  expect(repo.mandate('fixture-grant')!.sourceIds).toEqual(sources)
  expect(context.value.originalGoal).toBe(currentDelegation(repo, first.caseId)!.value.originalGoal)
})

test('a requested Skill remains undelivered after a gap report; neither a reply nor completed subtasks nor a baseline trial can finish it', () => {
  const first = delegate({ source: 'feishu-chat:oc_fixture:om_anchor', observe: true })
  expect(currentDelegation(repo, first.caseId)!.value.sourceInputs).toEqual(['feishu-chat:oc_fixture:om_anchor'])
  const delivery = delegationDelivery(repo, first.caseId)
  expect(delivery).toMatchObject({ requestedSkill: true, pending: true, stage: 'discovery' })
  const state = { delegation: { state: 'active' as const, hasReply: true, delivery }, revision: 'fixture', paused: false, readOnly: false,
    configured: true, materials: 1, activeCalls: 0, tasks: 0, failed: false, unresolvedUnknown: false, results: 1, questions: 0, published: 1,
    needsRevalidation: false, recentCompletedCount: 2 }
  expect(statusText(state)).toMatchObject({ tone: 'waiting', title: '委托尚未完成：Skill 尚未生成' })
  const preview = skillPreview(repo, root, first.caseId, new URLSearchParams())
  expect(preview).toContain('委托目标仍未完成')
  expect(preview).not.toContain('先在工作上下文中选择依据')
  expect(delegationContext(repo, eventOf(first).id).delivery.pending).toBe(true)
  // Synthetic records exercise the projection, never substitute for an actual model trial.
  const candidate = repo.write({ key: 'fixture-candidate', caseId: first.caseId, objectId: 'fixture-skill', kind: 'skill_candidate', expectedRevision: 0,
    actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { bundleDigest: 'synthetic-bundle' } })
  repo.write({ key: 'fixture-needs-evidence', caseId: first.caseId, objectId: 'fixture-negative-check', kind: 'skill_check', expectedRevision: 0,
    actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { candidateRevisionId: candidate.id, bundleDigest: 'synthetic-bundle', status: 'needs_evidence' } })
  expect(delegationDelivery(repo, first.caseId)).toMatchObject({ pending: true, stage: 'check', checkedCount: 0, needsEvidenceCount: 1 })
  expect(statusText({ ...state, delegation: { ...state.delegation, delivery: delegationDelivery(repo, first.caseId) } }).title).toBe('独立核验已提交，Skill 待补充依据')
  repo.write({ key: 'fixture-check', caseId: first.caseId, objectId: 'fixture-check', kind: 'skill_check', expectedRevision: 0,
    actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { candidateRevisionId: candidate.id, bundleDigest: 'synthetic-bundle', status: 'supported' } })
  repo.write({ key: 'fixture-baseline', caseId: first.caseId, objectId: 'fixture-baseline', kind: 'skill_trial', expectedRevision: 0,
    actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { candidateRevisionId: candidate.id, bundleDigest: 'synthetic-bundle', mode: 'baseline', modelTransport: 'network' } })
  expect(delegationDelivery(repo, first.caseId)).toMatchObject({ pending: true, stage: 'trial', triedCount: 0 })
  repo.write({ key: 'fixture-failed-trial', caseId: first.caseId, objectId: 'fixture-failed-trial', kind: 'skill_trial', expectedRevision: 0,
    actor: 'synthetic', origin: 'agent', inputSnapshot: 'fixture', value: { candidateRevisionId: candidate.id, bundleDigest: 'synthetic-bundle', mode: 'loaded', modelTransport: 'network', programChecks: { path: false } } })
  expect(delegationDelivery(repo, first.caseId).pending).toBe(true)
  delegate({ key: 'followup', caseId: first.caseId, expectedRevision: 1, message: '继续核对原件' })
  expect(delegationDelivery(repo, first.caseId).requestedSkill).toBe(true)
})

test('explicit source acquisition uses existing parsing, current case CAS and update event; unchanged action dispatches once', async () => {
  mkdirSync(join(root, 'inputs', 'chat')); writeFileSync(join(root, 'inputs', 'chat', 'rounds.txt'), '第一次：固定岗位。\n更正：只收本次实际选人的记录。')
  const first = delegate({ source: 'chat' }), event = eventOf(first)
  const action = { eventId: event.id, action: 'investigate', source: 'chat', message: '正在读取三轮讨论并寻找更正与例外' }
  await commands.advanceDelegation(action, signal())
  expect(repo.revisions(first.caseId).filter(item => item.kind === 'material')).toHaveLength(1)
  expect(repo.latest(first.caseId, first.caseId)!.value).toMatchObject({ objective: '恢复讨论中的隐性规则，生成可试用 Skill', delegationRevisionId: currentDelegation(repo, first.caseId)!.revision.id })
  const count = store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n
  expect(await commands.advanceDelegation(action, signal())).toMatchObject({ replayed: true })
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(count)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_read_receipt').get()!.n).toBe(0)
})

test('an optional single file imports only that file, not its siblings; symlinks and scope escape remain rejected', async () => {
  const dir = join(root, 'inputs'); writeFileSync(join(dir, 'one.txt'), 'selected original'); writeFileSync(join(dir, 'private.txt'), 'not selected')
  const first = delegate({ source: 'one.txt\n../outside\nescape.txt' }), event = eventOf(first)
  await commands.advanceDelegation({ eventId: event.id, action: 'investigate', source: 'one.txt', message: '只读取指定原件' }, signal())
  expect(repo.revisions(first.caseId).filter(item => item.kind === 'material').map(item => (item.value as { title: string }).title)).toEqual(['one.txt'])
  mkdirSync(join(root, 'outside')); writeFileSync(join(root, 'outside', 'outside.txt'), 'not granted'); symlinkSync(join(root, 'outside', 'outside.txt'), join(dir, 'escape.txt'))
  for (const source of ['../outside', 'escape.txt']) await expect(commands.advanceDelegation({ eventId: event.id, action: 'investigate', source, message: '尝试明确来源' }, signal())).rejects.toThrow(/超出|符号链接/)
})

test('arbitrary webpage input is stored only as a reference, not as successful retrieval or model understanding', async () => {
  const first = delegate({ message: '核对 https://example.com/correction 中的最后更正' }), event = eventOf(first)
  await commands.advanceDelegation({ eventId: event.id, action: 'investigate', source: 'https://example.com/correction', message: '已保存网址引用，交调查者获取并核读正文' }, signal())
  const source = repo.revisions(first.caseId).find(item => item.kind === 'material')!.value as any
  const actions = (await import('../src/tacit/domain/delegation-actions.ts')).delegationActions(repo, event.id)
  expect(actions.nextActions).toContainEqual(expect.objectContaining({ tool: 'tacit_route', arguments: expect.objectContaining({ role: 'investigator', sourceIds: [source.id] }) }))
  expect(source.coverage).toBe('partial'); expect(source.links[0].url).toBe('https://example.com/correction'); expect(source.warnings.join('')).toContain('正文尚未获取')
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_read_receipt').get()!.n).toBe(0)
})

test('unprovided source and revoked authorization cannot be silently expanded or resumed', async () => {
  const first = delegate(), event = eventOf(first)
  await expect(commands.advanceDelegation({ eventId: event.id, action: 'investigate', source: '.', message: '扫描全部' }, signal())).rejects.toThrow('未在用户委托中授权')
  repo.revoke(event.mandateId)
  await expect(commands.advanceDelegation({ eventId: event.id, action: 'message', message: '继续' }, signal())).rejects.toThrow('没有有效')
  expect(() => delegate({ key: 'revoked', caseId: first.caseId, expectedRevision: 1 })).toThrow('授权已撤销')
})

test('pause prevents new commands and stale routes, preserves records, and resume emits one continuation event', async () => {
  const first = delegate(), event = eventOf(first), caseId = first.caseId, before = repo.revisions(caseId).length
  commands.delegationState({ key: 'pause', caseId, actor: 'operator', expectedRevision: 1, state: 'paused' })
  await expect(commands.advanceDelegation({ eventId: event.id, action: 'message', message: '继续' }, signal())).rejects.toThrow(/委托已更新|暂停/)
  expect(repo.revisions(caseId)).toHaveLength(before + 1)
  const resumed = commands.delegationState({ key: 'resume', caseId, actor: 'operator', expectedRevision: 2, state: 'active' })
  await commands.advanceDelegation({ eventId: eventOf(resumed).id, action: 'message', message: '继续核对现有结果，不重跑历史任务' }, signal())
  expect(currentDelegation(repo, caseId)!.value.state).toBe('active')
})

test('worker Sessions never receive delegate advance tools; main cannot route a source-less request as investigation', async () => {
  const first = delegate(), event = eventOf(first)
  const tools = domainTools(runtime, repo, {} as never, { id: 'main' } as never, undefined, false, commands)
  expect(tools.map(item => item.name)).toContain('tacit_advance')
  const route = tools.find(item => item.name === 'tacit_route')!
  await expect(route.execute(route.schema.parse({ triggerId: event.id, decision: 'accept', role: 'investigator', title: '调查', reason: '需要来源' }), signal())).rejects.toThrow('尚无授权业务来源')
  const worker = domainTools(runtime, repo, {} as never, { id: 'worker' } as never, { id: 'ticket' } as never, false, commands)
  expect(worker.map(item => item.name)).not.toContain('tacit_advance')
})

test('delegation does not auto-mint a Skill or require an internal configuration form; model text is escaped', async () => {
  const first = delegate({ message: '先交付视频分析成果，不需要通用技能' }), event = eventOf(first)
  await commands.advanceDelegation({ eventId: event.id, action: 'message', message: '<script>bad()</script>尚无实际观察，先取得视频' }, signal())
  expect(repo.revisions(first.caseId).some(item => item.kind === 'skill_request')).toBe(false)
  const workspace = new DomainWorkspace(runtime, repo, ledger), current = workspace.workCase('local', first.caseId)!
  const html = delegationConversation(repo, first.caseId, 'csrf', current)
  expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>bad')
  const welcome = guidedWorkbench({ token: 'csrf', cases: [], view: 'overview' })
  expect(welcome).toContain('/tacit/delegation/submit'); expect(welcome).not.toContain('name="title"'); expect(welcome).not.toContain('name="purpose"')
  expect(welcome).not.toContain('name="budgetMode"')
})

test('authoring uses the ordinary Skill command, current evidence and agent provenance; a changed CAS number cannot repeat the same work', async () => {
  const f = skillFixture({ modern: true })
  try {
    const msg = f.commands.delegate({ key: 'delegated', caseId: 'case', expectedRevision: 1, message: '将现有已授权规则编成辅助 Skill 并核验', actor: 'operator' })
    const event = f.repository.event('evt-' + domainDigest([msg.id, 'delegation.submitted']))!
    const { key: _key, caseId: _caseId, actor: _actor, ...skill } = f.input
    const result = await f.commands.advanceDelegation({ eventId: event.id, action: 'author', message: '依据确切知识编制 Skill', skill }, signal())
    const request = f.repository.revisions('case').find(item => item.kind === 'skill_request')!
    expect(request.origin).toBe('agent')
    const requestEvent = f.repository.event('evt-' + domainDigest([request.id, 'skill.requested']))!
    expect(requestEvent.source).toBe('agent'); expect(domainTrigger(requestEvent).threads[0]!.id).toContain(requestEvent.mandateId)
    expect((result as any).result.id).toBe(request.id)
    await f.commands.advanceDelegation({ eventId: event.id, action: 'author', message: '重复命令不得重跑', skill: { ...skill, expectedRevision: 1 } }, signal())
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_request')).toHaveLength(1)
    expect(f.repository.revisions('case').some(item => item.kind === 'skill_registry_entry')).toBe(false)
  } finally { f.close() }
})

test('explicit locator extraction does not infer broad directories or historical access from ordinary prose', () => {
  expect(delegationSources('关注生产协调群，以后更正时更新')).toEqual([])
  expect(delegationSources('关注 feishu:oc_granted:om_anchor 的后续更正')).toEqual(['feishu:oc_granted:om_anchor'])
  expect(delegationSources('分析「业务数据/聊天记录」与 https://example.com/doc。')).toEqual(['https://example.com/doc', '业务数据/聊天记录'])
  expect(delegationSources('分析「业务数据/聊天记录/记录 1.docx」和 "./聊天记录/记录 2.docx"')).toEqual(['业务数据/聊天记录/记录 1.docx', './聊天记录/记录 2.docx'])
  const first = delegate({ message: '请从「业务数据/聊天记录/记录 1.docx」中理清验收更正，整理成 Skill。' })
  expect(repo.latest(first.caseId, first.caseId)!.value).toMatchObject({ title: '根据信息源挖掘潜在知识' })
  expect(currentDelegation(repo, first.caseId)!.value.sourceInputs).toEqual(['业务数据/聊天记录/记录 1.docx'])
})

test('natural-language root-prefixed paths resolve for directories and quoted single files without expanding scope', async () => {
  mkdirSync(join(root, 'inputs', 'chat')); writeFileSync(join(root, 'inputs', 'chat', 'round 1.txt'), '更正：按本轮实际选择收集记录。')
  const first = delegate({ source: 'inputs/chat\ninputs/chat/round 1.txt\ninputs/../outside' }), event = eventOf(first)
  for (const source of ['inputs/chat', 'inputs/chat/round 1.txt']) {
    await commands.advanceDelegation({ eventId: event.id, action: 'investigate', source, message: '读取授权来源' }, signal())
  }
  expect(new Set(repo.revisions(first.caseId).filter(item => item.kind === 'material').map(item => item.objectId)).size).toBe(1)
  mkdirSync(join(root, 'outside'))
  await expect(commands.advanceDelegation({ eventId: event.id, action: 'investigate', source: 'inputs/../outside', message: '不能越界' }, signal())).rejects.toThrow(/超出|找不到/)
})

test('one delegated workflow requests exact-version independent checks and isolated consumers without user stage buttons', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const msg = f.commands.delegate({ key: 'continue-goal', caseId: 'case', expectedRevision: 1, actor: 'operator', message: '继续独立核验与隔离试用，保留草案边界' })
    const event = f.repository.event('evt-' + domainDigest([msg.id, 'delegation.submitted']))!
    const operatorCheck = f.commands.requestSkillCheck({ key: 'operator-review', caseId: 'case', actor: 'operator', candidateRevisionId: candidate.id, expectedDigest: candidate.digest })
    await f.commands.advanceDelegation({ eventId: event.id, action: 'check', message: '正在核对规则的原件、推理和例外', check: { candidateRevisionId: candidate.id, expectedDigest: candidate.digest } }, signal())
    const request = f.repository.revisions('case').find(item => item.kind === 'skill_check_request')!
    expect(request.id).toBe(operatorCheck.id)
    expect(f.commands.requestSkillCheck({ key: 'different-auto-key', caseId: 'case', actor: 'delegation-coordinator', candidateRevisionId: candidate.id, expectedDigest: candidate.digest }, 'agent').id).toBe(request.id)
    const checkEvent = f.repository.event('evt-' + domainDigest([request.id, 'skill.check_requested']))!
    const ticketsRead = vi.spyOn(f.store.tickets, 'get')
    const routingInfo = await f.main('tacit_event', { eventId: checkEvent.id })
    expect(routingInfo).toMatchObject({ coverageNotComputed: true, routing: { role: 'skill_checker', triggerId: checkEvent.id } })
    expect(ticketsRead).not.toHaveBeenCalled()
    ticketsRead.mockRestore()
    f.runtime.engine.receive(domainTrigger(checkEvent))
    const checked = await f.main('tacit_route', { triggerId: checkEvent.id, decision: 'accept', role: 'skill_checker', title: '逐项核验', reason: '独立读取原件' }) as { ticketId: string }
    expect(checked.ticketId).not.toBe(author.ticket.id)
    await f.commands.advanceDelegation({ eventId: event.id, action: 'trial', message: '先做隔离诊断试用；尚未评分或发布', trial: { candidateRevisionId: candidate.id, expectedDigest: candidate.digest, mode: 'loaded', input: '陌生合成任务：条件不全，给出可执行下一步且不编造事实。' } }, signal())
    const trial = f.repository.revisions('case').find(item => item.kind === 'skill_trial_request')!
    const trialEvent = f.repository.event('evt-' + domainDigest([trial.id, 'skill.trial_requested']))!
    expect(delegationContext(f.repository, event.id).requestedWork).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestRevisionId: trial.id, triggerId: trialEvent.id, routing: 'not_accepted', role: 'skill_consumer' }),
    ]))
    expect(delegationSkillProgress(f.repository, 'case', [candidate], f.repository.revisions('case'))[0]!.trials).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestRevisionId: trial.id, triggerId: trialEvent.id, routing: 'not_accepted' }),
    ]))
    f.runtime.engine.receive(domainTrigger(trialEvent))
    const consumed = await f.main('tacit_route', { triggerId: trialEvent.id, decision: 'accept', role: 'skill_consumer', title: '隔离试用', reason: '使用固定陌生输入' }) as { ticketId: string }
    expect(delegationSkillProgress(f.repository, 'case', [candidate], f.repository.revisions('case'))[0]!.trials).toEqual(expect.arrayContaining([
      expect.objectContaining({ requestRevisionId: trial.id, routing: 'accepted' }),
    ]))
    expect(consumed.ticketId).not.toBe(checked.ticketId); expect(consumed.ticketId).not.toBe(author.ticket.id)
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_check_request')).toHaveLength(1)
    expect(f.repository.revisions('case').some(item => item.kind === 'skill_registry_entry')).toBe(false)
  } finally { f.close() }
})

test('policy reassessment and legacy false acceptance never hide an unstarted exact consumer request', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const goal = f.commands.delegate({ key: 'policy-route-goal', caseId: 'case', expectedRevision: 1, actor: 'operator', message: '继续独立核验与隔离试用' })
    const event = f.repository.event('evt-' + domainDigest([goal.id, 'delegation.submitted']))!
    const trial = f.commands.requestSkillTrial({ key: 'policy-trial', caseId: 'case', actor: 'operator', candidateRevisionId: candidate.id,
      expectedDigest: candidate.digest, mode: 'loaded', input: '合成隔离任务，保留未知，不执行业务操作。' })
    const triggerId = 'evt-' + domainDigest([trial.id, 'skill.trial_requested'])
    // Preserve an old erroneous accepted receipt with no Engine ticket.
    f.write('legacy-false-acceptance', 'delegation_message', { schema: 'deeptacit.delegation-message.v1', role: 'assistant', text: '历史错误回执',
      routing: { delegationRevisionId: currentDelegation(f.repository, 'case')!.revision.id, triggerId, role: 'skill_consumer', status: 'accepted', code: 'accepted', reason: '历史错误' } })
    const pending = () => {
      expect(delegationContext(f.repository, event.id).requestedWork).toContainEqual(expect.objectContaining({ requestRevisionId: trial.id, routing: 'not_accepted' }))
      expect(delegationSkillProgress(f.repository, 'case', [candidate], f.repository.revisions('case'))[0]!.trials)
        .toContainEqual(expect.objectContaining({ requestRevisionId: trial.id, routing: 'not_accepted' }))
      const actions = delegationActions(f.repository, event.id)
      expect(actions.nextActions).toContainEqual(expect.objectContaining({ tool: 'tacit_route', arguments: expect.objectContaining({ triggerId }) }))
      expect(actions.waitingFor.some(item => item.requestRevisionId === trial.id)).toBe(false)
    }
    pending()
    f.runtime.engine.receive(domainTrigger(f.repository.event(triggerId)!))
    f.runtime.engine.evaluateDue()
    expect(f.runtime.engine.candidate(triggerId)).toBeDefined()
    f.policy.version = 'changed-after-eval-start'
    const route = { triggerId, decision: 'accept', role: 'skill_consumer', title: '隔离试用', reason: '承接原请求' }
    expect(await f.main('tacit_route', route)).toMatchObject({ kind: 'unavailable', reason: [{ code: 'policyChanged' }] })
    expect(f.repository.skillRequestTicket('case', trial.id)).toBeUndefined()
    const receipt = f.repository.revisions('case').findLast(item => (item.value as any).routing?.code === 'engine_policy_changed')!
    expect(receipt.value).toMatchObject({ routing: { status: 'blocked' } })
    expect((receipt.value as any).routing).not.toHaveProperty('ticketId')
    pending()
    f.runtime.engine.evaluateDue()
    const accepted = await f.main('tacit_route', route) as { kind: string; ticketId: string }
    expect(accepted.kind).toBe('accept')
    expect(f.repository.skillRequestTicket('case', trial.id)?.id).toBe(accepted.ticketId)
    expect(delegationActions(f.repository, event.id).waitingFor).toContainEqual(expect.objectContaining({ requestRevisionId: trial.id, ticketId: accepted.ticketId }))
    expect(delegationContext(f.repository, event.id).requestedWork).toContainEqual(expect.objectContaining({ requestRevisionId: trial.id, routing: 'accepted', ticketId: accepted.ticketId }))
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_trial_request')).toHaveLength(1)
    expect((await f.main('tacit_route', route) as { ticketId: string }).ticketId).toBe(accepted.ticketId)
  } finally { f.close() }
})

test('coordinator action view advances a saved candidate to one independent check without rereading history or polling accepted work', async () => {
  const f = skillFixture({ modern: true })
  try {
    const goal = f.commands.delegate({ key: 'action-goal', caseId: 'case', expectedRevision: 1, actor: 'operator', message: '编制可试用的 Skill' })
    const event = f.repository.event('evt-' + domainDigest([goal.id, 'delegation.submitted']))!
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: 'main' } as never, undefined, false, f.commands)
    const read = tools.find(item => item.name === 'tacit_delegation')!
    const overview = await read.execute(read.schema.parse({ eventId: event.id }), signal()) as ReturnType<typeof delegationActions>
    expect(overview.schema).toBe('deeptacit.delegation-actions.v1')
    expect(overview).not.toHaveProperty('conversation')
    expect(overview).not.toHaveProperty('knowledge')
    const action = overview.nextActions.find(item => item.tool === 'tacit_advance')!
    expect(action.arguments).toMatchObject({ action: 'check', check: { candidateRevisionId: candidate.id, expectedDigest: candidate.digest } })
    expect(overview.nextActions.some(item => item.arguments.role === 'skill_author')).toBe(false)
    const advance = tools.find(item => item.name === action.tool)!
    await advance.execute(advance.schema.parse(action.arguments), signal())
    const next = delegationActions(f.repository, event.id)
    const route = next.nextActions.find(item => item.arguments.role === 'skill_checker')!
    expect(route).toBeDefined()
    expect(next.nextActions.some(item => item.arguments.action === 'check')).toBe(false)
    const checkEvent = f.repository.event(String(route.arguments.triggerId))!
    f.runtime.engine.receive(domainTrigger(checkEvent))
    await f.main(route.tool, route.arguments)
    const waiting = delegationActions(f.repository, event.id)
    expect(waiting.nextActions).toEqual([])
    expect(waiting.waitingFor).toEqual([expect.objectContaining({ ticketId: expect.any(String) })])
    const snapshot = f.repository.revisions('case').length
    expect(delegationActions(f.repository, event.id)).toEqual(waiting)
    expect(f.repository.revisions('case')).toHaveLength(snapshot)
    expect(waiting.notice).toContain('end this turn')
    expect(waiting).not.toHaveProperty('output')
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_check_request')).toHaveLength(1)
    // Historical installations have real Engine tasks/bindings but no newer routing receipt.
    const original = f.repository.revisions.bind(f.repository)
    const reads = vi.spyOn(f.repository, 'revisions').mockImplementation(caseId => original(caseId).filter(item =>
      item.kind !== 'delegation_message' || !(item.value as { routing?: unknown }).routing))
    try {
      const old = delegationActions(f.repository, event.id)
      expect(old.nextActions).toEqual([])
      expect(old.waitingFor).toEqual(waiting.waitingFor)
      expect(delegationContext(f.repository, event.id).requestedWork).toContainEqual(expect.objectContaining({
        triggerId: checkEvent.id, routing: 'accepted', ticketId: waiting.waitingFor[0]!.ticketId,
      }))
      expect(f.repository.skillRequestTicket('other-case', String(old.waitingFor[0]!.requestRevisionId))).toBeUndefined()
    } finally { reads.mockRestore() }
    const duplicate = f.commands.requestSkillCheck({ key: 'legacy-duplicate-review', caseId: 'case', actor: 'operator',
      candidateRevisionId: candidate.id, expectedDigest: candidate.digest })
    const duplicateState = delegationActions(f.repository, event.id)
    expect(duplicateState.nextActions).toEqual([])
    expect(duplicateState.waitingFor).toContainEqual(expect.objectContaining({ requestRevisionId: duplicate.id,
      relatedRequestRevisionId: waiting.waitingFor[0]!.requestRevisionId,
      state: 'existing_equivalent_review_use_original_result_or_recovery' }))
  } finally { f.close() }
})

test('action hints cannot expand a paused or revoked delegation and do not return old-goal requests', () => {
  const first = delegate(), event = eventOf(first)
  const mandate = currentDelegation(repo, first.caseId)!.value.mandateId
  repo.write({ key: 'stale-request', caseId: first.caseId, objectId: 'stale-skill', kind: 'skill_request', expectedRevision: 0,
    inputSnapshot: 'synthetic', actor: 'synthetic', origin: 'user', value: {} })
  const changed = delegate({ key: 'new-goal', caseId: first.caseId, expectedRevision: 1, message: '目标变更：只分析版本，不编制 Skill' })
  expect(delegationActions(repo, eventOf(changed).id).nextActions).toEqual([])
  expect(() => delegationActions(repo, event.id)).toThrow('委托已更新')
  const current = currentDelegation(repo, first.caseId)!
  repo.revoke(current.value.mandateId)
  expect(() => delegationActions(repo, eventOf(changed).id)).toThrow('没有有效')
  expect(repo.mandate(mandate)).toBeDefined()
})

test('an unchanged rejected route is preserved as a local blocker without being offered for repeated dispatch', async () => {
  const f = skillFixture({ modern: true })
  try {
    const goal = f.commands.delegate({ key: 'blocked-route-goal', caseId: 'case', expectedRevision: 1, actor: 'operator', message: '编制并核验 Skill' })
    const event = f.repository.event('evt-' + domainDigest([goal.id, 'delegation.submitted']))!
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const request = f.commands.requestSkillCheck({ key: 'stale-check', caseId: 'case', actor: 'operator',
      candidateRevisionId: candidate.id, expectedDigest: candidate.digest })
    const trigger = f.repository.event('evt-' + domainDigest([request.id, 'skill.check_requested']))!
    f.write('source', 'material', { ...f.source.value as object, hash: domainDigest('changed original') })
    f.runtime.engine.receive(domainTrigger(trigger))
    await expect(f.main('tacit_route', { triggerId: trigger.id, decision: 'accept', role: 'skill_checker', title: '确切核验', reason: '核对版本' })).rejects.toThrow()
    const actions = delegationActions(f.repository, event.id)
    expect(actions.nextActions.some(item => item.arguments.triggerId === trigger.id)).toBe(false)
    expect(actions.blockedWork).toContainEqual(expect.objectContaining({ triggerId: trigger.id, requestRevisionId: request.id }))
    expect(f.repository.skillRequestTicket('case', request.id)).toBeUndefined()
    expect(delegationActions(f.repository, event.id)).toEqual(actions)
  } finally { f.close() }
})

test('conversation acquisition uses the latest live index instead of a superseded permission failure', () => {
  const first = delegate({ source: 'feishu-chat:oc_fixture:om_anchor' }), caseId = first.caseId
  const write = (objectId: string, coverage: string, historical = false) => repo.write({ key: objectId, caseId, objectId, kind: 'material', expectedRevision: 0,
    inputSnapshot: objectId, actor: 'human', origin: 'user', value: { id: objectId, kind: 'json', paths: ['feishu-chat://oc_fixture'], coverage, historical, warnings: [] } })
  write('old-permission-index', 'permission_required', true)
  const actual = write('new-successful-index', 'partial')
  expect(delegationActions(repo, eventOf(first).id).conversationSources).toEqual([expect.objectContaining({ materialRevisionId: actual.id, coverage: 'partial' })])
})

test('coordinator refines a new work title from fresh knowledge and finalizes only on a later independently supported round', async () => {
  const { caseId } = delegate()
  const workspace = new DomainWorkspace(runtime, repo, ledger)
  const initial = workspace.workCase('local', caseId)!
  const current = repo.latest(caseId, caseId)!
  const material = {
    id: 'topic-source', title: '图谱材料', hash: 'original', parents: [], regions: [
      { id: 'r1', locator: 'section:1', text: '本批工作记录覆盖半导体芯片设计。' },
      { id: 'r2', locator: 'section:2', text: '项目使用 AI 推导芯片结构与设计约束。' },
      { id: 'r3', locator: 'section:3', text: '另一案例通过 AI 评估芯片设计方案并迭代优化。' },
    ],
  }
  const mandateId = 'naming-mandate'
  repo.authorize({ id: mandateId, caseId, sourceIds: [material.id], operations: ['read', 'propose', 'verify'],
    objective: initial.objective, budgetId: ledger.forCase(caseId)[0]!.id, actor: 'operator', active: true })
  repo.write({ key: 'title-scope', caseId, objectId: caseId, kind: 'case', expectedRevision: current.revision,
    inputSnapshot: current.inputSnapshot, actor: 'operator', origin: 'user', value: { ...(current.value as object), mandateId } })
  repo.write({ key: 'topic-source', caseId, objectId: material.id, kind: 'material', expectedRevision: 0,
    actor: 'operator', origin: 'user', inputSnapshot: material.hash, value: material })
  const workVersion = workspace.workCase('local', caseId)!.revision
  const inputSnapshot = materialSnapshot(repo, caseId, [material.id])
  Object.defineProperty(runtime, 'masterId', { value: 'case-coordinator' })
  const titleTool = (id: string) => domainTools(runtime, repo, {} as never, { id } as never, undefined, false, commands)
    .find(tool => tool.name === 'tacit_case_name')!
  const reviewTool = titleTool('case-coordinator')
  const call = (raw: object) => reviewTool.execute(reviewTool.schema.parse(raw), signal())
  function candidate(key: string, title: string, region: typeof material.regions[number], withRead = true) {
    const actor = 'investigator-' + key
    const note = { key, title, statement: region.text, citations: [{ sourceId: material.id, regionId: region.id, quote: region.text }],
      counterEvidence: [], relation: 'new', scope: {} }
    const knowledge = repo.write({ key: 'finding-' + key, caseId, objectId: 'finding-' + key, kind: 'knowledge', expectedRevision: 0,
      actor, origin: 'agent', inputSnapshot, value: note })
    const readId = 'read-' + key
    if (withRead) store.db.prepare('INSERT INTO tacit_read_receipt VALUES (?,?,?)').run(readId, caseId,
      JSON.stringify({ sessionId: actor, inputSnapshot, sourceId: material.id, locator: region.locator, contentHash: domainDigest(region.text) }))
    const revision = repo.write({ key, caseId, objectId: key, kind: 'candidate', expectedRevision: 0, actor, origin: 'agent', inputSnapshot,
      value: { inputSourceIds: [material.id], output: { matters: [], knowledge: [note], artifacts: [], questions: [], limitations: [] },
        componentRevisionIds: [knowledge.id], readReceiptIds: [readId] },
      event: { kind: 'candidate.submitted', mandateId, actor, source: 'agent', summary: title } })
    return { revision, note, knowledgeId: knowledge.id, eventId: 'evt-' + domainDigest([revision.id, 'candidate.submitted']) }
  }
  const raw = (item: ReturnType<typeof candidate>, expectedRevision: number, title: string, action = 'refine') =>
    ({ eventId: item.eventId, expectedRevision, title, action, reason: '已核读的案例支持该主题。', knowledgeRevisionIds: [item.knowledgeId] })

  const unread = candidate('unread', '无阅读回执', material.regions[0]!, false)
  expect(delegationActions(repo, unread.eventId).naming).toBeUndefined()
  await expect(call(raw(unread, 1, '无阅读回执'))).rejects.toThrow('实质新增')
  const broad = candidate('broad', '半导体芯片设计', material.regions[0]!)
  expect(delegationActions(repo, broad.eventId).naming).toMatchObject({ title: '根据信息源挖掘潜在知识', mayFinalize: false })
  const unauthorized = titleTool('another-case-coordinator')
  await expect(unauthorized.execute(unauthorized.schema.parse(raw(broad, 1, '半导体芯片设计')), signal())).rejects.toThrow('仅当前事项')
  await call(raw(broad, 1, '半导体芯片设计'))
  await call(raw(broad, 1, '半导体芯片设计'))
  expect(workspace.workCase('local', caseId)).toMatchObject({ title: '半导体芯片设计', titleRevision: 2, revision: workVersion })
  const duplicate = candidate('duplicate', '重复材料', material.regions[0]!)
  expect(delegationActions(repo, duplicate.eventId).naming).toBeUndefined()
  await expect(call(raw(duplicate, 2, '重复材料'))).rejects.toThrow('实质新增')
  const focused = candidate('focused', 'AI设计芯片', material.regions[1]!)
  await call(raw(focused, 2, 'AI设计芯片'))

  const stable = candidate('stable', 'AI设计芯片', material.regions[2]!)
  await expect(call(raw(stable, 3, 'AI设计芯片', 'finalize'))).rejects.toThrow('独立核验')
  const contradicted = repo.write({ key: 'contradicted', caseId, objectId: 'verification-' + stable.revision.id, kind: 'verification',
    expectedRevision: 0, actor: 'independent-verifier', origin: 'agent', inputSnapshot,
    value: { candidateRevisionId: stable.revision.id, verdict: 'contradicted', checks: [{ group: 'knowledge', key: stable.note.key,
      verdict: 'contradicted', reasoning: '资料给出反例', citations: stable.note.citations }] },
    event: { kind: 'verification.submitted', mandateId, actor: 'independent-verifier', source: 'agent', summary: '发现反例' } })
  const negative = { ...stable, eventId: 'evt-' + domainDigest([contradicted.id, 'verification.submitted']) }
  expect(delegationActions(repo, negative.eventId).naming).toBeUndefined()
  await expect(call(raw(negative, 3, 'AI设计芯片', 'finalize'))).rejects.toThrow('实质新增')
  const verified = repo.write({ key: 'verified', caseId, objectId: 'verification-' + stable.revision.id, kind: 'verification',
    expectedRevision: 1, actor: 'independent-verifier', origin: 'agent', inputSnapshot,
    value: { candidateRevisionId: stable.revision.id, verdict: 'supported', checks: [{ group: 'knowledge', key: stable.note.key,
      verdict: 'supported', reasoning: '独立核对原文后支持该判断', citations: stable.note.citations }] },
    event: { kind: 'verification.submitted', mandateId, actor: 'independent-verifier', source: 'agent', summary: '核验结束' } })
  const review = { ...stable, eventId: 'evt-' + domainDigest([verified.id, 'verification.submitted']) }
  expect(delegationActions(repo, review.eventId).naming?.mayFinalize).toBe(true)
  await call(raw(review, 3, 'AI设计芯片', 'finalize'))
  expect(caseName(repo, caseId)?.value.state).toBe('final')
  expect(workspace.workCase('local', caseId)).toMatchObject({ title: 'AI设计芯片', titleRevision: 4, revision: workVersion, objective: initial.objective })
  const afterFinal = candidate('after-final', '另一个主题', material.regions[2]!)
  expect(delegationActions(repo, afterFinal.eventId).naming).toBeUndefined()
  expect(caseNameHistory(repo, caseId).map(item => item.state)).toEqual(['final', 'focused', 'focused', 'exploring'])
})

test('saving a stale settings form preserves an automatically changed title, while edits take manual precedence', () => {
  const { caseId } = delegate()
  const workspace = new DomainWorkspace(runtime, repo, ledger)
  const first = workspace.workCase('local', caseId)!
  const name = caseName(repo, caseId)!
  repo.write({ key: 'simulate-title-update', caseId, objectId: name.revision.objectId, kind: 'case_title', expectedRevision: 1,
    actor: 'coordinator', origin: 'agent', inputSnapshot: 'title-only', value: { title: 'AI设计芯片', state: 'focused', reason: '命名依据' } })
  const base = { action: 'save', caseId, expectedRevision: first.revision, expectedTitleRevision: first.titleRevision, actor: 'operator',
    title: first.title, objective: first.objective, scope: first.scope, note: '保存设置' }
  workspace.save('local', { ...base, key: 'stale-settings' })
  expect(workspace.workCase('local', caseId)?.title).toBe('AI设计芯片')
  workspace.save('local', { ...base, expectedRevision: workspace.workCase('local', caseId)!.revision, key: 'explicit-title', title: '我的芯片研究' })
  expect(caseName(repo, caseId)?.value).toMatchObject({ title: '我的芯片研究', state: 'manual' })
})
