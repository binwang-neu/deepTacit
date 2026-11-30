import { enterpriseSourceReadable } from './enterprise-grants.ts'
import { assertCaseRunning } from './case-control-state.ts'
import { controlCase, caseControlStatus } from './case-control.ts'
import { currentDelegation } from './delegation.ts'
import { guitarDownload } from '../media/delivery.ts'
import { skillQualification } from '../skills/qualification.ts'
import { providerReadinessText, type ProviderReadiness } from './provider-readiness.ts'
import { workGraph } from '../work-graph/repository.ts'
import { skillEvaluationReport } from '../skills/evaluation.ts'
/** Shared Harness web host endpoint. Writes require explicit same-origin headers and bounded JSON. */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type { Runtime } from '../../app/runtime.ts'
import type { DomainRepository } from './repository.ts'
import { domainDigest } from './repository.ts'
import type { DomainCommands } from './commands.ts'
import type { BudgetLedger } from './budget.ts'
import { CaseBudgetSchema } from './budget.ts'
import { LegacyHistory } from './history.ts'
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { bytesHash } from '../ingest/index.ts'
import type { Material } from '../execution/types.ts'
import { caseQuestions } from './questions.ts'
import { caseImpact } from './impact.ts'
import { investigationCoverage } from './coverage.ts'
import { caseOutcomes } from './outcomes.ts'
import { caseSkills, readSkillBundle, readSkillOutput, readSkillProcedure } from '../skills/service.ts'
import { skillArchive } from '../skills/compiler.ts'
import { skillOutputArchive } from '../skills/delivery.ts'
import { caseSkillTrials } from '../skills/trials.ts'
import { randomUUID } from 'node:crypto'
import { admitOperator, admittedWriteSource, hasRole, signedCommand, type AccessPolicy, type HostSignature, type OperatorRole } from './access.ts'
/** Download metadata describes the fixed snapshot, never its mutable source path. */
const materialMediaTypes: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8', tsv: 'text/tab-separated-values; charset=utf-8', json: 'application/json',
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', gif: 'image/gif', zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4',
}
function materialDisposition(source: Material, inline: boolean): string {
  const kind = source.enterprise ? 'json' : source.kind.toLowerCase(), extension = /^[a-z0-9]{1,10}$/.test(kind) ? kind : 'bin'
  const basename = source.title.replaceAll('\\', '/').split('/').at(-1)!.normalize('NFC')
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '-').replace(/[ .]+$/g, '').replace(/^\.+/, '')
  const stem = basename.replace(/\.[a-z0-9]{1,10}$/i, '').slice(0, 180).trim() || source.hash
  const filename = encodeURIComponent(stem + '.' + extension).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
  return (inline ? 'inline' : 'attachment') + '; filename="' + source.hash + '.' + extension + '"; filename*=UTF-8\'\'' + filename
}
async function body(request: IncomingMessage): Promise<unknown> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('JSON content type required')
  const chunks: Buffer[] = []; let size = 0
  for await (const chunk of request) { const bytes = Buffer.from(chunk); size += bytes.length; if (size > 320000) throw new Error('Request too large'); chunks.push(bytes) }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
async function commandBody(request: IncomingMessage, signature: HostSignature): Promise<Record<string, unknown>> {
  const raw = await body(request)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Command body must be an object')
  return { ...(raw as Record<string, unknown>), actor: signature.principalLabel }
}
function requiredRole(method: string | undefined, path: string): OperatorRole {
  if (method !== 'POST') return 'viewer'
  if (['/tacit/api/work-graph/pilot-review', '/tacit/api/answer', '/tacit/api/review', '/tacit/api/skills/publish', '/tacit/api/budget', '/tacit/api/retry-unknown', '/tacit/api/recheck-provider'].includes(path)) return 'approver'
  if (['/tacit/api/revoke', '/tacit/api/task'].includes(path)) return 'admin'
  return 'operator'
}
function auditSignature(repository: DomainRepository, path: string, signature: HostSignature): void {
  repository.store.db.prepare('INSERT OR IGNORE INTO tacit_signature_audit VALUES(?,?,?,?)')
    .run('web-' + randomUUID(), signature.principalId, signature.peerId, JSON.stringify({ path, ...signature }))
}
export function domainHttp(ctx: Context, runtime: Runtime, repository: DomainRepository, commands: DomainCommands, ledger: BudgetLedger,
  modelConfigured: () => boolean | Promise<boolean> = () => false,
  access: AccessPolicy = { principalId: 'local-profile-operator', principalLabel: 'Harness 本地操作员', roles: ['admin'] },
  readiness?: () => Promise<ProviderReadiness>) {
  return ctx.webServer.register({ kind: 'prefix', path: '/tacit/api', handler: async (request, response) => {
    const origin = `${ctx.webServer.protocol ?? 'http:'}//127.0.0.1:${ctx.webServer.port}`
    response.setHeader('Content-Type', 'application/json; charset=utf-8'); response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      if (request.headers.host !== new URL(origin).host) { response.writeHead(403); response.end('{"error":"Invalid host"}'); return }
      const url = new URL(request.url ?? '/', origin)
      const admission = admitOperator(ctx, request, access)
      if (typeof admission === 'number') { response.writeHead(admission); response.end(JSON.stringify({ error: admission === 401 ? 'Harness authentication required' : 'Request is not trusted' })); return }
      const role = requiredRole(request.method, url.pathname)
      if (!hasRole(access, role)) { response.writeHead(403); response.end(JSON.stringify({ error: `DeepTacit role required: ${role}` })); return }
      if (request.method === 'POST' && (!admittedWriteSource(request, origin) || request.headers['x-tacit-request'] !== '1')) {
        response.writeHead(403); response.end('{"error":"Same-origin command required"}'); return
      }
      if (request.method === 'POST') repository.assertWritable()
      let result: unknown
      if (request.method === 'POST' && url.pathname === '/tacit/api/case-control') {
        const raw = await commandBody(request, admission.signature)
        const caseId = typeof raw.caseId === 'string' ? raw.caseId : ''
        if (raw.action === 'resume' && caseControlStatus(runtime, repository, ledger, caseId).pendingUnknown && !hasRole(access, 'approver')) throw new Error('恢复未知费用需要有相应审批权限的用户确认')
        const revision = controlCase(runtime, repository, ledger, raw)
        result = { revisionId: revision.id, control: caseControlStatus(runtime, repository, ledger, revision.caseId) }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/liveness') {
        // The external watchdog probes the event loop, not provider/account readiness or a case projection.
        result = { runtime: 'superagent+harness', alive: true }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/status') {
        const provider = await readiness?.()
        const health = { ...runtime.health, ...provider ? { provider: { state: provider.state === 'unchecked' ? 'starting' : 'error', detail: providerReadinessText(provider) } } : {} }
        result = { runtime: 'superagent+harness', masterId: runtime.masterId, health, ...provider ? { providerReadiness: provider } : {}, configured: runtime.configured(), modelConfigured: await modelConfigured(),
          archivedDatabases: LegacyHistory.databases(repository), readOnly: repository.readOnly(), acceptance: 'pending',
          operator: { principalId: access.principalId, principalLabel: access.principalLabel, roles: access.roles, assurance: 'authenticated_local_operator', durablePersonIdentity: false } }
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/delegation') {
        result = commands.delegate(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/delegation/state') {
        result = commands.delegationState(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/observation/state') {
        result = commands.observationState(await commandBody(request, admission.signature))
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/delegation') {
        const caseId = url.searchParams.get('case') ?? ''
        if (!repository.latest(caseId, caseId)) throw new Error('Unknown case')
        result = { delegation: currentDelegation(repository, caseId), messages: repository.revisions(caseId).filter(item => item.kind === 'delegation_message').slice(-30) }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/work-graph') {
        const { case: caseId = '', ...query } = Object.fromEntries(url.searchParams)
        result = workGraph(repository, caseId, query)
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/work-graph/tasks') {
        result = commands.requestWorkTask(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/work-graph/skill-request') {
        result = commands.requestWorkSkills(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/work-graph/pilot-review') {
        result = commands.reviewWorkPilot(signedCommand(await commandBody(request, admission.signature), admission.signature))
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills') {
        result = caseSkills(repository, url.searchParams.get('case') ?? '')
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/qualification') {
        result = skillQualification(repository, url.searchParams.get('case') ?? '', url.searchParams.get('candidate') ?? '')
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/procedure') {
        result = readSkillProcedure(repository, runtime.machine.stateDir, url.searchParams.get('case') ?? '', url.searchParams.get('candidate') ?? '')
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/request') {
        result = commands.requestSkill(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/check') {
        result = commands.requestSkillCheck(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/evaluation') {
        result = commands.freezeSkillSuite(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/judgment') {
        result = commands.requestSkillJudgment(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/task-judgment') {
        result = commands.requestTaskJudgment(await commandBody(request, admission.signature))
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/evaluations') {
        result = skillEvaluationReport(repository, url.searchParams.get('case') ?? '')
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/publish') {
        result = commands.publishSkill(signedCommand(await commandBody(request, admission.signature), admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/trial') {
        result = commands.requestSkillTrial(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/skills/task-workspace') {
        const revision = await commands.freezeSkillTask(await commandBody(request, admission.signature), runtime.lifetime)
        result = { revisionId: revision.id, digest: revision.digest, inputSnapshot: revision.inputSnapshot }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/trials') {
        result = caseSkillTrials(repository, url.searchParams.get('case') ?? '')
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/trial-artifact') {
        const revision = repository.revision(url.searchParams.get('revision') ?? '')
        const artifact = revision?.value as { schema?: string; path: string; digest: string; blob: string } | undefined
        if (revision?.kind !== 'artifact' || revision.caseId !== url.searchParams.get('case') || artifact?.schema !== 'deeptacit.consumer-task-output.v1')
          throw new Error('Unknown consumer business artifact')
        const bytes = readFileSync(artifact.blob)
        if (bytesHash(bytes) !== artifact.digest) throw new Error('Consumer artifact digest mismatch')
        response.setHeader('Content-Type', 'text/plain; charset=utf-8')
        response.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(artifact.path.split('/').at(-1)!))
        response.setHeader('Content-Length', bytes.byteLength)
        response.writeHead(200); response.end(bytes); return
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/draft.tar.gz') {
        const bundle = readSkillBundle(repository, runtime.machine.stateDir, url.searchParams.get('case') ?? '', url.searchParams.get('candidate') ?? '')
        const bytes = skillArchive(bundle)
        response.setHeader('Content-Type', 'application/gzip')
        response.setHeader('Content-Disposition', 'attachment; filename="' + bundle.manifest.name + '-draft.tar.gz"')
        response.setHeader('Content-Length', bytes.byteLength)
        response.writeHead(200); response.end(bytes); return
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/skills/output.tar.gz') {
        const output = readSkillOutput(repository, runtime.machine.stateDir, url.searchParams.get('case') ?? '', url.searchParams.get('candidate') ?? '')
        const bytes = skillOutputArchive(output)
        response.setHeader('Content-Type', 'application/gzip')
        response.setHeader('Content-Disposition', 'attachment; filename="' + output.router.manifest.name + '-' + output.mode + '-draft.tar.gz"')
        response.setHeader('Content-Length', bytes.byteLength)
        response.writeHead(200); response.end(bytes); return
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/guitar-score') {
        const file = guitarDownload(repository, url.searchParams.get('case') ?? '', url.searchParams.get('revision') ?? '', url.searchParams.get('format') ?? 'md')
        response.setHeader('Content-Type', file.type)
        response.setHeader('Content-Disposition', 'attachment; filename="' + file.filename + '.' + file.extension + '"')
        response.setHeader('Content-Length', file.bytes.byteLength)
        response.writeHead(200); response.end(file.bytes); return
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/material') {
        const revision = repository.revision(url.searchParams.get('revision') ?? '')
        if (!revision || revision.kind !== 'material' || revision.caseId !== url.searchParams.get('case')) throw new Error('Unknown case material revision')
        if (!enterpriseSourceReadable(repository, revision.caseId, revision.objectId)) { response.writeHead(403); response.end('企业来源授权已撤销'); return }
        const source = revision.value as Material, bytes = readFileSync(source.blob)
        if (bytesHash(bytes) !== source.hash) throw new Error('Original snapshot digest mismatch')
        const raster: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
        const inline = url.searchParams.get('display') === 'image'
        if (inline && (!raster[source.kind.toLowerCase()] || bytes.byteLength > 20 * 1024 * 1024)) throw new Error('This original is not an inline raster image; download the fixed snapshot instead')
        response.setHeader('Content-Type', inline ? raster[source.kind.toLowerCase()]! : materialMediaTypes[source.enterprise ? 'json' : source.kind.toLowerCase()] ?? 'application/octet-stream')
        response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'")
        response.setHeader('Content-Disposition', materialDisposition(source, inline))
        response.setHeader('X-Content-Type-Options', 'nosniff')
        response.setHeader('Content-Length', bytes.byteLength); response.writeHead(200); response.end(bytes); return
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/investigate') {
        const controller = new AbortController(), abort = () => { if (!response.writableEnded) controller.abort() }
        response.once('close', abort)
        try { result = await commands.investigate(await commandBody(request, admission.signature), AbortSignal.any([runtime.lifetime, controller.signal]), { userSelectedSource: true }) }
        finally { response.off('close', abort) }
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/materials') {
        result = await commands.updateMaterials(await commandBody(request, admission.signature), runtime.lifetime, { userSelectedSource: true })
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/refresh-link') {
        result = commands.refreshLink(await commandBody(request, admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/answer') {
        result = commands.answerQuestion(signedCommand(await commandBody(request, admission.signature), admission.signature))
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/questions') {
        const caseId = url.searchParams.get('case')
        if (!caseId || repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
        result = { caseId, questions: caseQuestions(repository, caseId) }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/coverage') {
        const caseId = url.searchParams.get('case')
        if (!caseId || repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
        result = investigationCoverage(repository, caseId)
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/outcomes') {
        const caseId = url.searchParams.get('case')
        if (!caseId || repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
        result = caseOutcomes(repository, caseId)
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/impact') {
        const caseId = url.searchParams.get('case')
        if (!caseId || repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
        result = caseImpact(repository, caseId)
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/cases') {
        const caseId = url.searchParams.get('case')
        if (!caseId) result = runtime.store.db.prepare("SELECT DISTINCT case_id FROM tacit_revision WHERE json_extract(value,'$.kind')='case'").all().map(row => ({ caseId: row.case_id }))
        else {
          const revisions = repository.revisions(caseId)
          // Blob paths are internal. Evidence source hashes and locators remain in the export.
          const safe = revisions.map(revision => revision.kind === 'material' ? { ...revision, value: { ...(revision.value as object), blob: undefined } } : revision)
          const digest = domainDigest({ caseId, revisions: safe })
          const invalidations = runtime.store.db.prepare('SELECT revision_id,cause_id,value FROM tacit_invalidation WHERE revision_id IN (SELECT id FROM tacit_revision WHERE case_id=?)').all(caseId)
          const budgetIds = new Set(revisions.filter(item => item.kind === 'case').map(item => (item.value as { mandateId?: string }).mandateId)
            .flatMap(id => id ? [repository.mandate(id)?.budgetId] : []).filter((id): id is string => !!id))
          const budgets = [...budgetIds].map(id => ledger.get(id)).filter(Boolean).map(budget => ({ ...budget, digest: domainDigest(budget) }))
          const data = { caseId, tasks: repository.projections(caseId), revisions: safe, calls: ledger.calls(caseId), invalidations, budgets }
          if (url.searchParams.has('digest') && url.searchParams.get('digest') !== digest) throw new Error('Export revision changed; refresh the case')
          result = { ...data, digest }
        }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/call') {
        const id = url.searchParams.get('id')
        if (!id) throw new Error('Missing call ID')
        result = ledger.call(id) ?? null
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/budget') {
        const input = z.object({ budget: CaseBudgetSchema, expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
          key: z.string().min(1).max(200), actor: z.string().trim().min(1).max(200), reason: z.string().trim().min(1).max(3000) }).strict().parse(await commandBody(request, admission.signature))
        result = ledger.adjust(input.budget, input.expectedDigest, input.key, input.actor, input.reason)
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/retry-unknown') {
        const input = z.object({ callId: z.string().min(1).max(200), actor: z.string().trim().min(1).max(200), reason: z.string().trim().min(1).max(3000) }).strict().parse(await commandBody(request, admission.signature))
        ledger.authorizeUnknownRetry(input.callId, input.actor, input.reason)
        result = { authorized: true, call: ledger.call(input.callId), retainedUnknownCharge: true }
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/recheck-provider') {
        const input = z.object({ generation: z.string().regex(/^[a-f0-9]{64}$/), actor: z.string().trim().min(1).max(200), reason: z.string().trim().min(1).max(3000) }).strict().parse(await commandBody(request, admission.signature))
        ledger.releaseProviderWait(input.generation, input.actor, input.reason)
        result = { recheckAuthorized: true, automaticModelRestart: false }
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/revoke') {
        const { actor: _actor, ...raw } = await commandBody(request, admission.signature)
        const input = z.object({ caseId: z.string().min(1), mandateId: z.string().min(1) }).strict().parse(raw)
        result = commands.revoke(input.caseId, input.mandateId)
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/review') {
        result = commands.review(signedCommand(await commandBody(request, admission.signature), admission.signature))
      } else if (request.method === 'POST' && url.pathname === '/tacit/api/task') {
        const { actor: _actor, ...raw } = await commandBody(request, admission.signature)
        const input = z.object({ caseId: z.string().min(1), ticketId: z.string().min(1), action: z.enum(['stop', 'retry', 'resume', 'continue']), reason: z.string().trim().min(1).max(3000) }).strict().parse(raw)
        if (!repository.projections(input.caseId).some(task => task.ticketId === input.ticketId)) throw new Error('Task is outside this case')
        if (input.action !== 'stop') assertCaseRunning(repository, input.caseId)
        if (input.action === 'resume' && !hasRole(access, 'approver')) throw new Error('Explicit stopped-task restoration requires approver access')
        const ticket = input.action === 'stop' ? runtime.engine.stopTicket(input.ticketId, input.reason)
          : input.action === 'resume' ? runtime.engine.resumeStoppedTicket(input.ticketId, input.reason)
          : input.action === 'continue' ? continueDomainTask(runtime, repository, input.caseId, input.ticketId, input.reason)
            : runtime.engine.retryTicket(input.ticketId)
        result = { ticketId: ticket.id, action: input.action }
      } else if (request.method === 'GET' && url.pathname === '/tacit/api/history') {
        const database = url.searchParams.get('database'), project = url.searchParams.get('project') ?? 'local'
        if (!database) result = { readOnly: true, databases: LegacyHistory.databases(repository) }
        else {
          const history = new LegacyHistory(repository, database), caseId = url.searchParams.get('case'), runId = url.searchParams.get('run'), resultId = url.searchParams.get('result')
          const run = runId ? history.run(project, runId) : undefined
          result = { readOnly: true, database, project, cases: history.cases(project),
            ...(caseId ? { case: history.workCase(project, caseId), results: history.results(project, caseId), events: history.events(project, caseId), sources: history.sources(project, caseId) } : {}),
            ...(resultId ? { result: history.result(project, resultId) } : {}),
            ...(run ? { run: { ...run, sources: run.sources.map(source => ({ ...source, blob: undefined })) }, reviews: history.reviews(project, run.id) } : {}) }
        }
      } else { response.writeHead(404); response.end('{"error":"Unknown DeepTacit operation"}'); return }
      if (request.method === 'POST') auditSignature(repository, url.pathname, admission.signature)
      response.writeHead(200); response.end(JSON.stringify(result))
    } catch (error) { response.writeHead(400); response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Domain command failed' })) }
  } })
}
import { continueDomainTask } from './task-actions.ts'
