/** Immutable correction checkpoints, not an execution loop or a second submission authority. */
import { z } from 'zod'
import { OutputSchema } from '../execution/types.ts'
import { safeText } from '../data-policy.ts'
import { unchangedRevalidation, type DomainToolContext, type DomainRevision } from './contracts.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { handoffPage } from './handoff.ts'
export const PROPOSAL_REPAIR_POLICY = 'deeptacit.proposal-checkpoint-policy.v1'
const ARCHIVE_GRAPH_VALIDATION = 'archive-graph-validation.v2'

export const ProposalInput = z.object({ key: z.string().min(1).max(200), objectId: z.string().min(1).max(200),
  expectedRevision: z.number().int().nonnegative(), output: OutputSchema }).strict()
export type ProposalInput = z.infer<typeof ProposalInput>
const Checkpoint = z.object({ schema: z.literal('deeptacit.proposal-checkpoint.v1'), sessionId: z.string(), ticketId: z.string(),
  inputSnapshot: z.string(), input: ProposalInput, failure: z.string(), status: z.enum(['needs_correction', 'corrected', 'submitted']),
  fingerprint: z.string(), candidateRevisionId: z.string().optional() }).strict()
export const proposalCheckpointId = (ticketId: string, sessionId: string) => 'proposal-checkpoint-' + domainDigest([ticketId, sessionId])
export function proposalCheckpoint(repository: DomainRepository, binding: Pick<DomainToolContext, 'caseId' | 'sessionId' | 'ticketId' | 'inputSnapshot'>) {
  const revision = repository.latest(binding.caseId, proposalCheckpointId(binding.ticketId, binding.sessionId))
  if (!revision || revision.kind !== 'artifact') return
  const value = Checkpoint.parse(revision.value)
  if (value.sessionId !== binding.sessionId || value.ticketId !== binding.ticketId || value.inputSnapshot !== binding.inputSnapshot) return
  return { revision, value }
}
export function proposalTarget(repository: DomainRepository, binding: DomainToolContext) {
  const candidates = repository.revisions(binding.caseId).filter(r => r.kind === 'candidate' && !unchangedRevalidation(r) && (r.value as { matterId?: string }).matterId === binding.matterId)
  const current = candidates.at(-1)
  return { objectId: current?.objectId ?? 'candidate-' + domainDigest([binding.caseId, binding.matterId]), expectedRevision: current?.revision ?? 0,
    kind: 'candidate', notice: 'Candidate identity is separate from case/matter identity. Revalidation must use its exact assigned owner.' }
}
export function assertProposalTarget(repository: DomainRepository, binding: DomainToolContext, input: ProposalInput) {
  const old = repository.latest(binding.caseId, input.objectId)
  if (input.objectId.startsWith('proposal-checkpoint-') || input.objectId.startsWith('revalidation-unchanged-')
    || old && (old.kind !== 'candidate' || (old.value as { matterId?: string }).matterId !== binding.matterId))
    throw new Error('候选提交目标不正确（Object kind cannot change or candidate outside assigned matter）。' + JSON.stringify({
      path: '/objectId', actualKind: old?.kind ?? 'reserved_checkpoint_namespace', submission: proposalTarget(repository, binding), correction: '使用独立候选对象，不修改事项、原件或其他事项成果。仅修正提交目标与对应CAS。' }))
}
function fingerprint(repository: DomainRepository, binding: DomainToolContext, input: ProposalInput, failure: string) {
  const reads = repository.store.db.prepare("SELECT id FROM tacit_read_receipt WHERE case_id=? AND json_extract(value,'$.sessionId')=? ORDER BY id").all(binding.caseId, binding.sessionId)
  // An old graph validation failure gets one check under the corrected policy.
  // A failure recorded under this policy still needs a changed input or read.
  const validation = failure.startsWith('Graph reference is stale;') ? [ARCHIVE_GRAPH_VALIDATION] : []
  return domainDigest([input, reads, repository.latest(binding.caseId, input.objectId)?.id, ...validation])
}
function save(repository: DomainRepository, binding: DomainToolContext, value: z.infer<typeof Checkpoint>) {
  const old = repository.latest(binding.caseId, proposalCheckpointId(binding.ticketId, binding.sessionId))
  if (old && domainDigest(old.value) === domainDigest(value)) return old
  return repository.write({ key: 'proposal-checkpoint:' + domainDigest([binding.sessionId, old?.revision ?? 0, value]), caseId: binding.caseId,
    objectId: proposalCheckpointId(binding.ticketId, binding.sessionId), kind: 'artifact', expectedRevision: old?.revision ?? 0,
    inputSnapshot: binding.inputSnapshot, actor: binding.sessionId, origin: 'agent', value })
}
export function retainRejectedProposal(repository: DomainRepository, binding: DomainToolContext, input: ProposalInput, error: unknown) {
  const failure = safeText(error instanceof Error ? error.message : '成果提交失败，需核对当前输入。').slice(0, 5000)
  return save(repository, binding, { schema: 'deeptacit.proposal-checkpoint.v1', sessionId: binding.sessionId, ticketId: binding.ticketId,
    inputSnapshot: binding.inputSnapshot, input, failure, status: 'needs_correction', fingerprint: fingerprint(repository, binding, input, failure) })
}
export function markProposalSubmitted(repository: DomainRepository, binding: DomainToolContext, input: ProposalInput, candidateRevisionId: string) {
  const draft = proposalCheckpoint(repository, binding)
  if (draft?.value.status === 'submitted' && draft.value.candidateRevisionId === candidateRevisionId) return
  if (draft) save(repository, binding, { ...draft.value, input, status: 'submitted', candidateRevisionId })
}
/** Adopt only a real failed tool result from this same native Session, never a model supplied log. */
export function restoreRejectedProposal(repository: DomainRepository, binding: DomainToolContext, events: readonly unknown[]) {
  if (proposalCheckpoint(repository, binding)) return
  const calls = new Map<string, unknown>()
  let rejected: { input: ProposalInput; failure: string } | undefined
  for (const raw of events) {
    const e = raw as { type?: string; data?: { name?: string; callId?: string; arguments?: string; message?: { toolCallId?: string; isError?: boolean; content?: { type?: string; text?: string }[] } } }
    if (e.type === 'tool/call' && e.data?.name === 'tacit_propose' && e.data.callId) calls.set(e.data.callId, e.data.arguments)
    const m = e.data?.message
    if (e.type !== 'tool/result' || !m?.toolCallId || !calls.has(m.toolCallId)) continue
    const args = calls.get(m.toolCallId); calls.delete(m.toolCallId)
    if (!m.isError) { rejected = undefined; continue }
    try {
      const input = ProposalInput.parse(JSON.parse(String(args)))
      rejected = { input, failure: (m.content ?? []).filter(x => x.type === 'text').map(x => x.text ?? '').join('\n') }
    } catch { /* Invalid historical JSON is not an executable checkpoint. */ }
  }
  if (rejected) retainRejectedProposal(repository, binding, rejected.input, new Error(rejected.failure))
}
export const ProposalRepairCommand = z.object({ action: z.enum(['status', 'read', 'patch', 'commit']).default('status'),
  expectedRevision: z.number().int().nonnegative().optional(), path: z.string().max(500).default(''),
  changes: z.array(z.object({ path: z.string().min(1).max(500), value: z.unknown() }).strict()).max(8).optional(),
  offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(12000).default(6000) }).strict()
function parts(path: string) {
  if (!path.startsWith('/')) throw new Error('使用以 / 开头的精确 JSON Pointer。')
  const keys = path.slice(1).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))
  if (keys.some(k => ['__proto__', 'prototype', 'constructor'].includes(k)) || !['output', 'objectId', 'expectedRevision'].includes(keys[0]!)) throw new Error('不能修改授权、会话、幂等键或原件，只能修正本检查点成果。')
  return keys
}
function at(input: unknown, keys: string[]): unknown {
  let value = input
  for (const k of keys) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, k)) throw new Error('检查点中不存在此字段，请读取确切路径。')
    value = (value as Record<string, unknown>)[k]
  }
  return value
}
export async function repairProposal(repository: DomainRepository, binding: DomainToolContext, raw: z.infer<typeof ProposalRepairCommand>, submit: (input: ProposalInput) => Promise<DomainRevision>) {
  const draft = proposalCheckpoint(repository, binding)
  if (!draft) return { checkpoint: null, submission: proposalTarget(repository, binding), notice: '没有可复用的失败成果。首次使用 tacit_propose，失败会保留内容供局部修正。' }
  if (raw.action === 'read') return handoffPage(raw.path ? at(draft.value.input, parts(raw.path)) : draft.value.input, raw.offset, raw.limit)
  if (raw.action !== 'status' && raw.expectedRevision !== draft.revision.revision) throw new Error('检查点版本已变化，请先读取当前状态。')
  if (raw.action === 'patch') {
    if (!raw.changes?.length || Buffer.byteLength(JSON.stringify(raw.changes)) > 32000) throw new Error('一次修正1至8个精确字段，合计不超过32000字节。')
    const input = structuredClone(draft.value.input)
    for (const change of raw.changes) {
      const keys = parts(change.path), leaf = keys.pop()!, parent = keys.length ? at(input, keys) : input
      if (!parent || typeof parent !== 'object' || Array.isArray(parent) && (!/^(0|[1-9][0-9]*)$/.test(leaf) || !Object.hasOwn(parent, leaf)))
        throw new Error('只能修正已有对象或数组条目中的字段；可补齐契约允许的可选字段，不能编造数组位置。')
      ;(parent as Record<string, unknown>)[leaf] = change.value
    }
    const parsed = ProposalInput.parse(input)
    if (domainDigest(parsed) === domainDigest(draft.value.input)) throw new Error('修正没有改变内容，不重复保存或提交。')
    const revision = save(repository, binding, { ...draft.value, input: parsed, status: 'corrected' })
    return { revision: revision.revision, status: 'corrected', notice: '局部修正已保存，尚未提交或核验；用 commit 小参数提交，所有原校验仍执行。' }
  }
  if (raw.action === 'commit') {
    if (draft.value.status === 'submitted') return repository.revision(draft.value.candidateRevisionId!)
    if (draft.value.status === 'needs_correction' && fingerprint(repository, binding, draft.value.input, draft.value.failure) === draft.value.fingerprint)
      throw new Error('失败输入、读取回执和目标版本均未变化；先按具体错误补读或 patch，不重复整份提交。')
    const result = await submit({ ...draft.value.input, key: 'proposal-repair-' + domainDigest(draft.revision.id) })
    if (proposalCheckpoint(repository, binding)?.value.status !== 'submitted')
      save(repository, binding, { ...draft.value, status: 'submitted', candidateRevisionId: result.id })
    return result
  }
  const canCommit = draft.value.status === 'corrected' || draft.value.status === 'needs_correction'
    && fingerprint(repository, binding, draft.value.input, draft.value.failure) !== draft.value.fingerprint
  return { revision: draft.revision.revision, status: draft.value.status, canCommit, failure: draft.value.status === 'submitted' ? undefined : draft.value.failure,
    objectId: draft.value.input.objectId, expectedRevision: draft.value.input.expectedRevision, submission: proposalTarget(repository, binding),
    counts: { matters: draft.value.input.output.matters.length, knowledge: draft.value.input.output.knowledge.length, artifacts: draft.value.input.output.artifacts.length },
    notice: draft.value.status === 'submitted' ? '成果已提交，无须重复提交；沿确切候选衔接独立核验，提交成功不代表核验通过。'
      : canCommit ? '检查点提交条件或校验规则已有变化。将本检查点的 revision 作为 commit 的 expectedRevision，按当前证据、权限和版本门禁重新校验。'
      : '失败正文已保留。按错误路径 read/patch，只修改相关字段；证据不匹配时先用 tacit_read 核对原文，不能猜引文。然后 commit，不重写整份成果。不代表候选或核验完成。' }
}
