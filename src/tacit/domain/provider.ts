import { WireResponseError } from '../provider-wire-error.ts'
/** Harness-owned provider adapter. No Run, Agent loop, workflow or retries live here. */
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { LlmAdapter, LlmError, ToolCallId, ReasoningEffortId, attributionHeaders, resolveRetryPolicy,
  type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { apiProtocol, modelEndpoint, type ModelConfig } from '../deepseek.ts'
import { postModel, prepareModelBody, ProviderFailure } from '../provider-transport.ts'
import { wireRequest, wireResponse } from '../llm-protocol.ts'
import { BudgetLedger, UnresolvedProviderCall, type CallAttribution } from './budget.ts'
import { domainDigest } from './repository.ts'
import { providerGeneration } from './provider-readiness.ts'
import { ProviderTrace, ProviderTerminalFailure, terminalDiagnostic, providerFault, type SafeFailureCode } from '../provider-diagnostics.ts'
import { projectProviderContext } from './provider-context.ts'
import { modelDeadlineSignal } from '../model-timeout.ts'

export interface ProviderHost {
  /** Resolve the credential once for this provider operation; never cache across operations. */
  configuration(): ModelConfig | Promise<ModelConfig>
  ledger: BudgetLedger
  /** Fail closed unless the Session has a server-owned case/task attribution. */
  attribution(sessionId: string, options?: GenerateOptions): Omit<CallAttribution, 'callId'>
  attachments: Pick<AttachmentStore, 'readImage'>
  observeInput?(callId: string, options: GenerateOptions, outbound: { toolCallId: string; text: string }[]): void
  /** Host validates an explicit bounded human grant; Harness remains the sole retry owner. */
  authorizeTransientRecovery?(callId: string): boolean
  transport?: typeof fetch
}
/** Adapts configured model transport to the Harness LLM service and durable history. */
export class TacitProviderAdapter extends LlmAdapter {
  constructor(private readonly host: ProviderHost) { super() }
  override providerInfo(provider: string) { return { id: provider, name: 'DeepTacit configured model' } }
  override providerRetryPolicy() {
    // Harness's retry plugin owns these retries. Quota and unknown-billing calls never match.
    return resolveRetryPolicy({ mode: 'normal', maxRetries: 2, retryableCodes: ['RATE_LIMIT', 'UPSTREAM'],
      backoff: { initialDelayMs: 8000, maxDelayMs: 86400_000, jitterRatio: 0.2 } }, 'deeptacit.provider.retry')
  }
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    let config: ModelConfig
    try { config = await this.host.configuration() }
    catch { return [{ provider, id: 'unconfigured', name: '等待模型配置', inputModalities: ['text'] }] }
    return [{ provider, id: config.model, name: config.model, inputModalities: config.supportsImages ? ['text', 'image'] : ['text'] }]
  }
  private modelInfo(provider: string, model: string, config: ModelConfig): LlmResolvedModelInfo {
    return { provider, id: model, name: model, inputModalities: config.supportsImages ? ['text', 'image'] : ['text'],
      ...(config.maxOutputTokens !== undefined ? { defaultMaxTokens: config.maxOutputTokens } : {}),
      ...(config.contextWindow ? { context: { contextWindow: config.contextWindow } } : {}),
      ...(config.reasoningEffort ? { reasoning: { defaultEffort: ReasoningEffortId(config.reasoningEffort),
        efforts: [{ id: ReasoningEffortId(config.reasoningEffort), name: config.reasoningEffort }] } } : {}) }
  }
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    let config: ModelConfig
    try { config = await this.host.configuration() }
    catch {
      if (model === 'unconfigured') return { provider, id: model, name: '等待模型配置', inputModalities: ['text'], defaultMaxTokens: 8192 }
      throw new LlmError('Model configuration is unavailable', 'CONFIG')
    }
    if (model !== config.model) throw new LlmError('Model is not configured for this host', 'MODEL_NOT_FOUND')
    return this.modelInfo(provider, model, config)
  }
  override async prepareCall(provider: string, model: string): Promise<PreparedAdapterCall> {
    const config = Object.freeze({ ...await this.host.configuration() })
    if (model !== config.model) throw new LlmError('Model is not configured for this host', 'MODEL_NOT_FOUND')
    return { model: this.modelInfo(provider, model, config),
      stream: options => this.dispatch(options, config) }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* this.dispatch(options, { ...await this.host.configuration() })
  }
  private async *dispatch(options: GenerateOptions, config: ModelConfig): AsyncIterable<StreamChunk> {
    if (['xai', 'trustedtunnel'].includes(config.provider ?? '') && apiProtocol(config) !== 'responses') throw new LlmError('Configured provider requires Responses', 'CONFIG')
    if (!options.sessionId) throw new LlmError('A durable Session is required', 'UNATTRIBUTED_CALL')
    if (options.model !== config.model) throw new LlmError('Model is not configured for this host', 'MODEL_NOT_FOUND')
    const attribution = this.host.attribution(options.sessionId, options)
    if (attribution.sessionId !== options.sessionId) throw new LlmError('Invalid Session attribution', 'UNATTRIBUTED_CALL')
    const generation = providerGeneration(config), wait = this.host.ledger.providerWait(generation)
    if (wait) throw new LlmError('Provider is waiting: ' + wait.reason, wait.reason === 'TRANSPORT_COOLDOWN' ? 'UPSTREAM'
      : wait.until ? 'RATE_LIMIT' : wait.reason === 'RATE_LIMIT' ? 'RATE_LIMIT_WAIT' : 'PROVIDER_ACCOUNT_WAIT',
      wait.until ? { providerRetryAfterMs: Math.max(500, wait.until - Date.now()) } : {})
    const deadlineSignal = modelDeadlineSignal(config.timeoutMs)
    const trace = new ProviderTrace({ deadlineMs: config.timeoutMs, deadlineSignal, parentSignal: options.signal })
    const signal = AbortSignal.any([deadlineSignal, ...options.signal ? [options.signal] : []])
    let dispatched = false, surfaced: LlmError | undefined
    try {
    if (signal.aborted) throw (surfaced = new LlmError('Provider call cancelled before dispatch', 'ABORTED'))
    // Authors and independent verifiers compare several originals in the same request. A two-image
    // navigation window can otherwise cycle through them without ever retaining all.
    const projected = projectProviderContext(options.messages,
      { ...(options.tools?.some(tool => ['tacit_verify', 'tacit_skill_check_submit', 'tacit_skill_draft_commit'].includes(tool.name)) ? { maxHistoricalImages: 8 } : {}),
        coordinatorNavigation: !!options.tools?.some(tool => tool.name === 'tacit_route') })
    const messages: Record<string, unknown>[] = [], history: unknown[] = []
    if (options.system) messages.push({ role: 'system', content: options.system })
    let imageBytes = 0
    const encodedImages = new Map<string, string>()
    const imageHashes = new Set<string>()
    for (const message of projected.messages) {
      const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (message.content.some(block => block.type === 'file')) throw new LlmError('Read parsed file text with domain tools first', 'UNSUPPORTED_INPUT')
      if (message.role === 'tool') messages.push({ role: 'tool', tool_call_id: message.source.callId, content: text })
      const calls = message.content.filter(block => block.type === 'tool-call').map(block => ({
        id: block.id, type: 'function', function: { name: block.name, arguments: block.arguments } }))
      if (message.role === 'assistant' && message.source.replayState) {
        const replay = message.source.replayState as { response?: { protocol?: string; envelope?: unknown } }
        if (replay.response?.protocol === apiProtocol(config) && replay.response.envelope) history.push(replay.response.envelope)
      }
      const images = message.content.filter(block => block.type === 'image')
      if (images.length && (!config.supportsImages || apiProtocol(config) !== 'responses' || !['user', 'tool'].includes(message.role)))
        throw new LlmError('This route does not admit native images in this message', 'UNSUPPORTED_INPUT')
      let content: unknown = text || null
      if (images.length) {
        const parts: Record<string, unknown>[] = text ? [{ type: 'input_text', text }] : []
        for (const image of images) {
          const stored = await this.host.attachments.readImage(image.attachment, signal)
          imageBytes += stored.data.byteLength
          imageHashes.add(createHash('sha256').update(stored.data).digest('hex'))
          const reference = `tacit:image:${encodedImages.size}`
          encodedImages.set(reference, `data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`)
          parts.push({ type: 'input_image', image_url: reference })
        }
        content = parts
      }
      // Responses function_call_output is text; native tool images follow as a source-labelled user input.
      if (message.role === 'tool') {
        if (images.length) messages.push({ role: 'user', content })
      } else messages.push({ role: message.role, content, ...calls.length ? { tool_calls: calls } : {} })
    }
    const tools = options.tools?.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }))
    const maxTokens = options.maxTokens ?? config.maxOutputTokens
    if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || config.maxOutputTokens !== undefined && maxTokens > config.maxOutputTokens))
      throw (surfaced = new LlmError('Output exceeds configured model capacity', 'MODEL_OUTPUT_LIMIT'))
    if (options.reasoningEffort && config.reasoningEffort && options.reasoningEffort !== config.reasoningEffort)
      throw (surfaced = new LlmError('Reasoning effort differs from configured route', 'CONFIG'))
    const payload = wireRequest(config, { messages, ...tools?.length ? { tools } : {} }, maxTokens, history)
    const prepared = prepareModelBody(payload, config.apiKey)
    // Inspect text first. Encoded binary is generated only from verified durable attachments.
    const safePayload = JSON.parse(prepared.text)
    for (const message of safePayload.input ?? []) for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part.type === 'input_image' && encodedImages.has(part.image_url)) part.image_url = encodedImages.get(part.image_url)
    }
    const text = JSON.stringify(safePayload)
    const callId = 'call-' + randomUUID(), ledger = this.host.ledger
    // Explicit conservative reservation, distinct from provider-reported settlement.
    signal.throwIfAborted()
    if (maxTokens === undefined && ledger.get(attribution.budgetId)?.mode !== 'meter-only')
      throw (surfaced = new LlmError('A limited case requires an explicit output reservation limit', 'OUTPUT_RESERVATION_REQUIRED'))
    try { ledger.reserve({ ...attribution, callId }, Buffer.byteLength(prepared.text) + imageBytes, maxTokens ?? 0, config.timeoutMs) }
    catch (error) {
      throw (surfaced = error instanceof UnresolvedProviderCall
        ? new LlmError('Provider result is unknown; reconcile or explicitly authorize another charged attempt', 'CALL_RESULT_UNKNOWN')
        : new LlmError('Case budget admission failed; inspect case limits', 'CASE_BUDGET_WAIT'))
    }
    ledger.dispatch(callId, config.provider ?? 'compatible', options.model,
      { protocol: apiProtocol(config), endpoint: modelEndpoint(config), digest: domainDigest(safePayload), generation, policyEvents: prepared.events,
        transport: this.host.transport ? 'injected' : 'network', imageHashes: [...imageHashes],
        modelParameters: { contextWindow: config.contextWindow, maxOutputTokens: maxTokens, reasoningEffort: config.reasoningEffort },
        toolResultCount: messages.filter(message => message.role === 'tool').length, contextProjection: projected.report,
        wireBytes: Buffer.byteLength(text), inputItems: (safePayload.input ?? safePayload.messages ?? []).length, toolDefinitions: tools?.length ?? 0 })
    dispatched = true
    let envelope: ReturnType<typeof wireResponse>
    try {
      const outbound = (apiProtocol(config) === 'responses' ? safePayload.input : safePayload.messages) as Record<string, unknown>[]
      this.host.observeInput?.(callId, options, (outbound ?? []).flatMap(message => message.type === 'function_call_output' && typeof message.output === 'string'
        ? [{ toolCallId: String(message.call_id), text: message.output }] : message.role === 'tool' && typeof message.content === 'string'
          ? [{ toolCallId: String(message.tool_call_id), text: message.content }] : []))
      const raw = await postModel(modelEndpoint(config), config.apiKey, text, signal, this.host.transport, attributionHeaders(), trace)
      trace.stage('json_parse')
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { throw providerFault('invalid_json', 'Invalid provider JSON response') }
      if (parsed && typeof parsed === 'object' && ['incomplete', 'failed'].includes((parsed as any).status))
        throw new ProviderTerminalFailure(terminalDiagnostic((parsed as any).status, parsed, config.apiKey))
      trace.stage('wire_validate')
      try { envelope = wireResponse(config, parsed) } catch (error) {
        if (error instanceof WireResponseError) trace.wireFailure(error.reason)
        throw providerFault('invalid_response', 'Invalid completed provider response')
      }
      trace.stage('ledger_settle')
      const usage = envelope.usage
      if (Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens >= 0 && Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0)
        ledger.settle(callId, usage.prompt_tokens, usage.completion_tokens, {
          digest: domainDigest(envelope),
          ...typeof envelope.id === 'string' ? { responseId: envelope.id } : {},
          tools: (envelope.choices[0]?.message?.tool_calls ?? []).map((call: { id: string; function: { name: string } }) => ({ name: call.function.name, callId: call.id })),
        })
      else ledger.unknown(callId, { reason: 'Provider omitted authoritative usage', transport: trace.snapshot(undefined, 'incomplete') })
    } catch (error) {
      if (error instanceof ProviderTerminalFailure) {
        ledger.terminal(callId, error.terminal, trace.snapshot(undefined, error.terminal.status === 'incomplete' ? 'incomplete' : 'stream_failed'))
        throw (surfaced = new LlmError('Provider returned ' + error.terminal.status + ': ' + error.terminal.reason,
          error.terminal.reason === 'max_output_tokens' ? 'MODEL_OUTPUT_LIMIT' : 'PROVIDER_INCOMPLETE'))
      }
      if (error instanceof ProviderFailure && error.diagnostic.httpStatus < 500) {
        ledger.reject(callId, error.diagnostic)
        const d = error.diagnostic
        const code = d.category === 'quota' ? 'ACCOUNT_QUOTA' : d.category === 'rate_limit' ? 'RATE_LIMIT'
          : d.category === 'authentication' ? 'AUTH' : d.httpStatus === 429 ? 'QUOTA_UNKNOWN' : 'REQUEST'
        if (['ACCOUNT_QUOTA', 'AUTH', 'QUOTA_UNKNOWN'].includes(code)) ledger.waitForProvider(generation, code)
        else if (code === 'RATE_LIMIT' && d.retryAfterSeconds !== undefined) ledger.waitForProvider(generation, code, Date.now() + d.retryAfterSeconds * 1000, d.retryAfterCapped)
        throw (surfaced = new LlmError(error.message, code === 'RATE_LIMIT' && d.retryAfterCapped ? 'RATE_LIMIT_WAIT' : code, { status: d.httpStatus,
          ...d.retryAfterSeconds !== undefined && !d.retryAfterCapped ? { providerRetryAfterMs: d.retryAfterSeconds * 1000 } : {} }))
      }
      const fallback: SafeFailureCode = trace.snapshot().stage === 'sse_read' ? 'stream_failed' : 'unknown'
      const transport = trace.snapshot(error, fallback)
      // Connection establishment errors occur before the HTTP request can be sent.
      // A reset or missing response headers alone provides no such guarantee.
      const notSent = transport.code === 'network_error' && transport.firstAbortSource === 'none'
        && transport.stage === 'fetch_headers' && !transport.headersObserved
        && ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(transport.networkCode ?? '')
      const burstFailure = transport.firstAbortSource === 'none' &&
        (!transport.providerErrorCode || ['server_error', 'overloaded_error', 'upstream_error'].includes(transport.providerErrorCode)) &&
        (transport.code === 'network_error' || transport.code === 'stream_failed' || (transport.httpStatus ?? 0) >= 500)
      const diagnostic = { transport, ...(burstFailure ? { transportFailedAt: Date.now() } : {}) }
      if (notSent) ledger.reject(callId, { ...diagnostic, reason: 'Connection failed before sending model request' })
      else ledger.unknown(callId, { ...diagnostic, reason: 'Dispatch result or billing is unknown' })
      const delay = burstFailure ? ledger.deferUnstableProvider(generation) : undefined
      const retry = delay ? { providerRetryAfterMs: delay } : undefined
      if (notSent) throw (surfaced = new LlmError('Model connection could not be established', 'UPSTREAM', retry))
      if (!signal.aborted && this.host.authorizeTransientRecovery?.(callId))
        throw (surfaced = new LlmError('Bounded human recovery grant permits Harness backoff; unknown record retained', 'UPSTREAM', retry))
      throw (surfaced = new LlmError('Provider result is unknown; automatic repeat is disabled', 'CALL_RESULT_UNKNOWN'))
    }
    const choice = envelope.choices[0]
    let index = 0
    if (choice.message.content) {
      const text = choice.message.content
      yield { type: 'block-start', index, blockType: 'text' }
      yield { type: 'text-delta', index, text }
      yield { type: 'block-end', index, block: { type: 'text', text } }; index++
    }
    for (const call of choice.message.tool_calls ?? []) {
      const id = ToolCallId(call.id)
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id, name: call.function.name, argumentsDelta: call.function.arguments }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.function.name, arguments: call.function.arguments } }; index++
    }
    if (envelope.usage) yield { type: 'usage', usage: { inputTokens: envelope.usage.prompt_tokens ?? 0, outputTokens: envelope.usage.completion_tokens ?? 0 } }
    yield { type: 'finish', reason: { kind: choice.finish_reason === 'tool_calls' ? 'tool-calls' : 'stop' },
      replayState: { response: { protocol: apiProtocol(config), envelope } } }
    } catch (error) {
      if (error === surfaced) throw error
      if (dispatched) throw new LlmError('Provider result is unknown; automatic repeat is disabled', 'CALL_RESULT_UNKNOWN')
      if (signal.aborted) throw new LlmError('Provider call cancelled before dispatch', 'ABORTED')
      if (error instanceof LlmError) throw new LlmError('Provider input is unsupported by this route', 'UNSUPPORTED_INPUT')
      throw new LlmError('Provider input preparation failed', 'PREPARE')
    } finally { trace.dispose() }
  }
}
