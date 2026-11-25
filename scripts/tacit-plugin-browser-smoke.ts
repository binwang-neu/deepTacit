/** Real Chromium + packaged desktop Harness end-to-end check. Uses fresh data and a deny-only local model gateway. */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer as httpServer } from 'node:http'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createHash } from 'node:crypto'

const { values } = parseArgs({ options: { package: { type: 'string' }, output: { type: 'string' }, browser: { type: 'string' }, 'production-url': { type: 'string' }, 'verify-meter-only': { type: 'boolean' }, 'expected-sha': { type: 'string' } } })
if (!values.package) throw new Error('Usage: node scripts/tacit-plugin-browser-smoke.ts --package <tarball> [--output <new directory>] [--browser <Chrome>] [--production-url <existing GUI origin>]')
const productionOrigin = values['production-url'] ? new URL(values['production-url']).origin : null
const tarball = resolve(values.package), output = resolve(values.output ?? '.artifacts/deeptacit-browser-e2e-' + new Date().toISOString().replace(/[:.]/g, '-'))
assert(existsSync(tarball), 'Tarball does not exist'); assert(!existsSync(output), 'Output must be a new directory')
if (values['expected-sha']) assert.equal(createHash('sha256').update(readFileSync(tarball)).digest('hex'), values['expected-sha'], 'Wrong package SHA; do not reuse an earlier TGZ')
mkdirSync(output, { recursive: true, mode: 0o700 })
const home = join(output, 'harness'), input = join(output, 'synthetic-input'), profile = 'deeptacit-browser-e2e'
mkdirSync(input, { recursive: true, mode: 0o700 })
writeFileSync(join(output, 'synthetic-fixture.json'), JSON.stringify({ syntheticOnly: true, home, input }) + '\n', { mode: 0o600 })
writeFileSync(join(input, 'chat.txt'), '2026-11-10 09:00 Alice: Synthetic browser acceptance: verify directory preparation and never call an external model.\n2026-11-10 09:01 Bob: This is test material only.\n')
// One fixed tiny PNG exercises the real image parser without copying any user material.
writeFileSync(join(input, 'image.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1cAAAAASUVORK5CYII=', 'base64'))
const electron = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const desktopRoot = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
const binary = join(desktopRoot, 'lib/bin.js')
const browserPath = values.browser ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home }
// Do not let inherited real provider credentials trigger catalog discovery or model traffic in this isolated host.
for (const key of Object.keys(env)) if (/(?:API_KEY|TOKEN|SECRET|PASSWORD)$/.test(key)) delete env[key]
env.DEEPTACIT_BROWSER_KEY = 'deeptacit-browser-isolated-placeholder'
const sanitize = (s: string) => s.replace(/([?&]token=)[^\s&]+/g, '$1<redacted>').slice(-12000)
const delay = (ms: number) => new Promise(resolveDelay => setTimeout(resolveDelay, ms))
const freePort = () => new Promise<number>((ok, fail) => { const server = createServer(); server.once('error', fail); server.listen(0, '127.0.0.1', () => { const a = server.address(); assert(a && typeof a !== 'string'); server.close(error => error ? fail(error) : ok(a.port)) }) })
async function cli(args: string[]): Promise<string> {
  return new Promise((ok, fail) => {
    let stdout = '', stderr = ''
    const child = spawn(electron, [binary, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', data => { stdout += data }); child.stderr.on('data', data => { stderr += data })
    child.once('error', fail); child.once('exit', code => code === 0 ? ok(stdout) : fail(new Error(`Harness CLI failed (${code}): ${sanitize(stdout + stderr)}`)))
  })
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error('Host did not stop gracefully')) }, 15000)
    child.once('exit', code => { clearTimeout(timer); code === 0 || code === null ? ok() : fail(new Error(`Host exit: ${code}`)) })
    child.kill('SIGTERM')
  })
}
let gatewayRequests = 0
const gateway = httpServer((_req, res) => { gatewayRequests++; res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":{"message":"isolated acceptance: models forbidden"}}') })
await new Promise<void>(ok => gateway.listen(0, '127.0.0.1', ok))
const gatewayAddress = gateway.address(); assert(gatewayAddress && typeof gatewayAddress !== 'string')
let host: ChildProcess | undefined, browser: Browser | undefined, page: Page | undefined, hostLog = '', bearer: string | undefined
const report: Record<string, unknown> = { schema: 'deeptacit.real-browser-smoke.v1', generatedAt: new Date().toISOString(), tarball, isolatedHome: home,
  syntheticInput: input, productionUrlUntouched: productionOrigin, realBusinessDataUsed: false, desktopProtocolTransportExercised: false,
  testBoundary: 'Full packaged desktop-version Harness HTTP shell in real Chromium; not the existing Electron renderer or real business-model completion.' }
const consoleErrors: string[] = [], requestEvents: Array<Record<string, unknown>> = []
const settingsWireErrors: { transport: string; code: string; message?: string; expected?: number; actual?: number }[] = []
const recordSettingsWireError = (payload: string | Buffer, transport: string) => {
  const text = typeof payload === 'string' ? payload : payload.toString('utf8')
  const code = text.match(/settings\/(?:conflict|rejected|unavailable)|gateway\/(?:invalid-request|forbidden|internal|unavailable|not-found)/)?.[0]
  if (!code) return
  const expected = text.match(/"expected"\s*:\s*(-?\d+)/), actual = text.match(/"actual"\s*:\s*(-?\d+)/)
  let message: string | undefined
  try {
    const queue: unknown[] = [JSON.parse(text)]
    for (let index = 0; index < queue.length && index < 100; index++) {
      const value = queue[index]
      if (!value || typeof value !== 'object') continue
      const record = value as Record<string, unknown>
      if (record.code === code && typeof record.message === 'string') {
        message = sanitize(record.message).replace(/deeptacit-browser-isolated-placeholder|DEEPTACIT_BROWSER_KEY/g, '<test-credential>')
          .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer <redacted>')
        if (bearer) message = message.split(bearer).join('<redacted>')
        message = message.slice(0, 300)
        break
      }
      queue.push(...Object.values(record).filter(value => value && typeof value === 'object'))
    }
  } catch { /* Binary/non-JSON carriers still yield only the fixed error code. */ }
  settingsWireErrors.push({ transport, code, ...(message ? { message } : {}), ...(expected ? { expected: Number(expected[1]) } : {}), ...(actual ? { actual: Number(actual[1]) } : {}) })
}
try {
  const manifestText = await new Promise<string>((ok, fail) => {
    const child = spawn(electron, ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(join(desktopRoot, 'package.json'))},'utf8'))`], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''; child.stdout.on('data', data => { text += data }); child.once('error', fail); child.once('exit', code => code === 0 ? ok(text) : fail(new Error('Could not read desktop manifest')))
  })
  report.hostVersion = JSON.parse(manifestText).version
  await cli(['--profile', profile, '--from-default-profile', 'web', '--dump-config'])
  await cli(['plugin', '--profile', profile, 'add', tarball])
  const installedRoot = join(home, 'profiles', profile, 'node_modules', 'deeptacit')
  const installedManifest = JSON.parse(readFileSync(join(installedRoot, 'package.json'), 'utf8'))
  assert.equal(installedManifest.name, 'deeptacit')
  assert.equal(installedManifest.version, '0.3.6', 'Guided acceptance requires the final 0.3.6 package')
  report.installedPackage = { name: installedManifest.name, version: installedManifest.version,
    clientSha256: createHash('sha256').update(readFileSync(join(installedRoot, 'lib/client.js'))).digest('hex'),
    serverSha256: createHash('sha256').update(readFileSync(join(installedRoot, 'lib/index.js'))).digest('hex') }
  const port = await freePort(), root = `http://127.0.0.1:${port}`, overlay = join(output, 'enabled.patch.json')
  // Native ConfigEditor owns the profile user layer. A later CLI config object would shadow and reject its saves.
  const userPatch = join(home, 'profiles', profile, 'cordis.patch.yml')
  const initialUserPatch = readFileSync(userPatch, 'utf8').split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n').trim()
  assert.equal(initialUserPatch, '[]', 'Fresh isolated profile must have no existing user patches before fixture initialization')
  writeFileSync(userPatch, JSON.stringify([{ id: 'deeptacit', config: { inputRoot: input,
    modelProvider: 'compatible', modelCredentialRef: 'DEEPTACIT_BROWSER_KEY', model: 'browser-synthetic', modelApiBase: `http://127.0.0.1:${gatewayAddress.port}/v1`, modelProtocol: 'responses', modelSupportsImages: true } }], null, 2) + '\n', { mode: 0o600 })
  writeFileSync(overlay, JSON.stringify([{ id: 'webserver', config: { host: '127.0.0.1', port } }], null, 2))
  report.configurationCarrier = { pluginConfig: 'profile-user-patch', cliOverlay: 'webserver-only' }
  host = spawn(electron, [binary, '--profile', profile, '--patch', overlay, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const collect = (data: Buffer) => { hostLog = (hostLog + String(data)).slice(-60000); const token = hostLog.match(/[?&]token=([^\s&]+)/)?.[1]; if (token) bearer = decodeURIComponent(token) }
  host.stdout!.on('data', collect); host.stderr!.on('data', collect)
  const deadline = Date.now() + 90000
  while (!bearer && Date.now() < deadline) { if (host.exitCode !== null) throw new Error('Host exited: ' + sanitize(hostLog)); await delay(100) }
  assert(bearer, 'No isolated host login token: ' + sanitize(hostLog))
  browser = await chromium.launch({ executablePath: browserPath, headless: true })
  report.browserVersion = browser.version(); report.hostRoot = root
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: 'zh-CN' })
  // Generate a readable, wholly synthetic raster using this real browser, before any directory submission.
  const imagePage = await context.newPage()
  await imagePage.setContent('<html><body style="margin:0;padding:30px;background:white;color:black;font:28px Arial,sans-serif"><h1>SYNTHETIC OCR ACCEPTANCE</h1><p>Test material only. No real business data.</p></body></html>')
  await imagePage.screenshot({ path: join(input, 'image.png'), clip: { x: 0, y: 0, width: 1000, height: 220 } })
  await imagePage.close()
  page = await context.newPage()
  page.on('pageerror', error => { consoleErrors.push(error.message) })
  page.on('websocket', socket => { socket.on('framereceived', frame => recordSettingsWireError(frame.payload, 'websocket')) })
  page.on('response', response => {
    if (response.request().method() === 'POST' && response.url().startsWith(root)
      && response.request().postData()?.includes('modelTimeoutSeconds')) {
      void response.text().then(text => recordSettingsWireError(text, 'http'), () => {})
    }
  })
  const network = await context.newCDPSession(page)
  await network.send('Network.enable')
  network.on('Network.eventSourceMessageReceived', event => recordSettingsWireError(event.data, 'eventsource'))
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/tacit/')) requestEvents.push({ type: 'request', path: new URL(request.url()).pathname, at: Date.now() }) })
  page.on('response', response => { if (response.request().method() === 'POST' && response.url().includes('/tacit/')) requestEvents.push({ type: 'response', path: new URL(response.url()).pathname, status: response.status(), at: Date.now() }) })
  await page.goto(root + '/?token=' + encodeURIComponent(bearer) + '&tacit=' + encodeURIComponent('/tacit/workbench'), { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean((window as unknown as { __DSH_BOOT__?: unknown }).__DSH_BOOT__))
  report.realHarnessBootInjected = true
  // Fresh profiles show the real shell's preview onboarding before any panel can be operated.
  await page.getByText('预览版说明', { exact: true }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: '继续', exact: true }).click()
  report.realPreviewOnboardingCompleted = true
  await page.getByText('工作台', { exact: true }).first().click()
  const operationsResponse = await context.request.get(root + '/orchestrator/api/operations', { headers: { 'x-orchestrator-request': '1' } })
  const operations = await operationsResponse.json()
  assert.equal(operations.model?.credential?.state, 'configured', 'Dedicated test credential did not resolve')
  assert.equal(operations.model?.credential?.reference, 'DEEPTACIT_BROWSER_KEY')
  report.dedicatedLocalTestCredentialConfigured = true
  const pause = await context.request.post(root + '/orchestrator/api/executor/pause', { data: { paused: true }, headers: { Origin: root, 'x-orchestrator-request': '1' } })
  assert(pause.ok(), 'Executor pause failed: ' + await pause.text())
  const stateResponse = await context.request.get(root + '/orchestrator/api/state', { headers: { 'x-orchestrator-request': '1' } })
  const state = await stateResponse.json(); assert.equal(state.paused, true); report.executorPausedBeforeMaterialSubmission = true

  // Exercise the packaged native ConfigForm, not a replacement form or a direct configuration write.
  const timeoutCheck = { visible: false, writable: false, defaultSeconds: null as number | null,
    invalidAttempts: [] as Array<{ value: string; valid: boolean; nativeSubmits: number; stateTimeoutMs: number; operationsTimeoutMs: number }>,
    savedSeconds: null as number | null, nativeSubmitCount: 0, restartToastObserved: false, runtimeMarkerChanged: false,
    reconnectObserved: false, savedToastObserved: false, profileValuePersisted: false, hostRestartVerified: false,
    postRestartTimeoutMs: null as number | null, postRestartOperationsTimeoutMs: null as number | null,
    stateTimeoutMs: null as number | null, operationsTimeoutMs: null as number | null, executorStillPaused: false }
  report.modelTimeoutConfiguration = timeoutCheck
  assert.equal(state.setup?.machine?.model?.timeoutMs, 120000, 'Fresh hosted configuration did not default to 120 seconds')
  assert.equal(operations.model?.timeoutMs, 120000, 'Operations omitted the default hosted deadline')
  const markerPath = join(home, 'plugins', 'deeptacit', '.deeptacit-active.json')
  const markerBefore = JSON.parse(readFileSync(markerPath, 'utf8')) as { nonce: string; startedAt: string }
  await page.getByText('运行管理', { exact: true }).first().click()
  const management = page.locator('.dt-page')
  await management.waitFor({ state: 'visible', timeout: 30000 })
  await management.getByRole('tab', { name: '设置', exact: true }).click()
  await management.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '部署', exact: true }).click()
  const timeoutField = management.getByRole('spinbutton', { name: '模型单次总限时（秒）', exact: true })
  await timeoutField.waitFor({ state: 'visible', timeout: 30000 })
  timeoutCheck.visible = true
  timeoutCheck.defaultSeconds = Number(await timeoutField.inputValue())
  assert.equal(timeoutCheck.defaultSeconds, 120, 'Native timeout field displayed a non-default value')
  // ConfigForms can still be loading after state appears; an ordinary no-change fill waits for editability.
  try { await timeoutField.fill('120', { timeout: 15000 }) } catch { /* A permanently read-only carrier is reported below, not bypassed. */ }
  timeoutCheck.writable = !await timeoutField.isDisabled()
  await page.screenshot({ path: join(output, '00-timeout-default.png'), fullPage: true })
  assert(timeoutCheck.writable, 'Native HTTP-browser ConfigForm is read-only; no resource timeout save is claimed')
  for (const label of ['凭据引用', '模型', 'API 地址', '稳定主体 ID', '主体显示名称'])
    assert.equal(await management.getByRole('textbox', { name: label, exact: true }).isDisabled(), true, label + ' must remain read-only')
  for (const control of [...await management.getByRole('combobox').all(), ...await management.getByRole('checkbox').all()])
    assert.equal(await control.isDisabled(), true, 'Stable model or access configuration was incorrectly editable')
  report.stableDeploymentIdentityReadOnly = true
  const timeoutForm = timeoutField.locator('xpath=ancestor::form[1]')
  await page.exposeFunction('__deeptacitBrowserTimeoutSubmit', () => { timeoutCheck.nativeSubmitCount++ })
  await timeoutField.evaluate(element => {
    element.closest('form')!.addEventListener('submit', () => {
      void (window as unknown as { __deeptacitBrowserTimeoutSubmit: () => Promise<void> }).__deeptacitBrowserTimeoutSubmit()
    }, true)
  })
  for (const value of ['14', '301', '120.5']) {
    await timeoutField.fill(value)
    const valid = await timeoutField.evaluate(element => (element as HTMLInputElement).checkValidity())
    assert.equal(valid, false, 'Browser accepted an invalid total model deadline: ' + value)
    const beforeSubmits = timeoutCheck.nativeSubmitCount
    await timeoutForm.getByRole('button', { name: '保存', exact: true }).click()
    const unchangedStateResponse = await context.request.get(root + '/orchestrator/api/state', { headers: { 'x-orchestrator-request': '1' } })
    const unchangedOperationsResponse = await context.request.get(root + '/orchestrator/api/operations', { headers: { 'x-orchestrator-request': '1' } })
    assert(unchangedStateResponse.ok() && unchangedOperationsResponse.ok(), 'Management state unavailable after an invalid browser value')
    const unchangedState = await unchangedStateResponse.json(), unchangedOperations = await unchangedOperationsResponse.json()
    assert.equal(timeoutCheck.nativeSubmitCount, beforeSubmits, 'An invalid value emitted a native configuration submit')
    assert.equal(unchangedState.setup?.machine?.model?.timeoutMs, 120000)
    assert.equal(unchangedOperations.model?.timeoutMs, 120000)
    assert.equal(unchangedState.paused, true)
    timeoutCheck.invalidAttempts.push({ value, valid, nativeSubmits: timeoutCheck.nativeSubmitCount - beforeSubmits,
      stateTimeoutMs: unchangedState.setup.machine.model.timeoutMs, operationsTimeoutMs: unchangedOperations.model.timeoutMs })
  }
  await page.screenshot({ path: join(output, '00-timeout-invalid.png'), fullPage: true })
  // Start a fresh legitimate draft from the latest Host snapshot; do not overwrite a protected stale revision.
  await timeoutForm.getByRole('button', { name: '放弃修改', exact: true }).click()
  assert.equal(await timeoutField.inputValue(), '120')
  await timeoutField.fill('180')
  assert.equal(await timeoutField.evaluate(element => (element as HTMLInputElement).checkValidity()), true)
  const savedToast = page.getByText('已保存', { exact: true }).waitFor({ state: 'visible', timeout: 10000 })
    .then(() => { timeoutCheck.savedToastObserved = true }, () => {})
  await timeoutForm.getByRole('button', { name: '保存', exact: true }).click()
  const timeoutRestartDeadline = Date.now() + 45000
  while (Date.now() < timeoutRestartDeadline) {
    try {
      const nextStateResponse = await context.request.get(root + '/orchestrator/api/state', { timeout: 3000, headers: { 'x-orchestrator-request': '1' } })
      const nextOperationsResponse = await context.request.get(root + '/orchestrator/api/operations', { timeout: 3000, headers: { 'x-orchestrator-request': '1' } })
      if (!nextStateResponse.ok() || !nextOperationsResponse.ok()) timeoutCheck.reconnectObserved = true
      else {
        const nextState = await nextStateResponse.json(), nextOperations = await nextOperationsResponse.json()
        timeoutCheck.stateTimeoutMs = nextState.setup?.machine?.model?.timeoutMs ?? null
        timeoutCheck.operationsTimeoutMs = nextOperations.model?.timeoutMs ?? null
        timeoutCheck.executorStillPaused = nextState.paused === true
        const markerAfter = JSON.parse(readFileSync(markerPath, 'utf8')) as { nonce: string; startedAt: string }
        timeoutCheck.runtimeMarkerChanged = markerAfter.nonce !== markerBefore.nonce
        if (nextState.setup?.machine?.model?.timeoutMs === 180000 && nextOperations.model?.timeoutMs === 180000
          && nextState.paused === true && markerAfter.nonce === markerBefore.nonce) {
          timeoutCheck.savedSeconds = 180; timeoutCheck.runtimeMarkerChanged = false
          timeoutCheck.stateTimeoutMs = nextState.setup.machine.model.timeoutMs; timeoutCheck.operationsTimeoutMs = nextOperations.model.timeoutMs
          timeoutCheck.executorStillPaused = nextState.paused
          report.timeoutHotUpdateMarkers = { before: markerBefore.startedAt, after: markerAfter.startedAt }
          break
        }
      }
    } catch { timeoutCheck.reconnectObserved = true }
    if (settingsWireErrors.some(error => error.code === 'settings/rejected')) break
    if (host.exitCode !== null) throw new Error('Host exited during native timeout configuration: ' + sanitize(hostLog))
    await delay(100)
  }
  if (!settingsWireErrors.some(error => error.code === 'settings/rejected')) await savedToast
  timeoutCheck.restartToastObserved = await page.getByText('已保存，DeepTacit 正在重启', { exact: true }).isVisible()
  assert.equal(timeoutCheck.savedSeconds, 180, 'Native model deadline save did not reappear as 180 seconds in both management APIs')
  assert.equal(timeoutCheck.nativeSubmitCount, 1, 'Expected exactly one valid native timeout configuration submission')
  assert.equal(timeoutCheck.runtimeMarkerChanged, false, 'Resource limit save unexpectedly restarted the plugin runtime')
  assert.equal(timeoutCheck.restartToastObserved, false, 'Resource limit save incorrectly claimed a restart')
  assert.equal(timeoutCheck.executorStillPaused, true, 'Resource limit update resumed the isolated executor')
  assert.equal(gatewayRequests, 0, 'Model gateway was called while saving timeout configuration')
  await timeoutField.waitFor({ state: 'visible', timeout: 30000 })
  assert.equal(await timeoutField.inputValue(), '180', 'Native configuration form lost the saved timeout')
  await page.screenshot({ path: join(output, '00-timeout-saved.png'), fullPage: true })
  const persistedPatch = readFileSync(userPatch, 'utf8')
  assert(/["']?modelTimeoutSeconds["']?\s*:\s*180\b/.test(persistedPatch), 'Native resource save was not persisted in the synthetic Profile user layer')
  timeoutCheck.profileValuePersisted = true

  // Verify durability by actually stopping and restarting the same isolated profile and bundle.
  const firstPid = host.pid
  await stop(host)
  assert(!existsSync(markerPath), 'Stopped isolated host retained an active plugin marker')
  writeFileSync(join(output, 'host-before-timeout-restart.log'), sanitize(hostLog) + '\n')
  hostLog = ''; bearer = undefined
  host = spawn(electron, [binary, '--profile', profile, '--patch', overlay, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout!.on('data', collect); host.stderr!.on('data', collect)
  const relaunchDeadline = Date.now() + 90000
  while (!bearer && Date.now() < relaunchDeadline) {
    if (host.exitCode !== null) throw new Error('Isolated host restart failed: ' + sanitize(hostLog))
    await delay(100)
  }
  assert(bearer, 'No login token after restarting the same isolated profile')
  assert.notEqual(host.pid, firstPid, 'Persistence acceptance did not start a new host process')
  await page.goto(root + '/?token=' + encodeURIComponent(bearer) + '&tacit=' + encodeURIComponent('/tacit/workbench'), { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean((window as unknown as { __DSH_BOOT__?: unknown }).__DSH_BOOT__))
  await page.getByText('预览版说明', { exact: true }).or(page.getByText('运行管理', { exact: true }).first()).first().waitFor({ state: 'visible', timeout: 45000 })
  if (await page.getByText('预览版说明', { exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click()
  const durableStateResponse = await context.request.get(root + '/orchestrator/api/state', { headers: { 'x-orchestrator-request': '1' } })
  const durableOperationsResponse = await context.request.get(root + '/orchestrator/api/operations', { headers: { 'x-orchestrator-request': '1' } })
  assert(durableStateResponse.ok() && durableOperationsResponse.ok(), 'Management APIs unavailable after isolated restart')
  const durableState = await durableStateResponse.json(), durableOperations = await durableOperationsResponse.json()
  assert.equal(durableState.setup?.machine?.model?.timeoutMs, 180000)
  assert.equal(durableOperations.model?.timeoutMs, 180000)
  assert.equal(durableState.paused, true, 'Persisted executor pause was lost on host restart')
  const durableMarker = JSON.parse(readFileSync(markerPath, 'utf8')) as { nonce: string; startedAt: string }
  assert.notEqual(durableMarker.nonce, markerBefore.nonce, 'Explicit host restart did not create a new plugin runtime')
  assert.equal(createHash('sha256').update(readFileSync(join(installedRoot, 'lib/index.js'))).digest('hex'),
    (report.installedPackage as { serverSha256: string }).serverSha256, 'Restart used a different bundle')
  timeoutCheck.hostRestartVerified = true; timeoutCheck.postRestartTimeoutMs = durableState.setup.machine.model.timeoutMs
  timeoutCheck.postRestartOperationsTimeoutMs = durableOperations.model.timeoutMs
  report.timeoutHostRestart = { sameProfile: profile, beforePid: firstPid, afterPid: host.pid, paused: durableState.paused }
  await page.getByText('运行管理', { exact: true }).first().click()
  await management.getByRole('tab', { name: '设置', exact: true }).click()
  await management.getByRole('navigation', { name: '设置', exact: true }).getByRole('button', { name: '部署', exact: true }).click()
  await timeoutField.waitFor({ state: 'visible', timeout: 30000 })
  assert.equal(await timeoutField.inputValue(), '180', 'Native resource form did not display persisted timeout after restart')
  await page.screenshot({ path: join(output, '00-timeout-persisted-restart.png'), fullPage: true })
  assert.equal(gatewayRequests, 0, 'A model gateway request occurred while verifying configuration persistence')
  await page.getByText('工作台', { exact: true }).first().click()

  const iframe = page.locator('iframe[title="工作台"]')
  await iframe.waitFor({ state: 'visible', timeout: 45000 })
  const frame = page.frameLocator('iframe[title="工作台"]')
  const title = 'Real browser synthetic acceptance'
  const assertCaseHeader = async () => {
    await frame.locator('.wb-header h1').filter({ hasText: title }).waitFor()
    assert.equal(await frame.locator('.wb-tabs a').count(), 5)
    assert.equal(await frame.locator('.wb-tabs a[href*="view=advanced"]').count(), 0)
  }
  const navigate = async (view: string) => {
    await frame.locator('.wb-tabs a[href*="view=' + view + '"]').click()
    await page!.waitForFunction(expected => {
      const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
      return child?.contentWindow && new URL(child.contentWindow.location.href).searchParams.get('view') === expected
    }, view)
    await assertCaseHeader()
  }
  const showMaterialForm = async () => {
    await navigate('materials')
    const more = frame.locator('details.wb-add-more')
    if (await more.count() && !await more.evaluate(element => (element as HTMLDetailsElement).open)) await more.locator(':scope > summary').click()
    const form = frame.locator('form[action="/tacit/investigation/start"]')
    await form.waitFor({ state: 'visible' }); return form
  }
  await frame.locator('form[action="/tacit/cases/save"]').waitFor()
  await page.screenshot({ path: join(output, '01-home.png'), fullPage: true })
  await frame.locator('input[name="title"]').fill(title)
  await frame.locator('textarea[name="objective"]').fill('Verify guided native forms, paused preparation, readable results and safe navigation without any model call.')
  await frame.getByRole('button', { name: '创建事项，下一步添加材料', exact: true }).click()
  await page.waitForFunction(() => {
    const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
    return child?.contentWindow && new URL(child.contentWindow.location.href).searchParams.get('view') === 'materials'
  })
  await assertCaseHeader()
  const caseId = await iframe.evaluate(element => new URL((element as HTMLIFrameElement).contentWindow!.location.href).searchParams.get('case'))
  assert(caseId)
  report.creationGuidesDirectlyToMaterials = true
  for (const view of ['overview', 'progress', 'results', 'questions', 'materials']) {
    await navigate(view)
    if (view === 'results') {
      await frame.getByRole('heading', { name: '还没有调查结果', exact: true }).waitFor()
      await page.screenshot({ path: join(output, '02-results-empty.png'), fullPage: true })
    }
  }
  report.guidedViews = { views: ['overview', 'materials', 'progress', 'results', 'questions'], currentTitleRetained: true, advancedNotPrimaryNavigation: true }
  const investigationForm = frame.locator('form[action="/tacit/investigation/start"]')
  await investigationForm.waitFor({ state: 'visible' })
  await investigationForm.locator('input[name="directory"]').fill(input)
  const confirmation = investigationForm.locator('input[type="checkbox"][required]:not([name])')
  assert.equal(await confirmation.count(), 1)
  const beforeUnconfirmed = requestEvents.filter(event => event.type === 'request' && event.path === '/tacit/investigation/start').length
  await investigationForm.locator('button[type="submit"]').click()
  assert.equal(await confirmation.isChecked(), false)
  assert.equal(requestEvents.filter(event => event.type === 'request' && event.path === '/tacit/investigation/start').length, beforeUnconfirmed)
  report.uncheckedCostConfirmationEmitsNoPost = true
  report.directoryPicker = { affordancePresent: await investigationForm.locator('[data-tacit-directory-picker]').count() === 1,
    nativeOSDialogExercised: false, boundary: 'No OS chooser was opened or simulated in this Chrome run. Cancellation/success are covered by JSDOM with the injected public pickDirectory capability; full-path paste is exercised here.' }
  await confirmation.check()
  const nativeFields = await investigationForm.evaluate(form => Object.fromEntries(new FormData(form as HTMLFormElement)))
  assert.equal(nativeFields.directory, input); assert(nativeFields.token && nativeFields.key)
  assert.equal(Object.hasOwn(nativeFields, 'costConfirmation'), false, 'The UI confirmation must not invent a backend field')
  report.nativeFieldsPresentBeforeSubmit = true
  await page.screenshot({ path: join(output, '03-materials.png'), fullPage: true })

  // Only the outbound POST is gated so loading is observable. Parsing is the real packaged implementation.
  let release!: () => void, arrived!: () => void
  const gate = new Promise<void>(ok => { release = ok }), observed = new Promise<void>(ok => { arrived = ok })
  const routePattern = '**/tacit/investigation/start'
  let gated = false, nativePostBody: string | null = null
  await page.route(routePattern, async route => {
    if (route.request().method() === 'POST' && !gated) { gated = true; nativePostBody = route.request().postData(); arrived(); await gate }
    await route.continue()
  })
  try {
    await investigationForm.locator('button[type="submit"]').click({ noWaitAfter: true })
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('No native investigation POST within 15 seconds')), 15000)
      void observed.then(() => { clearTimeout(timer); ok() })
    })
    await page.getByRole('status').filter({ hasText: '正在本地读取目录' }).waitFor({ timeout: 5000 })
    assert.equal(await investigationForm.locator('button[type="submit"]').isDisabled(), true)
    assert.equal(new URLSearchParams(nativePostBody!).get('directory'), input)
    report.nativePostBodyRetained = true
    assert.equal(await investigationForm.evaluate(form => !form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }))), true)
    report.immediateFeedbackVisible = true; report.duplicateSubmitPreventedBeforeNetwork = true
    report.feedbackObservationGate = 'Only first native POST held to observe loading; parser and redirect unmodified.'
    await page.screenshot({ path: join(output, '04-processing.png'), fullPage: true })
  } finally { release() }
  await page.waitForFunction(() => {
    const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
    return child?.contentWindow && child.contentWindow.location.pathname === '/tacit/workbench/investigation'
      && new URL(child.contentWindow.location.href).searchParams.get('view') === 'progress'
  }, undefined, { timeout: 180000 })
  await assertCaseHeader()
  assert.equal(await frame.locator('form[action="/tacit/investigation/start"]').count(), 0, 'Prepared progress must not repeat directory submission')
  const status = frame.locator('[aria-label="当前处理状态"]')
  await status.filter({ hasText: '材料已准备' }).waitFor()
  assert((await status.textContent())?.includes('AI 处理已暂停'))
  report.realPreparationRedirected = true; report.preparedProgressDoesNotRepeatSubmission = true; report.pausedPreparationExplicit = true
  const initialNativePosts = requestEvents.filter(event => event.type === 'request' && event.path === '/tacit/investigation/start').length
  assert.equal(initialNativePosts, 1); report.initialInvestigationNetworkPostCount = initialNativePosts
  await page.screenshot({ path: join(output, '05-prepared-paused.png'), fullPage: true })
  await page.unroute(routePattern)
  const pollResponse = await page.waitForResponse(response => response.request().method() === 'GET'
    && new URL(response.url()).pathname === '/tacit/workbench/status', { timeout: 25000 })
  const pollBody = await pollResponse.json()
  assert(pollResponse.ok()); assert.deepEqual(Object.keys(pollBody), ['revision']); assert.equal(typeof pollBody.revision, 'string')
  assert.equal(new URL(pollResponse.url()).searchParams.get('case'), caseId)
  report.progressPolling = { method: 'GET', path: '/tacit/workbench/status', onlyRevisionReturned: true, bodyContainsBusinessContent: false }

  const currentForm = await showMaterialForm(), retryDirectory = input + '/missing-browser-test'
  await currentForm.locator('input[name="directory"]').fill(retryDirectory)
  await currentForm.locator('input[type="checkbox"][required]:not([name])').check()
  await currentForm.locator('button[type="submit"]').click({ noWaitAfter: true })
  await frame.locator('main[data-tacit-submit-error]').waitFor()
  assert.equal(await frame.locator('input[name="directory"]').inputValue(), retryDirectory)
  assert((await frame.locator('[role="alert"]').textContent())?.length)
  report.directoryErrorVisibleAndPreserved = true
  await page.screenshot({ path: join(output, '06-directory-error.png'), fullPage: true })
  const recoveryForm = frame.locator('form[action="/tacit/investigation/start"]')
  await recoveryForm.locator('input[name="directory"]').fill(input)
  await recoveryForm.locator('input[type="checkbox"][required]:not([name])').check()
  await recoveryForm.locator('button[type="submit"]').click({ noWaitAfter: true })
  await page.waitForFunction(() => {
    const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
    return child?.contentWindow && new URL(child.contentWindow.location.href).searchParams.get('view') === 'progress'
  })
  report.errorFormRetryCompleted = true
  await navigate('materials')
  await frame.locator('.wb-search input[name="q"]').fill('chat')
  await frame.locator('.wb-search button[type="submit"]').click()
  await page.waitForFunction(() => {
    const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
    return child?.contentWindow && new URL(child.contentWindow.location.href).searchParams.get('q') === 'chat'
  })
  await frame.locator('.wb-material-row').first().waitFor()
  assert.equal(await frame.locator('.wb-search input[name="q"]').inputValue(), 'chat')
  await assertCaseHeader()
  report.savedMaterialSearchReadOnly = true
  await navigate('materials')
  const originalImageResponse = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/tacit/api/material' && url.searchParams.get('display') === 'image'
  })
  await frame.locator('.wb-material-row').filter({ hasText: /png/ }).first().locator('a').click()
  const imageResponse = await originalImageResponse
  assert(imageResponse.ok()); assert.equal(imageResponse.headers()['x-content-type-options'], 'nosniff')
  assert(imageResponse.headers()['content-type']?.startsWith('image/png'))
  assert((await imageResponse.body()).byteLength <= 20 * 1024 * 1024)
  await page.waitForFunction(() => {
    const child = document.querySelector('iframe[title="工作台"]') as HTMLIFrameElement | null
    const image = child?.contentDocument?.querySelector<HTMLImageElement>('img.wb-original-image')
    return !!image?.complete && image.naturalWidth > 0
  })
  report.fixedOriginalImagePreview = { renderedRaster: true, naturalWidthPositive: true, nosniff: true, pinnedMaterialRevision: true,
    modelRequests: 0, boundary: 'Actual synthetic PNG displayed; no SVG or model vision claim.' }
  await page.screenshot({ path: join(output, '09-fixed-original-image.png'), fullPage: true })
  await navigate('progress')
  await iframe.evaluate(element => (element as HTMLIFrameElement).contentWindow!.location.reload())
  await frame.locator('main[data-tacit-poll-url]').waitFor()
  await assertCaseHeader(); report.manualRefreshReadOnly = true

  if (values['verify-meter-only']) {
    const exported = await (await context.request.get(root + '/tacit/api/cases?case=' + encodeURIComponent(caseId))).json()
    assert.equal(exported.budgets.length, 1)
    const { digest, ...originalBudget } = exported.budgets[0], metered = { ...originalBudget, mode: 'meter-only' }
    const headers = { Origin: root, 'x-tacit-request': '1' }
    const changed = await context.request.post(root + '/tacit/api/budget', { headers, data: { budget: metered, expectedDigest: digest,
      key: 'synthetic-meter-only-enable', reason: 'Synthetic authenticated UI acceptance; paused throughout.' } })
    assert(changed.ok(), 'Meter-only adjustment failed: ' + await changed.text()); assert.equal((await changed.json()).mode, 'meter-only')
    await iframe.evaluate(element => (element as HTMLIFrameElement).contentWindow!.location.reload())
    const notice = frame.locator('[data-tacit-budget-mode="meter-only"]')
    await notice.waitFor({ state: 'visible' }); assert((await notice.textContent())?.includes('按实际用量计量'))
    const saved = await (await context.request.get(root + '/tacit/api/cases?case=' + encodeURIComponent(caseId))).json()
    const { digest: meteredDigest, ...savedBudget } = saved.budgets[0]; assert.deepEqual(savedBudget, metered)
    const restored = await context.request.post(root + '/tacit/api/budget', { headers, data: { budget: { ...originalBudget, mode: 'limited' }, expectedDigest: meteredDigest,
      key: 'synthetic-meter-only-restore', reason: 'Synthetic restoration of saved limited mode.' } })
    assert(restored.ok()); assert.equal((await restored.json()).mode, 'limited')
    report.meterOnlyBudget = { authenticatedAdjustment: true, visibleNotice: true, savedCapsUnchanged: true, restoredLimitedMode: true, executorStillPaused: true, modelRequests: 0 }
  }
  assert.equal(gatewayRequests, 0, 'Guide browsing, search or preparation called a model')

  // Explicit offline manual candidate: UI/readability acceptance, never a fake model/verification/publication result.
  await stop(host); assert(!existsSync(markerPath))
  await new Promise<void>((ok, fail) => {
    const seed = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-transform-types', 'scripts/tacit-browser-seed-result.ts', '--output', output, '--case', caseId],
      { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''; seed.stdout.on('data', data => { text += data }); seed.stderr.on('data', data => { text += data })
    seed.once('error', fail); seed.once('exit', code => code === 0 ? ok() : fail(new Error('Synthetic seed failed: ' + sanitize(text))))
  })
  const resultSeed = JSON.parse(readFileSync(join(output, 'synthetic-result-seed.json'), 'utf8'))
  assert.equal(resultSeed.syntheticOnly, true); assert.equal(resultSeed.verificationOrPublicationSeeded, false)
  hostLog = ''; bearer = undefined
  host = spawn(electron, [binary, '--profile', profile, '--patch', overlay, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  host.stdout!.on('data', collect); host.stderr!.on('data', collect)
  const resultRestartDeadline = Date.now() + 90000
  while (!bearer && Date.now() < resultRestartDeadline) { if (host.exitCode !== null) throw new Error('Synthetic-result host exited'); await delay(100) }
  assert(bearer)
  await page.goto(root + '/?token=' + encodeURIComponent(bearer), { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean((window as unknown as { __DSH_BOOT__?: unknown }).__DSH_BOOT__))
  await page.getByText('预览版说明', { exact: true }).or(page.getByText('工作台', { exact: true }).first()).first().waitFor({ timeout: 45000 })
  if (await page.getByText('预览版说明', { exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click()
  await page.getByText('工作台', { exact: true }).click()
  await frame.locator('a.wb-case[href*="case=' + caseId + '"]').click()
  await navigate('results')
  report.syntheticResultNavigation = 'Explicit native sidebar → saved synthetic case → results tab; fresh-token automatic deep-link activation is not claimed.'
  await frame.locator('.wb-result-card').waitFor({ timeout: 45000 }); await assertCaseHeader()
  assert((await frame.locator('#output').textContent())?.includes(resultSeed.body))
  assert((await frame.locator('.wb-result-limits').textContent())?.includes('SYNTHETIC LIMITATION'))
  const assurance = await frame.locator('[aria-label="结果状态"]').textContent()
  assert(assurance, 'Synthetic result has no assurance label')
  assert(assurance.includes('尚无通过的独立核验') && assurance.includes('尚未系统发布') && assurance.includes('人工尚未确认'))
  assert(!assurance.includes('独立 AI 核验支持'))
  await page.screenshot({ path: join(output, '07-synthetic-readable-result.png'), fullPage: true })
  const downloadPromise = page.waitForEvent('download')
  await frame.getByRole('link', { name: '下载可读报告（Markdown）', exact: true }).click()
  const download = await downloadPromise, downloaded = await download.path(); assert(downloaded)
  const markdown = readFileSync(downloaded, 'utf8')
  assert(markdown.includes(resultSeed.body)); assert(markdown.includes('SYNTHETIC LIMITATION'))
  assert(markdown.includes('人工尚未确认') || markdown.includes('未确认') || markdown.includes('expert'))
  writeFileSync(join(output, 'synthetic-downloaded-result.md'), markdown)
  await frame.locator('.wb-citations').first().locator('summary').click()
  await frame.getByRole('link', { name: '查看该位置与相邻原文 →' }).first().click()
  await frame.locator('#material-preview').waitFor()
  assert((await frame.locator('#material-preview').textContent())?.includes('Synthetic browser acceptance'))
  await assertCaseHeader()
  report.readableResult = { syntheticFixtureOnly: true, source: resultSeed.source, realModelValidation: false, bodyVisible: true,
    limitationsVisible: true, unverifiedAndUnpublishedAndHumanUnconfirmedSeparated: true, actualMarkdownDownload: true, originalSourceEntry: true }

  // Check the responsive workbench surface at an actual 375px viewport, without claiming to redesign the host shell.
  const mobile = await context.newPage(); await mobile.setViewportSize({ width: 375, height: 900 })
  const mobileChecks = []
  for (const view of ['overview', 'materials', 'progress', 'results', 'questions']) {
    await mobile.goto(root + '/tacit/workbench?' + new URLSearchParams({ case: caseId, view }), { waitUntil: 'domcontentloaded' })
    const size = await mobile.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }))
    assert(size.width === 375 && size.scrollWidth <= size.width + 1, 'Workbench horizontally overflows at 375px: ' + JSON.stringify({ view, ...size }))
    mobileChecks.push({ view, ...size })
    if (view === 'results') await mobile.screenshot({ path: join(output, '08-mobile-375-results.png'), fullPage: true })
  }
  await mobile.close()
  report.mobile = { viewport: 375, surface: 'server-rendered workbench; not a host-shell layout claim', checks: mobileChecks }
  const finalPaused = await (await context.request.get(root + '/orchestrator/api/state', { headers: { 'x-orchestrator-request': '1' } })).json()
  assert.equal(finalPaused.paused, true); assert.equal(gatewayRequests, 0)
  await browser.close(); browser = undefined
  await stop(host); host = undefined
  const db = new DatabaseSync(join(home, 'plugins', 'deeptacit', 'orchestrator.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
    const rows = db.prepare("SELECT value FROM tacit_revision WHERE json_extract(value,'$.kind')='material'").all().map(row => JSON.parse(String(row.value)))
    const materials = rows.map(row => row.value)
    assert(materials.some(material => material.kind === 'txt' && material.regions.some((region: { text: string }) => region.text.includes('Synthetic browser acceptance'))), 'Real text parser output missing')
    const image = materials.find(material => material.kind === 'png' && material.parserVersion && material.regions.some((region: { text: string }) => /SYNTHETIC|ACCEPTANCE/i.test(region.text)))
    assert(image, 'Real OCR did not produce text from the synthetic image')
    report.realTextParserVerified = true; report.realImageParserVerified = true; report.realOcrTextVerified = true
    report.ocrCoverage = image.coverage; report.ocrWarnings = image.warnings; report.ocrRegions = image.regions
    const ledgerTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%call%'").all()
    const counts = Object.fromEntries(ledgerTables.map(({ name }) => [String(name), db.prepare(`SELECT count(*) n FROM "${String(name).replaceAll('"', '""')}"`).get()!.n]))
    report.callLedgerRows = counts
    assert(Object.values(counts).every(count => Number(count) === 0), 'A call ledger contains unexpected rows')
  } finally { db.close() }
  assert.deepEqual(consoleErrors, [], 'The real browser reported JavaScript errors')
  report.passed = true
} catch (error) {
  report.passed = false; report.failure = error instanceof Error ? error.message : String(error)
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally {
  await browser?.close().catch(() => {})
  if (host) await stop(host).catch(error => { report.shutdownError = String(error) })
  await new Promise<void>(ok => gateway.close(() => ok()))
  report.gatewayRequests = gatewayRequests; report.consoleErrors = consoleErrors; report.requestEvents = requestEvents
  report.nativeSettingsWireErrors = settingsWireErrors
  report.gracefulHostStopped = !host || host.exitCode !== null || host.signalCode !== null
  report.packageSha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')
  writeFileSync(join(output, 'host.log'), sanitize(hostLog) + '\n')
  writeFileSync(join(output, 'browser-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ output, report: join(output, 'browser-report.json'), passed: report.passed, gatewayRequests }))
}
