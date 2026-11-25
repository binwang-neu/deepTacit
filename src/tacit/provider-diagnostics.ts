import { WIRE_FAILURE_REASONS, type WireFailureReason } from './provider-wire-error.ts'
/** Numeric/fixed-enum provider telemetry. Never copy arbitrary error, header or event text. */
export const PROVIDER_STAGES = ['prepare', 'fetch_headers', 'framing_probe', 'sse_read', 'json_read', 'json_parse', 'wire_validate', 'ledger_settle'] as const
export type ProviderStage = typeof PROVIDER_STAGES[number]
export const SAFE_FAILURE_CODES = ['timeout', 'parent_cancel', 'network_error', 'provider_http', 'stream_failed', 'incomplete', 'limit', 'invalid_json', 'invalid_response', 'unknown'] as const
export type SafeFailureCode = typeof SAFE_FAILURE_CODES[number]
export type ContentTypeKind = 'missing' | 'sse' | 'json' | 'plain' | 'other'
export type SafeEventKind = 'created' | 'progress' | 'text_delta' | 'tool_delta' | 'completed' | 'failed' | 'incomplete' | 'error' | 'other'
export type ParentCancelKind = 'user' | 'parent' | 'disposed' | 'hook' | 'other'
type ReviewToolKind = 'legacy_submit' | 'checkpoint_save' | 'checkpoint_commit' | 'other'
const providerErrorCodes = ['context_length_exceeded', 'rate_limit_exceeded', 'insufficient_quota', 'invalid_request_error',
  'invalid_api_key', 'model_not_found', 'server_error', 'overloaded_error', 'upstream_error'] as const
type ProviderErrorCode = typeof providerErrorCodes[number]
export interface TransportObserver {
  stage(stage: ProviderStage): void
  headers(status: number, contentType: ContentTypeKind): void
  bytes(count: number): void
  event(kind: SafeEventKind): void
  terminal(kind: SafeEventKind): void
  networkError?(error: unknown): void
  providerError?(event: unknown): void
  toolEvent?(kind: 'start' | 'delta' | 'done', outputIndex: unknown, name?: unknown, deltaBytes?: number): void
  wireFailure?(reason: WireFailureReason): void
  fail(code: SafeFailureCode): void
}
export interface SafeTransportDiagnostic {
  code: SafeFailureCode
  networkCode?: string
  wireFailureReason?: WireFailureReason
  providerErrorCode?: ProviderErrorCode
  stage: ProviderStage
  actualElapsedMs: number
  /** Zero means no adapter total deadline; parent cancellation remains active. */
  deadlineMs: number
  firstAbortSource: 'none' | 'deadline' | 'parent'
  parentCancelKind?: ParentCancelKind
  httpStatus?: number
  contentType?: ContentTypeKind
  bytesReceived: number
  headersObserved: boolean
  headersAtMs?: number
  firstByteAtMs?: number
  lastByteAtMs?: number
  terminalObserved: boolean
  terminalAtMs?: number
  lastEventKind?: SafeEventKind
  streamEventCount?: number
  toolCallCount?: number
  toolArgumentDeltaBytes?: number
  largestToolArgumentBytes?: number
  toolArgumentDoneCount?: number
  lastReviewTool?: ReviewToolKind
  toolTrackingLimited?: boolean
}
export interface ProviderTerminal {
  status: 'incomplete' | 'failed'
  reason: 'max_output_tokens' | 'content_filter' | 'provider_error' | 'unknown'
  responseId?: string
  usage?: { inputTokens: number; outputTokens: number }
}
/** Authoritative terminal status, separate from whether billing usage was reported. */
export class ProviderTerminalFailure extends Error {
  readonly terminal: ProviderTerminal
  constructor(terminal: ProviderTerminal) { super('Provider returned ' + terminal.status); this.terminal = terminal }
}
export function terminalDiagnostic(status: 'incomplete' | 'failed', response: unknown, apiKey: string): ProviderTerminal {
  const item = response && typeof response === 'object' ? response as Record<string, any> : {}
  const reason = item.incomplete_details?.reason
  const usage = item.usage
  return { status, reason: reason === 'max_output_tokens' || reason === 'content_filter' ? reason : status === 'failed' ? 'provider_error' : 'unknown',
    ...(typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(item.id) && (!apiKey || !item.id.includes(apiKey)) ? { responseId: item.id } : {}),
    ...(Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens >= 0 && Number.isSafeInteger(usage?.output_tokens) && usage.output_tokens >= 0
      ? { usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } } : {}) }
}
/** Trusted parser failures carry only a fixed classification; callers never persist their message or stack. */
export class SafeProviderError extends Error {
  readonly safeCode: SafeFailureCode
  constructor(safeCode: SafeFailureCode, message = 'Model transport failed') { super(message); this.safeCode = safeCode }
}
export const providerFault = (code: SafeFailureCode, message: string): SafeProviderError => new SafeProviderError(code, message)
/** Preserve legacy direct-reader abort behavior; traced production calls never surface arbitrary signal reasons. */
export function throwIfProviderAborted(signal: AbortSignal, observer?: TransportObserver): void {
  if (signal.aborted && observer) throw providerFault('unknown', 'Model request aborted')
  signal.throwIfAborted()
}
export function contentTypeKind(value: string | null): ContentTypeKind {
  if (!value) return 'missing'
  const type = value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (type === 'text/event-stream') return 'sse'
  if (type === 'text/plain') return 'plain'
  return type.endsWith('/json') || type.endsWith('+json') ? 'json' : 'other'
}
export function safeEventKind(value: unknown): SafeEventKind {
  switch (value) {
    case 'response.created': return 'created'
    case 'response.in_progress': case 'response.queued': return 'progress'
    case 'response.output_text.delta': return 'text_delta'
    case 'response.function_call_arguments.delta': return 'tool_delta'
    case 'response.completed': return 'completed'
    case 'response.failed': return 'failed'
    case 'response.incomplete': return 'incomplete'
    case 'response.error': case 'error': return 'error'
    default: return 'other'
  }
}
const ownValue = (value: unknown, key: string): unknown => {
  if (!value || typeof value !== 'object') return undefined
  try { return Object.getOwnPropertyDescriptor(value, key)?.value } catch { return undefined }
}
const cancelKind = (value: unknown): ParentCancelKind => {
  const kind = typeof value === 'string' ? value : ownValue(value, 'kind')
  return kind === 'user' || kind === 'parent' || kind === 'disposed' || kind === 'hook' ? kind : 'other'
}
const networkCodes = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']
const networkFailure = (error: unknown) => [ownValue(error, 'code'), ownValue(ownValue(error, 'cause'), 'code')].some(code => typeof code === 'string' && networkCodes.includes(code))
const number = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(1e12, value)) : 0
const eventKinds: readonly string[] = ['created', 'progress', 'text_delta', 'tool_delta', 'completed', 'failed', 'incomplete', 'error', 'other']
/** One operation's trace; its snapshot is reconstructed field by field and cannot accept arbitrary metadata. */
export class ProviderTrace implements TransportObserver {
  private readonly options: { deadlineMs: number; deadlineSignal: AbortSignal; parentSignal?: AbortSignal; clock?: () => number }
  private readonly clock: () => number
  private readonly started: number
  private current: ProviderStage = 'prepare'
  private firstAbort: SafeTransportDiagnostic['firstAbortSource'] = 'none'
  private parentKind?: ParentCancelKind
  private status?: number
  private type?: ContentTypeKind
  private count = 0
  private headersAt?: number
  private firstByte?: number
  private lastByte?: number
  private terminalAt?: number
  private lastEvent?: SafeEventKind
  private wireReason?: WireFailureReason
  private failure?: SafeFailureCode
  private networkCode?: string
  private providerErrorCode?: ProviderErrorCode
  private eventCount = 0
  private argumentBytes = 0
  private argumentDone = 0
  private toolLimited = false
  private lastReviewTool?: ReviewToolKind
  private readonly toolItems = new Map<number, number>()
  private readonly deadlineAbort = () => { if (this.firstAbort === 'none') this.firstAbort = 'deadline' }
  private readonly parentAbort = () => { if (this.firstAbort === 'none') { this.firstAbort = 'parent'; this.parentKind = cancelKind(this.options.parentSignal?.reason) } }
  constructor(options: { deadlineMs: number; deadlineSignal: AbortSignal; parentSignal?: AbortSignal; clock?: () => number }) {
    this.options = options
    this.clock = options.clock ?? (() => performance.now()); this.started = this.clock()
    // A pre-aborted parent predates the fresh deadline signal used by the adapter.
    if (options.parentSignal?.aborted) this.parentAbort()
    else if (options.deadlineSignal.aborted) this.deadlineAbort()
    options.deadlineSignal.addEventListener('abort', this.deadlineAbort, { once: true })
    options.parentSignal?.addEventListener('abort', this.parentAbort, { once: true })
  }
  private elapsed() { return Math.round(number(this.clock() - this.started)) }
  stage(stage: ProviderStage): void { if ((PROVIDER_STAGES as readonly string[]).includes(stage)) this.current = stage }
  headers(status: number, type: ContentTypeKind): void {
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.status = status
    this.type = ['missing', 'sse', 'json', 'plain', 'other'].includes(type) ? type : 'other'
    this.headersAt ??= this.elapsed()
  }
  bytes(count: number): void {
    if (!Number.isSafeInteger(count) || count <= 0) return
    this.count = number(this.count + count); this.firstByte ??= this.elapsed(); this.lastByte = this.elapsed()
  }
  event(kind: SafeEventKind): void { this.lastEvent = eventKinds.includes(kind) ? kind : 'other'; this.eventCount = number(this.eventCount + 1) }
  terminal(kind: SafeEventKind): void { this.lastEvent = eventKinds.includes(kind) ? kind : 'other'; this.terminalAt ??= this.elapsed() }
  toolEvent(kind: 'start' | 'delta' | 'done', index: unknown, name?: unknown, deltaBytes = 0): void {
    if (!Number.isSafeInteger(index) || Number(index) < 0 || Number(index) > 1_000_000) return
    const key = Number(index)
    if (!this.toolItems.has(key)) {
      if (this.toolItems.size >= 128) { this.toolLimited = true; return }
      this.toolItems.set(key, 0)
    }
    if (kind === 'start') this.lastReviewTool = name === 'tacit_skill_check_submit' ? 'legacy_submit'
      : name === 'tacit_skill_check_save_batch' ? 'checkpoint_save' : name === 'tacit_skill_check_commit' ? 'checkpoint_commit' : 'other'
    if (kind === 'delta' && Number.isSafeInteger(deltaBytes) && deltaBytes > 0) {
      this.argumentBytes = number(this.argumentBytes + deltaBytes)
      this.toolItems.set(key, number(this.toolItems.get(key)! + deltaBytes))
    }
    if (kind === 'done') this.argumentDone = number(this.argumentDone + 1)
  }
  wireFailure(reason: WireFailureReason): void { if ((WIRE_FAILURE_REASONS as readonly string[]).includes(reason)) this.wireReason = reason }
  fail(code: SafeFailureCode): void { if ((SAFE_FAILURE_CODES as readonly string[]).includes(code)) this.failure ??= code }
  networkError(error: unknown): void {
    const code = [ownValue(error, 'code'), ownValue(ownValue(error, 'cause'), 'code')].find(value => typeof value === 'string' && networkCodes.includes(value))
    if (typeof code === 'string') this.networkCode ??= code
  }
  providerError(event: unknown): void {
    const error = ownValue(event, 'error'), responseError = ownValue(ownValue(event, 'response'), 'error')
    const code = [error, responseError, event].flatMap(value => [ownValue(value, 'code'), ownValue(value, 'type')])
      .find(value => typeof value === 'string' && (providerErrorCodes as readonly string[]).includes(value))
    if (typeof code === 'string') this.providerErrorCode ??= code as ProviderErrorCode
  }
  snapshot(error?: unknown, fallback: SafeFailureCode = 'unknown'): SafeTransportDiagnostic {
    this.networkError(error)
    const safeFallback = (SAFE_FAILURE_CODES as readonly string[]).includes(fallback) ? fallback : 'unknown'
    const code = this.firstAbort === 'deadline' ? 'timeout' : this.firstAbort === 'parent' ? 'parent_cancel'
      : error instanceof SafeProviderError && (SAFE_FAILURE_CODES as readonly string[]).includes(error.safeCode) ? error.safeCode
      : this.failure ?? (networkFailure(error) || this.current === 'fetch_headers' && error !== undefined ? 'network_error' : safeFallback)
    return { code, ...(this.wireReason ? { wireFailureReason: this.wireReason } : {}), ...(this.networkCode ? { networkCode: this.networkCode } : {}), ...(this.providerErrorCode ? { providerErrorCode: this.providerErrorCode } : {}), stage: this.current, actualElapsedMs: this.elapsed(), deadlineMs: number(this.options.deadlineMs), firstAbortSource: this.firstAbort,
      ...(this.parentKind ? { parentCancelKind: this.parentKind } : {}), ...(this.status !== undefined ? { httpStatus: this.status } : {}),
      ...(this.type ? { contentType: this.type } : {}), bytesReceived: this.count, headersObserved: this.headersAt !== undefined,
      ...(this.headersAt !== undefined ? { headersAtMs: this.headersAt } : {}), ...(this.firstByte !== undefined ? { firstByteAtMs: this.firstByte } : {}),
      ...(this.lastByte !== undefined ? { lastByteAtMs: this.lastByte } : {}), terminalObserved: this.terminalAt !== undefined,
      ...(this.terminalAt !== undefined ? { terminalAtMs: this.terminalAt } : {}), ...(this.lastEvent ? { lastEventKind: this.lastEvent } : {}),
      streamEventCount: this.eventCount, toolCallCount: this.toolItems.size, toolArgumentDeltaBytes: this.argumentBytes,
      largestToolArgumentBytes: Math.max(0, ...this.toolItems.values()), toolArgumentDoneCount: this.argumentDone,
      ...(this.lastReviewTool ? { lastReviewTool: this.lastReviewTool } : {}), ...(this.toolLimited ? { toolTrackingLimited: true } : {}) }
  }
  dispose(): void { this.options.deadlineSignal.removeEventListener('abort', this.deadlineAbort); this.options.parentSignal?.removeEventListener('abort', this.parentAbort) }
}
/** Tap the single original body before framing/probe/replay so consumed bytes are never counted twice. */
export function observeResponse(response: Response, observer?: TransportObserver): Response {
  if (!observer || !response.body) return response
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { observer.bytes(chunk.byteLength); controller.enqueue(chunk) },
  }, undefined, { highWaterMark: 0 }))
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}
