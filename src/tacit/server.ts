/** Loopback-only deepTacit server with CSRF, bounded forms and revision-pinned exports. */
import { createServer, type IncomingMessage } from 'node:http'
import { randomBytes } from 'node:crypto'
import { TacitStore } from './store.ts'
import { markdown, resultPack } from './model.ts'
import { page } from './page.ts'
import { STATUS_SCRIPT, type PageOptions } from './panels.ts'
import { localConfig, modelEndpoint, apiProtocol, type DeepSeekConfig } from './deepseek.ts'
import { AnalysisJobs } from './jobs.ts'
import { SAMPLE } from './analysis.ts'
import { dirname, join, resolve } from 'node:path'
import { Investigations, type ExecutionOptions } from './execution/service.ts'
import { executionHttp } from './execution/http.ts'

async function formBody(request: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > 320_000) throw new Error('表单过大，请缩短内容。')
    chunks.push(bytes)
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  for (const key of fields.keys()) if (key !== 'sourceIds' && fields.getAll(key).length !== 1) throw new Error('表单字段重复。')
  return fields
}

export interface ServerOptions { configuration?: () => DeepSeekConfig; transport?: typeof fetch; execution?: Partial<ExecutionOptions> }
export async function startServer(database: string, project: string, port = 0, options: ServerOptions = {}): Promise<{ url: string; close(): Promise<void> }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(project)) throw new Error('项目标识无效。')
  const mainStore = new TacitStore(database), token = randomBytes(32).toString('hex')
  let demoStore: TacitStore
  try { demoStore = new TacitStore(database + '.demo.sqlite') } catch (error) { mainStore.close(); throw error }
  const configuration = options.configuration ?? (() => localConfig())
  const investigations = new Investigations(mainStore, project, { inputRoot: resolve('业务数据'), state: join(dirname(database), 'execution'),
    configuration, transport: options.transport, ...options.execution })
  const mainJobs = new AnalysisJobs(mainStore, project, configuration, options.transport)
  const demoJobs = new AnalysisJobs(demoStore, 'demo', configuration, options.transport)
  let origin = ''
  const server = createServer(async (request, response) => {
    let context = new URLSearchParams()
    let store = mainStore, activeProject = project, base = '', jobs = mainJobs, demo = false, draft: PageOptions['draft']
    const render = (params = context, message = '') => {
      store.expireJobs(activeProject)
      const panel: PageOptions = { base, demo, draft, ready: false }
      if (!demo) { try { const config = configuration(); panel.ready = true; panel.model = config.model; panel.provider = config.provider; panel.endpoint = modelEndpoint(config); panel.protocol = apiProtocol(config) } catch { /* Key stays server-side; the page provides a demo path. */ } }
      return page(store, activeProject, token, params, message, panel)
    }
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
    try {
      if (request.headers.host !== new URL(origin).host) { response.writeHead(403); response.end('Invalid host'); return }
      const url = new URL(request.url ?? '/', origin)
      demo = url.pathname === '/demo' || url.pathname.startsWith('/demo/')
      if (demo) { store = demoStore; activeProject = 'demo'; jobs = demoJobs; base = '/demo' }
      const pathname = demo ? url.pathname.slice(5) || '/' : url.pathname
      if (!demo && await executionHttp(investigations, mainStore, token, origin, url, request, response, formBody)) return
      if (request.method === 'GET' && pathname === '/status.js') {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); response.end(STATUS_SCRIPT); return
      }
      if (request.method === 'GET' && pathname === '/analysis/status') {
        if ([...url.searchParams.keys()].some(k => k !== 'job' || url.searchParams.getAll(k).length !== 1)) throw new Error('分析任务链接无效。')
        store.expireJobs(activeProject)
        const job = store.job(activeProject, url.searchParams.get('job') ?? '')
        if (!job) throw new Error('分析任务不存在。')
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({ id: job.id, caseId: job.caseId, status: job.status, resultId: job.resultId, error: job.error })); return
      }
      if (request.method === 'GET' && ['/', '/tacit'].includes(pathname)) {
        context = url.searchParams
        response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(render()); return
      }
      if (request.method === 'GET' && ['/result.md', '/result.json'].includes(pathname)) {
        if ([...url.searchParams.keys()].some(k => !['result', 'pack'].includes(k) || url.searchParams.getAll(k).length !== 1)) throw new Error('下载链接无效。')
        const result = store.result(activeProject, url.searchParams.get('result') ?? '')
        if (!result) throw new Error('本项目未找到该工作结果。')
        context = new URLSearchParams({ case: result.caseId, result: result.id })
        const pack = resultPack(result, store.events(activeProject, result.caseId))
        if (pack.id !== url.searchParams.get('pack')) throw new Error('反馈版本已变化或下载链接无效，请刷新后下载。')
        const md = pathname.endsWith('.md')
        response.setHeader('Content-Type', md ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8')
        response.setHeader('Content-Disposition', `attachment; filename="deep-tacit-result.${md ? 'md' : 'json'}"`)
        response.end(md ? markdown(pack) : JSON.stringify(pack, null, 2) + '\n'); return
      }
      const routes: Record<string, string> = { '/cases/save': 'save', '/results/save': 'result', '/feedback/save': 'feedback', '/sources/save': 'source', '/analysis/start': 'analyze' }
      if (request.method === 'POST' && (Object.hasOwn(routes, pathname) || demo && pathname === '/start')) {
        if (request.url !== url.pathname || request.headers.origin !== origin || !request.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) throw new Error('请求来源或格式无效。')
        const fields = await formBody(request)
        if (fields.get('token') !== token) throw new Error('操作令牌无效，请刷新页面。')
        if (demo && pathname === '/start') {
          if ([...fields.keys()].some(k => k !== 'token')) throw new Error('演示请求字段无效。')
          const actor = '演示用户', note = '固定合成样例，不调用模型'
          const current = store.save(activeProject, { key: 'demo-case-v1', action: 'save', caseId: '', expectedRevision: 0, actor, note,
            title: SAMPLE.title, objective: SAMPLE.objective, scope: SAMPLE.scope }).workCase!
          const source = store.save(activeProject, { key: 'demo-source-v1', action: 'source', caseId: current.id, expectedRevision: current.revision,
            title: SAMPLE.sourceTitle, text: SAMPLE.text, actor, note })
          context = new URLSearchParams({ case: current.id })
          const job = jobs.start({ key: 'demo-analysis-v1', action: 'analyze', caseId: current.id, expectedRevision: current.revision,
            sourceIds: [source.sourceId], mode: 'demo', actor, note })
          if (job.resultId) context.set('result', job.resultId)
          response.writeHead(303, { Location: base + '/?' + context + '#output' }); response.end(); return
        }
        if (fields.get('action') !== routes[pathname]) throw new Error('动作不匹配。')
        const input: Record<string, unknown> = Object.fromEntries(fields); delete input.token
        if (input.action === 'analyze') {
          input.sourceIds = fields.getAll('sourceIds')
          if (input.mode !== (demo ? 'demo' : 'deepseek')) throw new Error('分析模式与工作区不匹配。')
        }
        if (input.action !== 'feedback') {
          if (!/^\d{1,9}$/.test(fields.get('expectedRevision') ?? '')) throw new Error('事项版本无效。')
          input.expectedRevision = Number(fields.get('expectedRevision'))
          if (store.workCase(activeProject, fields.get('caseId') ?? '')) context.set('case', fields.get('caseId')!)
        } else {
          const result = store.result(activeProject, fields.get('resultId') ?? '')
          if (result) context = new URLSearchParams({ case: result.caseId, result: result.id })
        }
        if (input.action === 'source') draft = { title: fields.get('title') ?? '', text: fields.get('text') ?? '', actor: fields.get('actor') ?? '', note: fields.get('note') ?? '' }
        if (input.action === 'analyze') {
          const job = jobs.start(input)
          const destination = new URLSearchParams({ case: job.caseId })
          if (job.resultId) destination.set('result', job.resultId)
          response.writeHead(303, { Location: base + '/?' + destination + (job.resultId ? '#output' : '#analysis') }); response.end(); return
        }
        const event = store.save(activeProject, input), destination = new URLSearchParams({ case: event.caseId })
        if (event.resultId) destination.set('result', event.resultId)
        response.writeHead(303, { Location: base + '/?' + destination + (event.resultId ? '#output' : event.sourceId ? '#input' : '') }); response.end(); return
      }
      response.writeHead(404); response.end('Not found')
    } catch (error) {
      const message = error instanceof Error ? error.message : '操作失败。'
      response.writeHead(message.includes('版本已变化') || message.includes('正在运行') ? 409 : 400, { 'Content-Type': 'text/html; charset=utf-8' })
      try { response.end(render(context, message)) }
      catch { response.end(render(new URLSearchParams(), message)) }
    }
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Local address unavailable')
    origin = `http://127.0.0.1:${address.port}`
  } catch (error) { server.close(); await investigations.close(); mainStore.close(); demoStore.close(); throw error }
  return { url: origin, close: async () => {
    await Promise.all([mainJobs.close(), demoJobs.close(), investigations.close()])
    await new Promise<void>((resolve, reject) => { server.close(error => { mainStore.close(); demoStore.close(); error ? reject(error) : resolve() }) })
  } }
}
