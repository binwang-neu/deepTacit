/** Provision a private pinned Harness profile, then run the shared superAgent host. */
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, realpathSync, renameSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { localConfig } from '../src/tacit/deepseek.ts'
import { restartProtection } from './tacit-host-health.ts'

export async function hostMain(args: string[]) {
  const { values } = parseArgs({ args, options: { state: { type: 'string' }, port: { type: 'string' },
    'input-root': { type: 'string' }, help: { type: 'boolean' }, 'dump-config': { type: 'boolean' }, watchdog: { type: 'boolean' } } })
  if (values.help) { process.stdout.write('DeepTacit shared host: --state <new isolated directory> [--port 4322] [--input-root 业务数据] [--watchdog] [--dump-config]\n'); return }
  const state = resolve(values.state ?? '.artifacts/tacit-shared'), port = Number(values.port ?? 4322)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid host port')
  if (existsSync(join(state, 'tacit.sqlite')) || existsSync(join(state, 'execution', 'execution.sqlite')))
    throw new Error('Use a new state directory. Legacy state requires explicit migration and reconciliation.')
  mkdirSync(state, { recursive: true, mode: 0o700 })
  const binary = join(dirname(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js')
  // Harness/bootstrap files must not pre-populate the plugin-owned data directory.
  // Its lifecycle service creates the ownership sentinel before any domain writes.
  const hostState = state + '.host'
  mkdirSync(hostState, { recursive: true, mode: 0o700 })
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
  const stop = (signal: NodeJS.Signals) => { stopping = true; child?.kill(signal) }
  const interrupt = () => stop('SIGINT'), terminate = () => stop('SIGTERM')
  process.once('SIGINT', interrupt); process.once('SIGTERM', terminate)
  try { for (;;) {
    let bearer: string | undefined, failures = 0, checking = false, hung = false
    let forceStop: ReturnType<typeof setTimeout> | undefined
    child = spawn(process.execPath, [binary, ...argv], { cwd: process.cwd(), env, stdio: values.watchdog ? ['inherit', 'pipe', 'pipe'] : 'inherit' })
    if (values.watchdog) {
      child.stdout!.on('data', chunk => { const text = String(chunk); bearer ??= text.match(/\?token=([^\s]+)/)?.[1]; process.stdout.write(chunk) })
      child.stderr!.on('data', chunk => { const text = String(chunk); bearer ??= text.match(/\?token=([^\s]+)/)?.[1]; process.stderr.write(chunk) })
    }
    const running = child, started = Date.now()
    const audit = (status: string) => {
      const temporary = join(hostState, `supervisor.${process.pid}.tmp`)
      writeFileSync(temporary, JSON.stringify({ status, pid: running.pid, restarts, at: new Date().toISOString() }), { mode: 0o600 })
      renameSync(temporary, join(hostState, 'supervisor.json'))
    }
    audit('running')
    const probe = async (timeout: number) => {
      const response = await fetch(`http://127.0.0.1:${port}/tacit/api/liveness`, {
        headers: { Authorization: 'Bearer ' + bearer }, signal: AbortSignal.timeout(timeout),
      })
      // Any HTTP response means the event loop is serving requests. Status codes
      // reflect authentication or readiness, which are separate from liveness.
      await response.body?.cancel()
    }
    const timer = values.watchdog ? setInterval(async () => {
      if (!bearer || checking || stopping || hung) return
      checking = true
      try {
        await probe(15_000); failures = 0
      } catch (error) {
        if (++failures >= 3 && !stopping) {
          const first = restartProtection(state)
          if (first !== 'idle') {
            audit('restart_deferred_' + first)
            if (failures === 3) process.stderr.write(`[deeptacit-watchdog] Liveness probes failed; restart deferred (${first}). Existing calls and Harness steps remain owned by the host.\n`)
            return
          }
          // An idle cache snapshot can precede a just-claimed Harness turn. Give
          // the owner a final chance to answer and recheck after that interval.
          try { await probe(30_000); failures = 0; audit('running'); return } catch { /* Verify restart protection again. */ }
          if (stopping || running.exitCode !== null || running.signalCode !== null) return
          const protection = restartProtection(state)
          if (protection !== 'idle') {
            audit('restart_deferred_' + protection)
            process.stderr.write(`[deeptacit-watchdog] Restart deferred after the confirmation probe (${protection}).\n`)
            return
          }
          hung = true; audit('unresponsive'); running.kill('SIGTERM')
          const failure = error instanceof Error ? error.name : 'unknown'
          process.stderr.write(`[deeptacit-watchdog] Liveness and confirmation probe failed (${failure}); stopping an idle unresponsive host.\n`)
          forceStop = setTimeout(() => { if (running.exitCode === null && running.signalCode === null) running.kill('SIGKILL') }, 5000)
        }
      } finally { checking = false }
    }, 10000) : undefined
    const code = await new Promise<number>((ok, fail) => { running.once('error', fail); running.once('exit', code => ok(code ?? 1)) })
      .finally(() => { clearInterval(timer); clearTimeout(forceStop) })
    if (stopping || code === 0 && !hung || !values.watchdog) { audit(stopping ? 'stopped_by_operator' : 'exited'); process.exitCode = stopping ? 0 : code; break }
    if (Date.now() - started > 300000) restarts = 0
    if (restarts >= 3) { audit('restart_limit'); process.exitCode = code; break }
    audit('recovering'); await new Promise(resolve => setTimeout(resolve, [1000, 5000, 15000][restarts++]!))
    // SIGKILL cannot release Runtime's proper-lockfile lock. Respect its existing
    // 30s stale interval instead of exhausting restart attempts or stealing a live lock.
    const lock = realpathSync(state) + '.lock', lockDeadline = Date.now() + 31000
    while (!stopping && existsSync(lock) && Date.now() < lockDeadline) {
      let remaining = 0
      try { remaining = statSync(lock).mtimeMs + 30500 - Date.now() } catch { break }
      if (remaining <= 0) break
      audit('waiting_for_state_lock')
      await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)))
    }
    if (stopping) { audit('stopped_by_operator'); break }
  } } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await hostMain(process.argv.slice(2))
}
