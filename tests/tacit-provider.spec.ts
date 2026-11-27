import { wireRequest } from '../src/tacit/llm-protocol.ts'
import { test, expect, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, createAssistantMessage, createToolResultMessage, ToolCallId, type GenerateOptions, type StreamChunk, attributionHeaders } from '@deepseek-ai/dsh-llm'
import { Store } from '../src/app/store.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { TacitProviderAdapter, type ProviderHost } from '../src/tacit/domain/provider.ts'
import { transient } from '../src/executor/dsh.ts'
import type { ModelConfig } from '../src/tacit/deepseek.ts'
import { engineeringMethodCatalog, SKILL_TRIAL_ENVIRONMENT } from '../src/tacit/skills/methods.ts'
import { handoffPage } from '../src/tacit/domain/handoff.ts'

const config: ModelConfig = { apiKey: 'test-provider-secret', model: 'test-model', provider: 'xai',
  apiBase: 'https://example.invalid/v1', protocol: 'responses', timeoutMs: 1000, supportsImages: true }
const options = (): GenerateOptions => ({ provider: 'tacit', model: 'test-model', sessionId: SessionId('worker-ticket'), maxTokens: 100,
  messages: [createUserMessage({ content: [{ type: 'text', text: '恢复生产流程' }], source: { kind: 'user' } })] })
async function collect(adapter: TacitProviderAdapter, request = options()) { const items: StreamChunk[] = []; for await (const item of adapter.stream(request)) items.push(item); return items }
function fixture(transport: typeof fetch) {
  const root = mkdtempSync(join(tmpdir(), 'tacit-provider-')), store = new Store(join(root, 'orchestrator.sqlite')), ledger = new BudgetLedger(store)
  ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 100000, maxOutputTokens: 10000 })
  const host: ProviderHost = { configuration: () => config, ledger, transport,
    attribution: sessionId => ({ budgetId: 'budget', caseId: 'case', ticketId: 'ticket', assignmentId: 'assignment', sessionId }),
    attachments: { readImage: async () => { throw new Error('No attachments') } } }
  return { store, ledger, host, adapter: new TacitProviderAdapter(host), close() { store.close(); rmSync(root, { recursive: true, force: true }) } }
}
const response = (output: unknown[]) => Response.json({ id: 'response-id', status: 'completed', output,
  usage: { input_tokens: 120, output_tokens: 25 } })

test('skill delivery observer receives the inspected outbound Responses tool text, rather than the unredacted tool history', async () => {
  let actual: any, observed: { toolCallId: string; text: string }[] = []
  const f = fixture(async (_url, init) => { actual = JSON.parse(String(init?.body)); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已收到' }] }]) })
  try {
    f.host.observeInput = (_call, _options, outbound) => { observed = outbound }
    await collect(f.adapter, { ...options(), messages: [createToolResultMessage({ callId: ToolCallId('load'), isError: false, content: [{ type: 'text', text: 'password: not-for-model' }] })] })
    expect(observed).toEqual([{ toolCallId: 'load', text: actual.input.find((item: any) => item.type === 'function_call_output').output }])
    expect(observed[0]!.text).not.toContain('not-for-model')
    expect(f.ledger.calls('case')[0]!.state).toBe('settled')
  } finally { f.close() }
})

test('engineering method review pages reach the actual Responses request and observer unchanged', async () => {
  let actual: any, observed: { toolCallId: string; text: string }[] = []
  const f = fixture(async (_url, init) => { actual = JSON.parse(String(init?.body)); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已核读方法' }] }]) })
  try {
    const method = engineeringMethodCatalog()[0]!
    const page = handoffPage({ engineeringMethods: [method], trialEnvironment: SKILL_TRIAL_ENVIRONMENT,
      spec: { procedure: { engineeringMethods: [{ contractId: method.id, digest: method.digest }] } } }, 0, 8000)
    const text = JSON.stringify(page)
    f.host.observeInput = (_call, _options, outbound) => { observed = outbound }
    await collect(f.adapter, { ...options(), messages: [createToolResultMessage({ callId: ToolCallId('methods'), isError: false, content: [{ type: 'text', text }] })] })
    expect(actual.input.find((item: any) => item.type === 'function_call_output').output).toBe(text)
    expect(observed).toEqual([{ toolCallId: 'methods', text }])
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'settled' })
  } finally { f.close() }
})

test('case budget serializes reservations and retains unknown charges across recovery', () => {
  const f = fixture(fetch)
  try {
    f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 3, maxInputTokens: 100, maxOutputTokens: 100 })
    const attribution = { ...f.host.attribution('worker-ticket'), callId: 'call-1' }
    f.ledger.reserve(attribution, 70, 70)
    expect(() => f.ledger.reserve({ ...attribution, callId: 'call-2' }, 40, 40)).toThrow(/exhausted/)
    f.ledger.dispatch('call-1', 'tacit', 'test-model'); f.ledger.recover()
    expect(f.ledger.call('call-1')).toMatchObject({ state: 'unknown', inputTokens: 70, outputTokens: 70 })
    expect(() => f.ledger.reserve({ ...attribution, callId: 'call-2' }, 1, 1)).toThrow(/unresolved provider result/)
    f.ledger.authorizeUnknownRetry('call-1', 'local-human', '已核查提供商状态，保留未知费用并允许再次付费尝试')
    expect(() => f.ledger.reserve({ ...attribution, callId: 'call-2' }, 40, 40)).toThrow(/exhausted/)
    expect(f.ledger.call('call-1')).toMatchObject({ state: 'unknown', inputTokens: 70, retryAuthorization: { actor: 'local-human' } })
    expect(() => f.ledger.settle('call-1', 0, 0)).toThrow(/state transition/)
    expect(() => f.ledger.configure({ id: 'budget', caseId: 'other', maxCalls: 1, maxInputTokens: 1, maxOutputTokens: 1 })).toThrow(/another case/)
  } finally { f.close() }
})

test('Responses tool continuation replays durable reasoning metadata without in-memory Run calls', async () => {
  const requests: { endpoint: string; body: any; headers: Headers }[] = []
  const f = fixture(async (url, init) => {
    requests.push({ endpoint: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) })
    return response([{ type: 'reasoning', id: 'reason-1', encrypted_content: 'opaque-provider-reasoning' },
      { type: 'function_call', call_id: 'tool-call', name: 'tacit_read', arguments: '{"sourceId":"s"}', status: 'completed' }])
  })
  try {
    const chunks = await collect(f.adapter)
    expect(requests[0]!.endpoint).toBe('https://example.invalid/v1/responses')
    expect(requests[0]!.body.store).toBe(false)
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer ' + config.apiKey)
    for (const [key, value] of Object.entries(attributionHeaders())) expect(requests[0]!.headers.get(key)).toBe(value)
    const finish = chunks.at(-1)!
    if (finish.type !== 'finish') throw new Error('Missing finish')
    const persisted = JSON.parse(JSON.stringify(finish.replayState))
    const restored = new TacitProviderAdapter(f.host)
    await collect(restored, { ...options(), messages: [...options().messages,
      createAssistantMessage({ content: [{ type: 'tool-call', id: ToolCallId('tool-call'), name: 'tacit_read', arguments: '{"sourceId":"s"}' }],
        source: { provider: 'tacit', model: 'test-model', replayState: persisted } }),
      createToolResultMessage({ content: [{ type: 'text', text: '原始记录' }], callId: ToolCallId('tool-call'), isError: false })] })
    expect(requests[1]!.body.input).toContainEqual({ type: 'reasoning', id: 'reason-1', encrypted_content: 'opaque-provider-reasoning' })
    expect(requests[1]!.body.input).toContainEqual({ type: 'function_call_output', call_id: 'tool-call', output: '原始记录' })
    expect(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_model_call WHERE state='settled'").get()!.n).toBe(2)
    expect(f.ledger.calls('case')[0]).toMatchObject({ request: { transport: 'injected', toolResultCount: 0 },
      result: { responseId: 'response-id', tools: [{ name: 'tacit_read', callId: 'tool-call' }] } })
    expect(f.ledger.calls('case')[1]).toMatchObject({ request: { transport: 'injected', toolResultCount: 1 } })
    expect(f.ledger.calls('case')[1]!.settledAt).toBeDefined()
  } finally { f.close() }
})

test('native image bytes come from verified Harness attachments and survive text outbound inspection', async () => {
  let body: any
  const f = fixture(async (_url, init) => { body = JSON.parse(String(init?.body)); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '候选观察' }] }]) })
  try {
    const ref = { attachmentId: 'attachment' as never, mediaType: 'image/png' as const, bytes: 9, width: 1, height: 1 }
    f.host.attachments = { readImage: async () => ({ ref, data: new Uint8Array([1, 2, 3, 255, 254, 253, 40, 50, 60]) }) }
    await collect(f.adapter, { ...options(), messages: [createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: 'password: hidden-password' }, { type: 'image', attachment: ref }] })] })
    expect(body.input[0].content).toContainEqual({ type: 'input_image', image_url: 'data:image/png;base64,AQID//79KDI8' })
    expect(JSON.stringify(body)).not.toContain('hidden-password')
    await collect(f.adapter, { ...options(), messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '读取原图' }] }),
      createAssistantMessage({ content: [{ type: 'tool-call', id: ToolCallId('read-image'), name: 'tacit_image', arguments: '{"sourceId":"image"}' }], source: { provider: 'tacit', model: 'test-model' } }),
      createToolResultMessage({ content: [{ type: 'text', text: '{"sourceId":"image"}' }, { type: 'image', attachment: ref }], callId: ToolCallId('read-image'), isError: false })] })
    expect(body.input.at(-2)).toMatchObject({ type: 'function_call_output', call_id: 'read-image' })
    expect(body.input.at(-1).content).toContainEqual({ type: 'input_image', image_url: 'data:image/png;base64,AQID//79KDI8' })
    expect(f.ledger.calls('case')[1]!.request!.imageHashes).toHaveLength(1)
    expect(f.ledger.calls('case')[1]!.request!.imageHashes![0]).toMatch(/^[a-f0-9]{64}$/)
    expect(f.ledger.calls('case')[1]!.request!.imageHashes).toEqual(f.ledger.calls('case')[0]!.request!.imageHashes)
  } finally { f.close() }
})

test('provider failures retain stable codes, Retry-After, one attempt and single retry ownership', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; return Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429, headers: { 'retry-after': '75' } }) })
  try {
    let error: unknown
    try { await collect(f.adapter) } catch (caught) { error = caught }
    expect(error).toMatchObject({ failure: { code: 'RATE_LIMIT', providerRetryAfterMs: 75000 } })
    expect(transient(error)).toBe(false)
    expect(calls).toBe(1)
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'RATE_LIMIT' } })
    expect(calls).toBe(1)
    const generation = f.ledger.calls('case')[0]!.request!.generation!
    f.ledger.releaseProviderWait(generation, 'fixture-human', '切换失败协议场景')
    f.host.transport = async () => Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 })
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'ACCOUNT_QUOTA' } })
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'PROVIDER_ACCOUNT_WAIT' } })
    f.ledger.releaseProviderWait(generation, 'fixture-human', '切换未知结果协议场景')
    f.host.transport = async () => { throw new Error('network failure containing test-provider-secret') }
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
    expect(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_model_call WHERE state='unknown'").get()!.n).toBe(1)
    expect(f.adapter.providerRetryPolicy()).toMatchObject({ maxRetries: 2, retryableCodes: ['RATE_LIMIT', 'UPSTREAM'] })
  } finally { f.close() }
})

test('only a validated host grant returns a retryable failure to Harness; the adapter never loops', async () => {
  let attempts = 0
  const f = fixture(async () => { attempts++; throw Object.assign(new Error('network'), { code: 'ECONNRESET' }) })
  try {
    f.host.authorizeTransientRecovery = callId => {
      expect(f.ledger.call(callId)!.state).toBe('unknown')
      f.ledger.authorizeUnknownRetry(callId, 'fixture-human', 'bounded grant', 'fixture-grant')
      return true
    }
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'UPSTREAM' } })
    expect(attempts).toBe(1)
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'unknown', retryAuthorization: { grantRevisionId: 'fixture-grant' } })
    f.host.authorizeTransientRecovery = () => false
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
    expect(attempts).toBe(2)
    expect(f.ledger.calls('case')[1]!.retryAuthorization).toBeUndefined()
  } finally { f.close() }
})

test('pre-connect failures retry through Harness and a burst holds the same route without sending another request', async () => {
  let attempts = 0, now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const f = fixture(async () => {
    if (++attempts < 3) throw new TypeError('connect failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })
    return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '恢复完成' }] }])
  })
  try {
    f.host.authorizeTransientRecovery = vi.fn(() => false)
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'UPSTREAM' } })
    now += 8000
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'UPSTREAM', providerRetryAfterMs: 25_000 } })
    await expect(collect(f.adapter, { ...options(), sessionId: SessionId('different-worker') })).rejects.toMatchObject({ failure: { code: 'UPSTREAM' } })
    expect(attempts).toBe(2)
    expect(f.host.authorizeTransientRecovery).not.toHaveBeenCalled()
    expect(f.ledger.calls('case').map(call => [call.state, call.inputTokens, call.outputTokens])).toEqual([['rejected', 0, 0], ['rejected', 0, 0]])
    now += 25_001
    await expect(collect(f.adapter)).resolves.toContainEqual(expect.objectContaining({ type: 'text-delta', text: '恢复完成' }))
    expect(f.ledger.calls('case').map(call => call.state)).toEqual(['rejected', 'rejected', 'settled'])
  } finally { clock.mockRestore(); f.close() }
})

test('JSON response disconnect retains the network code for the existing bounded recovery policy and records actual request size', async () => {
  let wireBytes = 0, attempts = 0
  const f = fixture(async (_url, init) => {
    attempts++; wireBytes = Buffer.byteLength(String(init?.body))
    return new Response(new ReadableStream({ start(controller) {
      controller.error(Object.assign(new Error('private upstream error'), { code: 'ECONNRESET' }))
    } }), { headers: { 'content-type': 'application/json' } })
  })
  try {
    f.host.authorizeTransientRecovery = callId => {
      const call = f.ledger.call(callId)!
      expect(call.diagnostic).toMatchObject({ transport: { stage: 'json_read', code: 'network_error', networkCode: 'ECONNRESET' } })
      f.ledger.authorizeUnknownRetry(callId, 'fixture-human', 'bounded grant', 'fixture-grant')
      return true
    }
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'UPSTREAM' } })
    expect(attempts).toBe(1)
    expect(f.ledger.calls('case')[0]!.request).toMatchObject({ wireBytes, inputItems: expect.any(Number), toolDefinitions: 0 })
    expect(JSON.stringify(f.ledger.calls('case'))).not.toContain('private upstream error')
  } finally { f.close() }
})

test('prepared call pins its provider generation; cancellation and missing attribution never dispatch', async () => {
  let calls = 0, endpoint = ''
  const f = fixture(async (url) => { calls++; endpoint = String(url); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '待确认' }] }]) })
  try {
    const prepared = await f.adapter.prepareCall('tacit', 'test-model')
    f.host.configuration = () => ({ ...config, apiBase: 'https://other.invalid/v1' })
    for await (const _chunk of prepared.stream(options())) { /* Consume Harness stream. */ }
    expect(endpoint).toBe('https://example.invalid/v1/responses')
    const signal = AbortSignal.abort()
    await expect(collect(f.adapter, { ...options(), signal })).rejects.toBeDefined()
    f.host.attribution = () => { throw new Error('Missing case attribution') }
    await expect(collect(f.adapter)).rejects.toThrow(/attribution/)
    expect(calls).toBe(1)
  } finally { f.close() }
})

test('elapsed and priced reservations cover concurrent Sessions; human adjustments are CAS, audited and idempotent', async () => {
  const f = fixture(fetch)
  const { domainDigest } = await import('../src/tacit/domain/repository.ts')
  try {
    const cap = { id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 100000, maxOutputTokens: 10000,
      maxElapsedMs: 1000, maxLinks: 2, maxDepth: 1, pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, maxEstimatedCost: 0.001 } }
    f.ledger.configure(cap)
    const call = { ...f.host.attribution('worker-ticket'), callId: 'priced-1' }
    f.ledger.reserve(call, 100, 100, 800)
    expect(() => f.ledger.reserve({ ...call, callId: 'priced-2', sessionId: 'verifier' }, 100, 100, 300)).toThrow(/elapsed-time/)
    f.ledger.dispatch(call.callId, 'xai', 'model'); f.ledger.unknown(call.callId)
    const adjusted = { ...cap, maxElapsedMs: 2000 }
    expect(f.ledger.adjust(adjusted, domainDigest(cap), 'adjust-1', 'human', '允许继续核验')).toEqual(adjusted)
    expect(f.ledger.adjust(adjusted, domainDigest(cap), 'adjust-1', 'human', '允许继续核验')).toEqual(adjusted)
    expect(() => f.ledger.adjust(cap, domainDigest(cap), 'stale', 'human', '旧页面')).toThrow(/changed/)
    expect(() => f.ledger.reserve({ ...call, callId: 'cost-overflow', sessionId: 'verifier' }, 1000, 1000, 100)).toThrow(/estimated-cost/)
    expect(f.ledger.call(call.callId)).toMatchObject({ state: 'unknown', estimatedCost: 0.0003, elapsedMs: 800 })
    expect(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_budget_adjustment').get()!.n).toBe(1)
  } finally { f.close() }
})

test('streamed Responses tool continuation preserves terminal reasoning, arguments and authoritative usage in the case ledger', async () => {
  const requests: any[] = []
  const reasoning = { type: 'reasoning', id: 'stream-reasoning', encrypted_content: 'synthetic-opaque-state' }
  const tool = { type: 'function_call', id: 'item-tool', call_id: 'stream-tool', name: 'tacit_read', arguments: '{"sourceId":"synthetic"}', status: 'completed' }
  const f = fixture(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)))
    const output = requests.length === 1 ? [reasoning, tool] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已核对合成材料' }] }]
    return new Response('event: response.created\ndata: {"type":"response.created","response":{"id":"sse-response","status":"in_progress"}}\n\n'
      + 'data: ' + JSON.stringify({ type: 'response.completed', response: { id: 'sse-response', status: 'completed', output, usage: { input_tokens: 17, output_tokens: 9 } } }) + '\n\n',
      { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  })
  try {
    const first = await collect(f.adapter)
    expect(requests[0].stream).toBe(true)
    expect(requests[0].include).toEqual(['reasoning.encrypted_content'])
    const finish = first.at(-1)!
    if (finish.type !== 'finish') throw new Error('Missing completed stream')
    expect(first.find(item => item.type === 'block-end')).toMatchObject({ block: { type: 'tool-call', name: 'tacit_read', arguments: tool.arguments } })
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'settled', inputTokens: 17, outputTokens: 9,
      result: { responseId: 'sse-response', tools: [{ name: 'tacit_read', callId: 'stream-tool' }] } })
    const second = await collect(new TacitProviderAdapter(f.host), { ...options(), messages: [...options().messages,
      createAssistantMessage({ content: [{ type: 'tool-call', id: ToolCallId('stream-tool'), name: 'tacit_read', arguments: tool.arguments }],
        source: { provider: 'tacit', model: 'test-model', replayState: JSON.parse(JSON.stringify(finish.replayState)) } }),
      createToolResultMessage({ callId: ToolCallId('stream-tool'), isError: false, content: [{ type: 'text', text: '合成材料的内容' }] })] })
    expect(requests[1].input).toContainEqual(reasoning)
    expect(requests[1].input).toContainEqual(tool)
    expect(requests[1].input).toContainEqual({ type: 'function_call_output', call_id: 'stream-tool', output: '合成材料的内容' })
    expect(second.some(item => item.type === 'text-delta' && item.text === '已核对合成材料')).toBe(true)
    expect(f.ledger.calls('case').every(call => call.state === 'settled')).toBe(true)
  } finally { f.close() }
})

test('truncated or aborted Responses streams retain an unknown charge and cannot automatically replay the same session', async () => {
  for (const mode of ['truncated', 'aborted'] as const) {
    const controller = new AbortController()
    let calls = 0
    const f = fixture(async () => {
      calls++
      if (mode === 'truncated') return new Response('data: {"type":"response.output_text.delta","delta":"partial, not a result"}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      return new Response(new ReadableStream({ start(stream) {
        stream.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"partial"}\n\n'))
        queueMicrotask(() => controller.abort())
      } }), { headers: { 'content-type': 'text/event-stream' } })
    })
    try {
      await expect(collect(f.adapter, { ...options(), signal: controller.signal })).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
      expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'unknown' })
      expect(f.ledger.calls('case')[0]!.result).toBeUndefined()
      await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
      expect(calls).toBe(1)
    } finally { f.close() }
  }
})

test.each([undefined, 'text/plain'])('the actual adapter settles complete streamed output even when the gateway media type is %s', async mediaType => {
  const payload = { type: 'response.completed', response: { id: 'headerless-response', status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'HEADERLESS_OK' }] }], usage: { input_tokens: 23, output_tokens: 7 } } }
  const f = fixture(async () => new Response(new TextEncoder().encode('event: response.completed\ndata: ' + JSON.stringify(payload) + '\n\n'),
    mediaType ? { headers: { 'content-type': mediaType } } : {}))
  try {
    const chunks = await collect(f.adapter)
    expect(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'HEADERLESS_OK')).toBe(true)
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'settled', inputTokens: 23, outputTokens: 7, result: { responseId: 'headerless-response' } })
    expect(f.ledger.calls('case')).toHaveLength(1)
  } finally { f.close() }
})

test('a completed SSE response without authoritative usage never fabricates a settled zero charge', async () => {
  const f = fixture(async () => new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完整结果但无用量' }] }] } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  try {
    await collect(f.adapter)
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'unknown', diagnostic: { reason: 'Provider omitted authoritative usage' } })
    expect(f.ledger.calls('case')[0]!.settledAt).toBeUndefined()
  } finally { f.close() }
})

test('unconfigured model metadata keeps the shared host readable without permitting transport', async () => {
  let requests = 0
  const f = fixture(async () => { requests++; return response([]) })
  try {
    f.host.configuration = () => { throw new Error('Missing local API key') }
    expect(await f.adapter.listModels('tacit')).toMatchObject([{ id: 'unconfigured' }])
    expect(await f.adapter.resolveModel('tacit', 'unconfigured')).toMatchObject({ id: 'unconfigured' })
    await expect(f.adapter.prepareCall('tacit', 'unconfigured')).rejects.toThrow(/Missing local API key/)
    expect(requests).toBe(0)
    expect(f.ledger.calls('case')).toHaveLength(0)
  } finally { f.close() }
})

test('trustedtunnel exposes configured context and output capacity and sends high Responses reasoning through the shared adapter', async () => {
  let body: any
  const f = fixture(async (_url, init) => { body = JSON.parse(String(init?.body)); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'fixture-ok' }] }]) })
  try {
    f.host.configuration = () => ({ ...config, provider: 'trustedtunnel', model: 'gpt-6.1-sol', contextWindow: 500000, maxOutputTokens: 128000, reasoningEffort: 'high' })
    f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 1000000, maxOutputTokens: 1000000 })
    expect(await f.adapter.resolveModel('tacit', 'gpt-6.1-sol')).toMatchObject({ context: { contextWindow: 500000 }, defaultMaxTokens: 128000,
      inputModalities: ['text', 'image'], reasoning: { defaultEffort: 'high' } })
    const prepared = await f.adapter.prepareCall('tacit', 'gpt-6.1-sol')
    expect(prepared.model.context).toEqual({ contextWindow: 500000 })
    await collect(f.adapter, { ...options(), model: 'gpt-6.1-sol', maxTokens: undefined })
    expect(body).toMatchObject({ model: 'gpt-6.1-sol', stream: true, max_output_tokens: 128000, reasoning: { effort: 'high' } })
    expect(body).not.toHaveProperty('max_tokens')
    expect(f.ledger.calls('case')[0]).toMatchObject({ provider: 'trustedtunnel', model: 'gpt-6.1-sol', state: 'settled',
      request: { protocol: 'responses', modelParameters: { contextWindow: 500000, maxOutputTokens: 128000, reasoningEffort: 'high' } } })
  } finally { f.close() }
})

test('configured output cap is enforced before a reservation or HTTP request', async () => {
  let requests = 0
  const f = fixture(async () => { requests++; return response([]) })
  try {
    f.host.configuration = () => ({ ...config, maxOutputTokens: 128000 })
    await expect(collect(f.adapter, { ...options(), maxTokens: 128001 })).rejects.toMatchObject({ failure: { code: 'MODEL_OUTPUT_LIMIT' } })
    expect(requests).toBe(0); expect(f.ledger.calls('case')).toHaveLength(0)
  } finally { f.close() }
})

test('large admitted outputs are not silently restricted by the old one-megabyte transport envelope', async () => {
  const text = '文'.repeat(360000)
  const f = fixture(async () => response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]))
  try {
    f.host.configuration = () => ({ ...config, maxOutputTokens: 128000 })
    f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 1000000, maxOutputTokens: 1000000 })
    const chunks = await collect(f.adapter, { ...options(), maxTokens: 128000 })
    expect(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === text)).toBe(true)
    expect(f.ledger.calls('case')[0]!.state).toBe('settled')
  } finally { f.close() }
})


test('Responses explicitly preserves optional route fields without weakening local validation', () => {
  const parameters = { type: 'object', properties: { triggerId: { type: 'string' }, sourceIds: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['triggerId'], additionalProperties: false }
  const body = wireRequest(config, { messages: [], tools: [{ type: 'function', function: { name: 'tacit_route', parameters } }] }, 100) as any
  expect(body.tools[0]).toMatchObject({ strict: false, parameters })
  expect(body.tools[0].parameters.required).toEqual(['triggerId'])
})


test('a capped long rate-limit delay remains waiting and is never scheduled as an exact one-day retry', async () => {
  let requests = 0
  const f = fixture(async () => { requests++; return Response.json({ error: { code: 'gateway_error', type: 'rate_limit_error' } }, { status: 429, headers: { 'retry-after': '9999999' } }) })
  try {
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'RATE_LIMIT_WAIT' } })
    const generation = f.ledger.calls('case')[0]!.request!.generation!
    expect(f.ledger.providerWait(generation)).toEqual({ reason: 'RATE_LIMIT', retryAfterCapped: true })
    await expect(collect(f.adapter)).rejects.toMatchObject({ failure: { code: 'RATE_LIMIT_WAIT' } })
    expect(requests).toBe(1)
  } finally { f.close() }
})

test('provider-default output omits both hidden default metadata and wire cap while retaining actual metering', async () => {
  let sent: any
  const f = fixture(async (_url, init) => { sent = JSON.parse(String(init?.body)); return response([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }]) })
  try {
    const old = f.ledger.get('budget')!
    f.ledger.adjust({ ...old, mode: 'meter-only' }, (await import('../src/tacit/domain/repository.ts')).domainDigest(old), 'meter', 'human', 'test explicit meter-only')
    expect((await f.adapter.resolveModel('tacit', 'test-model')).defaultMaxTokens).toBeUndefined()
    await collect(f.adapter, { ...options(), maxTokens: undefined })
    expect(sent).not.toHaveProperty('max_output_tokens')
    expect(f.ledger.calls('case')[0]).toMatchObject({ state: 'settled', inputTokens: 120, outputTokens: 25, outputReservationUnknown: true })
    expect(f.ledger.calls('case')[0]!.request!.modelParameters).not.toHaveProperty('maxOutputTokens')
  } finally { f.close() }
})
