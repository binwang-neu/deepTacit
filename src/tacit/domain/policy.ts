import { caseIsStopped } from './case-control-state.ts'
/** Business authorization is checked from durable event records, not model-supplied metadata. */
import type { Policy, Trigger } from '../../core/index.ts'
import type { Settings } from '../../policy.ts'
import type { DomainRepository } from './repository.ts'
import { canonical, domainDigest } from './repository.ts'
import { domainTrigger } from './source.ts'
export const investigationPolicyVersion = (settings: Settings) => domainDigest(['tacit-policy-v2', settings.paused, settings.eval.mode,
  settings.eval.timeoutSeconds, settings.policy.rules, settings.sources.tacit?.enabled])
export function investigationPolicy(repository: DomainRepository, settings: Settings): Policy {
  const admitted = (trigger: Trigger) => {
    const event = repository.event(trigger.id)
    const mandate = event && repository.mandate(event.mandateId)
    return event && !caseIsStopped(repository, event.caseId) && mandate?.active && mandate.caseId === event.caseId && canonical(domainTrigger(event)) === canonical(trigger) ? event : undefined
  }
  const enabled = settings.sources.tacit?.enabled && settings.policy.rules.some(rule => rule.id === 'case-investigation' && rule.enabled)
  return { version: investigationPolicyVersion(settings), paused: settings.paused,
    evalTimeoutMs: settings.eval.timeoutSeconds * 1000,
    gate(trigger) {
      const event = admitted(trigger)
      if (!event || !enabled || !trigger.human && settings.eval.mode !== 'auto') return { admissible: false, reason: 'case_not_authorized' }
      const received = { source: 'tacit', scope: trigger.meta, sender: trigger.actor.id, rules: ['case-investigation'] }
      return trigger.human && trigger.addressed === 'direct'
        ? { admissible: true, strength: 'explicit', basis: { ...received, via: 'addressed', addressed: 'direct' } }
        : { admissible: true, strength: 'inferred', basis: { ...received, via: 'bot', observation: { mode: 'auto' } } }
    },
    admitsInferred: rules => !!enabled && settings.eval.mode === 'auto' && rules.length === 1 && rules[0] === 'case-investigation',
    revalidate: mandate => {
      const eventId = mandate.basis.scope?.eventId
      const event = typeof eventId === 'string' && repository.event(eventId)
      return !!enabled && !!event && !caseIsStopped(repository, event.caseId) && !!repository.mandate(event.mandateId)?.active && (mandate.strength === 'explicit' || settings.eval.mode === 'auto')
    } }
}
