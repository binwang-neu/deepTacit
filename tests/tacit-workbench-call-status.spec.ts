import { afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import type { Ticket } from '../src/core/model.ts'
import type { RunProjection } from '../src/tacit/domain/contracts.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { workbenchState } from '../src/tacit/domain/workbench-state.ts'
import { workbenchStatus } from '../src/tacit/domain/workbench-view.ts'
import { isWorkbenchStatus, renderWorkbenchStatus, renderCurrentWorkStatus } from '../src/tacit/workbench-status.ts'

const cleanup: (() => void)[] = []
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const dispose of cleanup.splice(0)) dispose() })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-call-status-')), store = new Store(join(root, 'store.sqlite'))
  cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }) })
  const repo = new DomainRepository(store, { enqueue() {} }), ledger = new BudgetLedger(store), tasks: RunProjection[] = []
  const runtime = { store, masterId: 'main', sessions: { activity: () => ({ running: false }) } } as unknown as Runtime
  vi.spyOn(repo, 'projections').mockImplementation(() => tasks)
  ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 20, maxInputTokens: 1000, maxOutputTokens: 1000 })
  function task(id: string, outcome?: 'completed' | 'stopped', at = '2026-11-12T09:00:00Z') {
    const ticket = { id, title: id, assignments: [], updatedAt: at,
      ...(outcome ? { ended: { outcome, at, by: outcome === 'stopped' ? 'human' : 'executor' } } : {}) } as unknown as Ticket
    store.tickets.save(ticket)
    tasks.push({ caseId: 'case', ticketId: id, sessionId: id, status: outcome ? 'ended' : 'waiting', revisionIds: [] })
  }
  function call(id: string, sessionId: string, kind: 'unknown' | 'terminal' | 'active' = 'unknown') {
    ledger.reserve({ callId: id, budgetId: 'budget', caseId: 'case', sessionId }, 10, 5)
    ledger.dispatch(id, 'fixture', 'fixture')
    if (kind === 'unknown') ledger.unknown(id, { reason: 'socket interrupted' })
    if (kind === 'terminal') ledger.terminal(id, { status: 'incomplete', reason: 'max_output_tokens', usage: { inputTokens: 10, outputTokens: 2 } }, {})
  }
  const project = () => workbenchState(runtime, repo, ledger, 'case', true)
  return { store, repo, ledger, runtime, tasks, task, call, project }
}

test('two completed retests remain completed despite stopped verifier and coordinator unknowns; reads never alter execution or billing', () => {
  const f = fixture()
  f.task('stopped-verifier', 'stopped', '2026-11-12T09:00:00Z')
  f.task('retest-a', 'completed', '2026-11-12T09:22:59Z')
  f.task('retest-b', 'completed', '2026-11-12T09:22:46Z')
  f.call('old-verifier-call', 'stopped-verifier'); f.call('old-main-call', 'main')
  const snapshot = () => JSON.stringify(f.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({ name }) => [name, f.store.db.prepare('SELECT * FROM "' + String(name).replaceAll('"', '""') + '"').all()]))
  const before = snapshot(), state = f.project(), status = workbenchStatus(state, 'case')
  expect(status).toMatchObject({ title: '最近 2 项任务已完成', tone: 'ready', callHistory: { unknownCount: 2, authorizedUnknownCount: 0, coordinatorSessionId: 'main' } })
  expect(state).toMatchObject({ unresolvedUnknown: false, failed: false, activeCalls: 0, tasks: 0 })
  expect(status.activities.map(item => item.state)).toEqual(['completed', 'completed', 'stopped'])
  const document = new JSDOM(renderWorkbenchStatus(status)).window.document
  expect(document.querySelector('[aria-label="历史模型调用"]')?.textContent).toContain('后续任务派发前')
  expect(document.querySelector('[aria-label="历史模型调用"] a[href$="#model-call-history"]')?.getAttribute('href')).toContain('view=progress#model-call-history')
  expect(document.querySelector('.wb-status-title')?.textContent).not.toContain('中断')
  expect(f.project()).toEqual(state); expect(snapshot()).toBe(before)
  expect(() => f.ledger.reserve({ callId: 'unauthorized-retry', budgetId: 'budget', caseId: 'case', sessionId: 'main' }, 10, 5)).toThrow('unresolved provider result')
  expect(f.ledger.calls('case')).toHaveLength(2)
})

test('unknown belonging to an open task still blocks that task and remains uncharged as success', () => {
  const f = fixture(); f.task('open'); f.call('open-call', 'open')
  expect(f.project().unresolvedUnknown).toBe(true)
  expect(workbenchStatus(f.project(), 'case').title).toBe('模型连接中断，结果待核对')
  expect(f.ledger.call('open-call')?.state).toBe('unknown')
})

test('model execution updates status without invalidating rendered conversation and results', () => {
  const f = fixture(), before = f.project()
  f.call('in-flight', 'main', 'active')
  const during = f.project()
  expect(during.activeCalls).toBe(1)
  expect(during.revision).not.toBe(before.revision)
  expect(during.contentRevision).toBe(before.contentRevision)
  f.repo.write({ key: 'new-result', caseId: 'case', objectId: 'draft', kind: 'artifact', expectedRevision: 0,
    inputSnapshot: 'fixture', actor: 'operator', origin: 'user', value: { title: '已保存的新成果' } })
  expect(f.project().contentRevision).not.toBe(during.contentRevision)
})

test('later completed work is not presented as a new interruption by older open task unknowns', () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-19T09:00:00Z')
  const f = fixture(); f.task('older-review'); f.call('older-review-call', 'older-review')
  f.task('current-review', 'completed', '2026-11-20T02:24:58Z')
  f.task('current-trial', 'completed', '2026-11-20T02:33:25Z')
  const before = JSON.stringify(f.ledger.calls('case')), status = workbenchStatus(f.project(), 'case')
  expect(status).toMatchObject({ title: '最近 2 项工作已完成，另有任务待恢复', tone: 'waiting',
    callHistory: { recoveryTasks: [{ sessionId: 'older-review', title: 'older-review' }] } })
  expect(status.description).toContain('不表示后续已提交的成果再次中断')
  const overview = new JSDOM(renderCurrentWorkStatus(status)).window.document
  expect([...overview.querySelectorAll('.dt-work-strip a')].map(link => link.textContent)).toEqual(['详情 ↗'])
  expect(f.project().unresolvedUnknown).toBe(true)
  expect(JSON.stringify(f.ledger.calls('case'))).toBe(before)
  expect(() => f.ledger.reserve({ callId: 'forbidden-retry', budgetId: 'budget', caseId: 'case', sessionId: 'older-review' }, 10, 5)).toThrow('unresolved provider result')
})

test('a new interruption after completed work stays a current failure, including coordinator calls', () => {
  vi.useFakeTimers(); vi.setSystemTime('2026-11-20T03:00:00Z')
  const f = fixture(); f.task('review'); f.call('new-review-failure', 'review')
  f.task('completed-trial', 'completed', '2026-11-20T02:33:25Z')
  expect(workbenchStatus(f.project(), 'case')).toMatchObject({ title: '模型连接中断，结果待核对', tone: 'warning' })
  // A newer main failure must not be hidden by completion after an older worker failure.
  vi.setSystemTime('2026-11-20T01:00:00Z')
  const g = fixture(); g.task('older-review'); g.call('older-call', 'older-review')
  g.task('completed-trial', 'completed', '2026-11-20T02:33:25Z')
  vi.setSystemTime('2026-11-20T03:00:00Z'); g.call('new-main-failure', 'main')
  expect(workbenchStatus(g.project(), 'case')).toMatchObject({ title: '模型连接中断，结果待核对', tone: 'warning' })
})

test('terminal failures of closed tickets are historical; open-ticket incomplete output remains actionable', () => {
  const f = fixture(); f.task('closed', 'stopped'); f.call('closed-terminal', 'closed', 'terminal')
  expect(f.project()).toMatchObject({ modelIssue: undefined, callHistory: { terminalCount: 1 } })
  f.task('open'); f.call('open-terminal', 'open', 'terminal')
  expect(workbenchStatus(f.project(), 'case')).toMatchObject({ title: '模型输出未完成', tone: 'warning' })
  expect(f.project().modelIssue).toMatchObject({ reason: 'max_output_tokens', billingKnown: true })
})

test('an actual in-flight request takes display priority while unknown history remains visible', () => {
  const f = fixture(); f.call('main-unknown', 'main'); f.task('open'); f.call('active', 'open', 'active')
  const status = workbenchStatus(f.project(), 'case')
  expect(status).toMatchObject({ title: 'AI 正在处理', tone: 'running', callHistory: { unknownCount: 1 } })
  expect(renderWorkbenchStatus(status)).toContain('历史调用记录')
  expect(status.callHistory?.recoveryTasks).toEqual([{ sessionId: 'main', title: '主 Agent' }])
  const document = new JSDOM(renderCurrentWorkStatus(status)).window.document
  expect(document.querySelector('.dt-work-card > .wb-actions')).toBeNull()
  expect([...document.querySelectorAll('.dt-work-strip a')].map(link => link.textContent)).toEqual(['详情 ↗'])
  expect(document.querySelector('.dt-work-description')?.textContent).toContain('1 项工作待恢复')
  expect(document.querySelector('.dt-work-card details')).toBeNull()
  expect(new JSDOM(renderWorkbenchStatus(status)).window.document.querySelector('a[href$="#model-recovery"]')).toBeNull()
})

test('authorizing worker recovery removes that task from recovery actions while retaining unrelated coordinator history', () => {
  const f = fixture(); f.task('checker'); f.call('checker-unknown', 'checker'); f.call('main-unknown', 'main')
  expect(f.project().callHistory?.recoveryTasks).toHaveLength(2)
  f.ledger.authorizeUnknownRetry('checker-unknown', 'human', 'Explicit retained unknown recovery')
  f.call('checker-resumed', 'checker', 'active')
  const status = workbenchStatus(f.project(), 'case')
  expect(status.callHistory).toMatchObject({ unknownCount: 2, authorizedUnknownCount: 1, recoveryTasks: [{ sessionId: 'main', title: '主 Agent' }] })
  const document = new JSDOM(renderCurrentWorkStatus(status)).window.document
  expect(document.querySelector('.dt-work-card > .wb-actions a')).toBeNull()
  expect(document.querySelector('.dt-work-detail')?.getAttribute('title')).toContain('1 项工作待恢复')
  f.ledger.authorizeUnknownRetry('main-unknown', 'human', 'Explicit main recovery')
  expect(new JSDOM(renderCurrentWorkStatus(workbenchStatus(f.project(), 'case'))).window.document.querySelector('.dt-work-detail')?.getAttribute('title')).not.toContain('待恢复')
})

test('actual tool execution stays running between model calls despite another open task unknown', () => {
  const f = fixture(); f.task('old-review'); f.call('old-unknown', 'old-review'); f.task('new-review')
  f.tasks[1]!.status = 'running'
  f.runtime.sessions.activity = ((id: string) => id === 'new-review'
    ? { running: true, phase: 'tools', tools: [{ name: 'tacit_skill_check_context' }] } : { running: false }) as never
  const status = workbenchStatus(f.project(), 'case')
  expect(status).toMatchObject({ title: 'new-review', tone: 'running', description: '执行工具 tacit_skill_check_context' })
  expect(status.callHistory?.recoveryTasks).toEqual([{ sessionId: 'old-review', title: 'old-review' }])
  expect(f.ledger.call('old-unknown')?.state).toBe('unknown')
  expect(renderCurrentWorkStatus(status)).toContain('1 项工作待恢复')
  // Real interruption becomes visible once no Session is executing.
  f.runtime.sessions.activity = (() => ({ running: false })) as never
  expect(workbenchStatus(f.project(), 'case')).toMatchObject({ title: '模型连接中断，结果待核对', tone: 'warning' })
})

test('new history contract remains optional, validates counts and escapes coordinator links', () => {
  const f = fixture(), status = workbenchStatus(f.project(), 'case')
  expect(isWorkbenchStatus(status)).toBe(true)
  const history = { unknownCount: 2, authorizedUnknownCount: 1, terminalCount: 0, coordinatorSessionId: 'main" onclick="alert(1)' }
  const document = new JSDOM(renderWorkbenchStatus({ ...status, callHistory: history, hasSkills: true })).window.document
  expect(document.querySelector('[onclick]')).toBeNull()
  expect(document.body.textContent).toContain('其中 1 笔已有继续授权')
  const historyActions = document.querySelector('.wb-call-history > .wb-actions')!
  expect(historyActions.previousElementSibling?.textContent).toContain('主 Agent 等待恢复')
  expect(document.querySelector('.wb-call-history p a')).toBeNull()
  expect(Array.from(historyActions.querySelectorAll('a'), link => link.textContent)).toEqual(['查看协调会话详情 →', '核对调用记录与费用 →'])
  expect(document.body.textContent).toContain('任务完成不代表验收通过')
  expect(document.querySelector('.wb-skill-assurance a')?.getAttribute('href')).toContain('view=advanced#business-skills')
  for (const patch of [{ unknownCount: -1 }, { authorizedUnknownCount: 3 }, { terminalCount: 0.5 }, { coordinatorSessionId: '' }])
    expect(isWorkbenchStatus({ ...status, callHistory: { ...history, ...patch } })).toBe(false)
  expect(isWorkbenchStatus({ ...status, hasSkills: 'yes' })).toBe(false)
})

test('pre-request coordinator interruption exposes continuation only for the exact claimed case', () => {
  const f = fixture()
  vi.spyOn(f.repo, 'event').mockReturnValue({ caseId: 'case' } as never)
  f.runtime.sessions.activity = (() => ({ running: false, phase: 'ended', endReason: 'interrupted', inputEventIds: ['event-a'] })) as never
  expect(f.project().routingBlocker).toMatchObject({ code: 'session_interrupted', reason: expect.stringContaining('已中断') })
  expect(workbenchStatus(f.project(), 'case')).toMatchObject({ title: '任务衔接受阻，尚未完成', tone: 'warning' })
  vi.spyOn(f.repo, 'event').mockReturnValue({ caseId: 'other-case' } as never)
  expect(f.project().routingBlocker).toBeUndefined()
  f.runtime.sessions.activity = (() => ({ running: false, phase: 'ended', endReason: 'completed', inputEventIds: ['event-a'] })) as never
  expect(f.project().routingBlocker).toBeUndefined()
})

test('an old shared coordinator error cannot override the current case coordinator outcome', () => {
  const f = fixture()
  vi.spyOn(f.repo, 'event').mockReturnValue({ caseId: 'case' } as never)
  f.runtime.coordinatorId = () => 'case-coordinator'
  f.runtime.sessions.activity = ((id: string) => ({ running: false, phase: 'ended',
    endReason: id === 'case-coordinator' ? 'completed' : 'error', inputEventIds: ['event-a'] })) as never
  expect(f.project().routingBlocker).toBeUndefined()
  f.runtime.sessions.activity = ((id: string) => ({ running: false, phase: 'ended',
    endReason: id === 'case-coordinator' ? 'interrupted' : 'completed', inputEventIds: ['event-a'] })) as never
  expect(f.project().routingBlocker).toMatchObject({ code: 'session_interrupted' })
})


test('foreign shared coordinator unknown blocks ordinary continuation and is visible even without local unknown calls', () => {
  const f = fixture()
  vi.spyOn(f.repo, 'latest').mockImplementation(() => undefined)
  f.ledger.configure({ id: 'inbox-budget', caseId: 'feishu-inbox', mode: 'meter-only', maxCalls: 20, maxInputTokens: 1000, maxOutputTokens: 1000 })
  f.call('historical-settlement', 'main', 'terminal')
  f.ledger.reserve({ callId: 'foreign', budgetId: 'inbox-budget', caseId: 'feishu-inbox', sessionId: 'main' }, 10, 5)
  f.ledger.dispatch('foreign', 'fixture', 'fixture'); f.ledger.unknown('foreign')
  expect(f.ledger.sessionCalls('main').map(call => call.callId)).toEqual(['historical-settlement', 'foreign'])
  expect(f.ledger.sessionCalls('main', ['unknown']).map(call => call.callId)).toEqual(['foreign'])
  const state = f.project(), status = workbenchStatus(state, 'case')
  expect(state.callHistory).toMatchObject({ unknownCount: 1, authorizedUnknownCount: 0, recoveryTasks: [{ sessionId: 'main', title: '主 Agent' }] })
  expect(status.canContinue).toBe(false)
  expect(new JSDOM(renderCurrentWorkStatus(status)).window.document.querySelector('.dt-work-detail')?.getAttribute('title')).toContain('1 项工作待恢复')
  expect(f.ledger.call('foreign')?.retryAuthorization).toBeUndefined()
  f.ledger.authorizeUnknownRetry('foreign', 'human', 'explicit exact recovery')
  expect(f.project().callHistory!.unknownCount).toBe(0)
})
