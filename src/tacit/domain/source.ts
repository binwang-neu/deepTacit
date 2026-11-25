import { caseIsStopped } from './case-control-state.ts'
/** Immutable business events become source Triggers; historical speakers never gain authority. */
import { z } from 'zod'
import type { Trigger } from '../../core/index.ts'
import type { Effects } from '../../app/effects.ts'
import type { SourceKind } from '../../sources/kind.ts'
import type { DomainRepository } from './repository.ts'
import type { TacitDomainEvent } from './contracts.ts'

export function domainTrigger(event: TacitDomainEvent): Trigger {
  const command = ['delegation.submitted', 'investigation.requested', 'skill.requested', 'skill.trial_requested', 'skill.check_requested', 'skill.suite_frozen', 'skill.judgment_requested'].includes(event.kind)
  const human = command && event.source === 'user'
  // A fresh command authorization must pass coordinator admission, not fan out to
  // a worker subscribed under an older mandate on the same object (including Skill recompilation).
  const identity = command
    ? [event.caseId, event.objectId, event.mandateId] : [event.caseId, event.objectId]
  return { id: event.id, source: 'tacit', threads: [{ source: 'tacit', id: JSON.stringify(identity) }],
    actor: { source: 'tacit', id: human ? event.actor : 'tacit-system' }, human,
    ...human ? { addressed: 'direct' as const } : {}, at: event.at, text: event.summary,
    meta: { caseId: event.caseId, objectId: event.objectId, revision: event.revision, mandateId: event.mandateId,
      eventId: event.id, kind: event.kind, causeId: event.causeId } }
}
export function tacitSource(repository: DomainRepository): SourceKind {
  return { kind: 'tacit', title: { zh: '业务调查', en: 'Business investigation' },
    description: { zh: '案件命令与不可变材料事件', en: 'Case commands and immutable material events' },
    schema: z.object({}).strict(), fields: [], health: [],
    scope: ({ meta }) => {
      const event = typeof meta.eventId === 'string' && repository.event(meta.eventId)
      if (!event || meta.caseId !== event.caseId || meta.mandateId !== event.mandateId || meta.objectId !== event.objectId
        || meta.revision !== event.revision || meta.kind !== event.kind) return { listened: false, reason: 'invalid_domain_event' }
      if (caseIsStopped(repository, event.caseId)) return { listened: false, reason: 'case_stopped' }
      const mandate = repository.mandate(event.mandateId)
      return mandate?.active && mandate.caseId === event.caseId
        ? { listened: true, observed: true } : { listened: false, reason: 'case_not_authorized' }
    } }
}
export function installDomainIngest(effects: Pick<Effects, 'handle'>, repository: DomainRepository, receive: (trigger: Trigger) => unknown,
  paused: () => boolean): void {
  effects.handle('source_ingest', async ({ source, eventId }) => {
    if (source !== 'tacit') throw new Error('Unknown source event adapter')
    const event = repository.event(eventId)
    if (!event) throw new Error('Missing immutable source event')
    if (caseIsStopped(repository, event.caseId)) return
    receive(domainTrigger(event))
  }, { limit: () => paused() ? 0 : 1 })
}
