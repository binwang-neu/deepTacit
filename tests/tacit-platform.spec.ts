import * as feishuSetup from '../src/tacit/domain/feishu-connection.ts'
import { draftScore } from '../src/tacit/media/score.ts'
import * as skillViews from '../src/tacit/skills/view.ts'
import * as coverageReads from '../src/tacit/domain/coverage.ts'
import * as skillRecovery from '../src/tacit/domain/skill-recovery.ts'
import type { ProviderReadiness } from '../src/tacit/domain/provider-readiness.ts'
import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { modelRecoveryPlans } from '../src/tacit/domain/model-recovery.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { advanceDelegation, delegationRoutingBlockers, withDelegationRoute } from '../src/tacit/domain/delegation.ts'
import { delegationActions } from '../src/tacit/domain/delegation-actions.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { revalidationContext } from '../src/tacit/domain/revalidation-context.ts'
import { workspaceHttp } from '../src/tacit/domain/workspace-http.ts'
import { domainHttp } from '../src/tacit/domain/http.ts'
import { initialWorkspaceTarget, platformLink, workspaceTarget, workspaceDocumentEntry } from '../src/tacit/platform-navigation.ts'
import { JSDOM } from 'jsdom'
import type { Finding, Material } from '../src/tacit/execution/types.ts'
import { bindDiscovery } from '../src/tacit/domain/discovery.ts'
import { argumentFixture, discoveryRefs } from './fixtures/tacit/discovery.ts'

test('skill API and workbench requests enforce origin, CSRF, selected current knowledge and readonly without model requests', async () => {
  const f = fixture()
  try {
    f.repository.authorize({ id: 'skill-parent', caseId: 'skill-case', objective: '合成测试', sourceIds: ['skill-source'],
      operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'user', active: true })
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown) => f.repository.write({ key: objectId, caseId: 'skill-case',
      objectId, kind, expectedRevision: 0, inputSnapshot: 'synthetic', origin: 'user', actor: 'user', value })
    write('skill-case', 'case', { title: '合成测试', objective: '合成规则编制', scope: '', mandateId: 'skill-parent' })
    write('skill-source', 'material', { id: 'skill-source', title: '合成材料', kind: 'txt', hash: domainDigest('合成条件'), blob: 'private-file', paths: [], parents: [],
      importedAt: new Date().toISOString(), coverage: 'complete', regions: [{ id: 'r', locator: 'line:1', text: '合成条件' }], warnings: [], links: [], images: [], attachments: [] } satisfies Material)
    const knowledge = write('skill-knowledge', 'knowledge', { key: 'condition', title: '合成规则', statement: '合成条件', kind: 'rule',
      scope: { process: '合成测试', product: '', stage: '', node: '', batch: '', sopVersion: '' }, citations: [{ sourceId: 'skill-source', regionId: 'r', quote: '合成条件' }],
      counterEvidence: [], uncertainty: '未业务核定', relation: 'new', relatedKey: '', verification: 'candidate' } satisfies Finding)
    const input = { key: 'request', caseId: 'skill-case', name: 'deeptacit-synthetic', objective: '编制合成技能', knowledgeRevisionIds: [knowledge.id], expectedRevision: 0, actor: 'human' }
    const endpoint = '/tacit/api/skills/request'
    expect((await f.request(endpoint, 'POST', input)).status).toBe(403)
    expect((await f.request(endpoint, 'POST', input, { 'x-tacit-request': '1', origin: 'https://other.example' })).status).toBe(403)
    const html = (await f.request('/tacit/workbench?case=skill-case&view=advanced')).body
    const document = new JSDOM(html).window.document
    const form = document.querySelector<HTMLFormElement>('form[action="/tacit/skills/request"]')!
    expect(form).not.toBeNull()
    const token = form.querySelector<HTMLInputElement>('input[name="token"]')!.value
    expect((await f.request('/tacit/skills/request', 'POST', new URLSearchParams({ ...Object.fromEntries(Object.entries(input).map(([key, value]) => [key, String(value)])), token: 'bad' }))).status).toBe(400)
    const fields = new URLSearchParams({ key: 'form-request', caseId: 'skill-case', name: 'deeptacit-form-synthetic', objective: '编制合成技能', knowledgeRevisionIds: knowledge.id,
      expectedRevision: '0', actor: 'human', token })
    const submitted = await f.request('/tacit/skills/request', 'POST', fields)
    expect(submitted.status).toBe(303); expect(submitted.headers.location).toContain('#business-skills')
    const result = await f.request(endpoint, 'POST', input, { 'x-tacit-request': '1' })
    expect(result.status).toBe(200)
    expect(JSON.parse((await f.request(endpoint, 'POST', input, { 'x-tacit-request': '1' })).body)).toEqual(JSON.parse(result.body))
    // The desktop main process checks its own origin and strips it before forwarding.
    expect(JSON.parse((await f.request(endpoint, 'POST', input, { 'x-tacit-request': '1', origin: undefined })).body)).toEqual(JSON.parse(result.body))
    expect((await f.request(endpoint, 'POST', input, { origin: undefined })).status).toBe(403)
    for (const origin of ['null', 'https://other.example', 'dsh-app://app'])
      expect((await f.request(endpoint, 'POST', input, { origin, 'x-tacit-request': '1' })).status).toBe(403)
    expect((await f.request(endpoint, 'POST', input, { origin: undefined, 'sec-fetch-site': 'cross-site', 'x-tacit-request': '1' })).status).toBe(403)
    const status = JSON.parse((await f.request('/tacit/api/skills?case=skill-case')).body)
    expect(status).toMatchObject({ releaseAvailable: false, candidates: [], requests: expect.any(Array) })
    expect(status.requests).toHaveLength(2)
    expect((await f.request('/tacit/api/skills/draft.tar.gz?case=skill-case&candidate=unknown')).status).toBe(400)
    expect((await f.request('/tacit/api/skills/trial', 'POST', {})).status).toBe(403)
    expect((await f.request('/tacit/api/skills/trial', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(400)
    for (const endpoint of ['/tacit/api/skills/check', '/tacit/api/skills/evaluation', '/tacit/api/skills/judgment']) {
      expect((await f.request(endpoint, 'POST', {})).status).toBe(403)
      expect((await f.request(endpoint, 'POST', {}, { 'x-tacit-request': '1', origin: 'https://foreign.invalid' })).status).toBe(403)
      expect((await f.request(endpoint, 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(400)
    }
    expect(JSON.parse((await f.request('/tacit/api/skills/evaluations?case=skill-case')).body)).toMatchObject({ suites: [], releaseAvailable: false })
    expect((await f.request('/tacit/api/skills/evaluations?case=unknown')).status).toBe(400)
    expect(JSON.parse((await f.request('/tacit/api/skills/trials?case=skill-case')).body)).toMatchObject({ requests: [], results: [], sessions: [], status: 'unassessed' })
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect((await f.request(endpoint, 'POST', { ...input, key: 'readonly' }, { 'x-tacit-request': '1' })).status).toBe(400)
    expect((await f.request('/tacit/api/skills?case=skill-case')).status).toBe(200)
    expect((await f.request('/tacit/workbench?case=skill-case&view=advanced')).body).not.toContain('action="/tacit/skills/request"')
  } finally { f.close() }
})

test.each(['https://example.com/tacit/workbench', '//example.com/tacit/workbench', '/tacit/api/cases', '/orchestrator', '/tacit/workbench?redirect=https://example.com', '/tacit/workbench?case=a&case=b'])('rejects untrusted panel destination %s', value => {
  expect(workspaceTarget(value)).toBeUndefined()
})

test('work graph selection, history and view survive Harness shell links and reloads', () => {
  const target = '/tacit/workbench?case=pilot&view=work&trace=trace-r1&asOf=2026-11-11T08%3A00%3A00Z&page=2&graphView=list&selected=revision-r1&scale=0.55#work-explorer'
  expect(workspaceTarget(target)).toBe(target)
  expect(initialWorkspaceTarget(new URL(platformLink(target), 'http://localhost').search)).toBe(target)
  expect(workspaceTarget(target.replace('#work-explorer', '&redirect=https://foreign.example'))).toBeUndefined()
  expect(workspaceTarget(target.replace('#work-explorer', '&selected=duplicate'))).toBeUndefined()
})
test('canonical links retain case, fixed result and original fragment without copying auth tokens', () => {
  const target = '/tacit/workbench?case=production&result=fixed#output'
  expect(initialWorkspaceTarget(platformLink(target).slice(1))).toBe(target)
  expect(initialWorkspaceTarget('?token=secret&case=old&result=fixed', '#output')).toBe('/tacit/legacy?case=old&result=fixed#output')
  expect(initialWorkspaceTarget('?token=secret')).toBeUndefined()
  expect(initialWorkspaceTarget('?tacit=' + encodeURIComponent('/tacit/workbench'), '#case-setup')).toBe('/tacit/workbench#case-setup')
})
test('top-level business navigation enters the client owner with exact selection and inherited fragment', async () => {
  const target = '/tacit/workbench?case=kept&view=work&selected=rev-kept&scale=0.75#knowledge-management'
  const entry = workspaceDocumentEntry('GET', 'document', target)!
  expect(initialWorkspaceTarget(entry.slice(2))).toBe(target)
  // HTTP redirects inherit the original fragment when Location has none.
  const httpEntry = workspaceDocumentEntry('GET', 'document', target.split('#')[0]!)!
  expect(initialWorkspaceTarget(new URL(httpEntry, 'http://localhost').search, '#knowledge-management')).toBe(target)
  expect(new URL(workspaceDocumentEntry('GET', 'document', '/tacit/workbench?case=kept&view=work&panel=1')!, 'http://localhost').searchParams.get('tacit')).toBe('/tacit/workbench?case=kept&view=work')
  for (const dest of ['iframe', 'empty', undefined]) expect(workspaceDocumentEntry('GET', dest, target)).toBeUndefined()
  for (const invalid of ['/tacit/workbench/status?case=kept', '/tacit/api/material?case=kept', 'https://evil.invalid/tacit/workbench', '/tacit/workbench?redirect=evil']) expect(workspaceDocumentEntry('GET', 'document', invalid)).toBeUndefined()
  expect(workspaceDocumentEntry('POST', 'document', target)).toBeUndefined()
  const f = fixture(), anonymous = fixture({ rejection: 401 })
  try {
    const before = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_revision').get()!.n
    const response = await f.request(target.split('#')[0]!, 'GET', undefined, { 'sec-fetch-dest': 'document' })
    expect(response.status).toBe(303); expect(response.headers.location).toBe(httpEntry)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-security-policy']).toContain("script-src 'none'")
    expect((await anonymous.request('/tacit/workbench', 'GET', undefined, { 'sec-fetch-dest': 'document' })).status).toBe(401)
    for (const dest of ['iframe', 'empty']) {
      const child = await f.request('/tacit/workbench', 'GET', undefined, { 'sec-fetch-dest': dest })
      expect(child.status).toBe(200); expect(child.headers.location).toBeUndefined(); expect(child.body).toContain('data-tacit-surface')
      expect(child.body).not.toContain('data-tacit-drawer-full')
    }
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_revision').get()!.n).toBe(before)
  } finally { f.close(); anonymous.close() }
})
test('Harness admission and the configured RBAC hierarchy guard API and workspace routes', async () => {
  const unauthenticated = fixture({ rejection: 401 })
  try {
    expect((await unauthenticated.request('/tacit/api/cases')).status).toBe(401)
    expect((await unauthenticated.request('/tacit/workbench')).status).toBe(401)
  } finally { unauthenticated.close() }
  const untrusted = fixture({ rejection: 403 })
  try { expect((await untrusted.request('/tacit/api/cases')).status).toBe(403) } finally { untrusted.close() }
  const viewer = fixture({ roles: ['viewer'] })
  try {
    expect((await viewer.request('/tacit/api/cases')).status).toBe(200)
    expect((await viewer.request('/tacit/api/skills/request', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(403)
    expect((await viewer.request('/tacit/cases/save', 'POST', new URLSearchParams(), { origin: undefined })).status).toBe(403)
    expect((await viewer.request('/tacit/api/skills/request', 'POST', {}, { 'x-tacit-request': '1', origin: undefined })).status).toBe(403)
  } finally { viewer.close() }
  const operator = fixture({ roles: ['operator'] })
  try { expect((await operator.request('/tacit/api/answer', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(403) } finally { operator.close() }
  const approver = fixture({ roles: ['approver'] })
  try { expect((await approver.request('/tacit/api/task', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(403) } finally { approver.close() }
})
function fixture(options: { rejection?: 401 | 403; roles?: ('viewer' | 'operator' | 'approver' | 'admin')[]; readiness?: ProviderReadiness } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tacit-platform-')), store = new Store(join(root, 'orchestrator.sqlite'))
  const repository = new DomainRepository(store, { enqueue() {} } as never), ledger = new BudgetLedger(store)
  const runtime = { store, machine: { stateDir: root }, masterId: 'master', health: {}, configured: () => true, lifetime: new AbortController().signal } as Runtime
  const commands = new DomainCommands(runtime, repository, ledger, root), routes: WebRoute[] = []
  const access = { principalId: 'local-profile-operator', principalLabel: 'Harness 本地操作员', roles: options.roles ?? ['admin'] }
  const ctx = { connection: { admit: () => options.rejection ? { rejection: options.rejection } : ({ peer: { id: 'test-peer' } }) },
    webServer: { port: 4500, protocol: 'http:', register: (route: WebRoute) => { routes.push(route); return () => {} } } } as unknown as Context
  const readiness = options.readiness ? async () => options.readiness! : undefined
  const release = workspaceHttp(ctx, runtime, repository, ledger, commands, () => { throw new Error('No API configured') }, () => false, access, readiness)
  const releaseApi = domainHttp(ctx, runtime, repository, commands, ledger, () => false, access, readiness)
  const request = async (url: string, method = 'GET', fields?: URLSearchParams | Record<string, unknown>, extraHeaders: Record<string, string | undefined> = {}) => {
    const path = new URL(url, 'http://127.0.0.1:4500').pathname
    const route = routes.find(route => route.kind === 'exact' && route.path === path) ?? routes.filter(route => route.kind === 'prefix' && path.startsWith(route.path + '/')).sort((a, b) => b.path.length - a.path.length)[0]
    if (!route) throw new Error('No route registered: ' + path)
    const headers: Record<string, string> = {}, result = { status: 200, headers, body: '' }
    const response = { setHeader: (key: string, value: string) => { headers[key.toLowerCase()] = value },
      writeHead: (status: number, values: Record<string, string> = {}) => { result.status = status; Object.entries(values).forEach(([key, value]) => { headers[key.toLowerCase()] = value }) },
      end: (body = '') => { result.body = body },
    } as unknown as ServerResponse
    const request = { url, method, headers: { host: '127.0.0.1:4500', origin: 'http://127.0.0.1:4500',
      'content-type': fields && !(fields instanceof URLSearchParams) ? 'application/json' : 'application/x-www-form-urlencoded', ...extraHeaders },
      async *[Symbol.asyncIterator]() { if (fields) yield fields instanceof URLSearchParams ? fields.toString() : JSON.stringify(fields) },
    } as unknown as IncomingMessage
    await route.handler(request, response)
    return result
  }
  return { root, routes, request, store, repository, commands, runtime, close: () => { releaseApi(); release(); store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test.each(['continue', 'continue-group'])('native recovery %s requires consent, approver, origin and CSRF and returns to work details', async endpoint => {
  const path = '/tacit/recovery/' + endpoint
  for (const roles of [['operator'], ['viewer']] as const) {
    const f = fixture({ roles: [...roles] })
    try { expect((await f.request(path, 'POST', new URLSearchParams())).status).toBe(403) } finally { f.close() }
  }
  const f = fixture({ roles: ['approver'] })
  try {
    const enqueue = vi.fn()
    Object.assign(f.runtime, { sessions: { activity: () => ({ running: false }) }, effects: { enqueue } })
    const delegated = f.commands.delegate({ key: 'recovery-goal', expectedRevision: 0, actor: 'human', message: '继续已有知识的 Skill 编制' })
    const ledger = new BudgetLedger(f.store), budget = ledger.forCase(delegated.caseId)[0]!
    ledger.reserve({ callId: 'unknown-native', budgetId: budget.id, caseId: delegated.caseId, sessionId: 'master' }, 10, 5)
    ledger.dispatch('unknown-native', 'fixture', 'fixture'); ledger.unknown('unknown-native')
    const html = await f.request('/tacit/workbench?case=' + delegated.caseId + '&view=progress')
    expect(html.status).toBe(200)
    const initialPanel = new JSDOM((await f.request('/tacit/workbench?case=' + delegated.caseId + '&view=progress&panel=1')).body).window.document
    expect(initialPanel.querySelector('main')?.firstElementChild?.id).toBe('model-recovery')
    expect(initialPanel.querySelectorAll('#model-recovery form')).toHaveLength(1)
    const form = new JSDOM(html.body).window.document.querySelector<HTMLFormElement>('form[action="/tacit/recovery/continue-group"]')!
    expect(form).not.toBeNull(); expect(form.querySelector<HTMLInputElement>('[name=confirmation]')!.checked).toBe(false)
    const fields = new URLSearchParams(Array.from(form.querySelectorAll<HTMLInputElement>('input[type=hidden]')).map(input => [input.name, input.value]))
    if (endpoint === 'continue') {
      const plan = modelRecoveryPlans(f.runtime, f.repository, ledger, delegated.caseId)[0]!
      fields.delete('groupId')
      fields.set('sessionId', plan.sessionId)
      fields.set('expectedDigest', plan.digest)
    }
    expect((await f.request(path, 'POST', fields)).status).toBe(400)
    fields.set('confirmation', 'retain-unknown-and-continue')
    const missingToken = new URLSearchParams(fields); missingToken.delete('token')
    expect((await f.request(path, 'POST', missingToken)).status).toBe(400)
    expect((await f.request(path, 'POST', fields, { origin: 'https://foreign.invalid' })).status).toBe(400)
    expect(ledger.call('unknown-native')!.retryAuthorization).toBeUndefined(); expect(enqueue).not.toHaveBeenCalled()
    fields.set('actor', 'forged-browser-name')
    const restored = await f.request(path, 'POST', fields)
    const progress = '/tacit/workbench?case=' + delegated.caseId + '&view=progress'
    expect(restored.status).toBe(303); expect(restored.headers.location).toBe(progress + '#model-recovery')
    expect(ledger.call('unknown-native')).toMatchObject({ state: 'unknown', retryAuthorization: { actor: 'Harness 本地操作员' } })
    expect(enqueue).toHaveBeenCalledTimes(1); expect(enqueue.mock.calls[0]![0]).toBe('relay')
    expect((await f.request(path, 'POST', fields)).status).toBe(303)
    const inlineHeaders = { accept: 'application/json', 'x-tacit-request': '1' }
    const inline = await f.request(path, 'POST', fields, inlineHeaders)
    expect(inline.status).toBe(200); expect(inline.headers.location).toBeUndefined()
    expect(JSON.parse(inline.body)).toEqual({ caseId: delegated.caseId })
    const badOrigin = await f.request(path, 'POST', fields, { ...inlineHeaders, origin: 'https://foreign.invalid' })
    expect(badOrigin.status).toBe(400); expect(JSON.parse(badOrigin.body).error).toContain('来源')
    expect(enqueue).toHaveBeenCalledTimes(1)
    const workbench = await f.request(progress, 'GET', undefined, { 'sec-fetch-dest': 'iframe' })
    expect(new JSDOM(workbench.body).window.document.querySelector('main')?.getAttribute('data-tacit-initial-detail')).toBe(progress)
    expect(workbench.body).toContain('已保留 1 笔未知调用的结果与费用记录')
    const panel = new JSDOM((await f.request(progress + '&panel=1')).body).window.document
    expect(panel.querySelector('#investigation-progress')).not.toBeNull()
    expect(panel.querySelector('#model-recovery')).toBeNull()
  } finally { f.close() }
})

test('Feishu onboarding native forms require Harness, admin, same origin and CSRF; scope edits retain formal CAS without dispatching work', async () => {
  const blocked = fixture({ rejection: 401 })
  try { expect((await blocked.request('/tacit/connections/feishu')).status).toBe(401) } finally { blocked.close() }
  const operator = fixture({ roles: ['operator'] })
  try {
    const page = await operator.request('/tacit/workbench'), token = /name="token" value="([^"]+)"/.exec(page.body)![1]!
    expect((await operator.request('/tacit/connections/feishu/test', 'POST', new URLSearchParams({ token, mode: 'private' }))).status).toBe(403)
  } finally { operator.close() }
  const f = fixture()
  try {
    const config = { cli: 'synthetic-bot', directMessages: true, chats: [], otherChats: 'none' }
    f.store.saveSettings({ ...f.store.settings(), sources: { feishu: { enabled: true, config } } })
    const save = vi.fn(async () => ({ saved: true }))
    Object.assign(f.runtime, { sources: { instance: () => ({ enabled: true, config }) }, settings: { save },
      deployment: { feishu: { name: '合成应用', appId: 'synthetic-app' } }, health: { feishu: { state: 'ready' } } })
    const page = await f.request('/tacit/connections/feishu?step=2')
    expect(page.status).toBe(200); expect(page.body).toContain('选择从哪里接收消息')
    const token = /name="token" value="([^"]+)"/.exec(page.body)![1]!
    const fields = new URLSearchParams({ token, mode: 'private', revision: '37', step: '2' })
    expect((await f.request('/tacit/connections/feishu/scope', 'POST', fields, { origin: 'https://foreign.example' })).status).toBe(400)
    expect((await f.request('/tacit/connections/feishu/scope', 'POST', new URLSearchParams({ token: 'wrong', mode: 'private' }))).status).toBe(400)
    expect(save).not.toHaveBeenCalled()
    const result = await f.request('/tacit/connections/feishu/scope', 'POST', fields)
    expect(result.status).toBe(303); expect(result.headers.location).toContain('step=3')
    expect(save).toHaveBeenCalledWith('source:feishu', { enabled: true, config }, 37, 'panel')
    const test = await f.request('/tacit/connections/feishu/test', 'POST', new URLSearchParams({ token, mode: 'private', step: '3' }))
    expect(test.status).toBe(303)
    const receiving = await f.request(test.headers.location!)
    expect(receiving.body).toContain('DeepTacit 连接测试'); expect(receiving.body).not.toContain('已收到本次测试消息')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_revision').get()!.n).toBe(0)
  } finally { f.close() }
})

test('authenticated trial forms keep selected capabilities as an array and reject an empty selection before dispatch', async () => {
  const f = fixture()
  try {
    f.repository.write({ key: 'trial-case', caseId: 'trial-case', objectId: 'trial-case', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'synthetic', origin: 'user', actor: 'human', value: { title: '表单协议测试', objective: '测试能力选择', scope: '合成数据' } })
    const page = new JSDOM((await f.request('/tacit/workbench?case=trial-case')).body).window.document
    const token = page.querySelector<HTMLInputElement>('input[name=token]')!.value
    const command = vi.spyOn(f.commands, 'requestSkillTrial').mockReturnValue({ caseId: 'trial-case' } as never)
    const fields = new URLSearchParams({ token, key: 'selection', caseId: 'trial-case', candidateRevisionId: 'candidate', expectedDigest: 'digest',
      mode: 'loaded', purpose: 'diagnostic', input: '合成输入', actor: 'untrusted-name', workTraceRevisionId: '' })
    fields.append('capabilityKeys', 'first'); fields.append('capabilityKeys', 'second')
    expect((await f.request('/tacit/skills/trial', 'POST', fields)).status).toBe(303)
    expect(command).toHaveBeenCalledWith(expect.objectContaining({ capabilityKeys: ['first', 'second'], purpose: 'diagnostic', actor: 'Harness 本地操作员' }))
    expect(command.mock.calls[0]![0]).not.toHaveProperty('workTraceRevisionId')
    command.mockClear(); fields.delete('capabilityKeys')
    const empty = await f.request('/tacit/skills/trial', 'POST', fields)
    expect(empty.status).toBe(400); expect(empty.body).toContain('请选择至少一项试用能力')
    expect(command).not.toHaveBeenCalled()
  } finally { vi.restoreAllMocks(); f.close() }
})

test('stopped-task restoration requires explicit privileged same-case admission and keeps the original Engine owner', async () => {
  const admin = fixture(), operator = fixture({ roles: ['operator'] })
  const restore = vi.fn(() => ({ id: 'original-ticket' }))
  const note = vi.fn(() => ({ id: 'original-ticket' }))
  try {
    for (const f of [admin, operator]) {
      Object.defineProperty(f.runtime, 'engine', { value: { resumeStoppedTicket: restore, note } })
      vi.spyOn(f.store.tickets, 'get').mockReturnValue({ id: 'original-ticket', assignments: [{ id: 'assignment', state: 'running' }], inputs: [], undelivered: [] } as never)
      vi.spyOn(f.repository, 'binding').mockReturnValue({ caseId: 'authorized-case', mandateId: 'test-grant' } as never)
      vi.spyOn(f.repository, 'mandate').mockReturnValue({ active: true } as never)
      vi.spyOn(f.repository, 'projections').mockImplementation(caseId => caseId === 'authorized-case'
        ? [{ ticketId: 'original-ticket' } as ReturnType<DomainRepository['projections']>[number]] : [])
    }
    const command = { caseId: 'authorized-case', ticketId: 'original-ticket', action: 'resume', reason: 'Explicit recovery after deployment' }
    expect((await operator.request('/tacit/api/task', 'POST', command, { 'x-tacit-request': '1' })).status).toBe(403)
    expect(restore).not.toHaveBeenCalled()
    expect((await admin.request('/tacit/api/task', 'POST', { ...command, caseId: 'other-case' }, { 'x-tacit-request': '1' })).status).toBe(400)
    expect((await admin.request('/tacit/api/task', 'POST', command, { origin: 'https://untrusted.invalid', 'x-tacit-request': '1' })).status).toBe(403)
    expect(restore).not.toHaveBeenCalled()
    const result = await admin.request('/tacit/api/task', 'POST', command, { 'x-tacit-request': '1' })
    expect(result.status).toBe(200)
    expect(restore).toHaveBeenCalledExactlyOnceWith(command.ticketId, command.reason)
    expect(JSON.parse(result.body)).toEqual({ ticketId: command.ticketId, action: 'resume' })
    const continuation = await admin.request('/tacit/api/task', 'POST', { ...command, action: 'continue' }, { 'x-tacit-request': '1' })
    expect(continuation.status).toBe(200)
    expect(note).toHaveBeenCalledExactlyOnceWith(command.ticketId, command.reason)
  } finally { admin.close(); operator.close() }
})

test('work graph API and forms preserve Harness admission, role, CSRF and readonly fences', async () => {
  const f = fixture(), viewer = fixture({ roles: ['viewer'] }), operator = fixture({ roles: ['operator'] }), anonymous = fixture({ rejection: 401 })
  try {
    expect((await anonymous.request('/tacit/api/work-graph?case=c')).status).toBe(401)
    expect((await viewer.request('/tacit/api/work-graph/tasks', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(403)
    expect((await operator.request('/tacit/api/work-graph/pilot-review', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(403)
    f.repository.authorize({ id: 'graph-m', caseId: 'graph-c', objective: '合成授权', sourceIds: ['s'], operations: ['read', 'propose', 'verify'], budgetId: 'b', actor: 'human', active: true })
    f.repository.write({ key: 'graph-c', caseId: 'graph-c', objectId: 'graph-c', kind: 'case', expectedRevision: 0, inputSnapshot: 'snapshot', actor: 'human', origin: 'user',
      value: { title: '合成图谱', objective: '还原工作', scope: '', mandateId: 'graph-m' } })
    const result = await f.request('/tacit/api/work-graph?case=graph-c&limit=1')
    expect(result.status).toBe(200); expect(JSON.parse(result.body)).toMatchObject({ total: 0, historical: false })
    expect((await f.request('/tacit/api/work-graph?case=unknown')).status).toBe(400)
    expect((await f.request('/tacit/api/work-graph?case=graph-c&asOf=invalid')).status).toBe(400)
    const trace = f.repository.write({ key: 'graph-trace', caseId: 'graph-c', objectId: 'trace', kind: 'work_trace', expectedRevision: 0,
      inputSnapshot: 'snapshot', actor: 'synthetic', origin: 'agent', value: { schema: 'deeptacit.work-trace.v1', title: '合成轨迹',
        basis: 'unknown', uncertainty: '仅工程测试', citations: [], materialRevisionIds: [], relatedTraceRevisionIds: [], identityGaps: ['未知'], identity: {} } })
    const reopened = await f.request('/tacit/workbench?case=graph-c&view=work&graphView=list&selected=' + trace.id + '&scale=0.55')
    expect(reopened.status).toBe(200)
    const reopenedDocument = new JSDOM(reopened.body).window.document
    expect(reopenedDocument.querySelector('[data-work-explorer]')).toBeNull()
    expect(reopenedDocument.querySelector('#work-record h3')?.textContent).toBe('合成轨迹')
    const overview = new JSDOM((await f.request('/tacit/workbench?case=graph-c&view=overview')).body).window.document
    const graph = overview.querySelector('[data-output-graph="knowledge"]')!
    const node = graph.querySelector('[data-node="' + trace.id + '"]')!
    expect(node).not.toBeNull()
    expect(graph.querySelector('[data-work-panel]')).toBeNull()
    const graphDetail = new URL(node.getAttribute('href')!, 'http://local')
    expect(graphDetail.searchParams.get('graphRecord')).toBe('1')
    graphDetail.searchParams.set('panel', '1')
    const exactGraphRecord = await f.request(graphDetail.pathname + graphDetail.search)
    expect(exactGraphRecord.status).toBe(200)
    expect(new JSDOM(exactGraphRecord.body).window.document.querySelector('#work-record h3')?.textContent).toBe('合成轨迹')
    expect((await f.request('/tacit/workbench?case=graph-c&view=work&selected=a&selected=b')).status).toBe(400)
    const page = new JSDOM((await f.request('/tacit/workbench?case=graph-c&view=work')).body).window.document
    expect(page.querySelector('[data-work-explorer]')).toBeNull()
    const form = page.querySelector<HTMLFormElement>('form[action="/tacit/work-graph/tasks"]')!
    expect(form).not.toBeNull()
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(input => [input.name, input.value]))
    fields.set('purpose', 'build_work_graph'); fields.set('note', '仅工程测试')
    const invalid = new URLSearchParams(fields); invalid.set('token', 'forged')
    expect((await f.request('/tacit/work-graph/tasks', 'POST', invalid)).status).toBe(400)
    const saved = await f.request('/tacit/work-graph/tasks', 'POST', fields)
    expect(saved.status).toBe(303); expect(saved.headers.location).toContain('view=progress')
    expect(f.repository.latest('graph-c', 'graph-c')!.actor).toBe('Harness 本地操作员')
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect((await f.request('/tacit/api/work-graph/tasks', 'POST', {}, { 'x-tacit-request': '1' })).status).toBe(400)
    expect((await f.request('/tacit/api/work-graph?case=graph-c')).status).toBe(200)
  } finally { f.close(); viewer.close(); operator.close(); anonymous.close() }
})
test('save and continue accepts authenticated desktop forwarding without Origin while retaining CSRF and source fences', async () => {
  const f = fixture()
  try {
    const doc = new JSDOM((await f.request('/tacit/workbench')).body).window.document
    const form = doc.querySelector<HTMLFormElement>('form[action="/tacit/delegation/submit"]')!
    expect(form.textContent).toContain('委托 DeepTacit')
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input')].filter(input => input.type !== 'checkbox' || input.checked).map(input => [input.name, input.value]))
    fields.set('message', '隔离桌面来源回归：验证业务委托与授权'); fields.set('source', '')
    const changes = () => f.store.db.prepare('SELECT total_changes() n').get()!.n
    const before = changes()
    const missing = new URLSearchParams(fields); missing.delete('token')
    const invalid = new URLSearchParams(fields); invalid.set('token', 'forged')
    expect((await f.request(form.action, 'POST', missing, { origin: undefined })).status).toBe(400)
    expect((await f.request(form.action, 'POST', invalid, { origin: undefined })).status).toBe(400)
    for (const origin of ['null', 'https://foreign.example', 'dsh-app://app', ''])
      expect((await f.request(form.action, 'POST', fields, { origin })).status).toBe(400)
    expect((await f.request(form.action, 'POST', fields, { origin: undefined, 'sec-fetch-site': 'cross-site' })).status).toBe(400)
    expect((await f.request(form.action + '?redirect=foreign', 'POST', fields, { origin: undefined })).status).toBe(400)
    expect(changes()).toBe(before)
    const saved = await f.request(form.action, 'POST', fields, { origin: undefined })
    expect(saved.status).toBe(303)
    expect(saved.headers.location).toMatch(/^\/tacit\/workbench\?case=/)
    expect(saved.headers.location).toContain('view=overview')
    expect((await f.request(saved.headers.location!)).body).toContain('对话')
    expect((await f.request(saved.headers.location!)).body).toContain('隔离桌面来源回归')
    // A browser retry is idempotent; the authenticated actor, not the form value, signs the save.
    expect((await f.request(form.action, 'POST', fields, { origin: undefined })).headers.location).toBe(saved.headers.location)
    expect(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_revision WHERE json_extract(value,'$.kind')='case'").get()!.n).toBe(1)
    const revision = f.repository.latest(new URL(saved.headers.location!, 'http://local').searchParams.get('case')!, new URL(saved.headers.location!, 'http://local').searchParams.get('case')!)!
    expect(revision.actor).toBe('Harness 本地操作员')
  } finally { f.close() }
})

test.each([401, 403] as const)('desktop writes still require Harness admission (%s)', async rejection => {
  const f = fixture({ rejection })
  try {
    expect((await f.request('/tacit/cases/save', 'POST', new URLSearchParams({ token: 'irrelevant' }), { origin: undefined })).status).toBe(rejection)
    expect((await f.request('/tacit/api/skills/request', 'POST', {}, { origin: undefined, 'x-tacit-request': '1' })).status).toBe(rejection)
  } finally { f.close() }
})

test('decision tables improve the reading view of the bound revision without changing evidence or verification', async () => {
  const f = fixture()
  try {
    const caseId = 'decision-pilot'
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown, expectedRevision = 0) =>
      f.repository.write({ key: objectId + expectedRevision, caseId, objectId, kind, expectedRevision, inputSnapshot: 'fixture',
        actor: 'fixture', origin: 'user', value })
    write(caseId, 'case', { title: '判断表试点', objective: '核对样例条件', scope: '' })
    const finding: Finding = { key: 'review', title: '原知识标题', statement: '保留适用条件的原表述。', kind: 'rule', scope: { process: '测试', product: '', stage: '', node: '', batch: '', sopVersion: '' },
      citations: [], counterEvidence: [], uncertainty: '业务样例待核验。', relation: 'new', relatedKey: '', verification: 'candidate' }
    const original = write('rule', 'knowledge', finding)
    writeFileSync(join(f.root, 'knowledge-decision-tables.json'), JSON.stringify({ caseId, tables: [{ revisionId: original.id,
      title: '什么情况下可以继续？', summary: '只有比对通过才可继续。', scope: '只适用于测试版本。', rows: [
        { when: '比对通过', judgment: '可以继续', next: '记录依据' }, { when: '缺少记录', judgment: '无法判定', next: '<补充材料>' },
      ] }] }))
    const overview = new JSDOM((await f.request('/tacit/workbench?case=' + caseId)).body).window.document
    const card = overview.querySelector('[data-knowledge-state=pending]')!
    expect(card.querySelector('h3')?.textContent).toBe('什么情况下可以继续？')
    expect(card.getAttribute('data-knowledge-search')).toContain(finding.title)
    const detail = async (revisionId: string) => new JSDOM((await f.request('/tacit/workbench?case=' + caseId + '&view=work&panel=1&selected=' + revisionId)).body).window.document
    const page = await detail(original.id)
    expect(page.querySelector('table caption')?.textContent).toBe('判断表')
    expect(page.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(page.querySelector('tbody')?.textContent).toContain('<补充材料>')
    expect(page.querySelector('#knowledge-detail .eyebrow')?.textContent).toContain('待核验')
    expect(page.querySelector('#knowledge-detail')?.textContent).toContain(finding.statement)
    expect(f.repository.revision(original.id)?.value).toEqual(finding)
    const updated = write('rule', 'knowledge', { ...finding, title: '更新后的知识' }, 1)
    expect((await detail(updated.id)).querySelector('.dt-knowledge-decision')).toBeNull()
    expect((await detail(original.id)).querySelector('.dt-knowledge-decision')).toBeNull()
  } finally { f.close() }
})

test('a saved decision guide shows actionable branches and fixed evidence while clearly awaiting verification', async () => {
  const f = fixture()
  try {
    const caseId = 'decision-guide'
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown) =>
      f.repository.write({ key: objectId, caseId, objectId, kind, expectedRevision: 0, inputSnapshot: 'fixture',
        actor: 'fixture', origin: 'user', value })
    write(caseId, 'case', { title: '判断场景', objective: '验证判断条件', scope: '' })
    const material = write('source', 'material', { id: 'source', title: '确切原件', kind: 'txt', hash: 'fixed', paths: [], parents: [],
      regions: [{ id: 'r', locator: 'line:1', text: discoveryRefs.map(ref => ref.quote).join('；') }] })
    const finding: Finding = { key: 'review', title: '核对本轮人员范围', statement: '按本轮人员核对。', kind: 'inference',
      scope: { process: '测试', product: '', stage: '', node: '', batch: '', sopVersion: '' }, citations: [discoveryRefs[1]!],
      counterEvidence: [], uncertainty: '需取得实际名单。', relation: 'new', relatedKey: '', verification: 'candidate',
      discovery: { ...argumentFixture(), application: { question: '本轮核对谁？', branches: [
        { id: 'chosen', kind: 'normal', when: '取得本轮名单', decision: '按实际名单核对', next: '核对相关人员的记录', citations: [discoveryRefs[1]!] },
        { id: 'unknown', kind: 'missing_input', when: '没有本轮名单', decision: '范围待确认', next: '取得本轮名单再判断', citations: [discoveryRefs[1]!] },
      ] } },
    }
    const revision = write('finding', 'knowledge', bindDiscovery(f.repository, caseId, finding))
    const target = '/tacit/workbench?case=' + caseId + '&view=work&panel=1&selected=' + revision.id
    const response = await f.request(target)
    expect(response.status).toBe(200)
    const document = new JSDOM(response.body).window.document
    const decision = document.querySelector('#knowledge-application')!
    expect(decision.textContent).toContain('判断待核验')
    expect(decision.querySelector('caption')?.textContent).toBe('本轮核对谁？')
    expect(decision.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(decision.textContent).toContain('取得本轮名单再判断')
    expect(decision.querySelector('tbody tr a[href*="revision=' + material.id + '"]')).not.toBeNull()
    const overview = new JSDOM((await f.request('/tacit/workbench?case=' + caseId)).body).window.document
    const use = overview.querySelector('[data-knowledge-object="finding"] .quick-use')
    expect(use?.getAttribute('data-tacit-use-knowledge')).toContain('本轮核对谁？')
    expect(use?.getAttribute('data-tacit-use-knowledge')).toContain(revision.id)
  } finally { f.close() }
})

test('partially supported knowledge shows only its own active questions and accepts an inline answer', async () => {
  const f = fixture()
  try {
    const caseId = 'partial-knowledge'
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown, actor = 'investigator') =>
      f.repository.write({ key: objectId, caseId, objectId, kind, expectedRevision: 0, inputSnapshot: materialSnapshot(f.repository, caseId, ['source']),
        actor, origin: kind === 'case' ? 'user' : 'agent', value })
    f.repository.authorize({ id: 'mandate', caseId, objective: '合成核验', sourceIds: ['source'], operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'human', active: true })
    write(caseId, 'case', { title: '合成核验', objective: '核验审批条件', scope: '', mandateId: 'mandate' })
    const finding: Finding = { key: 'approval-rule', title: '审批条件', statement: '特殊情况需要审批。', kind: 'rule', scope: { process: '测试', product: '', stage: '', node: '', batch: '', sopVersion: '' },
      citations: [], counterEvidence: [], uncertainty: '例外条件仍需确认。', relation: 'new', relatedKey: '', verification: 'candidate' }
    const knowledge = write('knowledge', 'knowledge', finding)
    const pending = write('unverified-knowledge', 'knowledge', { ...finding, key: 'unverified', title: '尚待核验的知识' })
    const question = { key: 'approval', question: '什么情况下可以例外？', reason: '缺少获批的例外条件', findingKeys: [finding.key], citations: [] }
    const ownQuestion = write('own-question', 'question', question)
    const unrelated = write('unrelated-question', 'question', { ...question, key: 'unrelated', question: '其他知识的问题', findingKeys: ['other'] })
    const reusedKey = write('reused-key', 'question', { ...question, key: 'elsewhere', question: '另一份成果里的同名知识' })
    write('another-candidate', 'candidate', { matterId: 'elsewhere', inputSourceIds: ['source'], componentRevisionIds: [reusedKey.id] })
    const candidate = write('candidate', 'candidate', { matterId: 'approval', inputSourceIds: ['source'], componentRevisionIds: [knowledge.id, ownQuestion.id, unrelated.id],
      output: { knowledge: [finding], questions: [question], matters: [], artifacts: [], limitations: ['测试用'] } })
    write('verification-' + candidate.id, 'verification', { candidateRevisionId: candidate.id, verdict: 'insufficient',
      checks: [{ group: 'knowledge', key: finding.key, verdict: 'insufficient', reasoning: '尚未找到正式批准的例外。' }] }, 'verifier')
    const overview = new JSDOM((await f.request('/tacit/workbench?case=' + caseId)).body).window.document
    const target = overview.querySelector<HTMLAnchorElement>('[data-knowledge-state=partial][data-knowledge-needs-supplement] .knowledge-card')!.getAttribute('href')!
    expect(overview.querySelector('[data-knowledge-object="' + pending.objectId + '"]')?.hasAttribute('data-knowledge-needs-supplement')).toBe(false)
    const pendingDetail = await f.request('/tacit/workbench?case=' + caseId + '&view=work&panel=1&selected=' + pending.id)
    expect(new JSDOM(pendingDetail.body).window.document.querySelector('#knowledge-supplement')).toBeNull()
    const detail = new URL(target, 'http://local'); detail.searchParams.set('panel', '1')
    const get = () => f.request(detail.pathname + detail.search)
    const before = f.repository.revisions(caseId).length
    const panel = new JSDOM((await get()).body).window.document
    const supplement = panel.querySelector('#knowledge-detail #knowledge-supplement')!
    expect(panel.querySelector('#knowledge-detail')?.textContent).not.toContain('在工作图谱中查看')
    const oldLink = new JSDOM((await f.request(detail.pathname + detail.search + '&graphView=canvas')).body).window.document
    expect(oldLink.querySelector('#knowledge-detail')?.textContent).toContain(finding.title)
    expect(oldLink.querySelector('[data-work-explorer]')).toBeNull()
    expect(supplement.textContent).toContain('尚未找到正式批准的例外。')
    expect(supplement.textContent).toContain(question.question)
    expect(supplement.textContent).not.toMatch(/其他知识的问题|另一份成果里的同名知识/)
    expect(f.repository.revisions(caseId)).toHaveLength(before)
    expect(supplement.querySelectorAll('form')).toHaveLength(1)
    const form = supplement.querySelector('form')!
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type=hidden]')].map(input => [input.name, input.value]))
    expect(fields.get('questionRevisionId')).toBe(ownQuestion.id)
    fields.set('text', '合成回答：由工艺负责人批准。')
    const posted = await f.request('/tacit/questions/answer', 'POST', fields)
    expect(posted.status).toBe(303)
    expect(posted.headers.location).toBe(target.replace('#knowledge-detail', '#knowledge-supplement'))
    expect((await get()).body).toContain('已收到补充')
    expect(f.repository.revisions(caseId, 'answer')).toHaveLength(1)
  } finally { f.close() }
})

test('the workbench and protected JSON API accept exact-version human answers, preserve history and escape supplied text', async () => {
  const f = fixture()
  try {
    f.repository.authorize({ id: 'mandate', caseId: 'production', objective: '调查投料', sourceIds: ['source'],
      operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'human', active: true })
    f.repository.write({ key: 'case', caseId: 'production', objectId: 'production', kind: 'case', expectedRevision: 0, inputSnapshot: 'snapshot',
      actor: 'human', origin: 'user', value: { title: '投料', objective: '调查投料', scope: '', mandateId: 'mandate' } })
    const question = f.repository.write({ key: 'question', caseId: 'production', objectId: 'question', kind: 'question', expectedRevision: 0, inputSnapshot: 'snapshot',
      actor: 'worker', origin: 'agent', value: { key: 'approval', question: '谁审批例外？', reason: '材料缺少责任人', findingKeys: [], citations: [] } })
    f.repository.write({ key: 'candidate', caseId: 'production', objectId: 'candidate', kind: 'candidate', expectedRevision: 0, inputSnapshot: 'snapshot',
      actor: 'worker', origin: 'agent', value: { matterId: 'feeding', inputSourceIds: ['source'], componentRevisionIds: [question.id] } })
    const page = new JSDOM((await f.request('/tacit/workbench?case=production&view=questions')).body).window.document
    const form = page.querySelector<HTMLFormElement>('form[action="/tacit/questions/answer"]')!
    expect(form).not.toBeNull()
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(input => [input.name, input.value]))
    fields.set('actor', '工艺负责人'); fields.set('text', '<script>不要执行</script>\n例外由工艺负责人审批')
    const saved = await f.request('/tacit/questions/answer', 'POST', fields)
    expect(saved.status).toBe(303)
    expect(saved.headers.location).toBe('/tacit/workbench?case=production&view=questions#necessary-questions')
    expect((await f.request('/tacit/questions/answer', 'POST', fields)).headers.location).toBe(saved.headers.location)
    const refreshed = await f.request(saved.headers.location!)
    expect(refreshed.body).toContain('&lt;script&gt;不要执行&lt;/script&gt;')
    expect(refreshed.body).not.toContain('<script>')
    expect(refreshed.body).toContain('已收到补充')
    const back = new JSDOM(refreshed.body).window.document.querySelector('[data-tacit-drawer-parent="成果复核"]')
    expect(back?.getAttribute('href')).toBe('/tacit/workbench?case=production&view=results#change-impact')
    const listed = JSON.parse((await f.request('/tacit/api/questions?case=production')).body)
    expect(listed.questions[0].answer.origin).toBe('user')
    expect(listed.questions[0].answer.actor).toBe('Harness 本地操作员')
    expect(listed.questions[0].answer.value.signature).toMatchObject({ principalId: 'local-profile-operator', assurance: 'authenticated_local_operator' })
    expect(listed.questions[0].answer.value.signature).not.toHaveProperty('peerId')
    expect(listed.questions[0].answer.value.signature).not.toHaveProperty('signedAt')
    expect(f.store.db.prepare('SELECT peer_id,value FROM tacit_signature_audit WHERE revision_id=?').get(listed.questions[0].answer.id)).toMatchObject({ peer_id: 'test-peer' })
    const impact = await f.request('/tacit/api/impact?case=production')
    expect(impact.status).toBe(200)
    expect(JSON.parse(impact.body).objects).toContainEqual(expect.objectContaining({ objectId: 'candidate', status: 'needs_revalidation' }))
    const resultView = await f.request('/tacit/workbench?case=production&view=results')
    expect(resultView.body).toContain('id="change-impact"')
    expect(resultView.body).toContain('修订依赖路径：')
    expect(resultView.body).toContain('id="outcome-assurance"')
    expect(resultView.body).toContain('需要重新核验')
    const impactPage = new JSDOM(resultView.body).window.document
    const reviewRefresh = impactPage.querySelector<HTMLFormElement>('#change-impact > .wb-review-actions form[data-tacit-refresh-progress]')!
    expect(reviewRefresh.method).toBe('get')
    expect(reviewRefresh.querySelector('button[type=submit]')?.textContent).toBe('刷新复核进度')
    const originalResult = impactPage.querySelector<HTMLAnchorElement>('#change-impact .wb-revalidation-item .wb-actions a.button.secondary[href$="#output"]')
    expect(originalResult?.textContent).toBe('查看原结果与依据')
    expect(new URL(originalResult!.href, 'http://local').searchParams.get('result')).toBe(f.repository.latest('production', 'candidate')!.id)
    const originalPanel = new URL(originalResult!.href, 'http://local')
    originalPanel.searchParams.set('panel', '1')
    expect(new JSDOM((await f.request(originalPanel.pathname + originalPanel.search)).body).window.document
      .querySelector('[data-tacit-drawer-parent="成果复核"]')?.getAttribute('href')).toBe('/tacit/workbench?case=production&view=results#change-impact')
    const prepareAction = impactPage.querySelector<HTMLAnchorElement>('#change-impact > [role=region] .wb-revalidation-item > .wb-actions a.button[href$="#work-revalidation"]')!
    expect(prepareAction.textContent).toBe('复核此项 →')
    expect(prepareAction.closest('details')).toBeNull()
    const prepareLink = prepareAction.getAttribute('href')!
    const preparedResponse = await f.request(prepareLink)
    expect(preparedResponse.status).toBe(200)
    const preparedPage = new JSDOM(preparedResponse.body).window.document
    const preparedForm = preparedPage.querySelector<HTMLFormElement>('#work-revalidation form')!
    expect(preparedForm.querySelector<HTMLInputElement>('[name=revalidationRevisionId]')!.value).toBe(f.repository.latest('production', 'candidate')!.id)
    expect(preparedPage.querySelector('#work-context, .wb-tabs, [data-tacit-live-status]')).toBeNull()
    const untrustedLink = new URL(prepareLink, 'http://local'); untrustedLink.searchParams.set('untrusted', '1')
    expect((await f.request(untrustedLink.pathname + untrustedLink.search)).status).toBe(400)
    untrustedLink.searchParams.delete('untrusted'); untrustedLink.searchParams.set('panel', '1')
    const panel = new JSDOM((await f.request(untrustedLink.pathname + untrustedLink.search)).body).window.document
    expect(panel.querySelector('main[data-tacit-detail-view=work] > #work-revalidation button[type=submit]')?.textContent).toBe('提交此项复核（调用 AI）')
    expect(panel.querySelector('main')?.children).toHaveLength(1)
    const download = impactPage.querySelector<HTMLAnchorElement>('#outcome-assurance a.button.secondary[download="deeptacit-outcomes.json"]')
    expect(download?.getAttribute('href')).toBe('/tacit/api/outcomes?case=production')
    const outcomes = await f.request(download!.getAttribute('href')!)
    expect(outcomes.status).toBe(200)
    expect(JSON.parse(outcomes.body).items[0]).toMatchObject({ needsRevalidation: true, publication: { publishable: false }, expert: { confirmed: false } })
    expect((await f.request('/tacit/api/outcomes?case=production')).body).toBe(outcomes.body)
    expect((await f.request('/tacit/api/outcomes?case=unknown')).status).toBe(400)
    expect((await f.request('/tacit/api/impact?case=unknown')).status).toBe(400)
    const input = { key: 'correction', caseId: 'production', questionRevisionId: question.id, expectedDigest: question.digest,
      expectedRevision: 2, expectedAnswerRevision: 1, actor: '质量负责人', text: '更正：还需要质量审批' }
    expect((await f.request('/tacit/api/answer', 'POST', input)).status).toBe(403)
    expect((await f.request('/tacit/api/answer', 'POST', input, { 'x-tacit-request': '1', origin: 'https://example.com' })).status).toBe(403)
    expect((await f.request('/tacit/api/answer', 'POST', input, { 'x-tacit-request': '1' })).status).toBe(200)
    expect(JSON.parse((await f.request('/tacit/api/questions?case=production')).body).questions[0].history).toHaveLength(2)
    expect((await f.request('/tacit/api/questions?case=unknown')).status).toBe(400)
    const digest = domainDigest(f.repository.revisions('production'))
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect((await f.request('/tacit/api/answer', 'POST', input, { 'x-tacit-request': '1' })).status).toBe(400)
    expect(domainDigest(f.repository.revisions('production'))).toBe(digest)
  } finally { f.close() }
})
test('Harness retains root ownership and forms stay inside their same-origin panel after saving', async () => {
  const f = fixture()
  try {
    expect(f.routes.some(route => route.path === '/')).toBe(false)
    expect((await f.request('/tacit/')).headers.location).toBe(platformLink())
    const page = await f.request('/tacit/workbench')
    expect(page.status).toBe(200)
    expect(page.headers['content-security-policy']).toContain("frame-ancestors 'self'")
    expect(page.headers['content-security-policy']).toContain("script-src 'none'")
    expect(page.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(page.body).not.toContain('<script')
    expect(page.body).toContain('<style data-tacit-workbench>')
    expect(page.body).toContain('var(--dsw-alias-bg-base')
    expect(page.body).not.toContain('background:#f3f5f8')
    expect(page.body).not.toMatch(/href="\/tacit\/(?:[?"#])/)
    const token = page.body.match(/name="token" value="([^"]+)"/)![1]!
    const fields = new URLSearchParams({ token, action: 'save', key: 'save', caseId: '', expectedRevision: '0', title: '生产', objective: '恢复上下文', scope: '集成电路', actor: 'human', note: '登记业务' })
    const saved = await f.request('/tacit/cases/save', 'POST', fields)
    expect(saved.status).toBe(303)
    expect(saved.headers.location).toMatch(/^\/tacit\/workbench\?case=/)
    const current = await f.request(saved.headers.location!)
    expect(current.status).toBe(200)
    expect(current.body).not.toContain('data-tacit-session="master"')
    const businessDocument = new JSDOM(current.body).window.document
    expect(businessDocument.querySelector('.dt-sidebar a[aria-current="page"]')?.textContent).toContain('生产')
    // Creating the item directly reaches the material step, without guessing a second entry point.
    const destination = saved.headers.location!
    const files = await f.request(destination)
    const filesDocument = new JSDOM(files.body).window.document
    expect(files.status).toBe(200)
    expect(filesDocument.querySelector('h1')!.textContent).toBe('生产')
    expect(filesDocument.querySelector('.wb-tabs a[aria-current="page"]')!.textContent).toBe('信息来源')
    expect(filesDocument.querySelectorAll('.wb-source-category')).toHaveLength(4)
    expect(filesDocument.querySelector('#saved-materials')).toBeNull()
    const localLink = filesDocument.querySelector<HTMLAnchorElement>('.wb-source-category[href*="sourceCategory=local"]')!
    const local = new JSDOM((await f.request(localLink.getAttribute('href')!)).body).window.document
    expect(local.querySelector('form[action="/tacit/investigation/start"] input[name="directory"]')).not.toBeNull()
    expect(local.querySelector('#saved-materials')).not.toBeNull()
    expect(filesDocument.querySelector('form[action="/tacit/skills/request"]')).toBeNull()
    expect(local.querySelector('button[data-tacit-directory-picker]')?.getAttribute('type')).toBe('button')
    const resultLink = filesDocument.querySelector<HTMLAnchorElement>('nav a[href*="view=results"]')!
    expect((await f.request(resultLink.getAttribute('href')!)).body).toContain('还没有调查结果')
    const advancedLink = filesDocument.querySelector<HTMLAnchorElement>('a[href*="view=advanced"]')!
    expect((await f.request(advancedLink.getAttribute('href')!)).body).toContain('data-tacit-session="master"')
    expect(files.headers['content-security-policy']).toContain("script-src 'none'")
    expect((await f.request('/tacit/workbench/investigation?case=unknown')).status).toBe(400)
    const choose = new JSDOM((await f.request('/tacit/workbench/investigation')).body).window.document
    expect(choose.querySelector('.dt-sidebar a[href*="view=overview"]')).not.toBeNull()
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    const readonly = await f.request(destination)
    expect(readonly.body).not.toContain('<form')
    expect(readonly.body).toContain('只读恢复模式')
    f.store.db.prepare("DELETE FROM tacit_domain_meta WHERE key='read_only'").run()
    expect((await f.request('/tacit/cases/save', 'POST', fields)).headers.location).toBe(saved.headers.location)
    fields.set('token', 'wrong')
    expect((await f.request('/tacit/cases/save', 'POST', fields)).status).toBe(400)
  } finally { f.close() }
})
test('directory investigation waits for preparation, then redirects; errors retain a script-free retry form and the typed directory', async () => {
  const f = fixture()
  try {
    const token = (await f.request('/tacit/workbench')).body.match(/name="token" value="([^"]+)"/)![1]!
    const saved = await f.request('/tacit/cases/save', 'POST', new URLSearchParams({ token, action: 'save', key: 'directory-case', caseId: '',
      expectedRevision: '0', title: '目录提交测试', objective: '合成业务', scope: '仅本次测试', actor: 'human', note: '测试' }))
    const target = saved.headers.location!.replace('/tacit/workbench?', '/tacit/workbench/investigation?')
    const doc = new JSDOM((await f.request(target)).body).window.document
    const form = doc.querySelector<HTMLFormElement>('form[action="/tacit/investigation/start"]')!
    expect(form.hasAttribute('data-tacit-case-local-source')).toBe(true)
    expect(form.textContent).toContain('可以选择默认目录以外的本机文件夹')
    expect(form.textContent).not.toContain('文件夹必须位于允许范围内')
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[name]')].map(input => [input.name, input.value]))
    const directory = '/synthetic/聊天 & 附件 <仅测试>'
    fields.set('directory', directory)
    expect(form.textContent).toContain('可能需要数分钟')
    expect(form.textContent).toContain('请勿重复提交')
    let complete!: (value: Awaited<ReturnType<DomainCommands['investigate']>>) => void
    const prepare = vi.spyOn(f.commands, 'investigate').mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    let settled = false
    const request = f.request('/tacit/investigation/start', 'POST', fields, { origin: undefined }).then(result => { settled = true; return result })
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))
    expect(settled).toBe(false)
    const caseId = fields.get('caseId')!
    complete({ caseId, mandateId: 'synthetic-mandate', revisionId: 'synthetic-revision', revision: 1, materialCount: 1 })
    const accepted = await request
    expect(accepted.status).toBe(303)
    expect(accepted.headers.location).toBe('/tacit/workbench/investigation?case=' + encodeURIComponent(caseId) + '&view=progress#investigation-progress')
    prepare.mockRejectedValueOnce(new Error('目录解析失败 <不要执行>'))
    const failed = await f.request('/tacit/investigation/start', 'POST', fields, { origin: undefined })
    expect(failed.status).toBe(400)
    expect(failed.headers['content-type']).toContain('text/html')
    expect(failed.headers['content-security-policy']).toContain("script-src 'none'")
    expect(failed.body).not.toContain('<script')
    const recovery = new JSDOM(failed.body).window.document
    expect(recovery.querySelector('[data-tacit-submit-error]')!.getAttribute('data-tacit-return-target')).toBe(saved.headers.location)
    expect(recovery.querySelector('[role="alert"]')!.textContent).toBe('目录解析失败 <不要执行>')
    expect(recovery.querySelector<HTMLInputElement>('input[name="directory"]')!.value).toBe(directory)
    expect(recovery.querySelector('form')!.getAttribute('action')).toBe('/tacit/investigation/start')
    expect(recovery.querySelector<HTMLInputElement>('input[name="token"]')!.value).toBe(token)
    expect(recovery.querySelector<HTMLInputElement>('input[name="expectedRevision"]')!.value).toBe(fields.get('expectedRevision'))
  } finally { f.close() }
})

test('an unsupported video URL preserves input, escapes markup and never starts an investigation', async () => {
  const f = fixture()
  try {
    const token = (await f.request('/tacit/workbench')).body.match(/name="token" value="([^"]+)"/)![1]!
    const saved = await f.request('/tacit/cases/save', 'POST', new URLSearchParams({ token, action: 'save', key: 'video-url-case', caseId: '',
      expectedRevision: '0', title: '乐谱识别', objective: '调查视频材料', scope: '合成回归', note: '测试' }))
    const doc = new JSDOM((await f.request(saved.headers.location! + '&sourceCategory=local')).body).window.document
    const form = doc.querySelector<HTMLFormElement>('form[action="/tacit/investigation/start"]')!
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[name]')].map(input => [input.name, input.value]))
    expect(form.querySelector('select[name="budgetMode"] option[selected]')!.getAttribute('value')).toBe('meter-only')
    fields.set('directory', 'https://example.com/video/BV18T4y1u7tN?test=<script>&other=1')
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const failed = await f.request('/tacit/investigation/start', 'POST', fields)
    expect(failed.status).toBe(400)
    const recovery = new JSDOM(failed.body).window.document
    expect(recovery.querySelector('[role="alert"]')!.textContent).toContain('公开视频链接')
    expect(recovery.querySelector<HTMLInputElement>('input[name="directory"]')!.value).toBe(fields.get('directory'))
    expect(recovery.querySelector('#material-directory-help')!.textContent).toContain('支持的视频链接')
    expect(recovery.body.textContent).not.toContain('B站')
    expect(recovery.body.textContent).not.toContain('吉他')
    expect(recovery.querySelector('input[name="directory"]')!.getAttribute('aria-describedby')).toBe('material-directory-help')
    expect(recovery.querySelector('script')).toBeNull()
    expect(failed.body).not.toMatch(/ENOENT|lstat/)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
  } finally { f.close() }
})

test('coverage pages expose bounded gap lists and explicit, protected, idempotent link refresh without fetching on GET', async () => {
  const f = fixture()
  try {
    f.repository.authorize({ id: 'mandate', caseId: 'production', objective: '调查', sourceIds: ['source'],
      operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'human', active: true })
    f.repository.write({ key: 'case', caseId: 'production', objectId: 'production', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'initial', actor: 'human', origin: 'user', value: { title: '投料', objective: '调查', scope: '', mandateId: 'mandate' } })
    f.repository.write({ key: 'source', caseId: 'production', objectId: 'source', kind: 'material', expectedRevision: 0,
      inputSnapshot: 'initial', actor: 'human', origin: 'user', value: { id: 'source', hash: 'source-hash', title: '<b>原始聊天</b>', kind: 'txt',
        paths: [], parents: [], blob: '/private/raw', importedAt: '2026-11-06', coverage: 'complete',
        regions: [{ id: 'r', text: '私有正文', locator: 'line:1' }], images: [], attachments: [], warnings: [],
        links: [{ url: 'https://example.com/sop', locator: 'line:1' }] } })
    const cacheId = domainDigest(['production', 'source', 'source-hash', 'https://example.com/sop'])
    f.store.db.prepare('INSERT INTO tacit_link_access VALUES(?,?,?)').run(cacheId, 'production', JSON.stringify({ state: 'unknown' }))
    const changes = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const listed = await f.request('/tacit/api/coverage?case=production')
    expect(listed.status).toBe(200)
    expect(listed.body).not.toContain('/private/raw'); expect(listed.body).not.toContain('私有正文')
    expect(JSON.parse(listed.body).gaps).toHaveLength(2)
    expect((await f.request('/tacit/api/coverage?case=production')).body).toBe(listed.body)
    const sources = await f.request('/tacit/workbench?case=production&view=materials&panel=1')
    const sourcesDoc = new JSDOM(sources.body).window.document
    expect(sourcesDoc.querySelector('#read-coverage')).toBeNull()
    const coverageLink = sourcesDoc.querySelector('a[href*="sourceDetail=coverage"]')!.getAttribute('href')!
    const html = await f.request(coverageLink), doc = new JSDOM(html.body).window.document
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(changes)
    expect(doc.querySelector('#read-coverage .coverage-gap-scroll[tabindex="0"]')).not.toBeNull()
    expect(html.body).toContain('.coverage-gap-scroll{max-height:320px;overflow-y:auto;')
    expect(html.body).toContain('&lt;b&gt;原始聊天&lt;/b&gt;')
    const form = doc.querySelector<HTMLFormElement>('form[action="/tacit/links/refresh"]')!
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(input => [input.name, input.value]))
    fields.set('actor', '测试人员'); fields.set('reason', '已修复链接权限')
    const forged = new URLSearchParams(fields); forged.set('token', 'invalid')
    expect((await f.request('/tacit/links/refresh', 'POST', forged)).status).toBe(400)
    expect((await f.request('/tacit/links/refresh', 'POST', fields, { origin: 'https://example.com' })).status).toBe(400)
    const saved = await f.request('/tacit/links/refresh', 'POST', fields)
    expect(saved.status).toBe(303)
    expect(saved.headers.location).toBe('/tacit/workbench?case=production&view=materials&sourceDetail=coverage#read-coverage')
    expect((await f.request('/tacit/links/refresh', 'POST', fields)).headers.location).toBe(saved.headers.location)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_link_attempt').get()!.n).toBe(1)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(1)
    expect(JSON.parse((await f.request('/tacit/api/coverage?case=production')).body).links[0].state).toBe('unattempted')
    expect((await f.request('/tacit/workbench?case=production')).body).not.toContain('action="/tacit/links/refresh"')
    expect((await f.request('/tacit/api/coverage?case=unknown')).status).toBe(400)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect((await f.request('/tacit/links/refresh', 'POST', fields)).status).toBe(400)
    expect((await f.request('/tacit/api/coverage?case=production')).status).toBe(200)
  } finally { f.close() }
})

test('Feishu group materials defer saved reception details and preserve the return link', async () => {
  const f = fixture()
  try {
    const caseId = 'group-materials', chatId = 'oc_listed', otherChat = 'oc_other', messageId = 'om_source'
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown) => f.repository.write({
      key: objectId, caseId, objectId, kind, expectedRevision: 0, inputSnapshot: 'fixture', actor: 'human', origin: 'user', value,
    })
    const addGroup = (chat: string, identity: string) => {
      const source = write(chat, 'material', { id: chat, title: '材料 ' + chat, hash: domainDigest(chat), kind: 'txt',
        blob: 'fixture', paths: [], parents: [], regions: [], warnings: [], links: [], images: [], attachments: [],
        importedAt: '2026-11-06', coverage: 'complete', remote: { version: 1, provider: 'feishu', chatId: chat, messageId } })
      write('watch-' + chat, 'source_observation', { schema: 'deeptacit.source-observation.v2', provider: 'feishu', chatId: chat,
        anchor: messageId, delegationRevisionId: 'fixture', state: 'paused', identity, reason: '已授权',
        coverage: 'received-events-only; history-is-permission-dependent', coverageState: 'unknown', verifiedMaterialRevisionId: source.id })
    }
    Object.assign(f.runtime, { sources: { instance: () => undefined } })
    write(caseId, 'case', { title: '飞书群材料', objective: '验证信息源', scope: '' })
    addGroup(chatId, '本群机器人')
    addGroup(otherChat, '其他群机器人')
    const group = '/tacit/workbench?case=' + caseId + '&view=materials&sourceCategory=feishu&sourceChat=' + chatId
    const groupPage = await f.request(group + '&panel=1')
    expect(groupPage.status).toBe(200)
    expect(groupPage.body).toContain('材料 ' + chatId)
    expect(groupPage.body).not.toContain('材料 ' + otherChat)
    expect(groupPage.body).not.toContain('data-source-observation=')
    const doc = new JSDOM(groupPage.body).window.document
    const href = doc.querySelector('a[href*="sourceDetail=reception"]')!.getAttribute('href')!
    expect(href).toBe(group + '&sourceDetail=reception')
    const detail = await f.request(href + '&panel=1')
    expect(detail.status).toBe(200)
    const details = new JSDOM(detail.body).window.document
    expect(details.querySelector('[data-tacit-drawer-parent]')?.getAttribute('href')).toBe(group)
    expect(details.querySelector('[data-source-observation]')?.textContent).toContain('本群机器人')
    expect(detail.body).not.toContain('其他群机器人')
  } finally { f.close() }
})
test('historical entry opens the platform and ambiguous IDs preserve database selection', async () => {
  const f = fixture()
  try {
    expect((await f.request('/investigation?case=old')).headers.location).toBe(platformLink('/tacit/legacy?case=old'))
    for (const database of ['one', 'two']) f.store.db.prepare('INSERT INTO tacit_legacy_record VALUES(?,?,?,?,?)')
      .run(database, 'tacit_case', 'old', 'digest', JSON.stringify({ value: JSON.stringify({ id: 'old', project: 'local' }) }))
    const choice = await f.request('/tacit/legacy?case=old')
    expect(choice.status).toBe(300)
    expect(choice.body).toContain('database=one')
    expect(choice.body).toContain('database=two')
    expect(choice.headers['content-security-policy']).toContain("frame-ancestors 'self'")
    expect(choice.body).toContain('<style data-tacit-workbench>')
  } finally { f.close() }
})

test('only fixed raster snapshots can render inline, remaining case-scoped and without model-read receipts', async () => {
  const f = fixture()
  try {
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC2kAAAAASUVORK5CYII=', 'base64')
    const blob = join(f.root, 'synthetic.png'), hash = createHash('sha256').update(bytes).digest('hex'); writeFileSync(blob, bytes)
    const material = f.repository.write({ key: 'image', caseId: 'image-case', objectId: 'image', kind: 'material', expectedRevision: 0, inputSnapshot: 'synthetic',
      origin: 'user', actor: 'fixture', value: { id: 'image', kind: 'png', title: '合成原图', blob, hash, regions: [], warnings: [] } })
    const query = '/tacit/api/material?case=image-case&revision=' + material.id
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const image = await f.request(query + '&display=image')
    expect(image.status).toBe(200); expect(image.headers['content-type']).toBe('image/png')
    expect(image.headers['content-disposition']).toContain('inline;')
    expect(image.headers['content-security-policy']).toContain("default-src 'none'")
    expect(image.headers['x-content-type-options']).toBe('nosniff')
    expect((await f.request(query)).headers['content-disposition']).toContain('attachment;')
    expect((await f.request(query.replace('case=image-case', 'case=outside'))).status).toBe(400)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_read_receipt').get()!.n).toBe(0)
    const svg = f.repository.write({ key: 'svg', caseId: 'image-case', objectId: 'svg', kind: 'material', expectedRevision: 0, inputSnapshot: 'synthetic', origin: 'user', actor: 'fixture',
      value: { id: 'svg', kind: 'svg', title: '不可内联', blob, hash, regions: [], warnings: [] } })
    expect((await f.request('/tacit/api/material?case=image-case&revision=' + svg.id + '&display=image')).status).toBe(400)
  } finally { f.close() }
})

test('guided views and polling expose case-scoped activity without writes or model calls', async () => {
  const f = fixture()
  try {
    f.repository.write({ key: 'poll-case', caseId: 'poll-case', objectId: 'poll-case', kind: 'case', expectedRevision: 0,
      actor: 'human', origin: 'user', inputSnapshot: 'synthetic', value: { title: '合成事项', objective: '找出负责岗位', scope: '仅合成材料' } })
    const changes = () => f.store.db.prepare('SELECT total_changes() n').get()!.n
    const before = changes()
    const first = await f.request('/tacit/workbench/status?case=poll-case')
    expect(first.status).toBe(200)
    expect(first.headers['content-type']).toContain('application/json')
    expect(JSON.parse(first.body)).toMatchObject({ revision: expect.stringMatching(/^[a-f0-9]{64}$/), status: { caseId: 'poll-case', activities: [] } })
    expect((await f.request('/tacit/workbench/status?case=poll-case')).body).toBe(first.body)
    for (const view of ['overview', 'materials', 'progress', 'results', 'questions', 'skills', 'advanced']) {
      const page = await f.request('/tacit/workbench?case=poll-case&view=' + view)
      expect(page.status).toBe(200)
      const doc = new JSDOM(page.body).window.document
      expect(doc.querySelector('h1')?.textContent).toBe('合成事项')
      const activeLink = doc.querySelector('.wb-tabs a[aria-current=page]') ?? doc.querySelector('.wb-footer a[aria-current=page]')
      if (view === 'overview') expect(doc.querySelector('.dt-workspace')).not.toBeNull()
      else expect(activeLink?.getAttribute('href')).toContain('view=' + view)
      expect(doc.querySelector('main')?.hasAttribute('data-tacit-poll-url')).toBe(true)
      expect(doc.querySelector('main')?.getAttribute('data-tacit-poll-mode')).toBe(view === 'progress' || view === 'overview' ? 'progress' : 'status')
    }
    for (const path of ['/tacit/workbench/status?case=unknown', '/tacit/workbench/status?case=poll-case&source=private', '/tacit/workbench/status?case=poll-case&case=other',
      '/tacit/workbench?case=poll-case&view=unsupported', '/tacit/workbench?case=poll-case&view=materials&page=-1',
      '/tacit/workbench?case=poll-case&view=work&candidate=foreign', '/tacit/workbench?case=poll-case&view=skills&file=',
      '/tacit/workbench?case=poll-case&view=skills&package=a&package=b', '/tacit/workbench?case=poll-case&view=skills&candidate=foreign'])
      expect((await f.request(path)).status).toBe(400)
    expect(changes()).toBe(before)
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_model_call').get()!.n).toBe(0)
  } finally { f.close() }
})


test('watchdog liveness is authenticated, read-only and independent of business configuration or case projections', async () => {
  const f = fixture({ roles: ['viewer'] }), anonymous = fixture({ rejection: 401 })
  try {
    const configured = vi.spyOn(f.runtime, 'configured').mockImplementation(() => { throw new Error('Business configuration unavailable') })
    const revisions = vi.spyOn(f.repository, 'revisions').mockImplementation(() => { throw new Error('Heavy projection must not run') })
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const result = await f.request('/tacit/api/liveness')
    expect(result.status).toBe(200)
    expect(JSON.parse(result.body)).toEqual({ runtime: 'superagent+harness', alive: true })
    expect(configured).not.toHaveBeenCalled(); expect(revisions).not.toHaveBeenCalled()
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    expect((await anonymous.request('/tacit/api/liveness')).status).toBe(401)
  } finally { f.close(); anonymous.close() }
})

test('authenticated status exposes provider wait separately from a healthy runtime and remains read-only', async () => {
  const readiness: ProviderReadiness = { schema: 'deeptacit.provider-readiness.v1', state: 'waiting', reason: 'QUOTA_UNKNOWN', supportsImages: false, networkChecked: false, automaticModelRestart: false }
  const f = fixture({ roles: ['viewer'], readiness }), anonymous = fixture({ rejection: 401, readiness })
  try {
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    for (let i = 0; i < 2; i++) {
      const result = await f.request('/tacit/api/status')
      expect(result.status).toBe(200)
      expect(JSON.parse(result.body)).toMatchObject({ providerReadiness: readiness, configured: true, acceptance: 'pending',
        health: { provider: { state: 'error', detail: expect.stringContaining('不能认定为额度不足') } } })
    }
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    expect((await anonymous.request('/tacit/api/status')).status).toBe(401)
  } finally { f.close(); anonymous.close() }
})


test('workbench generates only the requested view and remains readonly', async () => {
  const f = fixture(), skills = vi.spyOn(skillViews, 'skillSection'), coverage = vi.spyOn(coverageReads, 'investigationCoverage')
  try {
    f.repository.write({ key: 'page-case', caseId: 'page-case', objectId: 'page-case', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'test', origin: 'user', actor: 'user', value: { title: '页面读取测试', objective: '测试', scope: '' } })
    const before = f.repository.revisions('page-case')
    const changes = () => f.store.db.prepare('SELECT total_changes() AS n').get()!.n
    const count = changes()
    for (const view of ['overview', 'work', 'progress']) {
      const result = await f.request('/tacit/workbench?case=page-case&view=' + view)
      expect(result.status).toBe(200)
      expect(result.body).toContain('页面读取测试')
      expect(result.body).not.toContain('id="business-skills"')
    }
    expect((await f.request('/tacit/workbench/status?case=page-case')).status).toBe(200)
    expect(skills).not.toHaveBeenCalled()
    expect(coverage).not.toHaveBeenCalled()
    const advanced = await f.request('/tacit/workbench?case=page-case&view=advanced')
    expect(advanced.status).toBe(200)
    expect(skills).toHaveBeenCalledTimes(1)
    expect(coverage).toHaveBeenCalledTimes(1)
    expect(f.repository.revisions('page-case')).toEqual(before)
    expect(changes()).toBe(count)
  } finally { skills.mockRestore(); coverage.mockRestore(); f.close() }
})

test('work-context form submits the entered goal, evidence revisions and single/pack mode through the existing Skill event chain', async () => {
  const f = fixture()
  try {
    const caseId = 'work-custom', scope = { process: '测试流程', product: '', stage: '', node: '', batch: '', sopVersion: '' }
    f.repository.authorize({ id: 'work-parent', caseId, objective: '测试', sourceIds: ['work-source'], operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'user', active: true })
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown) => f.repository.write({ key: objectId,
      caseId, objectId, kind, expectedRevision: 0, inputSnapshot: 'test', actor: 'user', origin: 'user', value })
    write(caseId, 'case', { title: '自定义技能测试', objective: '核对记录缺项', scope: '', mandateId: 'work-parent' })
    write('work-source', 'material', { id: 'work-source', title: '合成材料', hash: domainDigest('核对记录'), kind: 'txt', paths: [], parents: [], blob: '',
      importedAt: new Date().toISOString(), coverage: 'complete', regions: [{ id: 'r', locator: 'line:1', text: '核对记录' }], warnings: [], links: [], images: [], attachments: [] } satisfies Material)
    const citation = { sourceId: 'work-source', regionId: 'r', quote: '核对记录' }
    const trace = write('work-trace', 'work_trace', { schema: 'deeptacit.work-trace.v1', key: 'trace', title: '测试业务轨迹', scope, basis: 'material_explicit',
      uncertainty: '合成测试', citations: [citation], materialRevisionIds: [], traceType: 'requirement_evolution', relatedTraceRevisionIds: [], identityGaps: [],
      identity: { project: null, model: null, stage: null, batch: null, inspectionBatch: null, acceptanceRound: null, sopVersion: null } })
    const knowledge = write('work-knowledge', 'knowledge', { key: 'records', title: '检查记录', statement: '核对记录', kind: 'rule', scope, citations: [citation],
      workGraphRevisionIds: [trace.id], counterEvidence: [], uncertainty: '合成测试', relation: 'new', relatedKey: '', verification: 'candidate' } satisfies Finding)
    const html = await f.request('/tacit/workbench?case=' + caseId + '&view=work')
    expect(html.status).toBe(200)
    const document = new JSDOM(html.body).window.document, form = document.querySelector<HTMLFormElement>('form[data-work-skill-form]')!
    expect(form).not.toBeNull()
    expect(form.textContent).not.toContain('申请编制两个技能')
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]')].map(input => [input.name, input.value]))
    fields.set('knowledgeRevisionIds', knowledge.id)
    const objective = '帮助本班负责人检查交接记录并列出缺项'
    for (const mode of ['single', 'pack']) {
      fields.set('name', 'deeptacit-work-' + mode); fields.set('key', 'work-' + mode); fields.set('outputMode', mode); fields.set('objective', objective)
      const submitted = await f.request(form.getAttribute('action')!, 'POST', fields)
      expect(submitted.status).toBe(303)
      const saved = f.repository.latest(caseId, 'skill-request-deeptacit-work-' + mode)!
      expect(saved.value).toMatchObject({ objective, outputMode: mode, knowledgeRevisionIds: [knowledge.id] })
      expect(saved.value).not.toHaveProperty('pilot')
      expect(f.repository.event('evt-' + domainDigest([saved.id, 'skill.requested']))?.kind).toBe('skill.requested')
    }
  } finally { f.close() }
})


test('score downloads are authenticated, case-bound and read-only; result cards expose all editable formats', async () => {
  const f=fixture(), anonymous=fixture({rejection:401})
  try {
    const write=(id:string,kind:any,value:unknown)=>f.repository.write({key:id,caseId:'guitar-case',objectId:id,kind,expectedRevision:0,inputSnapshot:'fixture',actor:'fixture',origin:'user',value})
    write('guitar-case','case',{title:'Guitar',objective:'Guitar',scope:''})
    const guitar=draftScore({title:'fixture',sourceId:'video',sourceHash:'a'.repeat(64),analysisSourceId:'notes',analysisHash:'b'.repeat(64),audio:{
      schema:'deeptacit.audio-notes.v1',audioHash:'c'.repeat(64),modelHash:'d'.repeat(64),method:'fixture',methodVersion:'1',durationSeconds:2,tempoCandidateBpm:120,
      beatCandidatesSeconds:[],limitations:['fixture'],events:[{index:0,start:.5,end:1,midi:64,name:'E4',activation:.9,pitchBendCandidates:[]}]}})
    const revision=write('guitar-score','artifact',{kind:'guitar_score',guitar})
    const path='/tacit/api/guitar-score?case=guitar-case&revision='+revision.id
    expect((await anonymous.request(path)).status).toBe(401)
    const before=f.store.db.prepare('SELECT total_changes() n').get()!.n
    for(const format of ['md','json','mid','musicxml']) {
      const result=await f.request(path+'&format='+format)
      expect(result.status).toBe(200);expect(result.headers['content-disposition']).toContain('attachment;')
    }
    expect((await f.request(path.replace('case=guitar-case','case=foreign'))).status).toBe(400)
    expect((await f.request(path+'&format=html')).status).toBe(400)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    const page=await f.request('/tacit/workbench?case=guitar-case&view=results')
    const doc=new JSDOM(page.body).window.document
    expect(doc.querySelector('#guitar-scores')).not.toBeNull()
    expect(doc.querySelectorAll('#guitar-scores a[download]')).toHaveLength(4)
    expect(doc.querySelector('#guitar-scores')!.textContent).toContain('弦品建议')
  } finally{f.close();anonymous.close()}
})


test('all and single Skill graph scope survive shell links and reject invalid scope parameters', () => {
  for (const scope of ['all', 'single']) {
    const target = '/tacit/workbench?case=pilot&view=skills&skillScope=' + scope + '&candidate=rev-fixed&package=deeptacit-check#skill-reader'
    expect(workspaceTarget(target)).toBe(target)
    expect(initialWorkspaceTarget(new URL(platformLink(target), 'http://localhost').search)).toBe(target)
    expect(workspaceTarget(target.replace('#skill-reader', '&skillScope=all'))).toBeUndefined()
    expect(workspaceTarget(target.replace('view=skills', 'view=work'))).toBeUndefined()
    expect(workspaceTarget(target.replace('skillScope=' + scope, 'skillScope=invalid'))).toBeUndefined()
  }
})

test('delegation validation preserves the typed goal and optional source on a recoverable native form, without a source event', async () => {
  const f = fixture()
  try {
    const doc = new JSDOM((await f.request('/tacit/workbench')).body).window.document
    const token = doc.querySelector<HTMLInputElement>('input[name=token]')!.value
    const before = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n
    const reply = await f.request('/tacit/delegation/submit', 'POST', new URLSearchParams({ token, key: 'invalid-watch', caseId: '', expectedRevision: '0',
      message: '理清更正中的规则', source: 'one.txt', observe: 'true' }))
    expect(reply.status).toBe(400)
    const recovery = new JSDOM(reply.body).window.document
    expect(recovery.querySelector('main')?.getAttribute('data-tacit-return-target')).toBe('/tacit/workbench')
    expect(recovery.querySelector<HTMLTextAreaElement>('[name=message]')!.value).toBe('理清更正中的规则')
    expect(recovery.querySelector<HTMLTextAreaElement>('[name=source]')!.value).toBe('one.txt')
    expect(recovery.body.textContent).toContain('持续观察需要明确的已授权飞书消息标识')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(before)
  } finally { f.close() }
})

test('native multiline Feishu submission works while credential errors are readable, themed and never re-echo secrets', async () => {
  const f = fixture()
  try {
    const doc = new JSDOM((await f.request('/tacit/workbench')).body).window.document
    const token = doc.querySelector<HTMLInputElement>('input[name=token]')!.value
    expect(doc.body.textContent).not.toContain('委托与用量说明')
    expect(doc.querySelector('select[name=receivedSource]')).toBeNull()
    expect(doc.body.textContent).not.toContain('feishu:oc_')
    const fields = { token, key: 'native-crlf', caseId: '', expectedRevision: '0', message: '核对更正\r\n整理规则', source: 'feishu:oc_abc123:om_def456\r\nfeishu:oc_abc123:om_xyz789' }
    expect((await f.request('/tacit/delegation/submit', 'POST', new URLSearchParams(fields))).status).toBe(303)
    const before = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n
    const secret = 'synthetic-private-value'
    const reply = await f.request('/tacit/delegation/submit', 'POST', new URLSearchParams({ ...fields, key: 'credential', source: 'api_key=' + secret + '\r\nfeishu:oc_abc123:om_def456' }))
    const recovery = new JSDOM(reply.body).window.document
    expect(reply.status).toBe(400); expect(reply.body).not.toContain(secret)
    expect(recovery.documentElement.hasAttribute('data-tacit-surface')).toBe(true)
    expect(recovery.querySelector('[role=alert]')?.textContent).toContain('信息来源')
    expect(recovery.querySelector('[role=alert]')?.textContent).not.toContain('"code"')
    expect(recovery.querySelector<HTMLTextAreaElement>('[name=source]')!.value).toBe('feishu:oc_abc123:om_def456')
    expect(recovery.querySelector('[name=source]')?.getAttribute('aria-invalid')).toBe('true')
    expect(recovery.querySelector('.dt-composer-tools details')?.hasAttribute('open')).toBe(true)
    expect(recovery.body.textContent).toContain('来源行未回填')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(before)
  } finally { f.close() }
})


test('conversation detail views are scoped, script-free, read-only projections and omit duplicate navigation', async () => {
  const f = fixture()
  try {
    f.repository.write({ key: 'drawer-case', caseId: 'drawer-case', objectId: 'drawer-case', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'fixture', origin: 'user', actor: 'human', value: { title: '侧栏验收', objective: '只读核对', scope: '本案' } })
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const bookmark = '/tacit/workbench?case=drawer-case&view=materials&sourceCategory=feishu&sourceChat=oc_team'
    const entry = await f.request(bookmark, 'GET', undefined, { 'sec-fetch-dest': 'iframe' })
    expect(entry.status).toBe(200)
    const shell = new JSDOM(entry.body).window.document
    expect(shell.querySelector('main')?.dataset.tacitInitialDetail).toBe(bookmark)
    expect(shell.querySelector('.dt-workspace')).not.toBeNull()
    expect(shell.querySelector('.dt-secondary-view')).toBeNull()
    const response = await f.request('/tacit/workbench?case=drawer-case&view=materials&panel=1')
    const doc = new JSDOM(response.body).window.document
    expect(response.status).toBe(200)
    expect(doc.querySelector('main')?.getAttribute('data-tacit-detail-case')).toBe('drawer-case')
    expect(doc.querySelector('main')?.getAttribute('data-tacit-detail-view')).toBe('materials')
    expect(doc.querySelector('.dt-sidebar,.wb-tabs,script,iframe')).toBeNull()
    expect(doc.querySelectorAll('.wb-source-category')).toHaveLength(4)
    expect(doc.querySelector('.wb-material-row')).toBeNull()
    const local = new JSDOM((await f.request('/tacit/workbench?case=drawer-case&view=materials&panel=1&sourceCategory=local')).body).window.document
    expect(local.querySelector('form[action="/tacit/investigation/start"] [name=token]')).not.toBeNull()
    expect((await f.request('/tacit/workbench?case=drawer-case&view=materials&sourceCategory=unknown')).status).toBe(400)
    const progress = new JSDOM((await f.request('/tacit/workbench?case=drawer-case&view=progress&panel=1')).body).window.document
    expect(progress.querySelector('main[data-tacit-detail-view="progress"] [data-tacit-live-status]')).not.toBeNull()
    expect(progress.querySelector('[data-tacit-compact-status]')).toBeNull()
    expect(progress.querySelector('.dt-sidebar,.wb-tabs,script,iframe')).toBeNull()
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    expect((await f.request('/tacit/workbench?case=missing&view=materials&panel=1')).status).toBe(400)
    expect((await f.request('/tacit/workbench?case=drawer-case&view=overview&panel=1')).status).toBe(400)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    const readonly = new JSDOM((await f.request('/tacit/workbench?case=drawer-case&view=materials&panel=1')).body).window.document
    expect(readonly.querySelector('form')).toBeNull()
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_model_call').get()!.n).toBe(0)
  } finally { f.close() }
})


test('credential forms enforce admin, origin and CSRF; secret never appears in recovery pages or settings', async () => {
  const user = fixture({ roles: ['operator'] })
  Object.assign(user.runtime, { sources: { instance: () => undefined }, deployment: {} })
  try {
    const page = await user.request('/tacit/connections/feishu'), token = /name="token" value="([^"]+)"/.exec(page.body)![1]!
    for (const action of ['application', 'check']) expect((await user.request('/tacit/connections/feishu/' + action, 'POST', new URLSearchParams({ token, appId: 'cli_synthetic', appSecret: 'synthetic-secret' }))).status).toBe(403)
  } finally { user.close() }
  const f = fixture()
  Object.assign(f.runtime, { sources: { instance: () => undefined }, deployment: {} })
  const save = vi.spyOn(feishuSetup, 'saveFeishuApplication').mockRejectedValue(new Error('untrusted ' + 'synthetic-never-echo'))
  try {
    const page = await f.request('/tacit/connections/feishu'), token = /name="token" value="([^"]+)"/.exec(page.body)![1]!
    const fields = new URLSearchParams({ token, appId: 'cli_synthetic', appSecret: 'synthetic-never-echo', revision: '0' })
    const endpoint = '/tacit/connections/feishu/application'
    expect((await f.request(endpoint, 'POST', fields, { origin: 'https://foreign.example' })).status).toBe(400)
    expect((await f.request(endpoint, 'POST', new URLSearchParams({ ...Object.fromEntries(fields), token: 'wrong' }))).status).toBe(400)
    expect(save).not.toHaveBeenCalled()
    const result = await f.request(endpoint, 'POST', fields)
    expect(result.status).toBe(400); expect(result.body).toContain('原连接保持不变'); expect(result.body).not.toContain('synthetic-never-echo')
    expect(JSON.stringify(f.store.settings())).not.toContain('synthetic-never-echo')
    expect(result.body).toContain('type="password"')
  } finally { save.mockRestore(); f.close() }
})

test('investigation progress groups completed and ended tasks under a closed history disclosure', async () => {
  const f = fixture()
  try {
    const { caseId } = f.commands.delegate({ key: 'progress-history', expectedRevision: 0, actor: 'human', message: '合成调查历史' })
    const statuses = ['running', 'pending', 'waiting', 'blocked', 'failed', 'completed', 'ended'] as const
    vi.spyOn(f.repository, 'projections').mockReturnValue(statuses.map(status => ({ caseId, ticketId: 'fixture-' + status, status, revisionIds: [] })))
    const response = await f.request('/tacit/workbench?case=' + caseId + '&view=progress&panel=1')
    expect(response.status).toBe(200)
    const page = new JSDOM(response.body).window.document
    const progress = page.querySelector('#investigation-progress')!
    const results = [...progress.querySelectorAll('a')].find(link => link.textContent === '查看已有结果')
    expect(results?.getAttribute('href')).toBe('/tacit/workbench?case=' + caseId + '&view=results')
    const history = progress.querySelector<HTMLDetailsElement>('#investigation-history')!
    expect(history.open).toBe(false)
    expect(history.querySelector('summary')?.textContent).toBe('历史详情 · 2 条')
    expect([...progress.querySelectorAll(':scope > .wb-task .meta')].map(item => item.textContent)).toEqual(statuses.slice(0, 5).map(status => 'fixture-' + status))
    expect([...history.querySelectorAll('.wb-task .meta')].map(item => item.textContent)).toEqual(['fixture-completed', 'fixture-ended'])
  } finally { f.close() }
})

test('workbench session details expose case-bound progress, with the DSH link under technical details', async () => {
  const f = fixture({ roles: ['viewer'] })
  try {
    const { caseId } = f.commands.delegate({ key: 'session-detail', expectedRevision: 0, actor: 'human', message: '调查合成材料' })
    const { caseId: other } = f.commands.delegate({ key: 'other-detail', expectedRevision: 0, actor: 'human', message: '另一个事项' })
    const ticketId = 'session-ticket', assignmentId = 'session-assignment', sessionId = 'session-worker'
    const at = '2026-11-26T06:15:00Z'
    f.store.tickets.save({ id: ticketId, title: '合成调查任务', createdAt: at, updatedAt: at, origin: { triggerId: 'task-trigger', triggerIds: ['task-trigger'] },
      assignments: [{ id: assignmentId, state: 'running', createdAt: at, report: { state: 'blocked', summary: '尚未取得文档阅读权限。', at } }] } as Parameters<typeof f.store.tickets.save>[0])
    const binding = { caseId, ticketId, assignmentId, sessionId, role: 'investigator', mandateId: 'fixture-mandate' }
    f.store.db.prepare('INSERT INTO tacit_task_binding VALUES(?,?,?,?,?)').run(ticketId, assignmentId, sessionId, caseId, JSON.stringify(binding))
    const before = f.store.db.prepare('SELECT COUNT(*) n FROM tacit_revision').get()!.n
    const progress = '/tacit/workbench?case=' + caseId + '&view=progress'
    const progressPage = new JSDOM((await f.request(progress + '&panel=1')).body).window.document
    const link = progressPage.querySelector<HTMLAnchorElement>('[data-tacit-task="session-ticket"] [data-tacit-session-detail]')!
    const entry = link.getAttribute('href')!
    expect(entry).toBe(progress + '&session=' + sessionId)
    expect(link.hasAttribute('target')).toBe(false)
    const response = await f.request(entry + '&panel=1')
    expect(response.status).toBe(200)
    const document = new JSDOM(response.body).window.document
    expect(document.querySelector('main')?.dataset.tacitDetailSession).toBe(sessionId)
    expect(document.querySelector('#work-session-heading')?.textContent).toBe('合成调查任务')
    expect(document.querySelector('.wb-session-detail > section')?.textContent).toContain('尚未取得文档阅读权限')
    expect(document.querySelector('.wb-session-timeline')?.textContent).toContain('执行者已提交进度汇报')
    expect(document.querySelector('details')?.open).toBe(false)
    const nativeLink = document.querySelector('details a.button.secondary[data-tacit-session]')
    expect(nativeLink?.textContent).toContain('在 DSH 中打开完整会话')
    expect(nativeLink?.getAttribute('target')).toBe('_top')
    expect(document.querySelector('form')).toBeNull()
    const wrongCase = await f.request(entry.replace(caseId, other) + '&panel=1')
    expect(wrongCase.body).toContain('会话不可用')
    expect(wrongCase.body).not.toContain('尚未取得文档阅读权限')
    expect(wrongCase.body).not.toContain('data-tacit-session=')
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_revision').get()!.n).toBe(before)
  } finally { f.close() }
})

test.each([
  { path: '/tacit/tasks/continue', command: 'continueBlockedTask', anchor: '#investigation-progress' },
  { path: '/tacit/skills/repair-and-continue', command: 'continueSkillRepair', anchor: '#delegation-continuation' },
] as const)('$path keeps work details open for native and inline submissions', async ({ path, command, anchor }) => {
  const f = fixture()
  const resume = vi.spyOn(skillRecovery, command)
  try {
    const revision = f.commands.delegate({ key: 'blocked-work', expectedRevision: 0, actor: 'human', message: '恢复合成调查任务' })
    resume.mockReturnValue(revision)
    const progress = '/tacit/workbench?case=' + revision.caseId + '&view=progress'
    const page = new JSDOM((await f.request(progress)).body).window.document
    const token = page.querySelector<HTMLInputElement>('input[name=token]')!.value
    const fields = new URLSearchParams({ token, key: 'resume', caseId: revision.caseId,
      ticketId: 'fixture-ticket', expectedDigest: 'a'.repeat(64) })
    const resumed = await f.request(path, 'POST', fields)
    expect(resumed.status).toBe(303)
    expect(resumed.headers.location).toBe(progress + anchor)
    expect(resume).toHaveBeenCalledOnce()
    const workbench = new JSDOM((await f.request(progress, 'GET', undefined, { 'sec-fetch-dest': 'iframe' })).body).window.document
    expect(workbench.querySelector('main')?.getAttribute('data-tacit-initial-detail')).toBe(progress)
    const panel = new JSDOM((await f.request(progress + '&panel=1')).body).window.document
    expect(panel.querySelector('#investigation-progress')).not.toBeNull()
    const headers = { accept: 'application/json', 'x-tacit-request': '1' }
    const inline = await f.request(path, 'POST', fields, headers)
    expect(inline.status).toBe(200); expect(inline.headers.location).toBeUndefined()
    expect(JSON.parse(inline.body)).toEqual({ caseId: revision.caseId })
    resume.mockImplementationOnce(() => { throw new Error('工作状态已变化，请刷新。') })
    const stale = await f.request(path, 'POST', fields, headers)
    expect(stale.status).toBe(400); expect(JSON.parse(stale.body)).toMatchObject({ error: '工作状态已变化，请刷新。' })
  } finally { resume.mockRestore(); f.close() }
})

test('unfinished delegation offers product continuation with fresh CAS and authenticated, idempotent same-origin submission', async () => {
  const f = fixture()
  try {
    const message = f.commands.delegate({ key: 'goal-continue-ui', expectedRevision: 0, actor: 'human', message: '梳理电源生产规则并生成 Skill' })
    const url = '/tacit/workbench?case=' + message.caseId + '&view=progress'
    const before = f.repository.revisions(message.caseId).length
    const page = await f.request(url), doc = new JSDOM(page.body).window.document
    const form = doc.querySelector<HTMLFormElement>('#delegation-continuation form')!
    expect(form).not.toBeNull(); expect(form.action).toContain('/tacit/delegation/continue')
    expect(form.textContent).toContain('继续已保存任务')
    expect(f.repository.revisions(message.caseId)).toHaveLength(before)
    const overview = new JSDOM((await f.request('/tacit/workbench?case=' + message.caseId + '&view=overview')).body).window.document
    expect([...overview.querySelectorAll('.dt-work-strip a')].map(link => link.textContent)).toEqual(['详情 ↗'])
    expect(overview.querySelector('.dt-work-detail')?.getAttribute('href')).toBe(url)
    const fields = new URLSearchParams(Array.from(form.querySelectorAll<HTMLInputElement>('input[type=hidden]')).map(input => [input.name, input.value]))
    const noToken = new URLSearchParams(fields); noToken.delete('token')
    expect((await f.request('/tacit/delegation/continue', 'POST', noToken)).status).toBe(400)
    expect((await f.request('/tacit/delegation/continue', 'POST', fields, { origin: 'https://foreign.invalid' })).status).toBe(400)
    fields.set('actor', 'untrusted-browser-name')
    const continued = await f.request('/tacit/delegation/continue', 'POST', fields)
    expect(continued.status).toBe(303)
    expect(continued.headers.location).toBe(url + '#delegation-continuation')
    const current = f.repository.latest(message.caseId, 'delegation-' + message.caseId)!
    expect(current.value).toMatchObject({ objective: '继续', actor: 'Harness 本地操作员' })
    const inlineHeaders = { accept: 'application/json', 'x-tacit-request': '1' }
    const inline = await f.request('/tacit/delegation/continue', 'POST', fields, inlineHeaders)
    expect(inline.status).toBe(200); expect(inline.headers.location).toBeUndefined()
    expect(JSON.parse(inline.body)).toEqual({ caseId: message.caseId })
    expect(f.repository.latest(message.caseId, 'delegation-' + message.caseId)!.id).toBe(current.id)
    const otherTab = new URLSearchParams(fields); otherTab.set('key', 'second-tab')
    const stale = await f.request('/tacit/delegation/continue', 'POST', otherTab)
    expect(stale.status).toBe(400)
    const stalePage = new JSDOM(stale.body).window.document
    expect(stalePage.querySelector('[data-tacit-submit-error]')?.getAttribute('data-tacit-return-target')).toContain(message.caseId)
    expect(stalePage.body.textContent).toContain('重新检查原因与续跑')
    const staleInline = await f.request('/tacit/delegation/continue', 'POST', otherTab, inlineHeaders)
    expect(staleInline.status).toBe(400); expect(JSON.parse(staleInline.body).error).toContain('事项版本已变化')
  } finally { f.close() }
  const viewer = fixture({ roles: ['viewer'] })
  try { expect((await viewer.request('/tacit/delegation/continue', 'POST', new URLSearchParams())).status).toBe(403) } finally { viewer.close() }
})

test.each(['no unknown call', 'unknown call'] as const)('continuation restores roots lost by a legacy scoped routing failure without widening the old task (%s)', async mode => {
  const f = fixture()
  try {
    const initial = f.commands.delegate({ key: 'scope-goal', expectedRevision: 0, actor: 'human', message: '核对已有工艺材料' })
    const caseId = initial.caseId, root = f.repository.latest(caseId, caseId)!
    const original = f.repository.mandate((root.value as { mandateId: string }).mandateId)!
    const write = (objectId: string, kind: 'case' | 'material' | 'knowledge' | 'candidate', expectedRevision: number, value: unknown, event?: { mandateId: string; kind: 'investigation.requested'; source: 'user'; actor: string; summary: string }) =>
      f.repository.write({ key: objectId + '-' + expectedRevision, caseId, objectId, kind, expectedRevision, value, event, inputSnapshot: 'fixed', origin: 'user', actor: 'test' })
    for (const id of ['narrow-source', 'omitted-source']) write(id, 'material', 0, { id, kind: 'txt', paths: [], parents: [], regions: [], title: id, coverage: 'complete' })
    const parent = f.repository.authorize({ ...original, id: 'scope-parent', coordinationOnly: undefined, sourceIds: ['narrow-source', 'omitted-source'] })
    const wide = write(caseId, 'case', root.revision, { ...(root.value as object), mandateId: parent.id })
    const child = f.repository.authorize({ ...parent, id: 'narrow-handoff', parentId: parent.id, sourceIds: ['narrow-source'] })
    const narrow = write(caseId, 'case', wide.revision, { ...(wide.value as object), mandateId: child.id, workRequest: { continuation: { ticketId: 'old-ticket' } } },
      { mandateId: child.id, kind: 'investigation.requested', source: 'user', actor: 'test', summary: '旧版局部续跑' })
    const target = write('prior-conclusion', 'knowledge', 0, { title: '受影响结论' })
    const owner = write('prior-result', 'candidate', 0, { inputSourceIds: ['omitted-source'], componentRevisionIds: [target.id] })
    invalidateDependents(f.repository, caseId, [target.id], owner.id, '合成材料更正')
    const eventId = 'evt-' + domainDigest([initial.id, 'delegation.submitted'])
    const advance = { eventId, action: 'revalidate', targetRevisionId: target.id, message: '复核受影响的结论' }
    const request = (await advanceDelegation(f.commands, f.repository, advance, f.runtime.lifetime)).result as typeof root
    const triggerId = 'evt-' + domainDigest([request.id, 'investigation.requested'])
    const event = f.repository.event(triggerId)!
    expect(() => withDelegationRoute(f.repository, { triggerId, role: 'investigator', decision: 'accept' }, () => revalidationContext(f.repository, event)))
      .toThrow('Revalidation owner exceeds authorized material scope')
    const ledger = new BudgetLedger(f.store)
    if (mode === 'unknown call') {
      Object.assign(f.runtime, { sessions: { activity: () => ({ running: false }) } })
      ledger.reserve({ callId: 'unknown-scope-gate', budgetId: original.budgetId, caseId, sessionId: 'master' }, 10, 5)
      ledger.dispatch('unknown-scope-gate', 'fixture', 'fixture'); ledger.unknown('unknown-scope-gate')
    }
    const calls = ledger.calls(caseId), events = () => f.store.db.prepare('SELECT id FROM tacit_domain_event WHERE case_id=? ORDER BY rowid').all(caseId)
    const beforeEvents = events()
    const page = await f.request('/tacit/workbench?case=' + caseId + '&view=progress')
    expect(page.status).toBe(200)
    const form = new JSDOM(page.body).window.document.querySelector('#delegation-continuation form')!
    expect(form.querySelector('button')?.textContent).toBe(mode === 'unknown call' ? '恢复材料范围' : '恢复材料范围并继续')
    const fields = new URLSearchParams([...form.querySelectorAll('input')].map(input => [input.name, input.value]))
    expect(fields.has('scopeOnly')).toBe(mode === 'unknown call')
    const repaired = await f.request('/tacit/delegation/continue', 'POST', fields, { accept: 'application/json', 'x-tacit-request': '1' })
    expect(repaired.status).toBe(200); expect(JSON.parse(repaired.body)).toEqual({ caseId })
    const current = f.repository.latest(caseId, caseId)!
    expect(f.repository.mandate((current.value as { mandateId: string }).mandateId)?.sourceIds).toEqual(['narrow-source', 'omitted-source'])
    expect(f.repository.mandate(child.id)?.sourceIds).toEqual(['narrow-source'])
    expect(f.repository.revision(narrow.id)).toEqual(narrow)
    expect((await f.request('/tacit/delegation/continue', 'POST', fields)).status).toBe(303)
    expect(f.repository.latest(caseId, caseId)?.id).toBe(current.id)
    expect(ledger.calls(caseId)).toEqual(calls)
    if (mode === 'unknown call') {
      expect(events()).toEqual(beforeEvents)
      expect(delegationRoutingBlockers(f.repository, caseId)).toEqual([])
      expect(current.value).toMatchObject({ caseScopeRepair: { blockedRequestRevisionId: request.id, targetRevisionId: target.id } })
      // Exercise the coordinator step in isolation, with no Harness/model runner.
      const projected = delegationActions(f.repository, eventId, f.runtime).nextActions[0]!
      expect(projected).toMatchObject({ tool: 'tacit_advance', arguments: { eventId, action: 'revalidate', targetRevisionId: target.id } })
      const retried = (await advanceDelegation(f.commands, f.repository, projected.arguments, f.runtime.lifetime)).result as typeof root
      expect(retried.id).not.toBe(request.id)
      const retryTrigger = 'evt-' + domainDigest([retried.id, 'investigation.requested'])
      expect(revalidationContext(f.repository, f.repository.event(retryTrigger)!)).toMatchObject({ target: { id: target.id }, sourceIds: ['omitted-source'] })
      expect(delegationActions(f.repository, eventId, f.runtime).nextActions[0]).toMatchObject({ tool: 'tacit_route', arguments: { triggerId: retryTrigger } })
      expect(await advanceDelegation(f.commands, f.repository, projected.arguments, f.runtime.lifetime)).toMatchObject({ replayed: true })
      expect(ledger.calls(caseId)).toEqual(calls)
    }
  } finally { f.close() }
})

test('unified case stop requires same-origin operator intent; unknown-cost resume requires product consent and approver', async () => {
  for (const roles of [['viewer'], ['operator'], ['admin']] as const) {
    const f = fixture({ roles: [...roles] })
    try {
      const { caseControlStatus } = await import('../src/tacit/domain/case-control.ts')
      Object.assign(f.runtime, { engine: { candidate: () => undefined }, sessions: { activity: () => ({ running: false }) } })
      const caseId = f.commands.delegate({ key: 'stop-goal', expectedRevision: 0, actor: 'human', message: '合成事项停止与继续' }).caseId
      const ledger = new BudgetLedger(f.store), budget = ledger.forCase(caseId)[0]!
      ledger.reserve({ callId: 'uncertain', budgetId: budget.id, caseId, sessionId: 'master' }, 1, 1)
      ledger.dispatch('uncertain', 'fixture', 'fixture'); ledger.unknown('uncertain')
      const input = { key: 'stop-case', caseId, action: 'stop', expectedDigest: caseControlStatus(f.runtime, f.repository, ledger, caseId).digest }
      const endpoint = '/tacit/api/case-control', headers = { 'x-tacit-request': '1' }
      expect((await f.request(endpoint, 'POST', input)).status).toBe(403)
      expect((await f.request(endpoint, 'POST', input, { ...headers, origin: 'https://foreign.invalid' })).status).toBe(403)
      const result = await f.request(endpoint, 'POST', input, headers)
      if (roles[0] === 'viewer') { expect(result.status).toBe(403); continue }
      expect(result.status).toBe(200); expect(JSON.parse(result.body).control.phase).toBe('stopped')
      const control = JSON.parse(result.body).control
      const resume = { key: 'continue-case', caseId, action: 'resume', expectedDigest: control.digest }
      expect((await f.request(endpoint, 'POST', resume, headers)).status).toBe(400)
      const confirmed = await f.request(endpoint, 'POST', { ...resume, confirmation: 'retain-unknown-and-continue' }, headers)
      if (roles[0] === 'operator') { expect(confirmed.status).toBe(400); expect(ledger.call('uncertain')?.retryAuthorization).toBeUndefined() }
      else { expect(confirmed.status).toBe(200); expect(ledger.call('uncertain')).toMatchObject({ state: 'unknown', retryAuthorization: { actor: 'Harness 本地操作员' } }) }
    } finally { f.close() }
  }
})

test.each([
  ['docx', '执行方案_讨论稿.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xlsx', '岗位与字段台账.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['pdf', '验收规范.pdf', 'application/pdf'],
  ['png', '流程图.png', 'image/png'],
  ['txt', '更正记录', 'text/plain; charset=utf-8'],
  ['svg', '流程图.svg', 'image/svg+xml'],
] as const)('fixed %s downloads preserve original format, Unicode filename and exact historical bytes', async (kind, title, mime) => {
  const f = fixture()
  try {
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0xc3, 0x28]), blob = join(f.root, 'original.' + kind)
    writeFileSync(blob, bytes)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const source = { id: 'fixed-source', kind, title, blob, hash, regions: [], warnings: [] }
    const original = f.repository.write({ key: 'original', caseId: 'fixed-case', objectId: source.id, kind: 'material', expectedRevision: 0,
      inputSnapshot: 'fixed', origin: 'user', actor: 'fixture', value: source })
    f.repository.write({ key: 'new-name', caseId: 'fixed-case', objectId: source.id, kind: 'material', expectedRevision: 1,
      inputSnapshot: 'new-version', origin: 'user', actor: 'fixture', value: { ...source, title: '后续版本.' + kind } })
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const query = '/tacit/api/material?case=fixed-case&revision=' + original.id, file = await f.request(query)
    expect(file.status).toBe(200); expect(file.body).toEqual(bytes)
    expect(file.headers['content-type']).toBe(mime)
    expect(file.headers['content-disposition']).toContain('attachment; filename="' + hash + '.' + kind + '";')
    const encoded = file.headers['content-disposition']!.split("filename*=UTF-8''")[1]!
    expect(decodeURIComponent(encoded)).toBe(title.endsWith('.' + kind) ? title : title + '.' + kind)
    expect(file.headers['content-length']).toBe(bytes.byteLength)
    expect(file.headers['x-content-type-options']).toBe('nosniff')
    expect((await f.request(query.replace('case=fixed-case', 'case=other'))).status).toBe(400)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    writeFileSync(blob, 'changed snapshot')
    expect((await f.request(query)).status).toBe(400)
  } finally { f.close() }
})

test('original download names cannot inject headers or paths and use the immutable format over a misleading title suffix', async () => {
  const f = fixture()
  try {
    const bytes = Buffer.from('synthetic original'), blob = join(f.root, 'original.docx'); writeFileSync(blob, bytes)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const revision = f.repository.write({ key: 'safe-original', caseId: 'safe-case', objectId: 'safe-source', kind: 'material', expectedRevision: 0,
      inputSnapshot: 'fixed', origin: 'user', actor: 'fixture', value: { id: 'safe-source', kind: 'docx',
        title: '../private/原件"\r\nX-Injected: yes.exe', blob, hash, regions: [], warnings: [] } })
    const file = await f.request('/tacit/api/material?case=safe-case&revision=' + revision.id)
    expect(file.status).toBe(200)
    expect(file.headers['content-disposition']).not.toMatch(/[\r\n]/)
    const filename = decodeURIComponent(file.headers['content-disposition']!.split("filename*=UTF-8''")[1]!)
    expect(filename).toBe('原件---X-Injected- yes.docx')
    expect(filename).not.toContain('/'); expect(file.headers).not.toHaveProperty('x-injected')
  } finally { f.close() }
})

test('inline message submission preserves native CSRF/origin checks and returns a deduplicated receipt without redirect', async () => {
  const f = fixture()
  try {
    const created = f.commands.delegate({ key: 'inline-initial', actor: 'human', message: '原委托', expectedRevision: 0 })
    const html = (await f.request('/tacit/workbench?case=' + created.caseId)).body, doc = new JSDOM(html).window.document
    const form = doc.querySelector<HTMLFormElement>('form[action="/tacit/delegation/submit"]')!
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input')].map(input => [input.name, input.value]))
    fields.set('message', '补充上下文'); fields.set('source', '')
    const headers = { accept: 'application/json', 'x-tacit-request': '1' }
    const result = await f.request('/tacit/delegation/submit', 'POST', fields, headers)
    expect(result.status).toBe(200); expect(result.headers['content-type']).toContain('application/json'); expect(result.headers.location).toBeUndefined()
    const receipt = JSON.parse(result.body); expect(receipt).toMatchObject({ caseId: created.caseId, caseRevision: 2, messageRevisionId: expect.any(String) })
    expect(JSON.parse((await f.request('/tacit/delegation/submit', 'POST', fields, headers)).body)).toEqual(receipt)
    const changes = f.repository.revisions(created.caseId).length
    const bad = new URLSearchParams(fields); bad.set('key', 'wrong-csrf'); bad.set('token', 'wrong')
    expect((await f.request('/tacit/delegation/submit', 'POST', bad, headers)).status).toBe(400)
    expect((await f.request('/tacit/delegation/submit', 'POST', fields, { ...headers, origin: 'https://foreign.invalid' })).status).toBe(400)
    expect(f.repository.revisions(created.caseId)).toHaveLength(changes)
  } finally { f.close() }
})

test('binding returns promptly, survives reopening the guide, and separates the history outcome', async () => {
  const f = fixture()
  Object.assign(f.runtime, { sources: { instance: () => undefined }, deployment: {} })
  const created = f.commands.delegate({ key: 'bind-route-initial', actor: 'human', message: '原业务目标', source: '/synthetic/local', expectedRevision: 0 })
  const source = 'feishu-chat:oc_fixture:om_fixture'
  const bind = vi.spyOn(feishuSetup, 'bindFeishuConnection').mockImplementation(() => f.commands.delegate({ key: 'bind-route-grant', actor: 'human', message: '继续', source, caseId: created.caseId, expectedRevision: 1 }))
  const connection = vi.spyOn(feishuSetup, 'connectionSource').mockReturnValue(source)
  let finish!: (value: any) => void
  let fail!: (error: Error) => void
  const acquire = vi.spyOn(f.commands, 'updateMaterials').mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject }))
  try {
    const html = (await f.request('/tacit/workbench?case=' + created.caseId)).body
    const token = /name="token" value="([^"]+)"/.exec(html)![1]!
    const fields = new URLSearchParams({ token, key: 'bind-route', caseId: created.caseId, expectedRevision: '1', testId: 'a'.repeat(24) })
    expect((await f.request('/tacit/connections/feishu/bind', 'POST', new URLSearchParams({ ...Object.fromEntries(fields), token: 'wrong' }))).status).toBe(400)
    expect(bind).not.toHaveBeenCalled()
    const statusPath = '/tacit/connections/feishu/history-status?case=' + created.caseId
    const response = await f.request('/tacit/connections/feishu/bind', 'POST', fields)
    expect(response.status).toBe(200)
    expect(response.headers.location).toBeUndefined()
    expect(response.body).toContain('正在核对飞书原消息')
    expect(acquire).toHaveBeenCalledOnce()
    expect(acquire.mock.calls[0]![0]).toMatchObject({ caseId: created.caseId, expectedRevision: 2, directory: source, key: 'feishu-bind-read-bind-route' })
    const progress = acquire.mock.calls[0]![2]!.feishuHistory!
    progress.verified!(); progress.messages!(7, 12)
    expect(JSON.parse((await f.request(statusPath)).body)).toMatchObject({ phase: 'loading', text: expect.stringContaining('7 / 12') })
    expect((await f.request('/tacit/connections/feishu?case=' + created.caseId)).body).toContain('7 / 12')
    expect((await f.request('/tacit/connections/feishu/bind', 'POST', fields)).status).toBe(200)
    expect(bind).toHaveBeenCalledOnce()
    expect(acquire).toHaveBeenCalledOnce()
    progress.parsing!()
    expect(JSON.parse((await f.request(statusPath)).body).phase).toBe('parsing')
    finish({ caseId: created.caseId, revision: 3, materialCount: 1, revisionId: 'fixture', mandateId: 'fixture' })
    await vi.waitFor(async () => expect(JSON.parse((await f.request(statusPath)).body).phase).toBe('complete'))
    fields.set('key', 'bind-route-retry')
    bind.mockImplementation(() => f.repository.latest(created.caseId, 'delegation-' + created.caseId)!)
    await f.request('/tacit/connections/feishu/bind', 'POST', fields)
    fail(new Error('raw provider secret must not leak'))
    await vi.waitFor(async () => expect(JSON.parse((await f.request(statusPath)).body)).toMatchObject({
      phase: 'failed', text: '历史读取未完成。材料准备失败，请检查飞书连接或稍后重试。',
    }))
  } finally { bind.mockRestore(); connection.mockRestore(); acquire.mockRestore(); f.close() }
})

test('a saved Feishu ZIP is reparsed locally and its readable child links back to the message', async () => {
  const f = fixture()
  try {
    const caseId = 'archive-case', chatId = 'oc_archive', messageId = 'om_archive'
    const markdown = '可引用的规则正文'
    const fixtureFiles = { 'docs/rule.md': markdown,
      '流程图.svg': '<svg xmlns="http://www.w3.org/2000/svg"><title>验证流程</title><desc>先核读再确认</desc><text>输入<tspan>材料</tspan><script>ignore svg script</script></text></svg>',
      '资料包.html': '<!DOCTYPE html><html><head><title>测试资料</title><style>ignore style</style></head><body><h1>操作说明</h1><script>ignore script</script><table><tr><th>步骤</th><th>要求</th></tr><tr><td>核读</td><td><p>原件</p><p>与回执</p></td></tr></table><iframe src="https://example.invalid/"></iframe><p>最后确认</p></body></html>',
      'legacy.svg': '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE svg><svg><text>应拦截</text></svg>' }
    const bytes = execFileSync('python3', ['-c', [
      'import io,json,sys,zipfile', 'b=io.BytesIO()', 'with zipfile.ZipFile(b,"w") as z:',
      ' for name,text in json.loads(sys.argv[1]).items(): z.writestr(name,text.encode("utf-16") if name=="legacy.svg" else text)',
      'sys.stdout.buffer.write(b.getvalue())',
    ].join('\n'), JSON.stringify(fixtureFiles)])
    const hash = createHash('sha256').update(bytes).digest('hex'), blob = join(f.root, hash + '.zip')
    writeFileSync(blob, bytes)
    const zipId = 'material-' + hash + '-zip', messageSource = 'official-message'
    const existingHash = createHash('sha256').update(markdown).digest('hex'), existingId = 'material-' + existingHash + '-md'
    const remote = { version: 1 as const, provider: 'feishu' as const, chatId, messageId }
    const common = { importedAt: new Date().toISOString(), paths: [], warnings: [], links: [], images: [], attachments: [] }
    const write = (objectId: string, kind: import('../src/tacit/domain/contracts.ts').ObjectKind, value: unknown) => f.repository.write({
      key: objectId, caseId, objectId, kind, expectedRevision: 0, inputSnapshot: 'fixture', origin: 'user', actor: 'fixture', value,
    })
    f.repository.authorize({ id: 'archive-mandate', caseId, objective: '附件核读', sourceIds: [zipId, messageSource],
      operations: ['read', 'propose', 'verify'], budgetId: 'archive-budget', actor: 'fixture', active: true })
    write(caseId, 'case', { title: '附件试点', objective: '附件核读', scope: '', mandateId: 'archive-mandate' })
    write(messageSource, 'material', { ...common, id: messageSource, kind: 'json', hash: domainDigest('message'),
      blob: 'fixture', title: '飞书原消息', remote, parents: [], coverage: 'partial', regions: [{ id: messageId, locator: 'message:' + messageId, text: '原消息附件' }] })
    const original = write(zipId, 'material', { ...common, id: zipId, hash, blob, kind: 'zip',
      title: '资料包.zip', remote: { ...remote, resourceKey: 'file_archive' }, parents: [{ sourceId: messageSource, locator: 'message:' + messageId + '/resource:file_archive' }],
      coverage: 'partial', regions: [], parserVersion: 5, attachments: [{ name: 'docs/rule.md', locator: 'zip:docs/rule.md', materialId: existingId }],
      warnings: ['暂不支持该文件格式：流程图.svg', '暂不支持该文件格式：资料包.html'] })
    const existing = write(existingId, 'material', { ...common, id: existingId, hash: existingHash, kind: 'md', title: 'docs/rule.md',
      blob: join(f.root, 'blobs', existingHash + '.md'), parents: [{ sourceId: zipId, locator: 'zip:docs/rule.md' }],
      coverage: 'complete', regions: [{ id: 'L000001', locator: 'L000001', text: markdown }], parserVersion: 5 })
    const base = '/tacit/workbench?case=' + caseId + '&view=materials&sourceCategory=feishu&sourceChat=' + chatId
    const doc = new JSDOM((await f.request(base + '&source=' + original.id)).body).window.document
    const form = doc.querySelector('form[action="/tacit/material/reparse-archive"]')!
    const fields = new URLSearchParams([...form.querySelectorAll('input')].map(input => [input.name, input.value]))
    const posted = await f.request('/tacit/material/reparse-archive', 'POST', fields)
    expect(posted.status).toBe(303)
    const packaged = f.repository.latest(caseId, zipId)!
    const item = (packaged.value as Material).attachments[0]!
    const child = f.repository.latest(caseId, item.materialId!)!
    expect(child.id).toBe(existing.id)
    expect((child.value as Material).regions[0]!.text).toBe(markdown)
    const entries = new Map((packaged.value as Material).attachments.map(item => [item.name, f.repository.latest(caseId, item.materialId!)!]))
    expect((entries.get('流程图.svg')!.value as Material).regions.map(region => region.text)).toEqual(['验证流程', '先核读再确认', '输入材料'])
    expect((entries.get('资料包.html')!.value as Material).regions.map(region => region.text)).toEqual(['测试资料', '操作说明', '步骤 | 要求', '核读 | 原件 与回执', '最后确认'])
    expect(entries.get('legacy.svg')!.value).toMatchObject({ coverage: 'unreadable', regions: [], warnings: ['SVG 含不支持的文档类型声明，未展开实体。'] })
    expect((await f.request(base + '&source=' + entries.get('资料包.html')!.id)).body).toContain('核读 | 原件 与回执')
    expect((await f.request(base + '&source=' + entries.get('流程图.svg')!.id)).body).toContain('先核读再确认')
    expect(f.repository.sourceAllowed((f.repository.latest(caseId, caseId)!.value as { mandateId: string }).mandateId, child.objectId)).toBe(true)
    expect((await f.request(base + '&source=' + packaged.id)).body).toContain('查看附件所在飞书消息')
    expect((await f.request(base + '&source=' + child.id)).body).toContain('查看所在 ZIP 原件')
    const count = f.repository.revisions(caseId).length
    expect((await f.request('/tacit/material/reparse-archive', 'POST', fields)).status).toBe(303)
    expect(f.repository.revisions(caseId)).toHaveLength(count)
  } finally { f.close() }
})

test('knowledge management native and inline commands enforce origin, CSRF and operator and preserve authenticated actor', async () => {
  const f=fixture()
  try {
    const write=(objectId:string,kind:import('../src/tacit/domain/contracts.ts').ObjectKind,value:unknown)=>f.repository.write({key:objectId,caseId:'knowledge-case',objectId,kind,expectedRevision:0,inputSnapshot:'synthetic',actor:'user',origin:'user',value})
    write('knowledge-case','case',{title:'知识管理夹具',objective:'验证归档删除',scope:''})
    const knowledge=write('knowledge','knowledge',{key:'rule',title:'管理测试',statement:'测试知识',kind:'rule',scope:{process:'合成',product:'',stage:'',node:'',batch:'',sopVersion:''},citations:[],counterEvidence:[],uncertainty:'测试',relation:'new',relatedKey:'',verification:'candidate'})
    const page=await f.request('/tacit/workbench?case=knowledge-case&view=work&selected='+knowledge.id+'&panel=1')
    const doc=new JSDOM(page.body).window.document, form=doc.querySelector<HTMLFormElement>('form[data-tacit-knowledge-manage]')!
    expect(form).not.toBeNull()
    const fields=new URLSearchParams(Array.from(form.querySelectorAll<HTMLInputElement>('input')).map(input=>[input.name,input.value]))
    fields.set('actor','forged')
    expect((await f.request('/tacit/knowledge/manage','POST',fields,{origin:'https://other.example'})).status).toBe(400)
    const bad=new URLSearchParams(fields);bad.set('token','invalid')
    expect((await f.request('/tacit/knowledge/manage','POST',bad)).status).toBe(400)
    const saved=await f.request('/tacit/knowledge/manage','POST',fields,{accept:'application/json','x-tacit-request':'1'})
    expect(saved.status).toBe(200)
    expect(JSON.parse(saved.body)).toMatchObject({caseId:'knowledge-case',state:'archived',knowledgeObjectId:'knowledge',knowledge:{count:0}})
    expect(f.repository.revisions('knowledge-case').find(r=>r.kind==='knowledge_lifecycle')?.actor).toBe('Harness 本地操作员')
    expect(JSON.parse((await f.request('/tacit/knowledge/manage','POST',fields,{accept:'application/json','x-tacit-request':'1'})).body)).toMatchObject({state:'archived',knowledge:{count:0}})
  } finally { f.close() }
  const viewer=fixture({roles:['viewer']})
  try {expect((await viewer.request('/tacit/knowledge/manage','POST',new URLSearchParams())).status).toBe(403)}finally{viewer.close()}
})
