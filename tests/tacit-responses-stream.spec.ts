import { expect, test } from 'vitest'
import { completedResponseText, probeModelResponse } from '../src/tacit/responses-stream.ts'
import { postModel, ProviderFailure, providerDiagnostic, responseText } from '../src/tacit/provider-transport.ts'

const key = 'sk-synthetic-stream-secret-123'
const endpoint = 'https://synthetic.invalid/v1/responses'
const request = JSON.stringify({ model: 'synthetic', input: [], stream: true })
const signal = () => new AbortController().signal
const completed = () => ({ id: 'response-synthetic', object: 'response', status: 'completed', output: [
  { type: 'reasoning', id: 'reasoning-one', summary: [], encrypted_content: 'opaque-synthetic-reasoning' },
  { type: 'message', id: 'message-one', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '中文与 emoji 🙂 complete' }] },
  { type: 'function_call', id: 'function-one', status: 'completed', call_id: 'call-one', name: 'synthetic_tool', arguments: '{"value":"中文"}' },
  { type: 'function_call', id: 'function-two', status: 'completed', call_id: 'call-two', name: 'other_tool', arguments: '{"n":2}' },
], usage: { input_tokens: 12, output_tokens: 34, total_tokens: 46, output_tokens_details: { reasoning_tokens: 5 } } })
const event = (type: string, fields: Record<string, unknown> = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`
const terminal = () => event('response.completed', { response: completed() })
function source(text: string | Uint8Array, width = 100_000, close = true, cancelNeverResolves = false) {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text
  const state = { cancelled: 0 }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.slice(i, i + width)); if (close) controller.close() },
    cancel() { state.cancelled++; if (cancelNeverResolves) return new Promise<void>(() => {}) },
  })
  return { response: new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }), state }
}
const transport = (response: Response) => (async () => response) as typeof fetch

test('authoritative terminal preserves Unicode, full ordered tools, encrypted reasoning and usage across every UTF-8 byte boundary', async () => {
  const delta = event('response.output_text.delta', { delta: 'partial, never authoritative' })
    + event('response.function_call_arguments.delta', { delta: '{"incomplete":' })
  const { response } = source(delta + terminal(), 1)
  const raw = await postModel(endpoint, key, request, signal(), transport(response))
  expect(JSON.parse(raw)).toEqual(completed())
  expect(response.body!.locked).toBe(false)
})

test.each(['\n', '\r', '\r\n'])('SSE multiline data, comments, metadata fields and multiple events work with delimiter %j', async newline => {
  const data = JSON.stringify({ type: 'response.completed', response: completed() }, null, 2).split('\n').map(line => 'data: ' + line).join(newline)
  const stream = ': keepalive' + newline + newline + 'id: synthetic' + newline + 'retry: 20' + newline + 'vendor: metadata' + newline
    + 'event: vendor.progress' + newline + 'data: {"type":"vendor.progress","count":1}' + newline + newline
    + 'event: response.completed' + newline + data + newline + newline
  const { response } = source(stream, 3)
  expect(JSON.parse(await completedResponseText(response, signal(), key))).toEqual(completed())
})

test('data-only events and a named event without redundant JSON type are supported', async () => {
  for (const stream of [
    `data: ${JSON.stringify({ type: 'response.completed', response: completed() })}\n\n`,
    `event: response.completed\ndata: ${JSON.stringify({ response: completed() })}\n\n`,
  ]) expect(JSON.parse(await completedResponseText(source(stream, 7).response, signal(), key))).toEqual(completed())
})

test('terminal returns immediately and cancels even if EOF and the upstream cancel promise never arrive', async () => {
  const { response, state } = source(terminal(), 11, false, true)
  const timeout = setTimeout(() => { throw new Error('Terminal reader hung') }, 1000)
  try {
    expect(JSON.parse(await completedResponseText(response, signal(), key))).toEqual(completed())
    expect(state.cancelled).toBe(1)
    expect(response.body!.locked).toBe(false)
  } finally { clearTimeout(timeout) }
})

test.each([
  event('response.output_text.delta', { delta: 'partial' }),
  event('response.output_text.done', { text: 'not proof of completion' }),
  event('response.output_item.done', { item: completed().output[1] }),
  'data: [DONE]\n\n',
  event('response.output_text.delta', { delta: 'partial' }) + 'data: [DONE]\n\n',
  terminal().trimEnd(),
])('partial output, sentinels and undelimited terminal events never succeed: %s', async text => {
  await expect(postModel(endpoint, key, request, signal(), transport(source(text, 5).response))).rejects.toThrow()
})

test.each(['response.failed', 'response.incomplete', 'response.error', 'error'])('HTTP 200 %s is a generic uncertain-billing error, not rejected/no-cost ProviderFailure', async type => {
  const { response, state } = source(event('response.output_text.delta', { delta: 'partial' }) + event(type, { error: { message: 'do not expose raw detail' } }), 17, false)
  const failure = await postModel(endpoint, key, request, signal(), transport(response)).catch(error => error)
  expect(failure).toBeInstanceOf(Error)
  expect(failure).not.toBeInstanceOf(ProviderFailure)
  expect(failure.message).not.toContain('raw detail')
  expect(state.cancelled).toBe(1)
})

test.each(['response.failed', 'response.incomplete', 'response.error', 'error'])('named %s cannot be hidden by empty data or DONE followed by a good terminal', async type => {
  for (const text of [`event: ${type}\n\n`, `event: ${type}\ndata: [DONE]\n\n`])
    await expect(completedResponseText(source(text + terminal()).response, signal(), key)).rejects.toThrow()
})

test.each([
  'event: vendor.unknown\ndata: invalid json\n\n',
  'event: vendor.unknown\ndata: []\n\n',
  'event: vendor.unknown\ndata: 1\n\n',
  'data: {}\n\n',
  'data: {"type":17}\n\n',
  'event: response.completed\ndata: {"type":"response.created"}\n\n',
])('malformed and contradictory events fail closed even when followed by a good terminal: %s', async bad => {
  await expect(completedResponseText(source(bad + terminal(), 19).response, signal(), key)).rejects.toThrow(/Malformed/)
})

test.each([
  { status: 'incomplete', output: completed().output },
  { status: 'failed', output: completed().output },
  { status: 'completed', output: completed().output, error: { code: 'synthetic' } },
  { status: 'completed', output: completed().output, incomplete_details: { reason: 'synthetic' } },
  { status: 'completed' },
  { status: 'completed', output: {} },
  undefined,
])('response.completed must contain a valid completed envelope: %j', async response => {
  await expect(completedResponseText(source(event('response.completed', { response })).response, signal(), key)).rejects.toThrow(/Invalid completed/)
})

test('invalid UTF-8 never silently becomes replacement characters', async () => {
  const { response } = source(new Uint8Array([0xc3, 0x28]))
  await expect(completedResponseText(response, signal(), key)).rejects.toThrow(/UTF-8/)
})

test('body stalls respect AbortSignal timeout, cancel and release the reader', async () => {
  let cancelled = false
  const response = new Response(new ReadableStream({ cancel() { cancelled = true } }), { headers: { 'content-type': 'text/event-stream' } })
  await expect(postModel(endpoint, key, request, AbortSignal.timeout(20), transport(response))).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(cancelled).toBe(true); expect(response.body!.locked).toBe(false)
})

test('an already-aborted signal cancels and releases without waiting for data', async () => {
  const controller = new AbortController(); controller.abort(new Error('synthetic cancellation'))
  const { response, state } = source('', 1, false)
  await expect(completedResponseText(response, controller.signal, key)).rejects.toThrow('synthetic cancellation')
  expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
})

test('total, per-event and terminal limits each fail closed and cancel', async () => {
  for (const limits of [{ totalBytes: 10 }, { eventBytes: 10 }, { terminalBytes: 10 }]) {
    const { response, state } = source(terminal(), 3, false)
    await expect(completedResponseText(response, signal(), key, limits)).rejects.toThrow(/limit/)
    expect(state.cancelled).toBe(1)
  }
  const { response } = source(': ' + 'x'.repeat(200), 5, false)
  await expect(completedResponseText(response, signal(), key, { eventBytes: 50 })).rejects.toThrow(/event exceeds limit/)
})

test('credential echoes split across chunks, comments, JSON escapes and ignored events are rejected without leaking the key', async () => {
  for (const text of [
    ': echo ' + key + '\n\n' + terminal(),
    event('vendor.metadata', { token: key }) + terminal(),
    'data: {"type":"vendor.metadata","value":"' + key.replace('secret', 'se\\u0063ret') + '"}\n\n' + terminal(),
    event('response.completed', { response: { ...completed(), extra: { token: key } } }),
  ]) {
    const failure = await completedResponseText(source(text, 2).response, signal(), key).catch(error => error)
    expect(failure).toBeInstanceOf(Error); expect(failure.message).not.toContain(key)
  }
})

test.each([
  ['https://synthetic.invalid/v1/chat/completions', JSON.stringify({ stream: true })],
  [endpoint, JSON.stringify({ stream: false })],
  [endpoint, JSON.stringify({ stream: 'true' })],
  [endpoint, 'invalid JSON'],
])('SSE is rejected outside explicit Responses streaming requests: %s %s', async (url, body) => {
  const { response, state } = source(terminal(), 20, false)
  await expect(postModel(url, key, body, signal(), transport(response))).rejects.toThrow(/Unexpected model event-stream/)
  expect(state.cancelled).toBe(1)
})

test('legacy JSON responses remain byte-compatible for Responses and chat, and requests still prohibit redirects', async () => {
  for (const [url, body, result] of [[endpoint, request, completed()], ['https://synthetic.invalid/v1/chat/completions', '{"stream":false}', { choices: [{ message: { content: 'synthetic' } }] }]] as const) {
    const raw = JSON.stringify(result)
    const fetcher = (async (_url: unknown, init: RequestInit) => {
      expect(init.redirect).toBe('error'); expect(init.body).toBe(body)
      return new Response(raw, { headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    expect(await postModel(url, key, body, signal(), fetcher)).toBe(raw)
  }
})

test('JSON body stall timeout and bounded responseText behavior remain intact', async () => {
  let cancelled = false
  const stalled = new Response(new ReadableStream({ cancel() { cancelled = true } }))
  await expect(responseText(stalled, AbortSignal.timeout(20), 10)).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(cancelled).toBe(true); expect(stalled.body!.locked).toBe(false)
  await expect(responseText(new Response('01234567890'), signal(), 10)).rejects.toThrow('response limit')
})

test('JSON oversize is rejected even when the upstream cancel promise never resolves', async () => {
  const { response, state } = source('oversized synthetic JSON', 100, false, true)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      responseText(response, signal(), 3).catch(error => error),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Oversize cancellation hung')), 1000) }),
    ])
    expect(result).toBeInstanceOf(Error); expect(result.message).toBe('response limit')
    expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
  } finally { clearTimeout(timer) }
})

test('a cancelled direct call never enters the network transport', async () => {
  const controller = new AbortController(); controller.abort(new Error('do not dispatch'))
  let dispatched = false
  const fetcher = (async () => { dispatched = true; return Response.json({}) }) as typeof fetch
  await expect(postModel(endpoint, key, request, controller.signal, fetcher)).rejects.toThrow('do not dispatch')
  expect(dispatched).toBe(false)
})

test('only the exact known detail maps to a safe stream-required diagnostic and friendly failure', async () => {
  const fetcher = transport(Response.json({ detail: 'Stream must be set to true' }, { status: 400 }))
  const error = await postModel(endpoint, key, request, signal(), fetcher).catch(error => error)
  expect(error).toBeInstanceOf(ProviderFailure)
  expect(error.diagnostic).toEqual({ httpStatus: 400, category: 'request', code: 'stream_required' })
  expect(error.message).toContain('stream=true')
  for (const detail of ['Stream must be set to true ', 'unsupported synthetic parameter', key]) {
    const d = await providerDiagnostic(Response.json({ detail }, { status: 400 }), signal(), key)
    expect(d).toEqual({ httpStatus: 400, category: 'request' })
    expect(JSON.stringify(d)).not.toContain(detail)
  }
})

test.each([null, 'text/plain; charset=utf-8'])('headerless/plain Responses SSE with BOM, whitespace, comments and byte-split prefix is completed without byte loss (%s)', async contentType => {
  for (const preamble of ['', '\uFEFF', ' \t\r\n\uFEFF ', ': synthetic keepalive 中文🙂\r\n\r\n']) {
    const text = preamble + terminal()
    const { response } = source(text, 1)
    if (contentType) response.headers.set('content-type', contentType); else response.headers.delete('content-type')
    expect(JSON.parse(await postModel(endpoint, key, request, signal(), transport(response)))).toEqual(completed())
    expect(response.body!.locked).toBe(false)
  }
})

test('framing probe replays original UTF-8 bytes including BOM and whitespace exactly once without clone/tee', async () => {
  for (const text of ['\uFEFF \r\n: 注释🙂\n\n' + terminal(), ' \r\n' + JSON.stringify(completed())]) {
    const { response } = source(text, 2)
    response.clone = () => { throw new Error('clone forbidden') }
    response.body!.tee = () => { throw new Error('tee forbidden') }
    const probe = await probeModelResponse(response, signal())
    const bytes = new Uint8Array(await probe.response.arrayBuffer())
    expect(bytes).toEqual(new TextEncoder().encode(text))
    expect(response.body!.locked).toBe(false)
  }
})

test.each([null, 'text/plain'])('untyped JSON remains raw-byte compatible for Responses and chat (%s)', async contentType => {
  for (const url of [endpoint, 'https://synthetic.invalid/v1/chat/completions']) {
    const raw = ' \r\n' + JSON.stringify(completed())
    const { response } = source(raw, 1)
    if (contentType) response.headers.set('content-type', contentType); else response.headers.delete('content-type')
    expect(await postModel(url, key, request, signal(), transport(response))).toBe(raw)
  }
})

test.each(['null', 'true', 'false', '-12.4', '"Unicode 中文🙂"'])('headerless legal primitive JSON remains byte compatible (%s)', async raw => {
  const { response } = source(raw, 1); response.headers.delete('content-type')
  expect(await postModel(endpoint, key, request, signal(), transport(response))).toBe(raw)
})

test('a large first chunk is only prefix-probed and fully replayed, rather than truncated at the 4KiB sniff limit', async () => {
  const payload = { ...completed(), output: [{ type: 'message', id: 'large-message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '文🙂'.repeat(5000) }] }] }
  const text = event('response.completed', { response: payload })
  const { response } = source(text, 100_000)
  response.headers.delete('content-type')
  expect(JSON.parse(await postModel(endpoint, key, request, signal(), transport(response)))).toEqual(payload)
})

test.each([
  ['https://synthetic.invalid/v1/chat/completions', JSON.stringify({ stream: true })],
  [endpoint, JSON.stringify({ stream: false })],
  [endpoint, JSON.stringify({ stream: 'true' })],
])('a detected headerless event stream is not accepted for non-Responses-stream requests (%s %s)', async (url, body) => {
  const { response, state } = source(terminal(), 2, false)
  response.headers.delete('content-type')
  await expect(postModel(url, key, body, signal(), transport(response))).rejects.toThrow(/Unexpected model event-stream/)
  expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
})

test.each([null, 'text/plain', 'text/html'])('HTTP 200 HTML is rejected as an uncertain-billing framing failure (%s)', async contentType => {
  const { response, state } = source('<html>synthetic error</html>', 7, false)
  if (contentType) response.headers.set('content-type', contentType); else response.headers.delete('content-type')
  const failure = await postModel(endpoint, key, request, signal(), transport(response)).catch(error => error)
  expect(failure).toBeInstanceOf(Error); expect(failure).not.toBeInstanceOf(ProviderFailure)
  expect(failure.message).not.toContain('synthetic error'); expect(state.cancelled).toBe(1)
})

test('headerless deltas without completion and malformed events still fail closed', async () => {
  for (const text of [event('response.output_text.delta', { delta: 'partial' }), 'data: malformed\n\n' + terminal()]) {
    const { response } = source(text, 2); response.headers.delete('content-type')
    await expect(postModel(endpoint, key, request, signal(), transport(response))).rejects.toThrow()
    expect(response.body!.locked).toBe(false)
  }
})

test('headerless terminal cancels original source immediately even if it and its cancel promise never close', async () => {
  const { response, state } = source(terminal(), 2, false, true); response.headers.delete('content-type')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const raw = await Promise.race([
      postModel(endpoint, key, request, signal(), transport(response)),
      new Promise<never>((_ok, reject) => { timer = setTimeout(() => reject(new Error('Headerless terminal hung')), 1000) }),
    ])
    expect(JSON.parse(raw)).toEqual(completed()); expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
  } finally { clearTimeout(timer) }
})

test.each(['', 'dat', '{"partial":'])('abort covers a stalled framing probe and replayed JSON body (%j)', async text => {
  const { response, state } = source(text, 1, false, true); response.headers.delete('content-type')
  await expect(postModel(endpoint, key, request, AbortSignal.timeout(20), transport(response))).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
})

test('framing prefix and accumulated lookahead bytes are bounded and cancelled', async () => {
  for (const [text, width] of [[' '.repeat(5000) + terminal(), 1], ['data:' + 'x'.repeat(8_000_001), 9_000_000]] as const) {
    const { response, state } = source(text, width, false); response.headers.delete('content-type')
    await expect(postModel(endpoint, key, request, signal(), transport(response))).rejects.toThrow(/framing exceeds limit/)
    expect(state.cancelled).toBe(1); expect(response.body!.locked).toBe(false)
  }
})

test('headerless probe never bypasses cross-chunk credential echo checks', async () => {
  const { response } = source(': ' + key + '\n\n' + terminal(), 1); response.headers.delete('content-type')
  const failure = await postModel(endpoint, key, request, signal(), transport(response)).catch(error => error)
  expect(failure).toBeInstanceOf(Error); expect(failure.message).not.toContain(key)
})

test('existing quota, auth, retry-after and safe request-ID diagnostics retain their precedence', async () => {
  const quota = await providerDiagnostic(Response.json({ error: { code: 'insufficient_quota' }, detail: 'Stream must be set to true' }, { status: 400 }), signal(), key)
  expect(quota).toMatchObject({ category: 'quota', code: 'insufficient_quota' })
  const rate = await providerDiagnostic(Response.json({ error: { type: 'rate_limit_error' } }, { status: 429, headers: { 'retry-after': '9999999', 'x-request-id': 'synthetic-request' } }), signal(), key)
  expect(rate).toMatchObject({ category: 'rate_limit', retryAfterSeconds: 86400, retryAfterCapped: true, requestId: 'synthetic-request' })
  expect(await providerDiagnostic(Response.json({ detail: 'Stream must be set to true' }, { status: 401 }), signal(), key)).toEqual({ category: 'authentication', httpStatus: 401 })
  for (const status of [401, 403]) {
    for (const type of ['rate_limit_error', 'insufficient_quota']) {
      expect(await providerDiagnostic(Response.json({ error: { type } }, { status }), signal(), key))
        .toMatchObject({ category: 'authentication', httpStatus: status })
    }
  }
})


test('wrapped upstream usage windows are recognized without storing arbitrary errors or confusing usage with credits', async () => {
  const cases = [
    { error: { code: 'upstream_error', type: 'usage_limit_reached', message: 'private raw body', resets_at: 1794470400 } },
    { detail: { error: { type: 'usage_limit_reached', message: 'private raw body', resets_at: 1794470400 } } },
    { detail: 'You have hit your usage limit. private raw body' },
  ]
  for (const body of cases) {
    const d = await providerDiagnostic(Response.json(body, { status: 429 }), signal(), key)
    expect(d).toMatchObject({ httpStatus: 429, category: 'quota', code: 'usage_limit_reached', reason: 'usage_window_exhausted' })
    expect(JSON.stringify(d)).not.toContain('private raw body')
  }
  const rate = await providerDiagnostic(Response.json({ detail: 'Too many concurrent requests' }, { status: 429 }), signal(), key)
  expect(rate).toMatchObject({ category: 'rate_limit', reason: 'concurrency_limited' })
  expect(await providerDiagnostic(Response.json({ detail: 'unrecognized error' }, { status: 429 }), signal(), key)).toMatchObject({ category: 'unknown' })
})
