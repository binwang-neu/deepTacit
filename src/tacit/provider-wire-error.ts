export const WIRE_FAILURE_REASONS = ['envelope_incomplete', 'item_incomplete', 'invalid_message', 'invalid_text_or_refusal', 'invalid_tool_call', 'unsupported_output_type', 'empty_output', 'duplicate_tool_id'] as const
export type WireFailureReason = typeof WIRE_FAILURE_REASONS[number]
/** Fixed reason only: provider text and payload never enter diagnostic records. */
export class WireResponseError extends Error {
  readonly reason: WireFailureReason
  constructor(reason: WireFailureReason) { super('Invalid Responses model response: ' + reason); this.reason = reason }
}
