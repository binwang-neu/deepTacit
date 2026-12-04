import { afterEach, expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { guidedWorkbench, nextWorkbenchAction, statusText, workbenchStatus, type WorkbenchState } from '../src/tacit/domain/workbench-view.ts'
import { isWorkbenchStatus, renderCurrentWorkStatus, renderWorkbenchStatus } from '../src/tacit/workbench-status.ts'
import { workbenchState } from '../src/tacit/domain/workbench-state.ts'
import { readableResults } from '../src/tacit/domain/workbench-results.ts'
import { savedMaterials } from '../src/tacit/domain/workbench-materials.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import type { WorkCase } from '../src/tacit/model.ts'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { prepareDiscovery, assessmentFixture } from './fixtures/tacit/discovery.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import type { Output, Finding } from '../src/tacit/execution/types.ts'
const roots: string[] = []
function localStore() { const root = mkdtempSync(join(tmpdir(), 'tacit-workbench-guide-')); roots.push(root); return new Store(join(root, 'store.sqlite')) }
afterEach(() => { for (const root of roots.splice(0)) { const target = resolve(root); if (!target.startsWith(resolve(tmpdir()) + '/') || !target.includes('tacit-workbench-guide-')) throw new Error('Unexpected temporary test path'); rmSync(target, { recursive: true, force: true }) } })
const item: WorkCase = { id: 'case', project: 'local', title: '生产', objective: '谁创建项目？', scope: '本次材料', revision: 1, createdAt: '2026-11-11', updatedAt: '2026-11-11' }
const state = (patch: Partial<WorkbenchState> = {}): WorkbenchState => ({ revision: 'hash', paused: false, readOnly: false, configured: true, materials: 0, activeCalls: 0, tasks: 0, failed: false, unresolvedUnknown: false, results: 0, questions: 0, published: 0, needsRevalidation: false, ...patch })
const doc = (html: string) => new JSDOM(html).window.document

test('the composer renders a visible send action and keeps source editing in the same form', () => {
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'overview', state: state() }))
  const form = page.querySelector<HTMLFormElement>('#delegation-conversation form')!
  const send = form.querySelector('button[type=submit]')!
  const sources = form.querySelector<HTMLDetailsElement>('[data-tacit-composer-sources]')!
  expect(sources.open).toBe(false)
  const source = sources.querySelector<HTMLTextAreaElement>('[name=source]')!
  const feishu = sources.querySelector('.dt-source-heading [data-tacit-feishu-connect]')!
  expect(source.form).toBe(form)
  expect(source.labels?.[0]?.textContent).toBe('文件、文件夹或链接')
  expect(feishu.getAttribute('href')).toBe('/tacit/connections/feishu?case=case')
  expect(feishu.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(send.getAttribute('aria-label')).toBe('发送并继续')
  expect(send.querySelector('.dt-send-text')?.textContent).toBe('发送')
})

test('message bell sits immediately before information sources and opens an overlay outside normal layout', () => {
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'overview', state: state({ materials: 181 }) }))
  const bell = page.querySelector('[data-tacit-notification-center]')!
  expect(bell.querySelector('summary')?.getAttribute('aria-label')).toBe('消息中心')
  expect(bell.nextElementSibling?.classList.contains('dt-sources-link')).toBe(true)
  expect(Array.from(page.querySelectorAll('[data-tacit-material-count]'), node => node.textContent)).toEqual(['181', '181'])
  expect(bell.nextElementSibling?.getAttribute('aria-label')).toBe('信息源，181 份材料')
  expect(bell.querySelector('section')?.textContent).toContain('最近 10 条')
  for (const details of page.querySelectorAll<HTMLDetailsElement>('.dt-notification-center,.dt-case-switch,.dt-composer-tools>details')) {
    const summary = details.querySelector('summary')!
    const before = page.defaultView!.getComputedStyle(summary).marginBottom
    details.open = true
    expect(page.defaultView!.getComputedStyle(summary).marginBottom).toBe('0px')
    expect(before).toBe('0px')
  }
})

test('first use accepts a business goal with explicit delegation boundaries instead of investigation configuration', () => {
  const page = doc(guidedWorkbench({ cases: [], token: 'csrf', view: 'overview' }))
  expect(page.querySelectorAll('form')).toHaveLength(1)
  const form = page.querySelector('form')!
  expect(form.action).toContain('/tacit/delegation/submit'); expect(form.querySelector('[name=token]')?.getAttribute('value')).toBe('csrf')
  expect(form.querySelector('[name=message][required]')).not.toBeNull()
  expect(form.querySelector('[name=title]')).toBeNull(); expect(form.querySelector('[name=scope]')).toBeNull()
  expect(form.textContent).not.toContain('委托与用量说明')
  expect(form.querySelector('button[type=submit]')?.textContent).toContain('委托 DeepTacit')
  expect(page.body.textContent).not.toContain('staging'); expect(page.querySelector('input[name=actor]')).toBeNull()
})

test('saved materials plus pause is not presented as failed submission and progress never repeats the directory form', () => {
  const s = state({ paused: true, materials: 2 })
  expect(statusText(s).title).toContain('材料已准备')
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'progress', state: s, slots: { progress: '<article id="investigation-progress">已保存，不要重复提交</article>' } }))
  expect(page.querySelector('[aria-label="当前处理状态"]')?.textContent).toContain('不代表提交失败')
  expect(page.querySelector('form[action="/tacit/investigation/start"]')).toBeNull()
  expect(page.querySelector('main')?.getAttribute('data-tacit-poll-url')).toBe('/tacit/workbench/status?case=case')
  expect(page.querySelector('[aria-current=page]')?.textContent).toContain('生产')
})

test.each(['materials', 'results', 'questions', 'work', 'skills', 'advanced'] as const)('%s receives status-only polling without automatic page reload', view => {
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view, state: state(), slots: { [view]: '<p>content</p>' } }))
  expect(page.querySelector('main')?.getAttribute('data-tacit-poll-url')).toBe('/tacit/workbench/status?case=case')
  expect(page.querySelector('main')?.getAttribute('data-tacit-poll-mode')).toBe('status')
})

test('the results header has no redundant history link when processing is paused', () => {
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'overview', state: state({ paused: true, results: 1, questions: 2, published: 1, materials: 137 }) }))
  expect(page.querySelector('.dt-result-head h2')?.textContent).toBe('成果')
  expect(page.querySelector('.dt-result-head')?.textContent).not.toContain('使用与迭代记录')
  expect(page.body.textContent).toContain('已有可审阅结果')
  expect(page.body.textContent).not.toContain('调查已全部完成')
})

test('unresolved unknown has priority, whereas a prepared task or system publication is not a human approval', () => {
  expect(statusText(state({ unresolvedUnknown: true, published: 1 })).title).toContain('结果待核对')
  expect(statusText(state({ tasks: 1 })).title).toContain('排队')
  expect(statusText(state({ results: 1 })).description).toContain('系统发布不等于生产批准')
})

test('saved reviews waiting on dispatch expose the same guidance in the card, details and live status', () => {
  const saved = state({ pendingReviewHandoffs: 17, needsRevalidation: true, revalidationCount: 37, delegation: { state: 'active', hasReply: true } })
  const status = workbenchStatus(saved, item.id)
  expect(isWorkbenchStatus(JSON.parse(JSON.stringify(status)))).toBe(true)
  expect(status.description).toContain('17 项已交办的复核等待派发')
  expect(status.description).toContain('按原交办范围自动续派')
  for (const render of [renderCurrentWorkStatus, renderWorkbenchStatus]) {
    const page = doc(render(status))
    expect(page.body.textContent).not.toContain('在对话中继续')
    expect(page.querySelector('.dt-work-revalidation-link')?.textContent).toContain('37 项')
    expect(page.querySelector('form')).toBeNull()
    for (const blocked of [{ paused: true }, { tasks: 1 }, { activeCalls: 1 }, { unresolvedUnknown: true },
      { revalidationBlockedReason: '需要操作员权限' }, { configured: false }, { pendingReviewHandoffs: 0 }]) {
      expect(doc(render(workbenchStatus({ ...saved, ...blocked }, item.id))).querySelector('[data-tacit-continue-review-dispatch]')).toBeNull()
    }
  }
  const recovery = workbenchStatus({ ...saved, callHistory: { unknownCount: 1, authorizedUnknownCount: 0, terminalCount: 0,
    coordinatorSessionId: 'main', recoveryTasks: [{ sessionId: 'main', title: '主 Agent' }] } }, item.id)
  expect(isWorkbenchStatus(JSON.parse(JSON.stringify(recovery)))).toBe(true)
  expect(recovery.description).toContain('主 Agent 有调用结果或费用待核对')
  const card = doc(renderCurrentWorkStatus(recovery))
  expect(card.querySelector('.dt-work-detail')?.getAttribute('href')).toBe('/tacit/workbench?case=case&view=progress#model-recovery')
  expect(card.querySelector('[data-tacit-continue-review-dispatch]')).toBeNull()
  expect(statusText({ ...saved, reviewDispatchIssue: '事项预算不足，请核对用量。' })).toMatchObject({
    title: '成果复核暂缓派发', description: expect.stringContaining('事项预算不足'), tone: 'warning',
  })
})

test('untrusted titles and objectives are text, not executable markup', () => {
  const page = doc(guidedWorkbench({ cases: [{ ...item, title: '<img src=x onerror=alert(1)>' }], current: { ...item, objective: '<script>bad()</script>' }, token: 'csrf', view: 'overview', state: state() }))
  expect(page.querySelector('img')).toBeNull(); expect(page.querySelector('script')).toBeNull()
  expect(page.body.textContent).toContain('<script>bad()</script>')
})

test('readonly projection is stable and never reserves model calls; authorized old unknown is not an active blockage', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} }), ledger = new BudgetLedger(store)
  const runtime = { store } as Runtime
  try {
    repo.write({ key: 'case', caseId: 'case', objectId: 'case', expectedRevision: 0, actor: 'human', origin: 'user', inputSnapshot: 'synthetic', kind: 'case', value: { title: '生产', objective: '谁负责', scope: '本案' } })
    ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 5, maxInputTokens: 1000, maxOutputTokens: 1000 })
    const before = workbenchState(runtime, repo, ledger, 'case', true)
    expect(workbenchState(runtime, repo, ledger, 'case', true)).toEqual(before)
    expect(ledger.calls('case')).toHaveLength(0)
    ledger.reserve({ callId: 'old', budgetId: 'budget', caseId: 'case', sessionId: 'worker' }, 10, 5)
    ledger.dispatch('old', 'fixture', 'fixture'); ledger.unknown('old', { reason: 'synthetic' })
    expect(workbenchState(runtime, repo, ledger, 'case', true)).toMatchObject({ unresolvedUnknown: false, callHistory: { unknownCount: 1, authorizedUnknownCount: 0 } })
    ledger.authorizeUnknownRetry('old', 'actual-human', 'explicit synthetic confirmation')
    expect(workbenchState(runtime, repo, ledger, 'case', true)).toMatchObject({ unresolvedUnknown: false, callHistory: { unknownCount: 1, authorizedUnknownCount: 1 } })
    expect(ledger.call('old')?.state).toBe('unknown'); expect(ledger.call('old')?.inputTokens).toBe(10)
  } finally { store.close() }
})

test('results expose the readable answer with limitations and a fixed report download, not just a verification counter', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} }), ledger = new BudgetLedger(store), runtime = { store } as Runtime
  try {
    const workspace = new DomainWorkspace(runtime, repo, ledger)
    workspace.save('local', { key: 'case', action: 'save', caseId: '', expectedRevision: 0, actor: 'human', note: 'new', title: '生产', objective: '谁创建计划', scope: '本案' })
    const selected = workspace.cases('local')[0]!
    workspace.save('local', { key: 'manual', action: 'result', caseId: selected.id, expectedRevision: 1, actor: 'human', note: 'manual', content: '通常由计划员负责。', limitations: '不确定具体个人，不代表现行SOP。' })
    const page = doc(readableResults(repo, workspace, selected.id))
    expect(page.querySelector('#output')?.textContent).toContain('通常由计划员负责')
    expect(page.body.textContent).toContain('不确定具体个人')
    expect(page.querySelector('a[download][href^="/tacit/result.md?"]')).not.toBeNull()
    expect(page.body.textContent).toContain('人工登记')
    expect(ledger.calls(selected.id)).toHaveLength(0)
  } finally { store.close() }
})

test('materials browsing is paginated and scoped, without inventing model-read receipts or outside-case previews', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} })
  try {
    for (let i = 0; i < 23; i++) repo.write({ key: String(i), caseId: 'case', objectId: 'source-' + i, kind: 'material', expectedRevision: 0, inputSnapshot: 'synthetic', actor: 'human', origin: 'user', value: { id: 'source-' + i, title: '聊天-' + i, kind: 'txt', hash: 'hash', coverage: 'partial', regions: [{ id: 'P0001', locator: '段落1', text: '真实片段 <script>not executable</script>' }], warnings: [] } })
    const page = doc(savedMaterials(repo, 'case', new URLSearchParams({ source: 'source-3', region: 'P0001' })))
    expect(page.querySelectorAll('.wb-material-row')).toHaveLength(20)
    expect(page.querySelector('#material-preview')?.textContent).toContain('真实片段')
    expect(page.querySelector('script')).toBeNull()
    expect(page.body.textContent).toContain('不会计作 AI 已核读')
    expect(doc(savedMaterials(repo, 'case', new URLSearchParams({ source: 'foreign-source' }))).querySelector('[role=alert]')?.textContent).toContain('当前事项中没有')
    expect(Number(store.db.prepare('SELECT COUNT(*) n FROM tacit_read_receipt').get()!.n)).toBe(0)
  } finally { store.close() }
})


test('provider account wait is visible without being confused with task failure or active execution', () => {
  const providerReadiness = { schema: 'deeptacit.provider-readiness.v1' as const, state: 'waiting' as const, reason: 'QUOTA_UNKNOWN' as const, supportsImages: false, networkChecked: false as const, automaticModelRestart: false as const }
  const waiting = state({ providerReadiness, materials: 136, tasks: 1, failed: true })
  expect(statusText(waiting)).toMatchObject({ title: '模型服务等待处理', tone: 'warning' })
  expect(statusText(waiting).description).toContain('HTTP 429')
  expect(statusText({ ...waiting, activeCalls: 1 }).title).toBe('AI 正在处理')
  expect(statusText({ ...waiting, unresolvedUnknown: true }).title).toContain('结果待核对')
  expect(statusText({ ...waiting, paused: true }).title).toContain('已暂停')
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'progress', state: waiting }))
  expect(page.querySelector('[aria-label="当前处理状态"]')?.textContent).toContain('刷新页面不会重试')
})

test('provider wait changes are included in the readonly polling revision', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} }), ledger = new BudgetLedger(store)
  try {
    const runtime = { store } as Runtime
    const waiting = { schema: 'deeptacit.provider-readiness.v1' as const, state: 'waiting' as const, reason: 'AUTH' as const, supportsImages: false, networkChecked: false as const, automaticModelRestart: false as const }
    const before = workbenchState(runtime, repo, ledger, 'case', true, waiting)
    const after = workbenchState(runtime, repo, ledger, 'case', true, { ...waiting, state: 'unchecked' })
    expect(before.revision).not.toBe(after.revision)
    expect(workbenchState(runtime, repo, ledger, 'case', true, waiting)).toEqual(before)
    expect(ledger.calls('case')).toHaveLength(0)
  } finally { store.close() }
})

test('next actions respect execution, local revalidation and Skill readiness instead of only the result count', () => {
  const available = state({ results: 3, hasSkills: true })
  expect(nextWorkbenchAction(available)).toMatchObject({ view: 'skills' })
  expect(nextWorkbenchAction({ ...available, needsRevalidation: true })).toMatchObject({ view: 'results', fragment: 'change-impact' })
  expect(nextWorkbenchAction({ ...available, activeCalls: 1, needsRevalidation: true })).toMatchObject({ view: 'progress' })
  expect(nextWorkbenchAction({ ...available, unresolvedUnknown: true })).toMatchObject({ view: 'progress' })
  expect(nextWorkbenchAction({ ...available, readOnly: true })).toMatchObject({ view: 'skills', label: '查看与下载已有成果' })
  expect(nextWorkbenchAction({ ...available, paused: true })).toMatchObject({ view: 'results', label: '阅读当前结果' })
  expect(statusText(state({ results: 1, recentCompletedCount: 2, needsRevalidation: true })).title).toBe('最近 2 项任务已完成')
  expect(statusText(state({ results: 1, questions: 2, tasks: 1 })).title).toBe('调查已排队，等待处理')
})

test('queued, running and waiting work keeps its status while results have a separate review link', () => {
  const backlog = { results: 1, needsRevalidation: true, revalidationCount: 41, revalidationVerifying: 2 }
  const queued = { title: '定向调查', step: '等待调度', role: '调查', state: 'pending' as const }
  const running = { title: '主 Agent 协调调查与核验', step: '正在请求模型，等待响应', role: '任务协调', state: 'running' as const }
  const waiting = { ...queued, state: 'waiting' as const, step: '等待补充原始材料' }
  const scenarios: Array<[Partial<WorkbenchState>, string, string]> = [
    [{ tasks: 1, activities: [queued] }, '调查已排队，等待处理', 'waiting'],
    [{ tasks: 1, activeCalls: 1, delegation: { state: 'active', hasReply: true }, activities: [queued, running] }, running.title, 'running'],
    [{ tasks: 1, activities: [waiting] }, '有任务等待处理', 'waiting'],
    [{ recentCompletedCount: 2 }, '最近 2 项任务已完成', 'ready'],
    [{ routingBlocker: { code: 'session_interrupted', reason: '模型请求已中断' } }, '任务衔接受阻，尚未完成', 'warning'],
  ]
  for (const [patch, title, tone] of scenarios) {
    const status = state({ ...backlog, ...patch })
    const view = (name: 'overview' | 'progress') => doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: name, state: status }))
    const compact = view('overview').querySelector('.dt-work-strip')!
    expect(compact.querySelector('.dt-work-heading strong')?.textContent).toBe(title)
    expect(compact.classList.contains(tone)).toBe(true)
    const link = compact.querySelector(':scope > .dt-work-revalidation-link')
    expect(link?.textContent).toBe('成果待复核 · 41 项 ↗')
    expect(link?.getAttribute('href')).toBe('/tacit/workbench?case=case&view=results#change-impact')
    const details = view('progress')
    expect(details.querySelector('.wb-status-title')?.textContent).toBe(title)
    expect(details.querySelector('[aria-label="成果复核"]')?.textContent).toContain('2 项等待独立核验。')
  }
  expect(nextWorkbenchAction(state({ ...backlog, tasks: 1, activities: [queued] })).view).toBe('progress')
})

test('generic results expose exact verification and auditable inference without overwriting history or inventing approval', () => {
  const f = skillFixture({ modern: true })
  try {
    const { knowledge } = prepareDiscovery(f), finding = knowledge.value as Finding
    finding.discovery!.alternatives[0]!.explanation = '<img src=x onerror=alert(1)>'
    const output: Output = { matters: [], knowledge: [finding], artifacts: [], questions: [], limitations: ['提交时：待核验'] }
    const snapshot = materialSnapshot(f.repository, 'case')
    const candidate = f.repository.write({ key: 'candidate-one', caseId: 'case', objectId: 'candidate-result', kind: 'candidate', expectedRevision: 0,
      inputSnapshot: snapshot, actor: 'investigator', origin: 'agent', value: { output, inputSourceIds: ['source'] } })
    const check = f.repository.write({ key: 'verify-one', caseId: 'case', objectId: 'verification-' + candidate.id, kind: 'verification', expectedRevision: 0,
      inputSnapshot: snapshot, actor: 'independent-verifier', origin: 'agent', value: { candidateRevisionId: candidate.id, verdict: 'supported', reason: '仅支持实际选人范围内的辅助核对。',
        checks: [{ group: 'knowledge', key: finding.key, verdict: 'supported', reasoning: '后续更正收窄了原始表述。', citations: finding.citations, reasoningAssessment: assessmentFixture() }] } })
    const workspace = new DomainWorkspace(f.runtime, f.repository, f.ledger)
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    let page = doc(readableResults(f.repository, workspace, 'case', candidate.id))
    expect(page.querySelector('#output > .wb-result-card .eyebrow')?.textContent).toContain('指定结果版本')
    expect(page.querySelector('[aria-label="该结果版本的核验结论"]')!.textContent).toContain('已检查 1/1 项，其中 1 项获得支持')
    expect(page.body.textContent).toContain('仅支持实际选人范围内的辅助核对')
    expect(page.querySelector('.wb-knowledge-reasoning')!.textContent).toContain('跨材料推导')
    expect(page.querySelector('.wb-knowledge-reasoning')!.textContent).toContain('其他解释')
    expect(page.querySelector('.wb-knowledge-reasoning')!.textContent).toContain(finding.discovery!.evidenceVersions![0]!.materialRevisionId)
    expect(page.querySelector('img')).toBeNull(); expect(page.querySelector('script')).toBeNull()
    expect(page.body.textContent).toContain('提交时：待核验')
    expect(page.body.textContent).toContain('人工尚未确认')
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    f.repository.write({ key: 'candidate-two', caseId: 'case', objectId: candidate.objectId, kind: 'candidate', expectedRevision: 1,
      inputSnapshot: snapshot, actor: 'investigator-two', origin: 'agent', value: { output: { ...output, limitations: ['新提交仍待核验'] }, inputSourceIds: ['source'] } })
    page = doc(readableResults(f.repository, workspace, 'case'))
    const history = page.querySelector<HTMLDetailsElement>('#output > details')!
    expect(history.open).toBe(false)
    expect(history.querySelector(':scope > summary')?.textContent).toMatch(/^历史详情 · \d+ 条$/)
    expect(page.querySelector('#output > .wb-result-card')).toBeNull()
    expect(history.querySelector('.wb-result-card')).not.toBeNull()
    expect(page.querySelector('.wb-result-card .wb-verification-summary')!.textContent).not.toContain('仅支持实际选人范围内')
    expect(f.repository.revision(candidate.id)).toEqual(candidate)
    expect(f.repository.revision(check.id)).toEqual(check)
    expect(f.ledger.calls('case')).toHaveLength(0)
  } finally { f.close() }
})

test('primary outcomes span the workspace below current work; real knowledge verification cannot carry over to a new revision', async () => {
  const { workbenchKnowledge } = await import('../src/tacit/domain/workbench-results.ts')
  const f = skillFixture()
  try {
    const knowledge = f.knowledge, snapshot = materialSnapshot(f.repository, 'case', ['source'])
    const output = { matters: [], knowledge: [knowledge.value], artifacts: [], questions: [], investigations: [], answers: [] }
    const candidate = f.repository.write({ key: 'ui-candidate', caseId: 'case', objectId: 'ui-candidate', kind: 'candidate', expectedRevision: 0, actor: 'investigator', origin: 'agent', inputSnapshot: snapshot,
      value: { inputSourceIds: ['source'], componentRevisionIds: [knowledge.id], output } })
    f.repository.write({ key: 'ui-check', caseId: 'case', objectId: 'verification-' + candidate.id, kind: 'verification', expectedRevision: 0, actor: 'independent', origin: 'agent', inputSnapshot: snapshot,
      value: { candidateRevisionId: candidate.id, verdict: 'supported', checks: [{ group: 'knowledge', key: 'condition', verdict: 'supported', reasoning: '合成界面测试' }] } })
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const known = workbenchKnowledge(f.repository, 'case')
    expect(known.count).toBe(1); expect(known.html).toContain('data-knowledge-state="verified"'); expect(known.html).toContain('selected=' + knowledge.id)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    f.write('knowledge', 'knowledge', { ...knowledge.value as Finding, statement: '<script>新版本</script>' })
    const next = workbenchKnowledge(f.repository, 'case')
    expect(next.count).toBe(1); expect(next.html).toContain('data-knowledge-state="pending"')
    expect(next.html).not.toContain('<script>'); expect(next.html).toContain('&lt;script&gt;')
    const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'overview', state: state(), knowledge: next }))
    expect(page.querySelector('.dt-current-work + .dt-workspace')).not.toBeNull()
    expect(page.querySelector('.dt-workspace')!.firstElementChild!.classList.contains('dt-results')).toBe(true)
    expect(page.querySelector('.dt-workspace')!.lastElementChild!.id).toBe('dt-conversation-panel')
    expect(page.querySelectorAll('[role=tab]')).toHaveLength(2)
    expect(page.body.textContent).not.toContain('交付成果')
    expect(page.querySelectorAll('.dt-result-navigation .view-switch')).toHaveLength(2)
    expect(page.querySelector('.dt-result-navigation [role=tablist]')).not.toBeNull()
    expect(page.querySelector('.dt-result-scroll .view-bar,.dt-result-scroll .view-switch')).toBeNull()
    expect(page.querySelector('.result-panel > .result-head + .result-scroll + .result-bottom')).not.toBeNull()
    expect(page.querySelector('.dt-current-work [data-tacit-live-status]')).not.toBeNull()
    expect(page.body.textContent).not.toContain('持续观察中')
  } finally { f.close() }
})

test('knowledge cards show the most recently saved revision first, including updates to older cards', async () => {
  const { workbenchKnowledge } = await import('../src/tacit/domain/workbench-results.ts')
  const f = skillFixture()
  try {
    const original = f.knowledge.value as Finding
    const titles = () => [...doc(workbenchKnowledge(f.repository, 'case').html).querySelectorAll('.dt-knowledge-card h3')].map(heading => heading.textContent)
    f.write('second-knowledge', 'knowledge', { ...original, key: 'second', title: '较晚新增' })
    expect(titles()).toEqual(['较晚新增', original.title])
    f.write('knowledge', 'knowledge', { ...original, title: '最新修订' })
    expect(titles()).toEqual(['最新修订', '较晚新增'])
  } finally { f.close() }
})

test('knowledge detail opens an exact same-case record without authoring forms or substitution of current originals', async () => {
  const { workbenchKnowledgeDetail } = await import('../src/tacit/domain/workbench-results.ts')
  const f = skillFixture()
  try {
    const page = doc(workbenchKnowledgeDetail(f.repository, 'case', f.knowledge.id)!)
    expect(page.querySelector('#knowledge-detail h2')!.textContent).toBe('测试规则')
    expect(page.querySelector('form')).toBeNull()
    expect(page.querySelector('a[href^="/tacit/api/material?"]')!.getAttribute('href')).toContain(f.source.id)
    f.write('source', 'material', { ...f.source.value as object, regions: [{ id: 'r', locator: 'new', text: '新原件不能替换旧引用' }] })
    const unchanged = doc(workbenchKnowledgeDetail(f.repository, 'case', f.knowledge.id)!)
    expect(unchanged.querySelector('a[href^="/tacit/api/material?"]')!.getAttribute('href')).toContain(f.source.id)
    const missing = f.write('orphan', 'knowledge', { ...f.knowledge.value as Finding, citations: [{ sourceId: 'missing', regionId: 'r', quote: '没有原件' }] })
    const unresolved = doc(workbenchKnowledgeDetail(f.repository, 'case', missing.id)!)
    expect(unresolved.body.textContent).toContain('未解析到引用时的确切材料版本')
    expect(unresolved.querySelector('a[href^="/tacit/api/material?"]')).toBeNull()
    expect(workbenchKnowledgeDetail(f.repository, 'other', f.knowledge.id)).toBeUndefined()
    expect(workbenchKnowledgeDetail(f.repository, 'case', f.source.id)).toBeUndefined()
  } finally { f.close() }
})


test('sidebar workspace action uses the exact reference gear button rather than an information or advanced link', () => {
  const page = doc(guidedWorkbench({ cases: [item], current: item, token: 'csrf', view: 'overview', state: state() }))
  const gear = page.querySelector('button.side-settings')!
  expect(gear.getAttribute('aria-label')).toBe('工作空间说明')
  expect(gear.querySelector('path')!.getAttribute('d')).toBe('M9.8 4.83 10 2h4l.2 2.83 2.91 1.68 2.55-1.24 2 3.46-2.35 1.59v3.36l2.35 1.59-2 3.46-2.55-1.24-2.91 1.68L14 22h-4l-.2-2.83-2.91-1.68-2.55 1.24-2-3.46 2.35-1.59v-3.36L2.34 8.73l2-3.46 2.55 1.24Z')
  expect(gear.querySelector('circle')!.getAttribute('r')).toBe('3')
  expect(gear.hasAttribute('data-tacit-drawer')).toBe(false)
  expect(page.querySelector('a.side-settings')).toBeNull()
})

test('source categories follow saved provenance, including inherited attachments and historical references', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} })
  try {
    const items = [
      { id: 'file', paths: ['/docs/plan.docx'], links: [{ url: 'https://example.org/', locator: 'P1' }] },
      { id: 'image', parents: [{ sourceId: 'file' }] },
      { id: 'message', remote: { provider: 'feishu' }, paths: ['/cache/message.json'] },
      { id: 'web', paths: ['https://example.org/'], parents: [{ sourceId: 'message' }] },
      { id: 'web-reference', regions: [{ id: 'L1', locator: 'url-reference', text: 'https://example.org/' }] },
      { id: 'note' }, { id: 'orphan', parents: [{ sourceId: 'orphan' }] },
    ]
    for (const item of items) repo.write({ key: item.id, caseId: 'case', objectId: item.id, kind: 'material',
      expectedRevision: 0, inputSnapshot: 'fixture', actor: 'human', origin: 'user', value: { title: item.id, kind: 'txt', regions: [], ...item } })
    const render = (query: string) => doc(savedMaterials(repo, 'case', new URLSearchParams(query)))
    const index = render('')
    expect(index.querySelectorAll('.wb-material-row')).toHaveLength(0)
    expect([...index.querySelectorAll('.wb-source-count')].map(node => node.textContent)).toEqual(['2 份材料', '2 份材料', '1 份材料', '2 份材料'])
    const linkPage = render('sourceCategory=links&q=web-reference')
    expect(linkPage.querySelectorAll('.wb-material-row')).toHaveLength(1)
    expect(linkPage.querySelector('.wb-source-origins')?.textContent).toContain('https://example.org/')
    expect(linkPage.querySelector('.wb-material-row a')?.getAttribute('href')).toContain('sourceCategory=links')
    expect(render('source=image').querySelector('.wb-source-heading h2')?.textContent).toBe('本地目录')
    expect(render('source=message').querySelector('.wb-source-heading h2')?.textContent).toBe('来源会话待确认')
  } finally { store.close() }
})

test.each(['enterprise-oa', 'enterprise-erp'])('%s detail uses the shared drawer parent for its only back control', connection => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} })
  try {
    const page = doc(savedMaterials(repo, 'case', new URLSearchParams({ sourceCategory: 'enterprise', sourceConnection: connection }),
      { enterprise: () => '<h2>连接详情</h2>' }))
    const back = Array.from(page.querySelectorAll('a[href]')).filter(link =>
      link.getAttribute('href') === '/tacit/workbench?case=case&view=materials&sourceCategory=enterprise')
    expect(back).toHaveLength(1)
    expect(back[0]?.getAttribute('data-tacit-drawer-parent')).toBe('企业系统')
  } finally { store.close() }
})

test('Feishu group navigation keeps receipts, original revisions and searches scoped to the selected chat', () => {
  const store = localStore(), repo = new DomainRepository(store, { enqueue() {} })
  try {
    const save = (id: string, title: string, provenance: object, previous = 0, caseId = 'case') => repo.write({
      key: [caseId, id, previous].join('/'), caseId, objectId: id, kind: 'material', expectedRevision: previous,
      inputSnapshot: 'fixture', actor: 'human', origin: 'user', value: { id, title, kind: 'txt', regions: [], ...provenance },
    })
    const a = { remote: { provider: 'feishu', chatId: 'oc_first' } }
    const b = { paths: ['feishu://oc_second/om_message'] }
    const first = save('shared', '附件甲', a)
    const second = save('shared', '附件乙', b, 1)
    save('shared', '本地文件名', { paths: ['/docs/shared.txt'] }, 2)
    save('child', '子附件', { parents: [{ sourceId: 'shared' }] })
    save('second-only', '独立消息', b)
    save('foreign', '另一个事项', a, 0, 'different-case')
    for (let i = 0; i < 20; i++) save('first-' + i, '群内消息 ' + i, a)
    const render = (params: Record<string, string>) => doc(savedMaterials(repo, 'case', new URLSearchParams({ sourceCategory: 'feishu', ...params })))
    const groups = render({})
    expect([...groups.querySelectorAll('.wb-source-count')].map(node => node.textContent)).toEqual(['22 份材料', '3 份材料'])
    expect(groups.querySelector('#saved-materials')).toBeNull()
    for (const [chat, title, revision] of [['oc_first', '附件甲', first.id], ['oc_second', '附件乙', second.id]] as const) {
      const page = render({ sourceChat: chat, source: 'shared' })
      expect(page.querySelector('#material-preview h2')?.textContent).toBe(title)
      expect(page.querySelector('#material-preview a')?.getAttribute('href')).toContain(revision)
      expect(page.querySelector('input[name=sourceChat]')?.getAttribute('value')).toBe(chat)
    }
    const page = render({ sourceChat: 'oc_first', q: '消息' })
    expect(page.querySelector('.wb-material-row a')?.getAttribute('href')).toContain('sourceChat=oc_first')
    expect(render({ sourceChat: 'oc_first' }).querySelector('.wb-actions a')?.getAttribute('href')).toContain('sourceChat=oc_first')
    expect(render({ sourceChat: 'oc_first', page: '1' }).querySelectorAll('.wb-material-row')).toHaveLength(2)
    expect(render({ sourceChat: 'oc_first', q: '独立消息' }).querySelectorAll('.wb-material-row')).toHaveLength(0)
    expect(render({ sourceChat: 'oc_first', source: 'second-only' }).querySelector('#material-preview')).toBeNull()
    expect(render({ sourceChat: 'oc_missing' }).querySelector('[role=alert]')?.textContent).toContain('没有这个飞书会话')
    expect(render({ sourceCategory: 'local', source: 'shared' }).querySelector('#material-preview h2')?.textContent).toBe('本地文件名')
  } finally { store.close() }
})
