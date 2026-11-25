/** Offline read-only audit. No host, model call, scheduling, migrations or writes to the shared database. */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { auditCaseCorpus } from '../src/tacit/evaluation/corpus.ts'
const [state, manifest, output] = process.argv.slice(2)
if (!state || !manifest || !output) throw new Error('Usage: tacit-case-corpus.ts <database.sqlite> <catalogue.json> <new-report.json>')
const database = realpathSync(state), target = resolve(output)
if (target === database || target.startsWith(resolve('业务数据') + sep)) throw new Error('Audit output must be outside original inputs and database')
const db = new DatabaseSync(database, { readOnly: true })
try {
  db.exec('BEGIN')
  const report = auditCaseCorpus(db, JSON.parse(readFileSync(manifest, 'utf8')))
  writeFileSync(target, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  db.exec('COMMIT')
  console.log(JSON.stringify({ output: target, registeredRealTasks: report.registeredRealTasks, tasksWithOutput: report.tasksWithOutput }))
} finally { db.close() }
