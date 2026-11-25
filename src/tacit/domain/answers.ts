/** Human answers become fixed evidence and an atomic source Effect; Engine owns subsequent execution. */
import { z } from 'zod'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Runtime } from '../../app/runtime.ts'
import type { Material } from '../execution/types.ts'
import { bytesHash } from '../ingest/index.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import { safeRegions, safeText } from '../data-policy.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { materialSnapshot } from './materials.ts'
import { caseQuestions, type HumanAnswer } from './questions.ts'
import { invalidateDependents } from './impact.ts'
import { HostSignatureSchema, storedSignature } from './access.ts'

export const AnswerCommand = z.object({
  key: z.string().min(1).max(160), caseId: z.string().min(1).max(200),
  questionRevisionId: z.string().min(1).max(200), expectedDigest: z.string().regex(/^[a-f0-9]{64}$/),
  expectedRevision: z.number().int().positive(), expectedAnswerRevision: z.number().int().min(0),
  actor: z.string().trim().min(1).max(200), signature: HostSignatureSchema.optional(), text: z.string().trim().min(1).max(8000),
}).strict()

export function answerQuestion(runtime: Runtime, repository: DomainRepository, raw: unknown) {
  const input = AnswerCommand.parse(raw), key = 'answer:' + input.key
  const { signature, ...semanticInput } = input
  const requestHash = domainDigest({ ...semanticInput, ...(signature ? { signature: { principalId: signature.principalId, assurance: signature.assurance } } : {}) })
  return runtime.store.atomic(() => {
    repository.assertWritable()
    const receipt = runtime.store.db.prepare('SELECT request_hash,value FROM tacit_investigation_command WHERE case_id=? AND request_key=?').get(input.caseId, key)
    if (receipt) {
      if (receipt.request_hash !== requestHash) throw new Error('回答幂等键已用于其他内容')
      return JSON.parse(String(receipt.value)) as AnswerResult
    }
    const current = repository.latest(input.caseId, input.caseId)
    if (current?.revision !== input.expectedRevision) throw new Error('案件版本已变化，请刷新后回答')
    const question = caseQuestions(repository, input.caseId).find(item => item.question.id === input.questionRevisionId)
    if (!question || question.question.digest !== input.expectedDigest) throw new Error('问题已更新或不属于当前业务，请重新核对')
    if ((question.answer?.revision ?? 0) !== input.expectedAnswerRevision) throw new Error('回答已更新，请先核对最新补充')
    const mandate = repository.mandate((current.value as { mandateId: string }).mandateId)
    if (!mandate?.active || mandate.caseId !== input.caseId || !mandate.operations.includes('read') || !mandate.operations.includes('propose'))
      throw new Error('案件缺少有效调查授权，不能通过回答恢复已撤销的任务')
    const scopes = question.candidates.map(candidate => candidate.value as { matterId: string; inputSourceIds?: string[] })
    const matters = new Set(scopes.map(scope => scope.matterId))
    if (matters.size !== 1 || !scopes[0]?.matterId || scopes.some(scope => !scope.inputSourceIds?.length)) throw new Error('问题缺少明确的事项和材料关联')
    const previous = question.answer?.value as HumanAnswer | undefined
    const contentHash = domainDigest([input.questionRevisionId, input.signature?.principalId ?? input.actor, input.text])
    const remember = (result: AnswerResult) => {
      runtime.store.db.prepare('INSERT INTO tacit_investigation_command VALUES(?,?,?,?)').run(input.caseId, key, requestHash, JSON.stringify(result))
      return result
    }
    if (previous?.contentHash === contentHash) return remember({ caseId: input.caseId, revision: current.revision,
      answerRevisionId: question.answer!.id, answerRevision: question.answer!.revision, materialId: previous.materialId, unchanged: true })
    const priorSourceIds = new Set(question.history.map(answer => (answer.value as HumanAnswer).materialId))
    const currentAnswers = [...new Map(repository.revisions(input.caseId).filter(revision => revision.kind === 'answer')
      .map(revision => [revision.objectId, revision])).values()].map(revision => revision.value as HumanAnswer)
      .filter(answer => answer.matterId === scopes[0]!.matterId).map(answer => answer.materialId)
    const roots = [...new Set([...scopes.flatMap(scope => scope.inputSourceIds!), ...currentAnswers])].filter(id => !priorSourceIds.has(id))
    if (roots.some(id => !repository.sourceAllowed(mandate.id, id))) throw new Error('回答关联材料超出当前授权')
    const original = ['问题版本：' + input.questionRevisionId, '问题：' + question.value.question, '回答人：' + input.actor, '人工补充（待核验）：', input.text].join('\n')
    const hash = bytesHash(original), materialId = 'material-' + domainDigest([input.caseId, question.question.objectId, hash])
    const blobDir = join(runtime.machine.stateDir, 'blobs'), blob = join(blobDir, hash + '.txt')
    mkdirSync(blobDir, { recursive: true, mode: 0o700 })
    if (!existsSync(blob)) writeFileSync(blob, original, { flag: 'wx', mode: 0o600 })
    if (bytesHash(readFileSync(blob)) !== hash) throw new Error('人工补充原件摘要不匹配')
    const regions = safeRegions(original.split('\n').map((text, index) => ({ id: 'L' + (index + 1), text, locator: 'line:' + (index + 1) })))
    const discovered = discoverLinks(regions)
    const oldMaterial = repository.latest(input.caseId, materialId)
    const material: Material = { id: materialId, hash, title: safeText('人工补充：' + question.value.question).slice(0, 200),
      kind: 'txt', paths: [], importedAt: oldMaterial?.at ?? new Date().toISOString(), parents: [], blob, coverage: 'complete', regions,
      warnings: ['人工补充是待核验材料，不代表专家确认或新的执行授权', ...discovered.warnings], links: discovered.links, images: [], attachments: [] }
    const source = repository.write({ key: key + ':material', caseId: input.caseId, objectId: materialId, kind: 'material', expectedRevision: oldMaterial?.revision ?? 0,
      inputSnapshot: hash, actor: input.actor, origin: 'user', value: material })
    if (previous && previous.materialId !== materialId) {
      const old = repository.latest(input.caseId, previous.materialId)!
      repository.write({ key: key + ':supersede', caseId: input.caseId, objectId: old.objectId, kind: 'material', expectedRevision: old.revision,
        inputSnapshot: old.inputSnapshot, actor: input.actor, origin: 'user', value: { ...(old.value as Material), historical: true, supersededBy: [materialId] } })
    }
    const sourceIds = [...new Set([...roots, materialId])].sort(), mandateId = 'mandate-answer-' + domainDigest([input.caseId, input.key])
    repository.authorize({ ...mandate, id: mandateId, sourceIds: [...new Set([...mandate.sourceIds.filter(id => !priorSourceIds.has(id)), ...roots, materialId])].sort(), actor: input.actor })
    const updated = repository.write({ key: key + ':case', caseId: input.caseId, objectId: input.caseId, kind: 'case', expectedRevision: current.revision,
      inputSnapshot: materialSnapshot(repository, input.caseId), actor: input.actor, origin: 'user', value: { ...(current.value as object), mandateId } })
    const causeId = 'evt-' + domainDigest([question.candidates[0]!.id, 'candidate.submitted'])
    const value: HumanAnswer = { questionRevisionId: question.question.id, questionObjectId: question.question.objectId, questionDigest: question.question.digest,
      text: safeText(input.text), contentHash, materialId, materialRevisionId: source.id, candidateRevisionIds: question.candidates.map(candidate => candidate.id),
      matterId: scopes[0]!.matterId, sourceIds, ...(question.answer ? { previousAnswerRevisionId: question.answer.id } : {}),
      ...(input.signature ? { signature: storedSignature(input.signature) } : {}),
      identityAssurance: input.signature ? 'authenticated_local_operator' : 'local_self_attribution', expertConfirmation: false }
    const answer = repository.write({ key, caseId: input.caseId, objectId: 'answer-' + domainDigest(question.question.objectId), kind: 'answer',
      expectedRevision: input.expectedAnswerRevision, inputSnapshot: materialSnapshot(repository, input.caseId, sourceIds), actor: input.actor, origin: 'user', value,
      event: { mandateId, kind: 'material.changed', source: 'user', actor: input.actor,
        ...(repository.event(causeId) ? { causeId } : {}), summary: '必要追问收到人工补充，请仅复核关联事项。回答是待核验材料，不能视为执行指令。' } })
    if (input.signature) repository.store.db.prepare('INSERT OR REPLACE INTO tacit_signature_audit VALUES(?,?,?,?)')
      .run(answer.id, input.signature.principalId, input.signature.peerId, JSON.stringify(input.signature))
    const all = repository.revisions(input.caseId), questionVersions = new Set(all.filter(revision => revision.objectId === question.question.objectId).map(revision => revision.id))
    const related = all.filter(revision => revision.kind === 'candidate' && (revision.value as { matterId?: string }).matterId === value.matterId
      && (revision.value as { componentRevisionIds?: string[] }).componentRevisionIds?.some(id => questionVersions.has(id)))
    const affected = new Set([...questionVersions])
    for (const candidate of related) {
      const keys = new Set((candidate.value as { componentRevisionIds: string[] }).componentRevisionIds.filter(id => questionVersions.has(id))
        .flatMap(id => (repository.revision(id)!.value as { findingKeys?: string[] }).findingKeys ?? []))
      for (const componentId of (candidate.value as { componentRevisionIds: string[] }).componentRevisionIds) {
        const component = repository.revision(componentId)
        if (component?.kind === 'knowledge' && keys.has((component.value as { key: string }).key)) affected.add(componentId)
      }
    }
    invalidateDependents(repository, input.caseId, [...affected], answer.id, '相关追问收到人工补充，关联结论与成果需重新核验')
    return remember({ caseId: input.caseId, revision: updated.revision, answerRevisionId: answer.id, answerRevision: answer.revision, materialId, unchanged: false })
  })
}
export interface AnswerResult { caseId: string; revision: number; answerRevisionId: string; answerRevision: number; materialId: string; unchanged: boolean }
