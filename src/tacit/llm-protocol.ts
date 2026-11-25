import { WireResponseError } from './provider-wire-error.ts'
/** Chat/Responses wire conversion; domain stages keep one protocol-independent conversation. */
import { apiProtocol, type ModelConfig } from './deepseek.ts'

export function wireRequest(config: ModelConfig, body: Record<string, any>, maxOutputTokens: number | undefined, history: any[] = []): Record<string, unknown> {
  if (apiProtocol(config) === 'chat') return { ...body, model: config.model, stream: false, ...(maxOutputTokens !== undefined ? { max_tokens: maxOutputTokens } : {}) }
  const input: Record<string, unknown>[] = []
  for (const message of body.messages ?? []) {
    if (message.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content ?? '' }); continue
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(message.role)) throw new Error('模型输入消息角色无效。')
    if (message.role === 'assistant') {
      // Replay original output items, including reasoning, when continuing a local tool conversation.
      const calls = message.tool_calls ?? []
      const prior = [...history].reverse().find(e => {
        const m = e?.choices?.[0]?.message
        return Array.isArray(e?.responses_output) && m && (calls.length
          ? calls.length === m.tool_calls?.length && calls.every((c: any, i: number) => c.id === m.tool_calls[i].id
            && c.function.name === m.tool_calls[i].function.name && c.function.arguments === m.tool_calls[i].function.arguments)
          : Boolean(message.content) && m.content === message.content && !m.tool_calls?.length)
      })
      if (prior) { input.push(...prior.responses_output); continue }
      if (message.content) input.push({ role: 'assistant', content: message.content })
      for (const call of calls) input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments })
      continue
    }
    input.push({ role: message.role, content: message.content ?? '' })
  }
  const tools = body.tools?.map((tool: any) => {
    if (tool.type !== 'function' || !tool.function?.name) throw new Error('模型工具声明无效。')
    // Responses can normalize an unspecified strict mode into an all-required schema.
    // Preserve Zod optional/default semantics; execution still parses every argument server-side.
    return { type: 'function', name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters, strict: false }
  })
  // Responses gateways may require streaming even when callers consume only the completed result.
  // The bounded transport validates the terminal SSE envelope before any result is accepted.
  return { model: config.model, input, stream: true, store: false, include: ['reasoning.encrypted_content'], ...(maxOutputTokens !== undefined ? { max_output_tokens: maxOutputTokens } : {}),
    ...(config.reasoningEffort ? { reasoning: { effort: config.reasoningEffort } } : {}),
    ...(body.response_format ? { text: { format: body.response_format } } : {}),
    ...(tools?.length ? { tools } : {}) }
}

export function wireResponse(config: ModelConfig, envelope: any): any {
  if (apiProtocol(config) === 'chat') return envelope
  if (envelope?.status !== 'completed' || envelope.error || !Array.isArray(envelope.output)) throw new WireResponseError('envelope_incomplete')
  const texts: string[] = [], calls: any[] = []
  for (const item of envelope.output) {
    if (item.status && item.status !== 'completed') throw new WireResponseError('item_incomplete')
    if (item.type === 'message') {
      if (item.role !== 'assistant' || !Array.isArray(item.content)) throw new WireResponseError('invalid_message')
      for (const block of item.content) {
        if (block.type !== 'output_text' || typeof block.text !== 'string') throw new WireResponseError('invalid_text_or_refusal')
        texts.push(block.text)
      }
    } else if (item.type === 'function_call') {
      if (typeof item.call_id !== 'string' || !item.call_id || typeof item.name !== 'string' || !item.name
        || typeof item.arguments !== 'string') throw new WireResponseError('invalid_tool_call')
      calls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } })
    } else if (item.type !== 'reasoning') throw new WireResponseError('unsupported_output_type')
  }
  if (!texts.some(t => t.trim()) && !calls.length) throw new WireResponseError('empty_output')
  if (new Set(calls.map(c => c.id)).size !== calls.length) throw new WireResponseError('duplicate_tool_id')
  return { id: envelope.id, choices: [{ finish_reason: calls.length ? 'tool_calls' : 'stop',
    message: { role: 'assistant', content: texts.join('\n') || null, ...(calls.length ? { tool_calls: calls } : {}) } }],
    usage: envelope.usage ? { prompt_tokens: envelope.usage.input_tokens, completion_tokens: envelope.usage.output_tokens } : undefined,
    responses_output: envelope.output }
}
