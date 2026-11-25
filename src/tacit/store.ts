/** SQLite persistence for independent deepTacit cases, immutable results and append-only histories. */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { canonical, digest, parseInput, type WorkCase, type WorkResult, type WorkEvent, type WorkSource, type AnalysisJob } from './model.ts'
import { workSource, parseAnalysis, analysisText, sampleAnalysis } from './analysis.ts'

const APPLICATION_ID = 0x54414354

/** Own a dedicated database; refuse to repurpose unrelated or legacy application databases. */
export class TacitStore {
  private readonly db: DatabaseSync

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    try {
      const application = Number(this.db.prepare('PRAGMA application_id').get()!.application_id)
      const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version)
      const tables = Number(this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()!.n)
      if (application !== APPLICATION_ID && (application !== 0 || tables > 0 || version !== 0)) throw new Error('请使用独立 deepTacit 数据库；原有数据库不会自动迁移。')
      if (version > 2) throw new Error('Unsupported deepTacit schema version')
      chmodSync(path, 0o600)
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS tacit_case(project TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(project,id));
        CREATE TABLE IF NOT EXISTS tacit_result(project TEXT NOT NULL, id TEXT NOT NULL, case_id TEXT NOT NULL, value TEXT NOT NULL,
          PRIMARY KEY(project,id), FOREIGN KEY(project,case_id) REFERENCES tacit_case(project,id));
        CREATE TABLE IF NOT EXISTS tacit_event(sequence INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, id TEXT NOT NULL,
          case_id TEXT NOT NULL, request_key TEXT NOT NULL, value TEXT NOT NULL, UNIQUE(project,id), UNIQUE(project,request_key),
          FOREIGN KEY(project,case_id) REFERENCES tacit_case(project,id));
        CREATE INDEX IF NOT EXISTS tacit_history ON tacit_event(project,case_id,sequence);
        CREATE TABLE IF NOT EXISTS tacit_source(project TEXT NOT NULL, id TEXT NOT NULL, case_id TEXT NOT NULL, value TEXT NOT NULL,
          PRIMARY KEY(project,id), FOREIGN KEY(project,case_id) REFERENCES tacit_case(project,id));
        CREATE TABLE IF NOT EXISTS tacit_analysis(project TEXT NOT NULL, id TEXT NOT NULL, case_id TEXT NOT NULL, request_key TEXT NOT NULL,
          status TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(project,id), UNIQUE(project,request_key),
          FOREIGN KEY(project,case_id) REFERENCES tacit_case(project,id));
        CREATE UNIQUE INDEX IF NOT EXISTS tacit_one_analysis ON tacit_analysis(project) WHERE status='running';
        PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=2; COMMIT;`)
    } catch (error) { this.db.close(); throw error }
  }

  cases(project: string): WorkCase[] {
    return this.db.prepare('SELECT value FROM tacit_case WHERE project=? ORDER BY rowid DESC').all(project).map(r => JSON.parse(String(r.value)) as WorkCase)
  }
  workCase(project: string, id: string): WorkCase | undefined {
    const row = this.db.prepare('SELECT value FROM tacit_case WHERE project=? AND id=?').get(project, id)
    return row ? JSON.parse(String(row.value)) as WorkCase : undefined
  }
  results(project: string, caseId: string): WorkResult[] {
    return this.db.prepare('SELECT value FROM tacit_result WHERE project=? AND case_id=? ORDER BY rowid DESC').all(project, caseId)
      .map(r => JSON.parse(String(r.value)) as WorkResult)
  }
  result(project: string, id: string): WorkResult | undefined {
    const row = this.db.prepare('SELECT value FROM tacit_result WHERE project=? AND id=?').get(project, id)
    return row ? JSON.parse(String(row.value)) as WorkResult : undefined
  }
  events(project: string, caseId: string): WorkEvent[] {
    return this.db.prepare('SELECT value FROM tacit_event WHERE project=? AND case_id=? ORDER BY sequence').all(project, caseId)
      .map(r => JSON.parse(String(r.value)) as WorkEvent)
  }

  save(project: string, raw: unknown): WorkEvent {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(project)) throw new Error('项目标识无效。')
    const input = parseInput(raw)
    if (input.action === 'analyze') throw new Error('请通过分析任务入口提交。')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const retry = this.db.prepare('SELECT value FROM tacit_event WHERE project=? AND request_key=?').get(project, input.key)
      if (retry) {
        const event = JSON.parse(String(retry.value)) as WorkEvent
        if (canonical(event.input) !== canonical(input)) throw new Error('提交标识已用于不同内容，请刷新后重试。')
        this.db.exec('COMMIT'); return event
      }
      const at = new Date().toISOString()
      let workCase: WorkCase, result: WorkResult | undefined, source: WorkSource | undefined
      if (input.action === 'feedback') {
        result = this.result(project, input.resultId)
        if (!result) throw new Error('本项目未找到该工作结果。')
        workCase = this.workCase(project, result.caseId)!
      } else {
        const prior = input.caseId ? this.workCase(project, input.caseId) : undefined
        if ((prior?.id ?? '') !== input.caseId || (prior?.revision ?? 0) !== input.expectedRevision || input.action !== 'save' && !prior)
          throw new Error('事项版本已变化或不存在，请刷新后重试。')
        if (input.action === 'save') {
          if (!prior && this.cases(project).length >= 100) throw new Error('每个项目最多保留 100 项工作事项。')
          workCase = { id: prior?.id ?? 'work-' + digest([project, input.key]), project, revision: (prior?.revision ?? 0) + 1,
            title: input.title, objective: input.objective, scope: input.scope, createdAt: prior?.createdAt ?? at, updatedAt: at }
          this.db.prepare('INSERT INTO tacit_case VALUES(?,?,?) ON CONFLICT(project,id) DO UPDATE SET value=excluded.value')
            .run(project, workCase.id, JSON.stringify(workCase))
        } else if (input.action === 'source') {
          workCase = prior!
          source = workSource(project, workCase.id, input.title, input.text, at)
          const old = this.source(project, source.id), sources = this.sources(project, workCase.id)
          if (!old && (sources.length >= 20 || sources.reduce((n, s) => n + s.text.length, 0) + source.text.length > 60_000))
            throw new Error('每个事项最多保存 20 份工作记录、合计 6 万字符。')
          if (old) source = old
          this.db.prepare('INSERT OR IGNORE INTO tacit_source VALUES(?,?,?,?)').run(project, source.id, workCase.id, JSON.stringify(source))
        } else {
          workCase = prior!
          if (this.results(project, workCase.id).length >= 100) throw new Error('每个事项最多保留 100 份工作结果。')
          result = { id: 'result-' + digest([project, input.key]), project, caseId: workCase.id, at, workCase,
            actor: input.actor, content: input.content, limitations: input.limitations, origin: 'manual_entry' }
          this.db.prepare('INSERT INTO tacit_result VALUES(?,?,?,?)').run(project, result.id, workCase.id, JSON.stringify(result))
        }
      }
      if (this.events(project, workCase.id).length >= 1000) throw new Error('每个事项最多保留 1000 次操作。')
      const event: WorkEvent = { id: 'event-' + digest([project, input.key]), project, caseId: workCase.id, at, input,
        ...(input.action === 'save' ? { workCase } : {}), ...(result ? { resultId: result.id } : {}), ...(source ? { sourceId: source.id } : {}), identityAssurance: 'local_self_attribution' }
      this.db.prepare('INSERT INTO tacit_event(project,id,case_id,request_key,value) VALUES(?,?,?,?,?)')
        .run(project, event.id, workCase.id, input.key, JSON.stringify(event))
      this.db.exec('COMMIT'); return event
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  sources(project: string, caseId: string): WorkSource[] {
    return this.db.prepare('SELECT value FROM tacit_source WHERE project=? AND case_id=? ORDER BY rowid').all(project, caseId)
      .map(r => JSON.parse(String(r.value)) as WorkSource)
  }
  source(project: string, id: string): WorkSource | undefined {
    const row = this.db.prepare('SELECT value FROM tacit_source WHERE project=? AND id=?').get(project, id)
    return row ? JSON.parse(String(row.value)) as WorkSource : undefined
  }
  jobs(project: string, caseId: string): AnalysisJob[] {
    return this.db.prepare('SELECT value FROM tacit_analysis WHERE project=? AND case_id=? ORDER BY rowid DESC').all(project, caseId)
      .map(r => JSON.parse(String(r.value)) as AnalysisJob)
  }
  job(project: string, id: string): AnalysisJob | undefined {
    const row = this.db.prepare('SELECT value FROM tacit_analysis WHERE project=? AND id=?').get(project, id)
    return row ? JSON.parse(String(row.value)) as AnalysisJob : undefined
  }
  expireJobs(project: string): void {
    const jobs = this.db.prepare("SELECT value FROM tacit_analysis WHERE project=? AND status='running'").all(project)
    for (const row of jobs) {
      const job = JSON.parse(String(row.value)) as AnalysisJob
      if (job.expiresAt <= new Date().toISOString()) this.failAnalysis(project, job.id, '任务已超时或服务曾中断；输入已保留，可重新分析。')
    }
  }
  beginAnalysis(project: string, raw: unknown): { job: AnalysisJob; reused: boolean } {
    const input = parseInput(raw)
    if (input.action !== 'analyze') throw new Error('分析任务参数无效。')
    this.expireJobs(project)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const retry = this.db.prepare('SELECT value FROM tacit_analysis WHERE project=? AND request_key=?').get(project, input.key)
      if (retry) {
        const job = JSON.parse(String(retry.value)) as AnalysisJob
        if (canonical(job.input) !== canonical(input)) throw new Error('提交标识已用于不同分析内容，请刷新后重试。')
        this.db.exec('COMMIT'); return { job, reused: true }
      }
      if (this.db.prepare("SELECT 1 FROM tacit_analysis WHERE project=? AND status='running'").get(project)) throw new Error('已有分析正在运行，请稍后刷新。')
      const workCase = this.workCase(project, input.caseId)
      if (!workCase || workCase.revision !== input.expectedRevision) throw new Error('事项版本已变化或不存在，请刷新后重试。')
      if (this.jobs(project, workCase.id).length >= 100 || this.results(project, workCase.id).length >= 100) throw new Error('此事项已达到 100 次分析或结果上限。')
      const sources = input.sourceIds.map(id => {
        const source = this.source(project, id)
        if (!source || source.caseId !== workCase.id) throw new Error('工作记录不属于当前项目或事项。')
        return source
      })
      if (sources.reduce((n, s) => n + s.text.length, 0) > 60_000) throw new Error('分析输入超过 6 万字符，请缩小范围。')
      if (input.mode === 'demo') sampleAnalysis(workCase, sources)
      const at = new Date().toISOString(), job: AnalysisJob = { id: 'analysis-' + digest([project, input.key]), project, caseId: workCase.id,
        input, workCase, sources, status: 'running', at, expiresAt: new Date(Date.now() + 75_000).toISOString() }
      this.db.prepare('INSERT INTO tacit_analysis VALUES(?,?,?,?,?,?)').run(project, job.id, workCase.id, input.key, job.status, JSON.stringify(job))
      this.db.exec('COMMIT'); return { job, reused: false }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  finishAnalysis(project: string, id: string, raw: unknown, model?: string, provenance?: { provider?: string; endpoint: string; protocol?: 'chat' | 'responses' }): WorkResult {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const job = this.job(project, id)
      if (!job) throw new Error('分析任务不存在。')
      if (job.status === 'succeeded') { this.db.exec('COMMIT'); return this.result(project, job.resultId!)! }
      if (job.status !== 'running' || job.expiresAt <= new Date().toISOString()) throw new Error('分析已结束或超时。')
      if (this.workCase(project, job.caseId)?.revision !== job.workCase.revision) throw new Error('事项版本已变化，请基于新目标重新分析。')
      if (this.events(project, job.caseId).length >= 1000 || this.results(project, job.caseId).length >= 100) throw new Error('事项历史已达到上限。')
      const analysis = parseAnalysis(raw, job.sources)
      if (job.input.mode === 'demo' && canonical(analysis) !== canonical(sampleAnalysis(job.workCase, job.sources))) throw new Error('固定演示输出不匹配。')
      if (job.input.mode === 'deepseek' && (!model || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(model))) throw new Error('模型来源无效。')
      const at = new Date().toISOString(), result: WorkResult = { id: 'result-' + digest([project, 'analysis', job.input.key]), project,
        caseId: job.caseId, at, workCase: job.workCase, actor: job.input.actor,
        origin: job.input.mode === 'demo' ? 'demo_sample' : provenance?.provider && provenance.provider !== 'deepseek' ? 'llm_api' : 'deepseek_api',
        content: analysisText(analysis), limitations: analysis.limitations.join('\n'), sources: job.sources, analysis,
        ...(job.input.mode === 'deepseek' ? { model, ...provenance } : {}) }
      const event: WorkEvent = { id: 'event-' + digest([project, 'analysis', job.input.key]), project, caseId: job.caseId, at, input: job.input,
        resultId: result.id, identityAssurance: 'local_self_attribution' }
      this.db.prepare('INSERT INTO tacit_result VALUES(?,?,?,?)').run(project, result.id, job.caseId, JSON.stringify(result))
      this.db.prepare('INSERT INTO tacit_event(project,id,case_id,request_key,value) VALUES(?,?,?,?,?)').run(project, event.id, job.caseId, 'analysis:' + job.input.key, JSON.stringify(event))
      const finished: AnalysisJob = { ...job, status: 'succeeded', finishedAt: at, resultId: result.id }
      this.db.prepare('UPDATE tacit_analysis SET status=?,value=? WHERE project=? AND id=?').run(finished.status, JSON.stringify(finished), project, id)
      this.db.exec('COMMIT'); return result
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  failAnalysis(project: string, id: string, error: string): void {
    const job = this.job(project, id)
    if (!job || job.status !== 'running') return
    const value = { ...job, status: 'failed', finishedAt: new Date().toISOString(), error }
    this.db.prepare("UPDATE tacit_analysis SET status='failed',value=? WHERE project=? AND id=? AND status='running'").run(JSON.stringify(value), project, id)
  }

  close(): void { this.db.close() }
}
