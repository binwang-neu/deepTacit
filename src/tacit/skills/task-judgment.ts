/** Independent diagnostic review of frozen business artifacts. Never contributes release scores. */
import { z } from 'zod'
import { readFileSync } from 'node:fs'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { DomainToolContext } from '../domain/contracts.ts'
import { BudgetLedger, realModelCall } from '../domain/budget.ts'
import { ThreeArmComparison, compareSkillTrials } from '../evaluation/comparison.ts'
import { taskWorkspace, taskWorkspaceSummary } from './task-workspace.ts'
import { requireReviewContext, skillReviewDeliveries } from './review-delivery.ts'
import { safeText } from '../data-policy.ts'
import { bytesHash } from '../ingest/index.ts'

export const TASK_JUDGMENT = 'deeptacit.task-comparison-review.v1'
const id = z.string().min(1).max(200)
const text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive review text')
export const TaskJudgmentCommand = z.object({ key: id, caseId: id, comparison: ThreeArmComparison,
  workspaceRevisionId: id, arms: z.array(z.object({ label: z.enum(['A', 'B', 'C']), trialRevisionId: id,
    files: z.array(z.object({ path: id, artifactRevisionId: id }).strict()).min(1).max(20) }).strict()).length(3), actor: id }).strict()
export const TaskJudgmentResponse = z.object({ key: id, summary: text,
  arms: z.array(z.object({ label: z.enum(['A', 'B', 'C']), usable: z.boolean(),
    checks: z.array(z.object({ dimension: z.enum(['field_completeness', 'blank_attribution', 'video_row_link', 'time_types', 'deliverable_usability']),
      verdict: z.enum(['pass', 'fail', 'unknown']), rationale: text,
      quotes: z.array(z.object({ path: id, quote: text }).strict()).min(1).max(10),
      sourceLocators: z.array(text).min(1).max(20), correction: text }).strict()).length(5),
  }).strict()).length(3) }).strict()
type Request = { schema: typeof TASK_JUDGMENT; candidateRevisionId: string; workspaceRevisionId: string; sourceIds: string[];
  comparison: z.infer<typeof ThreeArmComparison>; arms: z.infer<typeof TaskJudgmentCommand>['arms'];
  pinned: { revisionId: string; digest: string }[]; excludedSessions: string[] }
export function isTaskJudgment(repository: DomainRepository, requestId: string) {
  return (repository.revision(requestId)?.value as { schema?: string } | undefined)?.schema === TASK_JUDGMENT
}
export function requestTaskJudgment(repository: DomainRepository, raw: unknown) {
  const input = TaskJudgmentCommand.parse(raw); repository.assertWritable()
  return repository.toolWrite(input.caseId, 'task-judgment:' + input.key, input, () => {
    if (input.comparison.caseId !== input.caseId) throw new Error('Comparison case mismatch')
    const revisions = repository.revisions(input.caseId), ledger = new BudgetLedger(repository.store)
    const requestIds = [input.comparison.baselineRequestRevisionId, input.comparison.currentRequestRevisionId, input.comparison.improvedRequestRevisionId]
    const trials = requestIds.map(id => revisions.find(item => item.kind === 'skill_trial' && (item.value as { requestRevisionId?: string }).requestRevisionId === id))
    const callIds = [...new Set(trials.flatMap(item => (item?.value as { modelCallIds?: string[] })?.modelCallIds ?? []))]
    const report = compareSkillTrials(revisions, callIds.flatMap(id => ledger.call(id) ?? []), input.comparison)
    if (report.status !== 'ready_for_independent_assessment') throw new Error('Three exact independent outputs are required before judgment')
    if (new Set(input.arms.map(arm => arm.label)).size !== 3 || new Set(input.arms.map(arm => arm.trialRevisionId)).size !== 3
      || input.arms.some(arm => !trials.some(trial => trial?.id === arm.trialRevisionId))) throw new Error('Blind arms must match the three first outputs')
    const workspace = taskWorkspace(repository, input.caseId, input.workspaceRevisionId)
    for (const arm of input.arms) for (const file of arm.files) {
      const artifact = repository.revision(file.artifactRevisionId), value = artifact?.value as { schema: string; requestRevisionId: string; digest: string } | undefined
      const trial = repository.revision(arm.trialRevisionId)!.value as { requestRevisionId: string; taskExecution?: { artifacts: { revisionId: string }[] } }
      if (artifact?.caseId !== input.caseId || value?.schema !== 'deeptacit.consumer-task-output.v1' || value.requestRevisionId !== trial.requestRevisionId
        || !trial.taskExecution?.artifacts.some(item => item.revisionId === artifact.id)
        || workspace.value.files.find(item => item.path === file.path)?.material.hash !== value.digest)
        throw new Error('Reviewer files must be exact frozen original consumer artifacts')
    }
    const parent = repository.mandate((repository.latest(input.caseId, input.caseId)?.value as { mandateId?: string }).mandateId ?? '')
    if (!parent?.active) throw new Error('Judgment needs current authorization')
    const pinnedIds = [...requestIds, ...trials.map(item => item!.id), input.workspaceRevisionId, ...input.arms.flatMap(arm => arm.files.map(file => file.artifactRevisionId))]
    const candidates = report.arms.map(arm => repository.revision(arm.candidateRevisionId)!)
    const value: Request = { schema: TASK_JUDGMENT, candidateRevisionId: report.arms[2]!.candidateRevisionId,
      workspaceRevisionId: input.workspaceRevisionId, sourceIds: parent.sourceIds, comparison: input.comparison, arms: input.arms,
      pinned: [...new Set(pinnedIds)].map(id => ({ revisionId: id, digest: repository.revision(id)!.digest })),
      excludedSessions: [...new Set([...report.arms.map(arm => arm.sessionId!), ...candidates.map(item => item.actor),
        ...revisions.filter(item => item.kind === 'skill_check' && candidates.some(candidate => candidate.id === (item.value as { candidateRevisionId?: string }).candidateRevisionId)).map(item => item.actor)])] }
    const mandateId = 'task-judgment-' + domainDigest([input.caseId, input.key])
    repository.authorize({ ...parent, id: mandateId, parentId: parent.id, operations: ['read', 'judge_skill'],
      objective: '独立盲审三组真实业务成果，诊断质量，不提供正式发布评分', actor: input.actor })
    return repository.write({ key: 'task-judgment:' + input.key, caseId: input.caseId, objectId: mandateId, kind: 'skill_judgment_request',
      expectedRevision: 0, inputSnapshot: domainDigest(value), actor: input.actor, origin: 'user', value,
      event: { kind: 'skill.judgment_requested', source: 'user', mandateId, actor: input.actor, summary: '独立评审三组固定配置业务成果；不计正式发布评分。' } })
  })
}
export function taskJudgmentInput(repository: DomainRepository, caseId: string, requestId: string, mandateId: string) {
  const revision = repository.revision(requestId), request = revision?.value as Request | undefined, mandate = repository.mandate(mandateId)
  if (revision?.caseId !== caseId || revision.kind !== 'skill_judgment_request' || request?.schema !== TASK_JUDGMENT
    || !mandate?.active || !mandate.operations.includes('judge_skill')
    || repository.event('evt-' + domainDigest([requestId, 'skill.judgment_requested']))?.mandateId !== mandateId
    || request.pinned.some(item => repository.revision(item.revisionId)?.digest !== item.digest)
    || request.sourceIds.some(id => !repository.sourceAllowed(mandate.id, id))) throw new Error('Unknown, revoked or changed task judgment')
  const workspace = taskWorkspace(repository, caseId, request.workspaceRevisionId)
  return { revision, request, workspace }
}
export function taskJudgmentPayload(repository: DomainRepository, binding: DomainToolContext) {
  const input = taskJudgmentInput(repository, binding.caseId, binding.skillReviewRequestRevisionId ?? '', binding.mandateId)
  if (input.request.excludedSessions.includes(binding.sessionId)) throw new Error('Judgment requires an independent Session')
  return { schema: TASK_JUDGMENT, reviewRequestRevisionId: input.revision.id,
    taskWorkspace: taskWorkspaceSummary(repository, binding.caseId, input.request.workspaceRevisionId),
    arms: input.request.arms.map(arm => ({ label: arm.label, files: arm.files.map(file => file.path) })),
    dimensions: TaskJudgmentResponse.shape.arms.element.shape.checks.element.shape.dimension.options,
    instruction: 'Read the original task and review guidance, then all three blinded artifacts. Check original text/tables and video frames where needed. Give each dimension a verdict with exact output quotes and source locators; report unknown if evidence cannot be checked. Do not infer which arm used a Skill. Diagnostic estimates are not human measurements, current business certification or release scores.' }
}
export function submitTaskJudgment(repository: DomainRepository, stateDir: string, binding: DomainToolContext, raw: unknown) {
  const result = TaskJudgmentResponse.parse(raw), context = repository.context(binding.sessionId, result.key, 'judge_skill')
  return repository.toolWrite(binding.caseId, 'task-judgment-submit:' + domainDigest([context.sessionId, result.key]), result, () => {
    const input = taskJudgmentInput(repository, binding.caseId, context.skillReviewRequestRevisionId ?? '', context.mandateId)
    if (input.request.excludedSessions.includes(context.sessionId)) throw new Error('Judgment requires an independent Session')
    requireReviewContext(repository, context)
    if (new Set(result.arms.map(arm => arm.label)).size !== 3) throw new Error('Judge every blind arm once')
    const delivered = skillReviewDeliveries(repository, context).filter(item => item.callState === 'settled' && item.kind === 'evidence')
    for (const arm of result.arms) {
      const original = input.request.arms.find(item => item.label === arm.label)!
      if (new Set(arm.checks.map(item => item.dimension)).size !== 5) throw new Error('Judge every dimension once')
      if (arm.checks.some(check => check.dimension === 'video_row_link' && check.verdict === 'pass')
        && !delivered.some(item => item.imageHash && item.regionId?.includes('@')))
        throw new Error('A positive video-row judgment requires a frame delivered to a successful reviewer model call')
      for (const file of original.files) {
        const text = input.workspace.value.files.find(item => item.path === file.path)!.material.regions.map(region => `[${region.locator}] ${region.text}`).join('\n')
        for (let offset = 0; offset < Math.max(1, text.length); offset += 16000)
          if (!delivered.some(item => item.materialRevisionId === input.workspace.revision.id && item.regionId === file.path && item.offset === offset))
            throw new Error('Read and deliver every exact business output page before judgment: ' + file.path + ':' + offset)
      }
      for (const check of arm.checks) for (const quote of check.quotes) {
        const file = original.files.find(file => file.path === quote.path), artifact = file && repository.revision(file.artifactRevisionId)
        const value = artifact?.value as { blob: string; digest: string } | undefined, bytes = value && readFileSync(value.blob)
        if (!value || !bytes || bytesHash(bytes) !== value.digest || !bytes.toString('utf8').includes(quote.quote)) throw new Error('Judgment must quote that blind arm actual artifact')
      }
    }
    const calls = new BudgetLedger(repository.store).sessionCalls(context.sessionId).filter(call => call.state === 'settled' && !call.completionStatus && realModelCall(call))
    if (!calls.length) throw new Error('Judgment requires actual successful Harness execution')
    return repository.write({ key: 'task-judgment-result:' + context.skillReviewRequestRevisionId, caseId: binding.caseId,
      objectId: 'task-judgment-result-' + context.skillReviewRequestRevisionId, kind: 'artifact', expectedRevision: 0,
      inputSnapshot: input.revision.digest, actor: context.sessionId, origin: 'agent', value: { schema: TASK_JUDGMENT,
        requestRevisionId: input.revision.id, response: result, modelCallIds: calls.map(call => call.callId),
        basis: 'independent_judgment_estimate', humanMeasured: null, releaseScore: false, expertConfirmation: false } })
  })
}
