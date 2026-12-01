/** Provision a private pinned Harness profile, then run the shared superAgent host. */
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, realpathSync, renameSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { localConfig } from '../src/tacit/deepseek.ts'
import { restartProtection } from './tacit-host-health.ts'
import { legacySupervisorRunning, lockSupervisor } from './tacit-host-supervisor.ts'

const restartDelays = [1000, 5000, 15_000, 60_000, 120_000, 300_000]

export async function hostMain(args: string[]) {
  const { values } = parseArgs({ args, options: { state: { type: 'string' }, port: { type: 'string' },
    'input-root': { type: 'string' }, help: { type: 'boolean' }, 'dump-config': { type: 'boolean' }, watchdog: { type: 'boolean' } } })
  if (values.help) { process.stdout.write('DeepTacit shared host: --state <new isolated directory> [--port 4322] [--input-root 业务数据] [--watchdog] [--dump-config]\n'); return }
  const state = resolve(values.state ?? '.artifacts/tacit-shared'), port = Number(values.port ?? 4322)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid host port')
  if (existsSync(join(state, 'tacit.sqlite')) || existsSync(join(state, 'execution', 'execution.sqlite')))
    throw new Error('Use a new state directory. Legacy state requires explicit migration and reconciliation.')
  mkdirSync(state, { recursive: true, mode: 0o700 })
  // Harness/bootstrap files must not pre-populate the plugin-owned data directory.
  // Its lifecycle service creates the ownership sentinel before any domain writes.
  const hostState = state + '.host'
  mkdirSync(hostState, { recursive: true, mode: 0o700 })
  const alreadyRunning = 'DeepTacit 监护进程已管理此状态目录，请使用现有服务。'
  if (legacySupervisorRunning(hostState)) throw new Error(alreadyRunning)
  let release: () => void
  try { release = lockSupervisor(state) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new Error(alreadyRunning)
    throw error
  }
  try { await runHost(state, hostState, port, values) }
  finally { release() }
}

async function runHost(state: string, hostState: string, port: number, values: { 'input-root'?: string; 'dump-config'?: boolean; watchdog?: boolean }) {
  const binary = join(dirname(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
  const home = join(hostState, 'harness'), profile = join(home, 'profiles', 'deeptacit')
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: home }
  // Development CLI compatibility only: the installed plugin resolves this reference
  // through Harness credentials. Secrets never enter the saved composition patch.
  let modelConfig = {}
  try {
    const model = localConfig()
    env.DEEPTACIT_HOST_MODEL_KEY = model.apiKey
    modelConfig = { modelProvider: model.provider, modelCredentialRef: 'DEEPTACIT_HOST_MODEL_KEY', model: model.model,
      modelApiBase: model.apiBase, modelProtocol: model.protocol, modelSupportsImages: model.supportsImages,
      modelSupportsVideo: model.supportsVideo ?? false, modelContextWindow: model.contextWindow,
      modelMaxOutputTokens: model.maxOutputTokens, modelReasoningEffort: model.reasoningEffort }
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('尚未配置模型 API Key')) throw error
    // A host without a credential remains usable for materials and configuration.
  }
  const run = (argv: string[], visible = false) => new Promise<number>((ok, fail) => {
    const child = spawn(process.execPath, [binary, ...argv], { cwd: process.cwd(), env, stdio: visible ? 'inherit' : 'ignore' })
    child.once('error', fail); child.once('exit', code => code === 0 ? ok(0) : fail(new Error('Harness command failed; inspect the isolated profile configuration')))
  })
  if (!existsSync(join(profile, 'package.json'))) {
    await run(['--profile', 'deeptacit', '--from-default-profile', 'web', '--dump-config'])
  }
  const pkg = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  const target = 'link:' + resolve('.')
  if (pkg.dependencies?.['dsh-superagent']) throw new Error('Legacy plugin is installed in this profile. Use a fresh isolated directory or the documented plugin migration.')
  if (pkg.dependencies?.deeptacit !== target) await run(['plugin', '--profile', 'deeptacit', 'add', target])
  const overlay = join(hostState, 'deeptacit.patch.json')
  writeFileSync(overlay, JSON.stringify([{ id: 'webserver', config: { host: '127.0.0.1', port } },
    { id: 'deeptacit', config: { stateDir: state, inputRoot: resolve(values['input-root'] ?? '业务数据'), ...modelConfig } }], null, 2), { mode: 0o600 })
  const argv = ['--profile', 'deeptacit', '--patch', overlay, '--no-open', ...values['dump-config'] ? ['--dump-config'] : []]
  if (values['dump-config']) { await run(argv, true); return }
  let child: ReturnType<typeof spawn> | undefined, stopping = false, restarts = 0
  const shutdown = new AbortController()
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return
    stopping = true; shutdown.abort()
    if (child?.exitCode === null && child.signalCode === null && !child.killed) child.kill(signal)
  }
  const wait = (ms: number) => new Promise<void>(resolve => {
    if (stopping) { resolve(); return }
    const done = () => { clearTimeout(timer); shutdown.signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    shutdown.signal.addEventListener('abort', done, { once: true })
  })
  const interrupt = () => stop('SIGINT'), terminate = () => stop('SIGTERM')
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate)
  try { for (;;) {
    let failures = 0, checking = false, hung = false, lastStatus: string | undefined, auditFailed = false
    let forceStop: ReturnType<typeof setInterval> | undefined
    const monitor = new AbortController()
    child = spawn(process.execPath, [binary, ...argv], { cwd: process.cwd(), env, stdio: values.watchdog ? ['inherit', 'pipe', 'pipe'] : 'inherit' })
    if (values.watchdog) {
      child.stdout!.on('data', chunk => { process.stdout.write(chunk) })
      child.stderr!.on('data', chunk => { process.stderr.write(chunk) })
    }
    const running = child, started = Date.now()
    const audit = (status: string) => {
      if (lastStatus === status) return
      const temporary = join(hostState, `supervisor.${process.pid}.tmp`)
      try {
        writeFileSync(temporary, JSON.stringify({ status, pid: running.pid, supervisorPid: process.pid, restarts, at: new Date().toISOString() }), { mode: 0o600 })
        renameSync(temporary, join(hostState, 'supervisor.json'))
        lastStatus = status; auditFailed = false
      } catch {
        if (!auditFailed) process.stderr.write('[deeptacit-watchdog] Could not save supervisor status; in-memory monitoring continues.\n')
        auditFailed = true
      }
    }
    const probe = async (timeout: number) => {
      const response = await fetch(`http://127.0.0.1:${port}/tacit/api/liveness`, {
        redirect: 'manual', signal: AbortSignal.any([monitor.signal, AbortSignal.timeout(timeout)]),
      })
      // Any HTTP response means the event loop is serving requests. Status codes
      // reflect authentication or readiness, which are checked by the launcher.
      void response.body?.cancel().catch(() => {})
    }
    const ended = new Promise<number>((ok, fail) => {
      running.on('error', error => {
        if (!values.watchdog) { fail(error); return }
        process.stderr.write('[deeptacit-watchdog] Harness process error; checking process state.\n')
        if (running.pid === undefined) ok(1) // Spawn failed. A failed signal to a live child does not mean it exited.
      })
      running.once('exit', code => ok(code ?? 1))
    })
    audit('running')
    const check = async () => {
      if (checking || stopping || hung || monitor.signal.aborted) return
      checking = true
      try {
        await probe(15_000)
        if (stopping || monitor.signal.aborted) return
        failures = 0; audit('running')
      } catch (error) {
        if (!stopping && !monitor.signal.aborted && ++failures >= 3) {
          const first = restartProtection(state)
          if (first !== 'idle') {
            audit('restart_deferred_' + first)
            if (failures === 3) process.stderr.write(`[deeptacit-watchdog] Liveness probes failed; restart deferred (${first}). Existing calls and Harness steps remain owned by the host.\n`)
            return
          }
          // An idle cache snapshot can precede a just-claimed Harness turn. Give
          // the owner a final chance to answer and recheck after that interval.
          try {
            await probe(30_000)
            if (!stopping && !monitor.signal.aborted) { failures = 0; audit('running') }
            return
          } catch { /* Verify restart protection again. */ }
          if (stopping || monitor.signal.aborted || running.exitCode !== null || running.signalCode !== null) return
          const protection = restartProtection(state)
          if (protection !== 'idle') {
            audit('restart_deferred_' + protection)
            process.stderr.write(`[deeptacit-watchdog] Restart deferred after the confirmation probe (${protection}).\n`)
            return
          }
          hung = true; audit('unresponsive'); running.kill('SIGTERM')
          const failure = error instanceof Error ? error.name : 'unknown'
          process.stderr.write(`[deeptacit-watchdog] Liveness and confirmation probe failed (${failure}); stopping an idle unresponsive host.\n`)
          forceStop = setInterval(() => {
            if (running.exitCode !== null || running.signalCode !== null) return
            const current = restartProtection(state)
            if (current !== 'idle') { audit('restart_deferred_' + current); return }
            if (running.kill('SIGKILL')) clearInterval(forceStop)
          }, 5000)
        }
      } finally { checking = false }
    }
    const timer = values.watchdog ? setInterval(() => {
      void check().catch(() => { process.stderr.write('[deeptacit-watchdog] Liveness check failed unexpectedly; monitoring will retry.\n') })
    }, 10000) : undefined
    const code = await ended.finally(() => { monitor.abort(); clearInterval(timer); clearInterval(forceStop) })
    if (stopping || code === 0 && !hung || !values.watchdog) { audit(stopping ? 'stopped_by_operator' : 'exited'); process.exitCode = stopping ? 0 : code; break }
    if (Date.now() - started > 300000) restarts = 0
    audit(restarts >= 3 ? 'recovering_slow' : 'recovering')
    await wait(restartDelays[Math.min(restarts++, restartDelays.length - 1)]!)
    if (stopping) { audit('stopped_by_operator'); break }
    // SIGKILL cannot release Runtime's proper-lockfile lock. Respect its existing
    // 30s stale interval instead of exhausting restart attempts or stealing a live lock.
    const lock = realpathSync(state) + '.lock', lockDeadline = Date.now() + 31000
    while (!stopping && existsSync(lock) && Date.now() < lockDeadline) {
      let remaining = 0
      try { remaining = statSync(lock).mtimeMs + 30500 - Date.now() } catch { break }
      if (remaining <= 0) break
      audit('waiting_for_state_lock')
      await wait(Math.min(500, remaining))
    }
    if (stopping) { audit('stopped_by_operator'); break }
  } } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await hostMain(process.argv.slice(2))
}
