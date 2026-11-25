/** Install a packaged DeepTacit bundle into an isolated Harness profile and verify lifecycle/authentication and rename upgrades. */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { JSDOM } from 'jsdom'
import { auditPluginPackage } from './tacit-plugin-package.ts'

const PLUGIN = 'deeptacit', LEGACY_PLUGIN = 'dsh-superagent'
const RETENTION_KEY = 'deeptacit-smoke-retention'
const delay = (ms: number) => new Promise(resolveDelay => setTimeout(resolveDelay, ms))
const sanitize = (text: string) => text.replace(/([?&]token=)[^\s&]+/g, '$1<redacted>').slice(-4000)

const freePort = () => new Promise<number>((resolvePort, reject) => {
  const server = createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') return server.close(() => reject(new Error('Could not allocate a test port')))
    const port = address.port
    server.close(error => error ? reject(error) : resolvePort(port))
  })
})

async function runDsh(binary: string, argv: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise<string>((resolveRun, reject) => {
    let output = '', stdout = ''
    const child = spawn(process.execPath, [binary, ...argv], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] })
    const collect = (chunk: Buffer) => { output = (output + String(chunk)).slice(-20000) }
    child.stdout!.on('data', (chunk: Buffer) => { stdout += String(chunk); collect(chunk) })
    child.stderr!.on('data', collect)
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolveRun(stdout) : reject(new Error(`Harness command failed (${code}): ${sanitize(output)}`)))
  })
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const exited = new Promise<boolean>(resolveExit => child.once('exit', () => resolveExit(true)))
  if (await Promise.race([exited, delay(30000).then(() => false)])) return
  child.kill('SIGKILL')
  await new Promise<void>(resolveExit => child.once('exit', () => resolveExit()))
  throw new Error('Harness did not stop gracefully within 30 seconds')
}

interface ProbeResult {
  label: string
  unauthenticatedRoot: number
  authenticatedRoot: number
  pluginStatus: number
  workbench: number
  operations: number
  operationsNonSecret: boolean
  stoppedGracefully: boolean
  internalWorkspacePresent: boolean
  internalWorkspacePaths: string[]
  masterSessionId?: string
  desktopFormSaveVerified: boolean
  sameOriginFormSaveVerified: boolean
  directoryRetryVerified: boolean
}

/** Exercise the real authenticated form path without invoking analysis or a model. Fresh install only. */
async function verifyWorkbenchFormSave(root: string, cookie: string): Promise<void> {
  const savePath = '/tacit/cases/save'
  const headers = { Cookie: cookie }
  const expectStatus = async (response: Response, expected: number, label: string): Promise<void> => {
    const actual = response.status
    await response.body?.cancel()
    if (actual !== expected) throw new Error(`Workbench form ${label}: expected HTTP ${expected}, received ${actual}`)
  }
  const readForm = async (title: string): Promise<URLSearchParams> => {
    const response = await fetch(root + '/tacit/workbench', { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) })
    if (response.status !== 200) {
      await expectStatus(response, 200, 'GET')
      throw new Error('Unreachable form GET status')
    }
    const dom = new JSDOM(await response.text(), { url: root + '/tacit/workbench' })
    try {
      const form = [...dom.window.document.querySelectorAll('form')]
        .find(item => new URL(item.getAttribute('action') ?? '', root).pathname === savePath)
      if (!form || form.method.toLowerCase() !== 'post') throw new Error('Workbench case-save form is missing')
      const action = new URL(form.getAttribute('action')!, root)
      if (action.origin !== root || action.pathname !== savePath || action.search || action.hash)
        throw new Error('Workbench case-save form has an unexpected action')
      const fields = new URLSearchParams()
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="hidden"][name]')) {
        if (input.disabled) continue
        if (fields.has(input.name)) throw new Error('Workbench case-save form has duplicate hidden fields')
        fields.set(input.name, input.value)
      }
      for (const name of ['token', 'key', 'action', 'caseId', 'expectedRevision'])
        if (!fields.has(name)) throw new Error(`Workbench case-save form is missing hidden ${name}`)
      if (!fields.get('token') || !fields.get('key') || fields.get('action') !== 'save'
        || fields.get('caseId') !== '' || fields.get('expectedRevision') !== '0')
        throw new Error('Workbench did not provide a valid new-case form')
      fields.set('title', title)
      fields.set('objective', '验证隔离安装中的真实业务表单保存与材料入口，不调用模型。')
      fields.set('scope', '仅限本次隔离 smoke 合成数据，不涉及真实业务或文件读取。')
      fields.set('note', '隔离 HTTP 表单保存验收；未请求 AI 分析。')
      return fields
    } finally { dom.window.close() }
  }
  const post = (fields: URLSearchParams, requestHeaders: Record<string, string> = headers, path = savePath) =>
    fetch(root + path, { method: 'POST', headers: requestHeaders, body: fields.toString(), redirect: 'manual',
      signal: AbortSignal.timeout(5000) })
  const formHeaders = { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }
  const fields = await readForm('隔离验收 · 桌面来源转发业务')

  // Rejects must run before the successful write, with no dependency on a prior receipt.
  await expectStatus(await post(fields, { 'Content-Type': 'application/x-www-form-urlencoded' }), 401, 'without authentication')
  const wrongToken = new URLSearchParams(fields); wrongToken.set('token', 'invalid-smoke-token')
  await expectStatus(await post(wrongToken, formHeaders), 400, 'with an invalid token')
  const missingToken = new URLSearchParams(fields); missingToken.delete('token')
  await expectStatus(await post(missingToken, formHeaders), 400, 'without a token')
  await expectStatus(await post(fields, { ...formHeaders, Origin: 'https://foreign.example' }), 403, 'with a foreign Origin')
  await expectStatus(await post(fields, { ...formHeaders, Origin: 'null' }), 403, 'with an opaque Origin')
  await expectStatus(await post(fields, { ...formHeaders, 'Sec-Fetch-Site': 'cross-site' }), 403, 'with cross-site Fetch Metadata')
  await expectStatus(await post(fields, formHeaders, savePath + '?smoke=desktop'), 400, 'with a query-string write path')

  const saveAndRead = async (input: URLSearchParams, title: string, origin?: string): Promise<string> => {
    const requestHeaders = { ...formHeaders, ...(origin ? { Origin: origin } : {}) }
    const response = await post(input, requestHeaders)
    const location = response.headers.get('location')
    await expectStatus(response, 303, origin ? 'same-origin save' : 'desktop forwarded save without Origin')
    if (!location) throw new Error('Workbench save did not redirect to the saved business')
    const target = new URL(location, root)
    if (target.origin !== root || target.pathname !== '/tacit/workbench' || !target.searchParams.get('case'))
      throw new Error('Workbench save returned an unexpected business redirect')
    const repeated = await post(input, requestHeaders)
    const repeatedLocation = repeated.headers.get('location')
    await expectStatus(repeated, 303, 'idempotent repeated save')
    if (repeatedLocation !== location) throw new Error('Repeated workbench form submission created a different business')
    const page = await fetch(target, { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) })
    if (page.status !== 200) {
      await expectStatus(page, 200, 'saved business GET')
      throw new Error('Unreachable saved business GET status')
    }
    const dom = new JSDOM(await page.text(), { url: target.href })
    try {
      const document = dom.window.document
      if (document.querySelector('#case-setup h2')?.textContent !== title
        || !document.body.textContent?.includes(input.get('objective')!)
        || !document.body.textContent?.includes(input.get('scope')!)
        || !document.body.textContent?.includes('下一步：整理这个业务的材料'))
        throw new Error('Saved workbench page does not show the business and next-step material guidance')
    } finally { dom.window.close() }
    return target.searchParams.get('case')!
  }
  // Mirrors desktop main's trusted forwarding: the valid host cookie is present,
  // while Origin and Sec-Fetch-Site have been stripped by the carrier.
  const desktopCase = await saveAndRead(fields, '隔离验收 · 桌面来源转发业务')
  const browserFields = await readForm('隔离验收 · 普通浏览器业务')
  const browserCase = await saveAndRead(browserFields, '隔离验收 · 普通浏览器业务', root)
  if (browserCase === desktopCase) throw new Error('Distinct workbench form keys did not create distinct businesses')

  // A deliberately nonexistent synthetic directory must recover without parsing material or calling a model.
  const investigationTarget = '/tacit/workbench/investigation?case=' + encodeURIComponent(desktopCase)
  const investigation = await fetch(root + investigationTarget, { headers, signal: AbortSignal.timeout(5000) })
  if (!investigation.ok) throw new Error('Investigation form GET failed')
  const document = new JSDOM(await investigation.text()).window.document
  const form = document.querySelector<HTMLFormElement>('form[action="/tacit/investigation/start"]')
  if (!form || !form.textContent?.includes('请勿重复提交')) throw new Error('Investigation form lacks preparation feedback')
  const retryFields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[name]')].map(input => [input.name, input.value]))
  const syntheticDirectory = '/deeptacit-smoke-nonexistent/聊天 & 附件 <合成>'
  retryFields.set('directory', syntheticDirectory)
  const failed = await post(retryFields, formHeaders, '/tacit/investigation/start')
  const failedHtml = await failed.text()
  if (failed.status !== 400 || !failed.headers.get('content-type')?.includes('text/html')
    || !failed.headers.get('content-security-policy')?.includes("script-src 'none'"))
    throw new Error('Directory preparation error did not return a protected HTML recovery page')
  const recovery = new JSDOM(failedHtml).window.document
  if (recovery.querySelector('main[data-tacit-submit-error]')?.getAttribute('data-tacit-return-target') !== investigationTarget
    || recovery.querySelector<HTMLInputElement>('input[name="directory"]')?.value !== syntheticDirectory
    || !recovery.querySelector('[role="alert"]')?.textContent
    || recovery.querySelector('script'))
    throw new Error('Directory recovery page lost the directory, error, safe navigation target or script-free boundary')
  document.defaultView?.close(); recovery.defaultView?.close()
}

async function bootAndProbe(options: {
  binary: string; env: NodeJS.ProcessEnv; profile: string; overlay: string; port: number; pluginEnabled: boolean; label: string
  allowLegacyWorkspace?: boolean
}): Promise<ProbeResult> {
  let output = '', bearer: string | undefined, cookie: string | undefined, exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  const child = spawn(process.execPath, [options.binary, '--profile', options.profile, '--patch', options.overlay, '--no-open'],
    { cwd: process.cwd(), env: options.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const collect = (chunk: Buffer) => {
    const text = String(chunk)
    output = (output + text).slice(-40000)
    const encoded = text.match(/[?&]token=([^\s&]+)/)?.[1]
    if (encoded) bearer = decodeURIComponent(encoded)
  }
  child.stdout!.on('data', collect); child.stderr!.on('data', collect)
  child.once('exit', (code, signal) => { exit = { code, signal } })
  try {
    const deadline = Date.now() + 90000
    let authenticatedRoot = 0, unauthenticatedRoot = 0, pluginStatus = 0, workbench = 0, operations = 0, operationsNonSecret = false
    let ready = false, masterSessionId: string | undefined
    while (Date.now() < deadline) {
      if (exit) throw new Error(`Harness exited before readiness (${exit.code ?? exit.signal}): ${sanitize(output)}`)
      if (!bearer) { await delay(100); continue }
      try {
        const root = `http://127.0.0.1:${options.port}`
        const unauthenticated = await fetch(root + '/', { redirect: 'manual', signal: AbortSignal.timeout(2000) })
        unauthenticatedRoot = unauthenticated.status; await unauthenticated.body?.cancel()
        if (!cookie) {
          const bootstrap = await fetch(root + '/?token=' + encodeURIComponent(bearer), { redirect: 'manual', signal: AbortSignal.timeout(3000) })
          cookie = bootstrap.headers.get('set-cookie')?.split(';', 1)[0]
          await bootstrap.body?.cancel()
        }
        if (!cookie) { await delay(100); continue }
        const headers = { Cookie: cookie }
        const authenticated = await fetch(root + '/', { headers, redirect: 'manual', signal: AbortSignal.timeout(3000) })
        authenticatedRoot = authenticated.status; await authenticated.body?.cancel()
        const status = await fetch(root + '/tacit/api/status', { headers, signal: AbortSignal.timeout(3000) })
        pluginStatus = status.status; await status.body?.cancel()
        const page = await fetch(root + '/tacit/workbench', { headers, redirect: 'manual', signal: AbortSignal.timeout(3000) })
        workbench = page.status; await page.body?.cancel()
        const operationStatus = await fetch(root + '/orchestrator/api/operations', { headers: { ...headers, 'x-orchestrator-request': '1' },
          signal: AbortSignal.timeout(3000) })
        operations = operationStatus.status
        const operationText = await operationStatus.text()
        operationsNonSecret = false
        if (operationStatus.ok) {
          const view = JSON.parse(operationText) as { model?: { credential?: { reference?: string; state?: string } };
            data?: { schemas?: { domain?: { current?: number }; skills?: { current?: number } } } }
          operationsNonSecret = view.model?.credential?.reference === 'DEEPSEEK_API_KEY' && view.model.credential.state === 'configured'
            && view.data?.schemas?.domain?.current === 2 && view.data.schemas.skills?.current === 6
            && !operationText.includes('deeptacit-isolated-smoke-placeholder')
        }
        let runtimeReady = !options.pluginEnabled
        if (options.pluginEnabled) {
          const state = await fetch(root + '/orchestrator/api/state', { headers: { ...headers, 'x-orchestrator-request': '1' },
            signal: AbortSignal.timeout(3000) })
          if (state.ok) {
            const view = await state.json() as { masterId?: string; health?: { runtime?: { state?: string } } }
            masterSessionId = view.masterId
            runtimeReady = view.health?.runtime?.state === 'ready' && typeof masterSessionId === 'string' && !!masterSessionId
          } else await state.body?.cancel()
        }
        const authProtected = unauthenticatedRoot === 401
        const rootReady = authenticatedRoot === 200
        const pluginReady = options.pluginEnabled ? pluginStatus === 200 && workbench === 200 && operations === 200 && operationsNonSecret && runtimeReady
          : pluginStatus === 404 && workbench === 404 && operations === 404
        if (authProtected && rootReady && pluginReady) { ready = true; break }
      } catch { /* Host is still starting; do not inspect its registry until readiness is proven. */ }
      await delay(250)
    }
    if (!ready)
      throw new Error(`Harness did not become ready (${options.label}): unauthenticated=${unauthenticatedRoot}, authenticated=${authenticatedRoot}, status=${pluginStatus}, workbench=${workbench}, operations=${operations}, nonSecret=${operationsNonSecret}; ${sanitize(output)}`)
    // Run writes outside the readiness retry loop: an assertion failure must fail
    // acceptance immediately, not be treated as a Host that is still starting.
    const desktopFormSaveVerified = options.pluginEnabled && options.label === 'installed'
    if (desktopFormSaveVerified) {
      if (!cookie) throw new Error('Authenticated cookie is unavailable for the workbench form probe')
      await verifyWorkbenchFormSave(`http://127.0.0.1:${options.port}`, cookie)
    }
    await stop(child)
    // Read persisted workspace state only after successful readiness and graceful shutdown.
    const home = options.env.DSH_HOME!
    const workspaceState = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8')) as {
      tables: { workspaces: Record<string, { path: string }> }
    }
    const internalPaths = [join(home, 'plugins', PLUGIN), join(home, 'plugins', LEGACY_PLUGIN)]
    const internalWorkspacePaths = Object.values(workspaceState.tables.workspaces)
      .map(workspace => workspace.path).filter(path => internalPaths.includes(path))
    // 0.2.0 registered the old state directory, whereas 0.2.1 already removed it.
    // Both are valid pre-upgrade inputs; no other phase may expose either path.
    if (internalWorkspacePaths.some(path => !options.allowLegacyWorkspace || path !== internalPaths[1]))
      throw new Error(`Unexpected internal workspace registration (${options.label}): ${internalWorkspacePaths.join(', ')}`)
    return { label: options.label, unauthenticatedRoot, authenticatedRoot, pluginStatus, workbench, operations, operationsNonSecret,
      stoppedGracefully: true, internalWorkspacePresent: !!internalWorkspacePaths.length, internalWorkspacePaths,
      desktopFormSaveVerified, sameOriginFormSaveVerified: desktopFormSaveVerified, directoryRetryVerified: desktopFormSaveVerified,
      ...(masterSessionId ? { masterSessionId } : {}) }
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      try { await stop(child) } catch { /* Report the original failure. */ }
    }
    throw error
  }
}

interface RetainedSnapshot { masterSessionId: string; marker: string; domainTables: Record<string, string> }
/** Seed one isolated-test record and snapshot old domain rows while no Host is running. */
function retentionSnapshot(state: string, seed = false): RetainedSnapshot {
  const path = join(state, 'orchestrator.sqlite')
  if (!existsSync(path)) throw new Error(`Host-managed plugin database was not created: ${path}`)
  const db = new DatabaseSync(path, { readOnly: !seed })
  try {
    const master = db.prepare("SELECT value FROM kv WHERE key='master-id'").get()
    const masterSessionId: unknown = master && JSON.parse(String(master.value))
    if (typeof masterSessionId !== 'string' || !masterSessionId) throw new Error('Persisted orchestrator Session id is missing')
    if (seed) db.prepare('INSERT INTO kv(key, value) VALUES(?, ?)').run(RETENTION_KEY,
      JSON.stringify({ source: 'isolated-smoke', state, masterSessionId, preserved: true }))
    const marker = db.prepare('SELECT value FROM kv WHERE key=?').get(RETENTION_KEY)
    if (!marker) throw new Error('Retained smoke record is missing')
    const domainTables: Record<string, string> = {}
    for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'tacit_%' ORDER BY name").all()) {
      const name = String(row.name)
      const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all().map(value => JSON.stringify(value)).sort()
      domainTables[name] = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    }
    return { masterSessionId, marker: String(marker.value), domainTables }
  } finally { db.close() }
}

function requireRetained(state: string, before: RetainedSnapshot, probe?: ProbeResult): void {
  const current = retentionSnapshot(state)
  if (current.masterSessionId !== before.masterSessionId || current.marker !== before.marker)
    throw new Error('Retained data or orchestrator Session id changed')
  for (const [table, digest] of Object.entries(before.domainTables)) {
    if (current.domainTables[table] !== digest) throw new Error(`Retained domain rows changed in ${table}`)
  }
  if (probe && probe.masterSessionId !== before.masterSessionId) throw new Error('Host did not resume the original orchestrator Session')
}

export async function smokeMain(args: string[]) {
  const { values } = parseArgs({ args, options: { package: { type: 'string' }, 'upgrade-from': { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean' } } })
  if (values.help || !values.package) {
    process.stdout.write('Install and lifecycle-test deeptacit: --package <new.tgz> [--upgrade-from <dsh-superagent.tgz>] [--output <new-directory>]\n')
    if (!values.package) process.exitCode = values.help ? 0 : 2
    return
  }
  const tarball = resolve(values.package)
  if (!existsSync(tarball)) throw new Error(`Plugin package does not exist: ${tarball}`)
  const expectedPackage = auditPluginPackage(tarball).package
  const upgradeFrom = values['upgrade-from'] ? resolve(values['upgrade-from']) : undefined
  if (upgradeFrom && !existsSync(upgradeFrom)) throw new Error(`Upgrade source package does not exist: ${upgradeFrom}`)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const output = resolve(values.output ?? `.artifacts/deeptacit-plugin-smoke-${stamp}`)
  if (existsSync(output)) throw new Error(`Smoke output must be a new directory: ${output}`)
  mkdirSync(output, { recursive: true, mode: 0o700 })
  const input = join(output, 'empty-input'), home = join(output, 'harness')
  const freshState = join(home, 'plugins', PLUGIN), legacyState = join(home, 'plugins', LEGACY_PLUGIN)
  const state = upgradeFrom ? legacyState : freshState
  mkdirSync(input, { recursive: true, mode: 0o700 })
  const profile = 'deeptacit-plugin-smoke'
  const profileRoot = join(home, 'profiles', profile)
  const binary = join(dirname(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
  const env = { ...process.env, DSH_HOME: home, DEEPSEEK_API_KEY: 'deeptacit-isolated-smoke-placeholder' }
  const dependencies = () => (JSON.parse(readFileSync(join(profileRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }).dependencies ?? {}
  const requireDependency = (name: string): string => {
    const installed = dependencies()[name]
    if (!installed || installed.startsWith('link:')) throw new Error(`Profile did not install ${name} from a tarball: ${installed ?? 'missing'}`)
    return installed
  }
  const requireNewOnly = () => {
    const installed = requireDependency(PLUGIN)
    if (Object.hasOwn(dependencies(), LEGACY_PLUGIN)) throw new Error('Legacy plugin dependency is still installed alongside deeptacit')
    return installed
  }
  const requireStateLocation = () => {
    if (!existsSync(join(state, 'orchestrator.sqlite'))) throw new Error('Expected retained database does not exist')
    if (existsSync(join(upgradeFrom ? freshState : legacyState, 'orchestrator.sqlite')))
      throw new Error('Plugin created a second database instead of using the expected default state directory')
  }
  await runDsh(binary, ['--profile', profile, '--from-default-profile', 'web', '--dump-config'], env)
  let port = await freePort()
  while (port === 4321 || port === 4322) port = await freePort()
  const enabledOverlay = join(output, 'enabled.patch.json'), disabledOverlay = join(output, 'disabled.patch.json')
  const removedOverlay = join(output, 'removed.patch.json'), legacyOverlay = join(output, 'legacy.patch.json')
  const webserver = { id: 'webserver', config: { host: '127.0.0.1', port } }
  for (const [path, rows] of [
    [enabledOverlay, [webserver, { id: PLUGIN, config: { inputRoot: input } }]],
    [disabledOverlay, [webserver, { id: PLUGIN, disabled: true }]],
    [removedOverlay, [webserver]],
    [legacyOverlay, [webserver, { id: LEGACY_PLUGIN, config: { inputRoot: input } }]],
  ] as const) writeFileSync(path, JSON.stringify(rows, null, 2) + '\n', { mode: 0o600 })
  const checks: ProbeResult[] = []
  let retained: RetainedSnapshot | undefined
  if (upgradeFrom) {
    await runDsh(binary, ['plugin', '--profile', profile, 'add', upgradeFrom], env)
    requireDependency(LEGACY_PLUGIN)
    const before = await bootAndProbe({ binary, env, profile, overlay: legacyOverlay, port, pluginEnabled: true,
      label: 'pre-upgrade', allowLegacyWorkspace: true })
    checks.push(before)
    // The old Host has stopped and its real sentinel/database exist. Keep both in place.
    const sentinel = JSON.parse(readFileSync(join(legacyState, '.deeptacit-data.json'), 'utf8')) as { plugin?: string }
    if (sentinel.plugin !== LEGACY_PLUGIN) throw new Error('Old package did not create a valid legacy ownership sentinel')
    retained = retentionSnapshot(state, true)
    if (before.masterSessionId !== retained.masterSessionId) throw new Error('Old Host Session does not match persisted Session id')
    await runDsh(binary, ['plugin', '--profile', profile, 'remove', LEGACY_PLUGIN], env)
    if (Object.hasOwn(dependencies(), LEGACY_PLUGIN)) throw new Error('Uninstall did not remove the legacy dependency')
    requireRetained(state, retained)
  }
  await runDsh(binary, ['plugin', '--profile', profile, 'add', tarball], env)
  let installed = requireNewOnly()
  const initial = await bootAndProbe({ binary, env, profile, overlay: enabledOverlay, port, pluginEnabled: true,
    label: upgradeFrom ? 'upgraded' : 'installed' })
  checks.push(initial)
  requireStateLocation()
  if (!retained) retained = retentionSnapshot(state, true)
  requireRetained(state, retained, initial)
  checks.push(await bootAndProbe({ binary, env, profile, overlay: disabledOverlay, port, pluginEnabled: false, label: 'disabled' }))
  requireRetained(state, retained)
  await runDsh(binary, ['plugin', '--profile', profile, 'remove', PLUGIN], env)
  if (Object.hasOwn(dependencies(), PLUGIN) || Object.hasOwn(dependencies(), LEGACY_PLUGIN)) throw new Error('Uninstalled plugin dependency remains')
  checks.push(await bootAndProbe({ binary, env, profile, overlay: removedOverlay, port, pluginEnabled: false, label: 'uninstalled' }))
  requireRetained(state, retained)
  await runDsh(binary, ['plugin', '--profile', profile, 'add', tarball], env)
  installed = requireNewOnly()
  for (const label of ['re-enabled', 'restarted']) {
    const probe = await bootAndProbe({ binary, env, profile, overlay: enabledOverlay, port, pluginEnabled: true, label })
    checks.push(probe)
    requireRetained(state, retained, probe)
    requireStateLocation()
  }
  const db = new DatabaseSync(join(state, 'orchestrator.sqlite'), { readOnly: true })
  let versions: { domain: unknown; skills: unknown }
  try {
    versions = { domain: db.prepare("SELECT value FROM tacit_domain_meta WHERE key='schema'").get()!.value,
      skills: db.prepare("SELECT value FROM tacit_domain_meta WHERE key='skills_schema'").get()!.value }
  } finally { db.close() }
  if (versions.domain !== '2' || versions.skills !== '6') throw new Error(`Unexpected retained schema versions: ${JSON.stringify(versions)}`)
  const installedManifest = JSON.parse(readFileSync(join(profileRoot, 'node_modules', PLUGIN, 'package.json'), 'utf8')) as {
    name?: string; version?: string; bin?: Record<string, string>
  }
  if (installedManifest.name !== expectedPackage.name || installedManifest.version !== expectedPackage.version
    || installedManifest.bin?.['deeptacit-data'] !== './lib/data-cli.js') throw new Error('New plugin package identity or deeptacit-data CLI is incorrect')
  const installedDataCli = join(profileRoot, 'node_modules', PLUGIN, 'lib', 'data-cli.js')
  const retainedExport = join(output, 'retained-export.sqlite')
  const cliStatus = JSON.parse(await runDsh(installedDataCli, ['status'], env)) as { stateDir?: string; ownership?: string }
  if (cliStatus.stateDir !== state || cliStatus.ownership !== 'valid') throw new Error('Installed deeptacit-data CLI did not resolve the retained state directory')
  await runDsh(installedDataCli, ['export', '--target', retainedExport], env)
  if (!existsSync(retainedExport)) throw new Error('Installed retained-data CLI did not export the database')
  const report = {
    schema: 'deeptacit.plugin-smoke.v4', generatedAt: new Date().toISOString(), package: tarball, ...(upgradeFrom ? { upgradeFrom } : {}), profile,
    isolatedState: state, stateOwnership: upgradeFrom ? '$DSH_HOME/plugins/dsh-superagent (retained in place)' : '$DSH_HOME/plugins/deeptacit',
    emptyInputRoot: input, hostPort: port, dedicatedPort4322: false, installedDependency: installed,
    packageName: PLUGIN, packageVersion: installedManifest.version, legacyDependencyAbsent: true,
    versions, retainedAfterDisable: true, retainedAfterUninstall: true, retainedDataVerified: true,
    masterSessionId: retained.masterSessionId, masterSessionRetained: true, stateReusedWithoutMove: !!upgradeFrom,
    installedDataCli: { command: 'deeptacit-data', path: installedDataCli, defaultStateResolved: true, status: true, export: true, exportPath: retainedExport },
    checks, realPilotWritten: false,
  }
  const reportPath = join(output, 'smoke-report.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  process.stdout.write(JSON.stringify({ output, report: reportPath, checks: checks.map(check => check.label) }) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await smokeMain(process.argv.slice(2))
