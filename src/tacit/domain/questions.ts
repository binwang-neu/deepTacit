/** Question/answer views derive from immutable revisions, never from a second task lifecycle. */
import type { Output } from '../execution/types.ts'
import type { DomainRevision } from './contracts.ts'
import type { DomainRepository } from './repository.ts'
import { domainDigest } from './repository.ts'
import type { StoredHostSignature } from './access.ts'

export interface HumanAnswer {
  questionRevisionId: string; questionObjectId: string; questionDigest: string
  text: string; contentHash: string; materialId: string; materialRevisionId: string
  candidateRevisionIds: string[]; matterId: string; sourceIds: string[]
  previousAnswerRevisionId?: string; signature?: StoredHostSignature
  identityAssurance: 'local_self_attribution' | 'authenticated_local_operator'; expertConfirmation: false
}
export interface QuestionView {
  question: DomainRevision; value: Output['questions'][number]; candidates: DomainRevision[]
  answer?: DomainRevision; history: DomainRevision[]
  status: 'awaiting_answer' | 'answer_supplied' | 'answer_needs_update'
}
export function caseQuestions(repository: DomainRepository, caseId: string): QuestionView[] {
  const revisions = repository.revisions(caseId), latest = new Map(revisions.map(revision => [revision.objectId, revision]))
  const candidates = [...latest.values()].filter(revision => revision.kind === 'candidate' && revision.origin === 'agent')
  return [...latest.values()].filter(revision => revision.kind === 'question' && revision.origin === 'agent').flatMap(question => {
    const owners = candidates.filter(candidate => (candidate.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(question.id))
    // Removed questions remain in the case's revision history, not in the active answer inbox.
    if (!owners.length) return []
    const history = revisions.filter(revision => revision.kind === 'answer' && (revision.value as HumanAnswer).questionObjectId === question.objectId)
    const answer = history.at(-1)
    const previousQuestion = answer && repository.revision((answer.value as HumanAnswer).questionRevisionId)
    const meaning = (value: Output['questions'][number]) => domainDigest([value.key, value.question, value.reason, value.findingKeys])
    return [{ question, value: question.value as Output['questions'][number], candidates: owners, answer, history,
      status: !answer ? 'awaiting_answer' : previousQuestion && meaning(previousQuestion.value as Output['questions'][number]) === meaning(question.value as Output['questions'][number])
        ? 'answer_supplied' : 'answer_needs_update' }]
  })
}

/** A task started before a related human answer cannot overwrite the updated working context. */
export function requireCurrentAnswers(repository: DomainRepository, caseId: string, matterId: string, sourceIds: readonly string[]): void {
  const latest = new Map(repository.revisions(caseId).filter(revision => revision.kind === 'answer').map(revision => [revision.objectId, revision]))
  if ([...latest.values()].some(revision => {
    const answer = revision.value as HumanAnswer
    return answer.matterId === matterId && !sourceIds.includes(answer.materialId)
  })) throw new Error('相关追问已有新的人工补充，需要包含最新回答的调查任务')
}
