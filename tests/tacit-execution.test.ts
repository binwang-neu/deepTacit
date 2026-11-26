import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { TacitStore } from '../src/tacit/store.ts'
import { digest } from '../src/tacit/model.ts'
import { inventory, parseMaterial, containedDirectory, bytesHash } from '../src/tacit/ingest/index.ts'
import { Investigations } from '../src/tacit/execution/service.ts'
import { DeepSeekPort, validateOutput, enforceBudget } from '../src/tacit/execution/model.ts'
import { HarnessRuntime } from '../src/tacit/execution/runtime.ts'
import { executionPack, executionMarkdown } from '../src/tacit/execution/export.ts'
import { evaluateRun } from '../src/tacit/execution/evaluate.ts'
import { publicAddress, validateLink, readLink } from '../src/tacit/execution/links.ts'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Output, Run } from '../src/tacit/execution/types.ts'
import { startServer } from '../src/tacit/server.ts'

const root = mkdtempSync(join(tmpdir(), 'tacit-execution-test-'))
after(() => rmSync(root, { recursive: true, force: true }))
const signal = () => new AbortController().signal
function fixture(name: string) {
  const state = join(root, name), input = join(state, 'input'); mkdirSync(input, { recursive: true })
  const database = join(state, 'tacit.sqlite'), store = new TacitStore(database), project = 'synthetic'
  const workCase = store.save(project, { key: 'case', action: 'save', caseId: '', expectedRevision: 0, actor: '合成用户', note: '测试',
    title: '合成生产流程', objective: '恢复合成流程的候选业务规则', scope: '合成生产流程；不迁移其他业务规则' }).workCase!
  writeFileSync(join(input, 'records.txt'), '负责人 2026年10月20日 09:00：验收报告起草时选择参验者，当前待验证。\n开发人员：已改，尚未业务复测。')
  const service = new Investigations(store, project, { inputRoot: input, state: join(state, 'execution'), modelFactory: run => ({
    complete: async () => syntheticOutput(run)
  }) })
  const request = { key: name, caseId: workCase.id, expectedRevision: 1, directory: input, mode: 'model', runtime: 'bounded' }
  return { state, input, database, store, project, workCase, service, request }
}
function syntheticOutput(run: Run): Output {
  const corrected = run.sources.find(s => s.regions.some(r => r.text.includes('更正')))
  const source = corrected ?? run.sources.find(s => s.regions.length)!
  const region = source.regions.find(r => r.text.includes(corrected ? '更正' : '参验')) ?? source.regions[0]!
  const citations = [{ sourceId: source.id, regionId: region.id, quote: region.text }]
  return {
    matters: [{ key: 'acceptance', title: '验收报告', understanding: '仅为合成候选事项', state: 'awaiting_review', citations }],
    knowledge: [{ key: 'dynamic-participants', title: '参验者选择', statement: corrected ? '更正后的候选规则' : '起草时选择参验者，仍待业务核验',
      kind: 'requirement', scope: { process: '合成生产', product: '', stage: '验收', batch: '', sopVersion: '', node: '' },
      citations, counterEvidence: [], uncertainty: '未执行真实业务验证', relation: corrected ? 'corrects' : 'new',
      relatedKey: corrected ? 'dynamic-participants' : '', verification: 'candidate' }],
    artifacts: [{ key: 'acceptance-contract', title: '验收节点契约草案', kind: 'node_contract',
      content: '触发：起草报告。\n输入：待确认参验者名单。\n输出：报告草案。\n验收：由业务复测，当前未执行。',
      findingKeys: ['dynamic-participants'], citations, status: 'draft', execution: 'not_run' }],
    questions: [{ key: 'report-template', question: '正式报告范本在哪里？', reason: '现有材料没有范本',
      findingKeys: ['dynamic-participants'], citations: [] }],
    limitations: ['合成测试输出，不代表真实模型质量或生产验证。']
  }
}
test('content snapshots deduplicate identical bytes, retain versions and refuse traversal/symlinks', () => {
  const f = fixture('inventory'), blobs = join(f.state, 'snapshots')
  try {
    writeFileSync(join(f.input, 'same.txt'), readFileSync(join(f.input, 'records.txt')))
    let sources = inventory(f.input, blobs)
    assert.equal(sources.length, 1); assert.equal(sources[0]!.paths.length, 2)
    const original = sources[0]!, before = readFileSync(original.blob)
    writeFileSync(join(f.input, 'records.txt'), '新版')
    sources = inventory(f.input, blobs, sources)
    assert.equal(sources.length, 2); assert.deepEqual(readFileSync(original.blob), before)
    assert.equal(bytesHash(before), original.hash)
    assert.throws(() => containedDirectory(f.input, root), /超出/)
    symlinkSync(join(f.input, 'records.txt'), join(f.input, 'symlink.txt'))
    assert.throws(() => inventory(f.input, blobs), /符号链接/)
  } finally { void f.service.close(); f.store.close() }
})
test('DOCX extracts message time, exact paragraph relationships, image parents, missing attachments and redaction', async () => {
  const f = fixture('docx')
  try {
    execFileSync('python3', ['-c', [
      'import zipfile,sys,base64',
      'w="http://schemas.openxmlformats.org/wordprocessingml/2006/main";r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
      'z=zipfile.ZipFile(sys.argv[1],"w")',
      'z.writestr("word/document.xml",f\'<w:document xmlns:w="{w}" xmlns:r="{r}"><w:body><w:p><w:r><w:t>导出 2026年11月4日</w:t></w:r></w:p><w:p><w:r><w:t>负责人 2026年10月20日 09:00起草时选择参验者</w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>问题表</w:t></w:r></w:hyperlink></w:p><w:p><w:r><w:t>[[文件]] 原始SOP.docx</w:t></w:r></w:p><w:p><w:r><w:t>账号：synthetic-user 密码：synthetic-secret</w:t></w:r></w:p><w:p><w:r><w:drawing r:embed="rId2"/></w:r></w:p></w:body></w:document>\')',
      'z.writestr("word/_rels/document.xml.rels",\'<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.feishu.cn/wiki/abc" TargetMode="External"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/p.png"/></Relationships>\')',
      'z.writestr("word/media/p.png",base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII="));z.close()'
    ].join('\n'), join(f.input, 'chat.docx')])
    const sources = inventory(f.input, join(f.state, 'blobs')), raw = sources.find(s => s.kind === 'docx')!
    const parsed = await parseMaterial(raw, join(f.state, 'blobs'), signal())
    assert.equal(parsed.source.coverage, 'complete'); assert.equal(parsed.assets.length, 1)
    assert.equal(parsed.source.regions[0]!.businessTime, undefined)
    assert.equal(parsed.source.regions[1]!.businessTime, '2026年10月20日 09:00')
    assert.equal(parsed.source.links[0]!.locator, 'P0002')
    assert.equal(parsed.assets[0]!.parents[0]!.locator, 'P0005')
    assert.equal(parsed.source.attachments[0]!.name, '原始SOP.docx')
    assert.equal(parsed.source.attachments[0]!.materialId, undefined)
    assert.ok(!JSON.stringify(parsed).includes('synthetic-secret'))
    writeFileSync(raw.blob, 'corrupted')
    await assert.rejects(() => parseMaterial(raw, join(f.state, 'blobs'), signal()), /哈希/)
  } finally { await f.service.close(); f.store.close() }
})
test('ZIP children retain their exact paths and are parsed without extracting arbitrary files', async () => {
  const f = fixture('zip'), blobs = join(f.state, 'snapshots')
  try {
    execFileSync('python3', ['-c', [
      'import io,stat,sys,zipfile',
      'nested=io.BytesIO()',
      'with zipfile.ZipFile(nested,"w") as z: z.writestr("表/记录.md","包内第二份可核对正文")',
      'with zipfile.ZipFile(sys.argv[1],"w") as z:',
      ' z.writestr("docs/说明.md","包内第一份可核对正文")',
      ' z.writestr("nested.zip",nested.getvalue())',
      ' z.writestr("../escape.txt","不得落盘")',
      ' z.writestr("/absolute.txt","不得落盘")',
      ' z.writestr("something.exe","不得执行")',
      ' link=zipfile.ZipInfo("alias.txt"); link.create_system=3; link.external_attr=(stat.S_IFLNK | 0o777)<<16',
      ' z.writestr(link,"/etc/passwd")',
    ].join('\n'), join(f.input, '资料.zip')])
    const original = inventory(f.input, blobs).find(source => source.kind === 'zip')!
    const result = await parseMaterial(original, blobs, signal())
    assert.equal(result.method, 'bounded-zip')
    assert.equal(result.source.regions.length, 0)
    assert.deepEqual(result.assets.map(item => item.parents[0]), [
      { sourceId: original.id, locator: 'zip:docs/说明.md' }, { sourceId: original.id, locator: 'zip:nested.zip!/表/记录.md' },
    ])
    for (const [i, child] of result.assets.entries()) {
      assert.equal((await parseMaterial(child, blobs, signal())).source.regions[0]!.text, '包内第' + (i ? '二' : '一') + '份可核对正文')
      assert.ok(result.source.attachments.some(item => item.materialId === child.id))
    }
    assert.ok(result.source.warnings.some(warning => warning.includes('异常路径或非普通文件')))
    assert.ok(result.source.warnings.some(warning => warning.includes('something.exe')))
    assert.equal(readdirSync(blobs).length, 4)
    assert.equal(bytesHash(readFileSync(original.blob)), original.hash)
  } finally { await f.service.close(); f.store.close() }
})
test('XLSX preserves cell locators and reports missing formula cache instead of inventing values', async () => {
  const f = fixture('xlsx')
  try {
    execFileSync('python3', ['-c', [
      'import sys,zipfile',
      'z=zipfile.ZipFile(sys.argv[1],"w")',
      'z.writestr("xl/workbook.xml",\'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="问题表" r:id="rId1"/></sheets></workbook>\')',
      'z.writestr("xl/_rels/workbook.xml.rels",\'<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>\')',
      'z.writestr("xl/worksheets/sheet1.xml",\'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>尚未实现自动编号</t></is></c><c r="C2"><f>1+1</f></c></row></sheetData></worksheet>\');z.close()'
    ].join('\n'), join(f.input, 'issues.xlsx')])
    const blobs = join(f.state, 'blobs'), source = inventory(f.input, blobs).find(s => s.kind === 'xlsx')!
    const result = await parseMaterial(source, blobs, signal())
    assert.equal(result.source.coverage, 'partial')
    assert.equal(result.source.regions[0]!.locator, '问题表!B2')
    assert.match(result.source.warnings.join(''), /缓存/)
  } finally { await f.service.close(); f.store.close() }
})
test('workflow generates five linked outputs with fixed inputs and idempotent submission, then survives reopening', async () => {
  const f = fixture('workflow')
  try {
    const started = f.service.start(f.request)
    assert.equal(f.service.start(f.request).id, started.id)
    await f.service.idle()
    const done = f.service.repository.get(f.project, started.id)!
    assert.equal(done.status, 'completed'); assert.equal(done.output!.artifacts[0]!.execution, 'not_run')
    assert.ok(Object.values(done.stages).every(s => s.done))
    assert.equal(done.evidence!.length, 1); assert.equal(done.knowledge![0]!.verification, 'candidate')
    assert.equal(f.service.repository.get('foreign', done.id), undefined)
    const pack = executionPack(done, [])
    assert.match(executionMarkdown(pack), /具体成果/); assert.match(executionMarkdown(pack), /固定输入/)
    await f.service.close()
    const reopened = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'execution') })
    try { assert.deepEqual(reopened.repository.get(f.project, done.id), done) } finally { await reopened.close() }
  } finally { await f.service.close(); f.store.close() }
})
test('incremental correction keeps old snapshots and review, exposes revised knowledge and affected artifacts', async () => {
  const f = fixture('incremental')
  try {
    const first = f.service.start(f.request); await f.service.idle()
    const old = f.service.repository.get(f.project, first.id)!, target = old.knowledge![0]!
    f.service.repository.review(f.project, old.id, { targetId: target.id, expectedDigest: digest(target),
      decision: 'confirm', actor: '本地业务人员', reason: '合成核读', evidenceIds: [old.evidence![0]!.id] })
    writeFileSync(join(f.input, 'correction.txt'), '负责人：更正，参验者由起草人在起草报告时选择，仍待复测。')
    const next = f.service.start({ ...f.request, key: 'incremental-2', parentRunId: old.id }); await f.service.idle()
    const revised = f.service.repository.get(f.project, next.id)!
    assert.equal(revised.status, 'completed')
    assert.ok(revised.diff!.changed.includes('dynamic-participants'))
    assert.equal(revised.knowledge![0]!.previousId, target.id)
    assert.equal(revised.knowledge![0]!.revision, 2)
    assert.equal(revised.knowledge![0]!.verification, 'candidate')
    assert.deepEqual(f.service.repository.get(f.project, old.id), old)
    assert.equal(f.service.repository.reviews(f.project, old.id).length, 1)
    assert.throws(() => f.service.repository.review(f.project, next.id, { targetId: target.id, expectedDigest: digest(target),
      decision: 'confirm', actor: '本地业务人员', reason: '不能确认过期版本', evidenceIds: [] }), /版本/)
  } finally { await f.service.close(); f.store.close() }
})
test('fabricated evidence, unsupported conflicts and model self-confirmation cannot publish', async () => {
  const f = fixture('validation')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, output = syntheticOutput(run)
    const fake = structuredClone(output); fake.knowledge[0]!.citations[0]!.quote = '虚构依据'
    assert.throws(() => validateOutput(fake, run), /未匹配/)
    const upgraded = JSON.parse(JSON.stringify(output)); upgraded.knowledge[0].verification = 'verified'
    assert.throws(() => validateOutput(upgraded, run), /自行确认/)
    const conflict = structuredClone(output); conflict.knowledge[0]!.kind = 'conflict'
    assert.throws(() => validateOutput(conflict, run), /双方证据/)
    const target = run.knowledge![0]!
    assert.throws(() => f.service.repository.review(f.project, run.id, { targetId: target.id, expectedDigest: digest(target), actor: '人',
      decision: 'confirm', reason: '无依据', evidenceIds: [] }), /必须提供证据/)
  } finally { await f.service.close(); f.store.close() }
})
test('collect-only run makes zero model calls; explicit promotion can complete from saved parsing checkpoints', async () => {
  const f = fixture('collect')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const collected = f.service.repository.get(f.project, started.id)!
    assert.equal(collected.status, 'partial'); assert.equal(collected.output, undefined); assert.equal(collected.calls.length, 0)
    const readCount = collected.reads.length
    f.service.resume(collected.id, { mode: 'model' }); await f.service.idle()
    const completed = f.service.repository.get(f.project, collected.id)!
    assert.equal(completed.status, 'completed'); assert.equal(completed.reads.length, readCount)
    assert.equal(completed.stages.parse!.attempts, 1)
  } finally { await f.service.close(); f.store.close() }
})
test('remote access failure preserves successful parsing and a precise permission gap', async () => {
  const f = fixture('remote')
  const reader = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'remote-execution'),
    linkReader: async () => ({ coverage: 'permission_required', regions: [], method: 'synthetic-read-denied', warnings: ['需要用户授权'] }) })
  try {
    writeFileSync(join(f.input, 'link.txt'), '相关材料：https://synthetic.feishu.cn/wiki/abc')
    const started = reader.start({ ...f.request, mode: 'collect' }); await reader.idle()
    const done = reader.repository.get(f.project, started.id)!
    assert.equal(done.status, 'partial'); assert.ok(done.sources.some(s => s.regions.some(r => r.text.includes('参验'))))
    assert.equal(done.reads.filter(r => r.url).length, 1)
    assert.equal(done.reads.find(r => r.url)!.coverage, 'permission_required')
    assert.ok(reader.gaps(done).length > 0)
  } finally { await reader.close(); await f.service.close(); f.store.close() }
})
test('project lease prevents paid concurrency across service instances and cancellation retains inputs', async () => {
  const f = fixture('lease')
  let entered = false
  const blocking = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'execution'), modelFactory: () => ({
    complete: async request => { entered = true; return new Promise((_ok, fail) => request.signal.addEventListener('abort', () => fail(new Error('abort')), { once: true })) }
  }) })
  try {
    const started = blocking.start(f.request)
    assert.throws(() => f.service.start({ ...f.request, key: 'second' }), /其他进程/)
    for (let i = 0; i < 100 && !entered; i++) await new Promise(r => setTimeout(r, 5))
    assert.ok(entered)
    blocking.cancel(started.id); await blocking.idle()
    const done = blocking.repository.get(f.project, started.id)!
    assert.equal(done.status, 'cancelled'); assert.ok(done.sources.length)
    assert.equal(done.output, undefined)
  } finally { await blocking.close(); await f.service.close(); f.store.close() }
})
test('unknown API calls are not automatically retried on resume, and keys/provider bodies are never persisted', async () => {
  const f = fixture('unknown')
  const paid = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'paid-execution'),
    configuration: () => ({ apiKey: 'synthetic-private-key', model: 'deepseek-chat', timeoutMs: 100 }),
    transport: async () => new Response('synthetic-private-key unsafe-error', { status: 500 }) })
  try {
    const started = paid.start(f.request); await paid.idle()
    const failed = paid.repository.get(f.project, started.id)!
    assert.equal(failed.status, 'waiting'); assert.equal(failed.calls.length, 1); assert.equal(failed.calls[0]!.status, 'unknown')
    assert.ok(!JSON.stringify(failed).includes('synthetic-private-key'))
    assert.throws(() => paid.resume(failed.id, { mode: 'model' }), /结果未知/)
    paid.resume(failed.id, { mode: 'model', retryUnknown: true }); await paid.idle()
    assert.equal(paid.repository.get(f.project, failed.id)!.calls.length, 2)
  } finally { await paid.close(); await f.service.close(); f.store.close() }
})
test('budget is enforced before a model request and a stalled response body can be cancelled', async () => {
  const f = fixture('budget')
  try {
    const start = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, start.id)!
    run.budget.maxTokens = 1
    assert.throws(() => enforceBudget(run, 2, 1), /预算/)
    run.budget.maxTokens = 100000
    const port = new DeepSeekPort(run, () => {}, () => ({ apiKey: 'synthetic-key', model: 'deepseek-chat', timeoutMs: 20 }),
      async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')) } })))
    const keepAlive = setInterval(() => {}, 10)
    try { await assert.rejects(() => port.complete({ id: 'stalled', instructions: '测试', payload: {}, signal: signal() }), /未取得完整/) }
    finally { clearInterval(keepAlive) }
    assert.equal(run.calls[0]!.status, 'unknown')
  } finally { await f.service.close(); f.store.close() }
})
test('compatible execution calls use the configured gateway and retain safe HTTP rejection diagnostics', async () => {
  const f = fixture('configured-gateway')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    const port = new DeepSeekPort(run, () => {}, () => ({ apiKey: 'synthetic-gateway-secret', provider: 'xai',
      model: 'grok-test', apiBase: 'https://gateway.example/v1', timeoutMs: 1000 }), async (url, init) => {
      assert.equal(String(url), 'https://gateway.example/v1/responses')
      assert.equal(JSON.parse(String(init!.body)).model, 'grok-test')
      return new Response('private provider error: synthetic-gateway-secret', { status: 429 })
    })
    await assert.rejects(() => port.complete({ id: 'rejected', instructions: 'test', payload: {}, signal: signal() }), /HTTP 429/)
    assert.equal(run.calls[0]!.status, 'failed'); assert.equal(run.calls[0]!.httpStatus, 429)
    assert.equal(run.calls[0]!.provider, 'xai'); assert.equal(run.calls[0]!.transport, 'injected_transport')
    assert.ok(!JSON.stringify(run).includes('synthetic-gateway-secret'))
    run.calls.push({ id: 'real-network', at: new Date().toISOString(), kind: 'structured-llm', status: 'succeeded',
      provider: 'xai', model: 'grok-test', transport: 'provider_network' })
    assert.equal(evaluateRun(run, { status: 'candidate', assertions: [] }).model.successfulCalls, 1)
  } finally { await f.service.close(); f.store.close() }
})
test('link policy refuses private targets, credential-bearing URLs and unrelated origins', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.2', '100.64.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1'])
    assert.equal(publicAddress(ip), false)
  assert.equal(publicAddress('8.8.8.8'), true)
  for (const url of ['http://127.0.0.1/x', 'https://user:pass@a.feishu.cn/docx/abc', 'https://example.com/x', 'file:///tmp/x'])
    await assert.rejects(() => validateLink(url))
  const result = await readLink('https://127.0.0.1/x', { profile: join(root, 'browser') }, signal())
  assert.equal(result.coverage, 'unreadable'); assert.equal(result.regions.length, 0)
})
class FixtureAdapter extends LlmAdapter {
  calls = 0
  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls++
    const block = this.calls === 1
      ? { type: 'tool-call' as const, id: ToolCallId('call-synthetic-1'), name: 'source_list', arguments: '{}' }
      : { type: 'text' as const, text: '已通过工具读取合成材料；业务结论仍待确认。' }
    yield { type: 'block-start', index: 0, blockType: block.type }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: this.calls === 1 ? 'tool-calls' : 'stop' } }
  }
}
test('real Harness loop invokes scoped tools, persists its session and resumes after context disposal', async () => {
  const f = fixture('harness')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!, adapter = new FixtureAdapter()
    let tools = 0
    const runtime = new HarnessRuntime(join(f.state, 'harness-sessions'), adapter, 'synthetic')
    const request = { run, prompt: '读取合成材料', signal: signal(), save: () => {},
      tools: [{ name: 'source_list', description: '合成材料清单', schema: z.object({}).strict(), execute: async () => { tools++; return { coverage: 'partial', warnings: ['合成测试'] } } }] }
    assert.match(await runtime.runStage(request), /仍待确认/)
    assert.equal(tools, 1); assert.equal(adapter.calls, 2); assert.ok(run.runtimeSessionId)
    assert.match(await runtime.runStage({ ...request, prompt: '从会话继续' }), /仍待确认/)
    assert.equal(adapter.calls, 3)
  } finally { await f.service.close(); f.store.close() }
})
test('HTTP investigation flow preserves project/CSRF boundaries, pins exports and bundles real snapshots', async () => {
  const f = fixture('http-new')
  const server = await startServer(f.database, f.project, 0, { execution: { inputRoot: f.input, state: join(f.state, 'http-execution'),
    modelFactory: run => ({ complete: async () => syntheticOutput(run) }) } })
  try {
    const html = await (await fetch(server.url + '/investigation?case=' + f.workCase.id)).text()
    const token = /name="token" value="([^"]+)"/.exec(html)![1]!
    const post = (path: string, fields: Record<string, string>) => fetch(server.url + path, { method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, ...fields }), redirect: 'manual' })
    const request = Object.fromEntries(Object.entries(f.request).map(([k, v]) => [k, String(v)]))
    assert.equal((await post('/investigation/start', { ...request, token: 'invalid' })).status, 400)
    const started = await post('/investigation/start', request)
    assert.equal(started.status, 303)
    const location = started.headers.get('location')!, runId = new URL(location, server.url).searchParams.get('run')!
    let done = false
    for (let i = 0; i < 100 && !done; i++) {
      const status = await (await fetch(server.url + '/investigation/status?run=' + runId)).json() as { status: string }
      done = !['queued', 'running'].includes(status.status)
      if (!done) await new Promise(r => setTimeout(r, 5))
    }
    assert.ok(done)
    const view = await (await fetch(server.url + location)).text()
    assert.match(view, /具体成果/); assert.match(view, /核对这条内容，记录是否认可/)
    const packId = /name="pack" value="([^"]+)"/.exec(view)![1]!
    const download = '/investigation/export.json?run=' + runId + '&pack=' + packId
    const pack = await (await fetch(server.url + download)).json() as ReturnType<typeof executionPack>
    assert.equal(pack.run.output!.knowledge[0]!.verification, 'candidate')
    const zip = await post('/investigation/export.zip', { runId, pack: packId, includeOriginals: 'yes' })
    assert.equal(zip.status, 200); assert.equal(zip.headers.get('content-type'), 'application/zip')
    const zipPath = join(f.state, 'proof.zip'); writeFileSync(zipPath, Buffer.from(await zip.arrayBuffer()))
    const names = execFileSync('python3', ['-c', 'import zipfile,sys;print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', zipPath], { encoding: 'utf8' })
    assert.match(names, /originals\//); assert.match(names, /parsed\//)
    const target = pack.run.knowledge![0]!
    assert.equal((await post('/investigation/review', { runId, targetId: target.id, expectedDigest: digest(target), actor: '本地用户',
      reason: '合成审阅', evidenceIds: JSON.stringify([pack.run.evidence![0]!.id]), decision: 'confirm' })).status, 303)
    assert.equal((await fetch(server.url + download)).status, 409)
    assert.equal((await fetch(server.url + '/demo/investigation?run=' + runId)).status, 404)
  } finally { await server.close(); await f.service.close(); f.store.close() }
})
test('evaluation distinguishes mechanical coverage, unreviewed baseline and missing real API execution', async () => {
  const f = fixture('evaluation')
  try {
    const started = f.service.start(f.request); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    const result = evaluateRun(run, { status: 'candidate', assertions: [{ id: 'dynamic', description: '候选基准', terms: ['起草', '参验'] }] })
    assert.equal(result.fiveOutputsPresent, true)
    assert.equal(result.verdict, 'not_run_with_real_model')
    assert.equal(result.assertions[0]!.semanticReview, 'required')
  } finally { await f.service.close(); f.store.close() }
})

for (const protocol of ['chat', 'responses'] as const) test('Harness ' + protocol + ' adapter makes real loop/tool turns through the common audited budget port', async () => {
  const f = fixture('harness-wire-' + protocol)
  let toolTurns = 0, structured = 0, protectedTools = true, attribution = false
  const worker = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'harness-execution'),
    configuration: () => ({ apiKey: 'synthetic-key', model: 'test-model', protocol, timeoutMs: 2000 }),
    transport: async (_url, init) => {
      const body = JSON.parse(String(init!.body)), headers = init!.headers as Record<string, string>
      assert.ok(String(_url).endsWith(protocol === 'responses' ? '/responses' : '/chat/completions'))
      if (protocol === 'responses') {
        assert.equal(body.messages, undefined); assert.equal(body.max_tokens, undefined); assert.equal(body.store, false)
        assert.equal(body.max_output_tokens, 8192)
      }
      attribution ||= Object.keys(headers).some(k => k !== 'Authorization' && k !== 'Content-Type')
      let message: unknown, finish = 'stop'
      if (body.response_format || body.text?.format) {
        structured++; message = { content: JSON.stringify(syntheticOutput(worker.repository.list(f.project)[0]!)) }
      } else {
        toolTurns++
        protectedTools &&= !body.tools.some((t: any) => /bash|write|send_message/.test(protocol === 'responses' ? t.name : t.function.name))
        if (toolTurns === 1) {
          message = { content: null, tool_calls: [{ id: 'call-wire-1', type: 'function',
            function: { name: 'source_search', arguments: JSON.stringify({ query: '参验', offset: 0 }) } }] }
          finish = 'tool_calls'
        } else {
          if (protocol === 'responses') {
            assert.ok(body.input.some((m: any) => m.type === 'function_call_output' && m.call_id === 'call-wire-1' && m.output.includes('sourceVersionId')))
            assert.ok(body.input.some((m: any) => m.type === 'reasoning' && m.encrypted_content === 'synthetic-reasoning'))
          } else assert.ok(body.messages.some((m: any) => m.role === 'tool' && m.content.includes('sourceVersionId')))
          message = { content: '本次已检索参验者记录；候选结论需业务确认。' }
        }
      }
      if (protocol === 'responses') {
        const m = message as any
        return Response.json({ status: 'completed', output: finish === 'tool_calls'
          ? [{ type: 'reasoning', id: 'reasoning-1', encrypted_content: 'synthetic-reasoning' },
            { type: 'function_call', id: 'fc-1', call_id: 'call-wire-1', name: m.tool_calls[0].function.name, arguments: m.tool_calls[0].function.arguments }]
          : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: m.content }] }],
          usage: { input_tokens: 100, output_tokens: 100 } })
      }
      return Response.json({ choices: [{ finish_reason: finish, message }], usage: { prompt_tokens: 100, completion_tokens: 100 } })
    } })
  try {
    const started = worker.start({ ...f.request, runtime: 'harness' }); await worker.idle()
    const run = worker.repository.get(f.project, started.id)!
    assert.equal(run.status, 'completed'); assert.equal(toolTurns, 2); assert.equal(structured, 3)
    assert.equal(run.calls.length, 5); assert.ok(run.calls.every(c => c.status === 'succeeded' && c.transport === 'injected_transport'))
    assert.ok(protectedTools); assert.ok(attribution)
    assert.ok(!JSON.stringify(run).includes('synthetic-key')); assert.ok(run.runtimeSessionId)
    assert.equal(evaluateRun(run, { status: 'candidate', assertions: [] }).verdict, 'not_run_with_real_model')
  } finally { await worker.close(); await f.service.close(); f.store.close() }
})
test('an interrupted persisted Run becomes waiting, with unknown paid intent retained and completed stages untouched', async () => {
  const f = fixture('recover')
  try {
    const started = f.service.start({ ...f.request, mode: 'collect' }); await f.service.idle()
    const run = f.service.repository.get(f.project, started.id)!
    run.status = 'running'
    run.calls.push({ id: 'interrupted-model', at: new Date().toISOString(), kind: 'structured-deepseek', status: 'started' })
    f.service.repository.save(run); await f.service.close()
    const restored = new Investigations(f.store, f.project, { inputRoot: f.input, state: join(f.state, 'execution') })
    try {
      const waiting = restored.repository.get(f.project, run.id)!
      assert.equal(waiting.status, 'waiting'); assert.equal(waiting.calls[0]!.status, 'unknown')
      assert.equal(waiting.stages.parse!.done, true)
      assert.throws(() => restored.resume(waiting.id, { mode: 'model' }), /结果未知/)
    } finally { await restored.close() }
  } finally { await f.service.close(); f.store.close() }
})

test('PDF text and rendered page assets retain page provenance for the OCR adapter', async t => {
  try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }) }
  catch { t.skip('Poppler is optional; missing dependency is reported as a material gap.'); return }
  const f = fixture('pdf')
  try {
    execFileSync('python3', ['-c', [
      'import sys',
      'stream=b"BT /F1 18 Tf 20 100 Td (Synthetic report draft) Tj ET"',
      'objects=[b"<< /Type /Catalog /Pages 2 0 R >>",b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",b"<< /Length "+str(len(stream)).encode()+b" >>\\nstream\\n"+stream+b"\\nendstream",b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]',
      'data=b"%PDF-1.4\\n";offsets=[0]',
      'for n,obj in enumerate(objects,1):offsets.append(len(data));data+=str(n).encode()+b" 0 obj\\n"+obj+b"\\nendobj\\n"',
      'start=len(data);data+=b"xref\\n0 6\\n0000000000 65535 f \\n"+b"".join(("%010d 00000 n \\n"%offset).encode() for offset in offsets[1:]);data+=b"trailer\\n<< /Size 6 /Root 1 0 R >>\\nstartxref\\n"+str(start).encode()+b"\\n%%EOF";open(sys.argv[1],"wb").write(data)'
    ].join('\n'), join(f.input, 'report.pdf')])
    const blobs = join(f.state, 'pdf-blobs'), pdf = inventory(f.input, blobs).find(s => s.kind === 'pdf')!
    const result = await parseMaterial(pdf, blobs, signal())
    assert.ok(result.source.regions.some(r => r.locator.startsWith('page:1/') && r.text.includes('report draft')))
    assert.equal(result.assets.length, 1); assert.equal(result.assets[0]!.parents[0]!.locator, 'page:1/render')
    assert.equal(result.source.coverage, 'partial')
  } finally { await f.service.close(); f.store.close() }
})
