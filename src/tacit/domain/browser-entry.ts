/** Local launcher handoff and recovery presentation; native Harness owns every authentication decision. */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { escape } from '../page.ts'
import { initialWorkspaceTarget, WORKBENCH } from '../platform-navigation.ts'
import { BROWSER_RECOVERY_WORKER, browserRecoveryWorker, injectBrowserRecovery } from './browser-recovery.ts'

export function browserEntryPage(target: string, sessionId?: string): string {
  const retry = '/?' + new URLSearchParams({ tacit: target, ...sessionId ? { tacitSession: sessionId } : {} })
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>重新连接 DeepTacit</title>' +
    '<style>body{margin:0;background:#f8f9f6;color:#354d3d;font:15px/1.9 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}main{box-sizing:border-box;width:min(520px,calc(100% - 40px));padding:34px;background:#fffffb;border:1px solid #dce5d5;border-radius:16px}small{color:#87947b}h1{font-size:23px;margin:12px 0}p{margin:12px 0}a.button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;max-inline-size:100%;font-size:12px;background:#2e5946;color:white;border-radius:8px;padding:9px 16px;text-decoration:none}code{font-size:13px;background:#edf2e7;padding:3px 7px;border-radius:4px}</style>' +
    '<main data-tacit-login-required><small>DEEPTACIT / 连接恢复</small><h1>需要重新登录</h1><p>当前浏览器没有有效的登录状态。已有任务、成果和检查点仍然保留。</p><p>双击本机的「打开 DeepTacit.command」，启动入口会自动检查服务并完成安全登录，无需复制 Token。</p>' +
    '<p>也可在项目目录运行 <code>pnpm tacit:open</code>。</p><p><a class="button secondary" target="_top" href="' + escape(retry) + '">已打开启动入口，重新连接</a></p><small>返回后将继续打开原事项；重新登录不会恢复已停止的业务任务。</small></main></html>'
}
export function installBrowserEntry(ctx: Context, stateDir: string, inputRoot: string): () => void {
  // Never offer the process token over HTTP. Only the local operator can read this 0600 handoff.
  const origin = `${ctx.webServer.protocol ?? 'http:'}//127.0.0.1:${ctx.webServer.port}`
  const generation = randomUUID()
  const directory = stateDir + '.host', path = join(directory, 'browser-entry.json')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temporary = path + '.' + process.pid + '.tmp'
  writeFileSync(temporary, JSON.stringify({ schema: 'deeptacit.browser-entry.v1', origin, loginUrl: ctx.connection.authenticatedUrl(origin + '/'),
    pid: process.pid, at: new Date().toISOString(), inputRoot,
    trialInputRoots: process.env.DEEPTACIT_TRIAL_INPUT_ROOTS ?? '' }) + '\n', { mode: 0o600 })
  chmodSync(temporary, 0o600); renameSync(temporary, path)
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (request.headers.host !== new URL(origin).host) { response.writeHead(403); response.end(); return }
    if (!['GET', 'HEAD'].includes(request.method ?? '')) { response.writeHead(405, { Allow: 'GET, HEAD' }); response.end(); return }
    const url = new URL(request.url ?? '/', origin), target = initialWorkspaceTarget(url.search) ?? WORKBENCH
    const rawSession = url.searchParams.get('tacitSession'), sessionId = rawSession && /^[a-zA-Z0-9_-]{1,200}$/.test(rawSession) ? rawSession : undefined
    const params = new URLSearchParams({ tacit: target, ...sessionId ? { tacitSession: sessionId } : {} })
    const clean = '/?' + params
    let unauthorized = false
    // Adapt only native index error presentation and the clean redirect destination.
    // Native token exchange, signature checks and cookie flags are never implemented here.
    const nativeResponse = new Proxy(response, { get(object, property) {
      if (property === 'writeHead') return (code: number, headers: Record<string, string> = {}) => {
        unauthorized = code === 401
        if (unauthorized) {
          response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'")
          return response.writeHead(401, { ...headers, 'content-type': 'text/html; charset=utf-8' })
        }
        return response.writeHead(code, code === 303 ? { ...headers, location: clean } : headers)
      }
      if (property === 'end') return (body?: unknown) => response.end(unauthorized ? request.method === 'HEAD' ? undefined : browserEntryPage(target, sessionId) : body as string)
      const value = Reflect.get(object, property); return typeof value === 'function' ? value.bind(object) : value
    } })
    if (ctx.connection.authorizeIndex(request, nativeResponse)) {
      // The official static owner still serves and authenticates index.html, including all native injections.
      // Its document can reference bundle revisions owned only by this generation.
      params.set('dtBoot', generation)
      response.writeHead(303, { Location: '/index.html?' + params }); response.end()
    }
  }
  const releaseEntry = ctx.webServer.register({ kind: 'exact', path: '/', handler })
  const releaseWorker = ctx.webServer.register({ kind: 'exact', path: BROWSER_RECOVERY_WORKER, handler(request, response) {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    if (request.headers.host !== new URL(origin).host) { response.writeHead(403).end(); return }
    if (!['GET', 'HEAD'].includes(request.method ?? '')) { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return }
    if (request.url !== BROWSER_RECOVERY_WORKER) { response.writeHead(404).end(); return }
    if (!ctx.connection.authorizeIndex(request, response)) return
    response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
    response.end(request.method === 'HEAD' ? undefined : browserRecoveryWorker)
  } })
  const releaseIndex = ctx.webServer.tapIndex(injectBrowserRecovery)
  return () => { releaseIndex(); releaseWorker(); releaseEntry() }
}
