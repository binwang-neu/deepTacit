/** Offline release gates and read-only recovery. Never starts an old writer or overwrites business data. */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { lockSync } from 'proper-lockfile'
import { z } from 'zod'
import { inspectCaseCoverage, inspectPublicationLineage, realResponsesCall } from '../src/tacit/domain/acceptance.ts'
import { inspectEvaluationOriginals, readAcceptanceState } from '../src/tacit/domain/audit.ts'
import { prepareBusinessEvaluation, assessBusinessEvaluation, businessSuiteContract } from '../src/tacit/domain/evaluation.ts'
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const root = resolve(import.meta.dirname, '..')
export function sourceFingerprint() {
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : []
  })
  const inputs = ['src', 'tests', 'scripts', 'evals'].flatMap(directory => files(join(root, directory)))
    .concat(['package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'tsdown.config.ts'].map(path => join(root, path)))
  return hash(JSON.stringify(inputs.sort().map(path => [relative(root, path), hash(readFileSync(path))])))
}
const ArtifactSchema = z.object({ path: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const EvidenceSchema = z.object({ schema: z.literal('deeptacit.acceptance.v3'), sourceDigest: z.string(), stateDigest: z.string(),
  pilot: z.object({ caseId: z.string().min(1), publicationIds: z.array(z.string().min(1)).min(1),
    coverageGaps: z.array(z.object({ id: z.string().min(1), reason: z.string().trim().min(1), impact: z.string().trim().min(1) }).strict()),
  }).strict(),
  businessEvaluation: z.object({ suite: ArtifactSchema, review: ArtifactSchema }).strict(),
  checks: z.array(z.object({ category: z.enum(['architecture', 'business', 'reliability', 'migration']),
    status: z.enum(['passed', 'failed', 'pending']), actor: z.string().trim().min(1), details: z.string().trim().min(1),
    artifacts: z.array(ArtifactSchema).min(1),
  }).strict()), legacyWriters: z.array(z.object({ pid: z.number().int().positive(), stopped: z.literal(true) }).strict()).min(1),
}).strict()
export function inspectRelease(state: string, evidenceFile?: string, caseId = 'ic-production-shared-runtime-validation') {
  const db = new DatabaseSync(join(resolve(state), 'orchestrator.sqlite'), { readOnly: true })
  try {
    db.exec('BEGIN')
    const problems: string[] = []
    const { records, archive, links, stateDigest } = readAcceptanceState(db), sourceDigest = sourceFingerprint()
    const { revisions, calls, bindings } = records
    const coverage = inspectCaseCoverage(records, caseId, links), originals = inspectEvaluationOriginals(records, caseId)
    const publications = revisions.filter(revision => revision.caseId === caseId && revision.kind === 'publication' && revision.origin === 'agent'
      && !revisions.some(other => other.caseId === caseId && other.objectId === revision.objectId && other.revision > revision.revision))
    const lineages = publications.map(publication => inspectPublicationLineage(records, caseId, publication.id))
    for (const material of coverage.materials) {
      const revision = revisions.find(revision => revision.caseId === caseId && revision.kind === 'material'
        && (revision.value as { id?: string }).id === material.sourceId
        && !revisions.some(other => other.caseId === caseId && other.objectId === revision.objectId && other.revision > revision.revision))
      if (!originals.some(original => original.revisionId === revision?.id && original.valid))
        problems.push('Original snapshot is missing or changed: ' + material.sourceId)
    }
    const supervisorPath = existsSync(join(resolve(state) + '.host', 'supervisor.json'))
      ? join(resolve(state) + '.host', 'supervisor.json') : join(resolve(state), 'supervisor.json')
    if (existsSync(supervisorPath) && JSON.parse(readFileSync(supervisorPath, 'utf8')).status !== 'stopped_by_operator') problems.push('Shared host must be stopped by operator before final activation')
    if (!calls.some(call => call.caseId === caseId && realResponsesCall(call))) problems.push('No successful real xAI Responses call')
    if (calls.some(call => call.state === 'unknown' && !call.retryAuthorization)) problems.push('Unresolved provider dispatch')
    if (!lineages.length) problems.push('No independently verified publication on shared runtime for selected pilot case')
    if (coverage.materials.some(source => /^(png|jpg|jpeg|webp|tiff|tif|bmp|gif)$/.test(source.kind)) && !coverage.summary.independentImageSamples)
      problems.push('No original image has been sent to real independent investigator/verifier Responses Sessions')
    if (coverage.links.length && !coverage.summary.reviewedLinks) problems.push('No linked material has a completed snapshot and actual content read')
    for (const lineage of lineages) for (const problem of lineage.problems) problems.push(lineage.publicationId + ': ' + problem)
    if (!bindings.some(binding => binding.caseId === caseId && binding.role === 'investigator')
      || !bindings.some(binding => binding.caseId === caseId && binding.role === 'verifier')) problems.push('Investigator and independent verifier bindings required in selected pilot case')
    if (!archive.length) problems.push('No migrated history to reconcile')
    let businessEvaluation: ReturnType<typeof assessBusinessEvaluation> | undefined
    if (!evidenceFile) problems.push('Four attributed acceptance reports, semantic business evaluation and final writer-stop record required')
    else {
      try {
        const evidence = EvidenceSchema.parse(JSON.parse(readFileSync(evidenceFile, 'utf8')))
        try {
          const artifact = (ref: z.infer<typeof ArtifactSchema>) => {
            const bytes = readFileSync(resolve(evidenceFile, '..', ref.path))
            if (hash(bytes) !== ref.sha256) throw new Error('Evaluation artifact digest mismatch')
            return JSON.parse(bytes.toString('utf8')) as unknown
          }
          const suite = artifact(evidence.businessEvaluation.suite), review = artifact(evidence.businessEvaluation.review)
          if (caseId === 'ic-production-shared-runtime-validation'
            && businessSuiteContract(suite) !== businessSuiteContract(JSON.parse(readFileSync(join(root, 'evals/ic-production.v1.json'), 'utf8'))))
            problems.push('Business suite changes the frozen IC production scenarios')
          const packet = prepareBusinessEvaluation({ caseId, records, links, sourceDigest, stateDigest, originals }, suite)
          businessEvaluation = assessBusinessEvaluation(packet, suite, review)
          if (!businessEvaluation.passed) problems.push('Semantic business evaluation has not passed for the current snapshot')
          const business = evidence.checks.filter(check => check.category === 'business')
          if (business.length !== 1 || business[0]!.actor !== businessEvaluation.actor)
            problems.push('Business acceptance actor must match the semantic reviewer')
        } catch { problems.push('Business evaluation artifacts are missing, changed or invalid') }
        if (evidence.pilot.caseId !== caseId || JSON.stringify([...new Set(evidence.pilot.publicationIds)].sort()) !== JSON.stringify(publications.map(revision => revision.id).sort()))
          problems.push('Acceptance pilot case/publications do not match current shared-runtime publications')
        const gapIds = evidence.pilot.coverageGaps.map(gap => gap.id)
        if (new Set(gapIds).size !== gapIds.length || JSON.stringify([...gapIds].sort()) !== JSON.stringify(coverage.requiredGapIds))
          problems.push('Every current unread/incomplete material and link requires an attributed reason and business impact')
        if (evidence.sourceDigest !== sourceDigest || evidence.stateDigest !== stateDigest) problems.push('Acceptance report is stale for current code/data')
        for (const category of ['architecture', 'business', 'reliability', 'migration']) {
          const checks = evidence.checks.filter(check => check.category === category)
          if (checks.length !== 1 || checks[0]!.status !== 'passed') problems.push('Acceptance not passed: ' + category)
        }
        for (const check of evidence.checks) for (const artifact of check.artifacts) {
          const path = resolve(evidenceFile, '..', artifact.path)
          if (!existsSync(path) || hash(readFileSync(path)) !== artifact.sha256) problems.push('Missing/changed acceptance artifact: ' + artifact.path)
        }
        for (const writer of evidence.legacyWriters) {
          try { process.kill(writer.pid, 0); problems.push('Recorded legacy writer PID is still alive: ' + writer.pid) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') problems.push('Cannot prove legacy writer stopped') }
        }
      } catch { problems.push('Acceptance evidence is unreadable or invalid') }
    }
    return { schema: 'deeptacit.release-gate.v3', caseId, sourceDigest, stateDigest, lineages, coverage, businessEvaluation, passed: problems.length === 0, problems,
      counts: { revisions: revisions.length, modelCalls: calls.length, bindings: bindings.length, archivedRows: archive.length } }
  } finally { db.close() }
}
export function recoveryMode(state: string, readOnly: boolean, actor: string, reason: string, evidenceFile?: string, caseId?: string) {
  if (!actor.trim() || !reason.trim()) throw new Error('Operator and recovery reason are required')
  const directory = resolve(state), release = lockSync(directory, { stale: 30000 })
  try {
    const gate = readOnly ? undefined : inspectRelease(directory, evidenceFile, caseId)
    if (gate && !gate.passed) throw new Error('Release refused: ' + gate.problems.join('; '))
    const db = new DatabaseSync(join(directory, 'orchestrator.sqlite'))
    try {
      db.exec('BEGIN IMMEDIATE')
      db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(readOnly ? '1' : '0')
      db.exec('CREATE TABLE IF NOT EXISTS tacit_release_audit(id INTEGER PRIMARY KEY,value TEXT NOT NULL)')
      db.prepare('INSERT INTO tacit_release_audit(value) VALUES(?)').run(JSON.stringify({ mode: readOnly ? 'read_only' : 'activated', actor, reason, gate, at: new Date().toISOString() }))
      db.exec('COMMIT')
    } finally { db.close() }
    return { readOnly, restoredOldSnapshot: false, operator: actor }
  } finally { release() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { state: { type: 'string' }, mode: { type: 'string', default: 'check' },
    evidence: { type: 'string' }, case: { type: 'string' }, output: { type: 'string' }, actor: { type: 'string' }, reason: { type: 'string' } } })
  if (!values.state || !['check', 'read-only', 'activate'].includes(values.mode!)) throw new Error('--state and --mode check|read-only|activate required')
  const report = values.mode === 'check' ? inspectRelease(values.state, values.evidence, values.case) : recoveryMode(values.state, values.mode === 'read-only', values.actor ?? '', values.reason ?? '', values.evidence, values.case)
  if (values.output) writeFileSync(resolve(values.output), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  if ('passed' in report && !report.passed) process.exitCode = 2
}
