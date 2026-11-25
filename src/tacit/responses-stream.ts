/** Bounded Responses SSE reader: only an authoritative completed response can become model output. */
import { providerFault, ProviderTerminalFailure, terminalDiagnostic, safeEventKind, throwIfProviderAborted, type TransportObserver } from './provider-diagnostics.ts'
export interface ResponsesStreamLimits { totalBytes: number; eventBytes: number; terminalBytes: number }
const DEFAULT_LIMITS: ResponsesStreamLimits = { totalBytes: 8_000_000, eventBytes: 1_000_000, terminalBytes: 1_000_000 }

/** Probe a small framing prefix, then hand one lossless replay stream to exactly one consumer. No clone/tee. */
export async function probeModelResponse(response: Response, signal: AbortSignal, observer?: TransportObserver): Promise<{ response: Response; format: 'sse' | 'json' }> {
  if (!response.body) throw providerFault('incomplete', 'Empty model response')
  const reader = response.body.getReader(), prefixDecoder = new TextDecoder('utf-8', { fatal: true }), chunks: Uint8Array[] = []
  const prefixLimit = 4096
  let inspected = 0, buffered = 0, reads = 0, prefix = '', transferred = false, closed = false
  const finish = (cancel: boolean) => {
    if (closed) return
    closed = true; signal.removeEventListener('abort', abort)
    if (cancel) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const abort = () => {
    if (transferred) finish(true)
    else void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    throwIfProviderAborted(signal, observer)
    let format: 'sse' | 'json' | undefined
    while (!format) {
      let part: ReadableStreamReadResult<Uint8Array>
      try { part = await reader.read() } catch (error) { observer?.networkError?.(error); throw providerFault('network_error', 'Model response read failed') }
      throwIfProviderAborted(signal, observer)
      if (part.done) throw providerFault('incomplete', 'Model response has no recognized framing')
      buffered += part.value.byteLength
      if (buffered > DEFAULT_LIMITS.totalBytes || ++reads > prefixLimit) throw providerFault('limit', 'Model response framing exceeds limit')
      chunks.push(part.value)
      const peek = part.value.subarray(0, prefixLimit - inspected)
      inspected += peek.byteLength
      try { prefix += prefixDecoder.decode(peek, { stream: true }) }
      catch { throw providerFault('invalid_response', 'Invalid UTF-8 model response framing') }
      const candidate = prefix.replace(/^[\s\uFEFF]+/u, '')
      const literals = ['true', 'false', 'null']
      if (['{', '[', '"'].some(token => candidate.startsWith(token)) || /^-?\d/.test(candidate) || literals.some(token => candidate.startsWith(token))) format = 'json'
      else if (candidate.startsWith(':') || candidate.startsWith('event:') || candidate.startsWith('data:')) format = 'sse'
      else if (candidate && !['event:', 'data:', '-', ...literals].some(token => token.startsWith(candidate))) throw providerFault('invalid_response', 'Unrecognized model response framing')
      if (!format && inspected >= prefixLimit) throw providerFault('limit', 'Model response framing exceeds limit')
    }
    let index = 0
    const replay = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          throwIfProviderAborted(signal, observer)
          if (index < chunks.length) { controller.enqueue(chunks[index++]!); return }
          let part: ReadableStreamReadResult<Uint8Array>
      try { part = await reader.read() } catch (error) { observer?.networkError?.(error); throw providerFault('network_error', 'Model response read failed') }
      throwIfProviderAborted(signal, observer)
          if (part.done) { finish(false); controller.close() }
          else controller.enqueue(part.value)
        } catch (error) {
          finish(true)
          controller.error(signal.aborted && !observer ? signal.reason : providerFault('network_error', 'Model response read failed'))
        }
      },
      cancel() { finish(true) },
    }, { highWaterMark: 0 })
    const wrapped = new Response(replay, { status: response.status, statusText: response.statusText, headers: response.headers })
    transferred = true
    return { response: wrapped, format }
  } finally { if (!transferred) finish(true) }
}

/** Read a Responses stream without exposing deltas, raw failures or credentials to callers. */
export async function completedResponseText(response: Response, signal: AbortSignal, apiKey: string,
  limits: Partial<ResponsesStreamLimits> = {}, observer?: TransportObserver): Promise<string> {
  const cap = { ...DEFAULT_LIMITS, ...limits }
  if (Object.values(cap).some(value => !Number.isSafeInteger(value) || value <= 0)) throw providerFault('limit', 'Invalid model stream limit')
  if (!response.body) throw providerFault('incomplete', 'Empty model stream')
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let total = 0, eventBytes = 0, lineParts: string[] = [], afterCR = false, eventName = '', data: string[] = [], secretTail = ''
  let completed: string | undefined, preamble = true
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const checkSecret = (text: string) => {
    if (!apiKey) return
    const joined = secretTail + text
    if (joined.includes(apiKey)) throw providerFault('invalid_response', 'Credential in model stream')
    secretTail = apiKey.length > 1 ? joined.slice(1 - apiKey.length) : ''
  }
  const checkValues = (value: unknown) => {
    if (!apiKey) return
    const stack = [value]
    while (stack.length) {
      const item = stack.pop()
      if (typeof item === 'string' && item.includes(apiKey)) throw providerFault('invalid_response', 'Credential in model stream')
      if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) {
        if (key.includes(apiKey)) throw providerFault('invalid_response', 'Credential in model stream')
        stack.push(child)
      }
    }
  }
  const dispatch = () => {
    const named = eventName
    if (!data.length && ['response.failed', 'response.incomplete', 'response.error', 'error'].includes(named)) {
      observer?.terminal(safeEventKind(named))
      throw providerFault(named === 'response.incomplete' ? 'incomplete' : 'stream_failed', 'Model stream did not complete successfully')
    }
    if (!data.length) { eventName = ''; return }
    const raw = data.join('\n')
    data = []; eventName = ''
    // The sentinel is not proof of completed output, nor a valid payload for a named model event.
    if (raw === '[DONE]' && (!named || named === 'message')) return
    let event: unknown
    try { event = JSON.parse(raw) } catch { throw providerFault('invalid_json', 'Malformed model stream event') }
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw providerFault('invalid_json', 'Malformed model stream event')
    checkValues(event)
    const payload = event as Record<string, unknown>
    if (payload.type !== undefined && (typeof payload.type !== 'string' || !payload.type)) throw providerFault('invalid_response', 'Malformed model stream event type')
    const kind = typeof payload.type === 'string' ? payload.type : named
    if (!kind || kind === 'message' || (named && named !== 'message' && named !== kind)) throw providerFault('invalid_response', 'Malformed model stream event type')
    observer?.event(safeEventKind(kind))
    if (kind === 'response.output_item.added' && payload.item && typeof payload.item === 'object'
      && (payload.item as Record<string, unknown>).type === 'function_call')
      observer?.toolEvent?.('start', payload.output_index, (payload.item as Record<string, unknown>).name)
    if (kind === 'response.function_call_arguments.delta' && typeof payload.delta === 'string')
      observer?.toolEvent?.('delta', payload.output_index, undefined, Buffer.byteLength(payload.delta, 'utf8'))
    if (kind === 'response.function_call_arguments.done') observer?.toolEvent?.('done', payload.output_index)
    if (['response.failed', 'response.incomplete', 'response.error', 'error'].includes(kind)) {
      observer?.terminal(safeEventKind(kind))
      observer?.providerError?.(payload)
      if (kind === 'response.incomplete' || kind === 'response.failed')
        throw new ProviderTerminalFailure(terminalDiagnostic(kind === 'response.incomplete' ? 'incomplete' : 'failed', payload.response, apiKey))
      throw providerFault('stream_failed', 'Model stream did not complete successfully')
    }
    if (kind !== 'response.completed') return // Well-formed progress/metadata events are not authoritative output.
    observer?.terminal('completed')
    const final = payload.response
    if (!final || typeof final !== 'object' || Array.isArray(final)) throw providerFault('invalid_response', 'Invalid completed model response')
    const envelope = final as Record<string, unknown>
    if (payload.error || envelope.status !== 'completed' || envelope.error || envelope.incomplete_details || !Array.isArray(envelope.output))
      throw providerFault('invalid_response', 'Invalid completed model response')
    const text = JSON.stringify(envelope)
    if (Buffer.byteLength(text, 'utf8') > cap.terminalBytes) throw providerFault('limit', 'Completed model response exceeds limit')
    completed = text
  }
  const line = () => {
    const text = lineParts.join(''); lineParts = []
    if (!text) { dispatch(); eventBytes = 0; return }
    if (text.startsWith(':')) return
    const colon = text.indexOf(':'), field = colon < 0 ? text : text.slice(0, colon)
    let value = colon < 0 ? '' : text.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') eventName = value
    // id, retry and unknown SSE fields are legal framing metadata, not model events.
  }
  const addBytes = (count: number) => {
    eventBytes += count
    if (eventBytes > cap.eventBytes) throw providerFault('limit', 'Model stream event exceeds limit')
  }
  const consume = (text: string) => {
    checkSecret(text)
    if (preamble) {
      const leading = text.match(/^[\s\uFEFF]+/u)?.[0] ?? ''
      addBytes(Buffer.byteLength(leading, 'utf8')); text = text.slice(leading.length)
      if (!text) return
      preamble = false
    }
    let start = 0
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!
      if (afterCR) {
        afterCR = false
        if (char === '\n') { addBytes(1); start = i + 1; continue }
      }
      if (char !== '\n' && char !== '\r') continue
      const fragment = text.slice(start, i)
      addBytes(Buffer.byteLength(fragment, 'utf8') + 1); lineParts.push(fragment); line()
      start = i + 1; afterCR = char === '\r'
      if (completed !== undefined) return
    }
    if (start < text.length) {
      const fragment = text.slice(start)
      addBytes(Buffer.byteLength(fragment, 'utf8')); lineParts.push(fragment)
    }
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    throwIfProviderAborted(signal, observer)
    while (true) {
      let part: ReadableStreamReadResult<Uint8Array>
      try { part = await reader.read() } catch (error) { observer?.networkError?.(error); throw providerFault('network_error', 'Model response read failed') }
      throwIfProviderAborted(signal, observer)
      if (part.done) {
        let tail: string
        try { tail = decoder.decode() } catch { throw providerFault('invalid_response', 'Invalid UTF-8 model stream') }
        consume(tail)
        // An undelimited final event is truncated SSE, not a completed event.
        if (completed === undefined) throw providerFault('incomplete', 'Model stream ended without a completed response')
        return completed
      }
      total += part.value.byteLength
      if (total > cap.totalBytes) throw providerFault('limit', 'Model stream exceeds limit')
      let text: string
      try { text = decoder.decode(part.value, { stream: true }) } catch { throw providerFault('invalid_response', 'Invalid UTF-8 model stream') }
      consume(text)
      if (completed !== undefined) return completed
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    // Cancellation is invoked, not awaited: an upstream cancel hook must not hold a terminal result forever.
    cancel(); reader.releaseLock()
  }
}
