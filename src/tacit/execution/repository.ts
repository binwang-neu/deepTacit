/** Separate, versioned SQLite workspace; old tacit cases/results are untouched. */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest } from '../model.ts'
import { ScopeSchema, type Run, type Review } from './types.ts'
import { reviewTarget } from './knowledge.ts'
import type { SemanticReview, EvaluationBaseline } from './evaluate.ts'
import { evaluateRun } from './evaluate.ts'

type Component = { kind: string; key: string; value: unknown }
function partition(run: Run): { core: Record<string, unknown>; items: Component[] } {
  const { sources, chunks, calls, knowledge, evidence, output, investigationTasks, events, claimChecks, synthesisCache, visionRequests, ...core } = run
  const items: Component[] = []
  Object.assign(core, Object.fromEntries(Object.entries({ events, claimChecks, synthesisCache, visionRequests }).filter(([, list]) => list && !list.length)))
  for (const [sourceIndex, s] of sources.entries()) {
    const { regions, ...meta } = s
    items.push({ kind: 'sources', key: String(sourceIndex), value: meta })
    for (const [index, region] of regions.entries()) items.push({ kind: 'region:' + s.id, key: String(index), value: region })
  }
  for (const [kind, list] of Object.entries({ chunks, calls, knowledge, evidence, investigationTasks, events, claimChecks, synthesisCache, visionRequests }))
    for (const [index, value] of (list ?? []).entries()) items.push({ kind, key: String(index), value })
  if (output) items.push({ kind: 'output', key: '0', value: output })
  return { core, items }
}

/** Durable investigation revisions, append-only reviews and a renewable single-project execution lease. */
export class ExecutionRepository {
  private db: DatabaseSync
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(path)
    const id = Number(this.db.prepare('PRAGMA application_id').get()!.application_id)
    const tables = Number(this.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()!.n)
    if ((id !== 0x44545831 && (id !== 0 || tables)) || Number(this.db.prepare('PRAGMA user_version').get()!.user_version) > 2) {
      this.db.close(); throw new Error('调查数据库格式不兼容。')
    }
    chmodSync(path, 0o600)
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
    this.db.exec('BEGIN IMMEDIATE;'
      + 'CREATE TABLE IF NOT EXISTS execution_run(project TEXT NOT NULL,id TEXT NOT NULL,case_id TEXT NOT NULL,'
      + 'request_key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(project,id),UNIQUE(project,request_key));'
      + 'CREATE TABLE IF NOT EXISTS execution_review(project TEXT NOT NULL,id TEXT NOT NULL,run_id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(project,id));'
      + 'CREATE TABLE IF NOT EXISTS execution_lease(project TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);'
      + 'CREATE TABLE IF NOT EXISTS execution_component(project TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,item_key TEXT NOT NULL,hash TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(project,run_id,kind,item_key));'
      + 'CREATE TABLE IF NOT EXISTS execution_evaluation(project TEXT NOT NULL,run_id TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(project,id));'
      + 'CREATE INDEX IF NOT EXISTS execution_run_case ON execution_run(project,case_id);'
      + 'PRAGMA application_id=1146378289; COMMIT;')
    // Migrate atomically; the source snapshots and append-only reviews are never rewritten.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of this.db.prepare('SELECT value FROM execution_run').all()) {
        const old = JSON.parse(String(row.value))
        if (Array.isArray(old.sources)) this.write(old as Run)
      }
      this.db.exec('PRAGMA user_version=2; COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error }
  }
  get(project: string, id: string): Run | undefined {
    const row = this.db.prepare('SELECT value FROM execution_run WHERE project=? AND id=?').get(project, id)
    if (!row) return undefined
    const core = JSON.parse(String(row.value))
    if (Array.isArray(core.sources)) return core as Run
    const parts = this.db.prepare('SELECT kind,item_key,value FROM execution_component WHERE project=? AND run_id=? ORDER BY kind,CAST(item_key AS INTEGER)').all(project, id)
    const groups = new Map<string, any[]>()
    for (const p of parts) { const key = String(p.kind), group = groups.get(key) ?? []; group.push(JSON.parse(String(p.value))); groups.set(key, group) }
    const list = (kind: string) => groups.get(kind) ?? []
    const sources = list('sources').map(s => ({ ...s, regions: list('region:' + s.id) }))
    return { ...core, sources, chunks: list('chunks'), calls: list('calls'), knowledge: list('knowledge'), evidence: list('evidence'),
      investigationTasks: list('investigationTasks'),
      ...(list('events').length ? { events: list('events') } : core.events !== undefined ? { events: core.events } : {}),
      ...(list('claimChecks').length ? { claimChecks: list('claimChecks') } : core.claimChecks !== undefined ? { claimChecks: core.claimChecks } : {}),
      ...(list('synthesisCache').length ? { synthesisCache: list('synthesisCache') } : core.synthesisCache !== undefined ? { synthesisCache: core.synthesisCache } : {}),
      ...(list('visionRequests').length ? { visionRequests: list('visionRequests') } : core.visionRequests !== undefined ? { visionRequests: core.visionRequests } : {}), output: list('output')[0] } as Run
  }
  summaries(project: string, caseId?: string): Omit<Run, 'sources' | 'chunks' | 'calls'>[] {
    const rows = caseId === undefined ? this.db.prepare('SELECT value FROM execution_run WHERE project=? ORDER BY rowid DESC').all(project)
      : this.db.prepare('SELECT value FROM execution_run WHERE project=? AND case_id=? ORDER BY rowid DESC').all(project, caseId)
    return rows.map(r => JSON.parse(String(r.value)))
  }
  list(project: string, caseId?: string): Run[] {
    const rows = caseId === undefined
      ? this.db.prepare('SELECT value FROM execution_run WHERE project=? ORDER BY rowid DESC').all(project)
      : this.db.prepare('SELECT value FROM execution_run WHERE project=? AND case_id=? ORDER BY rowid DESC').all(project, caseId)
    return rows.map(r => { const raw = JSON.parse(String(r.value)); return this.get(project, raw.id)! })
  }
  create(run: Run): Run {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('SELECT value FROM execution_run WHERE project=? AND request_key=?').get(run.project, run.key)
      if (row) {
        const oldCore = JSON.parse(String(row.value)) as Run, old = this.get(run.project, oldCore.id)!
        if (old.requestHash !== run.requestHash) throw new Error('提交标识已用于不同调查内容。')
        this.db.exec('COMMIT'); return old
      }
      this.db.prepare('INSERT INTO execution_run VALUES(?,?,?,?,?)').run(run.project, run.id, run.caseId, run.key, JSON.stringify(run))
      this.write(run)
      this.db.exec('COMMIT'); return run
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  save(run: Run): void {
    run.updatedAt = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try { this.write(run); this.db.exec('COMMIT') } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  private write(run: Run): void {
    const { core, items } = partition(run)
    const update = this.db.prepare('UPDATE execution_run SET value=? WHERE project=? AND id=?').run(JSON.stringify(core), run.project, run.id)
    if (Number(update.changes) !== 1) throw new Error('调查任务不存在。')
    const keep = new Map<string, string[]>()
    const upsert = this.db.prepare('INSERT INTO execution_component VALUES(?,?,?,?,?,?) ON CONFLICT(project,run_id,kind,item_key) DO UPDATE SET hash=excluded.hash,value=excluded.value WHERE execution_component.hash<>excluded.hash')
    for (const item of items) {
      const keys = keep.get(item.kind) ?? []; keys.push(item.key); keep.set(item.kind, keys)
      upsert.run(run.project, run.id, item.kind, item.key, digest(item.value), JSON.stringify(item.value))
    }
    for (const { kind } of this.db.prepare('SELECT DISTINCT kind FROM execution_component WHERE project=? AND run_id=?').all(run.project, run.id))
      this.db.prepare('DELETE FROM execution_component WHERE project=? AND run_id=? AND kind=? AND item_key NOT IN (SELECT value FROM json_each(?))')
        .run(run.project, run.id, String(kind), JSON.stringify(keep.get(String(kind)) ?? []))
  }
  claim(project: string, owner: string): boolean {
    const result = this.db.prepare('INSERT INTO execution_lease VALUES(?,?,?) ON CONFLICT(project) '
      + 'DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE execution_lease.expires<? OR execution_lease.owner=excluded.owner')
      .run(project, owner, Date.now() + 30000, Date.now())
    return Number(result.changes) === 1
  }
  release(project: string, owner: string): void {
    this.db.prepare('DELETE FROM execution_lease WHERE project=? AND owner=?').run(project, owner)
  }
  reviews(project: string, runId: string): Review[] {
    return this.db.prepare('SELECT value FROM execution_review WHERE project=? AND run_id=? ORDER BY rowid').all(project, runId)
      .map(r => JSON.parse(String(r.value)) as Review)
  }
  lineageReviews(project: string, runId: string): Review[] {
    const chain: Run[] = [], seen = new Set<string>()
    let run = this.get(project, runId)
    const caseId = run?.caseId
    while (run && run.caseId === caseId && !seen.has(run.id)) {
      seen.add(run.id); chain.unshift(run); run = run.parentRunId ? this.get(project, run.parentRunId) : undefined
    }
    return chain.flatMap(r => this.reviews(project, r.id))
  }
  evaluations(project: string, runId: string): SemanticReview[] {
    return this.db.prepare('SELECT value FROM execution_evaluation WHERE project=? AND run_id=? ORDER BY rowid').all(project, runId)
      .map(row => JSON.parse(String(row.value)) as SemanticReview)
  }
  evaluate(project: string, runId: string, baseline: EvaluationBaseline, review: SemanticReview): void {
    const run = this.get(project, runId)
    if (!run) throw new Error('调查不存在。')
    evaluateRun(run, baseline, [review])
    this.db.prepare('INSERT INTO execution_evaluation VALUES(?,?,?,?)').run(project, runId, 'evaluation-' + randomUUID(), JSON.stringify(review))
  }
  review(project: string, runId: string, raw: Omit<Review, 'id' | 'at' | 'identityAssurance'>): Review {
    const run = this.get(project, runId)
    if (!run?.output) throw new Error('调查尚无可审阅产物。')
    const target = reviewTarget(run, raw.targetId)
    if (!target || digest(target) !== raw.expectedDigest) throw new Error('审阅对象版本已变化或不存在。')
    if (!['confirm', 'reject', 'needs_evidence', 'adjust_scope'].includes(raw.decision)
      || typeof raw.actor !== 'string' || !raw.actor.trim() || raw.actor.length > 100
      || typeof raw.reason !== 'string' || !raw.reason.trim() || raw.reason.length > 3000
      || !Array.isArray(raw.evidenceIds) || raw.evidenceIds.some(id => !run.evidence?.some(e => e.id === id))) throw new Error('审阅参数或证据无效。')
    if (raw.decision === 'confirm' && !raw.evidenceIds.length) throw new Error('确认必须提供证据。')
    if (raw.decision === 'adjust_scope') ScopeSchema.parse(raw.scope)
    const review: Review = { ...raw, id: 'review-' + randomUUID(), at: new Date().toISOString(), identityAssurance: 'local_self_attribution' }
    this.db.prepare('INSERT INTO execution_review VALUES(?,?,?,?)').run(project, review.id, runId, JSON.stringify(review))
    return review
  }
  close(): void { this.db.close() }
}
