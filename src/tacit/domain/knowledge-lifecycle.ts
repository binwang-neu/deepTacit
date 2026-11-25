/** User-owned knowledge organization. Original evidence and revisions remain immutable. */
import { z } from 'zod'
import { domainDigest, type DomainRepository } from './repository.ts'
import { HostSignatureSchema, storedSignature } from './access.ts'
export const KnowledgeLifecycleCommand = z.object({ key: z.string().min(1).max(160), caseId: z.string().min(1).max(200),
  knowledgeRevisionId: z.string().min(1).max(200), expectedRevision: z.number().int().nonnegative(),
  action: z.enum(['archive', 'delete', 'restore']), actor: z.string().trim().min(1).max(200), signature: HostSignatureSchema.optional(),
}).strict()
export type KnowledgeState = 'active' | 'archived' | 'deleted'
export const knowledgeLifecycleObject = (objectId: string) => 'knowledge-lifecycle-' + domainDigest(objectId)
export function knowledgeLifecycle(repository: DomainRepository, caseId: string, objectId: string) {
  const revision = repository.latest(caseId, knowledgeLifecycleObject(objectId))
  const value = revision?.value as { state: KnowledgeState; knowledgeObjectId: string } | undefined
  return { state: value?.state ?? 'active' as KnowledgeState, revision: revision?.revision ?? 0 }
}
export function manageKnowledge(repository: DomainRepository, raw: unknown) {
  const input = KnowledgeLifecycleCommand.parse(raw)
  const knowledge = repository.revision(input.knowledgeRevisionId)
  if (!knowledge || knowledge.caseId !== input.caseId || knowledge.kind !== 'knowledge') throw new Error('知识不属于当前事项')
  if (repository.latest(input.caseId, knowledge.objectId)?.id !== knowledge.id) throw new Error('知识已有新版本，请打开当前版本后操作')
  const current = knowledgeLifecycle(repository, input.caseId, knowledge.objectId)
  // Duplicate requests still reach the repository's durable idempotency receipt.
  if (current.revision === input.expectedRevision && current.state === 'deleted' && input.action === 'archive') throw new Error('请先恢复已删除的知识，再归档')
  const state: KnowledgeState = input.action === 'restore' ? 'active' : input.action === 'archive' ? 'archived' : 'deleted'
  return repository.write({ key: 'knowledge-lifecycle:' + input.key, caseId: input.caseId, objectId: knowledgeLifecycleObject(knowledge.objectId),
    kind: 'knowledge_lifecycle', expectedRevision: input.expectedRevision, inputSnapshot: knowledge.id, actor: input.actor, origin: 'user',
    value: { schema: 'deeptacit.knowledge-lifecycle.v1', knowledgeObjectId: knowledge.objectId, knowledgeRevisionId: knowledge.id, state, action: input.action, ...(input.signature ? { signature: storedSignature(input.signature) } : {}) } })
}
