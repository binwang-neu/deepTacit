import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MASK, safeText, safeRegions, outbound } from '../src/tacit/data-policy.ts'
import { providerDiagnostic, prepareModelBody } from '../src/tacit/provider-transport.ts'
import { DeepSeekPort, validateOutput, validateInvocation } from '../src/tacit/execution/model.ts'
import { materialBundles, retrieveContext } from '../src/tacit/execution/context.ts'
import { currentKnowledge, reviewTarget } from '../src/tacit/execution/knowledge.ts'
import { evaluateRun, type SemanticReview } from '../src/tacit/execution/evaluate.ts'
import { ExecutionRepository } from '../src/tacit/execution/repository.ts'
import { Investigations } from '../src/tacit/execution/service.ts'
import { TacitStore } from '../src/tacit/store.ts'
import { digest } from '../src/tacit/model.ts'
import { startServer } from '../src/tacit/server.ts'
import type { Output, Run, Review, KnowledgeRevision } from '../src/tacit/execution/types.ts'

const root = mkdtempSync(join(tmpdir(), 'tacit-optimization-'))
after(() => rmSync(root, { recursive: true, force: true }))
const signal = () => new AbortController().signal
function output(run: Run): Output {
  const source = run.sources.find(s => !s.historical && s.regions.length)!, region = source.regions[0]!
  const citations = [{ sourceId: source.id, regionId: region.id, quote: region.text }]
  return { matters: [{ key: 'matter', title: '报告事项', understanding: '候选', state: 'open', citations }],
    knowledge: [{ key: 'rule', title: '参验人员选择', statement: region.text, kind: 'requirement',
      scope: { process: '合成生产', product: '产品A', stage: '验收', batch: '', sopVersion: 'V1', node: 'S-0077' },
      citations, counterEvidence: [], uncertainty: '待业务核验', relation: 'new', relatedKey: '', verification: 'candidate' }],
    artifacts: [{ key: 'report', title: '报告草案', kind: 'report_draft', content: '参验者选择规则待核定。', findingKeys: ['rule'], citations, status: 'draft', execution: 'not_run' }],
    questions: [{ key: 'template', question: '正式范本在哪里？', reason: '材料缺失', findingKeys: ['rule'], citations: [] }], limitations: ['合成测试'] }
}
function fixture(name: string, complete?: (run: Run, request: import('../src/tacit/execution/model.ts').ModelRequest) => Promise<unknown>) {
  const state = join(root, name), input = join(state, 'input'); mkdirSync(input, { recursive: true })
  writeFileSync(join(input, 'chat.txt'), 'S-0077 起草报告时选择参验人员，尚未复测。\n实施方：已改。')
  const store = new TacitStore(join(state, 'tacit.sqlite')), project = 'synthetic'
  const workCase = store.save(project, { action: 'save', key: 'case', caseId: '', expectedRevision: 0, title: '合成',
    objective: '恢复合成生产业务', scope: '产品A，生产流程', actor: '测试', note: '合成' }).workCase!
  const service = new Investigations(store, project, { state: join(state, 'execution'), inputRoot: input,
    modelFactory: run => ({ complete: request => complete ? complete(run, request) : Promise.resolve(output(run)) }) })
  return { state, input, store, project, service, request: { key: name, caseId: workCase.id, expectedRevision: 1, directory: input, mode: 'model', runtime: 'bounded' },
    close: async () => { await service.close(); store.close() } }
}
test('outbound inspection covers unlabeled/multiline credentials and nested tool JSON while retaining locators', () => {
  const credential = 'example007!Pass', bare = 'example12345'
  assert.equal(safeText(credential), MASK); assert.equal(safeText(bare), MASK)
  const regions = safeRegions([{ id: 'L1', text: '账号：' }, { id: 'L2', text: 'exampleuser' }, { id: 'L3', text: '报告需要签字' }])
  assert.equal(regions[1]!.text, MASK); assert.equal(regions[2]!.text, '报告需要签字')
  const input = { input: [{ content: JSON.stringify({ regions: [{ id: 'L1', text: '密码：' }, { id: 'L2', text: 'exampleonlyletters' }], quote: credential }) }] }
  const safe = outbound(input)
  assert.ok(!JSON.stringify(safe.value).includes(credential)); assert.ok(!JSON.stringify(safe.value).includes('exampleonlyletters'))
  assert.ok(safe.events.length); assert.ok(!JSON.stringify(safe.events).includes(credential))
  assert.equal(safeText('S-0077'), 'S-0077'); assert.equal(safeText('a'.repeat(64)), 'a'.repeat(64))
  const body = prepareModelBody({ messages: [{ content: '含有当前密钥 synthetic-key-for-test' }] }, 'synthetic-key-for-test')
  assert.ok(!body.text.includes('synthetic-key-for-test')); assert.equal(body.events.length, 1)
  const protocol = { model: 'grok-4.5', input: [{ type: 'function_call_output', call_id: 'call_synthetic_001', output: JSON.stringify({ text: credential }) }] }
  const guarded = outbound(protocol).value
  assert.equal(guarded.model, protocol.model); assert.equal(guarded.input[0]!.call_id, protocol.input[0]!.call_id)
  assert.ok(!JSON.stringify(guarded).includes(credential))
})
test('paired Markdown headings retain business row references without exempting credentials', () => {
  const business = '**IP-R14五维差异总记录：** 条件与实际执行分别记录。\n\n**IP-R14验收应用：**\n原行仍待核对。'
  assert.equal(safeText(business), business)
  for (const value of ['**example007!Pass**', '**example12345**', '**api_key: private-value**', '**example007!Pass 业务记录**', '**IP-R14']) {
    assert.ok(safeText(value).includes(MASK), value)
  }
  const guarded = outbound({ content: business }, ['IP-R14'])
  assert.ok(!guarded.value.content.includes('IP-R14'))
  assert.ok(guarded.events.length)
})
test('outbound preserves versioned domain schema contracts in definitions and tool history without exempting credentials', () => {
  const graphSchema = 'deeptacit.work-graph-proposal.v1', traceSchema = 'deeptacit.work-trace.v1'
  const payload = { tools: [{ parameters: { properties: { schema: { const: graphSchema }, trace: { enum: [traceSchema] } } } }],
    input: [{ arguments: JSON.stringify({ output: { workGraph: { schema: graphSchema, traces: [{ schema: traceSchema }] } } }) }],
    schema: 'example007!Pass', const: 'example007!Pass', enum: ['example007!Pass'] }
  const safe = prepareModelBody(payload, 'synthetic-key-for-test')
  const result = JSON.parse(safe.text)
  assert.equal(result.tools[0].parameters.properties.schema.const, graphSchema)
  assert.equal(result.tools[0].parameters.properties.trace.enum[0], traceSchema)
  assert.equal(JSON.parse(result.input[0].arguments).output.workGraph.schema, graphSchema)
  assert.equal(JSON.parse(result.input[0].arguments).output.workGraph.traces[0].schema, traceSchema)
  assert.ok(!safe.text.includes('example007!Pass'))
  assert.throws(() => prepareModelBody({ schema: graphSchema }, graphSchema), /敏感信息/)
})
test('safe provider diagnostics distinguish explicit quota, rate limit and unknown 429 without retaining messages', async () => {
  for (const [code, category] of [['insufficient_quota', 'quota'], ['rate_limit_exceeded', 'rate_limit'], ['unrecognized', 'unknown']]) {
    const d = await providerDiagnostic(new Response(JSON.stringify({ error: { code, message: 'secret-message-do-not-store' } }),
      { status: 429, headers: { 'x-request-id': 'req_safe_123', 'retry-after': '12' } }), signal(), 'synthetic-key')
    assert.equal(d.category, category); assert.equal(d.retryAfterSeconds, 12); assert.equal(d.requestId, 'req_safe_123')
    assert.ok(!JSON.stringify(d).includes('secret-message'))
  }
  const d = await providerDiagnostic(new Response('not JSON', { status: 429 }), signal(), 'synthetic-key')
  assert.equal(d.category, 'unknown')
})
test('URL syntax does not trigger opaque credential masking while actual URL credential values remain hidden', () => {
  const url = 'https://example.feishu.cn/sheets/Alpha?name=%E6%8A%A5%E5%91%8A&sheet=Ab12#A1'
  assert.equal(safeText('材料：' + url + '，请核对'), '材料：' + url + '，请核对')
  for (const value of ['example007!Pass', 'example007%21Pass']) {
    const safe = safeText('https://example.org/doc?q=' + value)
    assert.ok(!safe.includes(value)); assert.match(safe, /已遮蔽/)
  }
  assert.ok(!safeText('https://example.org/doc?token=synthetic-private-value').includes('synthetic-private-value'))
  assert.ok(!safeText('https://username:example007!Pass@example.org/doc').includes('example007'))
  assert.equal(safeText('任意文本 example007!Pass'), '任意文本 ' + MASK)
})
test('credential checks apply at the actual paid port, persist only audit paths and safe diagnostic codes', async () => {
  const f = fixture('paid-guard')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    let wire = ''
    const port = new DeepSeekPort(run, () => f.service.repository.save(run), () => ({ apiKey: 'synthetic-key', model: 'grok-4.5', provider: 'xai', timeoutMs: 1000 }),
      async (_url, init) => { wire = String(init?.body); return new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'unsafe-diagnostic' } }), { status: 429 }) })
    await assert.rejects(() => port.complete({ id: 'guard', instructions: '输出JSON', payload: { text: '无标签\nexample007!Pass' }, signal: signal() }), /429/)
    assert.ok(!wire.includes('example007!Pass')); assert.equal(run.calls[0]!.diagnostic!.category, 'quota')
    assert.ok(run.calls[0]!.policy!.events.length); assert.equal(run.calls[0]!.status, 'failed')
    assert.ok(!JSON.stringify(run).includes('unsafe-diagnostic'))
  } finally { await f.close() }
})
test('matter bundles join shared anchors across files and contextual retrieval retains speaker/time and adjacent evidence', async () => {
  const f = fixture('context')
  try {
    writeFileSync(join(f.input, 'later.txt'), 'S-0077 更正：在起草时选择实际人员。')
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    run.sources[0]!.regions[0]!.speaker = '业务专家'; run.sources[0]!.regions[0]!.businessTime = '2026-10-20'
    const bundle = materialBundles(run.sources).find(b => b.anchor === 'anchor:S-0077')!
    assert.equal(new Set(bundle.regions.map(r => r.sourceId)).size, 2)
    const context = retrieveContext(run, '参验人员', [{ sourceId: run.sources[0]!.id, regionId: run.sources[0]!.regions[0]!.id, quote: 'S-0077' }])
    assert.ok(context.some(r => r.speaker === '业务专家' && r.businessTime === '2026-10-20'))
    assert.ok(context.some(r => r.text.includes('实施方')))
  } finally { await f.close() }
})
test('analysis-generated investigation requests execute with persisted checkpoints and bounded deduplication', async () => {
  let investigations = 0
  const f = fixture('loop', async (run, request) => {
    const result = output(run)
    if (request.id.startsWith('analyze:') || request.id.startsWith('investigation-')) result.investigationRequests = [{
      key: 'check-participant', query: '起草 参验人员', purpose: '核对实施自报与原始要求', citations: result.knowledge[0]!.citations }]
    if (request.id.startsWith('investigation-')) investigations++
    return result
  })
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    assert.equal(run.status, 'completed'); assert.equal(investigations, 1)
    assert.equal(run.investigationTasks!.length, 1); assert.equal(run.investigationTasks![0]!.status, 'completed')
    assert.ok(run.investigationTasks![0]!.context!.some(r => r.text.includes('实施方')))
    assert.equal(run.stages.reinvestigate!.done, true)
  } finally { await f.close() }
})
test('unproven investigation links become explicit gaps without a network call', async () => {
  const f = fixture('unproven-link', async (run, request) => {
    const result = output(run)
    if (request.id.startsWith('analyze:')) result.investigationRequests = [{ key: 'link', query: '补充报告', purpose: '查阅范本',
      citations: result.knowledge[0]!.citations, url: 'https://unrelated.feishu.cn/wiki/not-in-record' }]
    return result
  })
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    assert.equal(run.status, 'partial'); assert.equal(run.investigationTasks![0]!.status, 'gap'); assert.equal(run.reads.filter(r => r.url).length, 0)
    assert.ok(f.service.gaps(run).some(g => g.includes('未绑定')))
  } finally { await f.close() }
})
test('unchanged knowledge retains its version and local review; a correction invalidates dependent artifact review', async () => {
  const f = fixture('knowledge')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const first = f.service.repository.get(f.project, started.id)!, k = first.knowledge![0]!
    f.service.repository.review(f.project, first.id, { targetId: k.id, expectedDigest: digest(k), decision: 'confirm', actor: '本地专家', reason: '合成核读', evidenceIds: [first.evidence![0]!.id] })
    const unchanged = f.service.start({ ...f.request, key: 'unchanged', parentRunId: first.id }); await f.service.idle()
    const second = f.service.repository.get(f.project, unchanged.id)!
    assert.equal(second.knowledge![0]!.id, k.id)
    assert.equal(currentKnowledge(second, f.service.repository.lineageReviews(f.project, second.id)).knowledge[0]!.status, 'confirmed_local')
    const artifactBefore = reviewTarget(second, 'report')
    f.service.repository.review(f.project, second.id, { targetId: 'report', expectedDigest: digest(artifactBefore), decision: 'confirm', actor: '本地专家', reason: '草案核读', evidenceIds: [second.evidence![0]!.id] })
    writeFileSync(join(f.input, 'chat.txt'), 'S-0077 更正：起草时选择实际参验者，原规则待复核。')
    const corrected = f.service.start({ ...f.request, key: 'corrected', parentRunId: second.id }); await f.service.idle()
    const third = f.service.repository.get(f.project, corrected.id)!
    assert.equal(third.knowledge![0]!.revision, 2)
    assert.ok(third.diff!.affectedArtifacts.includes('report')); assert.ok(third.diff!.affectedQuestions.includes('template'))
    assert.notEqual(digest(reviewTarget(third, 'report')), digest(artifactBefore))
    assert.notEqual(currentKnowledge(third, f.service.repository.lineageReviews(f.project, third.id)).knowledge[0]!.status, 'confirmed_local')
    assert.equal(f.service.repository.get(f.project, first.id)!.knowledge![0]!.id, k.id)
  } finally { await f.close() }
})
test('retained conclusions pointing at superseded files require revalidation and impact unchanged descendants', async () => {
  const f = fixture('stale-evidence')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, source = run.sources[0]!
    source.supersededBy = ['new-material']
    const view = currentKnowledge(run, [])
    assert.equal(view.knowledge[0]!.status, 'needs_revalidation'); assert.equal(view.artifacts[0]!.status, 'needs_recheck')
    assert.equal(view.questions[0]!.status, 'needs_recheck'); assert.ok(view.dependencies.some(d => d.to === 'artifact:report'))
    const child = { ...source, id: 'derived-image', paths: [], parents: [{ sourceId: source.id, locator: source.regions[0]!.id }], supersededBy: undefined }
    run.sources.push(child)
    run.knowledge![0]!.citations = run.knowledge![0]!.citations.map(c => ({ ...c, sourceId: child.id }))
    const derived = currentKnowledge(run, [])
    assert.equal(derived.knowledge[0]!.status, 'needs_revalidation')
    assert.ok(derived.dependencies.some(d => d.from === 'material:' + source.id && d.to === 'material:' + child.id))
  } finally { await f.close() }
})
test('business evaluations bind run, output, baseline and evidence and never pass on lexical coverage alone', async () => {
  const f = fixture('evaluation')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    run.calls.push({ id: 'synthetic-provider-record', at: run.at, kind: 'structured-llm', status: 'succeeded', transport: 'provider_network' })
    const baseline = { status: 'business_reviewed' as const, reviewedBy: '本地专家', assertions: [{ id: 'rule', description: '逐条语义核读', terms: ['起草'] }] }
    const evaluation = evaluateRun(run, baseline)
    assert.equal(evaluation.verdict, 'awaiting_semantic_review')
    const review: SemanticReview = { runId: run.id, outputDigest: evaluation.outputDigest, baselineDigest: evaluation.baselineDigest,
      assertionId: 'rule', verdict: 'pass', actor: '本地专家', reason: '合成证据核读', evidenceIds: [run.evidence![0]!.id], at: run.at }
    assert.equal(evaluateRun(run, baseline, [review]).verdict, 'business_review_passed')
    assert.equal(evaluateRun(run, baseline, [{ ...review, verdict: 'fail' }]).verdict, 'semantic_review_failed')
    assert.throws(() => evaluateRun(run, baseline, [{ ...review, outputDigest: 'stale' }]), /未绑定/)
    assert.throws(() => evaluateRun(run, baseline, [{ ...review, evidenceIds: [] }]), /未绑定/)
    assert.equal(evaluateRun({ ...run, calls: [] }, baseline, [review]).verdict, 'not_run_with_real_model')
    f.service.repository.evaluate(f.project, run.id, baseline, review)
    assert.equal(f.service.repository.evaluations(f.project, run.id).length, 1)
  } finally { await f.close() }
})
test('SQLite v1 migration partitions state atomically without changing sources, outputs or reviews', async () => {
  const f = fixture('migration')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    const path = join(root, 'old-execution.sqlite'), db = new DatabaseSync(path)
    db.exec('CREATE TABLE execution_run(project TEXT,id TEXT,case_id TEXT,request_key TEXT,value TEXT,PRIMARY KEY(project,id),UNIQUE(project,request_key)); PRAGMA application_id=1146378289; PRAGMA user_version=1;')
    db.prepare('INSERT INTO execution_run VALUES(?,?,?,?,?)').run(run.project, run.id, run.caseId, run.key, JSON.stringify(run)); db.close()
    const repo = new ExecutionRepository(path)
    assert.deepEqual(repo.get(f.project, run.id), run)
    repo.save(run); repo.close()
    const inspect = new DatabaseSync(path)
    assert.equal(inspect.prepare('PRAGMA user_version').get()!.user_version, 2)
    const core = JSON.parse(String(inspect.prepare('SELECT value FROM execution_run').get()!.value))
    assert.equal(core.sources, undefined); assert.equal(core.calls, undefined)
    assert.ok(Number(inspect.prepare('SELECT count(*) n FROM execution_component').get()!.n) > 5)
    inspect.close()
    const reopened = new ExecutionRepository(path); assert.deepEqual(reopened.get(f.project, run.id), run); reopened.close()
  } finally { await f.close() }
})
test('current projection never silently treats an unconfirmed replacement or conflicting claim as settled', async () => {
  const f = fixture('conflicts')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, old = run.knowledge![0]!
    const replacement: KnowledgeRevision = { ...old, id: 'replacement-id', key: 'replacement', relation: 'replaces' as const, relatedKey: old.key }
    run.knowledge!.push(replacement)
    assert.notEqual(currentKnowledge(run, []).knowledge[0]!.status, 'superseded')
    const review: Review = { id: 'review', targetId: replacement.id, expectedDigest: digest(replacement), actor: '人', at: run.at,
      decision: 'confirm', reason: '核读替代关系', evidenceIds: [run.evidence![0]!.id], identityAssurance: 'local_self_attribution' }
    assert.equal(currentKnowledge(run, [review]).knowledge[0]!.status, 'superseded')
    replacement.relation = 'contradicts'
    assert.equal(currentKnowledge(run, []).knowledge[0]!.status, 'conflicted')
  } finally { await f.close() }
})
test('evaluation HTTP action validates CSRF, pinned result and safe review persistence', async () => {
  const f = fixture('evaluation-http')
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    await f.service.close()
    server = await startServer(join(f.state, 'tacit.sqlite'), f.project, 0, { execution: { inputRoot: f.input, state: join(f.state, 'execution') } })
    const page = await (await fetch(server.url + '/investigation?run=' + run.id)).text()
    const token = /name="token" value="([^"]+)"/.exec(page)![1]!
    assert.match(page, /业务语义评测/); assert.match(page, /当前知识与依赖/)
    const evaluation = await (await fetch(server.url + '/investigation/evaluation.json?run=' + run.id)).json() as ReturnType<typeof evaluateRun>
    const fields = { token, runId: run.id, outputDigest: evaluation.outputDigest, baselineDigest: evaluation.baselineDigest,
      assertionId: evaluation.assertions[0]!.id, verdict: 'pass', actor: '本地评测人', reason: '合成核读', evidenceIds: JSON.stringify([run.evidence![0]!.id]) }
    const post = (origin: string, extra = {}) => fetch(server!.url + '/investigation/evaluate', { method: 'POST', redirect: 'manual',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...fields, ...extra }) })
    assert.equal((await post('http://evil.example')).status, 400)
    assert.equal((await post(server.url, { outputDigest: 'stale' })).status, 400)
    assert.equal((await post(server.url)).status, 303)
    const after = await (await fetch(server.url + '/investigation/evaluation.json?run=' + run.id)).json() as ReturnType<typeof evaluateRun>
    assert.equal(after.assertions[0]!.semanticReview, 'pass'); assert.equal(after.verdict, 'not_run_with_real_model')
  } finally { if (server) await server.close(); f.store.close() }
})
test('a candidate answer requires valid evidence and an exact-version human review before becoming answered', async () => {
  const f = fixture('answer')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, question = run.output!.questions[0]!
    question.answer = { text: '这是待业务核定的合成回答。', citations: run.output!.knowledge[0]!.citations, verification: 'candidate' }
    validateOutput(run.output, run, true)
    const broken = structuredClone(run.output!); broken.questions[0]!.answer!.citations[0]!.quote = '不存在的回答依据'
    assert.throws(() => validateOutput(broken, run, true), /未匹配/)
    f.service.repository.save(run)
    assert.notEqual(currentKnowledge(run, []).questions[0]!.status, 'answered_local')
    const targetId = 'question:' + question.key
    f.service.repository.review(f.project, run.id, { targetId, expectedDigest: digest(reviewTarget(run, targetId)),
      decision: 'confirm', actor: '本地专家', reason: '核读候选回答', evidenceIds: [run.evidence![0]!.id] })
    assert.equal(currentKnowledge(run, f.service.repository.reviews(f.project, run.id)).questions[0]!.status, 'answered_local')
    // Identical keys across output categories must never target the other category's content.
    run.output!.artifacts[0]!.key = question.key
    assert.equal(reviewTarget(run, question.key), undefined)
    assert.notDeepEqual(reviewTarget(run, targetId), reviewTarget(run, 'artifact:' + question.key))
  } finally { await f.close() }
})
test('failed follow-up investigation resumes only the unfinished task and retains the completed first task', async () => {
  const counts = new Map<string, number>()
  const f = fixture('loop-resume', async (run, request) => {
    const result = output(run)
    if (request.id.startsWith('analyze:')) result.investigationRequests = ['参验人员', '报告要求'].map(query => ({ key: query, query, purpose: '补读', citations: result.knowledge[0]!.citations }))
    if (request.id.startsWith('investigation-')) {
      const query = (request.payload as { query: string }).query, count = (counts.get(query) ?? 0) + 1; counts.set(query, count)
      if (query === '报告要求' && count === 1) throw new Error('synthetic interruption')
    }
    return result
  })
  try {
    const started = f.service.start(f.request); await f.service.idle()
    assert.equal(f.service.repository.get(f.project, started.id)!.status, 'failed')
    f.service.resume(started.id); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    assert.equal(run.status, 'completed'); assert.equal(counts.get('参验人员'), 1); assert.equal(counts.get('报告要求'), 2)
    assert.equal(run.stages.analyze!.attempts, 1); assert.equal(run.stages.reinvestigate!.attempts, 2)
  } finally { await f.close() }
})
test('follow-up requests beyond two rounds remain visible gaps and do not consume more calls', async () => {
  const f = fixture('loop-limit', async (run, request) => {
    const result = output(run), query = request.id.startsWith('analyze:') ? '调查一' : (request.payload as { query?: string }).query === '调查一' ? '调查二' : '调查三'
    if (!request.id.startsWith('synthesize:')) result.investigationRequests = [{ key: query, query, purpose: '补证', citations: result.knowledge[0]!.citations }]
    return result
  })
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    assert.equal(run.status, 'partial'); assert.equal(run.investigationTasks!.length, 2)
    assert.equal(run.investigationDeferred!.length, 1); assert.match(run.investigationDeferred![0]!.reason, /两轮/)
    assert.ok(f.service.gaps(run).some(g => g.includes('调查三')))
  } finally { await f.close() }
})
test('invalid structured outputs invalidate the latest successful attempt, so an explicit resume can try again', async () => {
  const f = fixture('invalid-attempt')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    run.calls = [{ id: 'same-id', at: run.at, kind: 'structured-llm', status: 'failed' }, { id: 'same-id', at: run.at, kind: 'structured-llm', status: 'succeeded' }]
    assert.throws(() => validateInvocation({}, run, 'same-id', () => {}), /结构无效/)
    assert.equal(run.calls[1]!.status, 'failed')
  } finally { await f.close() }
})
test('incremental analysis receives rejected prior judgments and scope reviews as bounded context', async () => {
  const payloads: Record<string, unknown>[] = []
  const f = fixture('review-context', async (run, request) => { if (request.id.startsWith('analyze:')) payloads.push(request.payload as Record<string, unknown>); return output(run) })
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, target = run.knowledge![0]!
    f.service.repository.review(f.project, run.id, { targetId: target.id, expectedDigest: digest(target), decision: 'reject', actor: '本地专家', reason: '此候选缺少正式依据', evidenceIds: [] })
    const next = f.service.start({ ...f.request, key: 'with-review', parentRunId: run.id }); await f.service.idle()
    assert.equal(f.service.repository.get(f.project, next.id)!.status, 'completed')
    assert.ok(JSON.stringify(payloads.at(-1)!.priorReviews).includes('reject'))
    assert.ok(JSON.stringify(payloads.at(-1)!.priorKeys).includes('rejected'))
  } finally { await f.close() }
})
