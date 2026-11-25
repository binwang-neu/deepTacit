import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { DatabaseSync } from 'node:sqlite'
import type { Store } from '../src/app/store.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { TacitProviderAdapter, type ProviderHost } from '../src/tacit/domain/provider.ts'
import { ProviderTrace, contentTypeKind, providerFault, type SafeTransportDiagnostic } from '../src/tacit/provider-diagnostics.ts'
import { postModel } from '../src/tacit/provider-transport.ts'
import type { ModelConfig } from '../src/tacit/deepseek.ts'

const secret = 'diagnostics-never-persist-this-secret'
const malicious = 'untrusted-message-stack-header-event-and-reason'
const endpoint = 'https://example.invalid/v1/responses'
const config: ModelConfig = { apiKey: secret, model: 'offline-model', provider: 'compatible', protocol: 'responses', apiBase: 'https://example.invalid/v1', timeoutMs: 500 }
const request = (): GenerateOptions => ({ provider: 'tacit', model: config.model, sessionId: SessionId('offline-diagnostics-session'), maxTokens: 32,
  messages: [createUserMessage({ content: [{ type: 'text', text: 'Synthetic diagnostics only' }], source: { kind: 'user' } })] })
const completed = (usage: unknown = { input_tokens: 11, output_tokens: 3 }) => ({ id: 'offline-response', status: 'completed', output: [
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OFFLINE_OK' }] }], ...(usage !== undefined ? { usage } : {}) })
const terminal = (response = completed()) => 'data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n'
const sse = (text: string, contentType: string | null = 'text/event-stream') => new Response(new TextEncoder().encode(text), contentType === null ? {} : { headers: { 'content-type': contentType } })
const networkGuard = vi.fn(() => { throw new Error('Real network is forbidden by this test') })
beforeEach(() => { networkGuard.mockClear(); vi.stubGlobal('fetch', networkGuard) })
afterEach(() => { expect(networkGuard).not.toHaveBeenCalled(); vi.unstubAllGlobals() })
function fixture(transport: typeof fetch, settings: Partial<ModelConfig> = {}) {
  const db = new DatabaseSync(':memory:'); let depth = 0
  const store = { db, close: () => db.close(), atomic<T>(fn: () => T): T {
    const name = 'offline_' + depth++; db.exec('SAVEPOINT ' + name)
    try { const value = fn(); db.exec('RELEASE ' + name); return value }
    catch (error) { db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name); throw error }
    finally { depth-- }
  } } as unknown as Store
  const ledger = new BudgetLedger(store)
  ledger.configure({ id: 'offline-budget', caseId: 'offline-case', maxCalls: 10, maxInputTokens: 100000, maxOutputTokens: 10000 })
  const host: ProviderHost = { configuration: () => ({ ...config, ...settings }), ledger, transport,
    attribution: sessionId => ({ caseId: 'offline-case', budgetId: 'offline-budget', sessionId }), attachments: { readImage: async () => { throw new Error('No real attachments permitted') } } }
  const adapter = new TacitProviderAdapter(host)
  return { store, ledger, host, adapter, call: () => ledger.calls('offline-case')[0]!, close: () => store.close() }
}
async function collect(adapter: TacitProviderAdapter, options = request()) { const chunks: StreamChunk[] = []; for await (const chunk of adapter.stream(options)) chunks.push(chunk); return chunks }
function diagnostic(f: ReturnType<typeof fixture>): SafeTransportDiagnostic { return (f.call().diagnostic as { transport: SafeTransportDiagnostic }).transport }
async function expectUnknown(f: ReturnType<typeof fixture>, options = request()) {
  let error: unknown
  try { await collect(f.adapter, options) } catch (value) { error = value }
  expect(error).toMatchObject({ failure: { code: f.call().completionStatus ? 'PROVIDER_INCOMPLETE' : 'CALL_RESULT_UNKNOWN' } })
  expect(f.call().state).toBe('unknown')
  const exposed = [JSON.stringify(f.ledger.calls('offline-case')), String(error), (error as Error).stack, JSON.stringify(error)].join('\n')
  expect(exposed).not.toContain(secret); expect(exposed).not.toContain(malicious)
  return diagnostic(f)
}

test('first abort source is independently observed, never inferred from an arbitrary reason name', () => {
  const deadline = new AbortController(), parent = new AbortController(); let now = 100
  const trace = new ProviderTrace({ deadlineMs: 45000, deadlineSignal: deadline.signal, parentSignal: parent.signal, clock: () => now })
  parent.abort({ kind: 'user', name: 'TimeoutError', message: secret, stack: malicious }); deadline.abort(new Error(secret)); now = 124.6
  expect(trace.snapshot()).toMatchObject({ code: 'parent_cancel', firstAbortSource: 'parent', parentCancelKind: 'user', actualElapsedMs: 25, deadlineMs: 45000 })
  expect(JSON.stringify(trace.snapshot())).not.toContain(secret); trace.dispose()
  const otherDeadline = new AbortController(), otherParent = new AbortController()
  const other = new ProviderTrace({ deadlineMs: 45000, deadlineSignal: otherDeadline.signal, parentSignal: otherParent.signal })
  otherDeadline.abort({ name: malicious }); otherParent.abort({ kind: 'hook' })
  expect(other.snapshot()).toMatchObject({ code: 'timeout', firstAbortSource: 'deadline' }); expect(other.snapshot().parentCancelKind).toBeUndefined(); other.dispose()
})

test.each(['user', 'parent', 'disposed', 'hook', malicious])('parent cancellation reason %s is reduced to a fixed safe kind', kind => {
  const parent = new AbortController(); parent.abort({ kind, message: secret, deeplyNested: { value: malicious } })
  const trace = new ProviderTrace({ deadlineMs: 45000, deadlineSignal: new AbortController().signal, parentSignal: parent.signal })
  expect(trace.snapshot()).toMatchObject({ code: 'parent_cancel', parentCancelKind: kind === malicious ? 'other' : kind })
  expect(JSON.stringify(trace.snapshot())).not.toContain(malicious); trace.dispose()
})

test('disabled deadline permits a completed stream after 120 seconds and settles actual elapsed time', async () => {
  vi.useFakeTimers()
  const encoder = new TextEncoder()
  let timer: ReturnType<typeof setTimeout> | undefined
  const f = fixture(async () => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(encoder.encode('data: {"type":"response.created"}\n\n'))
    timer = setTimeout(() => {
      controller.enqueue(encoder.encode('data: ' + JSON.stringify({ type: 'response.completed', response: {
        id: 'long-stream', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'completed after 150 seconds' }] }],
        usage: { input_tokens: 10, output_tokens: 5 },
      } }) + '\n\n'))
      controller.close()
    }, 150000)
  }, cancel() { clearTimeout(timer) } })), { timeoutMs: 0 })
  const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
  try {
    const pending = collect(f.adapter)
    await vi.advanceTimersByTimeAsync(120001)
    expect(f.call().state).toBe('dispatched')
    await vi.advanceTimersByTimeAsync(30000)
    const chunks = await pending
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'completed after 150 seconds' }))
    expect(f.call()).toMatchObject({ state: 'settled', inputTokens: 10, outputTokens: 5 })
    expect(f.call().elapsedMs).toBeGreaterThanOrEqual(150000)
    expect(timeoutSpy).not.toHaveBeenCalled()
  } finally { timeoutSpy.mockRestore(); clearTimeout(timer); vi.useRealTimers(); f.close() }
})

test('disabled deadline still honors manual parent cancellation and retains an unknown charge', async () => {
  const parent = new AbortController()
  let cancelled = false
  const f = fixture(async () => {
    setTimeout(() => parent.abort({ kind: 'user' }), 5)
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: {"type":"response.created"}\n\n')) },
      cancel() { cancelled = true } }))
  }, { timeoutMs: 0 })
  try {
    const trace = await expectUnknown(f, { ...request(), signal: parent.signal })
    expect(trace).toMatchObject({ code: 'parent_cancel', firstAbortSource: 'parent', deadlineMs: 0, parentCancelKind: 'user' })
    expect(cancelled).toBe(true)
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
  } finally { f.close() }
})

test('timeout and parent abort remain unknown but are distinguishable without changing conservative elapsed reservation', async () => {
  for (const source of ['deadline', 'parent'] as const) {
    const controller = new AbortController(); let cancelled = false, calls = 0
    const f = fixture(async () => { calls++; if (source === 'parent') setTimeout(() => controller.abort({ kind: 'parent', message: secret }), 5)
      return new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('data: {"type":"response.created"}\n\n')) }, cancel() { cancelled = true } }))
    }, { timeoutMs: source === 'deadline' ? 25 : 45000 })
    try {
      const trace = await expectUnknown(f, { ...request(), signal: controller.signal })
      expect(trace).toMatchObject({ code: source === 'deadline' ? 'timeout' : 'parent_cancel', stage: 'sse_read', firstAbortSource: source, contentType: 'missing', headersObserved: true })
      expect(trace.actualElapsedMs).toBeLessThan(2000); expect(trace.bytesReceived).toBeGreaterThan(0); expect(cancelled).toBe(true)
      expect(f.call().elapsedMs).toBe(source === 'deadline' ? 25 : 45000)
      expect(f.call().inputTokens).toBeGreaterThan(0); expect(f.call().outputTokens).toBe(32)
      await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } }); expect(calls).toBe(1)
    } finally { f.close() }
  }
})

test('pre-aborted arbitrary parent reason never dispatches or creates a ledger charge and does not escape', async () => {
  let dispatches = 0
  const f = fixture(async () => { dispatches++; throw new Error('must never dispatch') })
  const controller = new AbortController(); controller.abort(new Error(secret + malicious))
  try {
    let error: unknown; try { await collect(f.adapter, { ...request(), signal: controller.signal }) } catch (value) { error = value }
    expect(error).toMatchObject({ failure: { code: 'ABORTED' } }); expect(String(error)).not.toContain(secret)
    expect(dispatches).toBe(0); expect(f.ledger.calls('offline-case')).toHaveLength(0)
  } finally { f.close() }
})

test.each([null, 'text/plain', 'text/event-stream'])('single-branch byte tap counts actual headerless/probed/replayed bytes once (%s)', async contentType => {
  const body = ': keepalive\n\ndata: {"type":"response.created"}\n\n' + terminal()
  const deadline = new AbortController(), trace = new ProviderTrace({ deadlineMs: 1000, deadlineSignal: deadline.signal })
  try {
    const raw = await postModel(endpoint, secret, '{"stream":true}', deadline.signal, async () => sse(body, contentType), {}, trace)
    expect(JSON.parse(raw).status).toBe('completed')
    expect(trace.snapshot()).toMatchObject({ bytesReceived: Buffer.byteLength(body), contentType: contentType === null ? 'missing' : contentType === 'text/plain' ? 'plain' : 'sse', terminalObserved: true, lastEventKind: 'completed' })
    expect(trace.snapshot().headersObserved).toBe(true); expect(trace.snapshot().firstByteAtMs).toBeDefined(); expect(trace.snapshot().lastByteAtMs).toBeDefined()
  } finally { trace.dispose() }
})

test.each([['framing_probe', ''], ['json_read', '{"partial":']] as const)('deadline identifies stalled %s without persisting arbitrary cancellation text', async (stage, prefix) => {
  const f = fixture(async () => new Response(new ReadableStream({ start(controller) { if (prefix) controller.enqueue(new TextEncoder().encode(prefix)) } })), { timeoutMs: 20 })
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'timeout', stage, firstAbortSource: 'deadline' }) } finally { f.close() }
})

test('byte tap is lossless and single-counted across split UTF-8, framing and replay without clone or tee', async () => {
  const text = ': 合成心跳\n\n' + terminal(), bytes = new TextEncoder().encode(text)
  let offset = 0
  const body = new ReadableStream<Uint8Array>({ pull(controller) { if (offset === bytes.length) return controller.close(); controller.enqueue(bytes.slice(offset, offset += Math.min(2, bytes.length - offset))) } })
  body.tee = () => { throw new Error('tee is forbidden') }
  const response = new Response(body); response.clone = () => { throw new Error('clone is forbidden') }
  const trace = new ProviderTrace({ deadlineMs: 1000, deadlineSignal: new AbortController().signal })
  try {
    const raw = await postModel(endpoint, secret, '{"stream":true}', new AbortController().signal, async () => response, {}, trace)
    expect(JSON.parse(raw).output[0].content[0].text).toBe('OFFLINE_OK')
    expect(trace.snapshot()).toMatchObject({ bytesReceived: bytes.length, terminalObserved: true, contentType: 'missing' })
  } finally { trace.dispose() }
})

test('headerless completed output without usage stays unknown with safe settlement-stage diagnostics', async () => {
  const noUsage = completed(); delete (noUsage as { usage?: unknown }).usage
  const f = fixture(async () => sse(terminal(noUsage), null))
  try {
    await collect(f.adapter)
    expect(f.call()).toMatchObject({ state: 'unknown', diagnostic: { reason: 'Provider omitted authoritative usage' } })
    expect(diagnostic(f)).toMatchObject({ code: 'incomplete', stage: 'ledger_settle', terminalObserved: true })
    expect(f.call().settledAt).toBeUndefined(); expect(f.call().outputTokens).toBe(32)
  } finally { f.close() }
})

test.each([
  ['json_parse', 'invalid_json', () => new Response('{"broken":', { headers: { 'content-type': 'application/json' } })],
  ['wire_validate', 'invalid_response', () => Response.json({ status: 'completed', output: [] })],
  ['sse_read', 'invalid_json', () => sse('data: {broken}\n\n')],
  ['sse_read', 'incomplete', () => sse('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')],
  ['sse_read', 'stream_failed', () => sse('data: {"type":"response.failed","response":{"error":{"message":"' + malicious + '"}}}\n\n')],
  ['sse_read', 'incomplete', () => sse('event: response.incomplete\n\n')],
  ['sse_read', 'invalid_response', () => sse(terminal({ ...completed(), status: 'incomplete' }))],
  ['json_read', 'limit', () => new Response('x'.repeat(1000001), { headers: { 'content-type': 'application/json' } })],
  ['sse_read', 'limit', () => sse('data: ' + 'x'.repeat(1000001) + '\n\n')],
  ['framing_probe', 'invalid_response', () => new Response(new TextEncoder().encode('<html>' + malicious))],
] as const)('safe classification for stage %s / code %s', async (stage, code, response) => {
  const f = fixture(async () => response())
  try { expect(await expectUnknown(f)).toMatchObject({ stage, code }) } finally { f.close() }
})

test('network failures retain only fixed category even when message, stack, name and cause contain secrets', async () => {
  const error = new Error(secret, { cause: { code: 'ECONNRESET', message: malicious, arbitrary: { secret } } }); error.name = malicious; error.stack = secret
  const f = fixture(async () => { throw error })
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'network_error', stage: 'fetch_headers', bytesReceived: 0, headersObserved: false }) } finally { f.close() }
})

test.each(['context_length_exceeded', 'rate_limit_exceeded', 'upstream_error'])('SSE errors retain whitelisted code %s without implying known billing or enabling retries', async code => {
  const f = fixture(async () => sse('data: ' + JSON.stringify({ type: 'error', error: { code, message: malicious, detail: secret.slice(0, 10) } }) + '\n\n'))
  try {
    expect(await expectUnknown(f)).toMatchObject({ code: 'stream_failed', providerErrorCode: code, terminalObserved: true })
    expect(f.call().state).toBe('unknown')
    expect(JSON.stringify(f.ledger.calls('offline-case'))).not.toContain(malicious)
    expect(JSON.stringify(f.adapter.providerRetryPolicy())).not.toContain('CALL_RESULT_UNKNOWN')
  } finally { f.close() }
})

test('SSE error diagnostics discard arbitrary codes and never evaluate hostile properties', () => {
  const trace = new ProviderTrace({ deadlineMs: 0, deadlineSignal: new AbortController().signal })
  try {
    trace.providerError({ error: { code: malicious, type: secret, message: secret } })
    expect(trace.snapshot().providerErrorCode).toBeUndefined()
    trace.providerError({ get error() { throw new Error(secret) } })
    expect(trace.snapshot().providerErrorCode).toBeUndefined()
    trace.providerError({ response: { error: { type: 'context_length_exceeded', message: malicious } } })
    expect(trace.snapshot().providerErrorCode).toBe('context_length_exceeded')
    expect(JSON.stringify(trace.snapshot())).not.toContain(malicious)
  } finally { trace.dispose() }
})

test('body read rejection is safely classified as network_error rather than leaking its error', async () => {
  const f = fixture(async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(secret + malicious)) } }), { headers: { 'content-type': 'text/event-stream' } }))
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'network_error', stage: 'sse_read' }) } finally { f.close() }
})

test('HTTP 5xx retains safe status and byte count but remains unknown and non-retryable', async () => {
  const f = fixture(async () => Response.json({ error: { message: secret, code: malicious } }, { status: 503, headers: { 'x-request-id': secret, 'x-untrusted-header': malicious } }))
  try {
    expect(await expectUnknown(f)).toMatchObject({ code: 'provider_http', httpStatus: 503, contentType: 'json', stage: 'json_read' })
    expect(diagnostic(f).bytesReceived).toBeGreaterThan(0)
    expect(JSON.stringify(f.adapter.providerRetryPolicy())).not.toContain('CALL_RESULT_UNKNOWN')
  } finally { f.close() }
})

test('HTTP rejection keeps existing safe quota diagnostic and rejected ledger semantics', async () => {
  const f = fixture(async () => Response.json({ error: { code: 'insufficient_quota', message: secret } }, { status: 429 }))
  try { await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'ACCOUNT_QUOTA' } }); expect(f.call()).toMatchObject({ state: 'rejected', inputTokens: 0, outputTokens: 0, diagnostic: { category: 'quota', httpStatus: 429, code: 'insufficient_quota' } }) } finally { f.close() }
})

test('unknown event names and media headers are never recorded verbatim', async () => {
  const f = fixture(async () => sse('event: ' + malicious + '\ndata: {"type":"' + malicious + '"}\n\n'))
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'incomplete', lastEventKind: 'other' }) } finally { f.close() }
  const other = fixture(async () => new Response('ignored', { headers: { 'content-type': 'application/' + malicious } }))
  try { expect(await expectUnknown(other)).toMatchObject({ code: 'invalid_response', contentType: 'other' }) } finally { other.close() }
  expect(contentTypeKind('application/' + secret + '+json')).toBe('json')
})

test('known credential echo in ignored SSE metadata is rejected without persisting the echo', async () => {
  const f = fixture(async () => sse('data: {"type":"' + secret + '"}\n\n' + terminal()))
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'invalid_response', stage: 'sse_read' }) } finally { f.close() }
})

test('host input observer failure is not mislabeled as a provider/network failure', async () => {
  let transportCalls = 0
  const f = fixture(async () => { transportCalls++; return Response.json(completed()) })
  f.host.observeInput = () => { throw new Error(secret + malicious) }
  try { expect(await expectUnknown(f)).toMatchObject({ code: 'unknown', stage: 'prepare', headersObserved: false }); expect(transportCalls).toBe(0) } finally { f.close() }
})

test('trace snapshots reject runtime enum injection and never serialize arbitrary errors or inherited/getter properties', () => {
  const trace = new ProviderTrace({ deadlineMs: 100, deadlineSignal: new AbortController().signal, clock: () => 10 })
  trace.stage(malicious as never); trace.headers(503, malicious as never); trace.event(malicious as never); trace.fail(malicious as never)
  const hostile = new Error(secret); Object.defineProperty(hostile, 'code', { get() { throw new Error(malicious) } })
  const snapshot = trace.snapshot(hostile)
  expect(snapshot).toMatchObject({ stage: 'prepare', contentType: 'other', lastEventKind: 'other', code: 'unknown' }); expect(JSON.stringify(snapshot)).not.toContain(secret)
  expect(trace.snapshot(providerFault('limit', secret)).code).toBe('limit'); trace.dispose()
})

test.each(['max_output_tokens', 'content_filter', 'unrecognized-private-detail'])('terminal incomplete preserves safe reason and authoritative usage (%s)', async reason => {
  const f = fixture(async () => sse('event: response.incomplete\ndata: ' + JSON.stringify({ type: 'response.incomplete', response: {
    id: 'response-incomplete', status: 'incomplete', incomplete_details: { reason },
    usage: { input_tokens: 42, output_tokens: 19 }, error: { message: malicious }, output: [],
  } }) + '\n\n'))
  try {
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: reason === 'max_output_tokens' ? 'MODEL_OUTPUT_LIMIT' : 'PROVIDER_INCOMPLETE' } })
    expect(f.call()).toMatchObject({ state: 'settled', completionStatus: 'incomplete', inputTokens: 42, outputTokens: 19,
      diagnostic: { terminal: { reason: reason === 'unrecognized-private-detail' ? 'unknown' : reason, responseId: 'response-incomplete' } } })
    expect(f.call().result).toBeUndefined()
    expect(JSON.stringify(f.call())).not.toContain(malicious)
    expect(JSON.stringify(f.call())).not.toContain('unrecognized-private-detail')
  } finally { f.close() }
})

test('terminal incomplete without usage retains unknown billing but records definite execution outcome', async () => {
  const f = fixture(async () => sse('data: ' + JSON.stringify({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }) + '\n\n'))
  try {
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'MODEL_OUTPUT_LIMIT' } })
    expect(f.call()).toMatchObject({ state: 'unknown', completionStatus: 'incomplete', outputTokens: 32 })
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
  } finally { f.close() }
})

test('network diagnostics retain only an allowlisted cause code, never arbitrary addresses or messages', () => {
  const trace = new ProviderTrace({ deadlineMs: 0, deadlineSignal: new AbortController().signal })
  try {
    const diagnostic = trace.snapshot({ cause: { code: 'ECONNRESET', message: malicious, address: secret } })
    expect(diagnostic).toMatchObject({ code: 'network_error', networkCode: 'ECONNRESET' })
    expect(JSON.stringify(diagnostic)).not.toContain(malicious)
    expect(JSON.stringify(diagnostic)).not.toContain(secret)
  } finally { trace.dispose() }
})

test('truncated tool stream records delta bytes separately from transport framing without retaining arguments', async () => {
  const delta = '业务判断:' + malicious
  const events = [
    { type: 'response.created' },
    { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', name: 'tacit_skill_check_save_batch', arguments: malicious } },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}' },
  ]
  const wire = events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
  const f = fixture(async () => sse(wire), { timeoutMs: 0 })
  try {
    const d = await expectUnknown(f)
    expect(d).toMatchObject({ code: 'incomplete', terminalObserved: false, lastEventKind: 'tool_delta', streamEventCount: 4,
      toolCallCount: 1, toolArgumentDeltaBytes: Buffer.byteLength(delta) + 2, largestToolArgumentBytes: Buffer.byteLength(delta) + 2,
      toolArgumentDoneCount: 0, lastReviewTool: 'checkpoint_save' })
    expect(d.bytesReceived).toBe(Buffer.byteLength(wire)); expect(d.bytesReceived).toBeGreaterThan(d.toolArgumentDeltaBytes!)
    expect(f.ledger.calls('offline-case')).toHaveLength(1)
  } finally { f.close() }
})

test('tool done does not authorize executing unfinished output; tool names reduce to fixed enum and counters are bounded', async () => {
  const wire = [
    { type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', name: malicious } },
    { type: 'response.function_call_arguments.delta', output_index: 2, delta: malicious },
    { type: 'response.function_call_arguments.done', output_index: 2, arguments: malicious },
  ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
  const f = fixture(async () => sse(wire))
  try {
    const d = await expectUnknown(f)
    expect(d).toMatchObject({ toolCallCount: 1, toolArgumentDoneCount: 1, lastReviewTool: 'other', terminalObserved: false })
  } finally { f.close() }
  const trace = new ProviderTrace({ deadlineMs: 0, deadlineSignal: new AbortController().signal })
  for (let i = 0; i < 200; i++) trace.toolEvent('start', i, malicious)
  trace.toolEvent('delta', malicious, undefined, Infinity)
  expect(trace.snapshot()).toMatchObject({ toolCallCount: 128, toolTrackingLimited: true, lastReviewTool: 'other', toolArgumentDeltaBytes: 0 })
  expect(JSON.stringify(trace.snapshot())).not.toContain(malicious); trace.dispose()
})

test.each([
  ['empty_output', []],
  ['unsupported_output_type', [{ type: malicious }]],
  ['item_incomplete', [{ type: 'message', status: 'in_progress' }]],
  ['invalid_text_or_refusal', [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: malicious }] }]],
  ['invalid_tool_call', [{ type: 'function_call', call_id: 'fixture', name: malicious, arguments: {} }]],
] as const)('wire validation records fixed %s without accepting or persisting provider payload', async (reason, output) => {
  const f = fixture(async () => Response.json({ status: 'completed', output, usage: { input_tokens: 11, output_tokens: 3 } }))
  try {
    expect(await expectUnknown(f)).toMatchObject({ code: 'invalid_response', stage: 'wire_validate', wireFailureReason: reason })
    expect(f.call().state).toBe('unknown')
  } finally { f.close() }
})
