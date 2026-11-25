import { createHash } from 'node:crypto'
import type { Ticket } from '../../../src/core/index.ts'
import { workerSessionId } from '../../../src/executor/dsh.ts'
import type { AcceptanceRecords } from '../../../src/tacit/domain/acceptance.ts'
import type { DomainRevision, TacitDomainEvent } from '../../../src/tacit/domain/contracts.ts'
import type { Material, Output } from '../../../src/tacit/execution/types.ts'
import { materialSetSnapshot } from '../../../src/tacit/domain/materials.ts'
import { domainDigest } from '../../../src/tacit/domain/repository.ts'
import { domainTrigger } from '../../../src/tacit/domain/source.ts'

export const time = (second: number) => new Date(Date.UTC(2026, 10, 5, 0, 0, second)).toISOString()
/** Synthetic ledger records exercise the gate, never serve as a real acceptance report. */
export function fixture(): AcceptanceRecords {
  const source: Material = { id: 'source', hash: createHash('sha256').update('投料需工艺单。').digest('hex'), kind: 'txt', title: '原文', paths: [], parents: [], blob: '',
    importedAt: time(0), coverage: 'complete', warnings: [], images: [], links: [], attachments: [],
    regions: [{ id: 'region', text: '投料需工艺单。', locator: 'paragraph:1' }] }
  const snapshot = materialSetSnapshot([source], ['source']), citation = { sourceId: source.id, regionId: 'region', quote: '投料需工艺单。' }
  const output: Output = { matters: [{ key: 'feeding', title: '投料', understanding: '按工艺单投料', state: 'open', citations: [citation] }],
    knowledge: [], artifacts: [], questions: [], limitations: ['文字最小链路；非真实试点评测'] }
  const revision = (kind: DomainRevision['kind'], objectId: string, actor: string, value: unknown, at: number): DomainRevision => ({
    id: objectId + '-rev1', caseId: 'pilot', kind, objectId, actor, value, at: time(at), revision: 1,
    inputSnapshot: snapshot, origin: 'agent', digest: domainDigest([kind, snapshot, value]),
  })
  const investigator = workerSessionId('investigation'), verifier = workerSessionId('verification')
  const candidate = revision('candidate', 'candidate', investigator, { output, inputSourceIds: ['source'] }, 4)
  const verification = revision('verification', 'verification-' + candidate.id, verifier, { candidateRevisionId: candidate.id, verdict: 'supported',
    checks: [{ group: 'matters', key: 'feeding', verdict: 'supported', reasoning: '原文直接说明', citations: [citation] }] }, 8)
  const published = revision('publication', 'published', 'main', { candidateRevisionId: candidate.id, verificationRevisionId: verification.id,
    output, expertConfirmation: false, status: 'machine_verified', evidenceDigest: domainDigest(candidate.value) }, 10)
  const event = (id: string, kind: TacitDomainEvent['kind'], objectId: string): TacitDomainEvent => ({
    id, caseId: 'pilot', mandateId: 'mandate', kind, objectId, revision: 1, source: 'agent', actor: 'system', at: time(0), summary: '测试事件',
  })
  const events = [event('request', 'investigation.requested', 'case'), event('proposal', 'candidate.submitted', candidate.objectId)]
  const bindings = ([['investigation', investigator, 'investigator'], ['verification', verifier, 'verifier']] as const).map(([ticketId, sessionId, role]) => ({
    ticketId, assignmentId: ticketId + '-assignment', sessionId, role, caseId: 'pilot', mandateId: 'mandate', matterId: 'matter', inputSnapshot: snapshot,
  }))
  return { revisions: [revision('material', 'source', 'human', source, 0), candidate, verification, published], masterId: 'main',
    bindings, events, triggers: events.map(domainTrigger), invalidations: [],
    tickets: bindings.map((binding, i) => ({ id: binding.ticketId, origin: { triggerId: events[i]!.id, triggerIds: [events[i]!.id] },
      assignments: [{ id: binding.assignmentId, state: 'running', createdAt: time(i * 4 + 1), startedAt: time(i * 4 + 1) }],
    } as Ticket)),
    reads: bindings.map((binding, i) => ({ caseId: 'pilot', sessionId: binding.sessionId, inputSnapshot: snapshot, sourceId: source.id,
      locator: source.regions[0]!.locator, contentHash: domainDigest(source.regions[0]!.text), at: time(i * 4 + 2) })),
    calls: [...bindings, { caseId: 'pilot', sessionId: 'main', ticketId: undefined, assignmentId: undefined }].map((binding, i) => ({
      callId: 'call-' + i, caseId: binding.caseId, sessionId: binding.sessionId, ticketId: binding.ticketId, assignmentId: binding.assignmentId,
      budgetId: 'budget', state: 'settled', at: time([3, 7, 9][i]!), settledAt: time([3, 7, 9][i]!), inputTokens: 100, outputTokens: 10,
      provider: 'xai', request: { endpoint: 'https://api.x.ai/v1/responses', protocol: 'responses', digest: 'b'.repeat(64),
        transport: 'network', toolResultCount: 1, imageHashes: [], policyEvents: [] },
      result: { digest: 'c'.repeat(64), tools: [{ name: ['tacit_propose', 'tacit_verify', 'tacit_publish'][i]!, callId: 'tool-' + i }] },
    })),
  }
}
