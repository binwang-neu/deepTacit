/** Independent deepTacit tests use temporary databases and synthetic manual records only. */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { request as httpRequest } from 'node:http'
import { TacitStore } from '../src/tacit/store.ts'
import { parseInput, resultPack, markdown } from '../src/tacit/model.ts'
import { page } from '../src/tacit/page.ts'
import { startServer } from '../src/tacit/server.ts'

let root: string, key = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'independent-tacit-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })
function fixture(name: string) { const database = join(root, name, 'tacit.sqlite'); return { database, store: new TacitStore(database) } }
const base = () => ({ key: 'key-' + ++key, actor: '合成用户', note: 'synthetic operation' })
function create(store: TacitStore, extra: Record<string, unknown> = {}) {
  return store.save('synthetic', { ...base(), action: 'save', caseId: '', expectedRevision: 0, title: '合成事项', objective: '完成一项合成工作', scope: '隔离合成范围', ...extra }).workCase!
}
function record(store: TacitStore, caseId: string, extra: Record<string, unknown> = {}) {
  const event = store.save('synthetic', { ...base(), action: 'result', caseId, expectedRevision: store.workCase('synthetic', caseId)!.revision,
    content: '合成工作结果正文', limitations: '仅供测试，未经真实业务验证', ...extra })
  return store.result('synthetic', event.resultId!)!
}
function feedback(store: TacitStore, resultId: string, extra: Record<string, unknown> = {}) {
  return store.save('synthetic', { ...base(), action: 'feedback', resultId, outcome: 'reported_used', reference: '', ...extra })
}

test('independent cases, fixed results and feedback survive reopening with dedicated application tables', () => {
  const { store, database } = fixture('durable')
  try {
    const c = create(store), r = record(store, c.id), event = feedback(store, r.id)
    assert.equal(r.origin, 'manual_entry'); assert.deepEqual(r.workCase, c); assert.equal(event.resultId, r.id)
    const other = new TacitStore(database)
    try { assert.deepEqual(other.cases('synthetic'), [c]); assert.deepEqual(other.result('synthetic', r.id), r); assert.equal(other.events('synthetic', c.id).length, 3) }
    finally { other.close() }
    const db = new DatabaseSync(database)
    try {
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name), ['tacit_analysis', 'tacit_case', 'tacit_event', 'tacit_result', 'tacit_source'])
      assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
    } finally { db.close() }
  } finally { store.close() }
})

test('case changes preserve result content and historical feedback remains bound to one result', () => {
  const { store } = fixture('history')
  try {
    const c = create(store), r = record(store, c.id)
    const updated = create(store, { caseId: c.id, expectedRevision: 1, objective: '修改后的合成目标' })
    assert.equal(updated.revision, 2); assert.deepEqual(store.result('synthetic', r.id), r)
    const r2 = record(store, c.id); feedback(store, r.id, { note: 'first-only' }); feedback(store, r2.id, { note: 'second-only' })
    const pack = resultPack(r, store.events('synthetic', c.id))
    assert.equal(pack.feedback.length, 1); assert.match(markdown(pack), /first-only/); assert.ok(!markdown(pack).includes('second-only'))
    assert.match(page(store, 'synthetic', 'token', new URLSearchParams({ case: c.id, result: r.id })), /基于旧事项版本/)
    assert.equal(r2.workCase.revision, 2)
  } finally { store.close() }
})

test('optimistic concurrency, project isolation and request idempotency apply to every write', () => {
  const { store, database } = fixture('concurrency'), other = new TacitStore(database)
  try {
    const c = create(store), event = store.events('synthetic', c.id)[0]!
    assert.deepEqual(other.save('synthetic', event.input), event)
    assert.throws(() => other.save('synthetic', { ...event.input, note: 'changed' }), /不同内容/)
    create(store, { caseId: c.id, expectedRevision: 1 })
    assert.throws(() => create(other, { caseId: c.id, expectedRevision: 1 }), /版本已变化/)
    assert.throws(() => record(other, c.id, { expectedRevision: 1 }), /版本已变化/)
    const r = record(store, c.id), saved = store.events('synthetic', c.id).find(e => e.resultId === r.id)!
    assert.deepEqual(other.save('synthetic', saved.input), saved)
    const response = feedback(store, r.id); assert.deepEqual(other.save('synthetic', response.input), response)
    assert.equal(store.workCase('foreign', c.id), undefined); assert.equal(store.result('foreign', r.id), undefined)
    assert.deepEqual(store.events('foreign', c.id), [])
    assert.throws(() => store.save('foreign', { ...response.input, key: 'foreign' }), /未找到/)
  } finally { other.close(); store.close() }
})

test('audit failures roll back case edits, new results and feedback together', () => {
  const { store, database } = fixture('rollback'), db = new DatabaseSync(database)
  try {
    const c = create(store), r = record(store, c.id), events = store.events('synthetic', c.id)
    db.exec("CREATE TRIGGER synthetic_failure BEFORE INSERT ON tacit_event BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;")
    assert.throws(() => create(store, { caseId: c.id, expectedRevision: 1, title: 'must rollback' }), /audit failure/)
    assert.deepEqual(store.workCase('synthetic', c.id), c)
    assert.throws(() => record(store, c.id), /audit failure/); assert.equal(store.results('synthetic', c.id).length, 1)
    assert.throws(() => feedback(store, r.id), /audit failure/); assert.deepEqual(store.events('synthetic', c.id), events)
  } finally { db.close(); store.close() }
})

test('bounded contracts require clear results and supporting descriptions without inventing verification', () => {
  const { store } = fixture('inputs')
  try {
    const c = create(store), r = record(store, c.id)
    assert.throws(() => record(store, c.id, { content: '' }), /字段无效/)
    assert.throws(() => record(store, c.id, { limitations: '' }), /字段无效/)
    assert.throws(() => feedback(store, r.id, { outcome: 'supports' }), /依据说明/)
    const e = feedback(store, r.id, { outcome: 'supports', reference: '合成观察：某记录显示该现象，未经核验' })
    assert.equal(e.identityAssurance, 'local_self_attribution'); assert.deepEqual(store.result('synthetic', r.id), r)
    const input = store.events('synthetic', c.id)[0]!.input
    for (const extra of [{ unknown: true }, { actor: '' }, { title: 'a'.repeat(161) }, { expectedRevision: -1 }, { note: '\u0000' }, { expectedReviewRevision: 'removed' }])
      assert.throws(() => parseInput({ ...input, ...extra }))
    assert.match(markdown(resultPack(r, store.events('synthetic', c.id))), /未自动核验/)
  } finally { store.close() }
})

test('unrelated databases are refused without changing their content or schema', () => {
  const database = join(root, 'unrelated.sqlite'), db = new DatabaseSync(database)
  db.exec("CREATE TABLE original(value TEXT); INSERT INTO original VALUES('preserve'); PRAGMA user_version=8;"); db.close()
  const bytes = readFileSync(database)
  assert.throws(() => new TacitStore(database), /独立 deepTacit/)
  assert.deepEqual(readFileSync(database), bytes)
  const { store, database: future } = fixture('future'); store.close()
  const next = new DatabaseSync(future); next.exec('PRAGMA user_version=3'); next.close()
  assert.throws(() => new TacitStore(future), /Unsupported/)
})

test('HTTP supports standalone workflow and refuses obsolete routes, invalid forms and stale downloads', async () => {
  const { store, database } = fixture('http'), server = await startServer(database, 'synthetic')
  try {
    const initial = await (await fetch(server.url)).text(), token = /name="token" value="([^"]+)"/.exec(initial)![1]!
    assert.ok(!initial.includes('需求审阅')); assert.ok(!initial.includes('候选'))
    const post = (path: string, input: Record<string, string>, headers: Record<string, string> = {}) => fetch(server.url + path,
      { method: 'POST', headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ token, ...input }), redirect: 'manual' })
    const input = { key: 'web-save', action: 'save', caseId: '', expectedRevision: '0', actor: '合成网页用户', note: 'synthetic', title: '<script>bad</script>', objective: '工作目标', scope: '合成范围' }
    assert.equal((await post('/cases/save', input, { origin: 'https://foreign.invalid' })).status, 400)
    assert.equal((await post('/cases/save', { ...input, token: 'invalid' })).status, 400)
    assert.equal((await post('/cases/save', { ...input, unknown: 'field' })).status, 400)
    assert.equal((await post('/cases/save', { ...input, note: 'x'.repeat(321_000) })).status, 400)
    const duplicate = new URLSearchParams({ token, ...input }); duplicate.append('actor', '重复登记人')
    assert.equal((await fetch(server.url + '/cases/save', { method: 'POST', headers: { origin: server.url,
      'content-type': 'application/x-www-form-urlencoded' }, body: duplicate, redirect: 'manual' })).status, 400)
    const invalidHost = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(server.url, { headers: { Host: 'foreign.invalid' } }, response => { response.resume(); resolve(response.statusCode) })
      request.on('error', reject); request.end()
    })
    assert.equal(invalidHost, 403)
    assert.equal(store.cases('synthetic').length, 0)
    assert.equal((await post('/cases/save', input)).status, 303)
    const c = store.cases('synthetic')[0]!
    const html = await (await fetch(server.url + '/?case=' + c.id)).text()
    assert.match(html, /&lt;script&gt;/); assert.ok(!html.includes('<script>bad</script>'))
    const resultInput = { key: 'web-result', action: 'result', caseId: c.id, expectedRevision: '1', actor: '合成网页用户', note: '登记结果', content: '人工工作结果', limitations: '尚未验证' }
    assert.equal((await post('/results/save', { ...resultInput, expectedRevision: '0' })).status, 409)
    assert.equal((await post('/results/save', resultInput)).status, 303)
    const r = store.results('synthetic', c.id)[0]!, pack = resultPack(r, store.events('synthetic', c.id))
    const download = '/result.json?' + new URLSearchParams({ result: r.id, pack: pack.id })
    assert.deepEqual(await (await fetch(server.url + download)).json(), pack)
    assert.equal((await post('/feedback/save', { key: 'web-feedback', action: 'feedback', resultId: r.id, actor: '合成网页用户', note: '试用', outcome: 'reported_used', reference: '' })).status, 303)
    assert.equal((await fetch(server.url + download)).status, 409)
    const updated = resultPack(r, store.events('synthetic', c.id))
    assert.equal(await (await fetch(server.url + '/result.md?' + new URLSearchParams({ result: r.id, pack: updated.id }))).text(), markdown(updated))
    for (const path of ['/materials', '/handoff', '/review.json', '/analysis.js']) assert.equal((await fetch(server.url + path)).status, 404)
    const foreign = await startServer(database, 'foreign')
    try { assert.equal((await fetch(foreign.url + download)).status, 400) } finally { await foreign.close() }
  } finally { await server.close(); store.close() }
})

test('production commands use the shared host and domain adapters exclude retired execution controllers', () => {
  const cli = readFileSync('src/tacit/cli.ts', 'utf8'), pilot = readFileSync('scripts/tacit-pilot.ts', 'utf8')
  assert.match(cli, /hostMain/)
  for (const entry of [cli, pilot]) assert.doesNotMatch(entry, /startServer|new Investigations|new AnalysisJobs|analyzeDeepSeek/)
  for (const name of readdirSync('src/tacit/domain').filter(n => n.endsWith('.ts'))) {
    const text = readFileSync(join('src/tacit/domain', name), 'utf8')
    assert.doesNotMatch(text, /from ['"][^'"]*(?:execution\/service|execution\/controller|\/server|\/jobs)\.ts['"]/, name)
    assert.doesNotMatch(text, /new Investigations|new AnalysisJobs|analyzeDeepSeek\(/, name)
  }
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.exports['./github-watch'], undefined)
  assert.equal(pkg.exports['./feishu-watch'], undefined)
  assert.match(readFileSync('src/index.ts', 'utf8'), /new TacitBindings\(/)
})
