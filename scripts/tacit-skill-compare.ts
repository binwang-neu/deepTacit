/** Read-only comparison of existing Harness trials. This command does not create or rerun tasks. */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { DomainRevision } from '../src/tacit/domain/contracts.ts'
import type { CallReservation } from '../src/tacit/domain/budget.ts'
import { compareSkillTrials } from '../src/tacit/evaluation/comparison.ts'
const [database, plan, output] = process.argv.slice(2)
if (!database || !plan || !output) throw new Error('Usage: tacit-skill-compare.ts <database.sqlite> <comparison-plan.json> <new-report.json>')
const path = realpathSync(database), target = resolve(output)
if (path === target || target.startsWith(resolve('业务数据') + sep)) throw new Error('Comparison output must be outside original inputs and database')
const db = new DatabaseSync(path, { readOnly: true })
try {
  db.exec('BEGIN')
  const revisions = db.prepare('SELECT value FROM tacit_revision').all().map(row => JSON.parse(String(row.value)) as DomainRevision)
  const calls = db.prepare('SELECT value FROM tacit_model_call').all().map(row => JSON.parse(String(row.value)) as CallReservation)
  const report = compareSkillTrials(revisions, calls, JSON.parse(readFileSync(plan, 'utf8')))
  writeFileSync(target, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); db.exec('COMMIT')
  console.log(JSON.stringify({ output: target, status: report.status }))
} finally { db.close() }
