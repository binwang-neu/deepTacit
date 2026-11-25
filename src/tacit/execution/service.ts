/** Recoverable business workflow; every external effect is bounded and checkpointed. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { TacitStore } from '../store.ts'
import { digest } from '../model.ts'
import { localConfig, type DeepSeekConfig } from '../deepseek.ts'
import { ingestWorker } from '../ingest/worker.ts'
import { bytesHash, containedDirectory, redact } from '../ingest/index.ts'
import { PARSER_VERSION } from '../ingest/discovery.ts'
import { readLink, remoteMaterial, type LinkOptions, type LinkResult } from './links.ts'
import { BudgetExceeded, DeepSeekPort, schemaInstructions, validateOutput, validateInvocation, citationEvidence, revisions, type ModelPort } from './model.ts'
import { safeRegions } from '../data-policy.ts'
import { consolidate } from './convergence.ts'
import { ENGINE_VERSION, businessEvents } from './understanding.ts'
import { verifyClaims } from './quality.ts'
import { rankedRequests, rankLinks, taskResolution } from './planning.ts'
import { inspectRelevantImages, nativeVisionPort, type VisionPort } from './vision.ts'
import { propagateImpact, currentKnowledge } from './knowledge.ts'
import { materialBundles, retrieveContext, scopeIdentity, boundedItems } from './context.ts'
import { evaluationBaseline } from './baseline.ts'
import { evaluateRun, type EvaluationBaseline } from './evaluate.ts'
import { ExecutionRepository } from './repository.ts'
import { refreshMaterialActivity } from './evidence-workspace.ts'
import type { InvestigationTool, InvestigationRuntime } from './runtime.ts'
import { DEFAULT_BUDGET, FindingSchema, OutputSchema, stages, type Run, type Material, type Output, type Stage } from './types.ts'

const BudgetSchema = z.object({
  maxCalls: z.number().int().min(1).max(200), maxTokens: z.number().int().min(1000).max(3000000),
  maxInputChars: z.number().int().min(16000).max(100000), maxElapsedMs: z.number().int().min(1000).max(7200000),
  maxLinks: z.number().int().min(0).max(100), maxDepth: z.number().int().min(0).max(3),
  maxEstimatedCost: z.number().positive().max(1000),
  inputCostPerMillion: z.number().nonnegative().max(1000), outputCostPerMillion: z.number().nonnegative().max(1000)
}).strict()
const StartSchema = z.object({
  key: z.string().min(1).max(100), caseId: z.string().min(1).max(100), expectedRevision: z.number().int().positive(),
  directory: z.string().min(1).max(2000), runtime: z.enum(['bounded', 'harness']), mode: z.enum(['collect', 'model']),
  parentRunId: z.string().max(100).optional(), budget: BudgetSchema.partial().optional(),
  refreshLinks: z.enum(['reuse', 'incomplete', 'all']).default('reuse')
}).strict()
export interface ExecutionOptions {
  inputRoot: string; state: string; configuration?: () => DeepSeekConfig; transport?: typeof fetch;
  linkOptions?: Partial<LinkOptions>;
  evaluationBaseline?: EvaluationBaseline;
  visionPort?: VisionPort;
  modelFactory?: (run: Run, save: () => void) => ModelPort;
  runtimeFactory?: (run: Run, port: DeepSeekPort) => InvestigationRuntime;
  linkReader?: (url: string, options: LinkOptions, signal: AbortSignal) => Promise<LinkResult>
}
/** Owns business stages, source checkpoints, bounded inference, revisions and publication gates. */
export class Investigations {
  readonly repository: ExecutionRepository
  private readonly blobs: string
  private active?: { id: string; controller: AbortController; promise: Promise<void> }
  private owner = randomUUID()
  private closed = false
  private disposed = false
  private store: TacitStore; readonly project: string; readonly options: ExecutionOptions
  constructor(store: TacitStore, project: string, options: ExecutionOptions) {
    this.store = store; this.project = project; this.options = options
    mkdirSync(options.state, { recursive: true, mode: 0o700 })
    this.blobs = join(options.state, 'blobs'); mkdirSync(this.blobs, { recursive: true, mode: 0o700 })
    this.repository = new ExecutionRepository(join(options.state, 'execution.sqlite'))
    this.recover()
  }
  recover(): void {
    if (this.active || this.closed || !this.repository.claim(this.project, this.owner)) return
    try {
      for (const summary of this.repository.summaries(this.project)) if (['running', 'queued'].includes(summary.status)) {
        const run = this.repository.get(this.project, summary.id)!
        run.status = 'waiting'; run.error = '先前执行已中断；检查点已保留，请显式续跑。'
        for (const call of run.calls) if (call.status === 'started') call.status = 'unknown'
        this.repository.save(run)
      }
    } finally { this.repository.release(this.project, this.owner) }
  }
  baseline(run: Run): EvaluationBaseline { return this.options.evaluationBaseline ?? evaluationBaseline(run.objective) }
  evaluation(run: Run) { return evaluateRun(run, this.baseline(run), this.repository.evaluations(this.project, run.id)) }
  start(raw: unknown): Run {
    const input = StartSchema.parse(raw), workCase = this.store.workCase(this.project, input.caseId)
    if (!workCase || workCase.revision !== input.expectedRevision) throw new Error('事项版本已变化或不存在。')
    const directory = containedDirectory(this.options.inputRoot, input.directory)
    const parent = input.parentRunId ? this.repository.get(this.project, input.parentRunId) : undefined
    if (input.parentRunId && (!parent?.sources.length || !parent.stages.parse?.done || ['running', 'queued'].includes(parent.status)
      || parent.caseId !== input.caseId || parent.scope !== workCase.scope))
      throw new Error('增量基线不存在、尚未完成材料解析、仍在执行或不属于同一事项范围。')
    const requestHash = digest({ ...input, directory }), prior = this.repository.summaries(this.project).find(r => r.key === input.key)
    if (prior) { if (prior.requestHash !== requestHash) throw new Error('提交标识已用于不同调查内容。'); return this.repository.get(this.project, prior.id)! }
    if (this.active) throw new Error('已有调查正在运行。')
    const at = new Date().toISOString(), budget = BudgetSchema.parse({ ...DEFAULT_BUDGET, ...input.budget })
    const run: Run = { ...input, directory, budget, requestHash, id: 'run-' + randomUUID(), project: this.project,
      objective: workCase.objective, scope: workCase.scope, caseRevision: workCase.revision, status: 'queued',
      stage: 'inventory', at, updatedAt: at, elapsedMs: 0, sources: [], reads: [], stages: {}, chunks: [], calls: [] }
    // Acquire before creating so a second server cannot queue an unnoticed concurrent paid run.
    if (!this.repository.claim(this.project, this.owner)) throw new Error('已有调查正在其他进程运行。')
    try { this.repository.create(run); this.launch(run) } catch (error) { this.repository.release(this.project, this.owner); throw error }
    return structuredClone(run)
  }
  resume(id: string, options: { mode?: 'collect' | 'model'; retryUnknown?: boolean; budget?: Partial<Run['budget']> } = {}): Run {
    const run = this.repository.get(this.project, id)
    if (!run || ['completed'].includes(run.status)) throw new Error('调查不存在或已经完成；新增材料请建立增量运行。')
    if (this.active) throw new Error('已有调查正在运行。')
    if (!this.repository.claim(this.project, this.owner)) throw new Error('已有调查正在其他进程运行。')
    try {
      if (run.calls.some(c => ['started', 'unknown'].includes(c.status)) && !options.retryUnknown)
        throw new Error('存在结果未知的模型调用；需明确允许重试后续跑，可能重复计费。')
      if (options.budget) run.budget = BudgetSchema.parse({ ...run.budget, ...options.budget })
      if (options.mode) {
        if (run.mode === 'collect' && options.mode === 'model' && run.runtime === 'harness' && run.stages.investigate)
          run.stages.investigate.done = false
        run.mode = options.mode
      }
      if (options.retryUnknown) for (const call of run.calls) if (['started', 'unknown'].includes(call.status)) {
        call.id += ':uncertain-' + randomUUID(); call.status = 'unknown'
      }
      ;(run.controls ??= []).push({ at: new Date().toISOString(), action: 'resume',
        details: JSON.stringify({ mode: run.mode, retryUnknown: options.retryUnknown ?? false, budget: run.budget }) })
      delete run.error
      run.status = 'queued'; this.repository.save(run); this.launch(run)
      return structuredClone(run)
    } catch (error) { this.repository.release(this.project, this.owner); throw error }
  }
  cancel(id: string): void {
    if (this.active?.id === id) { this.active.controller.abort(); return }
    const run = this.repository.get(this.project, id)
    if (!run || run.status === 'completed') throw new Error('调查不存在或已完成。')
    // Never mutate a run held by another live process.
    if (!this.repository.claim(this.project, this.owner)) throw new Error('调查由其他进程持有，请在该服务停止。')
    run.status = 'cancelled'; this.repository.save(run); this.repository.release(this.project, this.owner)
  }
  private launch(run: Run): void {
    if (this.closed) throw new Error('服务正在停止。')
    const controller = new AbortController()
    const promise = Promise.resolve().then(async () => {
      let last = Date.now()
      const save = () => { const now = Date.now(); run.elapsedMs += now - last; last = now; this.repository.save(run) }
      const heartbeat = setInterval(() => {
        if (!this.repository.claim(this.project, this.owner)) controller.abort()
      }, 5000)
      const deadline = setTimeout(() => controller.abort(new BudgetExceeded('调查耗时预算已用完。')), Math.max(1, run.budget.maxElapsedMs - run.elapsedMs))
      try {
        // A crashed predecessor is retained as a resumable run, never silently rerun.
        for (const summary of this.repository.summaries(this.project)) if (summary.id !== run.id && ['queued', 'running'].includes(summary.status)) {
          const other = this.repository.get(this.project, summary.id)!
          other.status = 'waiting'; other.error = '先前执行已中断；可从检查点显式续跑。'; this.repository.save(other)
        }
        run.status = 'running'; save()
        await this.execute(run, save, controller.signal)
      } catch (error) {
        run.status = controller.signal.aborted ? (this.closed ? 'waiting' : controller.signal.reason instanceof BudgetExceeded ? 'waiting' : 'cancelled')
          : error instanceof BudgetExceeded || /尚未配置|结果未知|可能已计费/.test(error instanceof Error ? error.message : '') ? 'waiting' : 'failed'
        const message = error instanceof Error ? error.message : ''
        run.error = controller.signal.aborted ? (this.closed ? '服务停止；检查点已保留。' : '调查已停止；检查点已保留。')
          : /^(已达到|尚未配置|存在结果未知|模型服务请求失败|模型调用未取得|成果|知识|单次模型|Harness调查|DeepTacit 调查)/.test(message) ? message : '调查未完成：解析、模型或校验失败；检查点已保留。'
      } finally {
        clearInterval(heartbeat); clearTimeout(deadline)
        save(); this.repository.release(this.project, this.owner); this.active = undefined
      }
    })
    this.active = { id: run.id, controller, promise }
  }
  private async stage(run: Run, stage: Stage, save: () => void, signal: AbortSignal, body: () => Promise<void> | void): Promise<void> {
    signal.throwIfAborted()
    if (run.stages[stage]?.done) return
    run.stage = stage; run.stages[stage] = { at: new Date().toISOString(), attempts: (run.stages[stage]?.attempts ?? 0) + 1, done: false }; save()
    await body(); signal.throwIfAborted()
    run.stages[stage]!.done = true; save()
  }
  private async parse(run: Run, save: () => void, signal: AbortSignal): Promise<void> {
    const parent = run.parentRunId ? this.repository.get(this.project, run.parentRunId) : undefined
    for (let index = 0; index < run.sources.length; index++) {
      signal.throwIfAborted()
      let source = run.sources[index]!
      if (source.kind === 'remote' || run.reads.some(r => r.sourceId === source.id && r.method.startsWith('parse:'))) continue
      const cached = parent?.sources.find(s => s.id === source.id)
      const parentRead = parent?.reads.find(r => r.sourceId === source.id && r.method.startsWith('parse:'))
      let assets: Material[] = [], method: string
      if (cached && parentRead && cached.parserVersion === PARSER_VERSION && ['complete', 'partial'].includes(cached.coverage)) {
        source = { ...structuredClone(cached), paths: [...new Set([...source.paths, ...cached.paths])], parents: source.parents, historical: source.historical, supersededBy: source.supersededBy }
        assets = (parent?.sources ?? []).filter(s => s.parents.some(p => p.sourceId === source.id)).map(s => structuredClone(s))
        method = 'cached-' + parentRead.method.slice(6)
      } else {
        const result = await ingestWorker<{ source: Material; assets: Material[]; method: string }>({ kind: 'parse', source, blobs: this.blobs }, signal)
        source = result.source; assets = result.assets; method = result.method
      }
      source.regions = safeRegions(source.regions)
      run.sources[index] = source
      for (const asset of assets) {
        const existing = run.sources.find(s => s.id === asset.id)
        if (existing) existing.parents = [...new Map([...existing.parents, ...asset.parents].map(p => [digest(p), p])).values()]
        else run.sources.push(asset)
      }
      run.reads.push({ id: 'read-' + randomUUID(), at: new Date().toISOString(), sourceId: source.id, locator: 'parsed-regions',
        coverage: source.coverage, method: 'parse:' + method, contentHash: digest(source.regions), warnings: source.warnings }); save()
    }
    for (const source of run.sources) for (const attachment of source.attachments) {
      const candidates = run.sources.filter(s => s.paths.some(p => p.endsWith('/' + attachment.name) || p.endsWith('\\' + attachment.name)))
      if (candidates.length === 1) attachment.materialId = candidates[0]!.id
    }
    save()
  }
  private async linked(run: Run, url: string, sourceId: string, locator: string, save: () => void, signal: AbortSignal): Promise<Record<string, unknown>> {
    const source = run.sources.find(s => s.id === sourceId)
    if (!source?.links.some(l => l.url === url)) throw new Error('链接必须来自本轮已发现材料。')
    const old = run.reads.findLast(r => r.url === url)
    const refresh = old?.reusedFromRunId && (run.refreshLinks === 'all' || run.refreshLinks === 'incomplete' && old.coverage !== 'complete')
    if (old && !refresh) {
      const material = run.sources.find(s => s.id === old.sourceId)
      if (material && !material.parents.some(p => p.sourceId === sourceId && p.locator === locator)) {
        material.parents.push({ sourceId, locator }); refreshMaterialActivity(run); save()
      }
      return { read: old, sourceVersionId: material?.id, coverage: material?.coverage,
        regions: material?.regions.slice(0, 12).map(r => ({ ...r, text: r.text.slice(0, 500) })), warnings: material?.warnings }
    }
    const depth = (s: Material, visited = new Set<string>()): number => {
      if (visited.has(s.id)) return run.budget.maxDepth
      visited.add(s.id)
      const parents = s.parents.map(p => run.sources.find(s => s.id === p.sourceId)).filter((s): s is Material => Boolean(s))
      return parents.length ? 1 + Math.min(...parents.map(p => depth(p, new Set(visited)))) : 0
    }
    if (run.reads.filter(r => r.url && !r.reusedFromRunId).length >= run.budget.maxLinks || depth(source) >= run.budget.maxDepth)
      return { coverage: 'unreadable', warnings: ['链接读取预算或展开深度已用完。'] }
    const options: LinkOptions = { profile: join(this.options.state, 'browser-profile'), ...this.options.linkOptions }
    const result = await (this.options.linkReader ?? readLink)(url, options, signal)
    signal.throwIfAborted()
    const material = remoteMaterial(url, result, this.blobs, { sourceId, locator })
    // An access failure or partial viewport cannot prove that a readable prior snapshot is obsolete.
    const replaces = result.coverage === 'complete' && result.regions.length > 0
    for (const oldSource of run.sources) if (replaces && oldSource.kind === 'remote' && oldSource.id !== material.id && oldSource.paths.includes(url)) {
      oldSource.historical = true; oldSource.supersededBy = [...new Set([...(oldSource.supersededBy ?? []), material.id])]
    }
    const existing = run.sources.find(s => s.id === material.id)
    if (!existing) run.sources.push(material)
    else {
      existing.parents = [...new Map([...existing.parents, ...material.parents].map(p => [digest(p), p])).values()]
      if (replaces) { delete existing.supersededBy; existing.historical = false }
    }
    for (const image of result.images ?? []) {
      const hash = bytesHash(image.bytes), blob = join(this.blobs, hash + '.' + image.kind)
      if (!existsSync(blob)) writeFileSync(blob, image.bytes, { flag: 'wx', mode: 0o600 })
      const id = 'material-' + hash + '-' + image.kind
      if (!run.sources.some(s => s.id === id)) run.sources.push({
        id, hash, kind: image.kind, title: image.title, blob, paths: [], importedAt: new Date().toISOString(),
        parents: [{ sourceId: material.id, locator: 'viewport' }], coverage: 'unreadable', regions: [], warnings: ['尚未识读远端首屏截图'],
        links: [], attachments: [], images: []
      })
      material.images.push({ hash, locator: 'viewport' })
    }
    const read = { id: 'read-' + randomUUID(), at: new Date().toISOString(), sourceId: material.id, discoveredFrom: sourceId, url, locator,
      coverage: result.coverage, method: result.method, contentHash: material.hash, warnings: result.warnings }
    run.reads.push(read); save()
    refreshMaterialActivity(run)
    return { sourceVersionId: material.id, locator: 'remote', coverage: material.coverage,
      regions: material.regions.slice(0, 12).map(r => ({ ...r, text: r.text.slice(0, 500) })), warnings: material.warnings }
  }
  private tools(run: Run, save: () => void): InvestigationTool[] {
    const wrap = <T extends z.ZodType>(name: string, description: string, schema: T,
      execute: (args: z.infer<T>, signal: AbortSignal) => Promise<Record<string, unknown>>): InvestigationTool =>
      ({ name, description, schema, execute: (args, signal) => execute(schema.parse(args), signal) })
    return [
      wrap('source_list', '分页列出本次来源版本、读取覆盖和缺口。', z.object({ offset: z.number().int().min(0), limit: z.number().int().min(1).max(30) }).strict(), async args => ({
        sources: run.sources.slice(args.offset, args.offset + args.limit).map(s => ({ sourceVersionId: s.id, title: s.title, kind: s.kind, coverage: s.coverage, regions: s.regions.length, warnings: s.warnings })),
        nextOffset: args.offset + args.limit < run.sources.length ? args.offset + args.limit : null
      })),
      wrap('source_search', '检索本轮材料原文，返回可定位区域；搜索结果不代表完整读取。', z.object({ query: z.string().min(1).max(100), offset: z.number().int().min(0) }).strict(), async args => {
        const hits = run.sources.flatMap(s => s.regions.filter(r => r.text.toLowerCase().includes(args.query.toLowerCase()))
          .map(r => {
            const start = Math.max(0, r.text.toLowerCase().indexOf(args.query.toLowerCase()) - 100)
            return { sourceVersionId: s.id, regionId: r.id, locator: r.locator, text: r.text.slice(start, start + 600), coverage: s.coverage }
          }))
        return { hits: hits.slice(args.offset, args.offset + 12), total: hits.length, nextOffset: args.offset + 12 < hits.length ? args.offset + 12 : null }
      }),
      wrap('source_read_region', '读取原文区域及相邻上下文并记录实际覆盖。', z.object({ sourceId: z.string(), regionId: z.string() }).strict(), async args => {
        const source = run.sources.find(s => s.id === args.sourceId), index = source?.regions.findIndex(r => r.id === args.regionId) ?? -1
        if (!source || index < 0) throw new Error('原文区域不属于本轮。')
        run.reads.push({ id: 'read-' + randomUUID(), at: new Date().toISOString(), sourceId: source.id, locator: args.regionId,
          coverage: 'partial', method: 'agent-region-read', contentHash: digest(source.regions[index]), warnings: ['仅指定区域及相邻上下文。'] }); save()
        return { sourceVersionId: source.id, locator: args.regionId, coverage: 'partial', warnings: source.warnings,
          regions: source.regions.slice(Math.max(0, index - 2), index + 3).map(r => ({ ...r, text: r.text.slice(0, 800) })) }
      }),
      wrap('source_parse', '返回已解析材料的状态和区域索引，原件保持不变。', z.object({ sourceId: z.string() }).strict(), async args => {
        const source = run.sources.find(s => s.id === args.sourceId)
        if (!source) throw new Error('来源不属于本轮。')
        return { sourceVersionId: source.id, coverage: source.coverage, warnings: source.warnings, regionIds: source.regions.slice(0, 100).map(r => r.id) }
      }),
      wrap('link_read', '只读获取已发现且允许访问的关联材料，返回实际覆盖。', z.object({ url: z.string(), discoveredFrom: z.string(), locator: z.string() }).strict(),
        (args, signal) => this.linked(run, args.url, args.discoveredFrom, args.locator, save, signal)),
      wrap('image_inspect', '读取图片OCR区域；图形关系和细小文字仍需核读。', z.object({ sourceId: z.string(), offset: z.number().int().min(0) }).strict(), async args => {
        const source = run.sources.find(s => s.id === args.sourceId)
        if (!source || !['png', 'jpeg', 'jpg', 'webp', 'gif', 'tiff', 'bmp'].includes(source.kind)) throw new Error('图片不属于本轮。')
        return { sourceVersionId: source.id, locator: 'OCR-regions', coverage: source.coverage, warnings: source.warnings,
          regions: source.regions.slice(args.offset, args.offset + 20).map(r => ({ ...r, text: r.text.slice(0, 500) })),
          nextOffset: args.offset + 20 < source.regions.length ? args.offset + 20 : null }
      }),
      wrap('finding_propose', '提交候选知识；引用需匹配原文，不能自动业务确认。', FindingSchema, async finding => {
        validateOutput({ matters: [], knowledge: [finding], artifacts: [], questions: [], limitations: ['Agent候选，待综合与人工审阅。'] }, run)
        run.investigationNotes = ((run.investigationNotes ?? '') + '\n' + JSON.stringify(finding)).slice(-10000); save()
        return { acceptedAs: 'candidate_note', coverage: 'partial', warnings: ['候选已记录，尚未发布或确认。'] }
      }),
      wrap('artifact_draft', '记录有原文依据的成果草案，执行状态只能not_run。', OutputSchema.shape.artifacts.element, async artifact => {
        // Cross-links are resolved during synthesis; citations are validated now.
        validateOutput({ matters: [], knowledge: [], artifacts: [{ ...artifact, findingKeys: [] }], questions: [], limitations: ['Agent草案，待综合。'] }, run)
        run.investigationNotes = ((run.investigationNotes ?? '') + '\n' + JSON.stringify(artifact)).slice(-10000); save()
        return { acceptedAs: 'draft_note', coverage: 'partial', warnings: ['未实际执行或业务定版。'] }
      })
    ]
  }
  private async execute(run: Run, save: () => void, signal: AbortSignal): Promise<void> {
    const parent = run.parentRunId ? this.repository.get(this.project, run.parentRunId) : undefined
    const parentReviews = parent ? this.repository.lineageReviews(this.project, parent.id) : []
    const parentView = parent ? currentKnowledge(parent, parentReviews) : undefined
    await this.stage(run, 'inventory', save, signal, async () => {
      run.sources = await ingestWorker<Material[]>({ kind: 'inventory', directory: run.directory, blobs: this.blobs }, signal)
      if (!run.sources.length) throw new Error('资料目录没有可导入文件。')
      // Historical snapshots remain evidence even if an original file was removed.
      for (const source of parent?.sources ?? []) if (!run.sources.some(s => s.id === source.id)) {
        const old = structuredClone(source)
        old.historical = true
        old.supersededBy = [...new Set([...(old.supersededBy ?? []), ...run.sources.filter(s => !s.historical && s.paths.some(path => source.paths.includes(path))).map(s => s.id)])]
        run.sources.push(old)
      }
      // Keep the original access time and indicate reuse; cached reads do not consume this run's network budget.
      const latest = new Map((parent?.reads ?? []).filter(r => r.url).map(r => [r.url!, r]))
      for (const read of latest.values()) run.reads.push({ ...structuredClone(read), reusedFromRunId: parent!.id })
      refreshMaterialActivity(run)
    })
    await this.stage(run, 'parse', save, signal, () => this.parse(run, save, signal))
    const config = this.options.configuration ?? (() => localConfig())
    run.engineVersion ??= ENGINE_VERSION
    if (!run.contextFingerprint) {
      let identity: unknown = 'unconfigured'
      try { const c = config(); identity = [c.provider, c.model, c.apiBase, c.protocol, c.supportsImages] } catch { /* Collection and injected analysis do not require credentials. */ }
      run.contextFingerprint = digest([ENGINE_VERSION, identity, run.objective, run.scope, run.investigationNotes, schemaInstructions()])
    }
    const direct = new DeepSeekPort(run, save, config, this.options.transport)
    const model = this.options.modelFactory?.(run, save) ?? direct
    await this.stage(run, 'investigate', save, signal, async () => {
      // Initial breadth is deterministic; Harness can choose further contextual reads.
      refreshMaterialActivity(run)
      const links = run.sources.filter(s => !s.historical).flatMap(s => s.links.map(l => ({ ...l, sourceId: s.id })))
      links.splice(0, links.length, ...rankLinks(links, run))
      const queued = new Set(links.map(l => l.url))
      for (const link of links) {
        if (!run.budget.maxDepth) break
        signal.throwIfAborted()
        await this.linked(run, link.url, link.sourceId, link.locator, save, signal)
        for (const s of run.sources.filter(s => s.kind === 'remote' && !s.historical)) for (const l of s.links) if (!queued.has(l.url)) {
          queued.add(l.url); links.push({ ...l, sourceId: s.id })
        }
      }
      await this.parse(run, save, signal)
      refreshMaterialActivity(run)
      if (run.runtime === 'harness' && run.mode === 'model') {
        const { HarnessRuntime, HarnessChatAdapter } = await import('./runtime.ts')
        const runtime = this.options.runtimeFactory?.(run, direct) ?? new HarnessRuntime(join(this.options.state, 'sessions'),
          new HarnessChatAdapter(direct, 'investigate:' + run.id), config().model)
        const notes = await runtime.runStage({ run, save, signal, tools: this.tools(run, save),
          prompt: JSON.stringify({ objective: run.objective, scope: run.scope, sourceCount: run.sources.length,
            task: '使用工具检查材料，围绕目标主动检索和补读关键事项、原图OCR、冲突、更正与完成状态。保留覆盖缺口，结束时给出调查笔记。不要直接确认知识。' }) })
        run.investigationNotes = redact(notes); save()
      }
    })
    if (run.mode === 'collect') {
      run.status = 'partial'; run.error = '材料采集已完成；尚未调用模型，未生成业务知识。可切换模型模式续跑。'; return
    }
    await this.stage(run, 'analyze', save, signal, async () => {
      if (!run.chunks.length) {
        run.chunks = []
        for (const bundle of materialBundles(run.sources.filter(s => !s.historical))) {
          let group: typeof bundle.regions = [], size = 0
          const flush = () => {
            if (group.length) run.chunks.push({ id: digest(group), matterId: bundle.id, regionRefs: group.map(r => JSON.stringify(r)) })
            group = []; size = 0
          }
          for (const region of bundle.regions) for (let offset = 0; offset < region.text.length; offset += 1800) {
            const item = { ...region, text: region.text.slice(offset, offset + 1800) }, cost = JSON.stringify(item).length
            if (size + cost > Math.min(14000, run.budget.maxInputChars - 11000) && group.length) flush()
            group.push(item); size += cost
          }
          flush()
        }
        if (!run.chunks.length) throw new Error('成果生成需要可读原文，目前材料均不可读。')
        save()
      }
      for (const chunk of run.chunks) {
        signal.throwIfAborted()
        if (chunk.output) continue
        const regions = chunk.regionRefs.map(ref => JSON.parse(ref))
        const sourceContext = [...new Set(regions.map(r => String(r.sourceId)))].map(id => {
          const source = run.sources.find(s => s.id === id)!
          return { sourceId: id, title: source.title, kind: source.kind, coverage: source.coverage,
            historical: Boolean(source.historical), supersededBy: source.supersededBy,
            hash: source.hash, acquiredAt: source.importedAt,
            parents: source.parents.slice(0, 2).map(p => {
              const parent = run.sources.find(s => s.id === p.sourceId)
              let index = parent?.regions.findIndex(r => r.id === p.locator) ?? -1
              if (index < 0 && /^P\d+$/.test(p.locator)) index = parent?.regions.findIndex(r => /^P\d+$/.test(r.id) && Number(r.id.slice(1)) > Number(p.locator.slice(1))) ?? -1
              if (index < 0 && p.locator.startsWith('page:')) index = parent?.regions.findIndex(r => r.locator.startsWith(p.locator.split('/')[0]! + '/')) ?? -1
              if (index < 0) index = Math.max(0, (parent?.regions.length ?? 1) - 1)
              return { ...p, context: parent?.regions.slice(Math.max(0, index - 2), index + 3)
                .map(r => ({ regionId: r.id, text: r.text.slice(0, 300), speaker: r.speaker, businessTime: r.businessTime })) }
            }) }
        })
        const payload = { objective: run.objective, scope: run.scope, regions,
          sourceContext, investigationNotes: run.investigationNotes?.slice(0, 1200),
          priorKeys: boundedItems((parent?.knowledge ?? []).filter(k => retrieveContext(run, k.title, k.citations, 1).some(r => regions.some(v => v.sourceId === r.sourceId && v.regionId === r.regionId)))
            .map(k => ({ key: k.key, title: k.title, statement: k.statement.slice(0, 500), scope: parentView?.knowledge.find(v => v.key === k.key)?.scope ?? k.scope,
              status: parentView?.knowledge.find(v => v.key === k.key)?.status })), 4000),
          priorReviews: boundedItems(parentReviews.slice(-12).map(r => ({ targetId: r.targetId, decision: r.decision, reason: r.reason.slice(0, 300), scope: r.scope })), 3000),
          priorQuestions: boundedItems((parent?.output?.questions ?? []).filter(q => !q.findingKeys.length || q.findingKeys.some(key => parent?.knowledge?.find(k => k.key === key)?.citations.some(c => regions.some(r => r.sourceId === c.sourceId))))
            .map(q => ({ key: q.key, question: q.question })), 2000),
          task: '本次仅分析给定分段，不声称覆盖其他材料。acquiredAt仅为采集时间，不是业务事件时间。图片需结合父段落上下文。输出有依据的事项和候选知识、具体成果草案及必要追问。无关流程只在限制中记录。' }
        // Reviews can alter scope and dependent questions beyond their directly cited source.
        // Conservatively invalidate every segment when any lineage review changes.
        chunk.cacheKey = digest([run.contextFingerprint, regions, sourceContext, parentReviews])
        const cached = parent && parent.contextFingerprint === run.contextFingerprint ? parent.chunks.find(c => c.cacheKey === chunk.cacheKey && c.output) : undefined
        if (cached?.output) { chunk.output = structuredClone(cached.output); chunk.reusedFromRunId = parent!.id; save(); continue }
        const raw = await model.complete({ id: 'analyze:' + chunk.id, instructions: schemaInstructions(), payload, signal })
        chunk.output = validateInvocation(raw, run, 'analyze:' + chunk.id, save)
        save()
      }
    })
    run.analysisCache = { reusedChunks: run.chunks.filter(c => c.reusedFromRunId).length,
      recomputedChunks: run.chunks.filter(c => c.output && !c.reusedFromRunId).length,
      reason: '仅复用引擎、模型、范围、调查说明、来源上下文及全部历史审阅均一致的分段；审阅变化保守地使全部分段失效。' }
    await this.stage(run, 'reinvestigate', save, signal, async () => {
      run.investigationTasks ??= []
      const enqueue = (outputs: Output[], round: number) => {
        for (const request of rankedRequests(outputs, run)) {
          const id = request.id
          if (run.investigationTasks!.some(t => t.id === id)) continue
          if (run.investigationTasks!.length >= 8 || round > 2) {
            const deferred = run.investigationDeferred ??= []
            if (!deferred.some(t => t.id === id) && deferred.length < 100) deferred.push({ id, query: request.query,
              reason: round > 2 ? '补证达到两轮上限，保留待调查请求。' : '补证达到八项上限，保留待调查请求。' })
            continue
          }
          run.investigationTasks!.push({ ...request, id, round, status: 'pending' })
        }
      }
      enqueue(run.chunks.map(c => c.output!), 1); save()
      for (let round = 1; round <= 2; round++) {
        for (const task of run.investigationTasks.filter(t => t.round === round).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))) {
          signal.throwIfAborted()
          if (task.status !== 'pending') continue
          if (task.url) {
            const source = run.sources.find(s => s.links.some(l => l.url === task.url)
              && task.citations.some(c => c.sourceId === s.id && s.links.some(l => l.url === task.url && l.locator === c.regionId)))
            if (!source) { task.status = 'gap'; task.reason = '目标链接未绑定任务引文的来源区域，不执行访问。'; save(); continue }
            if (!run.reads.some(r => r.url === task.url)) await this.linked(run, task.url, source.id,
              source.links.find(l => l.url === task.url)!.locator, save, signal)
            await this.parse(run, save, signal)
          }
          if (/图|截图|连线|批注|泳道|节点|映射/.test(task.query + task.purpose)) {
            let vision = this.options.visionPort
            try { if (!vision && config().supportsImages) vision = nativeVisionPort(direct) } catch { /* Retain requests when unavailable. */ }
            await inspectRelevantImages(run, task.query, task.citations.map(c => c.sourceId), vision, save, signal)
          }
          task.context ??= retrieveContext(run, task.query, task.citations)
          if (!task.context.length) { task.status = 'gap'; task.reason = '未取得可读补充证据。'; save(); continue }
          save()
          const raw = await model.complete({ id: task.id, instructions: schemaInstructions(), signal,
            payload: { objective: run.objective, scope: run.scope, purpose: task.purpose, query: task.query, regions: task.context,
              expectedResolution: task.expectedResolution,
              task: '补读关联上下文，填写investigationResolution说明是否解决疑问、支持或反驳的依据；不足则保留追问。不得把检索命中当作规则成立。'  } })
          task.output = validateInvocation(raw, run, task.id, save); Object.assign(task, taskResolution(task.output)); task.status = 'completed'; save()
        }
        enqueue(run.investigationTasks.filter(t => t.round === round && t.output).map(t => t.output!), round + 1)
        save()
      }
    })
    await this.stage(run, 'synthesize', save, signal, async () => {
      const drafts = [...run.chunks.map(c => c.output!), ...(run.investigationTasks ?? []).flatMap(t => t.output ? [t.output] : [])]
      const merged = mergeOutputs(drafts)
      // Reconcile cross-record findings in bounded batches, retaining every original draft in chunks.
      const candidates = [...merged.knowledge].sort((a, b) => (scopeIdentity(a.scope) + a.title).localeCompare(scopeIdentity(b.scope) + b.title))
      const groups: typeof candidates[] = []
      let current: typeof candidates = [], length = 0
      for (const candidate of candidates) {
        const cost = JSON.stringify(candidate).length
        if (current.length && (length + cost > 6000 || scopeIdentity(current[0]!.scope) !== scopeIdentity(candidate.scope))) { groups.push(current); current = []; length = 0 }
        current.push(candidate); length += cost
      }
      if (current.length) groups.push(current)
      const synthesized: Output[] = []
      for (const [index, group] of groups.entries()) {
        const cites = group.flatMap(k => [...k.citations, ...k.counterEvidence])
        const regions = [...new Map(cites.map(c => [c.sourceId + c.regionId, { sourceId: c.sourceId, regionId: c.regionId,
          text: run.sources.find(s => s.id === c.sourceId)!.regions.find(r => r.id === c.regionId)!.text.slice(0, 3000) }])).values()]
        // Retain quotes rather than truncating away the cited span.
        const payload = { objective: run.objective, scope: run.scope, findings: group,
          evidence: regions.map(r => ({ ...r, text: cites.filter(c => c.sourceId === r.sourceId && c.regionId === r.regionId).map(c => c.quote).join('\n') })),
          task: '交叉核对候选：保留反证和版本冲突，区分实施自报和业务复测。生成具体可审阅草案和必要追问，保持候选状态。' }
        const id = 'synthesize:' + index + ':' + digest(payload)
        const cacheKey = digest([run.contextFingerprint, payload, parentReviews])
        const cached = run.synthesisCache?.find(c => c.cacheKey === cacheKey)
          ?? (parent && parent.contextFingerprint === run.contextFingerprint ? parent.synthesisCache?.find(c => c.cacheKey === cacheKey) : undefined)
        const raw = cached?.output ?? await model.complete({ id, instructions: schemaInstructions(), payload, signal })
        const checked = validateInvocation(raw, run, id, save)
        const cache = run.synthesisCache ??= []
        if (!cache.some(c => c.cacheKey === cacheKey)) cache.push({ cacheKey, output: checked, ...(cached && parent ? { reusedFromRunId: parent.id } : {}) })
        synthesized.push(checked); save()
      }
      // All source-level candidates remain visible; synthesis adds, never silently erases contrary reports.
      run.output = mergeOutputs([...drafts, ...synthesized])
      if (parent?.output) {
        const keys = new Set(run.output.knowledge.map(k => k.key))
        for (const prior of parent.output.knowledge) if (!keys.has(prior.key)) run.output.knowledge.push(structuredClone(prior))
        for (const field of ['matters', 'artifacts', 'questions'] as const) for (const prior of parent.output[field])
          if (!run.output[field].some(item => item.key === prior.key)) (run.output[field] as { key: string }[]).push(structuredClone(prior))
      }
      run.output = consolidate(run.output, parent)
      save()
    })
    await this.stage(run, 'validate', save, signal, async () => {
      const checked = validateOutput(run.output, run, true)
      run.output = checked.output; run.evidence = checked.evidence
      const oldKeys = new Set(parent?.knowledge?.map(k => k.key) ?? [])
      for (const k of run.output.knowledge) if (k.relatedKey && !oldKeys.has(k.relatedKey) && !run.output.knowledge.some(x => x.key === k.relatedKey))
        throw new Error('知识修订关系引用了不存在的旧知识。')
      run.knowledge = revisions(run, parent)
      run.events = businessEvents(run.output, run.sources)
      // Unchanged assertion checks remain bound to identical claims and evidence; modified ones are re-read.
      run.claimChecks ??= parent?.contextFingerprint === run.contextFingerprint ? structuredClone(parent!.claimChecks ?? []) : []
      await verifyClaims(run, model, save, signal)
      const evidence = new Map(run.evidence.map(e => [e.id, e]))
      for (const citation of [...(run.claimChecks ?? []).flatMap(c => c.citations),
        ...(run.investigationTasks ?? []).flatMap(t => t.output?.investigationResolution?.citations ?? [])]) {
        const item = citationEvidence(citation, run); evidence.set(item.id, item)
      }
      run.evidence = [...evidence.values()]
      const previous = new Map(parent?.output?.knowledge.map(k => [k.key, k]) ?? [])
      run.diff = { added: [], changed: [], retained: [], removed: [], affectedArtifacts: [], affectedQuestions: [] }
      for (const finding of run.output.knowledge) {
        const prior = previous.get(finding.key)
        run.diff[!prior ? 'added' : digest(prior) === digest(finding) ? 'retained' : 'changed'].push(finding.key)
      }
      for (const [field, diff] of [['artifacts', 'affectedArtifacts'], ['questions', 'affectedQuestions']] as const) {
        run.diff[diff] = run.output[field].filter(a => !parent?.output?.[field].some(p => p.key === a.key && digest(p) === digest(a))).map(a => a.key)
      }
      propagateImpact(run, parent)
      run.output.limitations = [...new Set([...run.output.limitations, '全部业务知识为候选；专家确认需独立审阅，身份为本地自报。',
        ...this.gaps(run)])].slice(0, 100)
    })
    await this.stage(run, 'publish', save, signal, () => {
      if (!run.output || !(run.output.matters.length || run.output.knowledge.length || run.output.artifacts.length || run.output.questions.length))
        throw new Error('成果没有有效调查内容，不能标为完成。')
      const insufficient = !run.output.knowledge.length || !run.output.artifacts.length
      run.completion = { outcome: insufficient ? 'insufficient_evidence' : 'candidate_results',
        reason: insufficient ? '材料不足以形成完整知识或成果，已保留事项、追问、证据和限制，不为凑数生成。' : '候选成果已生成，仍需独立业务核定。' }
      run.status = insufficient || this.gaps(run).length ? 'partial' : 'completed'
    })
  }
  gaps(run: Run): string[] {
    const gaps = run.sources.filter(s => !s.historical && s.coverage !== 'complete').map(s => s.title + '：' + s.coverage + '，' + s.warnings.join('；'))
    for (const task of run.investigationTasks ?? []) if (task.status === 'gap') gaps.push(task.query + '：' + task.reason)
    for (const task of run.investigationDeferred ?? []) gaps.push(task.query + '：' + task.reason)
    for (const s of run.sources.filter(s => !s.historical)) {
      for (const a of s.attachments) if (!a.materialId) gaps.push(s.title + '/' + a.locator + '：仅有附件文件名，未取得本体：' + a.name)
      for (const l of s.links) if (!run.reads.some(r => r.url === l.url)) gaps.push(s.title + '/' + l.locator + '：链接未读取：' + l.url)
      for (const l of s.links) {
        const latest = run.reads.findLast(r => r.url === l.url)
        if (latest?.reusedFromRunId && (run.refreshLinks === 'all' || run.refreshLinks === 'incomplete' && latest.coverage !== 'complete'))
          gaps.push(s.title + '/' + l.locator + '：本轮要求重读，但受预算或深度限制仍沿用旧快照：' + l.url)
        if (latest && ['unreadable', 'permission_required', 'unsupported'].includes(latest.coverage)) gaps.push('关联材料最新读取仍有缺口：' + l.url + '，' + latest.coverage)
      }
    }
    return [...new Set(gaps)]
  }
  async idle(): Promise<void> { await this.active?.promise }
  async close(): Promise<void> {
    this.closed = true; this.active?.controller.abort(); await this.idle()
    if (!this.disposed) { this.repository.close(); this.disposed = true }
  }
}

/** Preserve colliding claims with explicit variant IDs and rewire local references. */
export function mergeOutputs(outputs: Output[]): Output {
  const result: Output = { matters: [], knowledge: [], artifacts: [], questions: [], limitations: [] }
  for (const output of outputs) {
    const aliases = new Map<string, string>()
    for (const finding of output.knowledge) {
      const prior = result.knowledge.find(k => k.key === finding.key)
      if (prior && digest(prior) !== digest(finding)) aliases.set(finding.key, finding.key.slice(0, 130) + '-variant-' + digest(finding).slice(0, 12))
    }
    for (const field of ['knowledge', 'matters', 'artifacts', 'questions'] as const) {
      for (const raw of output[field]) {
        const item = structuredClone(raw)
        if (field === 'knowledge') item.key = aliases.get(item.key) ?? item.key
        if ('findingKeys' in item) item.findingKeys = item.findingKeys.map(key => aliases.get(key) ?? key)
        if ('relatedKey' in item) item.relatedKey = aliases.get(item.relatedKey) ?? item.relatedKey
        const list = result[field] as { key: string }[]
        if (list.some(p => digest(p) === digest(item))) continue
        if (list.some(p => p.key === item.key)) item.key = item.key.slice(0, 130) + '-variant-' + digest(item).slice(0, 12)
        list.push(item)
      }
    }
    if (output.investigationRequests?.length) (result.investigationRequests ??= []).push(...output.investigationRequests)
    result.limitations.push(...output.limitations)
  }
  result.limitations = [...new Set(result.limitations)].slice(0, 100)
  return result
}
