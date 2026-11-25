import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TacitStore } from '../src/tacit/store.ts'
import { Investigations } from '../src/tacit/execution/service.ts'
import { DeepSeekPort, BudgetExceeded, validateOutput } from '../src/tacit/execution/model.ts'
import { materialBundles, scopeIdentity } from '../src/tacit/execution/context.ts'
import { businessEvents, entityIdentity } from '../src/tacit/execution/understanding.ts'
import { atomicClaims, parseClaimChecks, verifyClaims, qualitySummary, artifactChecks } from '../src/tacit/execution/quality.ts'
import { rankedRequests, taskResolution } from '../src/tacit/execution/planning.ts'
import { consolidate } from '../src/tacit/execution/convergence.ts'
import { inspectRelevantImages, nativeVisionPort } from '../src/tacit/execution/vision.ts'
import { currentKnowledge, reviewTarget } from '../src/tacit/execution/knowledge.ts'
import { digest } from '../src/tacit/model.ts'
import { verificationContext } from '../src/tacit/execution/verification-context.ts'
import { evidenceDiversity } from '../src/tacit/execution/evidence-families.ts'
import { executionPack } from '../src/tacit/execution/export.ts'
import { evaluateRun } from '../src/tacit/execution/evaluate.ts'
import type { Output, Run, Scope, Material } from '../src/tacit/execution/types.ts'
const root = mkdtempSync(join(tmpdir(), 'tacit-engine-'))
after(() => rmSync(root, { recursive: true, force: true }))
const scope: Scope = { process: '集成电路生产', product: 'IC', stage: '验收', node: 'S-0077', sopVersion: 'V1', batch: '' }
const signal = () => new AbortController().signal
function material(id: string, text: string): Material {
  return { id, hash: id, kind: 'text', title: id, paths: [id], importedAt: '2026-11-05T00:00:00Z', blob: '', coverage: 'complete',
    regions: [{ id: 'L1', locator: 'L1', text }], parents: [], warnings: [], images: [], attachments: [], links: [] }
}
function output(source: Material): Output {
  const citations = [{ sourceId: source.id, regionId: source.regions[0]!.id, quote: source.regions[0]!.text }]
  const key = 'rule-' + source.id
  return { matters: [{ key: 'matter-' + source.id, title: '验收要求', understanding: '有待核验', state: 'open', citations }],
    knowledge: [{ key, title: '验收要求', statement: source.regions[0]!.text, kind: 'requirement', scope, citations, counterEvidence: [],
      uncertainty: '待业务核读', relation: 'new', relatedKey: '', verification: 'candidate' }],
    artifacts: [{ key: 'report-' + source.id, title: '报告草案', kind: 'report_draft', content: '范本与签字待确认。',
      sections: { purpose: '验收', evidence: '聊天', conclusion: '待定', pendingFields: '签字' }, findingKeys: [key], citations, status: 'draft', execution: 'not_run' }],
    questions: [], limitations: ['合成材料，不代表真实业务验收'] }
}
async function fixture(name: string, modelName = () => 'synthetic-model') {
  const state = join(root, name), input = join(state, 'input'); mkdirSync(input, { recursive: true })
  writeFileSync(join(input, 'chat.txt'), '集成电路生产 S-1001 报告由实际人员确认。')
  const store = new TacitStore(join(state, 'tacit.sqlite'))
  const workCase = store.save('test', { key: 'case', action: 'save', caseId: '', expectedRevision: 0,
    title: '生产', objective: '恢复生产验收规则', scope: '集成电路生产', actor: '测试', note: '合成' }).workCase!
  const requests: string[] = []
  const service = new Investigations(store, 'test', { inputRoot: input, state: join(state, 'execution'),
    configuration: () => ({ apiKey: 'synthetic-key', model: modelName(), timeoutMs: 1000 }), modelFactory: run => ({ complete: async request => {
    requests.push(request.id)
    if (request.id.startsWith('verify:')) {
      const payload = request.payload as { claims: ReturnType<typeof atomicClaims> }
      return { checks: payload.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '合成证据逐条核对', citations: c.citations })) }
    }
    const payload = request.payload as { regions?: { sourceId: string }[]; findings?: Output['knowledge'] }
    const sourceId = payload.regions?.[0]?.sourceId ?? payload.findings?.[0]?.citations[0]?.sourceId
    return output(run.sources.find(s => s.id === sourceId) ?? run.sources[0]!)
  } }) })
  const start = (key: string, parentRunId?: string) => service.start({ key, parentRunId, caseId: workCase.id, expectedRevision: 1, directory: input,
    mode: 'model', runtime: 'bounded', budget: { maxLinks: 0 } })
  const first = start('first'); await service.idle()
  return { state, input, store, service, start, requests, run: service.repository.get('test', first.id)!,
    close: async () => { await service.close(); store.close() } }
}
test('same node in different business flows stays separate, while explicit aliases share identity', () => {
  const ic = material('ic', '集成电路生产 S-0077 需要报告'), power = material('power', '电源生产 S0077 阈值50%')
  assert.equal(materialBundles([ic, power]).length, 2)
  assert.equal(scopeIdentity(scope), scopeIdentity({ ...scope, product: '集成电路', node: 'S0077' }))
  assert.notEqual(scopeIdentity(scope), scopeIdentity({ ...scope, product: '电源' }))
  const unknown = { process: '未知', product: '', stage: '', node: '', batch: '', sopVersion: '' }
  assert.notEqual(entityIdentity(unknown, output(ic).knowledge[0]!.citations), entityIdentity(unknown, output(power).knowledge[0]!.citations))
})
test('masked credentials do not discard neighboring business content and ambiguous neighboring scopes do not collapse', () => {
  const source = material('mixed', '业务规则：报告要签字\n[敏感信息已遮蔽]')
  assert.equal(materialBundles([source])[0]!.regions.length, 1)
  source.regions = [{ id: '1', locator: '1', text: '集成电路生产 S0077 起草' }, { id: '2', locator: '2', text: '电源生产 S0077 报告' }]
  assert.equal(materialBundles([source]).length, 2)
})
test('reported implementation and failed retest remain separate candidate event observations', () => {
  const source = material('events', '实施方：已改，尚未复测。')
  source.regions.push({ id: 'L2', locator: 'L2', text: '业务方：复测未通过。', speaker: '业务', businessTime: '2026-11-05' })
  const o = output(source); o.knowledge[0]!.kind = 'implementation_report'
  o.knowledge.push({ ...structuredClone(o.knowledge[0]!), key: 'retest', kind: 'business_retest', statement: '业务复测未通过。',
    citations: [{ sourceId: source.id, regionId: 'L2', quote: '复测未通过' }], relatedKey: o.knowledge[0]!.key })
  const events = businessEvents(o, [source])
  assert.equal(events.find(e => e.kind === 'implementation_report')!.outcome, 'reported')
  assert.equal(events.find(e => e.kind === 'business_retest')!.outcome, 'failed')
  assert.ok(events.every(e => e.verification === 'candidate'))
})
test('claim verifier rejects invented support and retains scope generalization for review', async () => {
  const f = await fixture('claims')
  try {
    const o = structuredClone(f.run.output!); o.knowledge[0]!.statement = '所有产品一律无需复验。'
    const claims = atomicClaims(o)
    assert.ok(claims[0]!.risks.includes('scope_generalization'))
    assert.throws(() => parseClaimChecks({ checks: [{ claimId: claims[0]!.id, verdict: 'supported', reason: '错误',
      citations: [{ sourceId: 'fabricated', regionId: 'L1', quote: '无需' }] }] }, claims, f.run, []))
    const report = qualitySummary(f.run)
    assert.ok(report.supported > 0); assert.equal(report.businessAcceptance, 'requires_independent_human_review')
    assert.ok(f.run.knowledge!.every(k => k.verification === 'candidate'))
  } finally { await f.close() }
})
test('new contrary context invalidates a cached support judgment even if the claim text is unchanged', async () => {
  const f = await fixture('claim-cache')
  try {
    const run = f.run; let calls = 0
    const model = { complete: async (request: { payload: unknown }) => { calls++; const p = request.payload as { claims: ReturnType<typeof atomicClaims> };
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'insufficient', reason: '有新反证，需核读', citations: [] })) } } }
    await verifyClaims(run, model, () => {}, signal()); assert.equal(calls, 0)
    run.sources.push(material('contrary', '更正：集成电路生产 报告暂时不能由实际人员确认。'))
    await verifyClaims(run, model, () => {}, signal()); assert.ok(calls > 0)
    assert.equal(qualitySummary(run).supported, 0)
    assert.ok(run.claimChecks!.some(c => c.verdict === 'insufficient'))
  } finally { await f.close() }
})
test('follow-up priority admits critical conflicts before low value reads and execution is not resolution', async () => {
  const f = await fixture('planning')
  try {
    const o = structuredClone(f.run.output!)
    o.investigationRequests = Array.from({ length: 10 }, (_, i) => ({ key: String(i), query: '问题' + i, purpose: '核对',
      impact: i === 9 ? 'critical' : 'low', citations: o.knowledge[0]!.citations }))
    assert.equal(rankedRequests([o], f.run)[0]!.key, '9')
    assert.equal(taskResolution(o).resolution, 'not_assessed')
    o.investigationResolution = { verdict: 'insufficient', reason: '缺少复测', citations: [] }
    assert.equal(taskResolution(o).resolution, 'insufficient')
  } finally { await f.close() }
})
test('equivalent candidates preserve evidence and stable prior key without merging contrary claims', () => {
  const a = material('a', '报告需签字。'), b = material('b', '报告需签字。'), o = output(a), repeated = output(b).knowledge[0]!
  o.knowledge.push(repeated)
  const conflict = structuredClone(repeated); conflict.key = 'contrary'; conflict.statement = '报告不需签字。'; o.knowledge.push(conflict)
  const result = consolidate(o)
  assert.equal(result.knowledge.length, 2); assert.equal(result.knowledge[0]!.citations.length, 2)
  assert.equal(o.knowledge.length, 3)
  const renamed = output(a); renamed.knowledge[0]!.key = 'new-spelling'; renamed.artifacts[0]!.findingKeys = ['new-spelling']
  const stable = consolidate(renamed, { output: output(a) } as Run)
  assert.equal(stable.knowledge[0]!.key, 'rule-a'); assert.deepEqual(stable.artifacts[0]!.findingKeys, ['rule-a'])
})
test('unchanged chunks are reused and an unrelated added file does not trigger their analysis again', async () => {
  const f = await fixture('incremental')
  try {
    f.requests.length = 0
    const unchanged = f.start('second', f.run.id); await f.service.idle()
    const second = f.service.repository.get('test', unchanged.id)!
    assert.equal(second.status, 'completed'); assert.equal(second.analysisCache!.reusedChunks, 1)
    assert.equal(f.requests.filter(r => r.startsWith('analyze:')).length, 0)
    writeFileSync(join(f.input, 'new.txt'), '电源生产 S-2002 与IC不同的报告规则。')
    f.requests.length = 0
    const added = f.start('third', second.id); await f.service.idle()
    const third = f.service.repository.get('test', added.id)!
    assert.equal(third.analysisCache!.reusedChunks, 1); assert.equal(third.analysisCache!.recomputedChunks, 1)
    assert.equal(f.requests.filter(r => r.startsWith('analyze:')).length, 1)
    assert.equal(f.service.repository.get('test', f.run.id)!.analysisCache!.recomputedChunks, 1)
  } finally { await f.close() }
})
test('artifact contracts expose missing fields without inventing actual execution', () => {
  const o = output(material('a', '报告要签字。'))
  delete o.artifacts[0]!.sections
  assert.ok(artifactChecks(o)[0]!.missingFields.includes('pendingFields'))
  assert.equal(artifactChecks(o)[0]!.actualExecution, 'not_run')
})
test('insufficient materials can publish traceable partial questions without invented knowledge or artifacts', async () => {
  const f = await fixture('insufficient')
  await f.service.close()
  const service = new Investigations(f.store, 'test', { inputRoot: f.input, state: join(f.state, 'partial'), modelFactory: run => ({ complete: async () => {
    const o = output(run.sources[0]!); o.knowledge = []; o.artifacts = []
    o.questions = [{ key: 'missing', question: '正式报告在哪里？', reason: '材料不足', citations: o.matters[0]!.citations, findingKeys: [] }]; return o
  } }) })
  try {
    const started = service.start({ key: 'partial', caseId: f.run.caseId, expectedRevision: 1, directory: f.input, mode: 'model', runtime: 'bounded', budget: { maxLinks: 0 } })
    await service.idle(); const run = service.repository.get('test', started.id)!
    assert.equal(run.status, 'partial'); assert.equal(run.completion!.outcome, 'insufficient_evidence')
    assert.equal(run.output!.knowledge.length, 0); assert.equal(run.stages.publish!.done, true)
    assert.ok(run.evidence!.length > 0)
  } finally { await service.close(); await f.close() }
})
test('visual evidence has an explicit unavailable state and preserves native model observations as candidates', async () => {
  const f = await fixture('vision')
  try {
    const run = f.run, image = material('picture', 'OCR片段'); image.kind = 'png'; run.sources.push(image)
    await inspectRelevantImages(run, '检查连线', [image.id], undefined, () => {}, signal())
    assert.equal(run.visionRequests![0]!.status, 'requires_adapter')
    await inspectRelevantImages(run, '检查连线', [image.id], { inspect: async () => ({ observations: [
      { text: '候选连线：A到B', bbox: [0.1, 0.1, 0.5, 0.2], uncertainty: '图像观察仍需人工核验' }] }) }, () => {}, signal())
    assert.equal(image.regions.at(-1)!.method, 'vision_model')
    assert.equal(image.coverage, 'partial')
    assert.equal(run.visionRequests!.at(-1)!.status, 'completed')
    assert.equal(run.visionRequests!.length, 1)
  } finally { await f.close() }
})
for (const protocol of ['chat', 'responses'] as const) test('native image adapter uses ' + protocol + ' image blocks and never persists base64 in paid intent', async () => {
  const f = await fixture('native-' + protocol)
  try {
    const bytes = Buffer.from('synthetic-image'), file = join(f.state, 'image.png'); writeFileSync(file, bytes)
    const { bytesHash } = await import('../src/tacit/ingest/index.ts')
    const source = material('native', ''); source.blob = file; source.hash = bytesHash(bytes); source.kind = 'png'
    let wire = ''
    const port = new DeepSeekPort(f.run, () => {}, () => ({ apiKey: 'synthetic-key', model: 'test-vision', protocol, supportsImages: true, timeoutMs: 1000 }), async (_url, init) => {
      wire = String(init!.body)
      const body = JSON.parse(wire), content = (protocol === 'responses' ? body.input : body.messages).find((m: any) => m.role === 'user').content
      assert.equal(content[1].type, protocol === 'responses' ? 'input_image' : 'image_url')
      const text = JSON.stringify({ observations: [] })
      return Response.json(protocol === 'responses' ? { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] }
        : { choices: [{ finish_reason: 'stop', message: { content: text } }] })
    })
    await nativeVisionPort(port).inspect({ source, query: '检查分支', signal: signal() })
    assert.ok(wire.includes('data:image/png;base64,'))
    assert.ok(!JSON.stringify(f.run.calls).includes(bytes.toString('base64')))
    assert.equal(f.run.calls.at(-1)!.kind, 'structured-vision')
  } finally { await f.close() }
})
test('quality and provenance survive component persistence and cannot count injected model as real evaluation', async () => {
  const f = await fixture('persist')
  try {
    const stored = f.service.repository.get('test', f.run.id)!
    assert.deepEqual(stored.claimChecks, f.run.claimChecks)
    assert.ok(executionPack(stored, []).quality.assertionCount > 0)
    assert.equal(evaluateRun(stored, { status: 'candidate', assertions: [] }).verdict, 'not_run_with_real_model')
    const view = currentKnowledge(stored, [])
    assert.ok(view.knowledge.every(k => k.businessValidity === 'pending'))
  } finally { await f.close() }
})
test('research and production do not share a bundle merely because the product and node match', () => {
  assert.equal(materialBundles([material('research', '电源科研 S0077 参验者选择'), material('production', '电源生产 S0077 报告')]).length, 2)
  const s = material('retest-question', '是否复测通过？'), o = output(s); o.knowledge[0]!.kind = 'business_retest'
  assert.equal(businessEvents(o, [s])[0]!.outcome, 'unknown')
  s.regions[0]!.text = '尚未验证通过'; o.knowledge[0]!.citations[0]!.quote = s.regions[0]!.text
  assert.equal(businessEvents(o, [s])[0]!.outcome, 'unknown')
})
test('distinct questions about the same report and source are not discarded by topic deduplication', async () => {
  const f = await fixture('distinct-questions')
  try {
    const o = structuredClone(f.run.output!)
    o.investigationRequests = ['验收报告由谁签字？', '验收报告从哪里导出？'].map((query, i) => ({ key: String(i), query, purpose: '核对验收报告', citations: o.knowledge[0]!.citations }))
    assert.equal(rankedRequests([o], f.run).length, 2)
  } finally { await f.close() }
})
test('dependent artifact review and model changes both invalidate previous analysis', async () => {
  let model = 'synthetic-v1'
  const f = await fixture('review-invalidation', () => model)
  try {
    const targetId = 'artifact:' + f.run.output!.artifacts[0]!.key
    f.service.repository.review('test', f.run.id, { targetId, expectedDigest: digest(reviewTarget(f.run, targetId)),
      actor: '合成审阅人', decision: 'needs_evidence', reason: '报告签字范围需要新证据', evidenceIds: [] })
    f.requests.length = 0
    const second = f.start('reviewed', f.run.id); await f.service.idle()
    const reviewed = f.service.repository.get('test', second.id)!
    assert.equal(reviewed.status, 'completed'); assert.equal(reviewed.analysisCache!.reusedChunks, 0)
    assert.equal(f.requests.filter(r => r.startsWith('analyze:')).length, 1)
    model = 'synthetic-v2'; f.requests.length = 0
    const third = f.start('new-model', second.id); await f.service.idle()
    const changed = f.service.repository.get('test', third.id)!
    assert.equal(changed.analysisCache!.reusedChunks, 0)
    assert.notEqual(changed.contextFingerprint, reviewed.contextFingerprint)
  } finally { await f.close() }
})
test('consolidation preserves overflow citations rather than silently truncating evidence', () => {
  const o = output(material('a', '需签字。')), duplicate = structuredClone(o.knowledge[0]!); duplicate.key = 'duplicate'
  o.knowledge[0]!.citations = Array.from({ length: 20 }, (_, i) => ({ sourceId: 'a', regionId: String(i), quote: '需签字' }))
  duplicate.citations = [{ sourceId: 'b', regionId: '1', quote: '需签字' }]; o.knowledge.push(duplicate)
  const merged = consolidate(o, { output: structuredClone(o) } as Run)
  assert.equal(merged.knowledge.length, 2)
  assert.equal(new Set(merged.knowledge.map(k => k.key)).size, 2)
  assert.equal(merged.knowledge.reduce((n, k) => n + k.citations.length, 0), 21)
})
test('invalid vision batches are atomic and pending requests can resume; empty reads stay insufficient', async () => {
  const f = await fixture('vision-resume')
  try {
    const image = material('atomic-image', 'OCR'); image.kind = 'png'; f.run.sources.push(image)
    const good = { text: '候选连线', bbox: [0, 0, 0.5, 0.5], uncertainty: '待核读' }
    await assert.rejects(inspectRelevantImages(f.run, '检查图', [image.id], { inspect: async () => ({ observations: [good, { ...good, bbox: [0.8, 0.8, 0.5, 0.5] }] }) }, () => {}, signal()))
    assert.equal(image.regions.length, 1); assert.equal(f.run.visionRequests![0]!.status, 'pending')
    await inspectRelevantImages(f.run, '检查图', [image.id], { inspect: async () => ({ observations: [good] }) }, () => {}, signal())
    assert.equal(image.regions.length, 2); assert.equal(f.run.visionRequests!.length, 1)
    await inspectRelevantImages(f.run, '检查另一个分支', [image.id], { inspect: async () => ({ observations: [] }) }, () => {}, signal())
    assert.equal(f.run.visionRequests!.at(-1)!.status, 'insufficient')
  } finally { await f.close() }
})
test('checker malformed output is unassessed and citations outside shown text cannot pass', async () => {
  const f = await fixture('invalid-checker')
  try {
    const claims = atomicClaims(f.run.output!)
    assert.throws(() => parseClaimChecks({ checks: claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '伪称看过', citations: c.citations })) }, claims, f.run,
      claims.flatMap(c => c.citations.map(v => ({ sourceId: v.sourceId, regionId: v.regionId, text: '提供给模型的其他内容' })))))
    f.run.claimChecks = []
    await verifyClaims(f.run, { complete: async () => ({ checks: 'invalid' }) }, () => {}, signal())
    assert.equal(qualitySummary(f.run).supported, 0)
    assert.ok(qualitySummary(f.run).unassessed > 0)
  } finally { await f.close() }
})
test('verification resumes only unchecked batches after budget pause or cancellation', async () => {
  const f = await fixture('verify-resume')
  try {
    const run = f.run, base = run.output!.knowledge[0]!
    run.output!.knowledge = Array.from({ length: 6 }, (_, i) => ({ ...structuredClone(base), key: 'finding-' + i }))
    run.claimChecks = []; let calls = 0
    const model = { complete: async (request: { payload: unknown }) => {
      calls++; if (calls === 2) throw new BudgetExceeded('合成预算暂停')
      const p = request.payload as { claims: ReturnType<typeof atomicClaims> }
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '合成核读', citations: c.citations })) }
    } }
    await assert.rejects(verifyClaims(run, model, () => {}, signal()), BudgetExceeded)
    assert.equal(run.claimChecks.length, 4)
    const controller = new AbortController(); controller.abort()
    await assert.rejects(verifyClaims(run, model, () => {}, controller.signal))
    assert.equal(calls, 2)
    await verifyClaims(run, model, () => {}, signal())
    assert.equal(calls, 3); assert.equal(run.claimChecks.length, 6)
  } finally { await f.close() }
})
test('resolution-only citations enter evidence registry and whitespace cannot support a resolution', async () => {
  const f = await fixture('resolution-evidence')
  try {
    const s = material('resolution-only', '业务方复测未通过。'); f.run.sources.push(s)
    const o = structuredClone(f.run.output!); o.investigationResolution = { verdict: 'contradicted', reason: '业务反馈仍失败',
      citations: [{ sourceId: s.id, regionId: 'L1', quote: '复测未通过' }] }
    assert.ok(validateOutput(o, f.run).evidence.some(e => e.sourceId === s.id))
    o.investigationResolution.citations[0]!.quote = ' '
    assert.throws(() => validateOutput(o, f.run))
  } finally { await f.close() }
})
test('corpus changes invalidate old support in quality and knowledge views even when selected regions are unchanged', async () => {
  const f = await fixture('corpus-bound')
  try {
    const run = f.run, claim = atomicClaims(run.output!)[0]!, before = verificationContext(run, claim)
    assert.ok(qualitySummary(run).supported > 0)
    run.sources.push(material('unrelated-material', '库存盘点通知。'))
    const after = verificationContext(run, claim)
    assert.deepEqual(after.regions, before.regions)
    assert.notEqual(after.contextDigest, before.contextDigest)
    assert.equal(qualitySummary(run).supported, 0); assert.ok(qualitySummary(run).staleChecks > 0)
    assert.ok(currentKnowledge(run, []).knowledge.every(k => k.automatedEvidenceChecks.every(c => c.verdict === 'not_assessed')))
    let calls = 0
    await assert.rejects(verifyClaims(run, { complete: async () => { calls++; throw new BudgetExceeded('新证据待核，预算暂停') } }, () => {}, signal()))
    assert.equal(calls, 1); assert.equal(qualitySummary(run).supported, 0)
    await verifyClaims(run, { complete: async request => {
      const p = request.payload as { claims: ReturnType<typeof atomicClaims>; corpusDigest: string }
      assert.ok(p.corpusDigest)
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '重新核读', citations: c.citations })) }
    } }, () => {}, signal())
    assert.ok(qualitySummary(run).supported > 0)
    const digestBeforeReorder = verificationContext(run, claim).contextDigest
    run.sources.reverse()
    assert.equal(verificationContext(run, claim).contextDigest, digestBeforeReorder)
  } finally { await f.close() }
})
test('new contrary material receives context space even behind many support citations', async () => {
  const f = await fixture('counter-priority')
  try {
    const finding = f.run.output!.knowledge[0]!
    for (let i = 0; i < 15; i++) {
      const source = material('support-' + i, '集成电路生产 S1001 报告由实际人员确认。'); f.run.sources.push(source)
      finding.citations.push({ sourceId: source.id, regionId: 'L1', quote: source.regions[0]!.text })
    }
    const contrary = material('zz-contrary', '更正 S-1001：目前不能完成。'); f.run.sources.push(contrary)
    const plan = verificationContext(f.run, atomicClaims(f.run.output!)[0]!)
    assert.ok(plan.regions.some(r => r.sourceId === contrary.id))
    assert.ok(plan.coverage.missingCitations > 0)
  } finally { await f.close() }
})
test('verification keeps adjacent replies and image parent context without fabricating their attribution', async () => {
  const f = await fixture('verification-neighbors')
  try {
    const parent = material('parent-chat', '这是集成电路生产的截图'), picture = material('child-image', '报告要签字')
    parent.regions.push({ id: 'L2', locator: 'L2', text: '为什么？', speaker: '业务方' })
    picture.parents = [{ sourceId: parent.id, locator: 'L1' }]; picture.kind = 'png'; f.run.sources.push(parent, picture)
    const plan = verificationContext(f.run, { text: '报告要签字', citations: [{ sourceId: picture.id, regionId: 'L1', quote: '报告要签字' }] })
    assert.ok(plan.regions.some(r => r.sourceId === parent.id && r.regionId === 'L2' && r.retrievalRole === 'neighbor'))
    assert.equal(plan.regions.find(r => r.sourceId === picture.id)!.speaker, undefined)
  } finally { await f.close() }
})
test('late quotations and two distant quotations from one region both reach the checker', async () => {
  const f = await fixture('quote-windows')
  try {
    const source = material('long-region', '开头：报告由业务方确认。' + '其他说明'.repeat(2000) + '结尾：实际签字范围待核。')
    f.run.sources.push(source)
    const o = output(source), finding = o.knowledge[0]!
    finding.statement = '报告由业务方确认，实际签字范围待核'
    finding.citations = ['报告由业务方确认', '实际签字范围待核'].map(quote => ({ sourceId: source.id, regionId: 'L1', quote }))
    f.run.output = o; f.run.claimChecks = []
    await verifyClaims(f.run, { complete: async request => {
      const p = request.payload as { claims: ReturnType<typeof atomicClaims>; regions: { text: string }[] }
      assert.ok(p.regions.some(r => r.text.includes('报告由业务方确认')))
      assert.ok(p.regions.some(r => r.text.includes('实际签字范围待核')))
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '核对两处原文', citations: c.citations })) }
    } }, () => {}, signal())
    assert.equal(qualitySummary(f.run).supported, 1)
  } finally { await f.close() }
})
test('unread risk regions and unshown risk tails downgrade model support to insufficient', async () => {
  const f = await fixture('omitted-risk')
  try {
    for (let i = 0; i < 16; i++) f.run.sources.push(material('risk-' + i, '更正：集成电路生产 S1001 报告无法确认。'))
    f.run.claimChecks = []
    const model = { complete: async (request: { payload: unknown }) => {
      const p = request.payload as { claims: ReturnType<typeof atomicClaims> }
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '合成的过度肯定', citations: c.citations })) }
    } }
    await verifyClaims(f.run, model, () => {}, signal())
    assert.ok(f.run.claimChecks.every(c => c.verdict === 'insufficient' && c.modelVerdict === 'supported'))
    assert.ok(qualitySummary(f.run).evidenceGaps > 0)
    const s = material('risk-tail', '报告由实际人员确认。' + '中间材料'.repeat(1800) + '更正：报告无法确认。')
    f.run.sources = [s]; const o = output(s)
    o.knowledge[0]!.statement = '报告由实际人员确认'
    o.knowledge[0]!.citations = [{ sourceId: s.id, regionId: 'L1', quote: '报告由实际人员确认' }]
    f.run.output = o; f.run.claimChecks = []
    await verifyClaims(f.run, model, () => {}, signal())
    assert.equal(f.run.claimChecks[0]!.verdict, 'insufficient')
    assert.equal(f.run.claimChecks[0]!.coverage!.omittedRiskRegions, 1)
  } finally { await f.close() }
})
test('recorded messages, repeated text and OCR/vision regions do not become independent-witness counts', () => {
  const text = '验收报告需要实际业务人员确认范围和签字记录。'
  const a = material('export-a', text), copy = material('export-copy', text), other = material('other-speaker', text)
  a.regions[0]!.messageKey = 'original-message'; copy.regions[0]!.messageKey = 'original-message'; other.regions[0]!.messageKey = 'different-message'
  const citations = [a, copy, other].map(s => ({ sourceId: s.id, regionId: 'L1', quote: text }))
  const report = evidenceDiversity(citations, [a, copy, other])
  assert.equal(report.sourceCount, 3); assert.equal(report.recordedOriginCount, 2); assert.equal(report.distinctTextCount, 1)
  assert.equal(report.independence, 'not_established'); assert.equal(report.repeatedTextGroups.length, 1)
  const image = material('same-image', 'OCR文字'); image.kind = 'png'
  image.regions.push({ id: 'VISION', locator: 'vision-region', text: '候选图像观察', method: 'vision_model' })
  const visual = evidenceDiversity(image.regions.map(r => ({ sourceId: image.id, regionId: r.id, quote: r.text })), [image])
  assert.equal(visual.recordedOriginCount, 1); assert.equal(visual.members.filter(m => m.visualCandidate).length, 1)
  assert.equal(image.regions.length, 2)
})
test('large verification batches split to fit and an oversized single claim remains explicitly unassessed', async () => {
  const f = await fixture('verification-bounds')
  try {
    const s = material('large-claim', '报告规则：' + '业务字段说明'.repeat(160)), o = output(s), base = o.knowledge[0]!
    o.knowledge = Array.from({ length: 6 }, (_, i) => ({ ...structuredClone(base), key: 'large-' + i, statement: '事项' + i + base.statement }))
    f.run.sources = [s]; f.run.output = o; f.run.claimChecks = []; f.run.budget.maxInputChars = 14000
    let calls = 0
    await verifyClaims(f.run, { complete: async request => {
      calls++; assert.ok(JSON.stringify(request.payload).length + request.instructions.length < 14000)
      const p = request.payload as { claims: ReturnType<typeof atomicClaims> }
      return { checks: p.claims.map(c => ({ claimId: c.id, verdict: 'supported', reason: '合成核读', citations: c.citations })) }
    } }, () => {}, signal())
    assert.ok(calls > 1); assert.equal(f.run.claimChecks.length, 6)
    f.run.budget.maxInputChars = 1000; f.run.claimChecks = []; calls = 0
    await verifyClaims(f.run, { complete: async () => { calls++; throw new Error('不应调用') } }, () => {}, signal())
    assert.equal(calls, 0); assert.equal(qualitySummary(f.run).unassessed, 6)
    assert.ok(f.run.claimChecks.every(c => c.reason.includes('输入上限')))
  } finally { await f.close() }
})
test('a changed corpus cannot replay a previously successful paid verification response with unchanged top results', async () => {
  const f = await fixture('paid-verification-invalidation')
  try {
    f.run.claimChecks = []; let requests = 0
    const port = new DeepSeekPort(f.run, () => {}, () => ({ apiKey: 'synthetic-key', model: 'test', timeoutMs: 1000 }), async (_url, init) => {
      requests++
      const body = JSON.parse(String(init!.body)), payload = JSON.parse(body.messages.find((m: any) => m.role === 'user').content)
      const result = { checks: payload.claims.map((c: any) => ({ claimId: c.id, verdict: 'supported', reason: '合成核读', citations: c.citations })) }
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] })
    })
    await verifyClaims(f.run, port, () => {}, signal()); assert.equal(requests, 1)
    f.run.sources.push(material('unrelated-new-file', '入库通知。'))
    await verifyClaims(f.run, port, () => {}, signal()); assert.equal(requests, 2)
    assert.equal(new Set(f.run.calls.map(c => c.id)).size, 2)
    await verifyClaims(f.run, port, () => {}, signal()); assert.equal(requests, 2)
    assert.equal(evaluateRun(f.run, { status: 'candidate', assertions: [] }).verdict, 'not_run_with_real_model')
  } finally { await f.close() }
})
test('escaped quotation batches fit the actual provider wire payload without losing claims', async () => {
  const f = await fixture('wire-input-budget')
  try {
    const source = material('escaped-text', ('业务行"字段"\\路径\n').repeat(90)), o = output(source)
    const base = o.knowledge[0]!; o.knowledge = Array.from({ length: 8 }, (_, i) => ({ ...structuredClone(base), key: 'escaped-' + i, statement: '报告字段需要核对' + i }))
    f.run.sources = [source]; f.run.output = o; f.run.claimChecks = []; f.run.budget.maxInputChars = 14000
    let calls = 0
    const port = new DeepSeekPort(f.run, () => {}, () => ({ apiKey: 'synthetic-key', model: 'test', timeoutMs: 1000 }), async (_url, init) => {
      calls++; const wire = String(init!.body); assert.ok(wire.length <= 14000)
      const body = JSON.parse(wire), payload = JSON.parse(body.messages.find((m: any) => m.role === 'user').content)
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ checks: payload.claims.map((c: any) => ({
        claimId: c.id, verdict: 'supported', reason: '合成结构检查', citations: c.citations })) }) } }] })
    })
    await verifyClaims(f.run, port, () => {}, signal())
    assert.ok(calls > 1); assert.equal(f.run.claimChecks.length, 8); assert.equal(qualitySummary(f.run).supported, 8)
  } finally { await f.close() }
})
