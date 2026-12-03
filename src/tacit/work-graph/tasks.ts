import { assertCaseRunning } from '../domain/case-control-state.ts'
/** Explicit commands reuse the current authorized materials and the original source_ingest chain. */
import { z } from 'zod'
import { WorkPurposeSchema } from './contracts.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import { materialSnapshot } from '../domain/materials.ts'
import { revalidationObjective, revalidationTarget } from '../domain/revalidation.ts'
import { taskReferenceIds } from '../domain/task-references.ts'

export const WorkTaskCommand = z.object({ key: z.string().min(1).max(160), caseId: z.string().min(1).max(200),
  expectedRevision: z.number().int().min(1), actor: z.string().trim().min(1).max(200),
  purpose: WorkPurposeSchema, note: z.string().trim().max(6000).default(''),
  sourceIds: z.array(z.string().min(1).max(200)).min(1).max(10000).optional(),
  revalidationRevisionId: z.string().min(1).max(200).optional(),
  retryFromResultId: z.string().min(1).max(200).optional(),
  refinementRevisionId: z.string().min(1).max(200).optional(),
}).strict()
export function requestWorkTask(repository: DomainRepository, raw: unknown, continuation?: { ticketId: string; matterId: string; revalidationSourceIds?: string[] },
  reviewApprovalId?: string) {
  const input = WorkTaskCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'work-task:' + input.key, reviewApprovalId ? { input, reviewApprovalId } : input, () => {
    assertCaseRunning(repository, input.caseId)
    const current = repository.latest(input.caseId, input.caseId), value = current?.value as { mandateId?: string; objective?: string } | undefined
    const parent = repository.mandate(value?.mandateId ?? '')
    if (current?.kind !== 'case' || !parent?.active) throw new Error('Current case authorization or revision changed')
    if (input.sourceIds && (input.revalidationRevisionId || input.refinementRevisionId)) throw new Error('Exact target scope is inherited by the server')
    if (input.sourceIds?.some(id => !repository.sourceAllowed(parent.id, id))) throw new Error('Task sources exceed current authorization')
    if (continuation?.revalidationSourceIds && (!input.revalidationRevisionId ||
      continuation.revalidationSourceIds.some(id => !repository.sourceAllowed(parent.id, id)))) throw new Error('Revalidation continuation exceeds current authorization')
    let sources = input.sourceIds ? [...new Set(input.sourceIds)].sort() : parent.sourceIds
    if (reviewApprovalId) {
      const approval = repository.mandate(reviewApprovalId)
      if (!input.revalidationRevisionId || !approval?.active || approval.caseId !== input.caseId || approval.budgetId !== parent.budgetId)
        throw new Error('Revalidation owner exceeds authorized material scope')
      if (approval.id !== parent.id) {
        const inApproval = repository.sourceScope(approval.id), inCurrent = repository.sourceScope(parent.id)
        sources = [...new Set([...parent.sourceIds.filter(inApproval), ...approval.sourceIds.filter(inCurrent)])].sort()
        if (!sources.length) throw new Error('Revalidation owner exceeds authorized material scope')
      }
    }
    if (input.revalidationRevisionId && input.refinementRevisionId) throw new Error('Choose revalidation or refinement, not both')
    const refinement = input.refinementRevisionId ? repository.revision(input.refinementRevisionId) : undefined
    if (input.refinementRevisionId && (input.purpose !== 'investigation' || refinement?.caseId !== input.caseId || refinement.kind !== 'knowledge'
      || repository.latest(input.caseId, refinement.objectId)?.id !== refinement.id
      || !repository.revisions(input.caseId).some(item => item.kind === 'candidate' && (item.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(refinement.id))))
      throw new Error('Refinement needs current same-case knowledge with an original owner and investigation purpose')
    const target = input.revalidationRevisionId ? revalidationTarget(repository, input.caseId, input.revalidationRevisionId)
      : refinement ? { revisionId: refinement.id, objectId: refinement.objectId, kind: refinement.kind, label: '知识论证',
        title: (refinement.value as { title?: string }).title ?? refinement.objectId, reasons: ['定向深化当前知识论证，不追溯修改旧核验结论'], paths: [] } : undefined
    const retry = target && 'retry' in target ? target.retry : undefined
    if (input.retryFromResultId && retry?.previousResultId !== input.retryFromResultId)
      throw new Error('复核已提交或依据已变化，请回到受影响结果刷新。')
    if (input.revalidationRevisionId && input.purpose !== 'build_work_graph') throw new Error('定向复核须选择构建业务轨迹与决策依据')
    const fixedScope = continuation?.revalidationSourceIds
    const snapshot = materialSnapshot(repository, input.caseId, fixedScope ?? sources)
    const requestIdentity = target ? domainDigest([refinement ? 'refinement-handoff.v1' : 'revalidation-handoff.v1', target.revisionId, snapshot, input.note,
      target.paths.map(path => path.causeId).sort(), fixedScope ? ['retained-scope', fixedScope] : sources.slice().sort(),
      ...(reviewApprovalId ? [['review-approval', reviewApprovalId]] : [])]) : undefined
    // Fresh form keys must not create duplicate investigation work for identical input.
    const duplicate = requestIdentity && repository.revisions(input.caseId).findLast(item => item.kind === 'case'
      && (item.value as { workRequest?: { identity?: string } }).workRequest?.identity === requestIdentity
      && repository.event('evt-' + domainDigest([item.id, 'investigation.requested'])))
    if (duplicate) return duplicate
    if (current.revision !== input.expectedRevision) throw new Error('Current case authorization or revision changed')
    const mandateId = 'work-mandate-' + domainDigest([input.caseId, input.key])
    const comparisonMatterId = input.purpose === 'investigation' && input.sourceIds && taskReferenceIds(input.note, 'reportReferenceIds').length
      ? 'report-comparison-' + domainDigest([input.caseId, input.key]) : undefined
    const guidance = input.purpose === 'investigation'
      ? '围绕本次使用者、决策和成功条件定向调查，串联更正、检验替代解释与反例。先用授权检索、原图与关联材料解决问题；仅对当前路径确实缺少的事实追问。不得伪造实际执行或生产操作。'
      : '区分需求演变与实际验收轨迹；核读关联材料，缺证据时追问。不得伪造真实实例或生产操作。'
    // Keep the new, bounded follow-up intact even when a legacy objective is very long.
    const objective = (target
      ? [refinement ? ['定向深化当前知识：' + target.revisionId, '保持原事项、知识key、范围及原owner对象，在确切数字CAS上新增论证修订。',
        '使用tacit_revalidation读取已绑定目标、owner及依赖；仅补充推理依据、前提、替代解释、反例与适用边界，再由独立Session核验。旧支持/失败记录保留。'].join('\n') : revalidationObjective(target), input.purpose, input.note, guidance]
      : [input.purpose, input.note, guidance, comparisonMatterId ? '' : value?.objective ?? '']).join('\n').slice(0, 8000)
    repository.authorize({ id: mandateId, parentId: parent.id,
      ...(reviewApprovalId && reviewApprovalId !== parent.id ? { reviewApprovalId } : {}), caseId: input.caseId, sourceIds: sources,
      operations: ['read', 'propose', 'verify'], budgetId: parent.budgetId, actor: input.actor, objective, active: true })
    return repository.write({ key: 'work-task:' + input.key, caseId: input.caseId, objectId: input.caseId, kind: 'case',
      expectedRevision: input.expectedRevision, inputSnapshot: snapshot, actor: input.actor, origin: 'user',
      value: { ...(current.value as object), mandateId: parent.id, purpose: input.purpose,
        workRequest: { note: input.note, ...(comparisonMatterId ? { comparisonMatterId } : {}),
          ...(continuation ? { continuation } : {}), ...(target ? { revalidationRevisionId: target.revisionId, identity: requestIdentity,
          ...(refinement ? { targetPurpose: 'refinement' } : {}),
          ...(retry ? { retryFromResultId: retry.previousResultId } : {}) } : {}) } },
      event: { kind: 'investigation.requested', mandateId, source: 'user', actor: input.actor, summary: objective.slice(0, 2000) } })
  })
}
