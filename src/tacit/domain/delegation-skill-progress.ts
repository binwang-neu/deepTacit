/** Read-only coordination hints from existing revisions and the real per-capability gate. */
import { skillQualification } from '../skills/qualification.ts'
import { SkillSpecSchema, type SkillCandidate } from '../skills/contracts.ts'
import type { DomainRevision } from './contracts.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { revisionChanges } from './impact.ts'
import { hasSimulatedGaps, type TrialGapHandling } from '../skills/gap-handling.ts'
import { CONSUMER_OUTPUT_PROTOCOL } from '../skills/procedure.ts'

export function delegationSkillProgress(repository: DomainRepository, caseId: string, candidates: DomainRevision[], history: DomainRevision[]) {
  return candidates.map(candidate => {
    const value = candidate.value as SkillCandidate
    const qualification = value.schema === 'deeptacit.skill-candidate.v2' ? skillQualification(repository, caseId, candidate.id) : undefined
    const specRevision = repository.revision(value.specRevisionId)
    const spec = specRevision?.caseId === caseId ? SkillSpecSchema.safeParse((specRevision.value as { spec?: unknown }).spec) : undefined
    const matching = (item: DomainRevision) => {
      const v = item.value as { candidateRevisionId?: string; bundleDigest?: string }
      return v.candidateRevisionId === candidate.id && v.bundleDigest === value.bundleDigest
    }
    const current = repository.latest(caseId, candidate.objectId)?.id === candidate.id && !revisionChanges(repository, caseId, candidate.id).length
    // Requests count as attempts even after failure: a bare continue must not
    // rerun the same experiment, or replace an unknown call with a new Session.
    const trials = history.filter(item => item.kind === 'skill_trial_request' && matching(item)).map(request => {
      const input = request.value as { mode: string; consumerProtocol?: string; outputProtocolRepairOf?: string; evaluation?: unknown; gapHandling?: TrialGapHandling; eligibility?: { purpose: string; capabilityKeys: string[] } }
      const result = history.findLast(item => item.kind === 'skill_trial'
        && (item.value as { requestRevisionId?: string }).requestRevisionId === request.id && matching(item))
      // Never expose holdout checks or output text to the coordinator/author.
      // These structural signals diagnose the procedure, not business truth or
      // whether the user should be asked to supply an absent instance.
      const observation = result?.value as { evaluation?: unknown; programChecks?: Record<string, boolean>;
        response?: { resultFields?: { key: string }[]; procedureTrace?: { flowId?: string; pathId?: string; completionIds?: string[] } } } | undefined
      const failedChecks = !input.evaluation && !observation?.evaluation && input.mode === 'loaded'
        ? ['noBusinessActions', 'procedureVersion', 'procedurePath', 'procedureObservations', 'procedureCompletion', 'procedureWaitQuestion']
          .filter(key => observation?.programChecks?.[key] === false) : []
      const flow = spec?.success ? spec.data.procedure?.flows.find(flow => flow.id === observation?.response?.procedureTrace?.flowId) : undefined
      const path = flow?.paths.find(path => path.id === observation?.response?.procedureTrace?.pathId)
      const finish = flow?.nodes.find(node => node.id === flow.edges.find(edge => edge.id === path?.edgeIds.at(-1))?.to)
      const requiredOutputKeys = finish?.kind === 'finish' ? flow!.completionCriteria.filter(item => finish.completionIds.includes(item.id)).flatMap(item => item.outputKeys) : []
      const missingOutputKeys = failedChecks.includes('procedureCompletion') ? [...new Set(requiredOutputKeys)]
        .filter(key => !observation?.response?.resultFields?.some(field => field.key === key)) : []
      const completionIds = observation?.response?.procedureTrace?.completionIds ?? []
      const completionIdsMatch = finish?.kind === 'finish' && completionIds.length === finish.completionIds.length
        && new Set(completionIds).size === completionIds.length && completionIds.every(id => finish.completionIds.includes(id))
      const fieldKeys = observation?.response?.resultFields?.map(field => field.key) ?? []
      const protocolRepair = current && completionIdsMatch && new Set(fieldKeys).size === fieldKeys.length && !input.consumerProtocol && failedChecks.length === 1 && missingOutputKeys.length > 0
        && ['noBusinessActions', 'procedureVersion', 'procedurePath', 'procedureObservations', 'procedureWaitQuestion'].every(key => observation?.programChecks?.[key] === true)
      const protocolRepairRequest = protocolRepair ? history.find(item => item.kind === 'skill_trial_request'
        && (item.value as { outputProtocolRepairOf?: string }).outputProtocolRepairOf === result?.id) : undefined
      const repairReview = failedChecks.length ? {
        basis: 'engineering_diagnosis_not_business_truth', trialRevisionId: result!.id, failedChecks,
        nextAction: protocolRepair ? protocolRepairRequest ? 'continue_existing_output_protocol_repair' : 'request_one_output_protocol_repair'
          : failedChecks.includes('procedureWaitQuestion') ? 'review_task_boundary_before_requesting_input' : 'review_exact_procedure_failure',
        ...(missingOutputKeys.length ? { missingOutputKeys } : {}),
        ...(protocolRepair ? { requiredConsumerProtocol: CONSUMER_OUTPUT_PROTOCOL, repairRequestRevisionId: protocolRepairRequest?.id } : {}),
        ...(flow && path ? { targets: { flowIds: [flow.id], pathIds: [path.id],
          conditionIds: flow.nodes.filter(node => node.kind === 'decision' && path.edgeIds.some(id => flow.edges.some(edge => edge.id === id && edge.from === node.id)))
            .map(node => node.kind === 'decision' ? node.conditionId : '') } } : {}),
      } : undefined
      const triggerId = 'evt-' + domainDigest([request.id, 'skill.trial_requested'])
      const existing = repository.skillRequestTicket(caseId, request.id)
      return { requestRevisionId: request.id, triggerId, routing: existing ? 'accepted' : 'not_accepted', mode: input.mode, purpose: input.eligibility?.purpose,
        ...(input.consumerProtocol ? { consumerProtocol: input.consumerProtocol } : {}), ...(input.outputProtocolRepairOf ? { outputProtocolRepairOf: input.outputProtocolRepairOf } : {}),
        capabilityKeys: input.eligibility?.capabilityKeys ?? [], resultRevisionId: result?.id,
        status: (result?.value as { status?: string } | undefined)?.status ?? 'requested',
        ...(!input.evaluation && !observation?.evaluation && input.gapHandling ? {
          inputBasis: hasSimulatedGaps(input.gapHandling) ? 'contains_simulation' : 'incomplete_materials',
          gapFollowups: input.gapHandling.gaps.map(({ id, missing, impact, capabilityKeys, inputKeys, resolution, realEvidenceNeeded }) =>
            ({ id, missing, impact, capabilityKeys, inputKeys, resolution, realEvidenceNeeded })),
        } : {}), ...(repairReview ? { repairReview } : {}) }
    })
    const attempted = new Set(trials.filter(item => item.mode === 'loaded' && item.purpose === 'restricted').flatMap(item => item.capabilityKeys))
    const eligible = current && qualification?.realModelEvidence ? qualification.capabilities.filter(item => item.restrictedTrial).map(item => item.key) : []
    return { candidateRevisionId: candidate.id, expectedDigest: candidate.digest, current,
      ...(spec?.success && spec.data.delivery?.capabilities.some(item => item.evidence) ? {
        evidenceFollowups: spec.data.delivery.capabilities.flatMap(item => (item.evidence ?? []).map(requirement => ({
          candidateRevisionId: candidate.id, specRevisionId: specRevision!.id, capabilityKey: item.capabilityKey,
          requirementId: requirement.id, judgment: requirement.judgment, inputKey: requirement.inputKey,
          sources: requirement.sources, inspectAfterAcquire: requirement.inspectAfterAcquire,
          affectedOutputKeys: requirement.affectedOutputKeys, onFailure: requirement.onFailure,
          notice: 'Acquisition requirement, not a missing-fact verdict. Compare new real evidence with the exact prior conclusion; revise only affected knowledge/Skill and independently check. Preserve prior unknown/simulated records.' }))),
      } : {}),
      checkRevisionId: qualification?.checkRevisionId,
      capabilities: qualification?.capabilities.map(item => ({ key: item.key, restrictedTrial: qualification.realModelEvidence && item.restrictedTrial, blockers: item.blockers })),
      untriedRestrictedCapabilityKeys: eligible.filter(key => !attempted.has(key)), trials,
      notice: 'Routing hints only; recheck original gates at dispatch. A diagnostic/unassessed output is not a passed trial. A missing question on a wait path may indicate task-boundary mismatch, not a need for user facts. Review the actual task and exact procedure, then use revisionFeedback for a justified targeted revision. Never rerun unchanged failed/unknown requests. Trial outputs and holdout checks/answers are omitted to preserve isolation.' }
  })
}
