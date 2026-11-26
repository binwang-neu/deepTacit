/** Durable case fence; it never executes or schedules work. */
import { z } from 'zod'
import type { DomainRepository } from './repository.ts'
export const CASE_CONTROL_OBJECT = 'case-execution-control'
export const CaseControlValue = z.object({ schema: z.literal('deeptacit.case-control.v1'), action: z.enum(['stop', 'resume']),
  stopId: z.string(), at: z.string(), actor: z.string(),
  tickets: z.array(z.object({ id: z.string(), endedAt: z.string(), sessionId: z.string() }).strict()),
  pendingTriggerIds: z.array(z.string()), masterInterrupted: z.boolean(), delegationWasActive: z.boolean().optional(), eventCursor: z.number().int().nonnegative().optional(), masterTurn: z.number().int().optional(),
  coordinatorInterruptions: z.array(z.object({ sessionId: z.string(), turn: z.number().int().optional() }).strict()).optional(),
  resumedTicketIds: z.array(z.string()).optional(), skippedTicketIds: z.array(z.string()).optional(),
}).strict()
export function caseControlRecord(repository: DomainRepository, caseId: string) {
  const revision = repository.latest(caseId, CASE_CONTROL_OBJECT)
  if (!revision) return undefined
  if (revision.kind !== 'artifact') throw new Error('事项控制记录不可用')
  return { revision, value: CaseControlValue.parse(revision.value) }
}
export const caseIsStopped = (repository: DomainRepository, caseId: string) => caseControlRecord(repository, caseId)?.value.action === 'stop'
export function assertCaseRunning(repository: DomainRepository, caseId: string) {
  if (caseIsStopped(repository, caseId)) throw new Error('事项已停止；请点击“继续事项”，不会自动恢复执行。')
}
