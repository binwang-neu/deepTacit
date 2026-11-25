/** Loopback HTTP integration; mutations use the existing Origin + CSRF boundary. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { bytesHash, command } from '../ingest/index.ts'
import type { TacitStore } from '../store.ts'
import { executionMarkdown, executionPack } from './export.ts'
import { investigationPage, INVESTIGATION_SCRIPT } from './page.ts'
import type { Investigations } from './service.ts'
import { searchEvidence } from './evidence-workspace.ts'

export async function executionHttp(service: Investigations, store: TacitStore, token: string, origin: string,
  url: URL, request: IncomingMessage, response: ServerResponse,
  formBody: (request: IncomingMessage) => Promise<URLSearchParams>): Promise<boolean> {
  if (!url.pathname.startsWith('/investigation')) return false
  let startDraft: URLSearchParams | undefined
  const html = (params: URLSearchParams, message = '') => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(investigationPage(service, store, token, params, message, startDraft))
  }
  let context = new URLSearchParams()
  try {
    if (request.method === 'GET') {
      service.recover()
      for (const key of url.searchParams.keys())
        if (!['run', 'case', 'source', 'region', 'pack', 'q', 'kind', 'coverage', 'history', 'offset', 'material', 'browse'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error('调查链接无效。')
      context = url.searchParams
      if (url.pathname === '/investigation/status.js') {
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); response.end(INVESTIGATION_SCRIPT); return true
      }
      if (url.pathname === '/investigation') { html(context); return true }
      const run = service.repository.get(service.project, url.searchParams.get('run') ?? '')
      if (!run) throw new Error('本项目未找到调查任务。')
      if (url.pathname === '/investigation/evidence.json') {
        const query = Object.fromEntries(['q', 'kind', 'coverage', 'history', 'offset', 'material', 'browse'].filter(k => url.searchParams.has(k)).map(k => [k, url.searchParams.get(k)!]))
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify(searchEvidence(run, query))); return true
      }
      if (url.pathname === '/investigation/status') {
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({ id: run.id, status: run.status, stage: run.stage, stages: run.stages,
          sources: run.sources.length, reads: run.reads.length, calls: run.calls.length, error: run.error })); return true
      }
      if (url.pathname === '/investigation/evaluation.json') {
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify(service.evaluation(run), null, 2)); return true
      }
      if (url.pathname === '/investigation/image') {
        const source = run.sources.find(s => s.id === url.searchParams.get('source'))
        if (!source || !['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(source.kind)) throw new Error('本轮未找到图片。')
        const bytes = readFileSync(source.blob)
        if (bytesHash(bytes) !== source.hash) throw new Error('材料快照哈希不一致。')
        response.setHeader('Content-Type', 'image/' + (source.kind === 'jpg' ? 'jpeg' : source.kind))
        response.end(bytes); return true
      }
      if (['/investigation/export.json', '/investigation/export.md'].includes(url.pathname)) {
        const pack = executionPack(run, service.repository.lineageReviews(service.project, run.id), service.repository.evaluations(service.project, run.id))
        if (pack.id !== url.searchParams.get('pack')) throw new Error('成果或审阅版本已变化，请刷新后导出。')
        const md = url.pathname.endsWith('.md')
        response.setHeader('Content-Type', md ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8')
        response.setHeader('Content-Disposition', 'attachment; filename="deepTacit-investigation.' + (md ? 'md' : 'json') + '"')
        response.end(md ? executionMarkdown(pack) : JSON.stringify(pack, null, 2)); return true
      }
    }
    if (request.method === 'POST') {
      if (request.url !== url.pathname || request.headers.origin !== origin
        || !request.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) throw new Error('请求来源或格式无效。')
      const fields = await formBody(request)
      if ([...fields.keys()].some(k => fields.getAll(k).length !== 1)) throw new Error('调查表单包含重复字段。')
      if (fields.get('token') !== token) throw new Error('操作令牌无效，请刷新页面。')
      const allowed: Record<string, string[]> = {
        start: ['key', 'caseId', 'expectedRevision', 'directory', 'runtime', 'mode', 'parentRunId', 'refreshLinks'],
        resume: ['runId', 'mode', 'retryUnknown', 'maxCalls', 'maxTokens', 'maxElapsedMs'],
        cancel: ['runId'],
        review: ['runId', 'targetId', 'expectedDigest', 'actor', 'reason', 'evidenceIds', 'decision', 'scope'],
        evaluate: ['runId', 'outputDigest', 'baselineDigest', 'assertionId', 'verdict', 'actor', 'reason', 'evidenceIds'],
        'export.zip': ['runId', 'pack', 'includeOriginals']
      }
      const action = url.pathname.slice('/investigation/'.length)
      if (!Object.hasOwn(allowed, action)) { response.writeHead(404); response.end('Not found'); return true }
      if ([...fields.keys()].some(k => k !== 'token' && !allowed[action]!.includes(k))) throw new Error('调查表单字段无效。')
      if (fields.get('runId')) context = new URLSearchParams({ run: fields.get('runId')! })
      if (action === 'start') {
        startDraft = fields
        context = new URLSearchParams({ case: fields.get('caseId') ?? '' })
        if (!/^\d{1,9}$/.test(fields.get('expectedRevision') ?? '')) throw new Error('事项版本无效。')
        const data: Record<string, unknown> = Object.fromEntries(fields)
        delete data.token; if (!data.parentRunId) delete data.parentRunId
        data.expectedRevision = Number(data.expectedRevision)
        const run = service.start(data); context = new URLSearchParams({ run: run.id })
      } else if (action === 'resume') {
        if (!['model', 'collect'].includes(fields.get('mode') ?? '')) throw new Error('续跑模式无效。')
        const budget: Record<string, number> = {}
        for (const key of ['maxCalls', 'maxTokens', 'maxElapsedMs']) if (fields.has(key)) {
          if (!/^\d{1,10}$/.test(fields.get(key)!)) throw new Error('预算参数无效。')
          budget[key] = Number(fields.get(key))
        }
        service.resume(fields.get('runId')!, { mode: fields.get('mode') as 'model' | 'collect', retryUnknown: fields.get('retryUnknown') === 'yes', budget })
      } else if (action === 'cancel') service.cancel(fields.get('runId')!)
      else if (action === 'review') {
        service.repository.review(service.project, fields.get('runId')!, {
          targetId: fields.get('targetId')!, expectedDigest: fields.get('expectedDigest')!, actor: fields.get('actor')!,
          reason: fields.get('reason')!, evidenceIds: JSON.parse(fields.get('evidenceIds') ?? '[]'),
          decision: fields.get('decision') as 'confirm', ...(fields.get('scope') ? { scope: JSON.parse(fields.get('scope')!) } : {})
        })
      } else if (action === 'evaluate') {
        const run = service.repository.get(service.project, fields.get('runId')!)
        if (!run?.output || ['running', 'queued'].includes(run.status)) throw new Error('调查尚无固定成果可评测。')
        service.repository.evaluate(service.project, run.id, service.baseline(run), {
          runId: run.id, outputDigest: fields.get('outputDigest')!, baselineDigest: fields.get('baselineDigest')!, assertionId: fields.get('assertionId')!,
          verdict: fields.get('verdict') as 'pass', actor: fields.get('actor')!, reason: fields.get('reason')!,
          evidenceIds: JSON.parse(fields.get('evidenceIds') ?? '[]'), at: new Date().toISOString()
        })
      } else if (action === 'export.zip') {
        const run = service.repository.get(service.project, fields.get('runId')!)
        if (!run) throw new Error('本项目未找到调查任务。')
        const pack = executionPack(run, service.repository.lineageReviews(service.project, run.id), service.repository.evaluations(service.project, run.id))
        if (pack.id !== fields.get('pack')) throw new Error('成果或审阅版本已变化，请刷新后导出。')
        const temporary = mkdtempSync(join(tmpdir(), 'deepTacit-export-'))
        const controller = new AbortController(), disconnected = () => controller.abort()
        response.on('close', disconnected)
        try {
          writeFileSync(join(temporary, 'pack.json'), JSON.stringify(pack, null, 2), { mode: 0o600 })
          writeFileSync(join(temporary, 'manifest.json'), JSON.stringify(run.sources.map(s => ({ blob: s.blob, hash: s.hash }))), { mode: 0o600 })
          const zip = join(temporary, 'evidence.zip')
          await command(process.env.TACIT_PYTHON ?? 'python3', [fileURLToPath(new URL('../ingest/export.py', import.meta.url)),
            join(temporary, 'pack.json'), join(temporary, 'manifest.json'), zip, fields.get('includeOriginals') === 'yes' ? 'yes' : 'no'], controller.signal)
          response.setHeader('Content-Type', 'application/zip')
          response.setHeader('Content-Disposition', 'attachment; filename="deepTacit-evidence.zip"')
          response.end(readFileSync(zip)); return true
        } finally { response.off('close', disconnected); rmSync(temporary, { recursive: true, force: true }) }
      }
      response.writeHead(303, { Location: '/investigation?' + context }); response.end(); return true
    }
    response.writeHead(404); response.end('Not found'); return true
  } catch (error) {
    const message = error instanceof Error && /^(事项|调查|已有|本项目|本轮|成果|审阅|确认|提交|目录|资料|链接|请求|操作|预算|续跑|材料)/.test(error.message)
      ? error.message : '调查参数或操作无效；材料与历史结果已保留。'
    response.statusCode = /版本已变化|正在/.test(message) ? 409 : 400
    try { html(context, message) } catch { html(new URLSearchParams(), message) }
    return true
  }
}
