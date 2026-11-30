import { enterpriseSourceReadable } from './enterprise-grants.ts'
/** Compatibility adapter for existing work-case forms. Execution always enters the shared Engine. */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Runtime } from '../../app/runtime.ts'
import { parseInput, type WorkCase, type WorkResult, type WorkSource, type WorkEvent } from '../model.ts'
import { workSource } from '../analysis.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import type { Material, Output } from '../execution/types.ts'
import { bytesHash } from '../ingest/index.ts'
import { safeText } from '../data-policy.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { materialSnapshot } from './tools.ts'
import type { BudgetLedger } from './budget.ts'
import { DEFAULT_BUDGET } from '../execution/types.ts'
import { caseImpact } from './impact.ts'
import { caseName, saveManualCaseName } from './case-naming.ts'

/** Adapts original page contracts to immutable domain revisions, without an AnalysisJobs instance. */
export class DomainWorkspace {
  constructor(private readonly runtime: Runtime, private readonly repository: DomainRepository, private readonly ledger: BudgetLedger) {}
  cases(project: string): WorkCase[] {
    // The case adapter validates the latest case object for each id. Scan only
    // the case index here, without decoding every historical material body.
    return this.runtime.store.db.prepare('SELECT DISTINCT case_id FROM tacit_revision').all()
      .map(row => this.workCase(project, String(row.case_id))!).filter(Boolean).reverse()
  }
  workCase(project: string, caseId: string): WorkCase | undefined {
    const revision = this.repository.latest(caseId, caseId)
    if (revision?.kind !== 'case') return undefined
    const value = revision.value as { title: string; objective: string; scope: string; createdAt?: string }
    const name = caseName(this.repository, caseId)
    return { id: caseId, project, revision: revision.revision, title: name?.value.title ?? value.title, objective: value.objective, scope: value.scope,
      ...(name ? { titleRevision: name.revision.revision } : {}),
      createdAt: value.createdAt ?? revision.at, updatedAt: revision.at }
  }
  sources(project: string, caseId: string): WorkSource[] {
    return this.sourcesBefore(project, caseId)
  }
  private sourcesBefore(project: string, caseId: string, before?: string): WorkSource[] {
    const latest = new Map<string, Material>()
    for (const revision of this.repository.revisions(caseId)) {
      if (revision.id === before) break
      if (revision.kind === 'material') latest.set(revision.objectId, revision.value as Material)
    }
    return [...latest.values()].filter(source => enterpriseSourceReadable(this.repository, caseId, source.id)).map(source => ({ id: source.id, project, caseId, title: source.title, hash: source.hash,
      at: source.importedAt, text: safeText(source.regions.map(region => region.text).join('\n')),
      lines: source.regions.map((region, index) => ({ id: region.id, number: index + 1, text: safeText(region.text) })) }))
  }
  results(project: string, caseId: string, selectedIds?: ReadonlySet<string>): WorkResult[] {
    if (!this.workCase(project, caseId)) return []
    const impact = caseImpact(this.repository, caseId)
    const history = this.repository.revisions(caseId), calls = this.ledger.calls(caseId)
    return history.filter(revision => revision.kind === 'candidate' && (!selectedIds || selectedIds.has(revision.id))).reverse().map(revision => {
      const prior = history.slice(0, history.findIndex(item => item.id === revision.id)).findLast(item => item.kind === 'case')!
      const info = prior.value as { title: string; objective: string; scope: string; createdAt?: string }
      const savedName = history.slice(0, history.indexOf(revision)).findLast(item => item.kind === 'case_title')?.value as { title?: string } | undefined
      const workCase: WorkCase = { id: caseId, project, revision: prior.revision, title: savedName?.title ?? info.title, objective: info.objective, scope: info.scope, createdAt: info.createdAt ?? prior.at, updatedAt: prior.at }
      const value = revision.value as { output?: Output; coverage?: WorkResult['readCoverage']; manualResult?: { content: string; limitations: string }; legacyResult?: WorkResult }, output = value.output
      const changes = impact.affected.filter(item => item.revisionId === revision.id).map(item => ({ ...item,
        pathLabels: item.path.map(id => { const node = impact.nodes.find(node => node.revisionId === id); return node ? node.title + '（修订 ' + node.revision + '）' : id }) }))
      const freshness = { status: changes.length ? 'needs_revalidation' as const : 'no_known_change' as const, reasons: changes }
      if (value.legacyResult) return { ...value.legacyResult, id: revision.id, caseId, project, freshness }
      const content = output ? [ '事项理解', ...output.matters.map(item => item.title + '：' + item.understanding),
        '工作知识（候选）', ...output.knowledge.map(item => item.title + '：' + item.statement + '\n不确定性：' + item.uncertainty),
        '具体成果（草案，未执行）', ...output.artifacts.map(item => item.title + '\n' + item.content),
        '必要追问', ...output.questions.map(item => item.question + '\n' + item.reason),
        '证据记录', ...[...output.matters, ...output.knowledge, ...output.artifacts, ...output.questions].flatMap(item => item.citations.map(c => c.sourceId + ' / ' + c.regionId + '：' + c.quote)) ].join('\n\n') : value.manualResult?.content ?? '历史成果请通过历史记录接口查看'
      const call = calls.findLast(call => call.sessionId === revision.actor && call.state === 'settled' && !call.completionStatus)
      const limitations = value.manualResult?.limitations ?? (output?.limitations.join('\n') ?? '旧版历史，未通过新执行链路重新核验')
      return { id: revision.id, project, caseId, at: revision.at, workCase, actor: revision.actor, content: safeText(content), freshness,
        ...(value.coverage ? { readCoverage: value.coverage } : {}),
        limitations: changes.length ? '需重新核验：' + [...new Set(changes.map(item => item.reason))].join('；') + '\n' + limitations : limitations,
        origin: revision.origin === 'user' ? 'manual_entry' : revision.origin === 'legacy' ? 'legacy_import' : 'llm_api', businessOutput: !!output,
        ...(revision.origin === 'agent' ? { provider: call?.provider, model: call?.model } : {}),
        sources: this.sourcesBefore(project, caseId, revision.id) }
    })
  }
  latestResult(project: string, caseId: string) {
    const latest = this.repository.revisions(caseId).findLast(revision => revision.kind === 'candidate')
    return latest && this.results(project, caseId, new Set([latest.id]))[0]
  }
  result(project: string, id: string) {
    const revision = this.repository.revision(id)
    return revision && this.results(project, revision.caseId, new Set([id]))[0]
  }
  events(project: string, caseId: string): WorkEvent[] {
    return this.repository.revisions(caseId).filter(revision => revision.kind === 'review' && (revision.value as { input?: unknown }).input)
      .map(revision => ({ ...(revision.value as WorkEvent), project, caseId, at: revision.at, id: revision.id }))
  }
  save(project: string, raw: unknown) {
    const input = parseInput(raw, id => {
      const caseId = (raw as { caseId?: string })?.caseId
      return !!caseId && this.repository.latest(caseId, id)?.kind === 'material'
    }), caseId = input.action === 'feedback' ? this.repository.revision(input.resultId)?.caseId : input.caseId || 'work-' + domainDigest([project, input.key])
    if (!caseId) throw new Error('Unknown result case')
    return this.runtime.store.atomic(() => {
      const requestHash = domainDigest(input), requestKey = 'workspace-' + input.key
      const receipt = this.runtime.store.db.prepare('SELECT request_hash,value FROM tacit_investigation_command WHERE case_id=? AND request_key=?').get(caseId, requestKey)
      if (receipt) {
        if (receipt.request_hash !== requestHash) throw new Error('提交标识已用于不同内容')
        return JSON.parse(String(receipt.value)) as import('./contracts.ts').DomainRevision
      }
      const result = (() => {
      const current = this.repository.latest(caseId, caseId), workCase = this.workCase(project, caseId)
      if (input.action !== 'feedback' && input.expectedRevision !== (current?.revision ?? 0)) throw new Error('事项版本已变化，请刷新')
      const common = { key: 'workspace-' + input.key, caseId, inputSnapshot: materialSnapshot(this.repository, caseId), actor: input.actor, origin: 'user' as const }
      if (input.action === 'save') {
        const titleRecord = current && saveManualCaseName(this.repository, caseId, input.title, input.actor, input.key, input.expectedTitleRevision)
        const previous = current?.value as { title?: string } | undefined
        return this.repository.write({ ...common, objectId: caseId, kind: 'case', expectedRevision: input.expectedRevision,
          value: { ...(current?.value as object ?? {}), title: titleRecord ? previous?.title ?? input.title : input.title, objective: input.objective, scope: input.scope, createdAt: workCase?.createdAt ?? new Date().toISOString() } })
      }
      if (!workCase) throw new Error('Unknown case')
      if (input.action === 'source') {
        const source = workSource(project, caseId, input.title, input.text, new Date().toISOString()), blob = join(this.runtime.machine.stateDir, 'blobs', source.hash + '.txt')
        mkdirSync(join(this.runtime.machine.stateDir, 'blobs'), { recursive: true, mode: 0o700 })
        if (!existsSync(blob)) writeFileSync(blob, input.text, { flag: 'wx', mode: 0o600 })
        if (bytesHash(input.text) !== source.hash) throw new Error('Original source digest mismatch')
        const discovered = discoverLinks(source.lines.map(line => ({ id: line.id, text: line.text, locator: 'line:' + line.number })))
        const material: Material = { id: source.id, hash: source.hash, title: source.title, kind: 'txt', paths: [], importedAt: source.at, parents: [], blob,
          coverage: 'complete', regions: source.lines.map(line => ({ id: line.id, text: line.text, locator: 'line:' + line.number })), warnings: discovered.warnings,
          links: discovered.links, attachments: [], images: [] }
        const old = this.repository.latest(caseId, material.id)
        return this.repository.write({ ...common, objectId: material.id, kind: 'material', expectedRevision: old?.revision ?? 0, inputSnapshot: material.hash, value: old?.value ?? material })
      }
      if (input.action === 'result') return this.repository.write({ ...common, objectId: 'manual-' + input.key, kind: 'candidate', expectedRevision: 0,
        value: { manualResult: { content: input.content, limitations: input.limitations }, origin: 'manual_entry' } })
      if (input.action === 'feedback') return this.repository.write({ ...common, objectId: 'feedback-' + input.key, kind: 'review', expectedRevision: 0,
        value: { input, resultId: input.resultId, identityAssurance: 'local_self_attribution' } })
      const sources = this.sources(project, caseId)
      if (input.mode !== 'deepseek' || input.sourceIds.some(id => !sources.some(source => source.id === id))) throw new Error('Select authorized real sources')
      const budgetId = 'budget-case-' + domainDigest(caseId), mandateId = 'mandate-' + domainDigest([caseId, input.key])
      if (!this.ledger.get(budgetId)) this.ledger.configure({ id: budgetId, caseId, maxCalls: DEFAULT_BUDGET.maxCalls,
        maxInputTokens: DEFAULT_BUDGET.maxTokens, maxOutputTokens: DEFAULT_BUDGET.maxTokens, maxTotalTokens: DEFAULT_BUDGET.maxTokens })
      this.repository.authorize({ id: mandateId, caseId, objective: workCase.objective, sourceIds: input.sourceIds,
        operations: ['read', 'propose', 'verify'], budgetId, actor: input.actor, active: true })
      return this.repository.write({ ...common, objectId: caseId, kind: 'case', expectedRevision: current!.revision, value: { ...(current!.value as object), mandateId },
        event: { mandateId, kind: 'investigation.requested', source: 'user', actor: input.actor, summary: workCase.objective.slice(0, 2000) } })
      })()
      this.runtime.store.db.prepare('INSERT INTO tacit_investigation_command VALUES(?,?,?,?)').run(caseId, requestKey, requestHash, JSON.stringify(result))
      return result
    })
  }
}
