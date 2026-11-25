import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { Engine, type Policy, type Trigger } from '../src/core/index.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { domainTrigger, installDomainIngest, tacitSource } from '../src/tacit/domain/source.ts'
import { inspectLegacy, importLegacy } from '../src/tacit/domain/migration.ts'
import { TacitStore } from '../src/tacit/store.ts'
import { baseline } from '../scripts/tacit-baseline.ts'
import { LegacyHistory } from '../src/tacit/domain/history.ts'
import { validateChecks } from '../src/tacit/domain/publication.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-refactor-')), path = join(root, 'orchestrator.sqlite')
  const store = new Store(path), effects = new Effects(store, new HealthBoard()), repository = new DomainRepository(store, effects)
  repository.authorize({ id: 'mandate', caseId: 'case', objective: '恢复生产业务上下文，未知信息形成追问',
    sourceIds: ['source'], operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'local-user', active: true })
  const command = { key: 'cmd', caseId: 'case', objectId: 'matter', kind: 'candidate' as const, expectedRevision: 0,
    inputSnapshot: 'snapshot', actor: 'worker', origin: 'agent' as const, value: { statement: 'candidate only' },
    event: { kind: 'candidate.submitted' as const, mandateId: 'mandate', source: 'agent' as const, actor: 'worker', summary: '待核验候选' } }
  return { root, path, store, effects, repository, command, close: async () => { await effects.drain(); store.close(); rmSync(root, { recursive: true, force: true }) } }
}

test('domain CAS, command idempotency and immutable events commit together; no-op does not self-activate', async () => {
  const f = fixture()
  try {
    const first = f.repository.write(f.command)
    assert.deepEqual(f.repository.write(f.command), first)
    assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM effect').get()!.n, 1)
    assert.throws(() => f.repository.write({ ...f.command, value: 'changed' }), /Idempotency/)
    assert.throws(() => f.repository.write({ ...f.command, key: 'other', expectedRevision: 0 }), /Revision conflict/)
    assert.deepEqual(f.repository.write({ ...f.command, key: 'no-op', expectedRevision: 1 }), first)
    assert.equal(f.repository.revisions('case').length, 1)
    assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n, 1)
    assert.throws(() => f.repository.write({ ...f.command, key: 'bad-event', objectId: 'bad', event: { ...f.command.event, mandateId: 'unknown' } }), /authorization/)
    assert.equal(f.repository.latest('case', 'bad'), undefined)
    assert.throws(() => f.store.atomic(() => { f.repository.write({ ...f.command, key: 'crash', objectId: 'crash' }); throw new Error('crash') }), /crash/)
    assert.equal(f.repository.latest('case', 'crash'), undefined)
    assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM effect').get()!.n, 1)
  } finally { await f.close() }
})

test('durable source effect survives reopen and duplicate intake is deduplicated by the real Engine', async () => {
  const f = fixture()
  try {
    f.repository.write(f.command)
    await f.effects.drain(); f.store.close()
    const store = new Store(f.path), effects = new Effects(store, new HealthBoard()), repository = new DomainRepository(store, effects)
    const source = tacitSource(repository), received: Trigger[] = []
    const policy: Policy = { version: 'test', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
      gate: () => ({ admissible: true, strength: 'inferred', basis: { via: 'bot', observation: { mode: 'auto' } } }) }
    const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: input => source.scope!({ meta: input.meta }, {}) },
      assessor: { request() {} }, executor: { start() {}, deliver() {}, stop() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
    let crash = true
    installDomainIngest(effects, repository, trigger => {
      received.push(trigger); engine.receive(trigger)
      if (crash) { crash = false; throw new Error('Crash after Engine commit before receipt') }
    }, () => false)
    effects.start(); await effects.idle()
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM trigger').get()!.n, 1)
    assert.equal(effects.pending('source_ingest'), true)
    store.db.prepare("UPDATE effect SET due=0 WHERE kind='source_ingest'").run()
    effects.kick(); await effects.idle()
    assert.equal(received.length, 2)
    assert.equal(store.db.prepare('SELECT COUNT(*) n FROM trigger').get()!.n, 1)
    assert.equal(effects.pending('source_ingest'), false)
    assert.equal(received[0]!.human, false)
    assert.equal(received[0]!.addressed, undefined)
    assert.equal(received[0]!.actor.id, 'tacit-system')
    const forged = { ...received[0]!.meta, objectId: 'different' }
    assert.equal(source.scope!({ meta: forged }, {}).listened, false)
    repository.revoke('mandate')
    assert.equal(source.scope!({ meta: received[0]!.meta }, {}).listened, false)
    await effects.drain(); store.close()
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('different case and matter identities do not collapse, and only user investigation commands are addressed', async () => {
  const f = fixture()
  try {
    f.repository.write(f.command)
    const event = JSON.parse(String(f.store.db.prepare('SELECT value FROM tacit_domain_event').get()!.value))
    assert.notDeepEqual(domainTrigger(event).threads, domainTrigger({ ...event, caseId: 'other-case' }).threads)
    assert.notDeepEqual(domainTrigger(event).threads, domainTrigger({ ...event, objectId: 'other-matter' }).threads)
    assert.equal(domainTrigger({ ...event, source: 'user' }).human, false)
    assert.equal(domainTrigger({ ...event, kind: 'investigation.requested', source: 'user' }).human, true)
  } finally { await f.close() }
})

test('legacy migration uses read-only sources, reconciles every table and rolls back collisions', async () => {
  const f = fixture()
  try {
    const path = join(f.root, 'legacy.sqlite'), old = new TacitStore(path)
    const saved = old.save('pilot', { key: 'save', action: 'save', caseId: '', expectedRevision: 0,
      actor: 'expert', note: 'manual', title: '集成电路生产', objective: '还原流程', scope: '生产' })
    old.save('pilot', { key: 'result', action: 'result', caseId: saved.caseId, expectedRevision: 1,
      actor: 'expert', note: 'manual', content: '人工整理，不能改成模型生成', limitations: '待核验' })
    old.close()
    const inventory = inspectLegacy(path, 'pilot-frozen-v1')
    assert.equal(inventory.tables.length, 5)
    assert.equal(importLegacy(f.repository, inventory).inserted, inventory.rows.length)
    assert.equal(importLegacy(f.repository, inventory).inserted, 0)
    const result = f.store.db.prepare("SELECT value FROM tacit_legacy_record WHERE table_name='tacit_result'").get()!
    assert.equal(JSON.parse(JSON.parse(String(result.value)).value).origin, 'manual_entry')
    const history = new LegacyHistory(f.repository, inventory.databaseId)
    assert.equal(history.workCase('pilot', saved.caseId)?.title, '集成电路生产')
    assert.equal(history.results('pilot', saved.caseId)[0]?.origin, 'manual_entry')
    assert.equal(history.events('pilot', saved.caseId).length, 2)
    assert.throws(() => importLegacy(f.repository, { ...inventory, rows: inventory.rows.map((row, i) => i === 0 ? { ...row, digest: 'wrong' } : row) }), /digest mismatch/)
    assert.equal(importLegacy(f.repository, inspectLegacy(path, 'pilot-frozen-v1')).inserted, 0)
    const destination = join(f.root, 'backups')
    // Backup source is a child directory, distinct from its destination.
    const { mkdirSync, copyFileSync } = await import('node:fs')
    mkdirSync(join(f.root, 'old')); copyFileSync(path, join(f.root, 'old', 'tacit.sqlite'))
    const manifest = await baseline(join(f.root, 'old'), destination)
    assert.equal(manifest.databases.length, 1)
    assert.equal(existsSync(join(destination, 'manifest.json')), true)
    assert.deepEqual(inspectLegacy(join(destination, 'tacit.sqlite'), 'pilot-frozen-v1').tables, inventory.tables)
    const { restoreBaseline } = await import('../scripts/tacit-restore.ts')
    const restored = join(f.root, 'restored')
    assert.equal(restoreBaseline(destination, restored).restored, true)
    assert.deepEqual(inspectLegacy(join(restored, 'tacit.sqlite'), 'pilot-frozen-v1').tables, inventory.tables)
    assert.throws(() => restoreBaseline(destination, restored), /new destination/)
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(destination, 'tacit.sqlite'), 'corrupted backup')
    assert.throws(() => restoreBaseline(destination, join(f.root, 'corrupt-restore')), /digest mismatch/)
    assert.equal(existsSync(join(f.root, 'corrupt-restore')), false)
  } finally { await f.close() }
})

test('publication requires complete item verification and never treats an unverified item as supported', () => {
  const output = { matters: [{ key: 'feeding', title: '投料', understanding: '依工艺单投料', state: 'open' as const,
    citations: [{ sourceId: 'source', regionId: 'r', quote: '工艺单' }] }], knowledge: [], artifacts: [], questions: [], limitations: ['候选'] }
  assert.throws(() => validateChecks(output, 'supported', []), /every publishable item/)
  assert.throws(() => validateChecks(output, 'supported', [{ group: 'matters', key: 'feeding', verdict: 'insufficient', reasoning: '未独立核读', citations: [] }]), /every publishable item/)
  assert.throws(() => validateChecks(output, 'contradicted', []), /identified item/)
  const check = { group: 'matters' as const, key: 'feeding', verdict: 'supported' as const, reasoning: '独立核读工艺依据', citations: output.matters[0]!.citations }
  assert.deepEqual(validateChecks(output, 'supported', [check]), [check])
  assert.throws(() => validateChecks(output, 'supported', [check, check]), /duplicated/)
})

test('native migration preserves pasted originals and result provenance, repeat imports add no revisions, collisions roll back', async () => {
  const f = fixture()
  const { materializeLegacy } = await import('../src/tacit/domain/materialize.ts')
  const { DomainWorkspace } = await import('../src/tacit/domain/workspace.ts')
  const { BudgetLedger } = await import('../src/tacit/domain/budget.ts')
  const { readFileSync } = await import('node:fs')
  try {
    const path = join(f.root, 'native-legacy.sqlite'), old = new TacitStore(path)
    const saved = old.save('pilot', { key: 'save-native', action: 'save', caseId: '', expectedRevision: 0,
      actor: 'expert', note: 'manual', title: '生产', objective: '恢复流程', scope: '工艺' })
    old.save('pilot', { key: 'source-native', action: 'source', caseId: saved.caseId, expectedRevision: 1,
      actor: 'expert', note: '原文', title: '原始记录', text: '投料需工艺单。' })
    old.save('pilot', { key: 'result-native', action: 'result', caseId: saved.caseId, expectedRevision: 1,
      actor: 'expert', note: 'manual', content: '人工整理成果', limitations: '待核验' })
    old.close()
    const inventory = inspectLegacy(path, 'native-snapshot')
    const options = { namespace: 'pilot', blobs: f.root, destination: join(f.root, 'native-blobs') }
    materializeLegacy(f.repository, inventory, options)
    const alias = f.store.db.prepare("SELECT native_id FROM tacit_legacy_alias WHERE kind='case'").get()!
    const caseId = String(alias.native_id), revisions = f.repository.revisions(caseId)
    const source = revisions.find(r => r.kind === 'material')!.value as { blob: string }
    assert.equal(readFileSync(source.blob, 'utf8'), '投料需工艺单。')
    const workspace = new DomainWorkspace({ store: f.store } as any, f.repository, new BudgetLedger(f.store))
    assert.equal(workspace.results('local', caseId)[0]!.origin, 'manual_entry')
    assert.equal(workspace.results('local', caseId)[0]!.content, '人工整理成果')
    const repeated = materializeLegacy(f.repository, inventory, options)
    assert.equal('inserted' in repeated && repeated.inserted, 0)
    assert.equal(f.repository.revisions(caseId).length, revisions.length)
    assert.throws(() => materializeLegacy(f.repository, { ...inventory, databaseId: 'different-origin' }, options), /namespace alias collision/)
    assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_legacy_record WHERE database_id='different-origin'").get()!.n, 0)
  } finally { await f.close() }
})

test('release gate refuses offline-only evidence; read-only recovery preserves revisions and forbids execution writes', async () => {
  const f = fixture()
  const { BudgetLedger } = await import('../src/tacit/domain/budget.ts')
  const { inspectRelease, recoveryMode } = await import('../scripts/tacit-release.ts')
  try {
    new BudgetLedger(f.store)
    const candidate = f.repository.write(f.command)
    const gate = inspectRelease(f.root)
    assert.equal(gate.passed, false)
    assert(gate.problems.includes('No successful real xAI Responses call'))
    assert.throws(() => recoveryMode(f.root, false, 'operator', '试图绕过真实验收'), /Release refused/)
    recoveryMode(f.root, true, 'operator', '故障演练：停止执行并保留新增数据')
    assert.equal(f.repository.readOnly(), true)
    assert.equal(f.repository.revision(candidate.id)?.digest, candidate.digest)
    assert.throws(() => f.repository.write({ ...f.command, key: 'forbidden', objectId: 'other' }), /read-only/)
    assert.equal(f.repository.latest('case', 'other'), undefined)
  } finally { await f.close() }
})

test('actual domain tools require complete page reads, deduplicate semantic proposals and isolate verifier receipts', async () => {
  const f = fixture()
  const { domainTools, materialSnapshot } = await import('../src/tacit/domain/tools.ts')
  const { publication } = await import('../src/tacit/domain/publication.ts')
  const { workerSessionId } = await import('../src/executor/dsh.ts')
  try {
    f.repository.write({ key: 'long-source', caseId: 'case', objectId: 'source', kind: 'material', expectedRevision: 0,
      inputSnapshot: 'hash', actor: 'human', origin: 'user', value: { id: 'source', hash: 'hash', kind: 'txt', title: '原文', paths: [], parents: [],
        importedAt: new Date().toISOString(), blob: '', coverage: 'complete', warnings: [], links: [], images: [], attachments: [],
        regions: [{ id: 'long', locator: 'paragraph:1', text: '投料需工艺单。' + '原始记录'.repeat(2400) }] } })
    f.repository.write({ key: 'start', caseId: 'case', objectId: 'case', kind: 'case', expectedRevision: 0,
      inputSnapshot: 'snapshot', actor: 'human', origin: 'user', value: {},
      event: { kind: 'investigation.requested', mandateId: 'mandate', source: 'user', actor: 'human', summary: '调查原文' } })
    const policy: Policy = { version: 'tools-test', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
      gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
    const engine = new Engine({ repo: f.store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
      assessor: { request() {} }, executor: { start() {}, deliver() {}, stop() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
    const snapshot = materialSnapshot(f.repository, 'case', ['source'])
    const worker = (event: any, role: 'investigator' | 'verifier') => {
      engine.receive(domainTrigger(event))
      const decision = engine.decide(event.id, { kind: 'accept', title: role, scope: '核读原文', reason: '工具边界测试', name: role })
      const ticket = f.store.tickets.get(decision.ticketId!)!, assignment = ticket.assignments.at(-1)!, sessionId = workerSessionId(ticket.id)
      engine.assignmentStarted(ticket.id, assignment.id)
      f.repository.bind({ ticketId: ticket.id, assignmentId: assignment.id, sessionId, caseId: 'case', mandateId: 'mandate',
        matterId: 'matter', role, inputSnapshot: snapshot, sourceIds: ['source'] })
      const tools = domainTools({ store: f.store, engine } as any, f.repository, {} as any, { id: sessionId } as any, f.store.tickets.get(ticket.id)!)
      return async (name: string, input: unknown) => { const tool = tools.find(tool => tool.name === name)!; return tool.execute(tool.schema.parse(input), new AbortController().signal) }
    }
    const event = JSON.parse(String(f.store.db.prepare('SELECT value FROM tacit_domain_event').get()!.value))
    const investigate = worker(event, 'investigator')
    await assert.rejects(investigate('tacit_report', { state: 'ready', summary: '空完成' }), /Submit the assigned/)
    await investigate('tacit_read', { sourceId: 'source', regionId: 'long' })
    const citation = { sourceId: 'source', regionId: 'long', quote: '投料需工艺单。' }
    const output = { matters: [{ key: 'feeding', title: '投料', understanding: '按工艺单投料', state: 'open', citations: [citation] }],
      knowledge: [], artifacts: [], questions: [], limitations: ['只核读固定文字'] }
    const proposal = { key: 'proposal-1', objectId: 'result', expectedRevision: 0, output }
    await assert.rejects(investigate('tacit_propose', proposal), /every page/)
    await investigate('tacit_read', { sourceId: 'source', regionId: 'long', offset: 8000 })
    const candidate = await investigate('tacit_propose', proposal) as any
    const count = f.repository.revisions('case').length
    const duplicate = await investigate('tacit_propose', { ...proposal, key: 'another-key', expectedRevision: 1 }) as any
    assert.equal(duplicate.id, candidate.id); assert.equal(f.repository.revisions('case').length, count)
    const candidateEvent = JSON.parse(String(f.store.db.prepare("SELECT value FROM tacit_domain_event WHERE json_extract(value,'$.kind')='candidate.submitted'").get()!.value))
    const verify = worker(candidateEvent, 'verifier')
    const verification = { key: 'check', candidateRevisionId: candidate.id, verdict: 'supported', reason: '核读原件支持', citations: [citation],
      checks: [{ group: 'matters', key: 'feeding', verdict: 'supported', reasoning: '原文直接说明', citations: [citation] }] }
    await assert.rejects(verify('tacit_verify', verification), /every page/)
    await verify('tacit_read', { sourceId: 'source', regionId: 'long' })
    await assert.rejects(verify('tacit_verify', verification), /every page/)
    await verify('tacit_read', { sourceId: 'source', regionId: 'long', offset: 8000 })
    await verify('tacit_verify', verification)
    assert.equal(publication(f.repository, 'case', candidate.id, snapshot).expertConfirmation, false)
  } finally { await f.close() }
})
