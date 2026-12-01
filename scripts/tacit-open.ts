/** Trusted local launcher. Authentication remains a native root-token exchange, never a public recovery API. */
import { parseArgs } from 'node:util'
import { spawn } from 'node:child_process'
import { lstatSync, readFileSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lockSync } from 'proper-lockfile'
import { workspaceTarget, WORKBENCH } from '../src/tacit/platform-navigation.ts'
import { legacySupervisorRunning, supervisorLocked } from './tacit-host-supervisor.ts'

export interface BrowserEntry { schema: 'deeptacit.browser-entry.v1'; origin: string; loginUrl: string; pid: number; inputRoot: string; trialInputRoots: string }
export function readBrowserEntry(state: string, port: number): BrowserEntry | undefined {
  const file = join(state + '.host', 'browser-entry.json')
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768 || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) return
    const entry: BrowserEntry = JSON.parse(readFileSync(file, 'utf8')), origin = 'http://127.0.0.1:' + port
    const url = new URL(entry.loginUrl)
    if (entry.schema !== 'deeptacit.browser-entry.v1' || entry.origin !== origin || url.origin !== origin || url.pathname !== '/' || url.username || url.password || url.hash
      || url.searchParams.getAll('token').length !== 1 || !url.searchParams.get('token') || [...url.searchParams.keys()].some(key => key !== 'token')
      || typeof entry.inputRoot !== 'string' || typeof entry.trialInputRoots !== 'string') return
    return entry
  } catch { return }
}
export async function verifyBrowserEntry(entry: BrowserEntry, transport: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await transport(entry.loginUrl, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
    const cookies = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    await response.body?.cancel()
    if (response.status !== 303 || !cookies) return false
    const status = await transport(entry.origin + '/tacit/api/liveness', { headers: { Cookie: cookies }, redirect: 'error', signal: AbortSignal.timeout(4000) })
    if (!status.ok) { await status.body?.cancel(); return false }
    const value = await status.json()
    return value?.alive === true && value.runtime === 'superagent+harness'
  } catch { return false }
}
export function browserHandoff(entry: BrowserEntry, target: string): string {
  const checked = workspaceTarget(target)
  if (!checked) throw new Error('工作台位置无效；没有打开外部页面。')
  const url = new URL(entry.loginUrl); url.searchParams.set('tacit', checked)
  const escaped = url.href.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=' + escaped + '"><title>正在打开 DeepTacit</title><p>正在连接本机工作台…</p><p><a rel="noreferrer" href="' + escaped + '">打开 DeepTacit</a></p></html>'
}
function listenerState(port: number): Promise<'listening' | 'closed' | 'unknown'> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 1500 })
    const done = (state: 'listening' | 'closed' | 'unknown') => { socket.destroy(); resolve(state) }
    socket.once('connect', () => done('listening'))
    socket.once('timeout', () => done('unknown'))
    socket.once('error', error => done((error as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'closed' : 'unknown'))
  })
}
export async function openMain(args: string[]) {
  const { values } = parseArgs({ args, options: { state: { type: 'string', default: '.artifacts/work-context-pilot-20261111/state' },
    port: { type: 'string', default: '4324' }, target: { type: 'string', default: WORKBENCH }, check: { type: 'boolean' }, prepare: { type: 'boolean' }, 'no-start': { type: 'boolean' }, help: { type: 'boolean' } } })
  if (values.help) { console.log('DeepTacit 本机入口：[--state <目录>] [--port 4324] [--target <工作台位置>] [--check] [--prepare] [--no-start]。登录信息仅写入本机私有文件，不输出 Token。'); return }
  const state = resolve(values.state!), port = Number(values.port), target = workspaceTarget(values.target!)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !target) throw new Error('入口参数无效')
  const directory = state + '.host'; mkdirSync(directory, { recursive: true, mode: 0o700 })
  let release: () => void
  try { release = lockSync(directory, { lockfilePath: join(directory, '.opening.lock'), stale: 30000, retries: 0 }) }
  catch { throw new Error('DeepTacit 启动入口正在处理，请稍后重试；不会重复启动服务。') }
  try {
    let entry = readBrowserEntry(state, port)
    if (!entry || !await verifyBrowserEntry(entry)) {
      const listener = await listenerState(port)
      if (listener === 'listening') {
        await new Promise(resolve => setTimeout(resolve, 350))
        entry = readBrowserEntry(state, port)
        if (!entry || !await verifyBrowserEntry(entry)) throw new Error('DT 端口仍在监听，但已认证的工作台请求未能完成。请稍后重试；不会重启或打断任务。')
      } else {
        if (listener === 'unknown') throw new Error('暂时无法确认 DT 是否已停止。请稍后重试；不会重复启动。')
        if (supervisorLocked(state) || legacySupervisorRunning(directory))
          throw new Error('DeepTacit 监护进程仍在恢复服务，请稍后重试。不会启动第二个进程。')
        if (values['no-start'] || values.check) throw new Error('DeepTacit 服务尚未启动。')
        const log = join(directory, 'launcher.log'), { openSync, closeSync } = await import('node:fs')
        const descriptor = openSync(log, 'a', 0o600); chmodSync(log, 0o600)
        try {
          const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/tacit-host.ts', '--state', state, '--port', String(port),
            '--input-root', entry?.inputRoot ?? resolve('业务数据'), '--watchdog'], { cwd: resolve('.'), detached: true, stdio: ['ignore', descriptor, descriptor],
            env: { ...process.env, ...entry?.trialInputRoots ? { DEEPTACIT_TRIAL_INPUT_ROOTS: entry.trialInputRoots } : {} } })
          await new Promise<void>((ok, fail) => { child.once('spawn', ok); child.once('error', () => fail(new Error('无法启动 DeepTacit，请检查本机运行环境。'))) }); child.unref()
        } finally { closeSync(descriptor) }
        const deadline = Date.now() + 25000
        for (;;) {
          entry = readBrowserEntry(state, port)
          if (entry && await verifyBrowserEntry(entry)) break
          if (Date.now() >= deadline) throw new Error('服务仍在准备，请稍后重新打开启动入口；现有服务不会被强制结束。')
          await new Promise(resolve => setTimeout(resolve, 300))
        }
      }
    }
    if (values.check) { console.log(JSON.stringify({ ready: true, authenticated: true, origin: entry.origin, taskExecutionChanged: false })); return }
    // Launch a 0600 local handoff, so neither process arguments nor console output contain the login token.
    const file = join(directory, 'open-deeptacit.html'); writeFileSync(file, browserHandoff(entry, target), { mode: 0o600 }); chmodSync(file, 0o600)
    if (values.prepare) { console.log(JSON.stringify({ ready: true, authenticated: true, handoffFile: file, taskExecutionChanged: false })); return }
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open'
    const child = spawn(command, [pathToFileURL(file).href], { stdio: 'ignore', shell: false })
    await new Promise<void>((ok, fail) => { child.once('error', () => fail(new Error('未能打开浏览器，请重新运行启动入口。'))); child.once('exit', code => code === 0 ? ok() : fail(new Error('浏览器没有打开，请检查本机默认浏览器。'))) })
    console.log('DeepTacit 已通过本机安全入口打开。登录不会自动恢复已停止的业务任务。')
  } finally { release() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  openMain(process.argv.slice(2)).catch(error => { console.error(error instanceof Error ? error.message : 'DeepTacit 入口打开失败'); process.exitCode = 1 })
}
