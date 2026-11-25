/** Hosted total-request deadline limits shared by the plugin schema, model resolver and configuration UI. */
export const MODEL_TIMEOUT_SECONDS = { min: 15, max: 300, default: 0 } as const
const invalid = () => new Error('modelTimeoutSeconds must be 0 (disabled) or an integer between 15 and 300 seconds')

/** Zero disables the total request deadline; explicit invalid input is never clamped. */
export function modelTimeoutSeconds(value: unknown = MODEL_TIMEOUT_SECONDS.default): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)
    || value !== 0 && (value < MODEL_TIMEOUT_SECONDS.min || value > MODEL_TIMEOUT_SECONDS.max)) throw invalid()
  return value
}

/** A disabled deadline must never become AbortSignal.timeout(0), which aborts immediately. */
export function modelDeadlineSignal(timeoutMs: number): AbortSignal {
  return timeoutMs === 0 ? new AbortController().signal : AbortSignal.timeout(timeoutMs)
}

/** Machine fixtures may omit milliseconds, but explicit milliseconds must represent valid whole seconds. */
export function modelTimeoutMs(value?: unknown): number {
  if (value === undefined) return MODEL_TIMEOUT_SECONDS.default * 1000
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value % 1000 !== 0) throw invalid()
  return modelTimeoutSeconds(value / 1000) * 1000
}
