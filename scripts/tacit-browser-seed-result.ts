/** Offline, synthetic-only readable-result fixture. Not a model, verification or publication acceptance. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { lockSync } from 'proper-lockfile'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { OutputSchema, type Material } from '../src/tacit/execution/types.ts'
import { dataStatus } from '../src/tacit/data-lifecycle.ts'

const { values } = parseArgs({ options: { output: { type: 'string' }, case: { type: 'string' } } })
assert(values.output && values.case, 'Synthetic fixture requires output and case')
const output = resolve(values.output), home = join(output, 'harness'), state = join(home, 'plugins', 'deeptacit')
assert(output.startsWith(resolve('.artifacts') + sep), 'Synthetic fixture must stay beneath workspace artifacts')
const marker = JSON.parse(readFileSync(join(output, 'synthetic-fixture.json'), 'utf8'))
assert.equal(marker.syntheticOnly, true); assert.equal(marker.home, home)
assert(existsSync(join(state, 'orchestrator.sqlite')))
assert.equal(dataStatus(state).active, false, 'Stop the isolated host before seeding')
const unlock = lockSync(state, { stale: 30000 })
let store: Store | undefined
try {
  store = new Store(join(state, 'orchestrator.sqlite'))
  assert.equal(store.settings().paused, true)
  assert.equal(Number(store.db.prepare('SELECT count(*) n FROM tacit_model_call').get()!.n), 0)
  const repo = new DomainRepository(store, { enqueue() { throw new Error('Synthetic result fixture must not enqueue a task') } }), caseId = values.case, current = repo.latest(caseId, caseId)
  assert(current && current.kind === 'case'); assert.match(String((current.value as { title: string }).title), /^Real browser synthetic/)
  const material = repo.revisions(caseId).filter(revision => revision.kind === 'material')
    .map(revision => revision.value as Material).find(value => value.kind === 'txt' && value.regions.some(region => region.text.includes('Synthetic browser acceptance')))
  assert(material, 'Synthetic text must have been parsed by the real preparation flow')
  const region = material.regions.find(region => region.text.includes('Synthetic browser acceptance'))!
  const citations = [{ sourceId: material.id, regionId: region.id, quote: 'Synthetic browser acceptance' }]
  const body = 'SYNTHETIC READABLE RESULT: the text body is visible, downloadable and clearly not a real business-model conclusion.'
  const limitation = 'SYNTHETIC LIMITATION: manually seeded for UI acceptance only; no model, independent verification, expert confirmation or production execution.'
  const result = OutputSchema.parse({ matters: [{ key: 'synthetic-ui-result', title: 'SYNTHETIC RESULT FIXTURE',
    understanding: body, state: 'awaiting_review', citations }], knowledge: [], artifacts: [{ key: 'synthetic-ui-report',
    title: 'Synthetic readable report', kind: 'report_draft', content: body, findingKeys: [], citations, status: 'draft', execution: 'not_run' }],
    questions: [], limitations: [limitation], investigationResolution: { verdict: 'insufficient', reason: limitation, citations } })
  const revision = repo.write({ key: 'browser-synthetic-result-fixture', caseId, objectId: 'browser-synthetic-result-fixture', kind: 'candidate', expectedRevision: 0,
    inputSnapshot: materialSnapshot(repo, caseId, [material.id]), actor: 'explicit-synthetic-ui-fixture', origin: 'user',
    value: { output: result, origin: 'manual_entry', matterId: 'synthetic-ui-result', inputSourceIds: [material.id], componentRevisionIds: [], readReceiptIds: [], evidence: [] } })
  const proof = { syntheticOnly: true, source: 'offline manual structured candidate fixture', modelRequests: 0, verificationOrPublicationSeeded: false,
    caseId, revisionId: revision.id, materialId: material.id, regionId: region.id, body, limitation }
  writeFileSync(join(output, 'synthetic-result-seed.json'), JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 })
  console.log(JSON.stringify(proof))
} finally { store?.close(); unlock() }
