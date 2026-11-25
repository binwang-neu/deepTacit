import { z } from 'zod'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { DomainCommands } from './commands.ts'
import { currentDelegation } from './delegation.ts'
/** Operator-owned onboarding checks on the existing Source. No model or execution loop. */
import { existsSync, readFileSync, statSync, rmSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { executable } from '../../deployment.ts'
import { readFeishuCredential, readFeishuNetwork, saveFeishuDirectRoute, credentialDirectory, managedFeishuCli, validateFeishuCredential, writeFeishuCredential } from '../../infra/feishu-credentials.ts'
import { applicationToken, boundedText } from '../execution/links.ts'
import { publicGet, LinkFailure } from '../execution/link-network.ts'
import type { LinkOptions } from '../execution/links.ts'
import { randomBytes } from 'node:crypto'
import { KV } from '../../kv.ts'
import type { Runtime } from '../../app/runtime.ts'
import type { Trigger } from '../../core/index.ts'
import { feishuKind } from '../../sources/feishu.ts'
import { serverLinkOptions } from './link-access.ts'
import { observationCapability, feishuReadCapability } from './observations.ts'
import { safeText } from '../data-policy.ts'

export interface FeishuConnectionTest {
  id: string; owner: string; appId: string; startedAt: string; expiresAt: string
  mode: 'private' | 'group'; chatId?: string
  received?: { triggerId: string; chatId: string; messageId: string; senderId: string; at: string; receivedAt: string }
}
// These are connection receipts, not business knowledge or a second authority state.
export const connectionTests = KV.feishu.connectionTest
const testText = (id: string) => 'DeepTacit 连接测试 ' + id
export const connectionTestText = (test: FeishuConnectionTest) => testText(test.id)
export function feishuConnectionStatus(runtime: Runtime) {
  const source = runtime.sources.instance('feishu')
  let bot
  try { bot = runtime.deployment?.feishu } catch { /* Setup may not yet have a deployment. */ }
  let reader: 'missing' | 'matching' | 'different' | 'invalid' = 'missing'
  try {
    const app = serverLinkOptions(runtime.machine.stateDir).options.app
    if (app) reader = bot?.appId === app.id ? 'matching' : 'different'
  } catch { reader = 'invalid' }
  const config = source?.config as { cli?: string; directMessages?: boolean; chats?: { chatId: string; name?: string; listen: string }[] } | undefined
  return { enabled: source?.enabled === true, configured: !!bot, name: safeText(bot?.name || 'DeepTacit'), reader,
    eventState: runtime.health.feishu?.state, eventDetail: runtime.health.feishu?.detail ?? '',
    eventReady: runtime.health.feishu?.state === 'ready', privateEnabled: config?.directMessages === true,
    cli: config?.cli ?? '', appId: bot?.appId ?? '', revision: runtime.store.blockRevision('source:feishu'), chats: config?.chats ?? [] }
}
/** User-facing action for the current Source health, not a second connection state. */
export function connectionReadinessIssue(state: ReturnType<typeof feishuConnectionStatus>): string {
  if (!state.configured) return '请先在第 1 步连接飞书应用'
  if (!state.enabled) return '消息接收尚未开启，请在第 2 步保存接收范围'
  if (state.eventReady) return ''
  const detail = state.eventDetail.toLowerCase()
  if (/local event bus startup|runtime socket|runtime directory/.test(detail)) return '应用已连接，但服务端消息接收程序未能启动。请管理员检查本地接收目录与程序；无需重新填写应用凭据'
  if (/credentials unsupported/.test(detail)) return '应用已连接，但消息接收程序不支持当前凭据方式，请管理员检查服务端接收程序'
  if (/permission/.test(detail)) return '应用已连接，但消息事件权限检查失败。请在飞书开放平台核对消息权限、长连接订阅与版本发布'
  if (/subscription/.test(detail)) return '应用已连接，但消息事件订阅不可用。请在飞书开放平台订阅 im.message.receive_v1，选择长连接并发布版本'
  if (/proxy|network/.test(detail)) return '应用已连接，但消息接收网络连接失败。请管理员检查服务端代理与网络；系统会自动重连'
  if (/authentication/.test(detail)) return '应用已连接，但消息接收认证失败。请在第 1 步检查官方认证或更新应用密钥'
  if (/conflict/.test(detail)) return '应用已连接，但消息接收进程冲突。请管理员检查同一应用的接收进程'
  if (state.eventState === 'error') return '应用已连接，但消息接收进程启动失败。系统正在自动重连；请刷新连接状态，持续失败时由管理员检查接收诊断'
  return '应用已连接，消息接收连接正在建立。请稍候刷新连接状态，无需重新填写凭据'
}
export function beginConnectionTest(runtime: Runtime, owner: string, mode: string, chatId = '', now = Date.now()) {
  const state = feishuConnectionStatus(runtime)
  const issue = connectionReadinessIssue(state)
  if (issue) throw new Error(issue)
  if (mode !== 'private' && mode !== 'group') throw new Error('请选择接收私聊或指定群')
  if (mode === 'private' ? !state.privateEnabled : !state.chats.some(chat => chat.chatId === chatId)) throw new Error('所选会话尚未配置接收')
  const test: FeishuConnectionTest = { id: randomBytes(12).toString('hex'), owner, appId: runtime.deployment.feishu!.appId,
    mode, ...(mode === 'group' ? { chatId } : {}), startedAt: new Date(now).toISOString(), expiresAt: new Date(now + 10 * 60_000).toISOString() }
  runtime.store.set(connectionTests(test.id), test)
  return test
}
/** Only the exact fresh challenge is consumed, before Engine/Eval; business messages retain their ordinary path. */
export function receiveConnectionTest(runtime: Runtime, trigger: Trigger, now = Date.now()): boolean {
  if (trigger.source !== 'feishu' || !trigger.human) return false
  let text = trigger.text.trim()
  try { const content = JSON.parse(text); if (typeof content.text === 'string') text = content.text.trim() } catch { /* Plain text. */ }
  const mention = '@' + (runtime.deployment?.feishu?.name ?? '') + ' '
  if (trigger.meta.mentioned === true && text.startsWith(mention)) text = text.slice(mention.length).trim()
  const match = /^DeepTacit 连接测试 ([a-f0-9]{24})$/.exec(text)
  if (!match) return false
  const test = runtime.store.get(connectionTests(match[1]!))
  if (!test || test.appId !== runtime.deployment?.feishu?.appId) return false
  if (test.mode === 'private' ? trigger.meta.direct !== true : trigger.meta.direct === true || trigger.meta.chatId !== test.chatId) return false
  // Expired/repeated diagnostic text is still a diagnostic, never a paid business request.
  if (test.received) return test.received.chatId === trigger.meta.chatId
  if (now > Date.parse(test.expiresAt)) return true
  const at = Date.parse(trigger.at)
  if (!Number.isFinite(at) || at < Date.parse(test.startedAt) || at > now + 30_000) return false
  const config = runtime.sources.instance('feishu')
  if (!config?.enabled || !feishuKind.scope!(trigger, config.config as never).listened) return false
  const { chatId, messageId } = trigger.meta
  if (typeof chatId !== 'string' || !/^oc_[A-Za-z0-9]+$/.test(chatId) || typeof messageId !== 'string' || !/^om_[A-Za-z0-9]+$/.test(messageId)) return false
  runtime.store.set(connectionTests(test.id), { ...test, received: { triggerId: trigger.id, chatId, messageId, senderId: trigger.actor.id,
    at: trigger.at, receivedAt: new Date(now).toISOString() } })
  return true
}
export function ownedConnectionTest(runtime: Runtime, id: string, owner: string) {
  const test = /^[a-f0-9]{24}$/.test(id) ? runtime.store.get(connectionTests(id)) : undefined
  if (!test || test.owner !== owner) throw new Error('连接测试不存在或不属于当前操作员')
  return test
}
export function connectionSource(runtime: Runtime, id: string, owner: string) {
  const test = ownedConnectionTest(runtime, id, owner)
  if (!test.received || test.appId !== runtime.deployment?.feishu?.appId) throw new Error('连接尚未通过收件测试，或应用身份已变化')
  const capability = feishuReadCapability(runtime, test.received.chatId)
  if (!capability.ready) throw new Error(capability.reason)
  return 'feishu-chat:' + test.received.chatId + ':' + test.received.messageId
}
/** Scope edits go through Settings/CAS. CLI changes stay in the established administrator setup. */
export async function saveConnectionScope(runtime: Runtime, revision: number, mode: string, chatId: string, listen?: string) {
  if (listen !== undefined && (mode !== 'group' || !['default', 'all', 'mentions'].includes(listen))) throw new Error('请选择有效的群接收方式')
  if (mode !== 'private' && mode !== 'group') throw new Error('请选择接收私聊或指定群')
  if (!runtime.configured() || !runtime.deployment.feishu) throw new Error('请先由管理员完成应用连接配置')
  const source = runtime.store.settings().sources.feishu
  if (!source) throw new Error('尚未安装飞书信息源')
  const config = source.config as { directMessages?: boolean; chats?: { chatId: string; name?: string; listen: string }[] }
  const groups = runtime.store.get(KV.sources.labels('feishu')) ?? {}
  const chats = config.chats ?? []
  const existing = chats.find(chat => chat.chatId === chatId)
  if (mode === 'group' && (!/^oc_[A-Za-z0-9]+$/.test(chatId) || !groups[chatId] && !(listen && existing))) throw new Error('请刷新并选择机器人已加入的群')
  let next = config
  if (mode === 'private') next = { ...config, directMessages: true }
  else if (listen === 'default') next = { ...config, chats: chats.filter(chat => chat.chatId !== chatId) }
  else if (!existing) next = { ...config, chats: [...chats, { chatId, name: groups[chatId], listen: listen ?? 'mentions' }] }
  else if (listen) next = { ...config, chats: chats.map(chat => chat.chatId === chatId ? { ...chat, listen } : chat) }
  return runtime.settings.save('source:feishu', { enabled: listen === undefined || source.enabled, config: next }, revision, 'panel')
}

/** Fixed official endpoint, bounded response, public/pinned transport. No model receives credentials. */
export async function checkFeishuApplication(options: LinkOptions, signal: AbortSignal) {
  const token = await applicationToken('open.feishu.cn', options, signal)
  const response = await publicGet('https://open.feishu.cn/open-apis/bot/v3/info', signal, options,
    url => url.hostname === 'open.feishu.cn' && url.pathname === '/open-apis/bot/v3/info', { Authorization: 'Bearer ' + token })
  if (!response.ok) { await response.body?.cancel(); throw new LinkFailure('authorization', 'bot_info_http_' + response.status, false, 'authorization') }
  let info
  try { info = JSON.parse(await boundedText(response, signal, 16000)) } catch { throw new Error('官方应用响应无法解析，请稍后重试') }
  if (info.code !== 0 || !/^ou_[A-Za-z0-9]+$/.test(info.bot?.open_id ?? '')) throw new Error('无法读取机器人身份，请在飞书开放平台启用机器人并发布应用')
  return { name: safeText(String(info.bot.app_name || 'DeepTacit')), botId: info.bot.open_id as string }
}
/** Accept only a host-installed executable. Never execute shell supplied in the form. */
export function findFeishuExecutable(runtime: Runtime, supplied = '') {
  const config = runtime.store.settings().sources.feishu?.config as { cli?: string; credentialRef?: string } | undefined
  const candidates: string[] = []
  if (supplied) candidates.push(supplied)
  else {
    if (config?.credentialRef) {
      try { candidates.push(JSON.parse(readFileSync(join(credentialDirectory(runtime.machine.stateDir, config.credentialRef), 'installation.json'), 'utf8')).executable) } catch { /* Try PATH. */ }
    } else if (config?.cli) {
      // Legacy administrator wrapper: inspect an absolute exec path, never evaluate the script.
      try {
        if (statSync(config.cli).size < 8192) {
          const text = readFileSync(config.cli, 'utf8'), match = /^exec ["']?(\/[^"'\n]+?)["']? "\$@"\s*$/m.exec(text)
          if (match) candidates.push(match[1]!)
        }
      } catch { /* Try PATH. */ }
    }
    for (const directory of (process.env.PATH ?? '').split(delimiter)) if (isAbsolute(directory)) candidates.push(join(directory, 'lark-cli'))
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !isAbsolute(candidate) || !existsSync(candidate)) continue
    try { return executable(candidate, process.env.PATH ?? '') } catch { /* Not executable. */ }
  }
  throw new Error('服务端尚未找到官方 lark-cli。请管理员安装后重试，或在高级选项中填写已安装程序的绝对路径')
}
const savingApplications = new WeakSet<Runtime>()
export async function saveFeishuApplication(runtime: Runtime, revision: number, id: string, secret: string, cli = '') {
  if (savingApplications.has(runtime)) throw new Error('应用连接正在检查，请等待本次完成')
  savingApplications.add(runtime)
  try {
    const app = validateFeishuCredential({ id: id.trim(), secret: secret.trim() })
    if (revision !== runtime.store.blockRevision('source:feishu')) throw new Error('设置已变化，请刷新后重新连接')
    runtime.assertRestartSafe()
    const official = findFeishuExecutable(runtime, cli.trim())
    const { proxy } = serverLinkOptions(runtime.machine.stateDir, process.env, '.env', 'network-only').options
    await checkFeishuApplication({ profile: '', proxy, app }, AbortSignal.any([runtime.lifetime, AbortSignal.timeout(45000)]))
    runtime.assertRestartSafe()
    if (revision !== runtime.store.blockRevision('source:feishu')) throw new Error('检查期间设置已变化，请刷新后重新连接')
    const source = runtime.store.settings().sources.feishu ?? runtime.sources.instance('feishu')
    if (!source) throw new Error('尚未安装飞书信息源')
    const ref = writeFeishuCredential(runtime.machine.stateDir, app, official, { proxy })
    // A new application must not inherit listening grants from another application's chats.
    let previousApp
    try { previousApp = runtime.deployment?.feishu?.appId } catch { /* First setup. */ }
    const sameApp = previousApp === app.id
    const config = { ...source.config, cli: managedFeishuCli(runtime.machine.stateDir, ref), credentialRef: ref,
      ...sameApp ? {} : { directMessages: false, chats: [], otherChats: 'none' } }
    try { return await runtime.settings.save('source:feishu', { enabled: true, config }, revision, 'panel') }
    catch {
      if (runtime.store.settings().sources.feishu?.config.credentialRef !== ref) rmSync(credentialDirectory(runtime.machine.stateDir, ref), { recursive: true })
      throw new Error('应用检查或保存未完成，原连接保持不变。请检查服务端 CLI、运行中的任务及最新设置后重试')
    }
  } finally { savingApplications.delete(runtime) }
}
export function connectionSetupError(error: unknown) {
  if (error instanceof LinkFailure) return ({ dns: '无法解析飞书官方服务，请检查服务端 DNS 或代理', proxy: '无法通过服务端代理连接飞书，请检查代理配置', connect: '无法连接飞书官方服务，请稍后重试', authorization: '飞书未接受此应用凭据或机器人权限，请核对 App ID、App Secret 和应用发布状态' } as Record<string, string>)[error.stage] ?? '飞书连接检查失败，请核对服务端网络与应用配置'
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return '连接检查超时或已取消，原连接保持不变，请稍后重试'
  const message = error instanceof Error ? error.message : ''
  return /^(请填写有效|设置已变化|检查期间设置已变化|当前任务仍在运行|仍有模型请求在途|应用连接正在检查|服务端尚未找到官方|尚未安装飞书|无法读取机器人身份|官方应用响应无法解析|应用检查或保存未完成|请确认更新)/.test(message) ? message : '应用连接未完成，原连接保持不变。请核对服务端网络与私有凭据配置后重试'
}

/** Successful connection receipts remain reusable; a challenge expiry only limits receiving the test. */
export function verifiedConnections(runtime: Runtime, owner: string) {
  const tests = runtime.store.db.prepare("SELECT value FROM kv WHERE key LIKE ?").all(connectionTests.prefix + '%')
    .map(row => JSON.parse(String(row.value)) as FeishuConnectionTest)
    .filter(test => test.owner === owner && test.received && test.appId === runtime.deployment?.feishu?.appId)
    .sort((a, b) => b.received!.receivedAt.localeCompare(a.received!.receivedAt))
  return [...new Map(tests.slice().reverse().map(test => [test.received!.chatId, test])).values()]
    .filter(test => { try { connectionSource(runtime, test.id, owner); return true } catch { return false } })
}
export function bindFeishuConnection(runtime: Runtime, repository: DomainRepository, commands: DomainCommands, raw: unknown, owner: string) {
  const input = z.object({ key: z.string().min(1).max(200), caseId: z.string().min(1).max(200), testId: z.string().regex(/^[a-f0-9]{24}$/),
    expectedRevision: z.number().int().positive(), observe: z.boolean(), actor: z.string().min(1).max(200) }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'bind-feishu:' + input.key, { ...input, owner }, () => {
    const source = connectionSource(runtime, input.testId, owner)
    if (input.observe) {
      const test = ownedConnectionTest(runtime, input.testId, owner), capability = observationCapability(runtime, test.received!.chatId)
      if (!capability.ready) throw new Error(capability.reason)
    }
    const prior = currentDelegation(repository, input.caseId)
    if (!prior) throw new Error('当前事项没有可追加来源的业务委托。')
    if (prior.value.sourceInputs.includes(source) && (!input.observe || prior.value.observeInputs?.includes(source))) return prior.revision
    const result = commands.delegate({ key: 'bind-source-' + input.key, caseId: input.caseId, expectedRevision: input.expectedRevision,
      message: '继续', source, observe: input.observe, actor: input.actor }, { preservePause: true })
    return repository.write({ key: 'bound-feishu-receipt:' + input.key, caseId: input.caseId, objectId: 'source-bound-' + domainDigest(input.key), kind: 'delegation_message', expectedRevision: 0,
      inputSnapshot: result.id, actor: input.actor, origin: 'user', value: { schema: 'deeptacit.delegation-message.v1', role: 'assistant', action: 'source_bound',
        source, testId: input.testId, text: '已将通过收件验证的飞书会话加入本事项信息源，原本地目录和已有成果保留。将按官方实际可访问范围取得历史与转发原件；测试文本不作为业务依据。'
          + (input.observe ? '已授权持续接收该会话后续消息。' : '本次为一次性读取。') + (prior.value.state === 'paused' ? '原暂停状态保留，未恢复处理。' : '后续沿现有委托推进。') } })
  })
}

/** Explicit same-application route repair, available inside DT even while a matter is stopped. */
export async function repairFeishuDirectConnection(runtime: Runtime) {
  const source = runtime.store.settings().sources.feishu
  const ref = source?.config.credentialRef
  if (!source?.enabled || typeof ref !== 'string') throw new Error('请先配置并启用飞书应用')
  const revision = runtime.store.blockRevision('source:feishu'), prior = readFeishuNetwork(runtime.machine.stateDir, ref)
  const app = readFeishuCredential(runtime.machine.stateDir, ref)
  await checkFeishuApplication({ profile: '', app, proxy: false }, AbortSignal.any([runtime.lifetime, AbortSignal.timeout(45000)]))
  if (revision !== runtime.store.blockRevision('source:feishu') || runtime.store.settings().sources.feishu?.config.credentialRef !== ref) throw new Error('应用配置已变化，未切换连接')
  saveFeishuDirectRoute(runtime.machine.stateDir, ref, prior.digest)
  const context = runtime.context(feishuKind)
  if (!await context.recoverFeishu?.()) await context.recoverFeishu?.()
  return { verified: true, route: 'direct', taskResumed: false }
}
