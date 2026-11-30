import { expect, test } from 'vitest'
import { JSDOM } from 'jsdom'
import { SessionActivities } from '../src/app/session-activity.ts'
import type { Runtime } from '../src/app/runtime.ts'
import type { DomainRepository } from '../src/tacit/domain/repository.ts'
import type { CallReservation } from '../src/tacit/domain/budget.ts'
import type { RunProjection } from '../src/tacit/domain/contracts.ts'
import { workbenchActivities } from '../src/tacit/domain/workbench-activity.ts'
import { isWorkbenchStatus, renderWorkbenchStatus, renderCurrentWorkStatus, type WorkbenchStatus } from '../src/tacit/workbench-status.ts'

const start = Date.parse('2026-11-12T03:40:00Z')
const event = (type: string, seq: number, data: unknown) => ({ type, seq, time: start + seq * 1000, data })
test('the compact current-work strip shows the actual model request wait without adding another panel', () => {
  const status: WorkbenchStatus = { caseId: 'case', title: '调查', description: '', tone: 'running', configured: true,
    needsRevalidation: false, revalidationCount: 0, activities: [{ title: '调查', role: '调查', state: 'running',
      step: '正在修正成果：核对原文引用；等待模型响应', since: new Date(start).toISOString() }] }
  const doc = new JSDOM(renderCurrentWorkStatus(status, start + 20 * 60000)).window.document
  expect(doc.querySelector('.dt-work-description')!.textContent).toContain('本次请求已等待 20 分 0 秒')
  expect(doc.body.textContent).toContain('正在修正成果')
  expect(doc.querySelectorAll('section')).toHaveLength(1)
})
test('native activity distinguishes model selection, parallel execution and tool completion, with no argument retention', () => {
  const p = new SessionActivities()
  p.observe('s', event('turn/start', 0, { turn: 0 }))
  p.observe('s', event('step/start', 1, { turn: 0, step: 0 }))
  p.observe('s', event('assistant/message', 2, { turn: 0, step: 0, message: { content: [{ type: 'tool_use', name: 'tacit_image' }] } }))
  expect(p.get('s')).toMatchObject({ phase: 'model_returned', tools: [] })
  p.observe('s', event('tool/call', 3, { turn: 0, step: 0, name: 'tacit_image', callId: 'a', arguments: 'SECRET' }))
  p.observe('s', event('tool/call', 4, { turn: 0, step: 0, name: 'tacit_read', callId: 'b', arguments: 'SECRET' }))
  p.observe('s', event('tool/result', 5, { turn: 0, step: 0, message: { toolCallId: 'a' } }))
  expect(p.get('s')).toMatchObject({ phase: 'tools', tools: [{ callId: 'b' }], lastTool: { name: 'tacit_image', failed: false } })
  expect(JSON.stringify(p.get('s'))).not.toContain('SECRET')
  p.observe('s', event('tool/result', 6, { turn: 0, step: 0, message: { toolCallId: 'b', isError: true } }))
  expect(p.get('s')).toMatchObject({ phase: 'between_steps', tools: [], lastTool: { name: 'tacit_read', failed: true } })
  const before = p.get('s')
  p.observe('s', event('tool/call', 4, { turn: 0, step: 0, name: 'tacit_read', callId: 'b' }))
  expect(p.get('s')).toEqual(before)
  p.observe('s', event('turn/end', 7, { turn: 0 }))
  p.observe('s', event('tool/call', 8, { turn: 0, step: 0, name: 'tacit_read', callId: 'b' }))
  expect(p.get('s')?.phase).toBe('ended')
})
test('restart replays timestamps but never treats an unmatched historical tool as live execution', () => {
  const p = new SessionActivities()
  p.restore('s', [event('tool/call', 1, { turn: 0, step: 0, name: 'tacit_image', callId: 'a' })])
  expect(p.get('s')).toMatchObject({ at: '2026-11-12T03:40:01.000Z', tools: [], phase: 'between_steps' })
  p.observe('s', event('step/start', 2, { turn: 1, step: 0 }))
  p.observe('s', event('tool/call', 3, { turn: 1, step: 0, name: 'tacit_read', callId: 'b' }))
  expect(p.get('s')?.tools).toHaveLength(1)
  const copy = p.get('s')!; copy.tools.length = 0
  expect(p.get('s')?.tools).toHaveLength(1)
})
function fixture() {
  const observations = new SessionActivities()
  const runtime = { masterId: 'main', sessions: { activity: (id: string) => ({ ...observations.get(id), running: id === 'worker' }) }, store: { tickets: {
    get: (id: string) => ({ title: id === 'active' ? '定向核验动态参验规则' : '历史等待任务', assignments: [{ id: 'assignment', createdAt: '2026-11-12T03:39:00Z' }] }) } } } as unknown as Runtime
  const repo = { binding: () => ({ role: 'verifier' }) } as unknown as DomainRepository
  const task: RunProjection = { caseId: 'case', ticketId: 'active', assignmentId: 'assignment', sessionId: 'worker', status: 'running', revisionIds: [] }
  return { observations, runtime, repo, task }
}
test('case tasks show the actual title, role and native step, not an old waiting task or another case coordinator', () => {
  const f = fixture()
  f.observations.observe('worker', event('tool/call', 2, { turn: 2, step: 3, name: 'tacit_read', callId: 'a' }))
  const projected = workbenchActivities(f.runtime, f.repo, 'case', [f.task, { ...f.task, ticketId: 'old', sessionId: 'old', status: 'waiting' }], [])
  expect(projected[0]).toMatchObject({ title: '定向核验动态参验规则', role: '独立核验', step: '读取原文', round: '第 2 轮 · 第 3 步', at: '2026-11-12T03:40:02.000Z' })
  expect(projected[1]?.state).toBe('waiting')
  expect(projected.some(item => item.sessionId === 'main')).toBe(false)
  const calls = [{ sessionId: 'worker', state: 'dispatched', at: '2026-11-12T03:41:00Z', dispatchedAt: start + 60000 }] as CallReservation[]
  expect(workbenchActivities(f.runtime, f.repo, 'case', [f.task], calls)[0]).toMatchObject({ step: '正在请求模型，等待响应', since: '2026-11-12T03:41:00.000Z' })
  const stopped = workbenchActivities(f.runtime, f.repo, 'case', [{ ...f.task, status: 'ended' }], calls)[0]!
  expect(stopped.state).toBe('ended'); expect(stopped.step).not.toContain('正在')
})
test('idle blocked reports show the actual failure and recovery entry; a live model request takes precedence', () => {
  const f = fixture()
  f.runtime.sessions.activity = (() => ({ running: false })) as never
  f.runtime.store.tickets.get = (() => ({ title: '试用', assignments: [{ id: 'assignment', report: {
    state: 'blocked', summary: '结果提交字段被错误校验拒绝', at: '2026-11-12T03:40:00Z' } }] })) as never
  const activities = workbenchActivities(f.runtime, f.repo, 'case', [{ ...f.task, status: 'waiting' }], [])
  expect(activities[0]).toMatchObject({ state: 'waiting', step: expect.stringContaining('结果提交字段被错误校验拒绝') })
  expect(activities[0]!.step).toContain('检查原因并继续')
  expect(workbenchActivities(f.runtime, f.repo, 'case', [f.task], [{ sessionId: 'worker', state: 'dispatched' } as CallReservation])[0]).toMatchObject({ state: 'running', step: '正在请求模型，等待响应' })
})

test('status safely renders names, concrete steps, Beijing activity timestamps and a nonfatal inactivity hint', () => {
  const status: WorkbenchStatus = { caseId: 'case', title: 'AI 正在处理', description: '从实际记录读取', tone: 'running', configured: true, revalidationCount: 3, needsRevalidation: true,
    activities: [{ title: '<img onerror=alert(1)>', role: '核验', state: 'running', step: '读取原图', at: '2026-11-12T03:40:00Z', sessionId: 'worker" onclick="alert(1)' }] }
  expect(isWorkbenchStatus(status)).toBe(true)
  const document = new JSDOM(renderWorkbenchStatus(status, start + 180000)).window.document
  expect(document.querySelector('img')).toBeNull(); expect(document.querySelector('[onclick]')).toBeNull()
  expect(document.body.textContent).toContain('当前步骤：读取原图')
  expect(document.body.textContent).toContain('11:40:00')
  expect(document.querySelector('time')?.parentElement?.textContent).toBe('最近活动：11/12 11:40:00')
  expect(document.body.textContent).toContain('不代表任务失败')
  const link = document.querySelector<HTMLAnchorElement>('a[data-tacit-session-detail]')!
  expect(new URL(link.getAttribute('href')!, 'http://localhost').searchParams.get('session')).toBe(status.activities[0]!.sessionId)
  expect(link.hasAttribute('target')).toBe(false)
  expect(isWorkbenchStatus({ ...status, activities: [{ ...status.activities[0], at: 'invalid' }] })).toBe(false)
})

test('current assignment progress remains visible during model waiting without becoming a verified finding', () => {
  const f = fixture()
  f.runtime.store.tickets.get = (() => ({ title: '核对参验更正', assignments: [
    { id: 'historical', report: { summary: '旧轮次结论，不属于当前任务', at: '2026-11-11T03:40:00Z' } },
    { id: 'assignment', report: { summary: '已发现按实际选人收集记录的候选规则；正在寻找反例。<img src=x onerror=alert(1)>', at: '2026-11-12T03:40:00Z' } },
  ] })) as unknown as typeof f.runtime.store.tickets.get
  const activities = workbenchActivities(f.runtime, f.repo, 'case', [f.task], [
    { sessionId: 'worker', state: 'dispatched', at: '2026-11-12T03:41:00Z' } as CallReservation,
  ])
  expect(activities[0]).toMatchObject({ state: 'running', step: '正在请求模型，等待响应', progress: expect.stringContaining('正在寻找反例') })
  const status: WorkbenchStatus = { caseId: 'case', title: '核对参验更正', description: '正在请求模型，等待响应', tone: 'running', configured: true, revalidationCount: 0, needsRevalidation: false, activities }
  expect(isWorkbenchStatus(status)).toBe(true)
  const document = new JSDOM(renderWorkbenchStatus(status, start + 70000)).window.document
  expect(document.querySelector('img')).toBeNull()
  expect(document.body.textContent).toContain('执行者最新汇报')
  expect(document.body.textContent).toContain('重要判断以成果中的依据及独立核验为准')
  expect(document.body.textContent).not.toContain('旧轮次结论')
  expect(isWorkbenchStatus({ ...status, activities: [{ ...activities[0], progress: 'x'.repeat(2001) }] })).toBe(false)
})

test('persisted review checkpoints remain visible after interruption without claiming active execution or final submission', () => {
  const f = fixture()
  f.repo.binding = (() => ({ role: 'skill_checker', skillReviewRequestRevisionId: 'review-request' })) as never
  f.repo.revision = (() => undefined) as never
  f.repo.latest = (() => ({ kind: 'skill_check_draft', revision: 4, at: '2026-11-12T03:42:00Z',
    value: { checks: [{}, {}], gapChecks: [{}], procedureChecks: Array(12).fill({}) } })) as never
  const projected = workbenchActivities(f.runtime, f.repo, 'case', [{ ...f.task, status: 'failed' }], [
    { sessionId: 'worker', state: 'unknown', at: '2026-11-12T03:43:00Z' } as CallReservation,
  ])[0]!
  expect(projected).toMatchObject({ state: 'failed', at: '2026-11-12T03:42:00Z', lastAction: expect.stringContaining('2 条规则、1 个缺口、12 个规程目标') })
  expect(projected.step).not.toContain('正在'); expect(projected.lastAction).toContain('不代表最终核验提交')
})

test('live review counts use exact pinned targets, survive interruption and distinguish checkpoint completion from final submission', () => {
  const f = fixture()
  f.repo.binding = (() => ({ role: 'skill_checker', skillReviewRequestRevisionId: 'request' })) as never
  const nodes = Array.from({ length: 160 }, (_, n) => ({ id: 'n' + n }))
  const revisions = new Map(Object.entries({
    request: { id: 'request', kind: 'skill_check_request', caseId: 'case', value: { candidateRevisionId: 'candidate' } },
    candidate: { id: 'candidate', kind: 'skill_candidate', caseId: 'case', value: { specRevisionId: 'spec' } },
    spec: { kind: 'skill_spec', caseId: 'case', value: { spec: { schema: 'deeptacit.skill-spec.v3', rules: [{ id: 'r' }], questions: [{ id: 'q' }],
      procedure: { flows: [{ id: 'flow', nodes, conditions: [], edges: [], completionCriteria: [], paths: [] }] } } } },
  }))
  f.repo.revision = ((id: string) => revisions.get(id)) as never
  const value = { requestRevisionId: 'request', candidateRevisionId: 'candidate', checkerSessionId: 'worker', checks: [{ ruleId: 'r' }], gapChecks: [{ questionId: 'q' }],
    procedureChecks: nodes.slice(0, 144).map(item => ({ targetId: 'flow:node:' + item.id })) }
  value.procedureChecks.push({ targetId: 'flow:node:n0' }, { targetId: 'foreign' })
  let submitted = false
  f.repo.latest = ((_case: string, id: string) => id === 'skill-check-request' ? submitted ? { kind: 'skill_check', actor: 'worker', at: '2026-11-12T03:43:00Z', value } : undefined
    : { kind: 'skill_check_draft', revision: 5, at: '2026-11-12T03:42:00Z', value }) as never
  const activities = () => workbenchActivities(f.runtime, f.repo, 'case', [f.task], [])
  const status = (): WorkbenchStatus => ({ caseId: 'case', title: '核验', description: '正在处理', tone: 'running', configured: true,
    revalidationCount: 0, needsRevalidation: false, activities: activities() })
  expect(activities()[0]?.verificationProgress).toMatchObject({ procedure: { saved: 144, total: 160 }, rules: { saved: 1, total: 1 }, submitted: false })
  expect(isWorkbenchStatus(status())).toBe(true)
  let doc = new JSDOM(renderCurrentWorkStatus(status())).window.document
  expect(doc.querySelector('.dt-work-card [data-tacit-verification-progress] progress')?.getAttribute('value')).toBe('144')
  expect(doc.querySelector('progress')?.getAttribute('max')).toBe('160')
  expect(doc.querySelector('.dt-work-card [data-tacit-verification-progress]')?.textContent).toContain('尚未最终提交')
  expect(doc.querySelector('.dt-work-card details')).toBeNull()
  expect(doc.querySelector('.dt-work-detail')?.getAttribute('data-tacit-drawer')).toBe('当前工作')
  value.procedureChecks = nodes.map(item => ({ targetId: 'flow:node:' + item.id }))
  doc = new JSDOM(renderCurrentWorkStatus(status())).window.document
  expect(doc.querySelector('progress')?.getAttribute('value')).toBe('160')
  expect(doc.body.textContent).toContain('尚未最终提交')
  submitted = true
  expect(activities()[0]?.verificationProgress?.submitted).toBe(true)
  expect(renderCurrentWorkStatus(status())).toContain('完整核验已提交')
  submitted = false
  const interrupted = workbenchActivities(f.runtime, f.repo, 'case', [{ ...f.task, status: 'failed' }], [])
  expect(interrupted[0]).toMatchObject({ state: 'failed', verificationProgress: { procedure: { saved: 160, total: 160 }, submitted: false } })
  expect(renderCurrentWorkStatus({ ...status(), tone: 'warning', activities: interrupted })).toContain('进度保留')
  value.checkerSessionId = 'other'
  expect(activities()[0]?.verificationProgress).toBeUndefined()
})

test('live progress contract rejects malformed, fabricated and out-of-range counts', () => {
  const base: WorkbenchStatus = { caseId: 'case', title: '核验', description: '', tone: 'running', configured: true, revalidationCount: 0,
    needsRevalidation: false, activities: [{ title: '核验', role: '核验', state: 'running', step: '等待', verificationProgress: {
      rules: { saved: 5, total: 5 }, gaps: { saved: 8, total: 8 }, procedure: { saved: 144, total: 160 }, submitted: false } }] }
  expect(isWorkbenchStatus(base)).toBe(true)
  for (const patch of [{ procedure: { saved: 161, total: 160 } }, { procedure: { saved: -1, total: 160 } }, { rules: null },
    { procedure: { saved: '144', total: 160 } }, { procedure: { saved: 1.5, total: 160 } }, { submitted: 'true' }, { savedAt: 'bad' }]) {
    expect(isWorkbenchStatus({ ...base, activities: [{ ...base.activities[0], verificationProgress: { ...base.activities[0]!.verificationProgress, ...patch } }] })).toBe(false)
  }
})

test('current work keeps earlier-goal verification in history and reports actual latest coordinator activity', () => {
  const status: WorkbenchStatus = { caseId: 'case', title: '电源 Skill 尚未完成', description: '下一步核验电源候选', tone: 'waiting',
    configured: true, revalidationCount: 0, needsRevalidation: false, lastActivityAt: '2026-11-18T08:48:51.025Z', canContinue: true,
    caseControl: { phase: 'active', digest: 'a'.repeat(64), revision: 0, pendingUnknown: 0, canControl: true },
    activities: [{ title: '旧 IC 核验', role: '核验', state: 'completed', step: '已提交', currentGoal: false, at: '2026-11-18T08:19:28Z',
      verificationProgress: { rules: { saved: 5, total: 5 }, gaps: { saved: 8, total: 8 }, procedure: { saved: 160, total: 160 }, submitted: true } }] }
  const doc = new JSDOM(renderCurrentWorkStatus(status)).window.document
  expect(doc.querySelector('.dt-work-card > .dt-verification-progress')).toBeNull()
  const details = doc.querySelector('.dt-work-heading > h2 + strong + .dt-work-detail')
  expect(details?.getAttribute('href')).toContain('view=progress')
  expect(details?.getAttribute('title')).toContain('16:48:51')
  expect(doc.querySelector('.dt-work-strip-nav > .dt-case-control')?.getAttribute('aria-label')).toBe('停止')
  expect([...doc.querySelectorAll('.dt-work-strip a')].map(link => link.textContent)).toEqual(['详情 ↗'])
  const nextTask = new JSDOM(renderCurrentWorkStatus({ ...status, tone: 'running', activities: [
    { title: '主 Agent 协调调查与核验', role: '任务协调', state: 'running', step: '核对当前材料' },
    { ...status.activities[0]!, currentGoal: true },
  ] })).window.document
  expect(nextTask.querySelector('[data-tacit-verification-progress]')).toBeNull()
  expect(nextTask.querySelector('.dt-work-heading > strong')?.textContent).toBe('主 Agent 协调调查与核验')
  expect(nextTask.querySelector('.dt-work-heading > strong + .dt-work-detail')?.textContent).toBe('详情 ↗')
  expect(isWorkbenchStatus({ ...status, lastActivityAt: 'invalid' })).toBe(false)
})

test('a pre-step interruption keeps exact claimed event identities without retaining message bodies', () => {
  const p = new SessionActivities()
  const message = { source: { kind: 'dsh-superagent', form: 'relay' }, content: [{ type: 'text', text: JSON.stringify({ kind: 'candidate', trigger_id: 'event-a', secret: 'DO-NOT-RETAIN' }) }] }
  const events = [event('agent/inbox/spliced', 1, { target: 'next-step', start: 0, inserted: [message] }),
    event('turn/start', 2, { turn: 1 }), event('agent/inbox/spliced', 3, { target: 'next-step', start: 0, removedCount: 1, inserted: [] }),
    event('turn/end', 4, { turn: 1, reason: { kind: 'interrupted' } })]
  p.restore('s', events)
  expect(p.get('s')).toMatchObject({ phase: 'ended', endReason: 'interrupted', inputEventIds: ['event-a'] })
  expect(JSON.stringify(p.get('s'))).not.toContain('DO-NOT-RETAIN')
  p.observe('s', event('turn/start', 5, { turn: 2 }))
  expect(p.get('s')).toMatchObject({ phase: 'preparing', inputEventIds: [], endReason: undefined })
})

test('a claimed coordinator turn is visible before a model call and cannot leak across cases', () => {
  const f = fixture()
  f.runtime.sessions.activity = (() => ({ running: true, phase: 'preparing', tools: [], inputEventIds: ['event-a'] })) as never
  f.repo.event = (() => ({ caseId: 'case' })) as never
  expect(workbenchActivities(f.runtime, f.repo, 'case', [], [])).toMatchObject([
    { sessionId: 'main', state: 'running', step: '正在准备执行上下文' },
  ])
  expect(workbenchActivities(f.runtime, f.repo, 'other-case', [], [])).toEqual([])
})
