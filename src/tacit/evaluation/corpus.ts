/** A case catalogue references existing authority; it never creates knowledge or task state. */
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { DomainRevision, TaskBinding } from '../domain/contracts.ts'
import type { Material } from '../execution/types.ts'
import type { CallReservation } from '../domain/budget.ts'

const id = z.string().trim().min(1).max(200)
export const RealTaskCase = z.object({
  id, scenario: z.enum(['ic_acceptance', 'ic_implementation', 'sales_backoffice', 'video_instruction']),
  origin: z.enum(['real_material_task', 'synthetic_boundary']),
  task: z.object({ user: id, objective: z.string().min(1), success: z.string().min(1), selectedBy: z.enum(['human', 'engineering_scope']) }).strict(),
  caseId: id, requestRevisionId: id,
  materialBoundary: z.string().min(1), limitations: z.array(z.string().min(1)),
}).strict()
export const CaseCorpus = z.object({ schema: z.literal('deeptacit.case-corpus.v1'),
  targets: z.object({ realTasks: z.literal(12), frozenScenarios: z.literal(48) }).strict(),
  cases: z.array(RealTaskCase).superRefine((cases, ctx) => {
    if (new Set(cases.map(item => item.id)).size !== cases.length || new Set(cases.map(item => item.requestRevisionId)).size !== cases.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate cases or requests cannot inflate the corpus' })
  }),
}).strict()

/** Caller opens a consistent read-only transaction. Measurements are separated from judgments/human observations. */
export function auditCaseCorpus(db: DatabaseSync, raw: unknown) {
  const corpus = CaseCorpus.parse(raw)
  const revisions = db.prepare('SELECT value FROM tacit_revision').all().map(row => JSON.parse(String(row.value)) as DomainRevision)
  const bindings = db.prepare('SELECT value FROM tacit_task_binding').all().map(row => JSON.parse(String(row.value)) as TaskBinding)
  const calls = db.prepare('SELECT value FROM tacit_model_call').all().map(row => JSON.parse(String(row.value)) as CallReservation)
  const cases = corpus.cases.map(item => {
    const request = revisions.find(revision => revision.id === item.requestRevisionId && revision.caseId === item.caseId)
    if (!request || !['case', 'skill_request', 'skill_trial_request'].includes(request.kind) || request.origin !== 'user')
      throw new Error('Case must reference an actual authorized request: ' + item.id)
    const relevant = bindings.filter(binding => binding.caseId === item.caseId && (binding.skillRequestRevisionId === request.id
      || binding.skillTrialRequestRevisionId === request.id || binding.mandateId === (request.value as { mandateId?: string }).mandateId))
    const sessions = new Set(relevant.map(binding => binding.sessionId))
    const relatedCalls = calls.filter(call => sessions.has(call.sessionId)), settled = relatedCalls.filter(call => call.state === 'settled')
    const reads = db.prepare('SELECT value FROM tacit_read_receipt WHERE case_id=?').all(item.caseId)
      .map(row => JSON.parse(String(row.value)) as { sessionId: string; sourceId: string; locator: string; contentHash: string; at: string }).filter(row => sessions.has(row.sessionId))
    const materials = [...new Set(reads.map(row => row.sourceId))].map(sourceId => {
      // Legacy receipts do not store revision IDs. Label the time-based reconstruction explicitly.
      const sourceReads = reads.filter(read => read.sourceId === sourceId)
      const history = revisions.filter(revision => revision.caseId === item.caseId && revision.kind === 'material' && revision.objectId === sourceId)
      const versions = [...new Map(sourceReads.flatMap(read => {
        const version = history.filter(revision => revision.at <= read.at).at(-1)
        return version ? [[version.id, version] as const] : []
      })).values()]
      return { sourceId, versionResolution: 'latest_as_of_receipt_time', versions: versions.map(revision => {
        const material = revision.value as Material
        let intact = false
        try { intact = createHash('sha256').update(readFileSync(material.blob)).digest('hex') === material.hash } catch { /* Explicitly report missing originals. */ }
        return { revisionId: revision.id, sha256: material.hash, title: material.title, intact }
      }) }
    })
    const results = revisions.filter(revision => revision.caseId === item.caseId && (
      (revision.value as { requestRevisionId?: string }).requestRevisionId === request.id && ['skill_trial', 'skill_candidate'].includes(revision.kind)
      || revision.kind === 'candidate' && sessions.has(revision.actor)))
    return { ...item, request: { kind: request.kind, revisionId: request.id, at: request.at, digest: request.digest },
      execution: relevant.map(binding => ({ ticketId: binding.ticketId, assignmentId: binding.assignmentId, sessionId: binding.sessionId, role: binding.role })),
      materials, readTrace: reads, results: results.map(result => ({ revisionId: result.id, kind: result.kind, digest: result.digest, value: result.value })),
      programMeasured: { calls: relatedCalls.length, settledCalls: settled.length, unknownCalls: relatedCalls.filter(call => call.state === 'unknown').length,
        inFlight: relatedCalls.filter(call => ['reserved', 'dispatched'].includes(call.state)).length,
        settledInputTokens: settled.reduce((sum, call) => sum + call.inputTokens, 0), settledOutputTokens: settled.reduce((sum, call) => sum + call.outputTokens, 0),
        modelElapsedMs: settled.reduce((sum, call) => sum + (call.elapsedMs ?? 0), 0), readReceipts: reads.length,
        repeatedReads: reads.length - new Set(reads.map(row => [row.sourceId, row.locator, row.contentHash].join(':'))).size },
      independentJudgment: null, humanMeasured: null,
      completion: results.length ? 'output_recorded_not_business_accepted' : 'pending_or_waiting',
    }
  })
  return { schema: 'deeptacit.case-corpus-audit.v1', at: new Date().toISOString(), targets: corpus.targets,
    registeredRealTasks: cases.filter(item => item.origin === 'real_material_task').length,
    tasksWithOutput: cases.filter(item => item.origin === 'real_material_task' && item.results.length).length,
    businessAccepted: null, frozenScenarios: null, notice: 'Counts describe registered material tasks and actual records. Not production instances, expert approval, measured usefulness or a release decision.', cases }
}
