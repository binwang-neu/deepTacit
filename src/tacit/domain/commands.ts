import { resolveLocalSource, revalidateLocalSource } from './local-sources.ts'
import { assertCaseRunning } from './case-control-state.ts'
import { reconcileObservedInbox, connectReadObservation, processObservedSource, recoverObservationCoverage, controlObservation, observationCapability, feishuReadCapability } from './observations.ts'
import { submitDelegation, setDelegationState, advanceDelegation } from './delegation.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import { importFeishuMessage, importFeishuConversation, feishuImportAnchor } from './feishu-import.ts'
import { requestWorkTask } from '../work-graph/tasks.ts'
import { requestWorkSkills, reviewWorkPilot } from '../work-graph/pilot.ts'
import { WorkPurposeSchema } from '../work-graph/contracts.ts'
import { requestSkillCheck } from '../skills/checks.ts'
import { freezeSkillSuite, requestSkillJudgment } from '../skills/evaluation.ts'
import { requestTaskJudgment } from '../skills/task-judgment.ts'
/** User commands produce domain records and shared source effects; no job controller is created. */
import { requestSkillTrial } from '../skills/trials.ts'
import { requestSkill } from '../skills/service.ts'
import { freezeTaskWorkspace } from '../skills/task-workspace.ts'
import { publishSkill } from '../skills/publication.ts'
import { z } from 'zod'
import { join, resolve, dirname, basename } from 'node:path'
import { readFileSync, mkdirSync, writeFileSync, existsSync, realpathSync, statSync } from 'node:fs'
import type { Runtime } from '../../app/runtime.ts'
import { materialDirectory, materialPath, inventory, parseMaterial, bytesHash } from '../ingest/index.ts'
import { importBilibiliVideo } from '../media/bilibili.ts'
import { DEFAULT_BUDGET, type Material } from '../execution/types.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import type { BudgetLedger } from './budget.ts'
import { caseMaterials, materialSnapshot } from './tools.ts'
import { ScopeSchema } from '../execution/types.ts'
import { answerQuestion } from './answers.ts'
import { invalidateDependents, revisionChanges } from './impact.ts'
import { HostSignatureSchema } from './access.ts'

export const ReviewCommand = z.object({ key: z.string().min(1).max(160), caseId: z.string().min(1).max(200),
  candidateRevisionId: z.string().min(1).max(200), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), actor: z.string().trim().min(1).max(200),
  signature: HostSignatureSchema.optional(), decision: z.enum(['confirm', 'reject', 'needs_evidence', 'adjust_scope']), reason: z.string().trim().min(1).max(3000), scope: ScopeSchema.optional(),
}).strict()

export const InvestigateCommand = z.object({
  purpose: WorkPurposeSchema.optional(), key: z.string().min(1).max(160), caseId: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(200), objective: z.string().trim().min(1).max(8000), scope: z.string().max(4000),
  budgetMode: z.enum(['limited', 'meter-only']).optional(),
  directory: z.string().min(1).max(4000), actor: z.string().trim().min(1).max(200),
  expectedRevision: z.number().int().min(0), maxCalls: z.number().int().min(1).max(200).default(DEFAULT_BUDGET.maxCalls),
  maxTokens: z.number().int().min(1000).max(3000000).default(DEFAULT_BUDGET.maxTokens),
  maxElapsedMs: z.number().int().min(1000).max(86400000).default(1800000),
  maxLinks: z.number().int().min(0).max(2000).default(30), maxDepth: z.number().int().min(0).max(5).default(1),
}).strict()
type InvestigationInput = z.infer<typeof InvestigateCommand>
interface InvestigationResult {
  caseId: string; mandateId: string; revisionId: string; revision: number; materialCount: number; unchanged?: boolean
}
interface PendingInvestigation {
  key: string; request: string; promise: Promise<InvestigationResult>
}
/** Handles authenticated user commands as domain transactions, without scheduling tasks. */
export class DomainCommands {
  /** Coalesces concurrent HTTP callers only; durable completion remains the existing SQLite receipt. */
  private readonly investigations = new Map<string, PendingInvestigation>()
  constructor(private readonly runtime: Runtime, private readonly repository: DomainRepository,
    private readonly ledger: BudgetLedger, private readonly inputRoot: string, private readonly syncSkillRegistry: () => void = () => {},
    private readonly outputReservation?: () => number | undefined) {}
  observe(raw: unknown, signal: AbortSignal) { return processObservedSource(this, this.repository, raw, signal) }
  recoverObservation(raw: unknown, signal: AbortSignal) { return recoverObservationCoverage(this, this.repository, raw, signal) }
  observationState(raw: unknown) { const result = controlObservation(this.runtime, this.repository, raw); reconcileObservedInbox(this.runtime, this.repository, result.caseId); return result }
  delegate(raw: unknown, options: { preservePause?: boolean } = {}) { return submitDelegation(this.runtime, this.repository, this.ledger, raw, options) }
  delegationState(raw: unknown) { const result = setDelegationState(this.repository, raw); reconcileObservedInbox(this.runtime, this.repository, result.caseId); return result }
  advanceDelegation(raw: unknown, signal: AbortSignal) { return advanceDelegation(this, this.repository, raw, signal) }
  requestWorkTask(raw: unknown) { return requestWorkTask(this.repository, raw) }
  requestWorkSkills(raw: unknown) { return requestWorkSkills(this.repository, raw) }
  reviewWorkPilot(raw: unknown) { return reviewWorkPilot(this.repository, raw) }
  requestSkillCheck(raw: unknown, origin: 'user' | 'agent' = 'user') { return requestSkillCheck(this.repository, this.runtime.machine.stateDir, raw, origin) }
  freezeSkillSuite(raw: unknown) { return freezeSkillSuite(this.repository, this.runtime.machine.stateDir, raw) }
  requestSkillJudgment(raw: unknown) { return requestSkillJudgment(this.repository, this.runtime.machine.stateDir, raw) }
  requestTaskJudgment(raw: unknown) { return requestTaskJudgment(this.repository, raw) }
  requestSkillTrial(raw: unknown, origin: 'user' | 'agent' = 'user') { return requestSkillTrial(this.repository, this.runtime.machine.stateDir, raw, undefined, origin) }
  requestSkill(raw: unknown, origin: 'user' | 'agent' = 'user') { return requestSkill(this.repository, raw, origin) }
  freezeSkillTask(raw: unknown, signal: AbortSignal) { return freezeTaskWorkspace(this.repository, this.runtime.machine.stateDir, raw, signal) }
  publishSkill(raw: unknown) { const result = publishSkill(this.repository, this.runtime.machine.stateDir, raw); this.syncSkillRegistry(); return result }
  answerQuestion(raw: unknown) { return answerQuestion(this.runtime, this.repository, raw) }
  private investigationReceipt(input: InvestigationInput, request: string): InvestigationResult | undefined {
    const prior = this.runtime.store.db.prepare('SELECT request_hash,value FROM tacit_investigation_command WHERE case_id=? AND request_key=?')
      .get(input.caseId, input.key)
    if (!prior) return undefined
    if (prior.request_hash !== request) throw new Error('Investigation key already belongs to another command')
    return JSON.parse(String(prior.value)) as InvestigationResult
  }
  async investigate(raw: unknown, signal: AbortSignal, options: { materialUpdate?: boolean; allowFile?: boolean; userSelectedSource?: boolean; admit?: () => void } = {}): Promise<InvestigationResult> {
    const input = InvestigateCommand.parse(raw), request = domainDigest([input, options.materialUpdate ?? false, ...(options.allowFile ? [true] : [])])
    // Replays must not parse again, nor fail just because the completed command changed the case revision.
    const existing = this.investigationReceipt(input, request)
    if (existing) return existing
    const pending = this.investigations.get(input.caseId)
    if (pending) {
      if (pending.key !== input.key) throw new Error('该案件正在读取和解析材料，请等待当前调查提交完成后再试。')
      if (pending.request !== request) throw new Error('调查提交标识已用于不同内容，请勿复用同一调查请求。')
      return pending.promise
    }
    signal.throwIfAborted()
    assertCaseRunning(this.repository, input.caseId)
    options.admit?.()
    this.repository.assertWritable()
    const current = this.repository.latest(input.caseId, input.caseId)
    if ((current?.revision ?? 0) !== input.expectedRevision) throw new Error('案件版本已变化，请刷新后重试')
    if (options.materialUpdate && !current) throw new Error('材料更新必须关联现有案件')
    const existingBudget = this.ledger.get('budget-case-' + domainDigest(input.caseId))
    if (input.budgetMode && existingBudget && input.budgetMode !== (existingBudget.mode ?? 'limited'))
      throw new Error('本案已有用量方式；切换模式需由管理员通过用量设置审计调整，不能由添加材料隐式变更。')
    if ((existingBudget?.mode ?? input.budgetMode ?? 'limited') !== 'meter-only' && this.outputReservation && !this.outputReservation())
      throw new Error('当前模型没有单次输出预留上限；请选择仅计量，或先由管理员配置预算与输出预留。尚未导入或启动调查。')
    // Reserve before yielding to preparation. This is not a scheduler: the HTTP request still awaits this one operation.
    const running: PendingInvestigation = { key: input.key, request,
      promise: Promise.resolve().then(() => this.prepareInvestigation(input, request, signal, options)) }
    this.investigations.set(input.caseId, running)
    try {
      const result = await running.promise
      if (/^feishu(?:-chat)?:/.test(input.directory)) connectReadObservation(this.runtime, this.repository, input.caseId, input.directory)
      return result
    }
    finally { if (this.investigations.get(input.caseId) === running) this.investigations.delete(input.caseId) }
  }
  private async prepareInvestigation(input: InvestigationInput, request: string, signal: AbortSignal,
    options: { materialUpdate?: boolean; allowFile?: boolean; userSelectedSource?: boolean; admit?: () => void }): Promise<InvestigationResult> {
    signal.throwIfAborted()
    assertCaseRunning(this.repository, input.caseId)
    if (input.directory.startsWith('feishu-chat:')) {
      const capability = feishuReadCapability(this.runtime, feishuImportAnchor(input.directory).chatId)
      if (!capability.ready) throw new Error(capability.reason)
    }
    const feishuImport = input.directory.trim().startsWith('feishu-chat:') ? await importFeishuConversation(input.directory, this.runtime.machine.stateDir, signal)
      : input.directory.trim().startsWith('feishu:') ? await importFeishuMessage(input.directory, this.runtime.machine.stateDir, signal) : undefined
    const mediaImport = /^https:/i.test(input.directory.trim()) ? await importBilibiliVideo(input.directory, this.runtime.machine.stateDir, signal) : undefined
    const blobs = join(this.runtime.machine.stateDir, 'blobs')
    let linked: Material[] | undefined
    if (input.directory.startsWith('link:')) {
      const url = new URL(input.directory.slice(5))
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('网页来源无效')
      const body = url.href, hash = bytesHash(body), blob = join(blobs, hash + '.txt')
      mkdirSync(blobs, { recursive: true, mode: 0o700 })
      if (!existsSync(blob)) writeFileSync(blob, body, { mode: 0o600, flag: 'wx' })
      if (bytesHash(readFileSync(blob)) !== hash) throw new Error('材料快照哈希不一致。')
      const regions = [{ id: 'L1', locator: 'url-reference', text: body }], discovered = discoverLinks(regions)
      linked = [{ id: 'material-' + hash + '-txt', hash, blob, title: url.hostname + ' · 网页引用', kind: 'txt', paths: [], parents: [],
        importedAt: new Date().toISOString(), coverage: 'partial', regions, links: discovered.links, attachments: [], images: [],
        warnings: ['仅保存链接引用；正文尚未获取或核读，不是业务内容证据。'] }]
    }
    const localGrant = !feishuImport && !mediaImport && !linked
      ? resolveLocalSource(this.repository, input.caseId, input.directory, options.userSelectedSource ? { actor: input.actor, key: input.key } : undefined) : undefined
    let onlyFile: string | undefined
    if (!feishuImport && !mediaImport && !linked && options.allowFile) {
      const candidate = localGrant?.canonicalPath ?? materialPath(this.inputRoot, input.directory)
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        if (!localGrant) materialDirectory(this.inputRoot, dirname(candidate))
        // inventory still rejects a symlink; resolving its parent cannot authorize its target.
        onlyFile = basename(candidate)
        if (!localGrant) materialDirectory(this.inputRoot, dirname(realpathSync(candidate)))
      }
    }
    const root = feishuImport || linked ? undefined : mediaImport?.directory ?? (localGrant ? localGrant.kind === 'directory' ? localGrant.canonicalPath : options.allowFile ? dirname(localGrant.canonicalPath) : materialDirectory(this.inputRoot, input.directory) : materialDirectory(this.inputRoot, onlyFile ? dirname(materialPath(this.inputRoot, input.directory)) : input.directory))
    const materials = feishuImport?.materials ?? linked ?? inventory(root!, blobs, [], onlyFile)
    const collected = new Map<string, Material>()
    const collect = async (material: Material) => {
      signal.throwIfAborted()
      const cached = collected.get(material.id)
      if (cached) {
        cached.paths = [...new Set([...cached.paths, ...material.paths])]
        cached.parents = [...new Map([...cached.parents, ...material.parents].map(parent => [domainDigest(parent), parent])).values()]
        return
      }
      let result: { source: Material; assets: Material[] }
      if (linked?.some(source => source.id === material.id)) result = { source: material, assets: [] }
      else if (material.remote?.provider === 'feishu' && !material.remote.resourceKey) result = { source: material, assets: [] }
      else {
        // Remote acquisition and local parsing are separate states. A broken file
        // cannot discard other acquired messages; original integrity still fails closed.
        if (material.remote && bytesHash(readFileSync(material.blob)) !== material.hash) throw new Error('材料快照哈希不一致。')
        try { result = await parseMaterial(material, blobs, signal) }
        catch (error) {
          signal.throwIfAborted()
          if (!material.remote) throw error
          result = { source: { ...material, coverage: 'unreadable', warnings: [...material.warnings, '原件已取得，但本地解析未完成；其他材料继续处理。'] }, assets: [] }
        }
      }
      collected.set(result.source.id, result.source)
      for (const asset of result.assets) await collect(asset)
    }
    for (const material of materials) await collect(material)
    const parsed = [...collected.values()]
    if (!parsed.length) throw new Error('案件需要至少一份可记录的材料')
    return this.runtime.store.atomic(() => {
      signal.throwIfAborted()
      assertCaseRunning(this.repository, input.caseId)
      if (localGrant) revalidateLocalSource(this.repository, input.caseId, localGrant)
    options.admit?.()
      const mandateId = 'mandate-' + domainDigest([input.caseId, input.key]), budgetId = 'budget-case-' + domainDigest(input.caseId)
      const prior = this.investigationReceipt(input, request)
      if (prior) return prior
      const oldCase = this.repository.latest(input.caseId, input.caseId)
      if ((oldCase?.revision ?? 0) !== input.expectedRevision) throw new Error('案件版本已变化，请刷新后重试')
      if (options.materialUpdate && !oldCase) throw new Error('材料更新必须关联现有案件')
      const previousMaterials = caseMaterials(this.repository, input.caseId)
      const replaced = previousMaterials.filter(old => parsed.some(next => next.hash !== old.hash && next.paths.some(path => old.paths.includes(path))))
      for (const source of replaced) {
        const replacementIds = parsed.filter(next => next.hash !== source.hash && next.paths.some(path => source.paths.includes(path))).map(next => next.id)
        const old = this.repository.latest(input.caseId, source.id)!
        this.repository.write({ key: 'supersede-' + input.key + ':' + source.id, caseId: input.caseId, objectId: source.id, kind: 'material',
          expectedRevision: old.revision, inputSnapshot: source.hash, actor: input.actor, origin: 'user',
          value: { ...source, historical: true, supersededBy: [...new Set([...(source.supersededBy ?? []), ...replacementIds])].sort() } })
      }
      const changedSourceIds: string[] = []
      for (const material of parsed) {
        const old = this.repository.latest(input.caseId, material.id)
        const prior = old?.value as Material | undefined
        if (!prior || prior.supersededBy?.length || domainDigest(prior.regions) !== domainDigest(material.regions) || prior.coverage !== material.coverage) changedSourceIds.push(material.id)
        const value = { ...material, importedAt: old ? (old.value as { importedAt: string }).importedAt : material.importedAt }
        this.repository.write({ key: input.key + ':' + material.id, caseId: input.caseId, objectId: material.id, kind: 'material',
          expectedRevision: old?.revision ?? 0, inputSnapshot: material.hash, actor: input.actor, origin: 'user', value })
      }
      if (options.materialUpdate && !changedSourceIds.length && oldCase?.inputSnapshot === materialSnapshot(this.repository, input.caseId)) {
        const result = { caseId: input.caseId, mandateId: (oldCase.value as { mandateId: string }).mandateId, revisionId: oldCase.id,
          revision: oldCase.revision, materialCount: parsed.length, unchanged: true }
        this.runtime.store.db.prepare('INSERT INTO tacit_investigation_command VALUES(?,?,?,?)').run(input.caseId, input.key, request, JSON.stringify(result))
        return result
      }
      if (!this.ledger.get(budgetId)) this.ledger.configure({ id: budgetId, caseId: input.caseId, maxCalls: input.maxCalls,
        ...(input.budgetMode ? { mode: input.budgetMode } : {}), maxInputTokens: input.maxTokens, maxOutputTokens: input.maxTokens, maxTotalTokens: input.maxTokens,
        maxElapsedMs: input.maxElapsedMs, maxLinks: input.maxLinks, maxDepth: input.maxDepth })
      const previousMandateId = (oldCase?.value as { mandateId?: string } | undefined)?.mandateId
      const previousMandate = previousMandateId ? this.repository.mandate(previousMandateId) : undefined
      const oldSources = previousMandate?.active ? previousMandate.sourceIds : []
      this.repository.authorize({ id: mandateId, caseId: input.caseId, objective: input.objective, sourceIds: [...new Set([...oldSources, ...parsed.map(material => material.id)])],
        operations: ['read', 'propose', 'verify'], budgetId, actor: input.actor, active: true })
      const revision = this.repository.write({ key: input.key, caseId: input.caseId, objectId: input.caseId, kind: 'case',
        expectedRevision: input.expectedRevision, inputSnapshot: materialSnapshot(this.repository, input.caseId), actor: input.actor, origin: 'user',
        value: { ...(oldCase?.value as object ?? {}), title: input.title, objective: input.objective, scope: input.scope, mandateId, ...(input.purpose ? { purpose: input.purpose } : {}),
          ...(options.materialUpdate ? { changedSourceIds, workRequest: undefined } : {}),
          ...(feishuImport ? { feishuImport: { anchor: feishuImport.report.anchor, sourceId: feishuImport.report.sourceId, sourceHash: feishuImport.report.sourceHash } } : {}),
          ...(mediaImport ? { mediaImport: { url: mediaImport.url, bvid: mediaImport.bvid, page: mediaImport.page } } : {}) },
        event: { mandateId, kind: options.materialUpdate ? 'material.changed' : 'investigation.requested', source: options.materialUpdate ? 'material' : 'user',
          actor: input.actor, summary: options.materialUpdate ? '材料已更新，按证据依赖复核相关事项：' + parsed.map(source => source.title).join('、').slice(0, 1800) : input.objective.slice(0, 2000) } })
      const replacedIds = new Set(replaced.map(source => source.id))
      invalidateDependents(this.repository, input.caseId, this.repository.revisions(input.caseId)
        .filter(item => item.kind === 'material' && replacedIds.has(item.objectId)).map(item => item.id), revision.id,
      '引用原件已有新内容，需沿证据依赖复核相关知识与成果')
      const result = { caseId: input.caseId, mandateId, revisionId: revision.id, revision: revision.revision, materialCount: parsed.length }
      this.runtime.store.db.prepare('INSERT INTO tacit_investigation_command VALUES(?,?,?,?)')
        .run(input.caseId, input.key, request, JSON.stringify(result))
      return result
    })
  }
  async updateMaterials(raw: unknown, signal: AbortSignal, options: { userSelectedSource?: boolean } = {}) {
    const input = z.object({ key: z.string().min(1).max(160), caseId: z.string().min(1).max(200), expectedRevision: z.number().int().min(1),
      budgetMode: z.enum(['limited', 'meter-only']).optional(),
  directory: z.string().min(1).max(4000), actor: z.string().trim().min(1).max(200) }).strict().parse(raw)
    const current = this.repository.latest(input.caseId, input.caseId)?.value as { title?: string; objective?: string; scope?: string; purpose?: import('../work-graph/contracts.ts').WorkPurpose } | undefined
    if (!current) throw new Error('Unknown case')
    return this.investigate({ ...input, title: current.title, objective: current.objective, scope: current.scope ?? '', ...(current.purpose ? { purpose: current.purpose } : {}) }, signal, { materialUpdate: true, userSelectedSource: options.userSelectedSource })
  }
  /** Explicit human request permits a new outbound attempt while retaining the old access and charge. */
  refreshLink(raw: unknown) {
    const input = z.object({ key: z.string().min(1).max(160), caseId: z.string().min(1).max(200), sourceId: z.string().min(1).max(200),
      url: z.string().url().max(2000), expectedRevision: z.number().int().positive(), actor: z.string().trim().min(1).max(200),
      reason: z.string().trim().min(1).max(3000) }).strict().parse(raw)
    return this.runtime.store.atomic(() => {
      this.repository.assertWritable()
      const requestHash = domainDigest(input), key = 'link-refresh:' + input.key
      const receipt = this.runtime.store.db.prepare('SELECT request_hash,value FROM tacit_investigation_command WHERE case_id=? AND request_key=?').get(input.caseId, key)
      if (receipt) {
        if (receipt.request_hash !== requestHash) throw new Error('Link refresh key reused')
        return JSON.parse(String(receipt.value))
      }
      const current = this.repository.latest(input.caseId, input.caseId), mandateId = (current?.value as { mandateId?: string })?.mandateId
      const source = caseMaterials(this.repository, input.caseId).find(item => item.id === input.sourceId)
      if (!current || current.revision !== input.expectedRevision || !mandateId || !source || !this.repository.sourceAllowed(mandateId, source.id)
        || !source.links.some(link => link.url === input.url)) throw new Error('Unknown, stale or unauthorized link refresh')
      const cacheId = domainDigest([input.caseId, source.id, source.hash, input.url])
      const previous = this.runtime.store.db.prepare('SELECT value FROM tacit_link_access WHERE id=? AND case_id=?').get(cacheId, input.caseId)
      if (!previous) throw new Error('The link has no prior access to refresh')
      this.runtime.store.db.prepare('INSERT INTO tacit_link_attempt VALUES(?,?,?)').run(domainDigest([cacheId, key]), input.caseId,
        JSON.stringify({ previous: JSON.parse(String(previous.value)), actor: input.actor, reason: input.reason, at: new Date().toISOString() }))
      this.runtime.store.db.prepare('DELETE FROM tacit_link_access WHERE id=?').run(cacheId)
      const revision = this.repository.write({ key, caseId: input.caseId, objectId: input.caseId, kind: 'case', expectedRevision: current.revision,
        inputSnapshot: current.inputSnapshot, actor: input.actor, origin: 'user', value: { ...(current.value as object), linkRefresh: input },
        event: { mandateId, kind: 'material.changed', source: 'user', actor: input.actor, summary: ('人工要求重新读取已记录链接：' + input.url + '；' + input.reason).slice(0, 2000) } })
      const result = { caseId: input.caseId, revisionId: revision.id, revision: revision.revision, retainedPriorAccess: true }
      this.runtime.store.db.prepare('INSERT INTO tacit_investigation_command VALUES(?,?,?,?)').run(input.caseId, key, requestHash, JSON.stringify(result))
      return result
    })
  }
  revoke(caseId: string, mandateId: string) {
    return this.runtime.store.atomic(() => {
      if (this.repository.mandate(mandateId)?.caseId !== caseId) throw new Error('Unknown case authorization')
      this.repository.revoke(mandateId)
      for (const projection of this.repository.projections(caseId)) {
        if (!projection.assignmentId || this.repository.mandate(this.repository.binding(projection.ticketId, projection.assignmentId)?.mandateId ?? '')?.active) continue
        if (!this.runtime.store.tickets.get(projection.ticketId)?.ended) this.runtime.engine.stopTicket(projection.ticketId, '案件授权已撤销')
      }
      return { caseId, mandateId, revoked: true }
    })
  }
  /** This command is exposed only to the authenticated human HTTP surface, never Agent tools. */
  review(raw: unknown) {
    const input = ReviewCommand.parse(raw)
    return this.runtime.store.atomic(() => {
      const candidate = this.repository.revision(input.candidateRevisionId)
      if (!candidate || candidate.caseId !== input.caseId || candidate.kind !== 'candidate' || candidate.digest !== input.expectedDigest
        || this.repository.latest(input.caseId, candidate.objectId)?.id !== candidate.id) throw new Error('审阅目标版本已变化，请重新核对')
      if (input.decision === 'confirm' && candidate.inputSnapshot !== materialSnapshot(this.repository, input.caseId, (candidate.value as { inputSourceIds?: string[] }).inputSourceIds)) throw new Error('来源已更新，需重新核验后确认')
      if (input.decision === 'confirm' && revisionChanges(this.repository, input.caseId, candidate.id).length)
        throw new Error('该候选已有反证或依赖变更，需重新核验后确认')
      if (input.decision === 'adjust_scope' && !input.scope) throw new Error('调整适用范围必须提交完整范围')
      const caseRevision = this.repository.latest(input.caseId, input.caseId)
      const mandateId = (caseRevision?.value as { mandateId?: string } | undefined)?.mandateId
      if (!mandateId) throw new Error('案件缺少有效授权')
      const { signature, ...command } = input
      const revision = this.repository.write({ key: 'review:' + input.key, caseId: input.caseId, objectId: 'review-' + domainDigest([candidate.id, input.key]),
        kind: 'review', expectedRevision: 0, inputSnapshot: candidate.inputSnapshot, actor: input.actor, origin: 'expert',
        value: { ...command, ...(signature ? { signature: { principalId: signature.principalId, principalLabel: signature.principalLabel,
          authenticator: signature.authenticator, assurance: signature.assurance } } : {}),
          identityAssurance: signature ? 'authenticated_local_operator' : 'local_self_attribution', expertConfirmation: input.decision === 'confirm' },
        event: { mandateId, kind: 'review.recorded', source: 'expert', actor: input.actor, summary: '人工审阅：' + input.decision } })
      if (signature) this.repository.store.db.prepare('INSERT OR REPLACE INTO tacit_signature_audit VALUES(?,?,?,?)')
        .run(revision.id, signature.principalId, signature.peerId, JSON.stringify(signature))
      if (input.decision !== 'confirm') {
        const value = candidate.value as { componentRevisionIds?: string[]; graphRevisionIds?: string[] }
        // A Skill consumes exact knowledge/graph components, not necessarily the
        // enclosing candidate. Invalidate those roots in this same transaction.
        invalidateDependents(this.repository, input.caseId,
          [candidate.id, ...value.componentRevisionIds ?? [], ...value.graphRevisionIds ?? []], revision.id,
          '最终人工审阅要求复核：' + input.decision + '；' + input.reason)
      }
      return revision
    })
  }
}
