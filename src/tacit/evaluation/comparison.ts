/** A read-only three-arm diagnostic. Scheduling/consumption stays in the existing trial chain. */
import { z } from 'zod'
import type { DomainRevision } from '../domain/contracts.ts'
import type { CallReservation } from '../domain/budget.ts'
import type { SkillCandidate } from '../skills/contracts.ts'
import { realModelCall } from '../domain/budget.ts'
const id = z.string().min(1).max(200)
export const ThreeArmComparison = z.object({ schema: z.literal('deeptacit.three-arm-comparison.v1'), id, caseId: id,
  model: z.object({ provider: id, model: id }).strict(),
  baselineRequestRevisionId: id, currentRequestRevisionId: id, improvedRequestRevisionId: id,
}).strict()
/** Preserve every attempt and use the first submitted output; never select the best rerun. */
export function compareSkillTrials(revisions: DomainRevision[], calls: CallReservation[], raw: unknown) {
  const input = ThreeArmComparison.parse(raw)
  const ids = [input.baselineRequestRevisionId, input.currentRequestRevisionId, input.improvedRequestRevisionId]
  if (new Set(ids).size !== 3) throw new Error('Three arms need distinct independent trial requests')
  const requests = ids.map(id => revisions.find(item => item.id === id && item.caseId === input.caseId && item.kind === 'skill_trial_request'))
  if (requests.some(item => !item)) throw new Error('Comparison requires three exact same-case requests')
  const values = requests.map(item => item!.value as { input: string; mode: string; candidateRevisionId: string; snapshotPolicy?: string; taskWorkspaceRevisionId?: string; eligibility?: { purpose: string; capabilityKeys: string[] }; workContext?: unknown })
  if (values[0]!.mode !== 'baseline' || values.slice(1).some(item => item.mode !== 'loaded') || new Set(values.map(item => item.input)).size !== 1)
    throw new Error('Comparison arms must use exactly the same task and baseline/loaded/loaded modes')
  if (new Set(values.map(item => item.taskWorkspaceRevisionId ?? null)).size !== 1)
    throw new Error('Comparison arms must use the same frozen task workspace, permissions and budget')
  if (new Set(values.map(item => item.snapshotPolicy ?? null)).size !== 1) throw new Error('Comparison arms must use the same pinned-package policy')
  if (values.some(item => item.workContext || item.eligibility))
    throw new Error('This diagnostic comparison requires the same no-business-tools environment, without extra graph context or restricted subpackages')
  const lineage = (candidateId: string) => {
    const candidate = revisions.find(item => item.id === candidateId && item.caseId === input.caseId && item.kind === 'skill_candidate')
    const request = revisions.find(item => item.id === (candidate?.value as SkillCandidate | undefined)?.requestRevisionId && item.caseId === input.caseId)
    return (request?.value as { lineageId?: string } | undefined)?.lineageId
  }
  if (values[1]!.candidateRevisionId === values[2]!.candidateRevisionId || !lineage(values[1]!.candidateRevisionId)
    || lineage(values[1]!.candidateRevisionId) !== lineage(values[2]!.candidateRevisionId))
    throw new Error('Current and improved packages must be distinct revisions of the same Skill lineage')
  const arms = requests.map((request, index) => {
    const outputs = revisions.filter(item => item.caseId === input.caseId && item.kind === 'skill_trial'
      && (item.value as { requestRevisionId?: string }).requestRevisionId === request!.id)
    const trials = outputs.map(item => item.value as { execution: { sessionId: string }; modelCallIds: string[]; programChecks: Record<string, boolean>; output: string; response?: unknown;
      trace?: unknown[]; skillReading?: unknown[]; taskExecution?: { usage?: { elapsedMs: number; toolCalls: number }; artifacts?: unknown[]; reading?: unknown[]; programChecks?: Record<string, boolean> } })
    const selected = trials[0]
    const used = selected?.modelCallIds.map(id => calls.find(call => call.callId === id)) ?? []
    const compatible = !!selected && used.length > 0 && used.every(call => !!call && realModelCall(call) && call.state === 'settled' && !call.completionStatus
      && call.sessionId === selected.execution.sessionId && call.provider === input.model.provider && call.model === input.model.model && call.request?.protocol === 'responses')
    return { arm: ['baseline', 'current', 'improved'][index]!, requestRevisionId: request!.id,
      candidateRevisionId: values[index]!.candidateRevisionId, firstOutputRevisionId: outputs[0]?.id ?? null,
      attempts: outputs.map(item => ({ revisionId: item.id, at: item.at, digest: item.digest })), sessionId: selected?.execution.sessionId ?? null,
      modelCompatible: compatible, programChecks: selected?.programChecks ?? null,
      output: selected?.output ?? null, response: selected?.response ?? null,
      resourceAccesses: selected?.trace ?? [], successfulInputDelivery: selected?.skillReading ?? null, taskExecution: selected?.taskExecution ?? null,
      measuredUsage: { basis: 'program_statistics', calls: used.length, inputTokens: used.reduce((sum, call) => sum + (call?.inputTokens ?? 0), 0),
        outputTokens: used.reduce((sum, call) => sum + (call?.outputTokens ?? 0), 0),
        elapsedMs: selected?.taskExecution?.usage?.elapsedMs ?? null,
        toolCalls: selected?.taskExecution?.usage?.toolCalls ?? null,
        unknownCalls: calls.filter(call => call.sessionId === selected?.execution.sessionId && call.state === 'unknown').map(call => call.callId) } }
  })
  const sessions = arms.flatMap(arm => arm.sessionId ? [arm.sessionId] : [])
  const independent = sessions.length === 3 && new Set(sessions).size === 3
  return { ...input, status: arms.every(arm => arm.modelCompatible) && independent ? 'ready_for_independent_assessment' : 'incomplete_or_incompatible',
    independent, arms, usefulnessImprovement: null, independentJudgment: null, humanMeasured: null,
    releaseAvailable: false, notice: 'Diagnostic only. Exact outputs, first failures and usage are preserved; program checks do not prove correctness or usefulness. Not a frozen holdout or business acceptance.' }
}
