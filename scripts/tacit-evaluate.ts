/** Read-only business evaluation of the shared Store. Never calls a model or loads an old controller. */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { join, resolve, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { inspectEvaluationOriginals, readAcceptanceState } from '../src/tacit/domain/audit.ts'
import { prepareBusinessEvaluation, assessBusinessEvaluation, businessReviewTemplate, businessEvaluationMarkdown } from '../src/tacit/domain/evaluation.ts'
import { sourceFingerprint } from './tacit-release.ts'

export const defaultBusinessSuite = resolve(import.meta.dirname, '../evals/ic-production.v1.json')
export function inspectBusinessCase(state: string, suiteFile = defaultBusinessSuite, reviewInput?: unknown) {
  const suite = JSON.parse(readFileSync(resolve(suiteFile), 'utf8'))
  const db = new DatabaseSync(join(resolve(state), 'orchestrator.sqlite'), { readOnly: true })
  try {
    db.exec('BEGIN')
    const { records, links, stateDigest } = readAcceptanceState(db)
    const packet = prepareBusinessEvaluation({ caseId: suite.caseId, sourceDigest: sourceFingerprint(), stateDigest, records, links,
      originals: inspectEvaluationOriginals(records, suite.caseId) }, suite)
    const review = reviewInput ?? businessReviewTemplate(packet)
    return { packet, review, assessment: assessBusinessEvaluation(packet, suite, review) }
  } finally { db.close() }
}
/** Exclusive new directory: a repeated prepare cannot overwrite a person's existing judgments. */
export function writeBusinessPacket(output: string, data: ReturnType<typeof inspectBusinessCase>, state?: string) {
  const target = resolve(output), parent = realpathSync(resolve(target, '..'))
  const actual = join(parent, target.slice(target.lastIndexOf(sep) + 1))
  for (const protectedRoot of [resolve(import.meta.dirname, '../业务数据'), ...(state ? [realpathSync(resolve(state))] : [])]) {
    const location = relative(protectedRoot, actual)
    if (!location || location !== '..' && !location.startsWith('..' + sep) && !location.startsWith(sep))
      throw new Error('Keep evaluation answers outside investigation input and host state directories')
  }
  mkdirSync(actual, { mode: 0o700 })
  try {
    const files = { 'packet.json': JSON.stringify(data.packet, null, 2), 'review.json': JSON.stringify(data.review, null, 2),
      'assessment.json': JSON.stringify(data.assessment, null, 2), 'comparison.md': businessEvaluationMarkdown(data.packet) }
    for (const [name, content] of Object.entries(files)) writeFileSync(join(actual, name), content + '\n', { mode: 0o600, flag: 'wx' })
  } catch (error) { rmSync(actual, { recursive: true, force: true }); throw error }
}
export function evaluationMain(args: string[]): number {
  const { values } = parseArgs({ args, options: { state: { type: 'string' }, mode: { type: 'string', default: 'prepare' },
    suite: { type: 'string' }, review: { type: 'string' }, output: { type: 'string' }, report: { type: 'string' }, help: { type: 'boolean' } } })
  if (values.help) {
    process.stdout.write('Read-only shared-runtime evaluation: --state <host state> --mode prepare --output <new directory> [--suite <suite.json>].\nCheck: --state <host state> --mode check --review <review.json> [--suite <suite.json>] [--report <new report.json>]. No model requests. Check exit 2 means not accepted.\n')
    return 0
  }
  if (!values.state || !['prepare', 'check'].includes(values.mode!)) throw new Error('--state and --mode prepare|check required')
  if (values.mode === 'prepare' ? !values.output || !!values.review || !!values.report : !values.review || !!values.output)
    throw new Error('prepare requires only --output; check requires --review and optional --report')
  const review = values.review ? JSON.parse(readFileSync(resolve(values.review), 'utf8')) : undefined
  const data = inspectBusinessCase(values.state, values.suite, review)
  if (values.mode === 'prepare') writeBusinessPacket(values.output!, data, values.state)
  else if (values.report) writeFileSync(resolve(values.report), JSON.stringify(data.assessment, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  process.stdout.write(JSON.stringify({ mode: values.mode, caseId: data.packet.caseId, packetDigest: data.packet.digest,
    publications: data.packet.publications.length, assertions: data.packet.assertions.length,
    matchedAnchors: data.packet.assertions.flatMap(item => item.anchors).filter(item => item.matched).length,
    status: data.assessment.status, passed: data.assessment.passed, externalRequests: 0 }) + '\n')
  return values.mode === 'check' && !data.assessment.passed ? 2 : 0
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = evaluationMain(process.argv.slice(2))
