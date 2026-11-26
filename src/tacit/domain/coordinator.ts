import type { Runtime } from '../../app/runtime.ts'

export function coordinatorSessions(runtime: Runtime, caseId: string): string[] {
  return [...new Set([runtime.coordinatorId?.(caseId) ?? runtime.masterId, runtime.masterId])].filter(Boolean)
}
