import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { caseControlStatus, controlCase } from '../src/tacit/domain/case-control.ts'
import { caseControlRecord, caseIsStopped, assertCaseRunning } from '../src/tacit/domain/case-control-state.ts'
import { domainTrigger, installDomainIngest, tacitSource } from '../src/tacit/domain/source.ts'
import { currentDelegation, setDelegationState } from '../src/tacit/domain/delegation.ts'
import { authorizeTransientRecovery } from '../src/tacit/domain/model-recovery.ts'
import { investigationPolicy } from '../src/tacit/domain/policy.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { renderCurrentWorkStatus, type WorkbenchStatus } from '../src/tacit/workbench-status.ts'
import { acceptsCaseStatus, attachCaseControl } from '../src/client/case-control.ts'
import { statusText } from '../src/tacit/domain/workbench-view.ts'

let root: string, store: Store, repo: DomainRepository, ledger: BudgetLedger, runtime: Runtime, engine: Engine, commands: DomainCommands, caseId: string
let serial: number, activity: Map<string, { running: boolean; turn?: number; inputEventIds?: string[] }>, stopping: Set<string>
const start = vi.fn(), stop = vi.fn(), enqueue = vi.fn(), interrupt = vi.fn(), withdraw = vi.fn()
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tacit-case-control-')); serial = 0
  store = new Store(join(root, 'store.sqlite')); repo = new DomainRepository(store, { enqueue }); ledger = new BudgetLedger(store)
  activity = new Map(); stopping = new Set(); vi.clearAllMocks()
  const policy: Policy = { version: 'fixture', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true,
    gate: trigger => caseIsStopped(repo, String(trigger.meta.caseId)) ? { admissible: false, reason: 'case_stopped' } : { admissible: true, strength: 'explicit', basis: { via: 'addressed', addressed: 'direct', scope: trigger.meta } },
    revalidate: mandate => !caseIsStopped(repo, String(mandate.basis.scope?.caseId)) }
  engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
    assessor: { request() {} }, executor: { start, stop, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  runtime = { store, engine, masterId: 'main', effects: { enqueue }, executor: { stopPending: (id: string) => stopping.has(id) },
    sessions: { activity: (id: string) => activity.get(id) ?? { running: false }, interrupt, withdrawRelays: withdraw, pendingRelayTriggers: () => [] },
    machine: { stateDir: root }, lifetime: new AbortController().signal } as unknown as Runtime
  commands = new DomainCommands(runtime, repo, ledger, root)
  caseId = commands.delegate({ key: 'goal', expectedRevision: 0, actor: 'human', message: '合成停止事项测试，编制 Skill' }).caseId
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); vi.unstubAllGlobals() })
function command(action: 'stop' | 'resume', overrides: object = {}) {
  return { key: 'control-' + serial++, caseId, action, expectedDigest: caseControlStatus(runtime, repo, ledger, caseId).digest, actor: 'human', ...overrides }
}
function task(role: string, sourceCase = caseId, running = true) {
  const delegation = currentDelegation(repo, sourceCase)!
  const revision = repo.write({ key: 'task-' + serial++, caseId: sourceCase, objectId: 'task-' + serial, kind: 'matter', expectedRevision: 0,
    inputSnapshot: 'fixed', actor: 'human', origin: 'user', value: {}, event: { kind: 'investigation.requested', mandateId: delegation.value.mandateId, source: 'user', actor: 'human', summary: role } })
  const event = repo.event('evt-' + domainDigest([revision.id, 'investigation.requested']))!
  engine.receive(domainTrigger(event)); const result = engine.decide(event.id, { kind: 'accept', title: role, scope: role, name: role, reason: '合成' })
  const ticket = store.tickets.get(result.ticketId!)!
  if (running) engine.assignmentStarted(ticket.id, ticket.assignments.at(-1)!.id)
  return ticket
}
function unknown(id: string, sessionId: string, sourceCase = caseId, dispatchedOnly = false) {
  const budget = ledger.forCase(sourceCase)[0]!
  ledger.reserve({ callId: id, caseId: sourceCase, budgetId: budget.id, sessionId }, 1, 1)
  ledger.dispatch(id, 'fixture', 'fixture'); if (!dispatchedOnly) ledger.unknown(id)
}

test('one durable stop fences all case roles and queued tickets, preserves another case, original history and checkpoints', () => {
  const other = commands.delegate({ key: 'other', expectedRevision: 0, actor: 'human', message: '另一个独立事项' }).caseId
  const tasks = ['skill_author', 'skill_checker', 'skill_consumer'].map(role => task(role)), queued = task('investigator', caseId, false), unrelated = task('skill_author', other)
  const old = task('verifier'); engine.stopTicket(old.id, 'earlier manual stop')
  const original = repo.revisions(caseId).map(r => JSON.stringify(r)), otherHistory = repo.revisions(other).map(r => r.id)
  const checkpoint = repo.write({ key: 'checkpoint', caseId, objectId: 'checkpoint', kind: 'artifact', expectedRevision: 0, inputSnapshot: 'fixed', actor: 'human', origin: 'user', value: { saved: 102, total: 154 } })
  unknown('old-failure', workerSessionId(tasks[0]!.id)); const originalCall = ledger.call('old-failure')!
  stop.mockClear()
  const input = command('stop'), receipt = controlCase(runtime, repo, ledger, input)
  expect(controlCase(runtime, repo, ledger, input)).toEqual(receipt)
  for (const ticket of [...tasks, queued]) expect(store.tickets.get(ticket.id)?.ended).toMatchObject({ by: 'human', outcome: 'stopped' })
  expect(stop).toHaveBeenCalledTimes(4); expect(store.tickets.get(unrelated.id)?.ended).toBeUndefined()
  expect(repo.revisions(other).map(r => r.id)).toEqual(otherHistory)
  expect(repo.revisions(caseId).slice(0, original.length).map(r => JSON.stringify(r))).toEqual(original)
  expect(repo.revision(checkpoint.id)).toEqual(checkpoint); expect(ledger.call('old-failure')).toEqual(originalCall)
  expect(caseIsStopped(new DomainRepository(store, { enqueue }), caseId)).toBe(true)
  expect(caseControlStatus(runtime, repo, ledger, caseId)).toMatchObject({ phase: 'stopped', pendingUnknown: 1 })
  expect(currentDelegation(repo, caseId)?.value.state).toBe('paused'); expect(interrupt).not.toHaveBeenCalled()
  expect(() => setDelegationState(repo, { key: 'bypass', caseId, expectedRevision: currentDelegation(repo, caseId)!.revision.revision, state: 'active', actor: 'human' })).toThrow('事项已停止')
  expect(() => commands.delegate({ key: 'ordinary-continue', caseId, expectedRevision: repo.latest(caseId, caseId)!.revision, actor: 'human', message: '继续' })).toThrow('事项已停止')
  expect(() => repo.write({ key: 'late', caseId, objectId: 'late', kind: 'artifact', expectedRevision: 0, inputSnapshot: 'fixed', actor: 'worker', origin: 'agent', value: {} })).toThrow('事项已停止')
  expect(() => repo.write({ key: 'fake-control', caseId: other, objectId: 'case-execution-control', kind: 'artifact', expectedRevision: 0, inputSnapshot: 'fixed', actor: 'worker', origin: 'agent', value: {} })).toThrow('用户明确操作')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'old-failure')).toBe(false)
  expect(() => engine.resumeStoppedTicket(tasks[0]!.id, 'bypass')).toThrow()
})

test('stopping waits for native worker, background drain and unsettled call; reading status never retries or authorizes', () => {
  const ticket = task('skill_checker'), session = workerSessionId(ticket.id)
  activity.set(session, { running: true }); stopping.add(ticket.id); unknown('inflight', session, caseId, true)
  controlCase(runtime, repo, ledger, command('stop')); expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopping')
  expect(() => controlCase(runtime, repo, ledger, command('resume'))).toThrow('正在停止')
  activity.set(session, { running: false }); expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopping')
  stopping.clear(); expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopping')
  ledger.unknown('inflight'); const snapshot = JSON.stringify(ledger.calls(caseId)); start.mockClear()
  for (let i = 0; i < 5; i++) expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopped')
  expect(JSON.stringify(ledger.calls(caseId))).toBe(snapshot); expect(start).not.toHaveBeenCalled()
})

test('resume restores only this stop snapshot in original Sessions and keeps unknown records behind explicit confirmation', () => {
  const ticket = task('skill_author'), second = task('skill_checker'), previous = task('verifier'); engine.stopTicket(previous.id, 'old stop')
  const beforeAssignments = ticket.assignments.map(a => a.id), session = workerSessionId(ticket.id)
  unknown('worker-unknown', session); unknown('main-unknown', 'main'); unknown('later-unknown', workerSessionId(second.id), caseId, true)
  controlCase(runtime, repo, ledger, command('stop')); start.mockClear()
  const stale = command('resume', { confirmation: 'retain-unknown-and-continue' })
  ledger.unknown('later-unknown')
  expect(() => controlCase(runtime, repo, ledger, command('resume'))).toThrow('确认保留')

  expect(() => controlCase(runtime, repo, ledger, stale)).toThrow('状态已变化')
  const resume = command('resume', { confirmation: 'retain-unknown-and-continue' }), receipt = controlCase(runtime, repo, ledger, resume)
  expect(controlCase(runtime, repo, ledger, resume)).toEqual(receipt); expect(start).toHaveBeenCalledTimes(2)
  const restored = store.tickets.get(ticket.id)!
  expect(restored.ended).toBeUndefined(); expect(restored.assignments.slice(0, -1).map(a => a.id)).toEqual(beforeAssignments)
  expect(workerSessionId(restored.id)).toBe(session); expect(store.tickets.get(previous.id)?.ended?.outcome).toBe('stopped')
  for (const id of ['worker-unknown', 'main-unknown', 'later-unknown']) expect(ledger.call(id)).toMatchObject({ state: 'unknown', retryAuthorization: { actor: 'human' } })
  expect(currentDelegation(repo, caseId)?.value.state).toBe('active'); expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('active')
})

test('exact coordinator cancellation preserves unrelated queued input and subsequent turns do not keep this case stopping', () => {
  const message = repo.revisions(caseId).find(r => r.kind === 'delegation_message')!, eventId = 'evt-' + domainDigest([message.id, 'delegation.submitted'])
  activity.set('main', { running: true, turn: 7, inputEventIds: [eventId] })
  controlCase(runtime, repo, ledger, command('stop'))
  expect(interrupt).toHaveBeenCalledWith('main', true); expect(withdraw).toHaveBeenCalledTimes(1)
  expect(withdraw.mock.calls[0]![1](eventId)).toBe(true); expect(withdraw.mock.calls[0]![1]('other-event')).toBe(false)
  expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopping')
  activity.set('main', { running: true, turn: 8, inputEventIds: ['other-event'] })
  expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopped')
})

test('stopping an isolated coordinator does not interrupt another case or its shared historical session', () => {
  Object.assign(runtime, { coordinatorId: (id: string) => id === caseId ? 'coordinator-a' : 'coordinator-b' })
  activity.set('coordinator-a', { running: true, turn: 1 })
  activity.set('coordinator-b', { running: true, turn: 2 })
  activity.set('main', { running: true, turn: 3, inputEventIds: ['unrelated'] })
  controlCase(runtime, repo, ledger, command('stop'))
  expect(interrupt.mock.calls).toEqual([['coordinator-a', true]])
  expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopping')
  activity.set('coordinator-a', { running: false })
  expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopped')
})

test('stopped source events cannot dispatch; explicit resume replays arrivals without re-importing originals or reviving accepted origins', async () => {
  const ticket = task('skill_author'); controlCase(runtime, repo, ledger, command('stop'))
  const delegation = currentDelegation(repo, caseId)!, write = repo.write({ key: 'new-material', caseId, objectId: 'new-material', kind: 'artifact', expectedRevision: 0, inputSnapshot: 'frozen',
    actor: 'human', origin: 'user', value: { existingOriginal: true }, event: { kind: 'material.changed', mandateId: delegation.value.mandateId, source: 'material', actor: 'human', summary: '新增授权原件' } })
  const eventId = 'evt-' + domainDigest([write.id, 'material.changed']), event = repo.event(eventId)!, received = vi.fn()
  let ingest!: (input: { source: string; eventId: string }) => Promise<void>
  installDomainIngest({ handle: (_kind: string, handler: unknown) => { ingest = handler as typeof ingest } } as never, repo, received, () => false)
  await ingest({ source: 'tacit', eventId }); expect(received).not.toHaveBeenCalled()
  expect(tacitSource(repo).scope!({ meta: domainTrigger(event).meta }, {})).toMatchObject({ listened: false, reason: 'case_stopped' })
  enqueue.mockClear(); controlCase(runtime, repo, ledger, command('resume'))
  expect(enqueue.mock.calls.some(([kind, , value]) => kind === 'source_ingest' && value.eventId === eventId)).toBe(true)
  expect(caseControlRecord(repo, caseId)!.value.pendingTriggerIds).not.toContain(ticket.origin.triggerId)
  await ingest({ source: 'tacit', eventId }); expect(received).toHaveBeenCalledTimes(1)
  expect(repo.revision(write.id)?.value).toEqual({ existingOriginal: true })
})

test('failed cancellation transaction installs no fence, resumes no task and cannot cancel unrelated work', () => {
  task('skill_author'); vi.spyOn(engine, 'stopTicket').mockImplementation(() => { throw new Error('injected') })
  expect(() => controlCase(runtime, repo, ledger, command('stop'))).toThrow('injected')
  expect(caseIsStopped(repo, caseId)).toBe(false); expect(currentDelegation(repo, caseId)?.value.state).toBe('active'); expect(interrupt).not.toHaveBeenCalled()
})

test('policy gate and revalidation honor the durable fence, while another case remains admitted', () => {
  const settings = store.settings(); settings.sources.tacit = { enabled: true, config: {} }; settings.policy.rules = [{ id: 'case-investigation', enabled: true }] as never
  const message = repo.revisions(caseId).find(r => r.kind === 'delegation_message')!, event = repo.event('evt-' + domainDigest([message.id, 'delegation.submitted']))!, trigger = domainTrigger(event)
  const policy = investigationPolicy(repo, settings), gate = policy.gate(trigger, {} as never, [])
  expect(gate.admissible).toBe(true); controlCase(runtime, repo, ledger, command('stop'))
  expect(policy.gate(trigger, {} as never, []).admissible).toBe(false)
  expect(policy.revalidate({ strength: 'explicit', basis: { scope: trigger.meta } } as never)).toBe(false)
  expect(() => assertCaseRunning(repo, caseId)).toThrow('事项已停止')
})
function view(phase: 'active' | 'stopping' | 'stopped' = 'active', revision = 2): WorkbenchStatus {
  return { caseId: 'case', title: phase === 'active' ? '进行中' : phase === 'stopping' ? '正在停止' : '已停止', description: '合成状态', tone: phase === 'active' ? 'running' : 'paused', configured: true,
    needsRevalidation: false, revalidationCount: 0, activities: [], caseControl: { phase, revision, digest: 'a'.repeat(64), pendingUnknown: 0, canControl: true } }
}
function documentFor(status = view()) { return new JSDOM('<main>' + renderCurrentWorkStatus(status) + '</main>', { url: 'http://127.0.0.1:4324/tacit/workbench?case=case' }).window.document }

test('button immediately shows stopping; stale polls cannot replace it; server confirmation exposes stopped and continue without navigation', async () => {
  const document = documentFor(), refresh = vi.fn(), notice = vi.fn(), deferred = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', vi.fn(() => deferred.promise))
  const cleanup = attachCaseControl(document, refresh, notice), button = document.querySelector<HTMLButtonElement>('button')!
  button.click(); button.click(); expect(button.textContent).toBe('正在停止'); expect(button.disabled).toBe(true)
  expect(acceptsCaseStatus(document, view())).toBe(false); expect(fetch).toHaveBeenCalledTimes(1)
  const request = JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string)
  expect(request).toMatchObject({ caseId: 'case', action: 'stop', expectedDigest: 'a'.repeat(64) })
  expect(request).not.toHaveProperty('actor')
  deferred.resolve(new Response(JSON.stringify({ control: view('stopped', 4).caseControl })))
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  expect(button.textContent).toBe('继续事项'); expect(document.querySelector('.dt-work-heading strong')?.textContent).toBe('已停止')
  expect(acceptsCaseStatus(document, view('active', 2))).toBe(false); expect(acceptsCaseStatus(document, view('stopping', 4))).toBe(false)
  expect(acceptsCaseStatus(document, view('active', 6))).toBe(true); expect(document.URL).toContain('?case=case'); cleanup()
})

test('resume unknown calls needs an explicit product confirmation, with dismiss and retry failure reported in a bubble callback', async () => {
  const status = view('stopped'); status.caseControl!.pendingUnknown = 3
  const document = documentFor(status), notice = vi.fn(), refresh = vi.fn(), confirm = vi.spyOn(document.defaultView!, 'confirm').mockReturnValue(false)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: '状态已变化' }), { status: 400 })))
  const cleanup = attachCaseControl(document, refresh, notice), button = document.querySelector<HTMLButtonElement>('button')!
  button.click(); expect(fetch).not.toHaveBeenCalled(); expect(confirm).toHaveBeenCalledWith(expect.stringContaining('3 笔'))
  confirm.mockReturnValue(true); button.click(); await vi.waitFor(() => expect(notice).toHaveBeenCalledWith('状态已变化'))
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string).confirmation).toBe('retain-unknown-and-continue')
  expect(button.textContent).toBe('继续事项'); expect(button.disabled).toBe(false); cleanup()
})

test('case stop status overrides misleading running activities and regular recovery links', () => {
  const result = statusText({ caseControl: view('stopped').caseControl } as never)
  expect(result).toMatchObject({ title: '已停止', tone: 'paused' })
  const html = renderCurrentWorkStatus({ ...view('stopping'), activities: [{ title: '旧的请求', role: '核验', state: 'running', step: '等待响应' }] })
  expect(html).toContain('正在停止'); expect(new JSDOM(html).window.document.querySelector('button')?.disabled).toBe(true)
})

test('stop fence and checkpoint survive a real database reopen and only explicit resume clears the fence', () => {
  controlCase(runtime, repo, ledger, command('stop'))
  const stopRevision = caseControlRecord(repo, caseId)!.revision.id
  store.close(); store = new Store(join(root, 'store.sqlite')); repo = new DomainRepository(store, { enqueue }); ledger = new BudgetLedger(store)
  Object.assign(runtime, { store })
  expect(caseControlRecord(repo, caseId)?.revision.id).toBe(stopRevision)
  expect(caseControlStatus(runtime, repo, ledger, caseId).phase).toBe('stopped')
  expect(() => assertCaseRunning(repo, caseId)).toThrow('事项已停止')
  controlCase(runtime, repo, ledger, command('resume'))
  expect(caseIsStopped(repo, caseId)).toBe(false); expect(repo.revision(stopRevision)?.value).toMatchObject({ action: 'stop' })
})

test('pending coordinator candidates are withdrawn and replayed once, while another case candidate remains intact', () => {
  const other = commands.delegate({ key: 'other-queued', expectedRevision: 0, actor: 'human', message: '其他事项排队' }).caseId
  const eventFor = (id: string) => { const message = repo.revisions(id).find(r => r.kind === 'delegation_message')!; return repo.event('evt-' + domainDigest([message.id, 'delegation.submitted']))! }
  const ownEvent = eventFor(caseId), otherEvent = eventFor(other)
  engine.receive(domainTrigger(ownEvent)); engine.receive(domainTrigger(otherEvent)); engine.evaluateDue()
  expect(engine.candidate(ownEvent.id)).toBeDefined(); expect(engine.candidate(otherEvent.id)).toBeDefined()
  controlCase(runtime, repo, ledger, command('stop'))
  expect(engine.candidate(ownEvent.id)).toBeUndefined(); expect(engine.candidate(otherEvent.id)).toBeDefined()
  expect(caseControlRecord(repo, caseId)?.value.pendingTriggerIds).toContain(ownEvent.id)
  controlCase(runtime, repo, ledger, command('resume'))
  expect(store.triggers.disposition(ownEvent.id)?.requeued).toBe(true)
  expect(store.tickets.list()).toHaveLength(0)
})


test('idle or interrupted work disables stop, while actual running work re-enables it and explicit stopped work remains resumable', () => {
  const idle = { ...view(), tone: 'warning', title: '任务受阻', caseControl: { ...view().caseControl!, canStop: false } }
  const doc = documentFor(idle)
  expect(doc.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
  expect(doc.querySelector('.dt-work-spinner')).toBeNull()
  expect(doc.querySelector('.dt-work-dot svg path')?.getAttribute('d')).toContain('m12 3')
  const running = documentFor({ ...view(), caseControl: { ...view().caseControl!, canStop: true } })
  expect(running.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false)
  expect(running.querySelector('.dt-work-spinner')).not.toBeNull()
  expect(documentFor({ ...view('stopped'), caseControl: { ...view('stopped').caseControl!, canStop: false } }).querySelector<HTMLButtonElement>('button')?.disabled).toBe(false)
})

test('case stop availability uses this case real execution, never unrelated main activity', () => {
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(false)
  activity.set('main', { running: true, inputEventIds: ['other-case'] })
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(false)
  const ticket = task('active-author')
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(true)
  engine.stopTicket(ticket.id, 'completed test')
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(false)
})


test('queued coordination blocked by a foreign unknown call does not leave an enabled stop on interrupted work', () => {
  const message = repo.revisions(caseId).find(r => r.kind === 'delegation_message')!
  const eventId = 'evt-' + domainDigest([message.id, 'delegation.submitted'])
  runtime.sessions.pendingRelayTriggers = (() => [eventId]) as never
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(true)
  ledger.configure({ id: 'inbox', caseId: 'feishu-inbox', mode: 'meter-only', maxCalls: 10, maxInputTokens: 100, maxOutputTokens: 100 })
  ledger.reserve({ callId: 'foreign-unknown', budgetId: 'inbox', caseId: 'feishu-inbox', sessionId: 'main' }, 1, 1)
  ledger.dispatch('foreign-unknown', 'fixture', 'fixture'); ledger.unknown('foreign-unknown')
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(false)
  const ticket = task('actually-executing')
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(true)
  engine.stopTicket(ticket.id, 'test done')
  expect(caseControlStatus(runtime, repo, ledger, caseId).canStop).toBe(false)
})
