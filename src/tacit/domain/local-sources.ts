/** Case-scoped local source consent. Material paths and Agent arguments never mint filesystem authority. */
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { domainDigest, type DomainRepository } from './repository.ts'
import { assertCaseRunning } from './case-control-state.ts'

const prefix = 'local-source-grant-'
const Grant = z.object({ schema: z.literal('deeptacit.local-source-grant.v1'), sourceInput: z.string(), canonicalPath: z.string(),
  kind: z.enum(['directory', 'file']), device: z.string(), inode: z.string(), readOnly: z.literal(true), approvedBy: z.string(),
  authorization: z.discriminatedUnion('kind', [z.object({ kind: z.literal('delegation'), revisionId: z.string() }).strict(), z.object({ kind: z.literal('user-selection'), revisionId: z.string().optional(), requestKey: z.string() }).strict()]),
}).strict()
export type LocalSourceGrant = z.infer<typeof Grant>
const objectId = (input: string) => prefix + domainDigest(resolve(input))
function inspect(input: string) {
  const named = resolve(input)
  let canonicalPath: string, stat: ReturnType<typeof statSync>
  try {
    if (lstatSync(named).isSymbolicLink()) throw new Error('来源不能是符号链接，请明确选择原件文件或目录。')
    canonicalPath = realpathSync(named); stat = statSync(canonicalPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (['ENOENT', 'ENOTDIR'].includes(code ?? '')) throw new Error('指定的信息源不存在，请核对文件或目录路径；尚未取得正文。')
    if (['EACCES', 'EPERM'].includes(code ?? '')) throw new Error('本机账户无法读取指定的信息源，请检查系统文件权限；尚未取得正文。')
    throw error
  }
  if (!stat.isDirectory() && !stat.isFile()) throw new Error('信息源必须是普通文件或目录。')
  return { canonicalPath, kind: stat.isDirectory() ? 'directory' as const : 'file' as const, device: String(stat.dev), inode: String(stat.ino) }
}
function activeCase(repository: DomainRepository, caseId: string) {
  assertCaseRunning(repository, caseId)
  const current = repository.latest(caseId, caseId), mandateId = (current?.value as { mandateId?: string })?.mandateId
  if (mandateId && !repository.mandate(mandateId)?.active) throw new Error('事项授权已撤销，不能读取本机来源。')
  return current
}
/** Only an authenticated user route may pass selection. Agent paths require immutable user delegation proof. */
function prepareLocalSource(repository: DomainRepository, caseId: string, input: string,
  selection?: { actor: string; key: string }) {
  if (!isAbsolute(input.trim()) || /[\x00-\x1f]/.test(input)) return
  input = input.trim()
  const current = activeCase(repository, caseId), id = objectId(input), old = repository.latest(caseId, id)
  if (!selection && old) {
    if (old.origin !== 'user' || old.kind !== 'artifact') throw new Error('本机来源授权记录不可用。')
    const value = Grant.parse(old.value), now = inspect(input)
    if (value.sourceInput !== input || value.canonicalPath !== now.canonicalPath || value.device !== now.device || value.inode !== now.inode || value.kind !== now.kind)
      throw new Error('信息源路径或文件身份已变化，请在“信息来源”重新选择并提交该来源；不会自动扩大读取范围。')
    return { value, old, write: false }
  }
  const history = repository.revisions(caseId), delegation = history.findLast(item => item.kind === 'delegation')
  const live = delegation?.value as { sourceInputs?: string[]; state?: string; mandateId?: string } | undefined
  const proof = live?.state === 'active' && live.sourceInputs?.includes(input) && repository.mandate(live.mandateId ?? '')?.active
    ? history.find(item => item.kind === 'delegation' && item.origin === 'user' && (item.value as { sourceInputs?: string[] }).sourceInputs?.includes(input)) : undefined
  if (!selection && !proof) return
  const identity = inspect(input)
  const value: LocalSourceGrant = { schema: 'deeptacit.local-source-grant.v1', sourceInput: input, ...identity, readOnly: true,
    approvedBy: selection?.actor ?? proof!.actor, authorization: selection
      ? { kind: 'user-selection', ...(current ? { revisionId: current.id } : {}), requestKey: selection.key }
      : { kind: 'delegation', revisionId: proof!.id } }
  return { value, old, write: true }
}
export function resolveLocalSource(repository: DomainRepository, caseId: string, input: string,
  selection?: { actor: string; key: string }): LocalSourceGrant | undefined {
  const prepared = prepareLocalSource(repository, caseId, input, selection)
  if (!prepared) return
  const { value, old, write } = prepared
  if (write) repository.write({ key: 'local-source-consent:' + domainDigest([caseId, objectId(input), value]), caseId,
    objectId: objectId(input), kind: 'artifact', expectedRevision: old?.revision ?? 0,
    inputSnapshot: domainDigest(value.authorization), origin: 'user', actor: value.approvedBy, value })
  return value
}
/** A read-only preflight for the existing coordinator tool, sharing the actual admission rules. */
export function localSourceStatus(repository: DomainRepository, caseId: string, input: string) {
  if (!isAbsolute(input.trim())) return
  try {
    const prepared = prepareLocalSource(repository, caseId, input)
    return { source: input, state: prepared ? 'eligible' as const : 'not_authorized' as const, readOnly: true, modelRead: false,
      ...(prepared ? { kind: prepared.value.kind } : {}),
      nextAction: prepared ? 'Use the existing investigate action with this exact source. This checks scope and identity only; content has not yet been acquired or read. A historical scope refusal is not the current access result.'
        : 'This source has no explicit user consent for this case; do not widen access.' }
  } catch (error) {
    const reason = error instanceof Error && /^(信息源|指定的信息源|本机账户|来源不能|事项|本机来源)/.test(error.message)
      ? error.message : '该本机来源当前无法通过访问检查；请核对文件权限和来源状态，其他有效来源可继续。'
    return { source: input, state: 'unavailable' as const, readOnly: true, modelRead: false, reason }
  }
}
/** Recheck immediately before committing parsed snapshots, including revoke and replacement races. */
export function revalidateLocalSource(repository: DomainRepository, caseId: string, grant: LocalSourceGrant) {
  const current = resolveLocalSource(repository, caseId, grant.sourceInput)
  if (!current || domainDigest(current) !== domainDigest(grant)) throw new Error('信息源授权已变化，已停止本次材料提交。')
}

/** Only already-granted directories can extend attachment discovery; a file grant never grants its parent. */
export function caseLocalDirectories(repository: DomainRepository, caseId: string) {
  const latest = new Map(repository.revisions(caseId).filter(r => r.objectId.startsWith(prefix)).map(r => [r.objectId, r]))
  const grants: LocalSourceGrant[] = [], unavailable: { source: string; reason: string }[] = []
  for (const revision of latest.values()) {
    if (revision.origin !== 'user') continue
    const value = Grant.parse(revision.value)
    if (value.kind !== 'directory') continue
    try { const grant = resolveLocalSource(repository, caseId, value.sourceInput); if (grant) grants.push(grant) }
    catch { unavailable.push({ source: value.sourceInput, reason: '该来源的目录身份、状态或授权已变化，需重新选择；其他有效来源继续可用。' }) }
  }
  return { grants, unavailable }
}
