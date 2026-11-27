import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { sharedCoordinatorRecoveryPlan, recoverSharedCoordinator, authorizeTransientRecovery, recoverModelTask, modelRecoveryPlans, modelRecoverySection, modelRecoveryGroups, recoverModelGroup } from '../src/tacit/domain/model-recovery.ts'
import { renderCurrentWorkStatus, type WorkbenchStatus } from '../src/tacit/workbench-status.ts'
import { delegationForm } from '../src/tacit/domain/delegation-view.ts'

let root: string, store: Store, repo: DomainRepository, ledger: BudgetLedger, runtime: Runtime, caseId: string, effects: Effects
const access = { principalId: 'human', principalLabel: '本机用户', roles: ['approver'] as const }
const signature = { principalId: 'human', principalLabel: '本机用户', peerId: 'browser', authenticator: 'harness-browser-session' as const,
  assurance: 'authenticated_local_operator' as const, signedAt: '2026-11-18T03:00:00.000Z' }
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tacit-model-recovery-')); mkdirSync(join(root, 'inputs'))
  store = new Store(join(root, 'store.sqlite')); effects = new Effects(store, new HealthBoard()); repo = new DomainRepository(store, effects); ledger = new BudgetLedger(store)
  runtime = { store, masterId: 'main', effects, sessions: { activity: () => ({ running: false }) }, machine: { stateDir: root }, lifetime: new AbortController().signal } as unknown as Runtime
  const commands = new DomainCommands(runtime, repo, ledger, join(root, 'inputs'))
  const result = commands.delegate({ key: 'goal', message: '从已有调查编制 Skill', actor: 'human', expectedRevision: 0 })
  caseId = result.caseId
  ledger.configure({ id: 'budget', caseId, mode: 'meter-only', maxCalls: 100, maxInputTokens: 10000, maxOutputTokens: 10000 })
})
afterEach(async () => { await effects.drain(); store.close(); rmSync(root, { recursive: true, force: true }) })
function unknown(id = 'main-unknown', sessionId = 'main', sourceCase = caseId, transport: object = {}) {
  if (sourceCase !== caseId) ledger.configure({ id: sourceCase, caseId: sourceCase, mode: 'meter-only', maxCalls: 100, maxInputTokens: 10000, maxOutputTokens: 10000 })
  ledger.reserve({ callId: id, caseId: sourceCase, budgetId: sourceCase === caseId ? 'budget' : sourceCase, sessionId }, 10, 5)
  ledger.dispatch(id, 'fixture', 'fixture', { protocol: 'responses', endpoint: 'https://example.invalid/v1/responses', digest: 'a'.repeat(64), generation: 'fixture-generation', policyEvents: [] })
  ledger.unknown(id, { transport: { code: 'network_error', firstAbortSource: 'none', stage: 'fetch_headers', networkCode: 'ECONNRESET', unsafeProviderText: 'never-render', ...transport } })
}
function command(overrides: object = {}) {
  return { key: 'recover', caseId, sessionId: 'main', expectedDigest: modelRecoveryPlans(runtime, repo, ledger, caseId)[0]!.digest,
    actor: access.principalLabel, signature, confirmation: 'retain-unknown-and-continue', ...overrides }
}

test('explicit browser recovery atomically retains unknown usage, records the actor and queues exactly one native main relay', () => {
  unknown(); const original = ledger.call('main-unknown')!, input = command()
  const result = recoverModelTask(runtime, repo, ledger, input, access)
  expect(ledger.call('main-unknown')).toMatchObject({ ...original, retryAuthorization: { actor: access.principalLabel } })
  expect(result.value).toMatchObject({ action: 'model_recovery', sessionId: 'main', callIds: ['main-unknown'], signature: { principalId: 'human' } })
  expect(effects.pending('relay')).toBe(true)
  const relays = store.db.prepare("SELECT value FROM effect WHERE kind='relay'").all()
  expect(relays).toHaveLength(1); expect(String(relays[0]!.value)).toContain(caseId)
  expect(String(relays[0]!.value)).toContain('tacit_delegation')
  expect(recoverModelTask(runtime, repo, ledger, input, access)).toEqual(result)
  expect(store.db.prepare("SELECT COUNT(*) n FROM effect WHERE kind='relay'").get()!.n).toBe(1)
  expect(ledger.calls(caseId)).toHaveLength(1) // No model call is made by the command itself.
  expect(modelRecoveryPlans(runtime, repo, ledger, caseId)).toHaveLength(0)
})

test('viewing recovery or sending an ordinary continue never grants unknown-call retry', () => {
  unknown(); const calls = JSON.stringify(ledger.calls(caseId))
  const html = modelRecoverySection(runtime, repo, ledger, caseId, 'csrf-token', access)
  const document = new JSDOM(html).window.document
  expect(document.querySelector('form')?.action).toContain('/tacit/recovery/continue-group')
  expect(document.querySelector('form button[type=submit]')?.textContent).toBe('授权并继续当前事项')
  expect(document.querySelectorAll('form')).toHaveLength(1)
  expect(document.querySelector('#model-recovery .dt-recovery-group')?.textContent).toContain('收到响应前连接中断')
  expect(document.querySelector<HTMLInputElement>('[name=confirmation]')?.checked).toBe(false)
  expect(document.querySelector('[name=confirmation][required]')).not.toBeNull()
  expect(document.querySelector<HTMLSelectElement>('[name=recoveryMode]')?.value).toBe('once')
  expect(document.body.textContent).not.toContain('never-render')
  expect(JSON.stringify(ledger.calls(caseId))).toBe(calls); expect(effects.pending('relay')).toBe(false)
  expect(() => recoverModelTask(runtime, repo, ledger, command({ confirmation: '继续' }), access)).toThrow()
  expect(ledger.call('main-unknown')!.retryAuthorization).toBeUndefined()
})

test('an explicit task allowance retains each unknown and permits exactly two later recoveries across ledger reload', () => {
  unknown(); const receipt = recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  expect(receipt.value).toMatchObject({ recoveryAllowance: { maxRecoveries: 2 } })
  expect(ledger.call('main-unknown')!.retryAuthorization).not.toHaveProperty('grantRevisionId')
  for (const id of ['later-one', 'later-two']) {
    unknown(id)
    expect(authorizeTransientRecovery(runtime, repo, new BudgetLedger(store), id)).toBe(true)
    expect(ledger.call(id)).toMatchObject({ state: 'unknown', retryAuthorization: { actor: access.principalLabel, grantRevisionId: receipt.id } })
    expect(authorizeTransientRecovery(runtime, repo, ledger, id)).toBe(false)
  }
  unknown('allowance-used-up')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'allowance-used-up')).toBe(false)
  expect(ledger.call('allowance-used-up')!.retryAuthorization).toBeUndefined()
  expect(() => ledger.reserve({ callId: 'not-permitted', budgetId: 'budget', caseId, sessionId: 'main' }, 1, 1)).toThrow('unresolved')
  const html = modelRecoverySection(runtime, repo, ledger, caseId, 'csrf', access)
  expect(html).toContain('之前的恢复已生效')
})

test('default once-only recovery never authorizes later failures and a later once-only choice replaces the old allowance', () => {
  unknown(); recoverModelTask(runtime, repo, ledger, command(), access)
  unknown('second')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'second')).toBe(false)
  recoverModelTask(runtime, repo, ledger, command({ key: 'bounded', recoveryMode: 'transient-2' }), access)
  unknown('third'); recoverModelTask(runtime, repo, ledger, command({ key: 'once-again' }), access)
  unknown('fourth'); expect(authorizeTransientRecovery(runtime, repo, ledger, 'fourth')).toBe(false)
})

test.each([
  { firstAbortSource: 'parent' }, { firstAbortSource: 'deadline' },
  { code: 'stream_failed', stage: 'sse_read', lastEventKind: 'error', providerErrorCode: 'context_length_exceeded' },
  { code: 'stream_failed', stage: 'sse_read', lastEventKind: 'error', providerErrorCode: 'invalid_api_key' },
  { code: 'invalid_response' }, { code: 'incomplete' }, { networkCode: 'ENOTFOUND' },
])('deterministic, cancellation and unsupported faults cannot consume an allowance: %j', diagnostic => {
  unknown(); recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  unknown('not-transient', 'main', caseId, diagnostic)
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'not-transient')).toBe(false)
  expect(ledger.call('not-transient')!.retryAuthorization).toBeUndefined()
})

test.each([
  { code: 'stream_failed', stage: 'sse_read', lastEventKind: 'error' },
  { code: 'provider_http', httpStatus: 503 },
])('a matching bounded grant covers a transient upstream fault: %j', diagnostic => {
  unknown(); recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  unknown('transient', 'main', caseId, diagnostic)
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'transient')).toBe(true)
})

test('allowances cannot cross Session, case, goal, provider generation, pause or revoked authorization', () => {
  unknown(); recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  unknown('other-session', 'unrelated')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'other-session')).toBe(false)
  unknown('later')
  store.saveSettings({ ...store.settings(), paused: true })
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'later')).toBe(false)
  store.saveSettings({ ...store.settings(), paused: false })
  const saved = ledger.call('later')!
  store.db.prepare('UPDATE tacit_model_call SET value=? WHERE id=?').run(JSON.stringify({ ...saved, request: { ...saved.request, generation: 'changed' } }), saved.callId)
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'later')).toBe(false)
  store.db.prepare('UPDATE tacit_model_call SET value=? WHERE id=?').run(JSON.stringify(saved), saved.callId)
  const d = repo.latest(caseId, 'delegation-' + caseId)!
  repo.write({ key: 'new-goal', caseId, objectId: d.objectId, kind: 'delegation', expectedRevision: d.revision,
    inputSnapshot: d.inputSnapshot, actor: 'human', origin: 'user', value: { ...(d.value as object), objective: '改为完全不同的新业务目标' } })
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'later')).toBe(false)
  repo.revoke((d.value as { mandateId: string }).mandateId)
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'later')).toBe(false)
})

test('another case in the shared coordinator cannot borrow an allowance', () => {
  unknown(); recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  unknown('other-case', 'main', 'other-case')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'other-case')).toBe(false)
  expect(ledger.call('other-case')!.retryAuthorization).toBeUndefined()
})

test.each(['read-only', 'revoked', 'paused'] as const)('a %s environment rejects an otherwise matching allowance', state => {
  unknown(); recoverModelTask(runtime, repo, ledger, command({ recoveryMode: 'transient-2' }), access)
  unknown('later')
  if (state === 'read-only') vi.spyOn(repo, 'readOnly').mockReturnValue(true)
  if (state === 'revoked') repo.revoke((repo.latest(caseId, 'delegation-' + caseId)!.value as { mandateId: string }).mandateId)
  if (state === 'paused') store.saveSettings({ ...store.settings(), paused: true })
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'later')).toBe(false)
  expect(ledger.call('later')!.retryAuthorization).toBeUndefined()
})

test('bounded worker recovery keeps the original child mandate and fixed input; closed tasks cannot restart', () => {
  const parentId = (repo.latest(caseId, 'delegation-' + caseId)!.value as { mandateId: string }).mandateId
  const parent = repo.mandate(parentId)!, child = repo.authorize({ ...parent, id: 'child-mandate', parentId })
  const ticket = { id: 'ticket', title: '核验', assignments: [{ id: 'assignment', state: 'running' }], messages: [] }
  vi.spyOn(store.tickets, 'get').mockReturnValue(ticket as never)
  vi.spyOn(repo, 'binding').mockReturnValue({ ticketId: 'ticket', assignmentId: 'assignment', sessionId: 'worker', caseId, mandateId: child.id,
    inputSnapshot: 'fixed-input', sourceIds: [], role: 'skill_checker' } as never)
  vi.spyOn(repo, 'projections').mockReturnValue([{ ticketId: 'ticket', sessionId: 'worker', status: 'blocked' }] as never)
  Object.assign(runtime, { engine: { note: vi.fn(), retryTicket: vi.fn() } })
  unknown('worker-before', 'worker')
  const plan = modelRecoveryPlans(runtime, repo, ledger, caseId)[0]!
  const receipt = recoverModelTask(runtime, repo, ledger, command({ sessionId: 'worker', expectedDigest: plan.digest, recoveryMode: 'transient-2' }), access)
  const workerUnknown = (id: string) => {
    ledger.reserve({ callId: id, budgetId: 'budget', caseId, sessionId: 'worker', ticketId: 'ticket' }, 1, 1)
    ledger.dispatch(id, 'fixture', 'fixture', { protocol: 'responses', endpoint: 'https://example.invalid', digest: 'a'.repeat(64), generation: 'fixture-generation', policyEvents: [] })
    ledger.unknown(id, { transport: { code: 'stream_failed', firstAbortSource: 'none', stage: 'sse_read', lastEventKind: 'error' } })
  }
  workerUnknown('worker-later')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'worker-later')).toBe(true)
  expect(ledger.call('worker-later')!.retryAuthorization?.grantRevisionId).toBe(receipt.id)
  workerUnknown('worker-after-close')
  Object.assign(ticket, { ended: { by: 'human' } })
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'worker-after-close')).toBe(false)
})

test('a failed durable relay rolls back authorization and receipt together', () => {
  unknown(); const input = command()
  vi.spyOn(effects, 'enqueue').mockImplementation(() => { throw new Error('synthetic queue failure') })
  expect(() => recoverModelTask(runtime, repo, ledger, input, access)).toThrow('synthetic queue failure')
  expect(ledger.call('main-unknown')!.retryAuthorization).toBeUndefined()
  expect(repo.revisions(caseId).some(item => (item.value as { action?: string }).action === 'model_recovery')).toBe(false)
  expect(effects.pending('relay')).toBe(false)
  vi.restoreAllMocks()
})

test('stale unknown set or changed delegation cannot authorize a different call', () => {
  unknown(); const input = command()
  ledger.authorizeUnknownRetry('main-unknown', 'other-human', 'already handled')
  unknown('new-unknown')
  expect(() => recoverModelTask(runtime, repo, ledger, input, access)).toThrow('状态已变化')
  expect(ledger.call('new-unknown')!.retryAuthorization).toBeUndefined()
  expect(effects.pending('relay')).toBe(false)
})

test.each(['operator', 'viewer'] as const)('a %s cannot approve paid recovery or see a confirmation form', role => {
  unknown(); const policy = { ...access, roles: [role] }
  expect(() => recoverModelTask(runtime, repo, ledger, command(), policy)).toThrow('approver')
  expect(new JSDOM(modelRecoverySection(runtime, repo, ledger, caseId, 'csrf', policy)).window.document.querySelector('form')).toBeNull()
  expect(ledger.call('main-unknown')!.retryAuthorization).toBeUndefined()
})

test('paused, active, revoked and read-only recovery never changes execution or ledger', () => {
  unknown(); const input = command()
  store.saveSettings({ ...store.settings(), paused: true })
  expect(() => recoverModelTask(runtime, repo, ledger, input, access)).toThrow()
  store.saveSettings({ ...store.settings(), paused: false })
  vi.spyOn(runtime.sessions, 'activity').mockReturnValue({ running: true } as never)
  expect(() => recoverModelTask(runtime, repo, ledger, command(), access)).toThrow('仍在执行')
  vi.restoreAllMocks()
  const current = repo.latest(caseId, caseId)!.value as { mandateId: string }; repo.revoke(current.mandateId)
  expect(() => recoverModelTask(runtime, repo, ledger, command(), access)).toThrow('有效的处理授权')
  vi.spyOn(repo, 'readOnly').mockReturnValue(true)
  expect(() => recoverModelTask(runtime, repo, ledger, command(), access)).toThrow('read-only')
  expect(ledger.call('main-unknown')!.retryAuthorization).toBeUndefined(); expect(effects.pending('relay')).toBe(false)
})

test('another case, another Session and a forged identity cannot borrow this recovery grant', () => {
  unknown('foreign-call', 'main', 'foreign-case')
  // Insert a local reservation while the other request was in flight, then preserve both unknowns.
  store.db.prepare("UPDATE tacit_model_call SET state='dispatched',value=json_set(value,'$.state','dispatched') WHERE id='foreign-call'").run()
  unknown('main-unknown')
  ledger.unknown('foreign-call')
  expect(() => recoverModelTask(runtime, repo, ledger, command(), access)).toThrow('其他事项')
  expect(() => recoverModelTask(runtime, repo, ledger, command({ sessionId: 'foreign-worker' }), access)).toThrow('状态已变化')
  expect(() => recoverModelTask(runtime, repo, ledger, command({ actor: 'forged' }), access)).toThrow('身份不匹配')
  expect(ledger.calls(caseId).every(call => !call.retryAuthorization)).toBe(true)
  expect(ledger.call('foreign-call')!.retryAuthorization).toBeUndefined()
})

test('compact status uses one details link and the progress drawer retains recovery consent', () => {
  unknown('main-unknown')
  const status: WorkbenchStatus = { caseId, title: '模型连接中断，结果待核对', description: '调用未知', tone: 'warning',
    configured: true, needsRevalidation: false, revalidationCount: 0, activities: [], callHistory: { unknownCount: 2, authorizedUnknownCount: 1, terminalCount: 0 } }
  const document = new JSDOM(renderCurrentWorkStatus(status)).window.document
  expect([...document.querySelectorAll('.dt-work-strip a')].map(link => link.textContent)).toEqual(['详情 ↗'])
  expect(document.querySelector('.dt-work-detail')?.getAttribute('href')).toBe('/tacit/workbench?case=' + caseId + '&view=progress')
  const progress = new JSDOM(modelRecoverySection(runtime, repo, ledger, caseId, 'csrf', access)).window.document
  expect(progress.querySelector<HTMLInputElement>('#model-recovery input[type=checkbox][name=confirmation]')?.checked).toBe(false)
  expect(new JSDOM(delegationForm('csrf')).window.document.querySelector('textarea[name=message]')?.getAttribute('placeholder')).toBe('和DeepTacit一起工作')
})

function groupedWorkers() {
  const parentId = (repo.latest(caseId, 'delegation-' + caseId)!.value as { mandateId: string }).mandateId
  const parent = repo.mandate(parentId)!
  const write = (objectId: string, kind: 'skill_candidate' | 'skill_spec' | 'skill_check_request' | 'skill_trial_request', value: unknown) =>
    repo.write({ key: objectId, caseId, objectId, kind, expectedRevision: 0, actor: 'fixture', origin: 'agent', inputSnapshot: 'fixed', value })
  const spec = write('older-spec', 'skill_spec', { spec: { title: '较早的业务成果助手' } })
  const candidate = write('older-candidate', 'skill_candidate', { specRevisionId: spec.id })
  const tasks = ['review', 'trial'].map((name, index) => {
    const request = write('request-' + name, index ? 'skill_trial_request' : 'skill_check_request', { candidateRevisionId: candidate.id })
    const mandate = repo.authorize({ ...parent, id: 'child-' + name, parentId })
    return { ticket: { id: name, title: '内部通用名称', assignments: [{ id: 'assignment-' + name, state: 'running' }], messages: [] },
      binding: { ticketId: name, assignmentId: 'assignment-' + name, sessionId: name, caseId, mandateId: mandate.id,
        inputSnapshot: 'fixed', sourceIds: [], role: index ? 'skill_consumer' : 'skill_checker',
        ...(index ? { skillTrialRequestRevisionId: request.id } : { skillReviewRequestRevisionId: request.id }) } }
  })
  vi.spyOn(store.tickets, 'get').mockImplementation(id => tasks.find(task => task.ticket.id === id)?.ticket as never)
  vi.spyOn(repo, 'binding').mockImplementation(id => tasks.find(task => task.ticket.id === id)?.binding as never)
  vi.spyOn(repo, 'projections').mockImplementation(() => tasks.map(task => ({ ticketId: task.ticket.id, sessionId: task.binding.sessionId, status: 'blocked' })) as never)
  Object.assign(runtime, { engine: { note: vi.fn(), retryTicket: vi.fn() } })
  unknown('review-call', 'review'); unknown('trial-call', 'trial')
  const groupCommand = (overrides: object = {}) => {
    const group = modelRecoveryGroups(runtime, repo, ledger, caseId)[0]!
    return { key: 'group-recovery', caseId, groupId: group.id, expectedDigest: group.digest,
      actor: access.principalLabel, signature, confirmation: 'retain-unknown-and-continue', ...overrides }
  }
  return { write, candidate, groupCommand, tasks }
}

test('one confirmation resumes the two exact original workers once, with individual immutable receipts', () => {
  const f = groupedWorkers(), input = f.groupCommand({ recoveryMode: 'transient-2' })
  const group = modelRecoveryGroups(runtime, repo, ledger, caseId)[0]!
  expect(group.title).toBe('较早的业务成果助手'); expect(group.tasks).toHaveLength(2)
  const result = recoverModelGroup(runtime, repo, ledger, input, access)
  expect(result.value).toMatchObject({ action: 'model_recovery_group', sessionIds: ['review', 'trial'] })
  expect(ledger.calls(caseId).every(call => call.state === 'unknown' && !!call.retryAuthorization)).toBe(true)
  const receipts = repo.revisions(caseId).filter(item => (item.value as { action?: string }).action === 'model_recovery')
  expect(receipts).toHaveLength(2)
  expect(receipts.map(item => (item.value as { recoveryAllowance: { ticketId: string; maxRecoveries: number } }).recoveryAllowance))
    .toEqual(expect.arrayContaining([expect.objectContaining({ ticketId: 'review', maxRecoveries: 2 }), expect.objectContaining({ ticketId: 'trial', maxRecoveries: 2 })]))
  expect(recoverModelGroup(runtime, repo, ledger, input, access)).toEqual(result)
  expect(runtime.engine.note).toHaveBeenCalledTimes(2)
  expect(ledger.calls(caseId)).toHaveLength(2) // The form never calls a model.
})

test('a changed group or a worker continuation failure cannot partially authorize a group', () => {
  const f = groupedWorkers(), stale = f.groupCommand()
  const prior = f.tasks[1]!
  f.tasks.push({ ticket: { ...prior.ticket, id: 'extra', assignments: [{ id: 'assignment-extra', state: 'running' }] },
    binding: { ...prior.binding, ticketId: 'extra', assignmentId: 'assignment-extra', sessionId: 'extra' } })
  unknown('extra-call', 'extra')
  expect(() => recoverModelGroup(runtime, repo, ledger, stale, access)).toThrow('已变化')
  expect(ledger.calls(caseId).every(call => !call.retryAuthorization)).toBe(true)
  vi.mocked(runtime.engine.note).mockImplementation(id => { if (id === 'trial') throw new Error('synthetic queue failure'); return undefined as never })
  expect(() => recoverModelGroup(runtime, repo, ledger, f.groupCommand(), access)).toThrow('synthetic queue failure')
  expect(ledger.calls(caseId).every(call => !call.retryAuthorization)).toBe(true)
  expect(repo.revisions(caseId).some(item => (item.value as { action?: string }).action === 'model_recovery')).toBe(false)
})

test('latest Skill status is first; earlier work is collapsed and grouped by exact candidate, with no automatic approval', () => {
  const f = groupedWorkers()
  const spec = f.write('latest-spec', 'skill_spec', { spec: { title: 'ZKHW日常工作skill' } })
  const candidate = f.write('latest-candidate', 'skill_candidate', { specRevisionId: spec.id })
  const before = JSON.stringify(ledger.calls(caseId))
  const document = new JSDOM(modelRecoverySection(runtime, repo, ledger, caseId, 'csrf', access)).window.document
  expect(document.querySelector('.dt-recovery-current')?.textContent).toContain('ZKHW日常工作skill')
  expect(document.querySelector('.dt-recovery-earlier')?.hasAttribute('open')).toBe(false)
  expect(document.querySelector('.dt-recovery-technical')?.hasAttribute('open')).toBe(false)
  expect(document.querySelectorAll('form[action="/tacit/recovery/continue-group"]')).toHaveLength(1)
  expect(document.querySelector('.dt-recovery-earlier h3')?.textContent).toContain('较早的业务成果助手')
  expect(document.body.textContent).toContain('不是刚完成的核验再次中断')
  expect(document.querySelector('.dt-recovery-earlier [name=confirmation]')?.hasAttribute('checked')).toBe(false)
  expect(document.querySelectorAll('form[action="/tacit/recovery/continue"]')).toHaveLength(2) // Original recovery stays compatible, under advanced details.
  expect(JSON.stringify(ledger.calls(caseId))).toBe(before)
  expect(effects.pending('relay')).toBe(false)
  // Different revisions remain separate even when their user-facing titles match.
  const request = f.write('request-newer', 'skill_trial_request', { candidateRevisionId: candidate.id })
  Object.assign(f.tasks[1]!.binding, { skillTrialRequestRevisionId: request.id })
  expect(modelRecoveryGroups(runtime, repo, ledger, caseId)).toHaveLength(2)
})

test('group confirmation cannot bypass role, explicit consent, or a newly paused worker', () => {
  const f = groupedWorkers(), input = f.groupCommand()
  expect(() => recoverModelGroup(runtime, repo, ledger, input, { ...access, roles: ['operator'] })).toThrow('approver')
  expect(() => recoverModelGroup(runtime, repo, ledger, { ...input, confirmation: '继续' }, access)).toThrow()
  store.saveSettings({ ...store.settings(), paused: true })
  expect(() => recoverModelGroup(runtime, repo, ledger, input, access)).toThrow('已变化')
  expect(ledger.calls(caseId).every(call => !call.retryAuthorization)).toBe(true)
})

test('shared coordinator blocker has a separate explicit in-product recovery without borrowing foreign grants', () => {
  unknown('inbox-failure', 'main', 'feishu-inbox', { code: 'invalid_response', stage: 'wire_validate' })
  const original = ledger.call('inbox-failure')!
  const before = JSON.stringify(ledger.sessionCalls('main'))
  const html = modelRecoverySection(runtime, repo, ledger, caseId, 'csrf', access)
  const doc = new JSDOM(html).window.document
  expect(doc.querySelector('form')?.getAttribute('action')).toBe('/tacit/recovery/shared-coordinator')
  expect(doc.querySelector('[name=confirmation]')?.getAttribute('value')).toBe('retain-shared-coordinator-unknown-and-continue')
  expect(doc.querySelector<HTMLInputElement>('[name=confirmation]')?.checked).toBe(false)
  expect(doc.body.textContent).toContain('飞书消息接收')
  expect(doc.body.textContent).toContain('输出结构未通过校验')
  expect(JSON.stringify(ledger.sessionCalls('main'))).toBe(before)
  expect(effects.pending('relay')).toBe(false)
  const plan = sharedCoordinatorRecoveryPlan(runtime, repo, ledger, caseId)!
  const input = { key: 'shared', caseId, expectedDigest: plan.digest, actor: access.principalLabel, signature,
    confirmation: 'retain-shared-coordinator-unknown-and-continue' }
  expect(() => recoverSharedCoordinator(runtime, repo, ledger, { ...input, confirmation: 'retain-unknown-and-continue' }, access)).toThrow()
  expect(() => recoverSharedCoordinator(runtime, repo, ledger, input, { ...access, roles: ['operator'] })).toThrow()
  const receipt = recoverSharedCoordinator(runtime, repo, ledger, input, access)
  expect(ledger.call('inbox-failure')).toMatchObject({ ...original, state: 'unknown', retryAuthorization: { actor: access.principalLabel } })
  expect(receipt.value).toMatchObject({ action: 'shared_coordinator_recovery', calls: [{ callId: 'inbox-failure', caseId: 'feishu-inbox' }] })
  expect(recoverSharedCoordinator(runtime, repo, ledger, input, access)).toEqual(receipt)
  const relays = store.db.prepare("SELECT value FROM effect WHERE kind='relay'").all()
  expect(relays).toHaveLength(1); expect(String(relays[0]!.value)).toContain(caseId)
  expect(String(relays[0]!.value)).toContain('不得恢复其他事项')
  expect(sharedCoordinatorRecoveryPlan(runtime, repo, ledger, caseId)).toBeUndefined()
  unknown('next-inbox-failure', 'main', 'feishu-inbox')
  expect(authorizeTransientRecovery(runtime, repo, ledger, 'next-inbox-failure')).toBe(false)
})

test('shared confirmation is bound to the exact current blocker set and cannot race a new call or running Session', () => {
  unknown('foreign', 'main', 'feishu-inbox')
  const plan = sharedCoordinatorRecoveryPlan(runtime, repo, ledger, caseId)!
  const input = { key: 'shared-stale', caseId, expectedDigest: plan.digest, actor: access.principalLabel, signature,
    confirmation: 'retain-shared-coordinator-unknown-and-continue' }
  ledger.authorizeUnknownRetry('foreign', 'human', 'test exact record retained')
  unknown('new-foreign', 'main', 'feishu-inbox')
  expect(() => recoverSharedCoordinator(runtime, repo, ledger, input, access)).toThrow('已变化')
  expect(ledger.call('new-foreign')?.retryAuthorization).toBeUndefined()
  runtime.sessions.activity = (() => ({ running: true })) as never
  const busy = sharedCoordinatorRecoveryPlan(runtime, repo, ledger, caseId)!
  expect(() => recoverSharedCoordinator(runtime, repo, ledger, { ...input, expectedDigest: busy.digest }, access)).toThrow('仍在执行')
  expect(effects.pending('relay')).toBe(false)
})
