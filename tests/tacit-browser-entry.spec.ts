import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, statSync, readFileSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { lockSync } from 'proper-lockfile'
import type { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { installBrowserEntry } from '../src/tacit/domain/browser-entry.ts'
import { BROWSER_RECOVERY_WORKER, browserRecoveryWorker, injectBrowserRecovery } from '../src/tacit/domain/browser-recovery.ts'
import { readBrowserEntry, verifyBrowserEntry, browserHandoff, openMain } from '../scripts/tacit-open.ts'

let root: string, state: string, origin: string, port: number, routes: WebRoute[], authorize: ReturnType<typeof vi.fn>, release: () => void
let server: ReturnType<typeof createServer>
const secret = 'test-native-launch-token', cookie = 'test-signed-cookie=not-a-real-credential'
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'tacit-browser-entry-')); state = join(root, 'state'); routes = []
  server = createServer(async (req, res) => {
    const route = routes.find(route => route.path === new URL(req.url!, origin).pathname)
    if (route) return route.handler(req, res)
    if (req.url === '/tacit/api/liveness') {
      res.writeHead(req.headers.cookie === cookie ? 200 : 401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify(req.headers.cookie === cookie ? { alive: true, runtime: 'superagent+harness' } : { error: 'authentication required' }))
    }
    // Native static owner authenticates independently; this fixture does not serve an app to anonymous callers.
    if (req.url?.startsWith('/index.html') && req.headers.cookie === cookie) { res.writeHead(200); res.end('native-index'); return }
    res.writeHead(401); res.end('native-unauthorized')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port; origin = 'http://127.0.0.1:' + port
  authorize = vi.fn((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url!, origin)
    if (url.searchParams.has('token')) {
      if (url.searchParams.getAll('token').length === 1 && url.searchParams.get('token') === secret && req.method === 'GET') {
        res.writeHead(303, { 'set-cookie': cookie + '; Max-Age=2592000; HttpOnly; SameSite=Strict; Path=/', location: './' }); res.end(); return false
      }
    } else if (req.headers.cookie === cookie) return true
    res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }); res.end('native authentication required'); return false
  })
  const ctx = { connection: { authorizeIndex: authorize, authenticatedUrl: () => origin + '/?token=' + secret }, webServer: { port, protocol: 'http:', register: (route: WebRoute) => {
    routes.push(route); return () => { routes.splice(routes.indexOf(route), 1) }
  }, tapIndex: () => () => {} } } as unknown as Context
  release = installBrowserEntry(ctx, state, root)
})
afterEach(async () => { release(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks() })

test('anonymous and expired sessions receive a Chinese recovery page with preserved case, but no token, cookie or business access', async () => {
  for (const headers of [{}, { Cookie: 'expired=invalid' }] as Record<string, string>[]) {
    const response = await fetch(origin + '/?' + new URLSearchParams({ tacit: '/tacit/workbench?case=kept&view=overview#conversation' }), { headers })
    const html = await response.text()
    expect(response.status).toBe(401); expect(response.headers.get('content-type')).toContain('text/html')
    expect(html).toContain('需要重新登录'); expect(html).toContain('pnpm tacit:open'); expect(html).toContain('case%3Dkept')
    expect(html).not.toContain(secret); expect(html).not.toContain(cookie); expect(html).not.toContain(root)
    expect(response.headers.get('set-cookie')).toBeNull(); expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  }
  expect((await fetch(origin + '/tacit/api/liveness')).status).toBe(401)
  expect((await fetch(origin + '/browser-entry.json')).status).toBe(401)
  expect((await fetch(origin + '/open-deeptacit.html')).status).toBe(401)
})

test('official root exchange retains native cookie flags, removes token and preserves only a safe local target', async () => {
  const target = '/tacit/workbench?case=exact&view=skills#skill-reader'
  const response = await fetch(origin + '/?' + new URLSearchParams({ token: secret, tacit: target, tacitSession: 'worker-exact-session' }), { redirect: 'manual' })
  expect(authorize).toHaveBeenCalledOnce(); expect(response.status).toBe(303)
  expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict')
  const next = response.headers.get('location')!
  expect(new URL(next, origin).searchParams.get('tacitSession')).toBe('worker-exact-session'); expect(next).not.toContain(secret); expect(new URL(next, origin).searchParams.get('tacit')).toBe(target)
  const clean = await fetch(origin + next, { headers: { Cookie: cookie }, redirect: 'manual' })
  expect(clean.status).toBe(303); expect(clean.headers.get('location')).toContain('/index.html?')
  const entryLocation = clean.headers.get('location')!
  expect(new URL(entryLocation, origin).searchParams.get('dtBoot')).toMatch(/^[a-f0-9-]{36}$/)
  const repeated = await fetch(origin + next, { headers: { Cookie: cookie }, redirect: 'manual' })
  expect(repeated.headers.get('location')).toBe(entryLocation)
  const app = await fetch(origin + entryLocation, { headers: { Cookie: cookie } })
  expect(await app.text()).toBe('native-index')
  const external = await fetch(origin + '/?tacit=https%3A%2F%2Fevil.invalid', { headers: { Cookie: cookie }, redirect: 'manual' })
  expect(new URL(external.headers.get('location')!, origin).searchParams.get('tacit')).toBe('/tacit/workbench')
})

test('invalid, duplicate and stale launch tokens stay rejected; HEAD never leaks the recovery body; non-GET cannot exchange credentials', async () => {
  for (const query of ['token=stale', 'token=' + secret + '&token=stale']) {
    const response = await fetch(origin + '/?' + query, { redirect: 'manual' })
    expect(response.status).toBe(401); expect(response.headers.get('set-cookie')).toBeNull(); expect(await response.text()).not.toContain(secret)
  }
  const head = await fetch(origin + '/', { method: 'HEAD' }); expect(head.status).toBe(401); expect(await head.text()).toBe('')
  expect((await fetch(origin + '/?token=' + secret, { method: 'POST' })).status).toBe(405)
})

test('recovery target cannot inject markup or change authority, and the native Host fence remains intact', async () => {
  const target = '/tacit/workbench?case=' + encodeURIComponent('"><script>alert(1)</script>')
  const response = await fetch(origin + '/?' + new URLSearchParams({ tacit: target }))
  expect(await response.text()).not.toContain('<script>')
  const responseStatus = vi.fn(), done = vi.fn()
  routes[0]!.handler({ method: 'GET', url: '/', headers: { host: 'evil.invalid' } } as IncomingMessage, { setHeader() {}, writeHead: responseStatus, end: done } as unknown as ServerResponse)
  expect(responseStatus).toHaveBeenCalledWith(403)
})

test('launcher reference is private and pinned to the expected authority; symlinks and world-readable references are refused', async () => {
  const file = join(state + '.host', 'browser-entry.json'), original = readFileSync(file, 'utf8')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(readBrowserEntry(state, port)?.inputRoot).toBe(root); expect(readBrowserEntry(state, port + 1)).toBeUndefined()
  chmodSync(file, 0o644); expect(readBrowserEntry(state, port)).toBeUndefined(); chmodSync(file, 0o600)
  writeFileSync(file, original.replace(origin, 'http://external.invalid')); expect(readBrowserEntry(state, port)).toBeUndefined()
  rmSync(file); const other = join(root, 'other.json'); writeFileSync(other, original, { mode: 0o600 }); symlinkSync(other, file)
  expect(readBrowserEntry(state, port)).toBeUndefined()
})

test('launcher verifies a native cookie exchange and authenticated DT liveness without bypassing unauthorized APIs', async () => {
  const entry = readBrowserEntry(state, port)!
  expect(await verifyBrowserEntry(entry)).toBe(true)
  expect(await verifyBrowserEntry({ ...entry, loginUrl: origin + '/?token=old' })).toBe(false)
  expect(await verifyBrowserEntry(entry, vi.fn(async () => new Response('not-authenticated', { status: 200 })))).toBe(false)
  const print = vi.spyOn(console, 'log').mockImplementation(() => {})
  await openMain(['--state', state, '--port', String(port), '--check', '--no-start'])
  expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({ ready: true, authenticated: true, taskExecutionChanged: false })
  expect(JSON.stringify(print.mock.calls)).not.toContain(secret)
  print.mockClear()
  await openMain(['--state', state, '--port', String(port), '--prepare', '--no-start', '--target', '/tacit/workbench?case=kept'])
  const prepared = JSON.parse(print.mock.calls[0]![0])
  expect(statSync(prepared.handoffFile).mode & 0o777).toBe(0o600)
  expect(readFileSync(prepared.handoffFile, 'utf8')).toContain('tacit=%2Ftacit%2Fworkbench%3Fcase%3Dkept')
  expect(JSON.stringify(print.mock.calls)).not.toContain(secret)
})

test('local handoff preserves exact workbench target without exposing login data in shell arguments or allowing external navigation', () => {
  const entry = readBrowserEntry(state, port)!, html = browserHandoff(entry, '/tacit/workbench?case=kept&view=overview#conversation')
  expect(html).toContain('no-referrer'); expect(html).toContain('tacit=%2Ftacit%2Fworkbench%3Fcase%3Dkept')
  expect(() => browserHandoff(entry, 'https://evil.invalid')).toThrow('工作台位置无效')
})

test('an existing but unauthenticated service is never restarted and an outdated local reference gives a bounded actionable error', async () => {
  const file = join(state + '.host', 'browser-entry.json'); writeFileSync(file, readFileSync(file, 'utf8').replace(secret, 'stale'))
  await expect(openMain(['--state', state, '--port', String(port), '--check'])).rejects.toThrow('不会重启或打断任务')
  expect((await fetch(origin + '/')).status).toBe(401)
})

test('a live TCP listener with timed-out HTTP still blocks a duplicate host start', async () => {
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('timed out', 'TimeoutError'))
  await expect(openMain(['--state', state, '--port', String(port), '--prepare'])).rejects.toThrow('DT 端口仍在监听')
  expect(http).toHaveBeenCalledTimes(2)
})

test('the launcher retries a transient authenticated check against the same listening host', async () => {
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
  const print = vi.spyOn(console, 'log').mockImplementation(() => {})
  await openMain(['--state', state, '--port', String(port), '--check', '--no-start'])
  expect(http).toHaveBeenCalledTimes(3)
  expect(JSON.parse(print.mock.calls[0]![0])).toMatchObject({ ready: true, authenticated: true, taskExecutionChanged: false })
})

test.each(['recovering_slow', 'restart_deferred_model_call_unsettled', 'restart_deferred_harness_step_unsettled', 'restart_deferred_execution_state_unreadable'])(
  '%s keeps the launcher from starting a second owner for an older supervisor', async status => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  writeFileSync(join(state + '.host', 'supervisor.json'), JSON.stringify({ status, supervisorPid: process.pid,
    at: new Date().toISOString() }), { mode: 0o600 })
  await expect(openMain(['--state', state, '--port', String(port), '--check', '--no-start'])).rejects.toThrow('监护进程仍在恢复服务')
})

test('a supervisor lock prevents a new owner while its diagnostic status file is missing', async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  mkdirSync(state)
  const unlock = lockSync(state + '.supervisor', { realpath: false, stale: 30_000 })
  try {
    await expect(openMain(['--state', state, '--port', String(port), '--check', '--no-start'])).rejects.toThrow('监护进程仍在恢复服务')
  } finally { unlock() }
  await expect(openMain(['--state', state, '--port', String(port), '--check', '--no-start'])).rejects.toThrow('服务尚未启动')
})

test('the recovery worker is served to authenticated local browsers without using the token exchange route', async () => {
  const url = origin + BROWSER_RECOVERY_WORKER
  expect((await fetch(url)).status).toBe(401)
  const bogusExchange = await fetch(url + '?token=' + secret, { redirect: 'manual' })
  expect(bogusExchange.status).toBe(404)
  expect(bogusExchange.headers.get('set-cookie')).toBeNull()
  const response = await fetch(url, { headers: { Cookie: cookie } })
  expect(response.headers.get('content-type')).toContain('text/javascript')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.text()).toBe(browserRecoveryWorker)
  expect(injectBrowserRecovery('<body><div id="root"></div></body>')).toContain(BROWSER_RECOVERY_WORKER)
})

test('an offline browser gets a retry page only for clean top-level DT navigation', async () => {
  const native = vi.fn().mockRejectedValueOnce(new TypeError('connection refused'))
    .mockResolvedValueOnce(new Response('native authentication', { status: 401 }))
  const handlers = new Map<string, (event: unknown) => void>()
  runInNewContext(browserRecoveryWorker, { self: { location: { origin }, addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) },
    URL, Response, AbortController, setTimeout, clearTimeout, fetch: native })
  const target = '/?' + new URLSearchParams({ tacit: '/tacit/workbench?case=kept&view=results#change-impact' })
  const intercept = (url: string, attributes: Record<string, string> = {}) => {
    let response: Promise<Response> | undefined
    handlers.get('fetch')!({ request: { url: new URL(url, origin).href, mode: 'navigate', destination: 'document', method: 'GET', ...attributes },
      respondWith: (next: Promise<Response>) => { response = next } })
    return response
  }
  for (const value of [intercept(target + '&token=secret'), intercept(target, { method: 'POST' }), intercept(target, { destination: 'iframe' }),
    intercept('/tacit/api/liveness'), intercept('/'), intercept('https://elsewhere.invalid' + target)]) expect(value).toBeUndefined()
  expect(native).not.toHaveBeenCalled()
  const offline = await intercept(target)
  expect(offline?.status).toBe(503)
  expect(offline?.headers.get('content-security-policy')).toContain("connect-src 'self'")
  expect(await offline?.text()).toContain('正在重新连接 DeepTacit')
  expect((await intercept(target))?.status).toBe(401)
  expect(native).toHaveBeenCalledTimes(2)
})
