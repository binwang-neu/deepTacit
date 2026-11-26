/** Bounded, read-only projection of native Harness events; execution remains owned by Harness. */
import type { RetryHealthEvent } from './retry-health.ts'

export interface SessionActivity {
  seq: number; at: string; turn?: number; step?: number
  phase: 'preparing' | 'model_returned' | 'tools' | 'between_steps' | 'ended' | 'retry'
  tools: { callId: string; name: string }[]
  lastTool?: { name: string; failed: boolean; at: string }
  inputEventIds?: string[]
  endReason?: string
}
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
const ordinal = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
/** Projects bounded native event activity without claiming ownership of live execution. */
export class SessionActivities {
  private readonly items = new Map<string, SessionActivity>()
  private readonly inputs = new Map<string, { seq: number; queues: Record<string, string[][]> }>()
  restore(id: string, events: readonly RetryHealthEvent[]): void {
    this.items.delete(id)
    this.inputs.delete(id)
    for (const event of events) this.observe(id, event)
    const item = this.items.get(id)
    // Unmatched historical calls are not proof that a tool is executing in this process.
    if (item) { item.tools = []; if (item.phase === 'tools') item.phase = 'between_steps' }
  }
  remove(id: string): void { this.items.delete(id); this.inputs.delete(id) }
  get(id: string): SessionActivity | undefined {
    const item = this.items.get(id)
    return item && { ...item, inputEventIds: item.inputEventIds?.slice(), tools: item.tools.map(tool => ({ ...tool })), lastTool: item.lastTool && { ...item.lastTool } }
  }
  observe(id: string, event: RetryHealthEvent): void {
    if (!ordinal(event.seq) || !Number.isFinite(event.time) || event.time < 0 || event.time > 8.64e15) return
    const previous = this.items.get(id)
    // Native inbox claims precede user/message and step/start. Keep only event
    // identities, so a crash in that interval can still be attributed in the UI.
    if (event.type === 'agent/inbox/spliced') {
      const data = record(event.data), input = this.inputs.get(id) ?? { seq: -1, queues: {} }
      if (event.seq <= input.seq || !['next-turn', 'next-step'].includes(String(data.target)) || !ordinal(data.start) || !Array.isArray(data.inserted)) return
      const queue = input.queues[String(data.target)] ??= []
      const inserted = data.inserted.map(raw => {
        const message = record(raw), source = record(message.source)
        if (source.kind !== 'dsh-superagent' || source.form !== 'relay' || !Array.isArray(message.content)) return []
        return message.content.flatMap(raw => {
          const block = record(raw)
          if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length > 100_000) return []
          try { const card = JSON.parse(block.text); return ['candidate', 'worker_report', 'follow_up', 'case_recovery'].includes(card.kind) && typeof card.trigger_id === 'string' ? [card.trigger_id] : [] } catch { return [] }
        })
      })
      const removed = queue.splice(data.start, ordinal(data.removedCount) ? data.removedCount : 0, ...inserted)
      if (data.outcome !== 'canceled' && previous?.phase === 'preparing' && data.removedCount)
        previous.inputEventIds = [...new Set([...(previous.inputEventIds ?? []), ...removed.flat()])].slice(-64)
      input.seq = event.seq; this.inputs.set(id, input); return
    }
    if (previous && event.seq <= previous.seq) return
    if (!['turn/start', 'turn/end', 'step/start', 'step/end', 'assistant/message', 'tool/call', 'tool/result', 'llm/retry', 'llm/retry-started'].includes(event.type)) return
    const data = record(event.data)
    if (!ordinal(data.turn) || previous?.turn !== undefined && data.turn < previous.turn) return
    if (previous?.phase === 'ended' && data.turn === previous.turn) return
    if (event.type.startsWith('turn/') === false && (!ordinal(data.step) || previous?.turn === data.turn && previous.step !== undefined && data.step < previous.step)) return
    // A replayed prefix can have unmatched tool calls. Consumers must also check the live Agent status.
    const next: SessionActivity = { ...previous, seq: event.seq, at: new Date(event.time).toISOString(), turn: data.turn,
      step: ordinal(data.step) ? data.step : undefined, phase: previous?.phase ?? 'preparing', tools: previous?.tools ?? [] }
    if (event.type === 'turn/start' || event.type === 'step/start') { next.phase = 'preparing'; next.tools = []; next.endReason = undefined }
    if (event.type === 'turn/start') next.inputEventIds = []
    if (event.type === 'turn/end' || event.type === 'step/end') { next.phase = event.type === 'turn/end' ? 'ended' : 'between_steps'; next.tools = [] }
    if (event.type === 'turn/end') {
      const kind = record(data.reason).kind
      next.endReason = ['completed', 'interrupted', 'aborted', 'error', 'blocked'].includes(String(kind)) ? String(kind) : undefined
    }
    if (event.type === 'assistant/message') next.phase = 'model_returned' // Selection is not execution.
    if (event.type.startsWith('llm/retry')) { next.phase = 'retry'; next.tools = [] }
    if (event.type === 'tool/call') {
      if (typeof data.callId !== 'string' || typeof data.name !== 'string') return
      next.tools = [...next.tools.filter(tool => tool.callId !== data.callId), { callId: data.callId.slice(0, 200), name: data.name.slice(0, 100) }].slice(-64)
      next.phase = 'tools'
    }
    if (event.type === 'tool/result') {
      const message = record(data.message), tool = next.tools.find(tool => tool.callId === message.toolCallId)
      next.tools = next.tools.filter(tool => tool.callId !== message.toolCallId)
      if (tool) next.lastTool = { name: tool.name, failed: message.isError === true, at: next.at }
      next.phase = next.tools.length ? 'tools' : 'between_steps'
    }
    this.items.set(id, next)
  }
}
