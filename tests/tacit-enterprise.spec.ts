import { expect, test } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { connectorIds, Config, SearchResult, type ConnectorId, type Scope } from '../src/enterprise/contracts.ts'
import { callEnterprise } from '../src/enterprise/client.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import type { DomainRevision, TacitDomainEvent, TaskBinding } from '../src/tacit/domain/contracts.ts'
import { changeEnterpriseGrant, enterpriseGrants } from '../src/tacit/domain/enterprise-grants.ts'
import { enterpriseHead } from '../src/tacit/domain/enterprise-evidence.ts'
import { enterpriseObservation, pollEnterpriseGrant } from '../src/tacit/domain/enterprise-observation.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { revisionChanges } from '../src/tacit/domain/impact.ts'
import { delegationActions } from '../src/tacit/domain/delegation-actions.ts'
import type { Material } from '../src/tacit/execution/types.ts'

const scope: Scope = { project: 'BOARD', versions: ['V2'], kinds: ['purchase_order', 'receipt', 'inspection'],
  from: '2026-11-01T00:00:00Z', to: '2026-11-30T23:59:59Z' }
function fixture() {
  const stateDir = mkdtempSync(join(tmpdir(), 'tacit-enterprise-')), store = new Store(join(stateDir, 'orchestrator.sqlite'))
  const repository = new DomainRepository(store, { enqueue() {} } as never), ledger = new BudgetLedger(store)
  const sources = new SourceRegistry(() => store.settings()), controllers = new Map<ConnectorId, AbortController>()
  for (const id of connectorIds) {
    const controller = new AbortController()
    controllers.set(id, controller)
    sources.register({ kind: id, title: { zh: id, en: id }, description: { zh: id, en: id }, schema: Config, fields: [], health: [],
      enterprise: { contract: 1, entry: resolve('src/enterprise/server.ts'), lifetime: controller.signal } })
  }
  store.saveSettings({ ...store.settings(), paused: false,
    sources: Object.fromEntries(connectorIds.map(id => [id, { enabled: true, config: {} }])) })
  const policy: Policy = { version: 'enterprise-test', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true,
    revalidate: () => true, gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
    assessor: { request() {} }, executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  const runtime = { store, engine, sources, machine: { stateDir }, lifetime: new AbortController().signal,
    sessions: { relay() {} } } as unknown as Runtime
  const commands = new DomainCommands(runtime, repository, ledger, stateDir)
  const grant = (caseId: string, connector: ConnectorId, inputScope: Scope, observe = false) =>
    changeEnterpriseGrant(runtime, repository, { key: connector, caseId, connector, scope: inputScope, observe, actor: 'operator', action: 'grant' })
  const create = (caseId: string) => repository.write({ key: 'create', caseId, objectId: caseId, kind: 'case',
    expectedRevision: 0, inputSnapshot: 'new', actor: 'operator', origin: 'user', value: { title: caseId, objective: '调查板卡', scope: '合成数据' } })
  create('board'); create('other')
  grant('board', 'enterprise-oa', { ...scope, kinds: ['approval'] })
  grant('board', 'enterprise-erp', scope, true)
  grant('other', 'enterprise-erp', { ...scope, project: 'OTHER' })
  const find = (id: ConnectorId, caseId = 'board') => enterpriseGrants(repository, caseId).find(item => item.value.connector === id)!
  const delegate = (key: string, message: string) => commands.delegate({ key, message, caseId: 'board', actor: 'operator',
    expectedRevision: repository.latest('board', 'board')!.revision })
  const eventFor = (revision: DomainRevision, kind: TacitDomainEvent['kind']) => repository.event('evt-' + domainDigest([revision.id, kind]))!
  const start = async (event: TacitDomainEvent, role: 'investigator' | 'verifier') => {
    engine.receive(domainTrigger(event))
    const route = domainTools(runtime, repository, {} as never, { id: 'main' } as never, undefined, false, commands).find(tool => tool.name === 'tacit_route')!
    const result = await route.execute(route.schema.parse({ triggerId: event.id, decision: 'accept', role, title: role, reason: '核读' }), runtime.lifetime) as { ticketId: string }
    const ticket = store.tickets.get(result.ticketId)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
    const intent = store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
    const binding = { ...JSON.parse(String(intent.scope)), caseId: event.caseId, mandateId: event.mandateId, role, ticketId: ticket.id,
      assignmentId: assignment.id, sessionId, inputSnapshot: String(intent.input_snapshot) } as TaskBinding
    engine.assignmentStarted(ticket.id, assignment.id)
    repository.bind(binding)
    const tools = domainTools(runtime, repository, {} as never, { id: sessionId } as never, ticket)
    const run = (name: string, input: unknown) => {
      const tool = tools.find(tool => tool.name === name)!
      return tool.execute(tool.schema.parse(input), runtime.lifetime)
    }
    return { binding, tools, run }
  }
  const set = (enabled: boolean, scenario = 'baseline') => {
    const current = store.settings()
    store.saveSettings({ ...current, sources: { ...current.sources, 'enterprise-erp': { enabled, config: { scenario } } } })
  }
  const poll = async () => pollEnterpriseGrant(runtime, repository, 'board', find('enterprise-erp').value.rootId, runtime.lifetime)
  const close = () => { controllers.forEach(controller => controller.abort()); store.close(); rmSync(stateDir, { recursive: true, force: true }) }
  return { store, repository, runtime, find, delegate, eventFor, start, set, poll, close }
}

test('enterprise MCP investigation follows read relations, requires independent receipts, then targets late QC evidence', async () => {
  const f = fixture()
  try {
    const oa = f.find('enterprise-oa').value.rootId, erp = f.find('enterprise-erp').value, rootId = erp.rootId
    const question = f.eventFor(f.delegate('question', 'V2 板卡能进入试产了吗？'), 'delegation.submitted')
    expect(delegationActions(f.repository, question.id, f.runtime).nextActions[0]?.tool).toBe('tacit_route')
    const investigator = await f.start(question, 'investigator')
    expect(await investigator.run('tacit_enterprise_sources', {})).toHaveLength(2)
    await expect(investigator.run('tacit_enterprise_search', { rootId: f.find('enterprise-erp', 'other').value.rootId, kind: 'purchase_order' })).rejects.toThrow('授权')
    await expect(investigator.run('tacit_enterprise_record', { ref: 'made-up' })).rejects.toThrow('搜索')
    const search = async (id: string, kind: string, query?: string) =>
      investigator.run('tacit_enterprise_search', { rootId: id, kind, query }) as Promise<{ items: { id: string; ref: string }[] }>
    const save = async (ref: string) => investigator.run('tacit_enterprise_record', { ref }) as Promise<{ state: string; materialId: string; attachmentStatus: string }>
    const follow = (sourceId: string, kind: string, id: string) => investigator.run('tacit_enterprise_follow', { sourceId, rootId, kind, id }) as Promise<{ state: string; materialId: string }>
    expect((await search(rootId, 'inspection')).items.map(item => item.id)).toEqual(['QC-PRIVATE'])
    const privateAttachment = await save((await search(rootId, 'inspection', 'QC-PRIVATE')).items[0]!.ref)
    expect(privateAttachment).toMatchObject({ state: 'saved', attachmentStatus: 'permission_required' })
    const approval = await save((await search(oa, 'approval')).items[0]!.ref)
    await expect(follow(approval.materialId, 'purchase_order', 'PO-V2-17')).rejects.toThrow('核读')
    const read = (sourceId: string, regionId: string) => investigator.run('tacit_read', { sourceId, regionId }) as Promise<{ text: string }>
    await read(approval.materialId, 'relation-0')
    const purchase = await follow(approval.materialId, 'purchase_order', 'PO-V2-17')
    await read(purchase.materialId, 'relation-0')
    const receipt = await follow(purchase.materialId, 'receipt', 'GR-V2-17')
    await read(receipt.materialId, 'relation-0')
    expect(await follow(receipt.materialId, 'inspection', 'QC-V2-17')).toEqual({ state: 'not_found' })
    const field = await read(approval.materialId, 'field-1')
    const citation = { sourceId: approval.materialId, regionId: 'field-1', quote: field.text }
    const proposal = { key: 'v2-proposal', objectId: 'candidate-enterprise-v2', expectedRevision: 0,
      output: { matters: [{ key: 'pilot', title: '试产条件', understanding: '条件通过，V2 对应批次质检放行尚缺', state: 'open', citations: [citation] }],
        knowledge: [], artifacts: [], questions: [], limitations: ['当前未获得 V2 质检单'] } }
    const candidate = await investigator.run('tacit_propose', proposal) as DomainRevision
    const verifier = await f.start(f.eventFor(candidate, 'candidate.submitted'), 'verifier')
    expect(verifier.tools.some(tool => tool.name.startsWith('tacit_enterprise'))).toBe(false)
    const verify = { key: 'verify', candidateRevisionId: candidate.id, verdict: 'supported', reason: '记录支持条件与有界判断', citations: [citation],
      checks: [{ group: 'matters', key: 'pilot', verdict: 'supported', reasoning: '审批记录列明条件', citations: [citation] }] }
    await expect(verifier.run('tacit_verify', verify)).rejects.toThrow('tacit_read')
    await verifier.run('tacit_read', { sourceId: approval.materialId, regionId: 'field-1' })
    expect(await verifier.run('tacit_verify', verify)).toMatchObject({ kind: 'verification' })
    await f.poll()
    const first = enterpriseObservation(f.repository, 'board', rootId)
    expect(first).toMatchObject({ cursor: 5, pending: 0, state: 'online' })
    f.set(false, 'quality_arrived')
    await f.poll()
    expect(enterpriseObservation(f.repository, 'board', rootId)).toEqual(first)
    f.set(true, 'quality_arrived')
    f.store.saveSettings({ ...f.store.settings(), paused: true })
    await f.poll()
    const status = () => enterpriseObservation(f.repository, 'board', rootId)
    expect(status()).toMatchObject({ cursor: 8, pending: 2, received: first.received + 2 })
    expect(enterpriseHead(f.repository, 'board', erp, { kind: 'inspection', id: 'QC-V2-17' })).toBeUndefined()
    f.store.saveSettings({ ...f.store.settings(), paused: false })
    await f.poll()
    expect(status()).toMatchObject({ cursor: 8, pending: 0, received: first.received + 2 })
    const qc = enterpriseHead(f.repository, 'board', erp, { kind: 'inspection', id: 'QC-V2-17' })!
    expect((qc.value as Material).enterprise?.record?.revision).toBe(2)
    expect(JSON.parse(readFileSync((qc.value as Material).blob, 'utf8')).id).toBe('QC-V2-17')
    expect(revisionChanges(f.repository, 'board', candidate.id).some(change => change.causeId === qc.id)).toBe(true)
    const requests = f.repository.revisions('board', 'artifact').filter(revision => revision.objectId.startsWith('enterprise-recheck-'))
    expect(requests).toHaveLength(1)
    const recheck = f.eventFor(requests[0]!, 'investigation.requested')
    const worker = await f.start(recheck, 'investigator')
    expect(worker.binding.revalidationRevisionId).toBe(candidate.id)
    const quality = await worker.run('tacit_read', { sourceId: qc.objectId, regionId: 'field-2' }) as { text: string }
    expect(quality.text).toContain('放行')
    await worker.run('tacit_read', { sourceId: approval.materialId, regionId: 'field-1' })
    const revisedInput = { ...proposal, key: 'v2-after-quality', expectedRevision: candidate.revision }
    await expect(worker.run('tacit_propose', revisedInput)).rejects.toThrow('触发复核的企业单据')
    const qualityCitation = { sourceId: qc.objectId, regionId: 'field-2', quote: quality.text }
    const revised = await worker.run('tacit_propose', { ...revisedInput, output: { ...proposal.output,
      matters: [{ ...proposal.output.matters[0], understanding: 'V2 已获得对应批次质检放行', citations: [citation, qualityCitation] }],
      limitations: ['适用本次合成板卡批次'] } }) as DomainRevision
    expect(revised.revision).toBe(candidate.revision + 1)
    const secondVerifier = await f.start(f.eventFor(revised, 'candidate.submitted'), 'verifier')
    await secondVerifier.run('tacit_read', { sourceId: approval.materialId, regionId: 'field-1' })
    const revisedVerification = { ...verify, key: 'verify-after-quality', candidateRevisionId: revised.id, citations: [citation, qualityCitation],
      checks: [{ ...verify.checks[0], citations: [citation, qualityCitation] }] }
    await expect(secondVerifier.run('tacit_verify', revisedVerification)).rejects.toThrow('tacit_read')
    await secondVerifier.run('tacit_read', { sourceId: qc.objectId, regionId: 'field-2' })
    expect(await secondVerifier.run('tacit_verify', revisedVerification)).toMatchObject({ kind: 'verification' })
    await f.poll()
    expect(f.repository.revisions('board', 'artifact').filter(revision => revision.objectId.startsWith('enterprise-recheck-'))).toHaveLength(1)
  } finally { f.close() }
}, 30_000)

test('in-flight revocation fences saved evidence and existing read access', async () => {
  const f = fixture()
  try {
    const selected = f.find('enterprise-erp'), rootId = selected.value.rootId
    const worker = await f.start(f.eventFor(f.delegate('delay', 'V2 板卡为什么延期？'), 'delegation.submitted'), 'investigator')
    const search = await worker.run('tacit_enterprise_search', { rootId, kind: 'receipt' }) as { items: { ref: string }[] }
    const saved = await worker.run('tacit_enterprise_record', { ref: search.items[0]!.ref }) as { materialId: string }
    expect(await worker.run('tacit_read', { sourceId: saved.materialId, regionId: 'field-2' })).toMatchObject({ text: expect.stringContaining('发运晚了三天') })
    const inFlight = worker.run('tacit_enterprise_search', { rootId, kind: 'purchase_order' })
    changeEnterpriseGrant(f.runtime, f.repository, { action: 'revoke', caseId: 'board', rootId, expectedRevision: selected.revision.revision,
      actor: 'operator', key: 'revoke' })
    await expect(inFlight).rejects.toThrow('授权已变化')
    await expect(worker.run('tacit_read', { sourceId: saved.materialId, regionId: 'field-2' })).rejects.toThrow('authorized')
    await expect(worker.run('tacit_enterprise_record', { ref: search.items[0]!.ref })).rejects.toThrow('授权')
    expect(await callEnterprise(f.runtime, 'enterprise-erp', 'records_read',
      { scope, kind: 'purchase_order', id: 'PO-OTHER' }, f.runtime.lifetime)).toEqual({ state: 'permission_required' })
  } finally { f.close() }
}, 20_000)

test('installed protocol tools page bounded search results without skipping records', async () => {
  const f = fixture()
  try {
    const paged = { ...scope, project: 'PAGING' }
    const args = { scope: paged, kind: 'purchase_order' }
    const page = async (cursor: number) => SearchResult.parse(await callEnterprise(f.runtime, 'enterprise-erp', 'records_search',
      { ...args, cursor }, f.runtime.lifetime))
    const first = await page(0), second = await page(first.nextCursor!)
    expect(first).toMatchObject({ state: 'ok', nextCursor: 25 })
    expect(first.items).toHaveLength(25)
    expect(second).toMatchObject({ state: 'ok', nextCursor: null })
    expect(second.items.map(item => item.id)).toEqual(['PO-PAGE-26', 'PO-PAGE-27'])
  } finally { f.close() }
})
