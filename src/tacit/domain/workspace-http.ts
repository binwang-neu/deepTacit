import { ConnectorId, connectorIds } from '../../enterprise/contracts.ts'
import { activeConnector, callEnterprise } from '../../enterprise/client.ts'
import { changeEnterpriseGrant, enterpriseGrants } from './enterprise-grants.ts'
import { setEnterpriseMeta } from './enterprise-evidence.ts'
import { ENTERPRISE_SOURCE_ACTION, enterpriseInvestigationHistory, enterpriseProbeKey, enterpriseSources } from './enterprise-view.ts'
import { acquireRecordedLink } from './link-acquisition.ts'
import { assertCaseRunning, caseIsStopped } from './case-control-state.ts'
import { manageKnowledge } from './knowledge-lifecycle.ts'
import { feishuKind } from '../../sources/feishu.ts'
import { observations, sourceSubscriptionStatus } from './observations.ts'
import { currentDelegation, handoffDelegatedRevalidation } from './delegation.ts'
import { workGraph } from '../work-graph/repository.ts'
import { workCanvasView, workbenchGraphRecord } from '../work-graph/canvas-view.ts'
import { allSkillGraphView } from '../skills/graph.ts'
import { browserEntryPage } from './browser-entry.ts'
import { continueSkillRepair, continueBlockedTask } from './skill-recovery.ts'
import { delegationConversation, delegationForm, delegationEnvironment, delegationSettings, feishuConnectionChip } from './delegation-view.ts'
import { modelRecoverySection, recoverModelTask, recoverModelGroup, recoverSharedCoordinator } from './model-recovery.ts'
import { continueDelegation, delegationContinuationSection } from './delegation-continuation.ts'
import { serverLinkOptions } from './link-access.ts'
import { FEISHU_CONNECTION, feishuConnectionPage, groupReception } from './feishu-connection-view.ts'
import { repairFeishuDirectConnection, bindFeishuConnection, beginConnectionTest, connectionSource, saveConnectionScope, saveFeishuApplication, checkFeishuApplication, connectionSetupError } from './feishu-connection.ts'
import { feishuHistoryImports, feishuHistoryRunning } from './feishu-history.ts'
import { PARSER_VERSION } from '../ingest/discovery.ts'
import type { Material } from '../execution/types.ts'
import { ZodError } from 'zod'
import { MASK, safeText } from '../data-policy.ts'
import { skillTrialFormCommand } from '../skills/qualification-view.ts'
import type { ProviderReadiness } from './provider-readiness.ts'
/** Hosts existing forms on the Harness webserver. No standalone HTTP server or execution service. */
import { workGraphSection } from '../work-graph/view.ts'
import { skillSection } from '../skills/view.ts'
import { skillDownloads, skillResultCards } from '../skills/download-view.ts'
import { skillPreview } from '../skills/preview.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage } from 'node:http'
import type { Runtime } from '../../app/runtime.ts'
import { page, escape as e } from '../page.ts'
import { markdown, resultPack } from '../model.ts'
import { inputPanel } from '../panels.ts'
import { guidedWorkbench, workbenchStatus, viewUrl, workbenchDrawerParent, WORKBENCH_VIEWS, type WorkbenchView } from './workbench-view.ts'
import { renderWorkbenchStatus, workbenchSessionLink } from '../workbench-status.ts'
import { workbenchSessionDetail } from './workbench-session.ts'
import { workbenchState } from './workbench-state.ts'
import { caseNameHistory } from './case-naming.ts'
import { observationCapability } from './observations.ts'
import { withReadProjection } from './read-projection.ts'
import { delegationResultSummary, readableResults, workbenchKnowledge, workbenchKnowledgeDetail } from './workbench-results.ts'
import { savedMaterials } from './workbench-materials.ts'
import type { ModelSettings } from '../deepseek.ts'
import { DomainWorkspace } from './workspace.ts'
import { LegacyHistory } from './history.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import type { DomainCommands } from './commands.ts'
import { executionPack, executionMarkdown } from '../execution/export.ts'
import { validSourceCategory, validWorkbenchGraphRecord, validWorkbenchReviewOrigin, validWorkbenchSession, validWorkbenchSkillAction, platformLink, workspaceTarget, workspaceDocumentEntry, REVALIDATION_HANDOFF, WORKBENCH, workContinuationActions } from '../platform-navigation.ts'
import { styleWorkbench, workbenchDocument } from '../workbench-style.ts'
import { caseQuestions } from './questions.ts'
import { workbenchQuestion } from './workbench-questions.ts'
import { readKnowledgeDecisionTables } from './knowledge-decision-tables.ts'
import { revalidationSection } from './workbench-revalidation.ts'
import { investigationCoverage } from './coverage.ts'
import { caseOutcomes } from './outcomes.ts'
import { admitOperator, admittedWriteSource, hasRole, signedCommand, type AccessPolicy } from './access.ts'

const COVERAGE_NOTE = '补读当前授权材料。用 tacit_coverage kind=materials basis=case 查询尚缺正文，从每份 nextRead 开始用 tacit_read count=32 成批核读。对原图使用 tacit_image；优先实际尝试有旧来源限制的公开文章、论文摘要和项目，再按剩余链接额度获取与事项有关的正文并核读。逐项区分已读、需文档授权、站点限制或预算剩余，不重复采集已知无变化的失败。报告实际新增读取及剩余量。'

async function form(request: IncomingMessage) {
  if (!request.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) throw new Error('表单格式无效')
  let text = '', size = 0
  for await (const chunk of request) { size += Buffer.byteLength(chunk); if (size > 320000) throw new Error('表单过大'); text += chunk }
  const fields = new URLSearchParams(text)
  const repeated = ['sourceIds', 'knowledgeRevisionIds', ...(request.url === '/tacit/skills/trial' ? ['capabilityKeys'] : []),
    ...(request.url === ENTERPRISE_SOURCE_ACTION ? ['kinds'] : [])]
  for (const key of fields.keys()) if (!repeated.includes(key) && fields.getAll(key).length !== 1) throw new Error('表单字段重复')
  return fields
}
/** Script-free form; the parent Harness panel supplies submission feedback without changing its payload. */
function investigationForm(current: { id: string; title: string; objective: string; scope: string; revision: number }, token: string, directory = '', root = '', paused = false, budgetMode = 'meter-only'): string {
  const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
  return '<form method="post" data-tacit-case-local-source action="/tacit/investigation/start">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id)
    + hidden('expectedRevision', current.revision) + hidden('title', current.title) + hidden('objective', current.objective) + hidden('scope', current.scope)
    + '<label>工作目标<select name="purpose"><option value="investigation">调查业务问题</option><option value="build_work_graph">构建业务轨迹与决策依据</option><option value="acceptance_precheck">验收前辅助检查</option><option value="implementation_audit">需求与实施核对</option></select></label>'
    + '<label>模型用量方式<select name="budgetMode"><option value="meter-only"' + (budgetMode === 'meter-only' ? ' selected' : '') + '>仅计量：按实际用量付费，不设经济上限</option><option value="limited"' + (budgetMode === 'limited' ? ' selected' : '') + '>受案件预算限制：需要单次输出预留上限</option></select></label>'
    + '<label>资料文件夹或视频链接<input name="directory" required aria-describedby="material-directory-help" placeholder="选择资料文件夹，或粘贴支持的视频链接" value="' + e(directory) + '"></label>'
    + '<div class="wb-actions"><button class="secondary" type="button" data-tacit-directory-picker data-tacit-root="' + e(root) + '">选择本机文件夹</button><small data-tacit-picker-fallback>也可以手动粘贴完整路径，例如 /Users/你的名字/资料/本次调查。</small></div>'
    + '<p>请把同一事项的聊天文件、截图和文档放在这个文件夹。提交后会扫描该目录及其中的文件，保存解析结果；关联链接仍受原访问授权限制。</p>'
    + '<p id="material-directory-help" class="muted">文件夹中的文档、图片和聊天导出会保存原件并解析。支持的视频链接会保留来源并进入调查；需要登录或无法读取时会说明原因。其他网页链接可在对话的“附上信息来源”中提交。</p>'
    + '<details><summary>读取范围与准备说明</summary><p>提交即允许本事项只读所选文件夹及其中的文件，不会向其他事项开放，也不会获得写入权限。可以选择默认目录以外的本机文件夹，无需修改服务启动配置。</p><p>默认资料目录：<code>' + e(root || '未配置') + '</code></p><p>文件必须能被运行 Harness 的这台机器访问。服务端会核对真实路径与文件身份，拒绝符号链接；来源被替换或授权撤销后需重新选择。</p><p>本地解析、图片识读可能需要数分钟；完成后会自动进入调查进度。准备期间请勿重复提交；仅选择目录不会提交。</p></details>'
    + (paused ? '<p class="notice">当前处理已暂停：本次提交会准备材料并保存任务，不会解除暂停或立刻开始 AI。准备完成后不需要重复提交。</p>' : '<p class="notice">当前处理未暂停：材料准备完成后，调查任务可能立即调用已配置 AI 并产生用量。</p>')
    + '<label class="wb-check"><input type="checkbox" required><span>我已核对资料范围，并了解提交后将保存调查任务；运行时会调用 AI 并按本案规则计量费用。</span></label>'
    + '<button type="submit">准备材料并提交调查</button></form>'
}
export function workspaceHttp(ctx: Context, runtime: Runtime, repository: DomainRepository, ledger: BudgetLedger,
  commands: DomainCommands, configuration: () => ModelSettings, modelConfigured: () => boolean | Promise<boolean> = () => false,
  access: AccessPolicy = { principalId: 'local-profile-operator', principalLabel: 'Harness 本地操作员', roles: ['admin'] },
  readiness?: () => Promise<ProviderReadiness>) {
  const token = randomBytes(32).toString('hex'), workspace = new DomainWorkspace(runtime, repository, ledger)
  const historyImports = feishuHistoryImports(runtime, repository, commands)
  const connectionPage = (owner: string, params: URLSearchParams, error = '', notice = '') => {
    const caseId = params.get('case') ?? ''
    return feishuConnectionPage(runtime, token, owner, params, error, notice, workspace.workCase('local', caseId),
      hasRole(access, 'admin') && !repository.readOnly(), observations(repository, caseId), historyImports.publicStatus(caseId))
  }
  const releaseWorkspace = ctx.webServer.register({ kind: 'prefix', path: '/tacit', handler: async (request, response) => {
    const origin = `${ctx.webServer.protocol ?? 'http:'}//127.0.0.1:${ctx.webServer.port}`, url = new URL(request.url ?? '/', origin)
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'none'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'")
    response.setHeader('X-Frame-Options', 'SAMEORIGIN')
    const inlinePost = request.method === 'POST' && request.headers.accept === 'application/json' && request.headers['x-tacit-request'] === '1'
    const inlineMessage = inlinePost && url.pathname === '/tacit/delegation/submit'
    const inlineContinuation = inlinePost && (workContinuationActions.has(url.pathname) || url.pathname === REVALIDATION_HANDOFF)
    const finishContinuation = (caseId: string, anchor: string) => {
      if (inlineContinuation) {
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({ caseId }))
      } else {
        response.writeHead(303, { Location: viewUrl(caseId, 'progress') + anchor }); response.end()
      }
    }
    let investigationDraft: URLSearchParams | undefined
    let delegationDraft: URLSearchParams | undefined
    let continuationCaseId: string | undefined
    let connectionDraft: URLSearchParams | undefined
    try {
      if (request.headers.host !== new URL(origin).host) throw new Error('Invalid host')
      const admission = admitOperator(ctx, request, access)
      if (typeof admission === 'number') {
        if (admission === 401 && request.method === 'GET') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.writeHead(401); response.end(browserEntryPage(workspaceTarget(url.pathname + url.search + url.hash) ?? WORKBENCH)); return }
        response.writeHead(admission); response.end(admission === 401 ? 'Harness authentication required' : 'Request is not trusted'); return
      }
      const required = request.method !== 'POST' ? 'viewer' : ['/tacit/work-graph/pilot-review', '/tacit/review', '/tacit/questions/answer', '/tacit/skills/publish', '/tacit/recovery/continue', '/tacit/recovery/continue-group', '/tacit/recovery/shared-coordinator'].includes(url.pathname) ? 'approver' : 'operator'
      if (!hasRole(access, required)) { response.writeHead(403); response.end(`DeepTacit role required: ${required}`); return }
      const entry = workspaceDocumentEntry(request.method, typeof request.headers['sec-fetch-dest'] === 'string' ? request.headers['sec-fetch-dest'] : undefined, url.pathname + url.search)
      if (entry) {
        response.setHeader('Vary', 'Sec-Fetch-Dest')
        response.writeHead(303, { Location: entry }); response.end(); return
      }
      if (request.method === 'GET' && url.pathname === '/tacit/observation/status') {
        const caseId = url.searchParams.get('case') ?? ''
        if (url.searchParams.getAll('case').length !== 1 || [...url.searchParams.keys()].some(key => key !== 'case')) throw new Error('收件状态参数无效')
        if (!workspace.workCase('local', caseId)) throw new Error('未找到当前事项')
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify({ caseId, sources: sourceSubscriptionStatus(runtime, repository, caseId) })); return
      }
      if (request.method === 'GET' && url.pathname === FEISHU_CONNECTION + '/history-status') {
        const caseId = url.searchParams.get('case') ?? ''
        if (!workspace.workCase('local', caseId)) throw new Error('未找到当前事项')
        response.setHeader('Content-Type', 'application/json; charset=utf-8')
        response.end(JSON.stringify(historyImports.publicStatus(caseId))); return
      }
      if (request.method === 'GET' && url.pathname === FEISHU_CONNECTION) {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(connectionPage(admission.signature.principalId, url.searchParams)); return
      }
      if (request.method === 'POST') {
        repository.assertWritable()
        if (!admittedWriteSource(request, origin) || request.url !== url.pathname) throw new Error('请求来源无效')
        const fields = await form(request)
        if (fields.get('token') !== token) throw new Error('操作令牌无效，请刷新页面')
        fields.delete('token')
        // Names submitted by forms are display input only; authenticated commands use the server-owned operator label.
        fields.set('actor', admission.signature.principalLabel)
        if (url.pathname === ENTERPRISE_SOURCE_ACTION) {
          const caseId = fields.get('caseId') ?? '', connector = ConnectorId.parse(fields.get('connector')), action = fields.get('action')
          if (!workspace.workCase('local', caseId)) throw new Error('未找到当前事项')
          const common = { key: fields.get('key'), caseId, actor: admission.signature.principalLabel, action }
          if (action === 'test') {
            const generation = activeConnector(runtime, connector)?.generation
            const result = await callEnterprise(runtime, connector, 'probe', {}, runtime.lifetime) as { state: string }
            setEnterpriseMeta(repository, enterpriseProbeKey(connector), { state: result.state, generation, at: new Date().toISOString() })
            const kind = runtime.sources.kind(connector)
            if (kind?.enterprise) runtime.context(kind).report(connector, result.state === 'ok'
              ? { state: 'ready', detail: 'MCP 连接测试通过' } : { state: 'error', detail: 'MCP 连接测试失败' })
          } else if (action === 'grant') {
            changeEnterpriseGrant(runtime, repository, { ...common, connector, observe: fields.get('observe') === 'yes', scope: {
              project: fields.get('project'), versions: (fields.get('versions') ?? '').split(/[,，]/).map(value => value.trim()),
              kinds: fields.getAll('kinds'), from: (fields.get('from') ?? '') + 'T00:00:00.000Z', to: (fields.get('to') ?? '') + 'T23:59:59.999Z',
            } })
          } else {
            changeEnterpriseGrant(runtime, repository, { ...common, rootId: fields.get('rootId'), expectedRevision: Number(fields.get('expectedRevision')) })
          }
          response.writeHead(303, { Location: viewUrl(caseId, 'materials', { sourceCategory: 'enterprise', sourceConnection: connector }) })
          response.end(); return
        }
        if (url.pathname === FEISHU_CONNECTION + '/reception') {
          if (!hasRole(access, 'admin')) { response.writeHead(403); response.end('需要管理员权限'); return }
          const caseId = fields.get('case') ?? '', listen = fields.get('listen') ?? ''
          const step = fields.get('step')
          if (step) connectionDraft = new URLSearchParams({ case: caseId, step })
          if (!/^[0-9]+$/.test(fields.get('revision') ?? '')) throw new Error('设置版本无效，请刷新后重试')
          const result = await saveConnectionScope(runtime, Number(fields.get('revision')), 'group', fields.get('chat') ?? '', listen)
          if (request.headers.accept === 'application/json') {
            response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ revision: result.revision, listen })); return
          }
          const target = step ? FEISHU_CONNECTION + '?' + new URLSearchParams({ case: caseId, step }) : viewUrl(caseId, 'materials', { sourceCategory: 'feishu' })
          response.writeHead(303, { Location: target }); response.end(); return
        }
        if (url.pathname === '/tacit/observation/repair-direct') {
          const caseId = fields.get('caseId') ?? ''
          if (!workspace.workCase('local', caseId) || !sourceSubscriptionStatus(runtime, repository, caseId).length) throw new Error('未找到本事项的飞书订阅')
          await repairFeishuDirectConnection(runtime)
          response.writeHead(303, { Location: viewUrl(caseId, 'materials', { sourceCategory: 'feishu' }) }); response.end(); return
        }
        if (url.pathname === '/tacit/observation/reconnect') {
          const caseId = fields.get('caseId') ?? ''
          if (!workspace.workCase('local', caseId) || !runtime.sources.instance('feishu')?.enabled) throw new Error('请先配置并启用本事项的飞书来源')
          await runtime.context(feishuKind).recoverFeishu?.()
          response.writeHead(303, { Location: viewUrl(caseId, 'materials', { sourceCategory: 'feishu' }) }); response.end(); return
        }
        if (url.pathname === '/tacit/knowledge/manage') {
          const result = manageKnowledge(repository, signedCommand({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) }, admission.signature))
          const knowledgeRevisionId = fields.get('knowledgeRevisionId')!
          if (request.headers.accept === 'application/json' && request.headers['x-tacit-request'] === '1') {
            const tables = readKnowledgeDecisionTables(runtime.machine.stateDir, result.caseId)
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
            response.end(JSON.stringify({ caseId: result.caseId, state: (result.value as { state: string }).state,
              knowledgeObjectId: (result.value as { knowledgeObjectId: string }).knowledgeObjectId,
              detail: workbenchKnowledgeDetail(repository, result.caseId, knowledgeRevisionId, undefined, token, hasRole(access, 'approver') ? token : undefined, tables.get(knowledgeRevisionId)), knowledge: workbenchKnowledge(repository, result.caseId, tables), knowledgeGraph: workCanvasView(repository, workGraph(repository, result.caseId, { offset: 0, limit: 100 }), new URLSearchParams(), true).replace(/data-work-select=/g, 'data-tacit-drawer="依据与版本" data-graph-record=').replace(/&amp;graphView=(?:canvas|list)/g, '') })); return
          }
          response.writeHead(303, { Location: viewUrl(result.caseId, 'work', { selected: knowledgeRevisionId }) + '#knowledge-detail' }); response.end(); return
        }
        if (url.pathname === '/tacit/recovery/shared-coordinator') {
          const result = recoverSharedCoordinator(runtime, repository, ledger, signedCommand(Object.fromEntries(fields), admission.signature), access)
          finishContinuation(result.caseId, '#model-recovery'); return
        }
        if (url.pathname === '/tacit/recovery/continue-group') {
          const result = recoverModelGroup(runtime, repository, ledger, signedCommand(Object.fromEntries(fields), admission.signature), access)
          finishContinuation(result.caseId, '#model-recovery'); return
        }
        if (url.pathname === '/tacit/recovery/continue') {
          const result = recoverModelTask(runtime, repository, ledger, signedCommand(Object.fromEntries(fields), admission.signature), access)
          finishContinuation(result.caseId, '#model-recovery'); return
        }
        if (url.pathname === '/tacit/skills/repair-and-continue') {
          continuationCaseId = fields.get('caseId') ?? ''
          const result = continueSkillRepair(runtime, repository, ledger, Object.fromEntries(fields))
          finishContinuation(result.caseId, '#delegation-continuation'); return
        }
        if (url.pathname === '/tacit/tasks/continue') {
          continuationCaseId = fields.get('caseId') ?? ''
          const result = continueBlockedTask(runtime, repository, ledger, Object.fromEntries(fields))
          finishContinuation(result.caseId, '#investigation-progress'); return
        }
        if (url.pathname === '/tacit/delegation/continue') {
          continuationCaseId = fields.get('caseId') ?? ''
          const result = continueDelegation(runtime, repository, ledger, commands, { ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) })
          finishContinuation(result.caseId, '#delegation-continuation'); return
        }
        if (url.pathname === FEISHU_CONNECTION + '/bind') {
          const caseId = fields.get('caseId') ?? '', key = fields.get('key') ?? '', testId = fields.get('testId') ?? ''
          const observe = fields.get('observe') === 'true', owner = admission.signature.principalId, actor = admission.signature.principalLabel
          connectionDraft = new URLSearchParams({ case: caseId, step: '1' })
          const alreadyRunning = feishuHistoryRunning(historyImports.status(caseId))
          let notice = ''
          if (!alreadyRunning && !historyImports.submitted(caseId, key)) {
            bindFeishuConnection(runtime, repository, commands, { key, caseId, testId, expectedRevision: Number(fields.get('expectedRevision')), observe, actor }, owner)
            if (currentDelegation(repository, caseId)?.value.state === 'active')
              historyImports.start({ caseId, key, testId, observe, actor, owner, source: connectionSource(runtime, testId, owner) })
            else notice = '会话已加入信息源。委托目前暂停，可在继续委托后提交历史读取。'
          }
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.end(connectionPage(owner, connectionDraft, '', notice)); return
        }
        if ([FEISHU_CONNECTION + '/scope', FEISHU_CONNECTION + '/test', FEISHU_CONNECTION + '/refresh', FEISHU_CONNECTION + '/application', FEISHU_CONNECTION + '/check'].includes(url.pathname)) {
          if (!hasRole(access, 'admin')) { response.writeHead(403); response.end('DeepTacit role required: admin'); return }
          connectionDraft = new URLSearchParams(fields)
          connectionDraft.delete('appSecret')
          const next = new URLSearchParams({ step: fields.get('step') ?? '1', mode: fields.get('mode') === 'group' ? 'group' : 'private' })
          if (fields.get('case')) next.set('case', fields.get('case')!)
          if (fields.get('chat')) next.set('chat', fields.get('chat')!)
          if (url.pathname.endsWith('/application') || url.pathname.endsWith('/check')) {
            try {
              if (url.pathname.endsWith('/application')) {
                if (runtime.configured() && runtime.deployment?.feishu && fields.get('replace') !== 'true') throw new Error('请确认更新当前应用连接')
                await saveFeishuApplication(runtime, Number(fields.get('revision')), fields.get('appId') ?? '', fields.get('appSecret') ?? '', fields.get('cli') ?? '')
                // Restart uses the existing Source/Setup lifecycle. The next page checks the new identity after restart.
                response.setHeader('Content-Type', 'text/html; charset=utf-8')
                response.end(connectionPage(admission.signature.principalId, new URLSearchParams({ ...Object.fromEntries(next), step: '1' }), '', '应用已保存，正在重新建立消息连接。请稍候点击“刷新连接状态”。')); return
              }
              const info = await checkFeishuApplication(serverLinkOptions(runtime.machine.stateDir).options, AbortSignal.any([runtime.lifetime, AbortSignal.timeout(45000)]))
              response.setHeader('Content-Type', 'text/html; charset=utf-8')
              response.end(connectionPage(admission.signature.principalId, new URLSearchParams({ ...Object.fromEntries(next), step: '1' }), '', '官方认证已通过：' + info.name + '。消息权限及实际收件仍需单独验证。')); return
            } catch (error) { throw new Error(connectionSetupError(error)) }
            finally { fields.delete('appSecret') }
          }
          if (url.pathname.endsWith('/scope')) {
            await saveConnectionScope(runtime, Number(fields.get('revision')), fields.get('mode') ?? '', fields.get('chat') ?? '')
            next.set('step', '3')
          } else if (url.pathname.endsWith('/refresh')) {
            await runtime.settings.refreshLabels('feishu'); next.set('step', '2')
          } else {
            const test = beginConnectionTest(runtime, admission.signature.principalId, fields.get('mode') ?? '', fields.get('chat') ?? '')
            next.set('step', '3'); next.set('test', test.id)
          }
          response.writeHead(303, { Location: FEISHU_CONNECTION + '?' + next }); response.end(); return
        }
        if (url.pathname === '/tacit/observation/state') {
          const result = commands.observationState({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'overview') + '#delegation-conversation' }); response.end(); return
        }
        if (url.pathname === REVALIDATION_HANDOFF) {
          const result = handoffDelegatedRevalidation(repository, Object.fromEntries(fields))
          if (inlineContinuation) finishContinuation(result.caseId, '')
          else { response.writeHead(303, { Location: viewUrl(result.caseId, 'results') + '#change-impact' }); response.end() }
          return
        }
        if (url.pathname === '/tacit/delegation/submit' || url.pathname === '/tacit/delegation/state') {
          if (url.pathname.endsWith('/submit')) delegationDraft = new URLSearchParams(fields)
          if (url.pathname.endsWith('/submit') && fields.get('connection')) {
            const source = connectionSource(runtime, fields.get('connection')!, admission.signature.principalId)
            fields.set('source', [fields.get('source') ?? '', source].filter(Boolean).join('\n'))
            fields.delete('connection')
          }
          const raw = { ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')), ...(url.pathname.endsWith('/submit') ? { observe: fields.get('observe') === 'true' } : {}) }
          const result = url.pathname.endsWith('/submit') ? commands.delegate(raw) : commands.delegationState(raw)
          if (inlineMessage) {
            response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            response.end(JSON.stringify({ caseId: result.caseId, caseRevision: repository.latest(result.caseId, result.caseId)!.revision, messageRevisionId: result.id, target: viewUrl(result.caseId, 'overview') + '#delegation-conversation' })); return
          }
          response.writeHead(303, { Location: viewUrl(result.caseId, 'overview') + '#delegation-conversation' }); response.end(); return
        }
        if (url.pathname === '/tacit/investigation/start') {
          investigationDraft = new URLSearchParams(fields)
          if (fields.get('budgetMode') === 'limited' && !configuration().maxOutputTokens) throw new Error('当前模型没有单次输出预留上限；请选择仅计量，或先由管理员配置预算与输出预留。尚未导入或启动调查。')
          const result = await commands.investigate({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) }, runtime.lifetime, { userSelectedSource: true })
          response.writeHead(303, { Location: WORKBENCH + '/investigation?case=' + encodeURIComponent(result.caseId) + '&view=progress#investigation-progress' }); response.end(); return
        }
        if (url.pathname === '/tacit/material/reparse-archive') {
          const caseId = fields.get('caseId') ?? '', revisionId = fields.get('revisionId') ?? ''
          await commands.reparseArchive({ caseId, revisionId, key: 'reparse-archive-' + fields.get('key'), actor: admission.signature.principalLabel }, runtime.lifetime)
          const selected = repository.revision(revisionId)!, latest = repository.latest(caseId, selected.objectId)!
          const source = latest.value as Material
          const filters: Record<string, string> = source.remote?.provider === 'feishu' ? { sourceCategory: 'feishu', sourceChat: source.remote.chatId } : {}
          response.writeHead(303, { Location: viewUrl(caseId, 'materials', { ...filters, source: latest.id }) + '#material-preview' }); response.end(); return
        }
        if (url.pathname === '/tacit/work-graph/tasks') {
          const result = commands.requestWorkTask({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'progress') }); response.end(); return
        }
        if (url.pathname === '/tacit/work-graph/skill-request') {
          const result = commands.requestWorkSkills({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')), knowledgeRevisionIds: fields.getAll('knowledgeRevisionIds') })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'advanced') + '#business-skills' }); response.end(); return
        }
        if (url.pathname === '/tacit/work-graph/pilot-review') {
          const raw = Object.fromEntries(fields), examples = []
          for (let index = 0; index < 6; index++) {
            const prefix = 'example-' + index + '-', traceRevisionId = raw[prefix + 'trace'], trialRevisionId = raw[prefix + 'trial']
            if (!traceRevisionId && !trialRevisionId) continue
            examples.push({ traceRevisionId, trialRevisionId, usable: raw[prefix + 'usable'] === 'true',
              ...Object.fromEntries(['criticalErrors', 'withoutSkillMs', 'withSkillMs', 'manualEditsBefore', 'manualEditsAfter'].map(key => [key, Number(raw[prefix + key])])),
              omissions: (raw[prefix + 'omissions'] ?? '').split('\n').map(item => item.trim()).filter(Boolean),
              falsePositives: (raw[prefix + 'falsePositives'] ?? '').split('\n').map(item => item.trim()).filter(Boolean), explanation: raw[prefix + 'explanation'] })
          }
          const result = commands.reviewWorkPilot(signedCommand({ key: raw.key, caseId: raw.caseId, candidateRevisionId: raw.candidateRevisionId, expectedDigest: raw.expectedDigest,
            actor: raw.actor, expectedRevision: Number(raw.expectedRevision), decision: raw.decision, reason: raw.reason,
            ...(raw.evaluationSuiteRevisionId ? { evaluationSuiteRevisionId: raw.evaluationSuiteRevisionId } : {}), referenceAnswersReviewed: raw.referenceAnswersReviewed === 'true', examples }, admission.signature))
          response.writeHead(303, { Location: viewUrl(result.caseId, 'work') }); response.end(); return
        }
        if (url.pathname === '/tacit/skills/request') {
          const fieldsObject = Object.fromEntries(fields)
          const result = commands.requestSkill({ ...fieldsObject, expectedRevision: Number(fields.get('expectedRevision')), knowledgeRevisionIds: fields.getAll('knowledgeRevisionIds') })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'advanced') + '#business-skills' }); response.end(); return
        }
        if (['/tacit/skills/check', '/tacit/skills/evaluation', '/tacit/skills/judgment'].includes(url.pathname)) {
          const raw = Object.fromEntries(fields)
          const result = url.pathname.endsWith('/check') ? commands.requestSkillCheck(raw)
            : url.pathname.endsWith('/judgment') ? commands.requestSkillJudgment(raw)
            : commands.freezeSkillSuite({ ...raw, model: JSON.parse(String(raw.model)), cases: JSON.parse(String(raw.cases)) })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'advanced') + '#business-skills' }); response.end(); return
        }
        if (url.pathname === '/tacit/skills/publish') {
          const raw = Object.fromEntries(fields)
          const result = commands.publishSkill(signedCommand({ ...raw, expectedRegistryRevision: Number(fields.get('expectedRegistryRevision')),
            businessApproval: fields.get('businessApproval') === 'true' }, admission.signature))
          response.writeHead(303, { Location: viewUrl(result.caseId, 'advanced') + '#business-skills' }); response.end(); return
        }
        if (url.pathname === '/tacit/skills/trial') {
          const result = commands.requestSkillTrial(skillTrialFormCommand(fields))
          response.writeHead(303, { Location: viewUrl(result.caseId, 'advanced') + '#business-skills' }); response.end(); return
        }
        if (url.pathname === '/tacit/review') {
          const input = Object.fromEntries(fields)
          const result = commands.review(signedCommand({ ...input, ...(input.scope ? { scope: JSON.parse(input.scope) } : {}) }, admission.signature))
          response.writeHead(303, { Location: viewUrl(result.caseId, 'results') }); response.end(); return
        }
        if (url.pathname === '/tacit/questions/answer') {
          const knowledgeRevisionId = fields.get('knowledgeRevisionId')
          fields.delete('knowledgeRevisionId')
          const knowledge = knowledgeRevisionId ? repository.revision(knowledgeRevisionId) : undefined
          if (knowledgeRevisionId && (knowledge?.kind !== 'knowledge' || knowledge.caseId !== fields.get('caseId'))) throw new Error('知识不属于当前事项')
          const result = commands.answerQuestion(signedCommand({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')),
            expectedAnswerRevision: Number(fields.get('expectedAnswerRevision')) }, admission.signature))
          const location = knowledge ? viewUrl(result.caseId, 'work', { selected: knowledge.id }) + '#knowledge-supplement'
            : viewUrl(result.caseId, 'questions') + '#necessary-questions'
          response.writeHead(303, { Location: location }); response.end(); return
        }
        if (url.pathname === '/tacit/links/acquire') {
          const caseId = fields.get('caseId') ?? '', sourceId = fields.get('sourceId') ?? '', address = fields.get('url') ?? ''
          const current = repository.latest(caseId, caseId)
          const mandateId = (current?.value as { mandateId?: string })?.mandateId
          if (!mandateId || current?.revision !== Number(fields.get('expectedRevision'))) throw new Error('事项已更新，请刷新后再获取链接')
          const context = () => {
            assertCaseRunning(repository, caseId)
            repository.assertWritable()
            const activeId = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
            if (activeId !== mandateId || !repository.mandate(mandateId)?.active || !repository.sourceAllowed(mandateId, sourceId)) throw new Error('当前来源授权已变化')
            return { caseId, mandateId }
          }
          const result = await acquireRecordedLink(runtime, repository, sourceId, address, runtime.lifetime, admission.signature.principalLabel, 'user', context)
          response.writeHead(303, { Location: viewUrl(caseId, 'materials', { sourceCategory: 'links', ...(result.materialId ? { source: result.materialId } : {}) }) + (result.materialId ? '#material-preview' : '') }); response.end(); return
        }
        if (url.pathname === '/tacit/links/refresh') {
          const result = commands.refreshLink({ ...Object.fromEntries(fields), expectedRevision: Number(fields.get('expectedRevision')) })
          response.writeHead(303, { Location: viewUrl(result.caseId, 'materials', { sourceDetail: 'coverage' }) + '#read-coverage' }); response.end(); return
        }
        const routes: Record<string, string> = { '/tacit/cases/save': 'save', '/tacit/results/save': 'result', '/tacit/feedback/save': 'feedback', '/tacit/sources/save': 'source', '/tacit/analysis/start': 'analyze' }
        if (routes[url.pathname] !== fields.get('action')) throw new Error('Unknown workspace operation')
        const input: Record<string, unknown> = Object.fromEntries(fields)
        if (fields.has('expectedRevision')) input.expectedRevision = Number(fields.get('expectedRevision'))
        if (input.action === 'save' && fields.has('expectedTitleRevision')) input.expectedTitleRevision = Number(fields.get('expectedTitleRevision'))
        if (input.action === 'analyze') input.sourceIds = fields.getAll('sourceIds')
        const result = workspace.save('local', input)
        const nextView: WorkbenchView = input.action === 'save' && input.expectedRevision === 0 ? 'materials' : input.action === 'result' || input.action === 'feedback' ? 'results' : input.action === 'analyze' ? 'progress' : input.action === 'source' ? 'materials' : 'overview'
        response.writeHead(303, { Location: viewUrl(result.caseId, nextView) }); response.end(); return
      }
      if (request.method !== 'GET') { response.writeHead(405); response.end(); return }
      if (['/tacit', '/tacit/', '/tacit/investigation'].includes(url.pathname)) {
        const target = WORKBENCH + (url.pathname.endsWith('/investigation') ? '/investigation' : '') + url.search
        response.writeHead(302, { Location: platformLink(target) }); response.end(); return
      }
      if (['/tacit/history', '/tacit/history/result.md', '/tacit/history/result.json', '/tacit/history/investigation', '/tacit/history/investigation.md', '/tacit/history/investigation.json'].includes(url.pathname)) {
        const database = url.searchParams.get('database'), project = url.searchParams.get('project') ?? 'local'
        if (!database) throw new Error('选择历史数据库后查看；可从 /tacit/api/history 获取数据库清单')
        const history = new LegacyHistory(repository, database)
        if (url.pathname.includes('/investigation')) {
          const run = history.run(project, url.searchParams.get('run') ?? '')
          if (!run) throw new Error('Unknown historical investigation')
          const pack = executionPack(run, history.reviews(project, run.id), history.evaluations(project, run.id))
          if (url.pathname.endsWith('.md') || url.pathname.endsWith('.json')) {
            if (pack.id !== url.searchParams.get('pack')) throw new Error('Historical investigation export digest mismatch')
            const md = url.pathname.endsWith('.md')
            response.setHeader('Content-Type', md ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8')
            response.end(md ? executionMarkdown(pack) : JSON.stringify(pack, null, 2)); return
          }
          const query = new URLSearchParams({ database, project, run: run.id, pack: pack.id })
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.end(workbenchDocument('DeepTacit 只读调查历史', '<a class="button secondary" href="' + WORKBENCH + '">返回工作台</a><p>旧执行记录，只读访问；不启动旧控制器。</p><a class="button secondary" href="/tacit/history/investigation.md?' + e(query) + '">下载 Markdown</a> · <a class="button secondary" href="/tacit/history/investigation.json?' + e(query) + '">下载 JSON</a><pre>' + e(executionMarkdown(pack)) + '</pre>')); return
        }
        if (url.pathname !== '/tacit/history') {
          const result = history.result(project, url.searchParams.get('result') ?? '')
          if (!result) throw new Error('Unknown historical result')
          const pack = resultPack(result, history.events(project, result.caseId))
          if (pack.id !== url.searchParams.get('pack')) throw new Error('Historical export digest mismatch')
          const md = url.pathname.endsWith('.md')
          response.setHeader('Content-Type', md ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8')
          response.end(md ? markdown(pack) : JSON.stringify(pack, null, 2)); return
        }
        const params = new URLSearchParams(); for (const key of ['case', 'result']) if (url.searchParams.has(key)) params.set(key, url.searchParams.get(key)!)
        let html = page(history, project, '', params, '旧版只读历史；不能从此页面启动旧执行器', { ready: false })
        html = html.replace(/<form\b[\s\S]*?<\/form>/g, '')
        html = html.replace(/href="(\/[^"#]*)"/g, (_match, href: string) => {
          const target = new URL(href.replaceAll('&amp;', '&'), origin)
          if (!['/', '/result.md', '/result.json'].includes(target.pathname)) return 'href="' + WORKBENCH + '"'
          target.pathname = target.pathname === '/' ? '/tacit/history' : '/tacit/history' + target.pathname
          target.searchParams.set('database', database); target.searchParams.set('project', project)
          return 'href="' + e(target.pathname + target.search) + '"'
        })
        html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
        response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(styleWorkbench(html)); return
      }
      if (['/tacit/result.md', '/tacit/result.json'].includes(url.pathname)) {
        const result = workspace.result('local', url.searchParams.get('result') ?? '')
        if (!result) throw new Error('Unknown result')
        const pack = resultPack(result, workspace.events('local', result.caseId))
        if (pack.id !== url.searchParams.get('pack')) throw new Error('下载摘要已变化，请刷新后下载')
        const outcomes = caseOutcomes(repository, result.caseId)
        if (url.searchParams.has('assurance') && url.searchParams.get('assurance') !== outcomes.digest) throw new Error('核验或发布状态已变化，请刷新结果页后下载')
        const assurance = outcomes.items.find(item => item.candidateRevisionId === result.id)
        const withAssurance = url.searchParams.has('assurance')
        const assuranceText = assurance ? '独立AI核验：' + (assurance.needsRevalidation ? '需要重新核验' : assurance.verification.independent ? assurance.verification.verdict ?? '尚无裁决' : '尚无独立核验') +
          '；系统发布：' + (assurance.publication.current ? '当前修订已记录发布' : '未形成当前发布') + '；人工确认：' + (assurance.expert.confirmed ? '已确认该修订' : '尚未确认') : '指定历史或人工结果；当前成果投影不为其提供当前版本背书。'
        response.setHeader('Content-Type', url.pathname.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8')
        response.setHeader('Content-Disposition', 'attachment; filename="deep-tacit-result.' + (url.pathname.endsWith('.md') ? 'md' : 'json') + '"')
        const readable = (withAssurance ? '# 调查结果及后续核验状态\n\n' + assuranceText + '\n\n系统发布不等于生效SOP、生产批准或实际执行。下方原始草稿保持原样，后续状态以上述独立记录为准。\n\n' : '') + markdown(pack)
        response.end(url.pathname.endsWith('.md') ? readable : JSON.stringify(withAssurance ? { ...pack, assurance, assuranceProjectionDigest: outcomes.digest } : pack, null, 2)); return
      }
      if (!['/tacit/workbench', '/tacit/workbench/', '/tacit/workbench/investigation', '/tacit/workbench/status'].includes(url.pathname)) { response.writeHead(404); response.end(); return }
      for (const key of url.searchParams.keys()) {
        if (!['case', 'result', 'view', 'q', 'source', 'region', 'page', 'trace', 'asOf', 'graphView', 'graphRecord', 'selected', 'scale', 'recheck', 'candidate', 'package', 'file', 'skillScope', 'skillAction', 'panel', 'sourceCategory', 'sourceChat', 'sourceConnection', 'sourceDetail', 'session', 'fromReview'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error('工作台链接参数无效')
      }
      if (url.searchParams.has('view') && !WORKBENCH_VIEWS.includes(url.searchParams.get('view') as WorkbenchView)) throw new Error('未知的工作台页面')
      if (url.searchParams.has('page') && !/^\d{1,6}$/.test(url.searchParams.get('page')!)) throw new Error('材料页码无效')
      for (const key of ['case', 'result', 'source', 'region', 'trace', 'asOf', 'graphView', 'selected', 'scale', 'recheck']) if ((url.searchParams.get(key)?.length ?? 0) > 200) throw new Error('工作台标识过长')
      for (const key of ['candidate', 'package', 'file']) {
        if (url.searchParams.has(key) && (url.searchParams.get('view') !== 'skills' || !url.searchParams.get(key) || url.searchParams.get(key)!.length > 200)) throw new Error('技能阅读参数无效')
      }
      if (!validSourceCategory(url.searchParams)) throw new Error('未知的信息源类别')
      if (!validWorkbenchSkillAction(url.searchParams) || url.searchParams.has('skillAction') && url.pathname !== WORKBENCH) throw new Error('技能试用链接无效')
      if (url.searchParams.has('graphRecord') && (url.pathname !== WORKBENCH || !validWorkbenchGraphRecord(url.searchParams))) throw new Error('图谱记录链接无效')
      if (url.searchParams.has('session') && (url.pathname !== WORKBENCH || !validWorkbenchSession(url.searchParams))) throw new Error('会话链接无效')
      if (url.searchParams.has('fromReview') && (url.pathname !== WORKBENCH || !validWorkbenchReviewOrigin(url.searchParams))) throw new Error('复核来源链接无效')
      if (url.searchParams.has('skillScope') && (url.searchParams.get('view') !== 'skills' || !['all', 'single'].includes(url.searchParams.get('skillScope')!))) throw new Error('技能图谱范围无效')
      if ((url.searchParams.get('q')?.length ?? 0) > 500) throw new Error('搜索内容过长')
      const params = url.searchParams
      if (url.pathname.endsWith('/investigation') && (!params.has('view') || params.get('view') === 'materials') && !params.has('sourceCategory')) params.set('sourceCategory', 'local')
      let config: ModelSettings | undefined; try { config = configuration() } catch { /* Saved knowledge remains readable without model settings. */ }
      let configured = false; try { configured = !!config && await modelConfigured() } catch { /* Status remains readable when credentials are unavailable. */ }
      const provider = await readiness?.()
      return withReadProjection(repository, () => {
        const current = params.get('case') ? workspace.workCase('local', params.get('case')!) : undefined
        const canOperate = hasRole(access, 'operator')
        const answerToken = !repository.readOnly() && hasRole(access, 'approver') ? token : undefined
        if (params.has('case') && !current) throw new Error('本项目未找到该工作事项。')
        if (params.has('result') && (!current || workspace.result('local', params.get('result')!)?.caseId !== current.id)) throw new Error('本事项未找到该工作结果。')
        if (url.pathname === '/tacit/workbench/status') {
          if (!current || [...params.keys()].some(key => key !== 'case')) throw new Error('请选择一个当前事项查看状态')
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          const state = workbenchState(runtime, repository, ledger, current.id, configured, provider, canOperate)
          response.end(JSON.stringify({ revision: state.contentRevision, status: workbenchStatus(state, current.id) })); return
        }
        const requestedView = (params.get('view') ?? (params.has('result') ? 'results' : url.pathname.endsWith('/investigation') ? 'materials' : 'overview')) as WorkbenchView
        const initialDetail = current && requestedView !== 'overview' && !params.has('panel') && request.headers['sec-fetch-dest'] === 'iframe'
          ? viewUrl(current.id, requestedView, Object.fromEntries(params)) : undefined
        const view = initialDetail ? 'overview' : requestedView
        const decisionTables = current && (view === 'overview' || view === 'work') ? readKnowledgeDecisionTables(runtime.machine.stateDir, current.id) : undefined
        const lightweightPanel = params.get('panel') === '1' && (view === 'materials' || params.has('graphRecord'))
        let state = current && !lightweightPanel ? workbenchState(runtime, repository, ledger, current.id, configured, provider, canOperate) : undefined
        let slots: Partial<Record<WorkbenchView, string>> = {}
        let html = ''
        let focusedRevalidation = false
        if (current) {
          const materialState = () => state ??= workbenchState(runtime, repository, ledger, current.id, configured, provider, canOperate)
          const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
          const sessionLink = (sessionId: string, label: string) => '<a class="button secondary" data-tacit-session="' + e(sessionId) + '" target="_top" href="' + e(platformLink(WORKBENCH + '?case=' + encodeURIComponent(current.id)) + '&tacitSession=' + encodeURIComponent(sessionId)) + '">' + e(label) + '</a>'
          const budgetContent = (caseCalls: ReturnType<BudgetLedger['calls']>) => '<section id="case-budget-mode" aria-label="本案预算模式">' + ledger.forCase(current.id).map(budget => {
            const calls = caseCalls.filter(call => call.budgetId === budget.id)
            const tokens = (state: string) => calls.filter(call => call.state === state).reduce((sum, call) => sum + call.inputTokens + call.outputTokens, 0)
            if (budget.mode === 'meter-only') {
              const oldLimits = { maxCalls: budget.maxCalls, maxInputTokens: budget.maxInputTokens, maxOutputTokens: budget.maxOutputTokens,
                maxTotalTokens: budget.maxTotalTokens, maxElapsedMs: budget.maxElapsedMs, maxEstimatedCost: budget.pricing?.maxEstimatedCost }
              return '<div class="notice" data-budget-mode="meter-only" data-budget-id="' + e(budget.id) + '"><strong>本案预算：仅计量，不按经济上限拦截</strong>' +
                '<p>调用次数、输入/输出/总 token、累计时长及估算费用的准入上限已关闭。费用仍计量，旧未知费用不清零；单次请求超时、资料访问范围及未知结果重试保护保持。</p>' +
                '<p>已知结算 token：' + e(tokens('settled')) + '；未知调用保守 token 预留：' + e(tokens('unknown')) + '。这些不是服务商实际账单。</p>' +
                '<details><summary>保存的旧经济上限（当前不启用，仅供审计和恢复有限模式）</summary><pre>' + e(JSON.stringify(oldLimits, null, 2)) + '</pre></details></div>'
            }
            return '<p class="muted" data-budget-mode="limited" data-budget-id="' + e(budget.id) + '">本案预算：有限模式；调用 ' + e(budget.maxCalls) +
              '，输入 token ' + e(budget.maxInputTokens) + '，输出 token ' + e(budget.maxOutputTokens) +
              (budget.maxTotalTokens !== undefined ? '，总 token ' + e(budget.maxTotalTokens) : '') + '。费用及未知预留持续计量。</p>'
        }).join('') + '</section>'
        const statusLabels: Record<string, string> = { pending: '等待派发', running: '任务进行中', waiting: '等待补充信息', blocked: '需要处理阻碍', completed: '任务已提交成果', ended: '该阶段已结束', failed: '任务未完成' }
        const coordinatorLink = (caseCalls: ReturnType<BudgetLedger['calls']>) => {
          const isolated = runtime.coordinatorId?.(current.id)
          const registered = isolated && isolated !== runtime.masterId &&
            repository.store.db.prepare('SELECT 1 FROM tacit_domain_meta WHERE key=?').get('case-coordinator:' + isolated)
          const id = state?.callHistory?.coordinatorSessionId ?? (registered ? isolated : runtime.masterId)
          return id && (id !== runtime.masterId || caseCalls.some(call => call.sessionId === id) || !isolated || isolated === id)
            ? sessionLink(id, '在 DSH 中打开协调会话 ↗') : ''
        }
        const recovery = () => modelRecoverySection(runtime, repository, ledger, current.id, token, access) + delegationContinuationSection(state!, current, token)
        const progress = () => {
          const caseCalls = ledger.calls(current.id)
          const session = params.get('session')
          if (view === 'progress' && session) return workbenchSessionDetail(runtime, repository, current.id, session, caseCalls, state!)
          const tasks = [...new Map(repository.projections(current.id).map(task => [task.ticketId, task])).values()]
          const active: string[] = [], history: string[] = []
          for (const task of tasks) {
            const role = task.assignmentId ? repository.binding(task.ticketId, task.assignmentId)?.role : undefined
            const name = role === 'verifier' ? '独立核验' : role?.startsWith('skill_') ? '业务技能处理' : '材料调查'
            const record = '<section class="wb-task"><h3>' + e(name) + ' · ' + e(statusLabels[task.status] ?? '状态待核对') + '</h3>' +
              (task.reason ? '<p>' + e(task.reason) + '</p>' : '') + '<details><summary>此任务的会话与技术标识</summary><p class="meta">' + e(task.ticketId) + '</p>' +
              (task.sessionId ? workbenchSessionLink(current.id, task.sessionId) : '会话尚未创建') + '</details></section>'
            if (task.status === 'ended' || task.status === 'completed') history.push(record)
            else active.push(record)
          }
          const currentTasks = active.join('') || (history.length ? '<p>当前没有待处理的调查任务。</p>' : state!.materials ? '<p>材料已保存。' +
            (state!.paused ? '当前处理暂停，因此尚未派发 AI 任务。不要重复提交目录。' : '尚未派发 AI 任务，请检查模型和处理状态。') + '</p>' : '<p>尚未添加材料。请先完成添加材料这一步。</p>')
          const historyDetails = history.length ? '<details id="investigation-history" class="wb-history"><summary>历史详情 · ' + history.length + ' 条</summary>' + history.join('') + '</details>' : ''
          return recovery() + (view === 'progress' && params.get('panel') === '1' ? renderWorkbenchStatus(workbenchStatus(state!, current.id)) : '') + `<article id="investigation-progress"><h2>调查进度</h2><p class="muted">本页每10秒只检查状态，有更新时自动显示或提示你刷新；不会因此开始 AI，也不会覆盖正在填写的内容。</p><div class="wb-actions"><a class="button secondary" data-tacit-refresh-progress href="${e(viewUrl(current.id, 'progress'))}">刷新进度</a><a class="button secondary" href="${e(viewUrl(current.id, 'results'))}">查看已有结果</a></div>${currentTasks}${historyDetails}${enterpriseInvestigationHistory(repository, current.id)}
          <p><a class="button secondary" href="${e(viewUrl(current.id, 'materials'))}">添加或替换材料 →</a></p>
          <details><summary>用量、历史调用与高级诊断</summary><section id="model-call-history">${budgetContent(caseCalls)}${caseCalls.filter(call => call.state === 'unknown' || call.state === 'rejected' || call.completionStatus).map(call => '<p class="notice">历史模型调用 ' + e(call.completionStatus ?? call.state) + '：' + e(JSON.stringify(call.diagnostic ?? {})) + '<br>调用记录：' + e(call.callId) + (call.retryAuthorization ? '<br>该历史未知调用已有明确重试授权，保守费用仍保留。' : '') + '</p>').join('')}<p>${coordinatorLink(caseCalls)}</p></section></details></article>`
        }
        const outcomeContent = () => {
          const outcomes = caseOutcomes(repository, current.id)
          return '<article id="outcome-assurance"><h2>成果核验与发布</h2><p class="muted">任务完成、提交候选、独立核验、发布与人工确认分别记录。当前状态绑定具体修订；旧记录不会被删除。</p>' +
          (outcomes.items.length ? '<div class="coverage-gap-scroll" role="region" aria-label="成果核验与发布记录" tabindex="0">' + outcomes.items.map(item => {
            const verdict = item.verification.verdict
            const verification = item.needsRevalidation ? '需要重新核验' : !item.verification.revisionId ? '尚未独立核验'
              : !item.verification.independent ? '核验缺少独立会话' : verdict === 'supported' && item.publication.publishable ? '独立核验通过'
              : verdict === 'contradicted' ? '核验发现矛盾' : '核验证据不足或逐项检查未通过'
            return '<details><summary>' + e(item.title) + ' · 修订 ' + item.revision + ' · ' + e(verification) + '</summary>' +
              '<p>逐项检查：' + item.verification.checked + '/' + item.verification.targets + ' · 支持结论：' + item.verification.supported + '</p>' +
              (item.verification.reason ? '<p>核验说明：' + e(item.verification.reason) + '</p>' : '') +
              item.verification.checks.map(check => '<p class="meta">' + e(({ matters: '事项', knowledge: '知识', artifacts: '成果', answers: '回答', graph: '业务图谱' })[check.group]) + ' · ' + e(check.key) + ' · ' +
                e(({ supported: '支持', contradicted: '矛盾', insufficient: '证据不足' })[check.verdict]) + '：' + e(check.reasoning) + '</p>').join('') +
              '<p>发布：' + (item.publication.current ? '该修订已发布' : item.publication.revisionId ? '曾发布，当前需重新核验或发布' : item.publication.publishable ? '满足发布校验，尚未发布' : '尚未发布') + '</p>' +
              '<p>人工审阅：' + (item.expert.confirmed ? '已确认该修订' : item.expert.decision === 'reject' ? '已驳回' : item.expert.decision === 'needs_evidence' ? '要求补充依据'
                : item.expert.decision === 'adjust_scope' ? '要求调整范围' : item.expert.confirmationRecorded ? '保留历史确认，当前修订仍需复核' : '尚未确认') + '</p>' +
              (item.expert.actor ? '<p class="meta">最近审阅人：' + e(item.expert.actor) + '</p>' : '') +
              '<p class="meta">候选修订：' + e(item.candidateRevisionId) + '</p>' +
              (item.investigatorSessionId ? '<p>' + sessionLink(item.investigatorSessionId, '查看调查会话') + '</p>' : '') +
              (item.verification.sessionId ? '<p>' + sessionLink(item.verification.sessionId, '查看核验会话') + '</p>' : '') + '</details>'
          }).join('') + '</div>' : '<p class="muted">尚未产生调查候选。提交业务调查后，在这里核对各份成果的核验与发布状态。</p>') +
          '<a class="button secondary" download="deeptacit-outcomes.json" href="/tacit/api/outcomes?case=' + e(encodeURIComponent(current.id)) + '">下载完整成果状态（JSON）</a></article>'
        }
        const coverageContent = () => {
        const coverage = investigationCoverage(repository, current.id)
        const mandateId = (repository.latest(current.id, current.id)?.value as { mandateId?: string })?.mandateId
        const summary = coverage.summary
        const canRead = mandateId && repository.mandate(mandateId)?.active && !caseIsStopped(repository, current.id) && !runtime.store.settings().paused &&
          currentDelegation(repository, current.id)?.value.state !== 'paused' && hasRole(access, 'operator') && !repository.readOnly()
        const previous = repository.revisions(current.id, 'case').findLast(row =>
          (row.value as { workRequest?: { note?: string } }).workRequest?.note === COVERAGE_NOTE &&
          repository.event('evt-' + domainDigest([row.id, 'investigation.requested'])))
        const pendingId = previous && 'evt-' + domainDigest([previous.id, 'investigation.requested'])
        const pendingTicket = pendingId && repository.store.tickets.list().find(ticket => ticket.origin.triggerId === pendingId)
        const pending = pendingId && (pendingTicket ? !pendingTicket.ended : !repository.store.triggers.disposition(pendingId)?.decisionId)
        const waitingForRecovery = materialState().callHistory?.coordinatorSessionId
        const readForm = waitingForRecovery ? '<p class="notice">AI 补读等待主 Agent 恢复。请先核对结果或费用未知的调用。</p><a class="button secondary" href="' +
          e(viewUrl(current.id, 'progress')) + '#model-recovery">查看待恢复工作</a>' : pending ? '<p role="status">补读任务已提交，可在当前工作中查看进度。</p>' : canRead && summary.gaps ? '<form method="post" action="/tacit/work-graph/tasks">' + hidden('token', token) +
          hidden('key', 'coverage-' + coverage.digest + '-' + current.revision) + hidden('caseId', current.id) + hidden('expectedRevision', current.revision) +
          hidden('purpose', 'investigation') + hidden('note', COVERAGE_NOTE) +
          '<button class="secondary">补读当前材料（调用 AI）</button></form>' : ''
        return '<article id="read-coverage"><h2 id="read-coverage-title">材料读取与缺口</h2><p>已核读文本单元 ' + summary.readUnits + ' / ' + summary.textUnits +
          ' · 已读完提取文本 ' + summary.extractedTextRead + ' 份 · 已送入模型的原图 ' + summary.imagesSent + ' 份</p>' +
          '<p class="meta">当前材料 ' + summary.sources + ' 份。文本单元按段落、表格内容和长文本分段计数。原件解析完整且正文读完 ' + summary.textRead +
          ' 份。</p><p>关联链接 ' + summary.links + ' 条 · 尚未尝试 ' + summary.linksUnattempted + ' 条 · 完整核读 ' + summary.linksRead + ' 条</p>' + readForm +
          '<div class="coverage-gap-scroll" role="region" aria-labelledby="read-coverage-title" tabindex="0">' +
          (coverage.gaps.map(gap => {
            const link = gap.kind === 'link' ? coverage.links.find(link => link.id === gap.id) : undefined
            const source = coverage.materials.find(source => source.sourceId === gap.sourceId)
            return '<details><summary>' + e(gap.kind === 'link' ? '关联链接 · ' : '材料 · ') + e(gap.title) + '：' + e(gap.reason) + '</summary>' +
              (link ? '<p class="meta">链接：' + e(link.url) + '</p>' : '<p class="meta">正文已读 ' + source?.readPages + '/' + source?.pages + ' 个文本单元</p>') +
              (link && ['unattempted', 'fetch_failed', 'permission_required'].includes(link.state) && canRead && mandateId && repository.sourceAllowed(mandateId, gap.sourceId) ?
                '<form method="post" action="/tacit/links/acquire">' + hidden('token', token) + hidden('caseId', current.id) + hidden('expectedRevision', current.revision) +
                hidden('sourceId', gap.sourceId) + hidden('url', link.url) + '<button class="secondary">获取链接正文</button><small>仅获取快照，沿用事项的链接额度。</small></form>' : '') +
              (link?.canRefresh && mandateId && repository.sourceAllowed(mandateId, gap.sourceId) ?
                '<form method="post" action="/tacit/links/refresh">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) +
                hidden('sourceId', gap.sourceId) + hidden('url', link.url) + hidden('expectedRevision', current.revision) +
                '<p class="muted">保留原访问记录，授权 AI 再次尝试；可能消耗模型及链接预算。身份由 Harness 登录会话签署。</p>' +
                '<label>重新读取的原因<textarea name="reason" required maxlength="3000"></textarea></label><button>授权重新读取该链接（调用 AI）</button></form>' : '') + '</details>'
          }).join('') || '<p class="muted">当前范围没有已记录的读取缺口；语义正确性仍需独立核验。</p>') + '</div>' +
          '<a class="button secondary" download="deeptacit-coverage.json" href="/tacit/api/coverage?case=' + e(encodeURIComponent(current.id)) + '">下载完整读取与缺口记录（JSON）</a></article>'
        }
        const impactContent = () => revalidationSection(repository, current.id, { token,
          blocked: state!.revalidationBlockedReason ?? (state!.delegation?.state !== 'active' ? '此事项需有正在执行的委托，主 Agent 才能接手复核。'
            : state!.paused ? 'AI 处理已暂停，可在运行管理中恢复后交给主 Agent。' : undefined) })
        const questionContent = () => {
        const questions = caseQuestions(repository, current.id)
        const back = state!.needsRevalidation ? workbenchDrawerParent(viewUrl(current.id, 'results') + '#change-impact', '成果复核') : ''
        return '<article id="necessary-questions">' + back + '<h2>需要你补充的信息</h2><p class="muted">回答会保存为待核验材料，并交由 AI 复核相关事项；不会直接确认知识。</p>' +
          (questions.map(item => workbenchQuestion(item, { caseId: current.id, expectedRevision: current.revision, token: answerToken })).join('') ||
            '<p class="muted">当前还没有待补充的问题；调查产生必要追问后会显示在这里。</p>') + '</article>'
        }
        const evidence = () => {
          const revisions = repository.revisions(current.id), latest = new Map(revisions.map(revision => [revision.objectId, revision]))
          return '<article id="materials-and-review"><h2 id="materials-review-title">固定材料与审阅</h2><div class="materials-review-scroll" role="region" aria-labelledby="materials-review-title" tabindex="0">' + [...latest.values()].filter(revision => revision.kind === 'material').map(revision => {
          const source = revision.value as { title: string; hash: string; coverage: string }
          return '<details><summary>' + e(source.title) + ' · ' + e(source.coverage) + '</summary><p>SHA256：' + e(source.hash) + '</p><a class="button secondary" href="/tacit/api/material?' + e(new URLSearchParams({ case: current.id, revision: revision.id })) + '">下载固定原件</a></details>'
        }).join('') + [...latest.values()].filter(revision => revision.kind === 'candidate' && revision.origin === 'agent').map(revision =>
          '<details><summary>审阅候选 ' + e(revision.objectId) + ' · 修订 ' + revision.revision + '</summary>' +
          revisions.filter(review => review.kind === 'review' && (review.value as { candidateRevisionId?: string }).candidateRevisionId === revision.id)
            .map(review => '<p>' + e(JSON.stringify(review.value)) + '</p>').join('') +
          '<form method="post" action="/tacit/review">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current.id) + hidden('candidateRevisionId', revision.id) + hidden('expectedDigest', revision.digest) +
          '<label>决定<select name="decision"><option value="needs_evidence">补充依据</option><option value="confirm">确认该修订</option><option value="reject">驳回</option></select></label><p class="muted">审阅由当前 Harness 本地操作员签署。</p><label>依据与原因<textarea name="reason" required></textarea></label><button>保存人工审阅</button></form></details>').join('') + '</div></article>'
        }
        const sourceForm = () => {
          const { materials, paused, budgetMode } = materialState()
          const form = '<article id="add-materials"><h2>' + (materials ? '补充或替换资料' : '添加这次调查的材料') + '</h2>' + investigationForm(current, token, '', runtime.machine.inputRoot, paused, materials ? budgetMode ?? 'limited' : 'meter-only') + '</article>'
          return materials ? '<details class="wb-add-more"><summary>需要补充或替换资料？展开后提交新的材料准备</summary>' + form + '</details>' : form
        }
        const pasted = () => inputPanel(current, workspace.sources('local', current.id), token, { base: '/tacit', hosted: true, ready: configured, model: config?.model, provider: config?.provider })
        const manual = '<article><details><summary>手动登记已有结论（不调用 AI）</summary><form method="post" action="/tacit/results/save">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('action', 'result') + hidden('caseId', current.id) + hidden('expectedRevision', current.revision) + hidden('note', '人工登记已有结果') +
          '<label>已有结论<textarea name="content" required maxlength="20000" rows="5"></textarea></label><label>限制和待核实内容<textarea name="limitations" required maxlength="5000"></textarea></label><button>登记人工结果</button></form></details></article>'
        const renderers: Partial<Record<WorkbenchView, () => string>> = {
          skills: () => skillPreview(repository, runtime.machine.stateDir, current.id, params, canOperate ? token : undefined),
          work: () => {
            if (params.has('graphRecord')) return workbenchGraphRecord(repository, current.id, params.get('selected')!)
            const knowledge = params.get('selected')
              ? workbenchKnowledgeDetail(repository, current.id, params.get('selected')!, params.has('recheck') && !repository.readOnly() ? token : undefined, !repository.readOnly() && canOperate ? token : undefined, answerToken, decisionTables?.get(params.get('selected')!))
              : undefined
            if (knowledge !== undefined) return knowledge
            focusedRevalidation = params.has('recheck')
            return workGraphSection(repository, current.id, token, params, state?.revalidationBlockedReason)
          },
          materials: () => {
            if (params.get('sourceDetail') === 'coverage')
              return workbenchDrawerParent(viewUrl(current.id, 'materials'), '全部信息源') + coverageContent()
            const groupUrl = (sourceChat: string, detail = false) => viewUrl(current.id, 'materials', { sourceCategory: 'feishu', sourceChat, ...(detail ? { sourceDetail: 'reception' } : {}) })
            if (params.get('sourceDetail') === 'reception') {
              const chat = params.get('sourceChat')!
              const context = delegationEnvironment(repository, current.id, token, repository.readOnly(),
                chatId => observationCapability(runtime, chatId), sourceSubscriptionStatus(runtime, repository, current.id), chat)
              return workbenchDrawerParent(groupUrl(chat), '群材料') + '<h2>持续收件设置</h2>' + (context || '<p>此群没有已保存的持续收件设置。</p>')
            }
            return savedMaterials(repository, current.id, params, {
            local: sourceForm,
            ...(connectorIds.some(id => runtime.sources?.kind?.(id)?.enterprise) || enterpriseGrants(repository, current.id).length
              ? { enterprise: (connector: string | null) => enterpriseSources(runtime, repository, current.id, connector, canOperate && !repository.readOnly() ? token : undefined) } : {}),
            reception: params.get('sourceCategory') === 'feishu' ? groupReception(runtime, hasRole(access, 'admin') && !repository.readOnly() ? token : '', current.id) : undefined,
            feishu: chat => observations(repository, current.id).some(item => item.value.chatId === chat)
              ? '<p><a class="button secondary" href="' + e(groupUrl(chat, true)) + '">查看持续收件设置 →</a></p>' : '',
            settings: () => delegationSettings(repository, current.id, token, repository.readOnly()) + '<p><a class="button secondary" href="' + e(viewUrl(current.id, 'materials', { sourceDetail: 'coverage' })) + '#read-coverage">查看 AI 读取范围与未读缺口 →</a></p>',
            reparse: !repository.readOnly() && hasRole(access, 'operator') ? revision => {
              const material = revision.value as Material
              return material.kind === 'zip' && !material.historical && (material.parserVersion !== PARSER_VERSION || !material.attachments?.some(item => item.materialId))
                ? '<form method="post" action="/tacit/material/reparse-archive">' + hidden('token', token) + hidden('key', randomUUID()) +
                  hidden('caseId', current.id) + hidden('revisionId', revision.id) + '<button class="secondary" type="submit">从已保存的 ZIP 提取正文</button></form>' : ''
            } : undefined,
            })
          },
          progress,
          results: () => (params.get('panel') === '1' ? skillResultCards(repository, current.id) : '') + impactContent() + readableResults(repository, workspace, current.id, params.get('result') ?? undefined) + '<details><summary>核验、发布与人工审阅明细</summary>' + outcomeContent() + evidence() + '</details>',
          questions: () => questionContent() + '<p class="muted">' + (state!.paused ? '当前处理已暂停。保存补充不会解除暂停；恢复处理后才会进行相关 AI 复核。' : '保存补充可能触发相关事项的 AI 复核并产生用量。') + '</p>',
          advanced: () => '<h2>高级功能与技术详情</h2><p class="muted">首次使用只需上方五个页面；这里保留可选业务技能、旧文字流程和技术诊断，不会因展开而调用模型。</p>' +
            '<details><summary>业务技能编制、评估与试用</summary>' + skillSection(repository, current.id, token) + '</details><details><summary>其他材料方式：粘贴少量文字</summary>' + pasted() + '</details>' + manual + progress() + outcomeContent() + coverageContent() + impactContent() + evidence()
        }
        const fromReview = params.has('fromReview') && view === requestedView
        const resultsParent = fromReview || view === 'results' && params.has('result')
          ? fromReview && state!.needsRevalidation ? workbenchDrawerParent(viewUrl(current.id, 'results') + '#change-impact', '成果复核')
            : workbenchDrawerParent(viewUrl(current.id, 'results'), '成果与依据')
          : ''
        slots[view] = resultsParent + (renderers[view]?.() ?? '')
      }
      if (params.has('panel') && (params.get('panel') !== '1' || !current || !WORKBENCH_VIEWS.includes(view) || view === 'overview')) throw new Error('请选择当前事项的合法详情页')
      html = params.get('panel') === '1' && current ? workbenchDocument('DeepTacit · 详情',
        slots[view] ?? '')
        .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tacit-surface>')
        .replace('<main>', '<main data-tacit-detail-view="' + e(view) + '" data-tacit-detail-case="' + e(current.id) + '"' + (params.has('session') ? ' data-tacit-detail-session="' + e(params.get('session')) + '"' : '') + '>') : guidedWorkbench({ cases: workspace.cases('local'), current, token, view, state, slots, initialDetail, focusedRevalidation,
        downloads: current ? view === 'overview' ? skillResultCards(repository, current.id) : skillDownloads(repository, current.id) : '',
        conversation: current ? delegationConversation(repository, current.id, token, current, repository.readOnly(), chatId => observationCapability(runtime, chatId)) : undefined,
        knowledgeGraph: current && view === 'overview' ? workCanvasView(repository, workGraph(repository, current.id, { offset: 0, limit: 100 }), new URLSearchParams(), true).replace(/data-work-select=/g, 'data-tacit-drawer="依据与版本" data-graph-record=').replace(/&amp;graphView=(?:canvas|list)/g, '') : undefined,
        skillGraph: current && view === 'overview' ? allSkillGraphView(repository, runtime.machine.stateDir, current.id, new URLSearchParams(), true).replace(/data-work-select=/g, 'data-tacit-drawer="技能与依据" data-graph-record=') : undefined,
        nameHistory: current?.titleRevision ? caseNameHistory(repository, current.id) : undefined,
        knowledge: current && view === 'overview' ? workbenchKnowledge(repository, current.id, decisionTables) : undefined,
        resultSummary: current && view === 'overview' ? delegationResultSummary(repository, workspace, current.id) : undefined,
        context: repository.readOnly() ? '只读恢复模式：已有材料和结果可查看，不能新建或提交任务。' : '' })
      // Form identities are server-owned; never ask users to type authentication labels.
      html = html.replace(/<label>[^<]{0,40}<input[^>]*name="actor"[^>]*><\/label>/g, '<p class="muted">操作身份由 Harness 登录会话提供。</p>').replace(/<input[^>]*name="actor"[^>]*>/g, '')
      if (repository.readOnly()) html = html.replace(/<form\b[\s\S]*?<\/form>/g, '')
      html = html.replace(/href="\/tacit\/(\?|"|#)/g, 'href="' + WORKBENCH + '$1')
        .replace(/href="\/tacit\/investigation(?=[?"#])/g, 'href="' + WORKBENCH + '/investigation')
        .replace(/href="\/tacit\/demo(?=[?"#])/g, 'href="' + WORKBENCH)
      const connection = url.searchParams.get('connection')
      if (connection) {
        connectionSource(runtime, connection, admission.signature.principalId)
        html = html.replace(/(<form[^>]*class="wb-delegation-form dt-composer"[^>]*>)/, '$1' + feishuConnectionChip(connection))
      }
      response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(styleWorkbench(html))
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '工作台操作失败'
      if (inlineMessage || inlineContinuation || (url.pathname === '/tacit/knowledge/manage' || url.pathname === FEISHU_CONNECTION + '/reception') && request.headers.accept === 'application/json') {
        const issues = error instanceof ZodError ? error.issues.map(issue => issue.message).join('；') : message
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(JSON.stringify({ error: safeText(issues) })); return
      }
      if (continuationCaseId && workspace.workCase('local', continuationCaseId)) {
        const target = viewUrl(continuationCaseId, 'overview'), review = viewUrl(continuationCaseId, 'progress') + '#delegation-continuation'
        response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end(workbenchDocument('DeepTacit · 续跑状态已变化', '<a class="button secondary" href="' + e(target) + '">← 返回对话</a><h1>请重新检查当前工作</h1><p role="alert">' + e(safeText(message)) + '</p><p>已有成果和任务保留；本次没有重复派发。</p><a class="button" href="' + e(review) + '">重新检查原因与续跑 →</a>')
          .replace('<main>', '<main data-tacit-submit-error data-tacit-return-target="' + e(target) + '">')); return
      }
      if (connectionDraft) {
        response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end(connectionPage(access.principalId, connectionDraft, safeText(message))); return
      }
      if (delegationDraft && !runtime.lifetime?.aborted) {
        const current = workspace.workCase('local', delegationDraft.get('caseId') ?? '')
        const target = current ? viewUrl(current.id, 'overview') : WORKBENCH
        const issues = error instanceof ZodError ? error.issues : []
        const sourceIssue = issues.find(issue => issue.path[0] === 'source')?.message
        const notice = issues.length ? [...new Set(issues.map(issue => (issue.path[0] === 'message' ? '业务目标' : issue.path[0] === 'source' ? '信息来源' : '提交内容') + '：' + issue.message))].join('；') : safeText(message)
        const originalSource = delegationDraft.get('source') ?? ''
        // Never echo credential-like lines, or treat an old masking placeholder
        // as a usable source. Preserve other lines and describe the loss honestly.
        const sourceLines = originalSource.replace(/\r\n?/g, '\n').split('\n')
        const source = sourceLines.filter(line => !line.includes(MASK) && safeText(line) === line).join('\n')
        const removedSource = sourceLines.some(line => line.includes(MASK) || safeText(line) !== line)
        let connection: string | undefined
        try { const id = delegationDraft.get('connection'); if (id) { connectionSource(runtime, id, access.principalId); connection = id } } catch { /* Invalid or revoked connections are not restored as grants. */ }
        const html = workbenchDocument('DeepTacit · 委托需要调整', '<a class="button secondary" href="' + e(target) + '">← 返回对话</a><h1>委托尚未提交</h1><p role="alert" class="notice">' + e(notice) + '</p><p>' +
          (removedSource ? '目标与其他可保留的来源已回填。含疑似凭据或已遮蔽的来源行未回填，请核对后重新填写来源，也可以先只提交目标。' : '输入已回填，请调整提示的内容后继续。换行填写多个来源即可。') + '</p>' +
          delegationForm(token, current, { message: delegationDraft.get('message') ?? '', source, observe: delegationDraft.get('observe') === 'true', sourceIssue, connection }))
          .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tacit-surface>')
          .replace('<main>', '<main class="dt-submit-recovery" data-tacit-submit-error data-tacit-return-target="' + e(target) + '">')
        response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return
      }
      // Failed preparation must not strand the user on a plain POST error or lose the typed directory.
      // Only fields admitted by Harness and the CSRF check above can reach this recovery form.
      if (investigationDraft && !runtime.lifetime?.aborted) {
        const current = workspace.workCase('local', investigationDraft.get('caseId') ?? '')
        if (current) {
          const target = viewUrl(current.id, 'materials')
          const html = workbenchDocument('DeepTacit · 调查提交未完成',
            '<nav><a class="button secondary" href="' + e(target) + '">返回材料与调查进度</a></nav><h1>调查提交未完成</h1>'
            + '<p role="alert" class="notice">' + e(message) + '</p><p>目录输入已保留。请核对提示后重试；若已有提交正在解析，请等待它完成。</p>'
            + '<article><h2>' + e(current.title) + '</h2>' + investigationForm(current, token, investigationDraft.get('directory') ?? '', runtime.machine.inputRoot, runtime.store.settings().paused, investigationDraft.get('budgetMode') ?? 'meter-only') + '</article>')
            .replace('<main>', '<main data-tacit-submit-error data-tacit-return-target="' + e(target) + '">')
          response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return
        }
      }
      response.writeHead(runtime.lifetime?.aborted ? 503 : 400, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(message)
    }
  } })
  const releases = [releaseWorkspace]
  // Leave `/` to Harness's SPA fallback. Its client resolves old root ?case/result/run links.
  for (const path of ['/tacit/legacy', '/demo', '/demo/', '/investigation', '/result.md', '/result.json']) releases.push(ctx.webServer.register({ kind: 'exact', path,
    handler: async (request, response) => {
      const origin = `${ctx.webServer.protocol ?? 'http:'}//127.0.0.1:${ctx.webServer.port}`
      response.setHeader('Cache-Control', 'no-store')
      if (request.method !== 'GET' || request.headers.host !== new URL(origin).host) { response.writeHead(403); response.end(); return }
      const url = new URL(request.url ?? '/', origin), caseId = url.searchParams.get('case')
      if (['/demo', '/demo/', '/investigation'].includes(path)) {
        response.writeHead(302, { Location: platformLink('/tacit/legacy' + url.search) }); response.end(); return
      }
      if (caseId && workspace.workCase('local', caseId)) {
        response.writeHead(302, { Location: WORKBENCH + '?' + url.searchParams }); response.end(); return
      }
      const key = url.searchParams.has('result') ? 'result' : url.searchParams.has('run') ? 'run' : 'case', id = url.searchParams.get(key)
      if (!id) { response.writeHead(302, { Location: WORKBENCH }); response.end(); return }
      const table = { result: 'tacit_result', run: 'execution_run', case: 'tacit_case' }[key]
      const matches = runtime.store.db.prepare("SELECT database_id,json_extract(value,'$.project') project FROM tacit_legacy_record WHERE table_name=? AND json_extract(json_extract(value,'$.value'),'$.id')=?").all(table, id)
      const links = matches.map(match => {
        const query = new URLSearchParams(url.searchParams)
        query.set('database', String(match.database_id)); query.set('project', String(match.project))
        const target = key === 'run' ? '/tacit/history/investigation' : path.startsWith('/result.') ? '/tacit/history' + path : '/tacit/history'
        return { url: target + '?' + query, label: String(match.database_id) + ' / ' + String(match.project) }
      })
      if (links.length === 1) { response.writeHead(302, { Location: links[0]!.url }); response.end(); return }
      response.writeHead(links.length ? 300 : 404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; frame-ancestors 'self'; base-uri 'none'", 'X-Frame-Options': 'SAMEORIGIN' })
      response.end(workbenchDocument('DeepTacit 历史记录', '<h1>历史记录</h1><p>' + (links.length ? '历史标识有多个来源，请选择数据库：' : '尚未迁移该历史标识；原始数据库保持不变。') + '</p>' + links.map(link => '<p><a href="' + e(link.url) + '">' + e(link.label) + '</a></p>').join('')))
    } }))
  return () => { for (const release of releases.reverse()) release() }
}
