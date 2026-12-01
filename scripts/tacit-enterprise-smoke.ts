/** Install the three pilot packages into a fresh Harness profile and exercise the authenticated Chrome workbench. */
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify, parseArgs } from 'node:util'
import { chromium, type BrowserContext, type Page } from 'playwright-core'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { callEnterprise } from '../src/enterprise/client.ts'
import { Config, ReadResult } from '../src/enterprise/contracts.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { saveEnterpriseRecord } from '../src/tacit/domain/enterprise-evidence.ts'
import { enterpriseGrants } from '../src/tacit/domain/enterprise-grants.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { platformLink } from '../src/tacit/platform-navigation.ts'

const { values } = parseArgs({ options: { packages: { type: 'string' }, output: { type: 'string' }, browser: { type: 'string' } } })
const packages = resolve(values.packages ?? '.artifacts/enterprise-pilot')
const output = resolve(values.output ?? '.artifacts/enterprise-smoke-' + new Date().toISOString().replace(/[:.]/g, '-'))
const artifacts = ['deeptacit-0.3.6', 'deeptacit-enterprise-oa-0.1.0', 'deeptacit-enterprise-erp-0.1.0'].map(file => join(packages, file + '.tgz'))
assert(artifacts.every(existsSync), 'Build the enterprise pilot packages first')
assert(!existsSync(output), 'Smoke output must be a fresh directory')
const inputRoot = join(output, 'synthetic'), home = join(output, 'harness'), profile = 'dt-enterprise-smoke'
mkdirSync(inputRoot, { recursive: true, mode: 0o700 })
const profileRoot = join(home, 'profiles', profile)
const stateDir = join(home, 'plugins', 'deeptacit'), binary = join(dirname(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
const env = { ...process.env, DSH_HOME: home, DEEPSEEK_API_KEY: 'isolated-placeholder', DT_ENTERPRISE_SMOKE_KEY: 'isolated-placeholder' }
const cli = async (args: string[]) => {
  await promisify(execFile)(process.execPath, [binary, ...args], { env, timeout: 120_000, maxBuffer: 4_000_000 })
}
const profilePlugin = (action: 'add' | 'remove', value: string) => cli(['plugin', '--profile', profile, action, value])
const pickPort = async () => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  server.close()
  await once(server, 'close')
  return address.port
}
const port = await pickPort(), root = 'http://127.0.0.1:' + port
let modelRequests = 0
const gateway = createServer((_request, response) => { modelRequests++; response.writeHead(503); response.end() }).listen(0, '127.0.0.1')
await once(gateway, 'listening')
const address = gateway.address()
assert(address && typeof address !== 'string')
const overlay = join(output, 'host.patch.json')
writeFileSync(overlay, JSON.stringify([{ id: 'webserver', config: { host: '127.0.0.1', port } }]), { mode: 0o600 })
const report: Record<string, unknown> = { model: 'isolated deny gateway; autonomous reasoning assessed separately', install: [] }
let host: ChildProcess | undefined, context: BrowserContext | undefined, currentPage: Page | undefined
const browserPath = values.browser ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath: browserPath, headless: true })
let previewConfirmed = false
const terminate = async () => {
  await context?.close()
  context = undefined
  if (!host || host.exitCode !== null || host.signalCode !== null) return
  const exit = once(host, 'exit')
  host.kill('SIGTERM')
  await exit
}
async function boot(target = '/tacit/workbench') {
  host = spawn(process.execPath, [binary, '--profile', profile, '--patch', overlay, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = '', token: string | undefined
  const consume = (chunk: Buffer) => {
    log = (log + String(chunk)).slice(-60_000)
    const match = /[?&]token=([^\s&]+)/.exec(log)?.[1]
    if (match) token = decodeURIComponent(match)
  }
  host.stdout!.on('data', consume); host.stderr!.on('data', consume)
  for (let count = 0; count < 900 && !token; count++) {
    if (host.exitCode !== null) throw new Error('Isolated Harness exited before login, exit code ' + host.exitCode)
    await delay(100)
  }
  assert(token, 'Isolated Harness did not provide its login handoff')
  context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1360, height: 1000 } })
  const page = currentPage = await context.newPage()
  await page.goto(root + '/?' + new URLSearchParams({ token, tacit: target }), { waitUntil: 'domcontentloaded' })
  const preview = page.getByText('预览版说明', { exact: true })
  if (!previewConfirmed) await preview.waitFor({ state: 'visible', timeout: 20_000 })
  if (await preview.isVisible()) {
    await page.getByRole('button', { name: '继续', exact: true }).click()
    await preview.waitFor({ state: 'hidden' })
    previewConfirmed = true
  }
  const iframe = page.locator('iframe[title="工作台"]')
  if (!await iframe.count()) await page.getByText('工作台', { exact: true }).first().click()
  const frame = page.frameLocator('iframe[title="工作台"]')
  await frame.locator('main').waitFor()
  return { page, frame, request: context.request }
}
const requestHeaders = { Origin: root, 'x-orchestrator-request': '1' }
async function setSource(view: Awaited<ReturnType<typeof boot>>, id: string, enabled: boolean) {
  const response = await view.request.get(root + '/orchestrator/api/settings', { headers: requestHeaders })
  assert(response.ok(), 'Cannot read isolated settings')
  const selected = (await response.json()).sources.find((source: { id: string }) => source.id === id)
  assert(selected?.installed, 'Harness did not register connector ' + id)
  const saved = await view.request.put(root + '/orchestrator/api/settings/' + encodeURIComponent('source:' + id),
    { headers: requestHeaders, data: { revision: selected.revision, value: { enabled, config: { scenario: 'baseline' } } } })
  assert(saved.ok(), 'Cannot save isolated source settings: ' + saved.status())
}
const materials = (caseId: string, connector?: string, source?: string) => '/tacit/workbench?' + new URLSearchParams({
  case: caseId, view: 'materials', ...(connector ? { sourceCategory: 'enterprise', sourceConnection: connector } : {}), ...(source ? { source } : {}),
})

try {
  await cli(['--profile', profile, '--from-default-profile', 'web', '--dump-config'])
  for (const artifact of artifacts) {
    await profilePlugin('add', artifact)
    ;(report.install as string[]).push(artifact.split('/').at(-1)!)
  }
  writeFileSync(join(profileRoot, 'cordis.patch.yml'), JSON.stringify([{ id: 'deeptacit', config: { inputRoot, modelProvider: 'compatible',
    model: 'isolated-enterprise-smoke', modelCredentialRef: 'DT_ENTERPRISE_SMOKE_KEY', modelProtocol: 'responses',
    modelApiBase: 'http://127.0.0.1:' + address.port + '/v1' } }]), { mode: 0o600 })
  const initial = await boot()
  assert((await initial.request.post(root + '/orchestrator/api/executor/pause', { headers: requestHeaders, data: { paused: true } })).ok())
  for (const connector of ['enterprise-oa', 'enterprise-erp']) await setSource(initial, connector, true)
  const form = initial.frame.locator('form[action="/tacit/delegation/submit"]')
  await form.locator('textarea[name="message"]').fill('板卡试产 · 为企业信息源验收创建合成事项')
  await form.getByRole('button', { name: '委托 DeepTacit', exact: true }).click()
  const entry = initial.frame.locator('a[data-matter-id]').first()
  await entry.waitFor()
  const caseId = await entry.getAttribute('data-matter-id')
  assert(caseId)
  await initial.page.goto(root + platformLink(materials(caseId)))
  await initial.frame.getByRole('link', { name: /企业系统/ }).click()
  await initial.frame.getByRole('link', { name: /OA 审批/ }).click()
  for (const connector of ['enterprise-oa', 'enterprise-erp']) {
    if (connector === 'enterprise-erp') {
      await initial.frame.getByRole('button', { name: '返回「企业系统」', exact: true }).click()
      await initial.frame.getByRole('link', { name: /ERP 单据/ }).click()
    }
    await initial.frame.getByRole('button', { name: '测试连接' }).click()
    await initial.frame.getByText(/上次 MCP 连接测试通过/).waitFor()
    await initial.frame.getByText('本事项添加读取授权', { exact: true }).click()
    await initial.frame.getByText('持续观察此授权范围').click()
    await initial.frame.getByRole('button', { name: '保存读取授权' }).click()
    await initial.frame.getByText(/持续观察已开启/).waitFor()
  }
  await initial.page.screenshot({ path: join(output, '01-erp-authorization.png') })
  report.authenticatedBrowserGrants = true
  const ask = '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'overview' })
  await initial.page.goto(root + platformLink(ask))
  const message = initial.frame.locator('form[action="/tacit/delegation/submit"]')
  await message.locator('textarea[name="message"]').fill('V2 板卡能进入试产了吗？')
  await message.locator('button[type="submit"]').click()
  await initial.frame.getByText('V2 板卡能进入试产了吗？', { exact: true }).waitFor()
  report.questionSubmittedWithProcessingPaused = true
  await setSource(initial, 'enterprise-erp', false)
  await terminate()

  // With the test host stopped, seed one archived record through the installed ERP MCP entrypoint.
  // The separate deterministic domain tests run the full investigator and verifier tools.
  const store = new Store(join(stateDir, 'orchestrator.sqlite'))
  let revisionId: string
  try {
    const repository = new DomainRepository(store, { enqueue() {} } as never)
    const grants = enterpriseGrants(repository, caseId)
    assert.equal(grants.length, 2)
    const grant = grants.find(item => item.value.connector === 'enterprise-erp')!.value
    assert(grant.active)
    const sources = new SourceRegistry(() => ({ ...store.settings(), sources: { 'enterprise-erp': { enabled: true, config: {} } } }))
    const lifetime = new AbortController().signal
    sources.register({ kind: 'enterprise-erp', title: { zh: 'ERP', en: 'ERP' }, description: { zh: '', en: '' }, fields: [], health: [], schema: Config,
      enterprise: { contract: 1, lifetime, entry: join(profileRoot, 'node_modules', 'deeptacit-enterprise-erp', 'lib', 'mcp-server.js') } })
    const runtime = { machine: { stateDir }, sources, store, lifetime } as unknown as Runtime
    const evidence = ReadResult.parse(await callEnterprise(runtime, 'enterprise-erp', 'records_read',
      { scope: grant.scope, kind: 'purchase_order', id: 'PO-V2-17' }, lifetime))
    assert(evidence.record, 'Installed ERP MCP package could not read the fixture')
    const saved = store.atomic(() => saveEnterpriseRecord(runtime, repository, caseId, grant, evidence.record!, 'enterprise-smoke', false))
    revisionId = saved.revision.id
  } finally { store.close() }
  await profilePlugin('remove', 'deeptacit-enterprise-erp')
  const uninstalled = await boot(materials(caseId, 'enterprise-erp', revisionId))
  await uninstalled.frame.getByText('在 Harness 插件管理安装该来源，再到运行管理启用。').waitFor()
  await uninstalled.frame.locator('#material-preview').getByText(/PO-V2-17/).first().waitFor()
  const download = await uninstalled.request.get(root + '/tacit/api/material?' + new URLSearchParams({ case: caseId, revision: revisionId }))
  assert(download.ok() && (await download.json()).id === 'PO-V2-17', 'Saved original unavailable after uninstall')
  await uninstalled.page.screenshot({ path: join(output, '02-original-after-uninstall.png') })
  report.originalRetainedAfterUninstall = true
  await terminate()
  await profilePlugin('add', artifacts[2]!)
  const reinstalled = await boot(materials(caseId, 'enterprise-erp', revisionId))
  await reinstalled.frame.getByText('在运行管理启用该来源后，可新增授权和读取单据。').waitFor()
  await setSource(reinstalled, 'enterprise-erp', true)
  await reinstalled.page.goto(root + platformLink(materials(caseId, 'enterprise-erp', revisionId)))
  await reinstalled.frame.getByRole('button', { name: '测试连接' }).click()
  await reinstalled.frame.getByText(/上次 MCP 连接测试通过/).waitFor()
  const revoked = reinstalled.page.waitForResponse(response => new URL(response.url()).pathname === '/tacit/enterprise/source'
    && response.request().method() === 'POST' && new URLSearchParams(response.request().postData() ?? '').get('action') === 'revoke')
  await reinstalled.frame.getByRole('button', { name: '撤销授权' }).click()
  assert.equal((await revoked).status(), 303, 'Revocation did not redirect to the source')
  await reinstalled.frame.getByText('已撤销', { exact: true }).waitFor()
  assert.equal((await reinstalled.request.get(root + '/tacit/api/material?' + new URLSearchParams({ case: caseId, revision: revisionId }))).status(), 403)
  report.reinstallExplicitEnableAndRevokedDownload = true
  report.passed = true
} catch (error) {
  await currentPage?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  report.passed = false
  report.failure = (error instanceof Error ? error.message : String(error)).replace(/([?&]token=)[^\s&]+/g, '$1<redacted>')
  process.exitCode = 1
} finally {
  await terminate()
  await browser.close()
  gateway.close()
  report.modelRequests = modelRequests
  if (modelRequests) { report.passed = false; process.exitCode = 1 }
  writeFileSync(join(output, 'enterprise-browser-report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  process.stdout.write(JSON.stringify({ output, ...report }) + '\n')
}
