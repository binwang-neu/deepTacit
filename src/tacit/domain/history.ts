/** Read-only legacy views over the lossless archive. No old controller, lease or model driver. */
import type { DomainRepository } from './repository.ts'
import type { WorkCase, WorkEvent, WorkResult, WorkSource, AnalysisJob } from '../model.ts'
import type { Run, Review } from '../execution/types.ts'

/** Projects archived rows into read-only legacy views without opening old writers. */
export class LegacyHistory {
  constructor(private readonly repository: DomainRepository, readonly databaseId: string) {}
  private rows(table: string): Record<string, unknown>[] {
    return this.repository.store.db.prepare('SELECT value FROM tacit_legacy_record WHERE database_id=? AND table_name=? ORDER BY rowid')
      .all(this.databaseId, table).map(row => JSON.parse(String(row.value)))
  }
  private values<T>(table: string, project: string): T[] {
    return this.rows(table).filter(row => row.project === project).map(row => JSON.parse(String(row.value)) as T)
  }
  static databases(repository: DomainRepository) {
    return repository.store.db.prepare("SELECT database_id,table_name,json_extract(value,'$.project') project,COUNT(*) records FROM tacit_legacy_record GROUP BY database_id,table_name,project").all()
  }
  cases(project: string): WorkCase[] { return this.values<WorkCase>('tacit_case', project).reverse() }
  workCase(project: string, id: string) { return this.cases(project).find(item => item.id === id) }
  results(project: string, caseId: string) { return this.values<WorkResult>('tacit_result', project).filter(item => item.caseId === caseId).reverse() }
  result(project: string, id: string) { return this.values<WorkResult>('tacit_result', project).find(item => item.id === id) }
  sources(project: string, caseId: string) { return this.values<WorkSource>('tacit_source', project).filter(item => item.caseId === caseId) }
  events(project: string, caseId: string) { return this.values<WorkEvent>('tacit_event', project).filter(item => item.caseId === caseId) }
  jobs(project: string, caseId: string) { return this.values<AnalysisJob>('tacit_analysis', project).filter(item => item.caseId === caseId) }
  reviews(project: string, runId: string) {
    return this.rows('execution_review').filter(row => row.project === project && row.run_id === runId).map(row => JSON.parse(String(row.value)) as Review)
  }
  evaluations(project: string, runId: string) {
    return this.rows('execution_evaluation').filter(row => row.project === project && row.run_id === runId)
      .map(row => JSON.parse(String(row.value)) as import('../execution/evaluate.ts').SemanticReview)
  }
  runs(project: string, caseId?: string): Run[] {
    return this.values<Run>('execution_run', project).filter(run => !caseId || run.caseId === caseId).map(run => this.run(project, run.id)!)
  }
  run(project: string, id: string): Run | undefined {
    const core = this.values<Run>('execution_run', project).find(run => run.id === id)
    if (!core || Array.isArray(core.sources)) return core
    const groups = new Map<string, { key: number; value: unknown }[]>()
    for (const part of this.rows('execution_component').filter(row => row.project === project && row.run_id === id)) {
      const kind = String(part.kind), list = groups.get(kind) ?? []
      list.push({ key: Number(part.item_key), value: JSON.parse(String(part.value)) }); groups.set(kind, list)
    }
    const list = (kind: string): any[] => (groups.get(kind) ?? []).sort((a, b) => a.key - b.key).map(item => item.value)
    return { ...core, sources: list('sources').map(source => ({ ...source, regions: list('region:' + source.id) })),
      chunks: list('chunks'), calls: list('calls'), knowledge: list('knowledge'), evidence: list('evidence'),
      investigationTasks: list('investigationTasks'), output: list('output')[0],
      ...Object.fromEntries(['events', 'claimChecks', 'synthesisCache', 'visionRequests'].map(kind => [kind, list(kind)])) }
  }
}
