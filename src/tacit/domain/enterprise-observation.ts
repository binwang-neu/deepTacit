import type { Runtime } from '../../app/runtime.ts'
import { activeConnector, callEnterprise } from '../../enterprise/client.ts'
import { ChangesResult, inScope, ReadResult, type Scope } from '../../enterprise/contracts.ts'
import { caseIsStopped } from './case-control-state.ts'
import { currentDelegation } from './delegation.ts'
import { enterpriseGaps, enterpriseHead, enterpriseKey, enterpriseMeta, saveEnterpriseRecord, setEnterpriseMeta } from './enterprise-evidence.ts'
import { enterpriseGrant, enterpriseGrants, type EnterpriseGrant } from './enterprise-grants.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

type Change = ReturnType<typeof ChangesResult.parse>['items'][number]
export interface ObservationStatus { cursor: number; received: number; pending: number; state: 'online' | 'retry'; lastSuccess?: string; retryAt?: number; failures?: number }
const statusKey = (caseId: string, rootId: string) => 'observation:' + domainDigest([caseId, rootId])
export const enterpriseObservation = (repository: DomainRepository, caseId: string, rootId: string) =>
  enterpriseMeta<ObservationStatus>(repository, statusKey(caseId, rootId)) ?? { cursor: 0, received: 0, pending: 0, state: 'online' as const }
const canProcess = (runtime: Runtime, repository: DomainRepository, caseId: string) => !runtime.store.settings().paused
  && !caseIsStopped(repository, caseId) && currentDelegation(repository, caseId)?.value.state !== 'paused'
const pendingPrefix = (key: string) => key + ':pending:'

export async function pollEnterpriseGrant(runtime: Runtime, repository: DomainRepository, caseId: string, rootId: string, signal: AbortSignal) {
  const selected = enterpriseGrant(repository, caseId, rootId)
  if (!selected?.value.active || !selected.value.observe || !activeConnector(runtime, selected.value.connector) || repository.readOnly()
    || caseIsStopped(repository, caseId)) return
  const grant = selected.value, key = statusKey(caseId, rootId), status = enterpriseObservation(repository, caseId, rootId)
  if (status.retryAt && status.retryAt > Date.now()) return
  const stillCurrent = () => !signal.aborted && !repository.readOnly() && enterpriseGrant(repository, caseId, rootId)?.revision.id === selected.revision.id
    && !!activeConnector(runtime, grant.connector)
  try {
    const result = ChangesResult.parse(await callEnterprise(runtime, grant.connector, 'records_changes', { scope: grant.scope, cursor: status.cursor }, signal))
    if (result.state !== 'ok' || result.nextCursor < status.cursor || result.items.some(change =>
      change.position <= status.cursor || change.position > result.nextCursor || !inScope(grant.scope, change))) throw new Error('Invalid change page')
    if (!stillCurrent()) return
    repository.store.atomic(() => {
      if (enterpriseObservation(repository, caseId, rootId).cursor !== status.cursor) return
      let received = status.received, pending = status.pending
      for (const change of result.items) {
        const eventKey = domainDigest(change.eventId), seen = key + ':seen:' + eventKey
        if (enterpriseMeta(repository, seen)) continue
        setEnterpriseMeta(repository, seen, { eventId: change.eventId, position: change.position, at: new Date().toISOString() })
        setEnterpriseMeta(repository, pendingPrefix(key) + eventKey, change)
        received++; pending++
      }
      setEnterpriseMeta(repository, key, { cursor: result.nextCursor, received, pending, state: 'online', lastSuccess: new Date().toISOString() })
    })
    if (!canProcess(runtime, repository, caseId)) return
    const pending = repository.store.db.prepare('SELECT key,value FROM tacit_domain_meta WHERE key GLOB ? ORDER BY rowid LIMIT 25')
      .all('enterprise:' + pendingPrefix(key) + '*')
    for (const row of pending) {
      if (!stillCurrent() || !canProcess(runtime, repository, caseId)) break
      const change = JSON.parse(String(row.value)) as Change, identity = enterpriseKey(caseId, rootId, change)
      const tracked = enterpriseHead(repository, caseId, grant, change) || enterpriseGaps(repository, caseId, identity).length
      const record = tracked ? await readChange(runtime, grant, change, signal) : undefined
      if (!stillCurrent() || !canProcess(runtime, repository, caseId)) break
      repository.store.atomic(() => {
        if (!repository.store.db.prepare('SELECT 1 FROM tacit_domain_meta WHERE key=?').get(String(row.key))) return
        if (record) saveEnterpriseRecord(runtime, repository, caseId, grant, record, 'enterprise-source', true)
        repository.store.db.prepare('DELETE FROM tacit_domain_meta WHERE key=?').run(String(row.key))
        const live = enterpriseObservation(repository, caseId, rootId)
        setEnterpriseMeta(repository, key, { ...live, pending: Math.max(0, live.pending - 1) })
      })
    }
  } catch {
    if (!stillCurrent()) return
    const live = enterpriseObservation(repository, caseId, rootId)
    const failures = (live.failures ?? 0) + 1
    setEnterpriseMeta(repository, key, { ...live, state: 'retry', failures, retryAt: Date.now() + Math.min(600_000, 60_000 * 2 ** Math.min(failures - 1, 4)) })
  }
}

async function readChange(runtime: Runtime, grant: EnterpriseGrant, change: Change, signal: AbortSignal) {
  const result = ReadResult.parse(await callEnterprise(runtime, grant.connector, 'records_read',
    { scope: grant.scope satisfies Scope, kind: change.kind, id: change.id }, signal))
  if (result.state === 'not_found' || result.state === 'permission_required') return
  if (!result.record || !inScope(grant.scope, result.record) || result.record.id !== change.id
    || result.record.kind !== change.kind || result.record.version !== change.version) throw new Error('Change could not be read in scope')
  return result.record
}

export function startEnterpriseObservation(runtime: Runtime, repository: DomainRepository) {
  const controller = new AbortController(), signal = AbortSignal.any([controller.signal, runtime.lifetime])
  let polling = false
  const poll = async () => {
    if (polling || signal.aborted || repository.readOnly()) return
    polling = true
    try {
      const cases = repository.store.db.prepare("SELECT DISTINCT case_id FROM tacit_revision WHERE object_id GLOB 'enterprise-grant-*'").all()
      for (const row of cases) {
        const caseId = String(row.case_id)
        for (const { value } of enterpriseGrants(repository, caseId)) await pollEnterpriseGrant(runtime, repository, caseId, value.rootId, signal)
      }
    } catch {
      // The durable cursor and previously received events remain available for the next poll.
    } finally { polling = false }
  }
  const interval = setInterval(() => void poll(), 60_000)
  interval.unref()
  return () => { controller.abort(); clearInterval(interval) }
}
