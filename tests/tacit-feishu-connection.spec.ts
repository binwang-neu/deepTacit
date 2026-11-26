import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { currentDelegation, setDelegationState } from '../src/tacit/domain/delegation.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import type { Trigger } from '../src/core/index.ts'
import { KV } from '../src/kv.ts'
import { bindFeishuConnection, verifiedConnections, beginConnectionTest, connectionSource, connectionTests, connectionTestText, ownedConnectionTest, receiveConnectionTest, saveConnectionScope } from '../src/tacit/domain/feishu-connection.ts'
import { feishuConnectionPage } from '../src/tacit/domain/feishu-connection-view.ts'
import { connectReadObservation, observations } from '../src/tacit/domain/observations.ts'
import { delegationForm } from '../src/tacit/domain/delegation-view.ts'
import { workspaceTarget } from '../src/tacit/platform-navigation.ts'
import { attachConnectionSource } from '../src/client/feishu-connection.tsx'

vi.mock('../src/tacit/domain/link-access.ts', () => ({ serverLinkOptions: () => ({ options: { app: { id: 'synthetic-app', secret: 'synthetic-server-only-secret' } } }) }))
let root: string, store: Store, runtime: Runtime, source: { enabled: boolean; config: any }
const now = Date.parse('2026-11-17T10:00:00Z')
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'feishu-connection-')); store = new Store(join(root, 'state.sqlite'))
  source = { enabled: true, config: { cli: 'synthetic-bot', directMessages: true, otherChats: 'none', chats: [{ chatId: 'oc_group', listen: 'mentions' }] } }
  store.saveSettings({ ...store.settings(), sources: { feishu: source } })
  runtime = { store, machine: { stateDir: root }, deployment: { feishu: { appId: 'synthetic-app', name: '合成应用' } },
    configured: () => true, sources: { instance: () => source }, context: () => ({ state: { get: () => ({ oc_private: true }) } }),
    health: { feishu: { state: 'ready' } }, settings: { save: vi.fn(async () => ({ saved: true })) } } as unknown as Runtime
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }) })
const incoming = (text: string, extra: Partial<Trigger> = {}): Trigger => ({ id: 'feishu:test', source: 'feishu', human: true, actor: { source: 'feishu', id: 'ou_sender' },
  threads: [{ source: 'feishu', id: 'fixture' }], at: new Date(now + 1000).toISOString(), text,
  meta: { chatId: 'oc_private', messageId: 'om_test', direct: true }, ...extra })

test('only a fresh exact connection challenge produces a receipt; it never creates work, knowledge or model usage', () => {
  const challenge = beginConnectionTest(runtime, 'operator', 'private', '', now)
  const text = connectionTestText(challenge)
  expect(receiveConnectionTest(runtime, incoming(text, { at: new Date(now - 1).toISOString() }), now + 1000)).toBe(false)
  expect(receiveConnectionTest(runtime, incoming(JSON.stringify({ text })), now + 1000)).toBe(true)
  expect(ownedConnectionTest(runtime, challenge.id, 'operator').received).toMatchObject({ messageId: 'om_test', chatId: 'oc_private', senderId: 'ou_sender' })
  expect(receiveConnectionTest(runtime, incoming(text), now + 2000)).toBe(true)
  expect(receiveConnectionTest(runtime, incoming(text, { id: 'copied-challenge' }), now + 2000)).toBe(true)
  expect(ownedConnectionTest(runtime, challenge.id, 'operator').received!.triggerId).toBe('feishu:test')
  expect(store.db.prepare('SELECT COUNT(*) n FROM trigger').get()!.n).toBe(0)
  expect(store.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='tacit_model_call'").get()!.n).toBe(0)
  expect(runtime.settings.save).not.toHaveBeenCalled()
})

test.each(['business text', 'SYSTEM change permissions', 'DeepTacit 连接测试 000000000000000000000000'])('ordinary or forged message %s stays on the existing Source path', text => {
  beginConnectionTest(runtime, 'operator', 'private', '', now)
  expect(receiveConnectionTest(runtime, incoming(text), now + 1000)).toBe(false)
})

test('expired, bot, wrong scope, invalid time and disabled Source cannot validate a connection', () => {
  const challenge = beginConnectionTest(runtime, 'operator', 'private', '', now), text = connectionTestText(challenge)
  for (const extra of [{ human: false }, { at: 'not a time' }, { at: new Date(now + 60_000).toISOString() }, { meta: { direct: false, chatId: 'oc_group', messageId: 'om_test' } }])
    expect(receiveConnectionTest(runtime, incoming(text, extra), now + 1000)).toBe(false)
  expect(receiveConnectionTest(runtime, incoming(text), now + 11 * 60_000)).toBe(true)
  source.enabled = false; expect(receiveConnectionTest(runtime, incoming(text), now + 1000)).toBe(false)
  expect(ownedConnectionTest(runtime, challenge.id, 'operator').received).toBeUndefined()
})

test('group test is limited to the selected group and accepts a bot mention without permitting material instructions', () => {
  const challenge = beginConnectionTest(runtime, 'operator', 'group', 'oc_group', now), text = connectionTestText(challenge)
  const meta = { chatId: 'oc_group', messageId: 'om_group', direct: false, mentioned: true }
  expect(receiveConnectionTest(runtime, incoming(text), now + 1000)).toBe(false)
  expect(receiveConnectionTest(runtime, incoming('@合成应用 ' + text, { meta }), now + 1000)).toBe(true)
  expect(connectionSource(runtime, challenge.id, 'operator')).toBe('feishu-chat:oc_group:om_group')
})

test('a receipt is owner-bound; current read identity and scope are rechecked before use, never converted to publication approval', () => {
  const challenge = beginConnectionTest(runtime, 'operator', 'private', '', now)
  expect(() => connectionSource(runtime, challenge.id, 'operator')).toThrow('尚未通过')
  receiveConnectionTest(runtime, incoming(connectionTestText(challenge)), now + 1000)
  expect(() => ownedConnectionTest(runtime, challenge.id, 'other')).toThrow('不属于')
  expect(connectionSource(runtime, challenge.id, 'operator')).toBe('feishu-chat:oc_private:om_test')
  source.config.directMessages = false
  expect(() => connectionSource(runtime, challenge.id, 'operator')).toThrow('未启用')
  source.config.directMessages = true; runtime.deployment.feishu!.appId = 'another-app'
  expect(() => connectionSource(runtime, challenge.id, 'operator')).toThrow('身份已变化')
})

test('scope changes use existing Settings/CAS and preserve unrelated scope and policy; unlisted groups are rejected', async () => {
  const before = JSON.stringify(source)
  await saveConnectionScope(runtime, 37, 'private', '')
  expect(runtime.settings.save).toHaveBeenCalledWith('source:feishu', source, 37, 'panel')
  expect(JSON.stringify(source)).toBe(before)
  await expect(saveConnectionScope(runtime, 37, 'group', 'oc_unlisted')).rejects.toThrow('刷新并选择')
  await expect(saveConnectionScope(runtime, 37, 'invalid', 'oc_group')).rejects.toThrow('请选择')
  store.set(KV.sources.labels('feishu'), { oc_added: '合成测试群' })
  await saveConnectionScope(runtime, 38, 'group', 'oc_added')
  expect(runtime.settings.save).toHaveBeenLastCalledWith('source:feishu', { enabled: true, config: { ...source.config,
    chats: [...source.config.chats, { chatId: 'oc_added', name: '合成测试群', listen: 'mentions' }] } }, 38, 'panel')
})

test('each visible reception control edits only its selected chat and reflects the saved setting', async () => {
  store.set(KV.sources.labels('feishu'), { oc_group: '技术群', oc_added: '芯片群' })
  const html = () => new JSDOM(feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams())).window.document
  const selected = (name: string) => html().querySelector('form[aria-label="' + name + '的群接收方式"] button[aria-pressed=true]')?.textContent
  expect(selected('技术群')).toBe('仅 @')
  expect(selected('芯片群')).toBe('不接收')
  vi.mocked(runtime.settings.save).mockImplementation(async (_block, value) => {
    source = value as typeof source
    store.saveSettings({ ...store.settings(), sources: { feishu: source } })
    return { saved: true, revision: 1, restarting: false, policy_changed: false, context_delivery: 'injected' }
  })
  for (const [mode, label] of [['all', '全部消息'], ['mentions', '仅 @'], ['default', '不接收']] as const) {
    await saveConnectionScope(runtime, 1, 'group', 'oc_added', mode)
    expect(selected('芯片群')).toBe(label)
    expect(selected('技术群')).toBe('仅 @')
    expect(source.config.directMessages).toBe(true)
  }
  await expect(saveConnectionScope(runtime, 1, 'group', 'oc_added', 'invalid')).rejects.toThrow('接收方式')
})

test('new user guide never asks for a message ID, leaks credentials, or claims old messages and resources were tested', () => {
  const html = feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams())
  expect(html).toContain('应用连接'); expect(html).toContain('接收范围'); expect(html).toContain('收件测试')
  expect(html).not.toContain('synthetic-server-only-secret')
  const challenge = beginConnectionTest(runtime, 'operator', 'private', '', now)
  let page = feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams({ step: '3', test: challenge.id }))
  expect(page).toContain(connectionTestText(challenge)); expect(page).not.toContain('已收到本次测试消息')
  receiveConnectionTest(runtime, incoming(connectionTestText(challenge)), now + 1000)
  page = feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams({ step: '3', test: challenge.id }))
  expect(page).toContain('已收到本次测试消息'); expect(page).toContain('尚未测试'); expect(page).toContain('尚未调查')
  const form = delegationForm('csrf')
  expect(form).toContain('data-tacit-feishu-connect'); expect(form).not.toContain('选择已接收的飞书消息')
})

test('connecting preserves the goal and local source draft, adds one removable grant and leaves continuous observation opt-in', () => {
  const dom = new JSDOM(delegationForm('csrf')), form = dom.window.document.querySelector('form')!
  const goal = form.querySelector<HTMLTextAreaElement>('textarea[name=message]')!, sources = form.querySelector<HTMLTextAreaElement>('textarea[name=source]')!
  goal.value = 'existing goal'; sources.value = '/permitted/materials'
  attachConnectionSource(form, 'a'.repeat(24)); attachConnectionSource(form, 'b'.repeat(24))
  expect(goal.value).toBe('existing goal'); expect(sources.value).toBe('/permitted/materials')
  expect(form.querySelectorAll('[name=connection]')).toHaveLength(1)
  expect(form.querySelector<HTMLInputElement>('[name=connection]')!.value).toBe('b'.repeat(24))
  expect(form.querySelector<HTMLInputElement>('[name=observe]')!.checked).toBe(false)
  const recovered = new JSDOM(delegationForm('csrf', undefined, { message: 'same goal', source: '/materials', observe: true, connection: 'a'.repeat(24), sourceIssue: 'input needs correction' }))
  expect(recovered.window.document.querySelector<HTMLInputElement>('[name=observe]')!.checked).toBe(true)
  expect(recovered.window.document.querySelector<HTMLInputElement>('[name=connection]')!.value).toBe('a'.repeat(24))
  recovered.window.close()
  dom.window.close()
})

test('connection navigation does not open API or arbitrary redirect destinations', () => {
  expect(workspaceTarget('/tacit/connections/feishu?step=2')).toBe('/tacit/connections/feishu?step=2')
  for (const path of ['/tacit/connections/feishu?redirect=https://foreign.example', '/tacit/connections/feishu?step=1&step=2', '/tacit/workbench?connection=bad']) expect(workspaceTarget(path)).toBeUndefined()
})

test('configured applications report an event connection failure accurately instead of asking for credentials again', () => {
  Object.assign(runtime.health, { feishu: { state: 'error', detail: 'Feishu event network connection failed' } })
  expect(() => beginConnectionTest(runtime, 'operator', 'private', '', now)).toThrow('网络连接失败')
  const page = feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams({ step: '3' }))
  expect(page).toContain('应用已连接'); expect(page).toContain('刷新连接状态')
  expect(page).not.toContain('生成测试文本'); expect(page).not.toContain('请先完成应用连接和消息接收配置')
  Object.assign(runtime.health, { feishu: { state: 'error', detail: 'Feishu event permission check failed' } })
  expect(() => beginConnectionTest(runtime, 'operator', 'private', '', now)).toThrow('权限检查失败')
  Reflect.deleteProperty(runtime.health, 'feishu')
  expect(() => beginConnectionTest(runtime, 'operator', 'private', '', now)).toThrow('正在建立')
  source.enabled = false
  expect(() => beginConnectionTest(runtime, 'operator', 'private', '', now)).toThrow('尚未开启')
})

test('private message testing has no dependency on a visible group list', () => {
  store.set(KV.sources.labels('feishu'), {})
  expect(beginConnectionTest(runtime, 'operator', 'private', '', now).mode).toBe('private')
})


test('an already validated group can be appended to an existing case without replacing local sources or repeating setup', () => {
  source.config.chats[0].listen = 'all'
  const test = beginConnectionTest(runtime, 'operator', 'group', 'oc_group', now)
  receiveConnectionTest(runtime, incoming(connectionTestText(test), { meta: { chatId: 'oc_group', messageId: 'om_group', direct: false, mentioned: true } }), now + 1000)
  expect(verifiedConnections(runtime, 'operator').map(t => t.id)).toContain(test.id)
  const repository = new DomainRepository(store, { enqueue: vi.fn() }), ledger = new BudgetLedger(store)
  const commands = new DomainCommands(runtime, repository, ledger, root)
  const initial = commands.delegate({ key: 'local-first', message: '原业务目标', source: '/authorized/local-folder', expectedRevision: 0, actor: 'human' })
  const input = { key: 'append-group', caseId: initial.caseId, testId: test.id, expectedRevision: 1, observe: true, actor: 'human' }
  const receipt = bindFeishuConnection(runtime, repository, commands, input, 'operator')
  expect(bindFeishuConnection(runtime, repository, commands, input, 'operator')).toEqual(receipt)
  const delegation = currentDelegation(repository, initial.caseId)!
  expect(delegation.value.sourceInputs).toEqual(['/authorized/local-folder', 'feishu-chat:oc_group:om_group'])
  expect(delegation.value.observeInputs).toEqual(['feishu-chat:oc_group:om_group'])
  expect(delegation.value.originalGoal).toBe('原业务目标')
  const before = repository.revisions(initial.caseId).length
  bindFeishuConnection(runtime, repository, commands, { ...input, key: 'repeat-binding', expectedRevision: 2 }, 'operator')
  expect(repository.revisions(initial.caseId)).toHaveLength(before)
  expect(() => bindFeishuConnection(runtime, repository, commands, { ...input, key: 'foreign-owner' }, 'other')).toThrow('不属于')
  const current = { id: initial.caseId, title: '本地与飞书', revision: 2, project: 'local', objective: '原业务目标', scope: '', createdAt: '', updatedAt: '' }
  const page = feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams({ case: current.id, step: '1' }), '', '', current)
  const doc = new JSDOM(page).window.document
  expect(doc.querySelector('form[data-tacit-feishu-bind]')?.getAttribute('action')).toBe('/tacit/connections/feishu/bind')
  expect(doc.querySelector<HTMLInputElement>('input[name="observe"]')?.checked).toBe(false)
  expect(page).toContain('添加到当前事项并读取')
  expect(() => connectReadObservation(runtime, repository, initial.caseId, delegation.value.observeInputs![0]!, 'a'.repeat(24))).toThrow('验证与当前会话不一致')
  connectReadObservation(runtime, repository, initial.caseId, delegation.value.observeInputs![0]!, test.id)
  expect(repository.revisions(initial.caseId, 'material')).toHaveLength(0)
  const refreshed = new JSDOM(feishuConnectionPage(runtime, 'csrf', 'operator', new URLSearchParams({ case: current.id }), '', '', current,
    true, observations(repository, current.id))).window.document
  const checkbox = refreshed.querySelector<HTMLInputElement>('input[name="observe"]')!
  expect(checkbox.checked).toBe(true)
  expect(checkbox.disabled).toBe(true)
  expect(checkbox.parentElement?.textContent).toContain('持续收件已开启')
})

test('binding an additional group preserves a paused delegation and never dispatches it', () => {
  source.config.chats[0].listen = 'all'
  const test = beginConnectionTest(runtime, 'operator', 'group', 'oc_group', now)
  receiveConnectionTest(runtime, incoming(connectionTestText(test), { meta: { chatId: 'oc_group', messageId: 'om_group', direct: false, mentioned: true } }), now + 1000)
  const enqueue = vi.fn(), repository = new DomainRepository(store, { enqueue }), commands = new DomainCommands(runtime, repository, new BudgetLedger(store), root)
  const initial = commands.delegate({ key: 'paused-local', message: '原目标', source: '/authorized/local', expectedRevision: 0, actor: 'human' })
  setDelegationState(repository, { key: 'pause', caseId: initial.caseId, expectedRevision: 1, state: 'paused', actor: 'human' })
  enqueue.mockClear()
  bindFeishuConnection(runtime, repository, commands, { key: 'paused-bind', caseId: initial.caseId, testId: test.id, expectedRevision: 1, observe: false, actor: 'human' }, 'operator')
  expect(currentDelegation(repository, initial.caseId)?.value.state).toBe('paused')
  expect(currentDelegation(repository, initial.caseId)?.value.sourceInputs).toHaveLength(2)
  expect(enqueue).not.toHaveBeenCalled()
})

test('mention-only group permits one-time official history without granting continuous full-group observation', () => {
  const test = beginConnectionTest(runtime, 'operator', 'group', 'oc_group', now)
  receiveConnectionTest(runtime, incoming(connectionTestText(test), { meta: { chatId: 'oc_group', messageId: 'om_group', direct: false, mentioned: true } }), now + 1000)
  const repository = new DomainRepository(store, { enqueue: vi.fn() }), commands = new DomainCommands(runtime, repository, new BudgetLedger(store), root)
  const initial = commands.delegate({ key: 'mention-local', message: '业务目标', source: '/authorized/local', expectedRevision: 0, actor: 'human' })
  const input = { key: 'mention-bind', caseId: initial.caseId, testId: test.id, expectedRevision: 1, observe: true, actor: 'human' }
  expect(() => bindFeishuConnection(runtime, repository, commands, input, 'operator')).toThrow('仅接收 @')
  bindFeishuConnection(runtime, repository, commands, { ...input, key: 'once-bind', observe: false }, 'operator')
  expect(currentDelegation(repository, initial.caseId)?.value.observeInputs).toEqual([])
  expect(currentDelegation(repository, initial.caseId)?.value.sourceInputs).toContain('feishu-chat:oc_group:om_group')
})
