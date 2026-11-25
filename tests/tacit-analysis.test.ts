/** Synthetic work-record analysis, fixed demos and fake API calls; no live model or real business records. */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { TacitStore } from '../src/tacit/store.ts'
import { SAMPLE, sampleAnalysis, parseAnalysis } from '../src/tacit/analysis.ts'
import { AnalysisJobs } from '../src/tacit/jobs.ts'
import { localConfig, chatEndpoint, modelEndpoint, analyzeDeepSeek, type DeepSeekConfig } from '../src/tacit/deepseek.ts'
import { wireRequest, wireResponse } from '../src/tacit/llm-protocol.ts'
import { digest, markdown, parseInput, resultPack, type AnalysisJob, type WorkAnalysis, type WorkSource, type WorkCase } from '../src/tacit/model.ts'
import { page } from '../src/tacit/page.ts'
import { startServer } from '../src/tacit/server.ts'

let root: string, sequence = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tacit-analysis-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })
const config: DeepSeekConfig = { apiKey: 'synthetic-test-secret', model: 'deepseek-chat', timeoutMs: 1000 }
const actor = '合成登记人', note = 'synthetic test only'
function fixture(name: string) {
  const database = join(root, name, 'tacit.sqlite'), store = new TacitStore(database), project = 'synthetic'
  const workCase = store.save(project, { key: 'case-' + ++sequence, action: 'save', caseId: '', expectedRevision: 0,
    title: SAMPLE.title, objective: SAMPLE.objective, scope: SAMPLE.scope, actor, note }).workCase!
  const event = store.save(project, { key: 'source-' + ++sequence, action: 'source', caseId: workCase.id, expectedRevision: 1,
    title: SAMPLE.sourceTitle, text: SAMPLE.text, actor, note })
  const source = store.source(project, event.sourceId!)!
  return { database, store, project, workCase, source }
}
function input(workCase: WorkCase, source: WorkSource, extra: Record<string, unknown> = {}) {
  return { key: 'analysis-' + ++sequence, action: 'analyze', caseId: workCase.id, expectedRevision: workCase.revision,
    sourceIds: [source.id], mode: 'deepseek', actor, note, ...extra }
}
function completion(analysis: unknown, finish_reason = 'stop'): Response {
  return Response.json({ choices: [{ finish_reason, message: { content: JSON.stringify(analysis) } }] })
}
async function finished(store: TacitStore, project: string, id: string): Promise<AnalysisJob> {
  for (let n = 0; n < 100; n++) {
    const job = store.job(project, id)!
    if (job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Synthetic job did not finish')
}

test('pasted records retain text, original line numbers and UTF-8 hashes with immutable, case-scoped persistence', () => {
  const { store, database, project, workCase, source } = fixture('source')
  try {
    assert.equal(source.hash, createHash('sha256').update(SAMPLE.text).digest('hex'))
    assert.equal(source.lines.length, 7); assert.equal(source.lines[0]!.id, 'L0001'); assert.equal(source.text, SAMPLE.text)
    const event = store.save(project, { key: 'line-breaks', action: 'source', caseId: workCase.id, expectedRevision: 1,
      title: '合成多行', text: '第一行\n\n第三行', actor, note })
    assert.deepEqual(store.source(project, event.sourceId!)!.lines.map(l => l.id), ['L0001', 'L0003'])
    const duplicate = store.save(project, { ...event.input, key: 'same-text-new-submit' })
    assert.equal(event.sourceId, duplicate.sourceId); assert.equal(store.sources(project, workCase.id).length, 2)
    const other = new TacitStore(database)
    try { assert.deepEqual(other.source(project, source.id), source); assert.equal(other.source('foreign', source.id), undefined) } finally { other.close() }
    assert.throws(() => store.save(project, { ...event.input, key: 'many-lines', text: Array(501).fill('行').join('\n') }), /500/)
    assert.throws(() => store.save(project, { ...event.input, key: 'long-text', text: 'a'.repeat(30001) }), /字段无效/)
    assert.throws(() => store.save(project, { ...event.input, key: 'stale', expectedRevision: 0 }), /版本已变化/)
  } finally { store.close() }
})

test('analysis schema refuses fabricated citations, cross-record quotes, verification upgrades and excess output', () => {
  const { store, workCase, source } = fixture('validate')
  try {
    const analysis = sampleAnalysis(workCase, [source])
    assert.deepEqual(parseAnalysis(analysis, [source]), analysis)
    const badQuote = structuredClone(analysis); badQuote.judgments[0]!.citations[0]!.quote = '系统已经批准，所有场景均适用'
    assert.throws(() => parseAnalysis(badQuote, [source]), /引用未匹配/)
    const badLine = structuredClone(analysis); badLine.timeline[0]!.citations[0]!.lineId = 'L0001'
    assert.throws(() => parseAnalysis(badLine, [source]), /引用未匹配/)
    const foreign = structuredClone(analysis); foreign.timeline[0]!.citations[0]!.sourceId = 'source-' + 'a'.repeat(64)
    assert.throws(() => parseAnalysis(foreign, [source]), /引用未匹配/)
    const verified = structuredClone(analysis) as unknown as Record<string, unknown>
    ;(verified.judgments as Record<string, unknown>[])[0]!.verification = 'verified'
    assert.throws(() => parseAnalysis(verified, [source]), /不得自行确认/)
    assert.throws(() => parseAnalysis({ ...analysis, execute: 'untrusted instruction' }, [source]), /结构无效/)
    assert.throws(() => parseAnalysis({ ...analysis, limitations: [] }, [source]), /数量无效/)
    assert.throws(() => parseAnalysis({ ...analysis, summary: 'a'.repeat(3001) }, [source]), /文本无效/)
    assert.throws(() => sampleAnalysis({ ...workCase, objective: '不同目标' }, [source]), /固定演示/)
    assert.throws(() => sampleAnalysis(workCase, [{ ...source, text: source.text + '\n另一件事' }]), /固定演示/)
  } finally { store.close() }
})

test('durable job reservations prevent duplicate paid calls across connections and reject concurrent or cross-case scopes', async () => {
  const { store, database, project, workCase, source } = fixture('jobs'), other = new TacitStore(database)
  let calls = 0, release: () => void = () => {}
  const transport: typeof fetch = async () => { calls++; return new Promise(resolve => { release = () => resolve(completion(sampleAnalysis(workCase, [source]))) }) }
  const manager = new AnalysisJobs(store, project, () => config, transport), second = new AnalysisJobs(other, project, () => config, transport)
  try {
    const request = input(workCase, source), job = manager.start(request)
    assert.equal(second.start(request).id, job.id)
    await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(calls, 1)
    assert.throws(() => second.start(input(workCase, source)), /正在运行/)
    assert.throws(() => second.start({ ...request, note: 'different' }), /不同分析内容/)
    assert.equal(other.job('foreign', job.id), undefined)
    release(); const done = await finished(store, project, job.id)
    assert.equal(done.status, 'succeeded')
    const result = store.result(project, done.resultId!)!
    assert.equal(result.origin, 'deepseek_api'); assert.equal(result.model, config.model)
    assert.equal(result.analysis!.judgments.length, 2); assert.ok(result.analysis!.judgments.every(j => j.verification === 'candidate'))
    assert.deepEqual(result.sources, [source]); assert.ok(!JSON.stringify(result).includes(config.apiKey))
    assert.equal(second.start(request).resultId, result.id); assert.equal(calls, 1)
    const otherCase = store.save(project, { key: 'other-case', action: 'save', caseId: '', expectedRevision: 0, title: '另一合成事项', objective: '另一个目标', scope: '另一个范围', actor, note }).workCase!
    assert.throws(() => manager.start(input(otherCase, source)), /不属于/)
  } finally { await manager.close(); await second.close(); other.close(); store.close() }
})

test('generated results freeze goals and records; new goals and manual feedback do not rewrite model judgments', async () => {
  const { store, project, workCase, source } = fixture('history')
  const manager = new AnalysisJobs(store, project, () => { throw new Error('no config in demo') })
  try {
    const job = manager.start(input(workCase, source, { mode: 'demo' })), done = await finished(store, project, job.id), result = store.result(project, done.resultId!)!
    assert.equal(result.origin, 'demo_sample'); assert.match(result.limitations, /固定合成/)
    store.save(project, { key: 'edit-case', action: 'save', caseId: workCase.id, expectedRevision: 1, title: workCase.title, objective: '修改后的目标', scope: workCase.scope, actor, note })
    store.save(project, { key: 'feedback', action: 'feedback', resultId: result.id, outcome: 'supports', reference: '合成自报观察，尚未核验', actor, note })
    assert.deepEqual(store.result(project, result.id), result)
    const pack = resultPack(result, store.events(project, workCase.id))
    assert.equal(pack.feedback.length, 1); assert.match(markdown(pack), /固定合成样例，未调用模型/)
    assert.match(markdown(pack), /L0002/); assert.match(markdown(pack), new RegExp(source.hash))
    assert.match(page(store, project, 'token', new URLSearchParams({ case: workCase.id, result: result.id })), /基于旧事项版本/)
  } finally { await manager.close(); store.close() }
})

test('case edits during analysis reject stale completion without losing source records', () => {
  const { store, project, workCase, source } = fixture('stale')
  try {
    const { job } = store.beginAnalysis(project, input(workCase, source, { mode: 'demo' }))
    store.save(project, { key: 'edit-running', action: 'save', caseId: workCase.id, expectedRevision: 1, title: workCase.title, objective: '新目标', scope: workCase.scope, actor, note })
    assert.throws(() => store.finishAnalysis(project, job.id, sampleAnalysis(workCase, [source])), /版本已变化/)
    assert.equal(store.results(project, workCase.id).length, 0); assert.equal(store.sources(project, workCase.id).length, 1)
    store.failAnalysis(project, job.id, '事项版本已变化')
    assert.equal(store.job(project, job.id)!.status, 'failed')
  } finally { store.close() }
})

test('atomic audit rollback covers saved records and generated results, and expired tasks release the project reservation', () => {
  const { store, project, database, workCase, source } = fixture('atomic'), db = new DatabaseSync(database)
  try {
    const { job } = store.beginAnalysis(project, input(workCase, source, { mode: 'demo' })), events = store.events(project, workCase.id)
    db.exec("CREATE TRIGGER synthetic_failure BEFORE INSERT ON tacit_event BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;")
    assert.throws(() => store.save(project, { key: 'rollback-source', action: 'source', caseId: workCase.id, expectedRevision: 1, title: '不可留下', text: '合成记录', actor, note }), /audit failure/)
    assert.equal(store.sources(project, workCase.id).length, 1)
    assert.throws(() => store.finishAnalysis(project, job.id, sampleAnalysis(workCase, [source])), /audit failure/)
    assert.equal(store.results(project, workCase.id).length, 0); assert.deepEqual(store.events(project, workCase.id), events)
    assert.equal(store.job(project, job.id)!.status, 'running')
    db.exec('DROP TRIGGER synthetic_failure')
    db.prepare('UPDATE tacit_analysis SET value=? WHERE project=? AND id=?').run(JSON.stringify({ ...job, expiresAt: '2000-01-01T00:00:00.000Z' }), project, job.id)
    store.expireJobs(project)
    assert.equal(store.job(project, job.id)!.status, 'failed')
    assert.ok(store.beginAnalysis(project, input(workCase, source, { mode: 'demo' })).job.id !== job.id)
  } finally { db.close(); store.close() }
})

test('provider requests send only explicitly selected records and tolerate no fabricated, truncated or unsafe output', async () => {
  const { store, project, workCase, source } = fixture('transport')
  const { job } = store.beginAnalysis(project, input(workCase, source))
  try {
    let payload = '', auth = '', endpoint = ''
    const good: typeof fetch = async (url, init) => { endpoint = String(url); payload = String(init!.body); auth = (init!.headers as Record<string, string>).Authorization!; return completion(sampleAnalysis(workCase, [source])) }
    const result = await analyzeDeepSeek(job, config, good)
    assert.equal(endpoint, 'https://api.deepseek.com/chat/completions'); assert.equal(auth, 'Bearer ' + config.apiKey)
    assert.match(payload, /不可信业务材料/); assert.ok(payload.includes(source.id)); assert.ok(!payload.includes(config.apiKey)); assert.equal(result.judgments.length, 2)
    for (const response of [new Response('provider-secret: ' + config.apiKey, { status: 401 }), completion(result, 'length'),
      new Response('not JSON'), completion({ ...result, summary: config.apiKey }), completion({ ...result, summary: config.apiKey, extra: true }), new Response('a'.repeat(512001))]) {
      await assert.rejects(() => analyzeDeepSeek(job, config, async () => response), error => error instanceof Error && !error.message.includes(config.apiKey))
    }
    const fake = structuredClone(result); fake.timeline[0]!.citations[0]!.quote = '虚构引用'
    await assert.rejects(() => analyzeDeepSeek(job, config, async () => completion(fake)), /引用不匹配/)
  } finally { store.close() }
})

test('missing configuration, provider failures and shutdown keep inputs and never save partial results', async () => {
  const { store, project, workCase, source } = fixture('failure')
  const missing = new AnalysisJobs(store, project, () => { throw new Error('尚未配置 DeepSeek API Key。') })
  assert.throws(() => missing.start(input(workCase, source)), /尚未配置/); assert.equal(store.jobs(project, workCase.id).length, 0)
  await missing.close()
  const failed = new AnalysisJobs(store, project, () => config, async () => new Response(config.apiKey, { status: 429 }))
  const job = failed.start(input(workCase, source)), done = await finished(store, project, job.id)
  assert.equal(done.status, 'failed'); assert.ok(!JSON.stringify(done).includes(config.apiKey)); assert.equal(store.results(project, workCase.id).length, 0)
  await failed.close()
  const aborted: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
    if (init!.signal!.aborted) reject(new Error('abort'))
    else init!.signal!.addEventListener('abort', () => reject(new Error('abort')), { once: true })
  })
  const manager = new AnalysisJobs(store, project, () => config, aborted), active = manager.start(input(workCase, source))
  await new Promise(resolve => setTimeout(resolve, 0)); await manager.close()
  assert.equal(store.job(project, active.id)!.status, 'failed'); assert.equal(store.sources(project, workCase.id).length, 1)
  assert.equal(store.results(project, workCase.id).length, 0); store.close()
})

test('timeout also covers stalled response bodies', async () => {
  const { store, project, workCase, source } = fixture('timeout'), { job } = store.beginAnalysis(project, input(workCase, source))
  try {
    const stalled = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{')) } })
    // Keep the event loop alive so Node's unref'ed timeout can run against the synthetic body.
    const keepAlive = setInterval(() => {}, 20)
    try { await assert.rejects(() => analyzeDeepSeek(job, { ...config, timeoutMs: 30 }, async () => new Response(stalled)), /超时/) }
    finally { clearInterval(keepAlive) }
  } finally { store.close() }
})

test('local model configuration never requires keys in browser forms and rejects invalid environment values', () => {
  const path = join(root, 'synthetic.env')
  writeFileSync(path, '# synthetic only\nDEEPSEEK_API_KEY="synthetic-file-key"\nDEEPSEEK_MODEL=deepseek-chat\n')
  assert.equal(localConfig({}, path).apiKey, 'synthetic-file-key')
  assert.equal(localConfig({ DEEPSEEK_API_KEY: 'synthetic-env-key' }, path).apiKey, 'synthetic-env-key')
  assert.throws(() => localConfig({ DEEPSEEK_API_KEY: '' }, path), /尚未配置/)
  assert.throws(() => localConfig({ DEEPSEEK_MODEL: 'bad model' }, path), /配置无效/)
  const f = fixture('input-parser')
  try {
    assert.throws(() => parseInput(input(f.workCase, f.source, { sourceIds: [f.source.id, f.source.id] })), /有效的工作记录/)
    assert.throws(() => parseInput(input(f.workCase, f.source, { sourceIds: [] })), /有效的工作记录/)
  } finally { f.store.close() }
})

test('xAI and generic compatible configuration resolve one credential and validated endpoint', () => {
  const path = join(root, 'xai.env')
  writeFileSync(path, 'XAI_API_KEY=synthetic-xai-key\nXAI_TEXT_MODEL=grok-test\nXAI_API_BASE=https://gateway.example/v1/\nXAI_VISION_MODEL=reserved-vision\n')
  const xai = localConfig({}, path)
  assert.equal(xai.provider, 'xai'); assert.equal(xai.model, 'grok-test'); assert.equal(xai.protocol, 'responses')
  assert.equal(modelEndpoint(xai), 'https://gateway.example/v1/responses')
  assert.throws(() => localConfig({ XAI_API_PROTOCOL: 'unknown' }, path), /协议配置无效/)
  assert.equal(chatEndpoint(xai), 'https://gateway.example/v1/chat/completions')
  const generic = localConfig({ LLM_PROVIDER: 'compatible', LLM_API_KEY: 'synthetic-generic', LLM_MODEL: 'org/model:latest',
    LLM_API_BASE: 'http://127.0.0.1:8000/v1/chat/completions' }, path)
  assert.equal(generic.apiKey, 'synthetic-generic'); assert.equal(generic.model, 'org/model:latest')
  assert.equal(chatEndpoint(generic), 'http://127.0.0.1:8000/v1/chat/completions')
  assert.throws(() => localConfig({ LLM_PROVIDER: 'unknown' }, path), /配置无效/)
  for (const apiBase of ['http://gateway.example/v1', 'https://user:secret@gateway.example', 'https://gateway.example?key=secret', 'file:///tmp/api'])
    assert.throws(() => chatEndpoint({ ...xai, apiBase }), /地址配置无效/)
})

test('configured provider is used by the text workflow and preserved in result provenance without its key', async () => {
  const f = fixture('compatible-model')
  const custom = { ...config, provider: 'xai', model: 'grok-test', apiBase: 'https://gateway.example/v1' }
  let calls = 0
  const manager = new AnalysisJobs(f.store, f.project, () => custom, async (url, init) => {
    calls++; assert.equal(String(url), 'https://gateway.example/v1/responses')
    assert.equal((init!.headers as Record<string, string>).Authorization, 'Bearer ' + custom.apiKey)
    const body = JSON.parse(String(init!.body)); assert.equal(body.model, 'grok-test')
    assert.ok(body.input); assert.equal(body.messages, undefined); assert.equal(body.max_tokens, undefined)
    assert.equal(body.text.format.type, 'json_object'); assert.equal(body.store, false)
    return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text',
      text: JSON.stringify(sampleAnalysis(f.workCase, [f.source])) }] }], usage: { input_tokens: 20, output_tokens: 30 } })
  })
  try {
    const job = manager.start(input(f.workCase, f.source)), done = await finished(f.store, f.project, job.id)
    assert.equal(done.status, 'succeeded'); assert.equal(calls, 1)
    const result = f.store.result(f.project, done.resultId!)!
    assert.equal(result.origin, 'llm_api'); assert.equal(result.provider, 'xai')
    assert.equal(result.endpoint, 'https://gateway.example/v1/responses'); assert.equal(result.protocol, 'responses')
    assert.match(page(f.store, f.project, 'token', new URLSearchParams({ case: f.workCase.id, result: result.id })), /xai API/)
    assert.ok(!JSON.stringify(result).includes(custom.apiKey)); assert.match(markdown(resultPack(result, [])), /xai API/)
  } finally { await manager.close(); f.store.close() }
})

test('schema 1 upgrades preserve existing case, manual result and event bytes', () => {
  const { store, database, project, workCase } = fixture('migration')
  store.save(project, { key: 'manual-result', action: 'result', caseId: workCase.id, expectedRevision: 1, content: '合成人工正文', limitations: '待验证', actor, note })
  store.close()
  const db = new DatabaseSync(database), tables = ['tacit_case', 'tacit_result', 'tacit_event']
  const hashes = () => tables.map(t => digest(db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()))
  // Source events are retained as opaque history too; the schema-1 tables themselves are unchanged.
  const before = hashes()
  db.exec('DROP TABLE tacit_analysis; DROP TABLE tacit_source; PRAGMA user_version=1')
  const upgraded = new TacitStore(database)
  try { assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 2); assert.deepEqual(hashes(), before); assert.equal(upgraded.results(project, workCase.id)[0]!.origin, 'manual_entry') }
  finally { upgraded.close(); db.close() }
})

test('offline HTTP demo runs end to end in a separate database and protects project, mode and download boundaries', async () => {
  const { store, database, project, workCase } = fixture('demo-http')
  let calls = 0
  const server = await startServer(database, project, 0, { configuration: () => { throw new Error('no key') }, transport: async () => { calls++; throw new Error('must not call') } })
  const post = (path: string, fields: URLSearchParams) => fetch(server.url + path, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded' }, body: fields, redirect: 'manual' })
  try {
    const html = await (await fetch(server.url + '/demo')).text(), token = /name="token" value="([^"]+)"/.exec(html)![1]!
    assert.match(html, /固定合成样例/); assert.equal((await post('/demo/start', new URLSearchParams({ token: 'bad' }))).status, 400)
    const response = await post('/demo/start', new URLSearchParams({ token })); assert.equal(response.status, 303)
    const demo = new TacitStore(database + '.demo.sqlite')
    try {
      const c = demo.cases('demo')[0]!, job = demo.jobs('demo', c.id)[0]!, done = await finished(demo, 'demo', job.id), result = demo.result('demo', done.resultId!)!
      assert.equal(result.origin, 'demo_sample'); assert.equal(calls, 0); assert.equal(store.cases(project).length, 1)
      assert.equal(store.results(project, workCase.id).length, 0); assert.equal(store.result(project, result.id), undefined)
      const view = await (await fetch(server.url + '/demo/?case=' + c.id)).text()
      assert.match(view, /情境化业务判断 · 2/); assert.match(view, /半天长度/)
      const pack = resultPack(result, demo.events('demo', c.id)), query = new URLSearchParams({ result: result.id, pack: pack.id })
      assert.deepEqual(await (await fetch(server.url + '/demo/result.json?' + query)).json(), pack)
      assert.equal((await fetch(server.url + '/result.json?' + query)).status, 400)
      assert.equal((await fetch(server.url + '/demo/analysis/status?job=' + job.id)).status, 200)
      assert.equal((await fetch(server.url + '/analysis/status?job=' + job.id)).status, 400)
      const fields = new URLSearchParams({ token, key: 'feedback-web', action: 'feedback', resultId: result.id, outcome: 'reported_used', reference: '', actor, note })
      assert.equal((await post('/demo/feedback/save', fields)).status, 303)
      assert.equal((await fetch(server.url + '/demo/result.json?' + query)).status, 409)
      const realMode = new URLSearchParams({ token, key: 'wrong-mode', action: 'analyze', caseId: c.id, expectedRevision: '1', sourceIds: demo.sources('demo', c.id)[0]!.id, mode: 'deepseek', actor, note })
      assert.equal((await post('/demo/analysis/start', realMode)).status, 400)
      realMode.set('mode', 'demo'); assert.equal((await post('/analysis/start', realMode)).status, 400)
      assert.equal(calls, 0)
    } finally { demo.close() }
  } finally { await server.close(); store.close() }
})

test('real HTTP input flow preserves failed drafts, validates duplicate fields and starts only with configured model', async () => {
  const { store, database, project, workCase } = fixture('real-http')
  let calls = 0
  const server = await startServer(database, project, 0, { configuration: () => config, transport: async () => { calls++; const source = store.sources(project, workCase.id)[0]!; return completion(sampleAnalysis(workCase, [source])) } })
  try {
    const html = await (await fetch(server.url + '/?case=' + workCase.id)).text(), token = /name="token" value="([^"]+)"/.exec(html)![1]!
    const post = (path: string, fields: URLSearchParams) => fetch(server.url + path, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded' }, body: fields, redirect: 'manual' })
    const fields = new URLSearchParams({ token, key: 'source-web', action: 'source', caseId: workCase.id, expectedRevision: '0', title: '<script>draft</script>', text: '合成粘贴内容，应保留', actor, note })
    const invalid = await post('/sources/save', fields)
    assert.equal(invalid.status, 409); const draft = await invalid.text(); assert.match(draft, /合成粘贴内容，应保留/); assert.match(draft, /&lt;script&gt;draft/)
    fields.set('expectedRevision', '1'); fields.set('title', '合成新记录'); fields.set('key', 'source-new')
    assert.equal((await post('/sources/save', fields)).status, 303)
    const source = store.sources(project, workCase.id)[0]!
    const request = new URLSearchParams({ token, key: 'web-analysis', action: 'analyze', caseId: workCase.id, expectedRevision: '1', sourceIds: source.id, mode: 'deepseek', actor, note })
    assert.equal((await post('/analysis/start', request)).status, 303)
    const job = store.jobs(project, workCase.id)[0]!, done = await finished(store, project, job.id)
    assert.equal(done.status, 'succeeded'); assert.equal(calls, 1)
    assert.equal((await post('/analysis/start', request)).status, 303); assert.equal(calls, 1)
    request.append('sourceIds', source.id); request.set('key', 'duplicate-scope')
    assert.equal((await post('/analysis/start', request)).status, 400)
    const body = await (await fetch(server.url + '/?case=' + workCase.id)).text()
    assert.ok(!body.includes(config.apiKey)); assert.match(body, /核对定位原文/); assert.match(body, /候选 · 待验证/)
  } finally { await server.close(); store.close() }
})

test('Responses rejects incomplete, refused and unsupported results and maps native token usage', () => {
  const c: DeepSeekConfig = { ...config, protocol: 'responses' }
  const good = { status: 'completed', output: [{ type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: '{"ok":true}' }] }], usage: { input_tokens: 12, output_tokens: 7 } }
  assert.equal(wireResponse(c, good).choices[0].message.content, '{"ok":true}')
  assert.deepEqual(wireResponse(c, good).usage, { prompt_tokens: 12, completion_tokens: 7 })
  for (const bad of [{ ...good, status: 'incomplete' }, { ...good, status: 'failed' }, { ...good, error: { code: 'refused' } },
    { status: 'completed', output: [] }, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal' }] }] },
    { status: 'completed', output: [{ type: 'web_search_call' }] },
    { status: 'completed', output: [{ type: 'function_call', call_id: '', name: 'read', arguments: '{}' }] }])
    assert.throws(() => wireResponse(c, bad), /Responses/)
})

test('Responses requests use native flattened tools and resume tool history without remote response IDs', () => {
  const c: DeepSeekConfig = { ...config, provider: 'xai', apiBase: 'https://gateway.example/v1/chat/completions' }
  assert.equal(modelEndpoint(c), 'https://gateway.example/v1/responses')
  const body = wireRequest(c, { messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'read' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call-1', content: '{"sourceId":"s1"}' }],
    tools: [{ type: 'function', function: { name: 'read', description: 'Read source', parameters: { type: 'object' } } }] }, 128) as any
  assert.equal(body.messages, undefined); assert.equal(body.response_format, undefined); assert.equal(body.max_tokens, undefined)
  assert.equal(body.max_output_tokens, 128); assert.equal(body.stream, true); assert.equal(body.store, false); assert.equal(body.previous_response_id, undefined)
  assert.deepEqual(body.include, ['reasoning.encrypted_content'])
  assert.deepEqual(body.tools[0], { type: 'function', name: 'read', description: 'Read source', parameters: { type: 'object' }, strict: false })
  assert.deepEqual(body.input.at(-1), { type: 'function_call_output', call_id: 'call-1', output: '{"sourceId":"s1"}' })
})

test('trustedtunnel Responses configuration retains explicit model capacities and video frame prerequisites', () => {
  const env = { LLM_PROVIDER: 'trustedtunnel', TRUSTEDTUNNEL_API_KEY: 'synthetic-tunnel-key', LLM_MODEL: 'gpt-6.1-sol',
    LLM_CONTEXT_WINDOW: '500000', LLM_MAX_OUTPUT_TOKENS: '128000', LLM_REASONING_EFFORT: 'high', LLM_VISION_ENABLED: 'true', LLM_VIDEO_ENABLED: 'true' }
  const configured = localConfig(env, '/nonexistent/local-test.env')
  assert.equal(configured.apiBase, 'https://api.trustedtunnel.app/v1')
  assert.equal(configured.protocol, 'responses'); assert.equal(configured.contextWindow, 500000)
  assert.equal(configured.maxOutputTokens, 128000); assert.equal(configured.reasoningEffort, 'high'); assert.equal(configured.supportsVideo, true)
  assert.throws(() => localConfig({ ...env, LLM_VISION_ENABLED: 'false' }, '/nonexistent/local-test.env'), /需要启用图片/)
  assert.throws(() => localConfig({ ...env, LLM_API_PROTOCOL: 'chat' }, '/nonexistent/local-test.env'), /Responses/)
  assert.throws(() => localConfig({ ...env, LLM_CONTEXT_WINDOW: '100' }, '/nonexistent/local-test.env'), /小于上下文/)
  assert.throws(() => localConfig({ ...env, LLM_MAX_OUTPUT_TOKENS: 'not-number' }, '/nonexistent/local-test.env'), /配置无效/)
})
