import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Store } from '../src/app/store.ts'
import type { Runtime } from '../src/app/runtime.ts'
import { readFeishuNetwork, saveFeishuDirectRoute, credentialDirectory, managedFeishuCli, readFeishuCredential, writeFeishuCredential } from '../src/infra/feishu-credentials.ts'
import { managedFeishuEnvironment, feishuRuntimeProfile } from '../src/infra/feishu-cli.ts'
import { resolveFeishuBot } from '../src/deployment.ts'
import { testMachine } from './fixtures/deployment.ts'
import { serverLinkOptions, serverFeishuOptions } from '../src/tacit/domain/link-access.ts'
import { repairFeishuDirectConnection, checkFeishuApplication, connectionSetupError, saveFeishuApplication } from '../src/tacit/domain/feishu-connection.ts'
import { feishuConnectionPage } from '../src/tacit/domain/feishu-connection-view.ts'
import * as network from '../src/tacit/execution/link-network.ts'
import { LinkFailure } from '../src/tacit/execution/link-network.ts'

let root: string, store: Store, cli: string
const runtimeProfiles = new Set<string>()
const synthetic = { id: 'cli_syntheticNew', secret: 'synthetic-private-secret' }
const exec = promisify(execFile)
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'feishu-application-')); store = new Store(join(root, 'orchestrator.sqlite'))
  cli = join(root, 'lark-cli')
  writeFileSync(cli, '#!/bin/sh\nprintf \'{"code":0,"bot":{"open_id":"ou_synthetic","app_name":"Synthetic Bot"}}\\n\'\n', { mode: 0o700 })
  store.saveSettings({ ...store.settings(), sources: { feishu: { enabled: false, config: { cli: '', directMessages: false, chats: [], otherChats: 'none' } } } })
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); for (const profile of runtimeProfiles) rmSync(profile, { recursive: true, force: true }); runtimeProfiles.clear(); vi.restoreAllMocks() })

function runtime(): Runtime {
  return { store, machine: { stateDir: root }, deployment: {}, health: {}, lifetime: new AbortController().signal,
    sources: { instance: () => store.settings().sources.feishu }, assertRestartSafe: vi.fn(), settings: { save: vi.fn(async () => ({ saved: true })) } } as unknown as Runtime
}

test('private credential reference is the only durable setting; reader and managed CLI use the same application', async () => {
  const ref = writeFeishuCredential(root, synthetic, cli), wrapper = managedFeishuCli(root, ref)
  const source = { enabled: true, config: { cli: wrapper, credentialRef: ref } }
  store.saveSettings({ ...store.settings(), sources: { feishu: source } })
  expect(JSON.stringify(store.settings())).not.toContain(synthetic.secret)
  expect(readFeishuCredential(root, ref)).toEqual(synthetic)
  expect(lstatSync(join(credentialDirectory(root, ref), 'application.json')).mode & 0o077).toBe(0)
  expect(readFileSync(wrapper, 'utf8')).not.toContain(synthetic.secret)
  const read = serverLinkOptions(root, { FEISHU_APP_ID: 'cli_old', FEISHU_APP_SECRET: 'old-secret', TACIT_FEISHU_TOKEN: 'old-token' }, join(root, 'no-env'))
  expect(read.options.app).toEqual(synthetic); expect(read.options.token).toBeUndefined()
  const probe = vi.fn(async (_args: string[]) => JSON.stringify({code:0,bot:{open_id:'ou_synthetic',app_name:'Synthetic Bot'}}))
  expect(await resolveFeishuBot(testMachine({ stateDir: root }), source.config, probe)).toMatchObject({ appId: synthetic.id, botId: 'ou_synthetic', brand: 'feishu' })
  expect(probe.mock.calls).toHaveLength(1)
  expect(JSON.stringify(probe.mock.calls)).not.toContain(synthetic.secret)
  await expect(resolveFeishuBot(testMachine({ stateDir: root }), { ...source.config, cli }, probe)).rejects.toThrow('mismatch')
})

test('host runner discards inherited user tokens and profiles and passes the secret only via environment', async () => {
  const ref = writeFeishuCredential(root, synthetic, cli, { proxy: 'http://127.0.0.1:9911' })
  vi.stubEnv('LARKSUITE_CLI_USER_ACCESS_TOKEN', 'forbidden')
  vi.stubEnv('LARKSUITE_CLI_TENANT_ACCESS_TOKEN', 'wrong-app')
  vi.stubEnv('LARKSUITE_CLI_PROFILE', 'user')
  try {
    const env = await managedFeishuEnvironment(root, ref, new AbortController().signal, {
      proxy: false, addresses: async () => ['8.8.8.8'], transport: async () => new Response(JSON.stringify({code:0,tenant_access_token:'synthetic-correct-token',expire:7200})) })
    expect(env.LARKSUITE_CLI_TENANT_ACCESS_TOKEN).toBe('synthetic-correct-token')
    runtimeProfiles.add(env.LARKSUITE_CLI_CONFIG_DIR!)
    expect(Buffer.byteLength(join(env.LARKSUITE_CLI_CONFIG_DIR!, 'events', synthetic.id, 'bus.sock'))).toBeLessThan(104)
    expect(env.LARKSUITE_CLI_APP_ID).toBe(synthetic.id); expect(env.LARKSUITE_CLI_APP_SECRET).toBe(synthetic.secret)
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:9911'); expect(env.LARKSUITE_CLI_PROXY_ENABLE).toBe('true')
    expect(env.LARKSUITE_CLI_STRICT_MODE).toBe('bot'); expect(env.LARKSUITE_CLI_USER_ACCESS_TOKEN).toBeUndefined(); expect(env.LARKSUITE_CLI_PROFILE).toBeUndefined()
    expect(readFileSync(managedFeishuCli(root,ref),'utf8')).not.toContain('synthetic-correct-token')
  } finally { vi.unstubAllEnvs() }
})

test('event runtime profiles fit Unix socket limits, isolate state and identity, and reject unsafe directories', () => {
  const ref = '1'.repeat(24), other = '2'.repeat(24)
  const profile = feishuRuntimeProfile(join(root, 'a'.repeat(180)), ref, synthetic.id)
  runtimeProfiles.add(profile)
  const next = feishuRuntimeProfile(root, other, synthetic.id); runtimeProfiles.add(next)
  expect(profile).not.toBe(next)
  expect(feishuRuntimeProfile(join(root, 'a'.repeat(180)), ref, synthetic.id)).toBe(profile)
  expect(lstatSync(profile).mode & 0o077).toBe(0)
  expect(Buffer.byteLength(join(profile, 'events', synthetic.id, 'bus.sock'))).toBeLessThan(104)
  chmodSync(next, 0o755)
  expect(() => feishuRuntimeProfile(root, other, synthetic.id)).toThrow('Private Feishu')
  chmodSync(next, 0o700); rmSync(next, { recursive: true }); symlinkSync(root, next)
  expect(() => feishuRuntimeProfile(root, other, synthetic.id)).toThrow('Private Feishu')
  expect(() => feishuRuntimeProfile(root, ref, synthetic.id, join(root, 'a'.repeat(180)))).toThrow('too long')
})

test('unsafe files, symlink directories, broad permissions and arbitrary references fail closed', () => {
  const ref = writeFeishuCredential(root, synthetic, cli), file = join(credentialDirectory(root, ref), 'application.json')
  chmodSync(file, 0o644); expect(() => readFeishuCredential(root, ref)).toThrow('0600'); chmodSync(file, 0o600)
  rmSync(file); const target = join(root, 'external'); writeFileSync(target, JSON.stringify(synthetic), { mode: 0o600 }); symlinkSync(target, file)
  expect(() => readFeishuCredential(root, ref)).toThrow('0600')
  expect(() => readFeishuCredential(root, '../external')).toThrow('引用无效')
  chmodSync(join(root, 'credentials'), 0o755); expect(() => writeFeishuCredential(root, synthetic, cli)).toThrow('0700')
})

test('official check validates authentication and bot identity, without treating resource permissions as tested', async () => {
  const transport = vi.fn(async (url: any) => new Response(JSON.stringify(String(url).includes('tenant_access_token')
    ? { code: 0, tenant_access_token: 'synthetic-token', expire: 7200 }
    : { code: 0, bot: { open_id: 'ou_synthetic', app_name: 'Synthetic Bot' } })))
  expect(await checkFeishuApplication({ profile: '', app: { ...synthetic, id: 'cli_distinctCheck' }, proxy: false, addresses: async () => ['8.8.8.8'], transport }, new AbortController().signal))
    .toEqual({ name: 'Synthetic Bot', botId: 'ou_synthetic' })
  expect(transport).toHaveBeenCalledTimes(2)
  expect(connectionSetupError(new LinkFailure('authorization', 'official_application_auth_rejected'))).toContain('核对 App ID')
  expect(connectionSetupError(new LinkFailure('dns', 'dns_non_public'))).toContain('DNS')
  expect(connectionSetupError(new LinkFailure('proxy', 'proxy_connect_failed'))).toContain('代理')
})

test('a new user can enter credentials directly; connected users see scope and test first; no secret is echoed', () => {
  let html = feishuConnectionPage(runtime(), 'csrf', 'operator', new URLSearchParams())
  expect(html).toContain('name="appId"'); expect(html).toContain('name="appSecret" type="password"'); expect(html).toContain('检查并保存应用')
  expect(html).not.toContain('在服务端私有'); expect(html).not.toContain('创建专用命令脚本')
  const connected = runtime(); connected.deployment.feishu = { appId: synthetic.id, name: 'Synthetic', botId: 'ou_synthetic', cli, brand: 'feishu' }
  html = feishuConnectionPage(connected, 'csrf', 'operator', new URLSearchParams())
  expect(html.indexOf('设置接收范围')).toBeLessThan(html.indexOf('更换应用或更新密钥'))
  expect(html).not.toContain(synthetic.secret); expect(html).toContain('name="replace"')
})

test('stale revisions, invalid credentials and in-flight work are rejected before access or mutation', async () => {
  const host = runtime(), revision = store.blockRevision('source:feishu'), before = JSON.stringify(store.settings())
  await expect(saveFeishuApplication(host, revision - 1, synthetic.id, synthetic.secret, cli)).rejects.toThrow('设置已变化')
  await expect(saveFeishuApplication(host, revision, 'bad', synthetic.secret, cli)).rejects.toThrow('有效的 App ID')
  vi.mocked(host.assertRestartSafe).mockImplementation(() => { throw new Error('still running') })
  await expect(saveFeishuApplication(host, revision, synthetic.id, synthetic.secret, cli)).rejects.toThrow('still running')
  expect(host.settings.save).not.toHaveBeenCalled(); expect(JSON.stringify(store.settings())).toBe(before)
})


test('application save uses Settings/CAS without carrying the secret, preserves same-app grants and isolates a different app', async () => {
  vi.spyOn(network, 'feishuAuthPost').mockImplementation(async () => new Response(JSON.stringify({ code: 0, tenant_access_token: 'synthetic-app-save-token', expire: 7200 })))
  vi.spyOn(network, 'publicGet').mockImplementation(async () => new Response(JSON.stringify({ code: 0, bot: { open_id: 'ou_synthetic', app_name: 'Synthetic Bot' } })))
  const host = runtime(), revision = store.blockRevision('source:feishu')
  const before = JSON.stringify(store.settings())
  await saveFeishuApplication(host, revision, 'cli_newApplication', synthetic.secret, cli)
  const args = vi.mocked(host.settings.save).mock.calls[0]!
  expect(args[0]).toBe('source:feishu'); expect(args[2]).toBe(revision); expect(args[3]).toBe('panel')
  expect(JSON.stringify(args)).not.toContain(synthetic.secret)
  const saved = args[1] as { config: { credentialRef: string; cli: string; directMessages: boolean; chats: any[]; otherChats: string } }
  expect(saved.config).toMatchObject({ directMessages: false, chats: [], otherChats: 'none' })
  expect(readFeishuCredential(root, saved.config.credentialRef)).toEqual({ id: 'cli_newApplication', secret: synthetic.secret })
  expect(JSON.stringify(store.settings())).toBe(before) // only the real Settings owner commits authority
  expect(host.assertRestartSafe).toHaveBeenCalledTimes(2)
})

test('concurrent credential submissions and a CAS change during official authentication never overwrite the old connection', async () => {
  let finish!: () => void
  vi.spyOn(network, 'feishuAuthPost').mockImplementation(async () => {
    await new Promise<void>(resolve => { finish = resolve })
    return new Response(JSON.stringify({ code: 0, tenant_access_token: 'synthetic-concurrent-token', expire: 7200 }))
  })
  vi.spyOn(network, 'publicGet').mockImplementation(async () => new Response(JSON.stringify({ code: 0, bot: { open_id: 'ou_synthetic' } })))
  const host = runtime(), revision = store.blockRevision('source:feishu')
  const pending = saveFeishuApplication(host, revision, 'cli_concurrent', synthetic.secret, cli)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  await expect(saveFeishuApplication(host, revision, 'cli_concurrent', synthetic.secret, cli)).rejects.toThrow('正在检查')
  store.saveSettings({ ...store.settings(), sources: { feishu: { enabled: true, config: { cli: 'changed-elsewhere' } } } },
    { source: 'panel', block: 'source:feishu', policyVersion: 'synthetic', policyChanged: false, notified: [] })
  finish(); await expect(pending).rejects.toThrow('设置已变化')
  expect(host.settings.save).not.toHaveBeenCalled(); expect(store.settings().sources.feishu!.config.cli).toBe('changed-elsewhere')
})

test('official rejection preserves the current connection and never discloses the rejected secret', async () => {
  vi.spyOn(network, 'feishuAuthPost').mockImplementation(async () => new Response(JSON.stringify({ code: 10014, msg: 'untrusted upstream text ' + synthetic.secret })))
  const host = runtime(), before = JSON.stringify(store.settings())
  let caught: unknown
  try { await saveFeishuApplication(host, store.blockRevision('source:feishu'), 'cli_rejected', synthetic.secret, cli) } catch (error) { caught = error }
  expect(connectionSetupError(caught)).toContain('未接受'); expect(connectionSetupError(caught)).not.toContain(synthetic.secret)
  expect(JSON.stringify(store.settings())).toBe(before); expect(host.settings.save).not.toHaveBeenCalled()
})


test('first-time setup uses installed Source defaults without requiring a pre-existing settings block', async () => {
  vi.spyOn(network, 'feishuAuthPost').mockImplementation(async () => new Response(JSON.stringify({ code: 0, tenant_access_token: 'synthetic-first-token', expire: 7200 })))
  vi.spyOn(network, 'publicGet').mockImplementation(async () => new Response(JSON.stringify({ code: 0, bot: { open_id: 'ou_synthetic' } })))
  const host = runtime()
  store.saveSettings({ ...store.settings(), sources: {} })
  host.sources.instance = (() => ({ enabled: false, config: { cli: '', directMessages: false, otherChats: 'none', chats: [] } })) as never
  await saveFeishuApplication(host, store.blockRevision('source:feishu'), 'cli_firstSetup', synthetic.secret, cli)
  expect(host.settings.save).toHaveBeenCalledWith('source:feishu', expect.objectContaining({ enabled: true }), store.blockRevision('source:feishu'), 'panel')
})

test('network-only setup can recover from a broken old token reference without using the old identity', () => {
  const options = serverLinkOptions(root, { FEISHU_APP_ID: 'broken', TACIT_FEISHU_TOKEN_FILE: join(root,'missing-token'), TACIT_LINK_PROXY: 'direct' }, join(root,'no-env'), 'network-only').options
  expect(options.app).toBeUndefined(); expect(options.token).toBeUndefined(); expect(options.proxy).toBe(false)
})


test('explicit connection repair verifies the same bot before changing only its route, keeps private backup and does not resume work', async () => {
  const ref = writeFeishuCredential(root, synthetic, cli, { proxy: 'http://127.0.0.1:9911' })
  store.saveSettings({ ...store.settings(), sources: { feishu: { enabled: true, config: { credentialRef: ref, cli: managedFeishuCli(root,ref), directMessages: true, chats: [] } } } })
  const before = JSON.stringify(store.settings()), previous = readFeishuNetwork(root,ref)
  const host = runtime(), recover = vi.fn(async()=>true)
  host.context = (()=>({ recoverFeishu: recover })) as any
  vi.spyOn(network,'feishuAuthPost').mockImplementation(async()=>new Response(JSON.stringify({code:0,tenant_access_token:'synthetic-route-repair',expire:7200})))
  vi.spyOn(network,'publicGet').mockImplementation(async()=>new Response(JSON.stringify({code:0,bot:{open_id:'ou_synthetic',app_name:'Synthetic Bot'}})))
  expect(await repairFeishuDirectConnection(host)).toMatchObject({verified:true,route:'direct',taskResumed:false})
  expect(readFeishuNetwork(root,ref).proxy).toBe(false)
  expect(JSON.parse(readFileSync(join(credentialDirectory(root,ref),'network-'+previous.digest+'.json'),'utf8')).proxy).toBe('http://127.0.0.1:9911')
  expect(serverFeishuOptions(root).options.proxy).toBe(false)
  expect(JSON.stringify(store.settings())).toBe(before)
  expect(readFeishuCredential(root,ref)).toEqual(synthetic)
  expect(recover).toHaveBeenCalledTimes(1)
  expect(()=>saveFeishuDirectRoute(root,ref,previous.digest)).toThrow(/已变化/)
})

test('failed official identity verification does not change network route',async()=>{
 const ref=writeFeishuCredential(root,synthetic,cli,{proxy:'http://127.0.0.1:9912'})
 store.saveSettings({...store.settings(),sources:{feishu:{enabled:true,config:{credentialRef:ref,cli:managedFeishuCli(root,ref)}}}})
 const before=readFeishuNetwork(root,ref)
 vi.spyOn(network,'publicGet').mockRejectedValue(new LinkFailure('authorization','rejected'))
 vi.spyOn(network,'feishuAuthPost').mockImplementation(async()=>new Response(JSON.stringify({code:0,tenant_access_token:'synthetic-route-rejected',expire:7200})))
 await expect(repairFeishuDirectConnection(runtime())).rejects.toMatchObject({stage:'authorization'})
 expect(readFeishuNetwork(root,ref)).toEqual(before)
})
