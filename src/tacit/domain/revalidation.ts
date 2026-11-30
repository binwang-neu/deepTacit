/** Read-only, revision-specific follow-up targets. Never clears invalidations or schedules work. */
import { domainDigest, type DomainRepository } from './repository.ts'
import { caseImpact } from './impact.ts'
import { caseOutcomes } from './outcomes.ts'
import { revalidationRequest, reviewableRevalidationCandidate, unchangedRevalidationCurrent } from './revalidation-context.ts'
import { materialSnapshot } from './materials.ts'
import { validateChecks, type ClaimCheck } from './publication.ts'
import { unchangedRevalidation, type DomainRevision } from './contracts.ts'
import type { Output } from '../execution/types.ts'

const statusLabels = { pending: '待复核', queued: '已提交，等待接纳', running: '复核中', verifying: '等待独立核验',
  waiting: '等待补充或处理', failed: '复核未完成' } as const

const labels: Record<string, string> = { candidate: '调查结果', knowledge: '业务知识', artifact: '成果草稿', skill_candidate: 'Skill',
  work_trace: '业务轨迹', work_event: '工作事件', work_decision: '决策依据', work_relation: '业务关系' }

export function revalidationItems(repository: DomainRepository, caseId: string) {
  const impact = caseImpact(repository, caseId), outcomes = caseOutcomes(repository, caseId)
  const revisions = repository.revisions(caseId), byId = new Map(revisions.map(item => [item.id, item]))
  const latest = new Map(revisions.map(item => [item.objectId, item]))
  const requests = revisions.filter(item => revalidationRequest(repository, item))
  const tasks = [...new Map(repository.projections(caseId).map(item => [item.ticketId, item])).values()]
  const candidates = revisions.filter(item => item.kind === 'candidate')
  // A later partial submission supersedes the package, not every independently checked component it once carried.
  // This is assurance for resolving an exact follow-up only; publication still requires the latest whole candidate.
  const assurances = new Map<string, { verdict?: string; reason?: string; supported: boolean }>()
  const assurance = (result: DomainRevision) => {
    const cached = assurances.get(result.id)
    if (cached) return cached
    const verification = latest.get('verification-' + result.id)
    const check = verification?.value as { candidateRevisionId?: string; verdict?: string; reason?: string; checks?: ClaimCheck[] } | undefined
    const exact = verification?.kind === 'verification' && check?.candidateRevisionId === result.id
    const value = result.value as { inputSourceIds?: string[]; output: Output }
    const structuralSupersession = (change: typeof impact.affected[number]) => {
      const newer = byId.get(change.causeId)
      return change.rootRevisionId === result.id && newer?.kind === 'candidate' && newer.objectId === result.objectId
        && newer.revision > result.revision && change.reason === '候选已有较新修订，原发布不能作为当前结论'
    }
    let supported = false
    try {
      if (!exact || check.verdict !== 'supported' || verification.actor === result.actor || verification.inputSnapshot !== result.inputSnapshot
        || !unchangedRevalidationCurrent(repository, result)
        || result.inputSnapshot !== materialSnapshot(repository, caseId, value.inputSourceIds)
        || impact.affected.some(change => [result.id, verification.id].includes(change.revisionId) && !structuralSupersession(change)))
        throw new Error('Exact independent verification is missing or its evidence changed')
      validateChecks(value.output, 'supported', check.checks ?? [])
      supported = true
    } catch { /* Retain unresolved follow-ups; never relax the publication gate or rewrite history. */ }
    const projected = { verdict: exact ? check.verdict : undefined, reason: exact ? check.reason : undefined, supported }
    assurances.set(result.id, projected)
    return projected
  }
  const resultFor = (targetId: string) => candidates.findLast(item => {
    const requested = byId.get((item.value as { revalidationRevisionId?: string }).revalidationRevisionId ?? '')
    const target = byId.get(targetId)
    return requested && target && requested.objectId === target.objectId && requested.revision >= target.revision
  })
  const resolved = (targetId: string) => {
    const result = resultFor(targetId), target = byId.get(targetId)
    if (!result || !target || !assurance(result).supported) return false
    const unchanged = unchangedRevalidation(result)
    if (unchanged) return unchanged.targetRevisionId === targetId
    const components = [result.id, ...(result.value as { componentRevisionIds?: string[] }).componentRevisionIds ?? [],
      ...(result.value as { graphRevisionIds?: string[] }).graphRevisionIds ?? []]
    return components.some(id => { const item = byId.get(id); return item?.objectId === target.objectId && item.id !== targetId
      && latest.get(item.objectId)?.id === item.id && !impact.affected.some(change => change.revisionId === item.id) })
  }
  // A proposal alone cannot make an old warning disappear before independent verification.
  const followUpTargets = new Map<string, string>()
  const confirmedUnchanged = new Set<string>()
  const pendingTargets = requests.flatMap(request => {
    const target = revalidationRequest(repository, request)!
    if (resolved(target.id)) {
      const result = resultFor(target.id)
      if (result && unchangedRevalidation(result)) confirmedUnchanged.add(target.id)
      return []
    }
    followUpTargets.set(target.id, target.id)
    const owner = candidates.findLast(item => (item.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(target.id)
      || (item.value as { graphRevisionIds?: string[] }).graphRevisionIds?.includes(target.id))
    if (owner) followUpTargets.set(owner.id, target.id)
    return [target, ...owner ? [owner] : []]
  })
  const visible = new Map([...latest.values(), ...pendingTargets].map(item => [item.objectId, item]))
  return [...visible.values()].flatMap(revision => {
    if (!labels[revision.kind] || confirmedUnchanged.has(revision.id) || unchangedRevalidation(revision)) return []
    const outcome = outcomes.items.find(item => item.candidateRevisionId === revision.id)
    const changes = impact.affected.filter(item => item.revisionId === revision.id)
    if (!changes.length && !outcome?.needsRevalidation) return []
    const value = revision.value as { title?: string; requestRevisionId?: string; output?: { matters?: { title: string }[] } }
    const skillRequest = byId.get(value.requestRevisionId ?? '')?.value as { name?: string } | undefined
    const title = outcome?.title ?? value.title ?? value.output?.matters?.[0]?.title ?? skillRequest?.name ?? labels[revision.kind]
    const reasons = [...new Set(changes.map(item => item.reason))]
    if (!reasons.length) reasons.push('输入材料或核验依据已有变化，需核读当前版本。')
    const followUpId = followUpTargets.get(revision.id) ?? revision.id
    const request = requests.findLast(item => revalidationRequest(repository, item)?.id === followUpId)
    const requestValue = request?.value as { workRequest?: { identity?: string } } | undefined
    const requestEvent = request && repository.event('evt-' + domainDigest([request.id, 'investigation.requested']))
    const related = requestEvent ? tasks.filter(task => task.assignmentId && repository.binding(task.ticketId, task.assignmentId)?.mandateId === requestEvent.mandateId) : []
    const task = related.findLast(item => ['running', 'pending'].includes(item.status)) ?? related.at(-1)
    const role = task?.assignmentId ? repository.binding(task.ticketId, task.assignmentId)?.role : undefined
    const result = resultFor(followUpId), resultAssurance = result && assurance(result)
    let status: keyof typeof statusLabels = 'pending', statusReason = '尚未提交此项复核。'
    if (request) {
      status = 'queued'; statusReason = '已提交到 superAgent；提交不会立即减少待复核数。'
      if (!requestValue?.workRequest?.identity) { status = 'failed'; statusReason = '旧请求未绑定确切复核目标，请重新提交此项以使用已修复的交接链路。' }
      if (task) {
        status = task.status === 'running' ? 'running' : task.status === 'pending' ? 'queued'
          : ['failed', 'blocked', 'ended'].includes(task.status) ? 'failed' : 'waiting'
        statusReason = task.reason ?? (status === 'running' ? role === 'verifier'
          ? '另一个 Session 正在独立核读原件与新候选。' : '正在核读选定结果、变化来源与相关原件。' : statusLabels[status])
      }
      if (result && !resultAssurance?.verdict && task?.status !== 'running') {
        const newer = latest.get(result.objectId)?.id !== result.id
        const sources = (result.value as { inputSourceIds?: string[] }).inputSourceIds
        const currentEvidence = unchangedRevalidationCurrent(repository, result) && result.inputSnapshot === materialSnapshot(repository, caseId, sources)
          && !impact.affected.some(change => change.revisionId === result.id)
        const reviewable = !newer && currentEvidence || reviewableRevalidationCandidate(repository, result)
        status = reviewable ? 'verifying' : 'waiting'
        statusReason = reviewable ? unchangedRevalidation(result) ? '已提交原结论无需修改的复核回执，等待独立核验。' : '新候选已提交，仍需另一个 Session 完成独立核验。'
          : newer ? '原候选已由较新修订取代，且旧版已无法核验。请在当前修订检查是否仍需复核。'
            : '候选的证据已变化，需先核对变化原文，再提交当前复核。'
      }
      if (resultAssurance?.verdict && resultAssurance.verdict !== 'supported'
        && !['running', 'pending'].includes(task?.status ?? '')) {
        status = 'waiting'; statusReason = resultAssurance.reason ?? '独立核验发现证据不足或矛盾，需补充材料。'
      }
      if (resultAssurance?.supported && !resolved(followUpId)) {
        status = 'waiting'; statusReason = revision.kind === 'skill_candidate'
          ? '业务依据已有复核候选；Skill 仍须重新编制、独立规则核验、行为评测与人工批准。'
          : '新候选已通过核验，但尚未形成此对象的有效新修订。请查看本次候选与核验依据，继续处理原条目。'
      }
      if (resultAssurance?.verdict === 'supported' && !resultAssurance.supported && !['running', 'pending'].includes(task?.status ?? '')) {
        status = 'waiting'; statusReason = '此候选曾通过核验，但当前证据或输入已变化；需核读变化后的依据，不是等待首次核验。'
      }
    }
    // Keep the old request visible until a new candidate is independently checked.
    // The next request must be bound to the current revision of the same object.
    const retry = request && result && resultAssurance?.verdict === 'supported' && !resultAssurance.supported &&
      !['running', 'pending'].includes(task?.status ?? '') && revision.kind !== 'skill_candidate'
      ? latest.get(revision.objectId) : undefined
    return [{ revisionId: revision.id, objectId: revision.objectId, revision: revision.revision, kind: revision.kind,
      label: labels[revision.kind], title, reasons,
      status, statusLabel: status === 'running' && role === 'verifier' ? '独立核验中' : statusLabels[status], statusReason,
      ticketId: task?.ticketId, resultRevisionId: result?.id,
      ...(retry && result ? { retry: { revisionId: retry.id, revision: retry.revision, previousResultId: result.id } } : {}),
      paths: changes.map(change => ({ causeId: change.causeId,
        cause: impact.nodes.find(item => item.revisionId === change.causeId)?.title ?? '变更记录',
        steps: change.path.map(id => { const item = impact.nodes.find(node => node.revisionId === id); return item ? item.title + '（r' + item.revision + '）' : id }) })) }]
  })
}

export function revalidationTarget(repository: DomainRepository, caseId: string, revisionId: string) {
  const target = revalidationItems(repository, caseId).find(item => item.revisionId === revisionId || item.retry?.revisionId === revisionId)
  const current = target && repository.latest(caseId, target.objectId)
  if (!target || current?.id !== revisionId)
    throw new Error('复核目标已变化或不属于本事项，请回到受影响列表选择当前修订。')
  if (!target.retry) return target
  const value = current.value as { title?: string; output?: { matters?: { title: string }[] } }
  return { ...target, revisionId, revision: current.revision, title: value.title ?? value.output?.matters?.[0]?.title ?? target.title }
}

export function revalidationObjective(target: Pick<ReturnType<typeof revalidationTarget>, 'label' | 'title' | 'revisionId' | 'objectId' | 'reasons' | 'kind'>) {
  return ['定向复核：' + target.label + '「' + target.title + '」',
    '确切目标修订：' + target.revisionId + '；对象：' + target.objectId,
    '变更原因：' + target.reasons.join('；'),
    '仅复核该目标及直接关联的业务依据。核读变化来源和原件，必要时提交同一对象的新候选修订，再由独立 Session 核验。',
    '缺失、模糊或冲突信息继续保留未知并提出必要追问；无变化时说明原因，不重复生成成果。',
    '历史修订和失效记录保留，不直接清除待复核状态，不代写专家确认或发布 Skill。',
    ...(target.kind === 'skill_candidate' ? ['本次先复核 Skill 的业务依据，列出需重新编制的范围；Skill 仍须另行编制、独立规则核验、行为评测和人工批准。'] : [])].join('\n')
}
