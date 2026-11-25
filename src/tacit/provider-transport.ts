/** Shared bounded HTTP boundary for both directory investigations and pasted text. */
import { outbound, type PolicyEvent } from './data-policy.ts'
import { completedResponseText, probeModelResponse } from './responses-stream.ts'
import { contentTypeKind, observeResponse, providerFault, throwIfProviderAborted, type TransportObserver } from './provider-diagnostics.ts'
export interface ProviderDiagnostic {
  category: 'quota' | 'rate_limit' | 'authentication' | 'request' | 'upstream' | 'unknown'
  httpStatus: number; code?: string; requestId?: string; retryAfterSeconds?: number; retryAfterCapped?: boolean
  errorFormat?: 'error_object' | 'detail_object' | 'top_level' | 'message_only' | 'non_json'
  reason?: 'usage_window_exhausted' | 'credits_exhausted' | 'concurrency_limited' | 'request_rate_limited' | 'provider_capacity'
  resetAt?: number
}
/** Safe provider failure; raw messages and response bodies are never exposed. */
export class ProviderFailure extends Error {
  readonly diagnostic: ProviderDiagnostic
  constructor(diagnostic: ProviderDiagnostic) {
    super(diagnostic.code === 'stream_required'
      ? '模型服务请求失败（HTTP ' + diagnostic.httpStatus + '）：网关要求流式 Responses 请求（stream=true）；检查点已保留。'
      : '模型服务请求失败（HTTP ' + diagnostic.httpStatus + '，' + diagnostic.category + '）；检查点已保留。')
    this.diagnostic = diagnostic
  }
}
export async function responseText(response: Response, signal: AbortSignal, limit: number, observer?: TransportObserver): Promise<string> {
  if (!response.body) throw providerFault('incomplete', 'empty response')
  const reader = response.body.getReader(), parts: Uint8Array[] = []
  let size = 0
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    throwIfProviderAborted(signal, observer)
    while (true) {
      let part: ReadableStreamReadResult<Uint8Array>
      try { part = await reader.read() } catch (error) { observer?.networkError?.(error); throw providerFault('network_error', 'Model response read failed') }
      throwIfProviderAborted(signal, observer)
      if (part.done) break
      size += part.value.length
      if (size > limit) throw providerFault('limit', 'response limit')
      parts.push(part.value)
    }
    return Buffer.concat(parts).toString('utf8')
  } finally { signal.removeEventListener('abort', abort); void reader.cancel().catch(() => {}); reader.releaseLock() }
}
export async function providerDiagnostic(response: Response, signal: AbortSignal, apiKey: string): Promise<ProviderDiagnostic> {
  const d: ProviderDiagnostic = { httpStatus: response.status, category: response.status === 401 || response.status === 403 ? 'authentication'
    : response.status >= 500 ? 'upstream' : response.status === 429 ? 'unknown' : 'request' }
  const requestId = response.headers.get('x-request-id') ?? response.headers.get('request-id')
  if (requestId && /^[a-zA-Z\d_-]{1,100}$/.test(requestId) && !requestId.includes(apiKey)) d.requestId = requestId
  const retry = response.headers.get('retry-after')
  if (retry) {
    const seconds = /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry) - Date.now()) / 1000)
    if (Number.isFinite(seconds) && seconds >= 0) {
      d.retryAfterSeconds = Math.min(seconds, 86400)
      if (seconds > 86400) d.retryAfterCapped = true
    }
  }
  try {
    const raw = await responseText(response, AbortSignal.any([signal, AbortSignal.timeout(1000)]), 8192)
    let body: any
    try { body = JSON.parse(raw) } catch { if (response.status === 429) d.errorFormat = 'non_json'; return d }
    const object = (value: any) => !!value && typeof value === 'object' && !Array.isArray(value)
    const records = [body?.error, body?.detail?.error, body?.detail, body?.response?.error, body].filter(object)
    if (response.status === 429) d.errorFormat = object(body?.error) ? 'error_object' : object(body?.detail) ? 'detail_object' : 'top_level'
    const quotas = ['insufficient_quota', 'quota_exceeded', 'billing_hard_limit_reached', 'credits_exhausted', 'insufficient_balance',
      'usage_limit_reached', 'usage_limit_exceeded', 'weekly_limit_exceeded', 'monthly_limit_exceeded', 'daily_limit_exceeded']
    const limits = ['rate_limit_exceeded', 'rate_limit_error', 'too_many_requests', 'concurrency_limit_exceeded']
    // Gateways wrap upstream errors differently; a generic outer code must not hide a recognized inner type.
    const codes = records.flatMap(record => [record.code, record.type]).filter((code: unknown): code is string => typeof code === 'string')
    const recognized = codes.find(code => [...quotas, ...limits, 'invalid_api_key', 'invalid_request_error', 'model_not_found'].includes(code) && !code.includes(apiKey))
    if (recognized) {
      d.code = recognized
      if (quotas.includes(recognized) && response.status !== 401 && response.status !== 403) {
        d.category = 'quota'
        d.reason = /^(usage|weekly|monthly|daily)_limit_/.test(recognized) ? 'usage_window_exhausted' : 'credits_exhausted'
      }
      if (limits.includes(recognized) && response.status !== 401 && response.status !== 403) { d.category = 'rate_limit'; d.reason = recognized === 'concurrency_limit_exceeded' ? 'concurrency_limited' : 'request_rate_limited' }
    } else if (response.status === 429) {
      // Persist fixed classifications only, never arbitrary messages or material echoes.
      const messages = [body?.detail, body?.error, ...records.map(record => record.message)].filter(value => typeof value === 'string').join(' ').slice(0, 8192)
      if (/you have hit your usage limit|weekly (?:usage |token )?(?:limit|quota) (?:exceeded|exhausted)|usage limit (?:has been |is )?(?:reached|exceeded)/i.test(messages)) {
        d.category = 'quota'; d.code = 'usage_limit_reached'; d.reason = 'usage_window_exhausted'
      } else if (/insufficient (?:credits|balance)|credits (?:exhausted|depleted)/i.test(messages)) {
        d.category = 'quota'; d.code = 'credits_exhausted'; d.reason = 'credits_exhausted'
      } else if (/concurrency limit (?:reached|exceeded)|too many concurrent requests/i.test(messages)) {
        d.category = 'rate_limit'; d.code = 'concurrency_limit_exceeded'; d.reason = 'concurrency_limited'
      } else if (/no available (?:accounts|upstream|capacity)|all accounts (?:are )?(?:rate.limited|exhausted|unavailable)/i.test(messages)) {
        d.reason = 'provider_capacity'
      }
      if (messages) d.errorFormat = d.errorFormat === 'top_level' ? 'message_only' : d.errorFormat
    }
    if (d.category === 'quota' && d.reason === 'usage_window_exhausted') {
      const reset = records.map(record => record.resets_at ?? record.reset_at).find(value => Number.isSafeInteger(value) && value > 0 && value < 253402300800)
      if (reset !== undefined) d.resetAt = reset * 1000
    }
    if (!recognized && response.status === 400 && body?.detail === 'Stream must be set to true') d.code = 'stream_required'
  } catch { /* Unknown is intentional when no safe, recognized diagnostic exists. */ }
  return d
}
export function prepareModelBody(payload: unknown, apiKey: string): { text: string; events: PolicyEvent[] } {
  const result = outbound(payload, [apiKey])
  return { text: JSON.stringify(result.value), events: result.events }
}
export async function postModel(endpoint: string, apiKey: string, text: string, signal: AbortSignal,
  transport: typeof fetch = fetch, attribution: Record<string, string> = {}, observer?: TransportObserver): Promise<string> {
  // A 128k-token completed response can exceed the historical 1MB envelope cap.
  // Derive bounded response limits from the admitted request, never from server headers.
  let terminalBytes = 32000000
  try {
    const requested = JSON.parse(text).max_output_tokens
    if (Number.isSafeInteger(requested) && requested > 0)
      terminalBytes = Math.max(1000000, Math.min(32000000, requested * 32 + 65536))
  } catch { /* Existing malformed-request behavior remains provider-owned. */ }
  throwIfProviderAborted(signal, observer)
  observer?.stage('fetch_headers')
  const original = await transport(endpoint, { method: 'POST', redirect: 'error', signal,
    headers: { ...attribution, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' }, body: text })
  observer?.headers(original.status, contentTypeKind(original.headers.get('content-type')))
  const response = observeResponse(original, observer)
  if (!response.ok) {
    observer?.stage('json_read')
    observer?.fail('provider_http')
    throw new ProviderFailure(await providerDiagnostic(response, signal, apiKey))
  }
  let responsesStream = false
  try { responsesStream = new URL(endpoint).pathname.replace(/\/$/, '').endsWith('/responses') && JSON.parse(text)?.stream === true }
  catch { /* A malformed request must never authorize a different response protocol. */ }
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  let bodyResponse = response, stream = contentType === 'text/event-stream'
  if (!contentType || contentType === 'text/plain') {
    observer?.stage('framing_probe')
    const probed = await probeModelResponse(response, signal, observer)
    bodyResponse = probed.response; stream = probed.format === 'sse'
  } else if (responsesStream && !stream && !contentType.endsWith('/json') && !contentType.endsWith('+json')) {
    void response.body?.cancel().catch(() => {})
    throw providerFault('invalid_response', 'Unexpected model response content type')
  }
  if (stream) {
    if (!responsesStream) {
      void bodyResponse.body?.cancel().catch(() => {})
      throw providerFault('invalid_response', 'Unexpected model event-stream protocol')
    }
    observer?.stage('sse_read')
    return completedResponseText(bodyResponse, signal, apiKey,
      { terminalBytes, eventBytes: terminalBytes, totalBytes: Math.max(8000000, Math.min(64000000, terminalBytes * 4)) }, observer)
  }
  observer?.stage('json_read')
  const raw = await responseText(bodyResponse, signal, terminalBytes, observer)
  if (raw.includes(apiKey)) throw providerFault('invalid_response', 'credential in response')
  return raw
}
