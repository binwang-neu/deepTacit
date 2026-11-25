import { test, expect } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { DomainWorkspace } from '../src/tacit/domain/workspace.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'

test('existing forms submit idempotent shared-domain commands and material replay does not launch more investigations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tacit-workspace-')), state = join(root, 'state'), input = join(root, 'materials')
  mkdirSync(state); mkdirSync(input); writeFileSync(join(input, 'production.txt'), '投料需按工艺单 https://example.com/sop')
  const store = new Store(join(state, 'orchestrator.sqlite')), effects = new Effects(store, new HealthBoard())
  const repository = new DomainRepository(store, effects), ledger = new BudgetLedger(store)
  const runtime = { store, machine: { stateDir: state }, lifetime: new AbortController().signal } as Runtime
  const workspace = new DomainWorkspace(runtime, repository, ledger), commands = new DomainCommands(runtime, repository, ledger, input)
  try {
    const command = { key: 'create', action: 'save', caseId: '', expectedRevision: 0, title: '生产', objective: '恢复生产流程', scope: '集成电路', actor: 'human', note: '创建业务' }
    const first = workspace.save('local', command)
    expect(workspace.save('local', command)).toEqual(first)
    const source = workspace.save('local', { key: 'paste', action: 'source', caseId: first.caseId, expectedRevision: 1, title: '工作记录', text: '投料需工艺单', actor: 'human', note: '保存原文' })
    const analyze = { key: 'analyze', action: 'analyze', caseId: first.caseId, expectedRevision: 1, sourceIds: [source.objectId], mode: 'deepseek', actor: 'human', note: '调用模型调查' }
    expect(workspace.save('local', analyze).revision).toBe(2)
    expect(workspace.save('local', analyze).revision).toBe(2)
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(1)
    const update = { key: 'files', caseId: first.caseId, expectedRevision: 2, directory: '.', actor: 'human' }
    const updated = await commands.updateMaterials(update, runtime.lifetime)
    expect(updated.revision).toBe(3)
    const event = JSON.parse(String(store.db.prepare('SELECT value FROM tacit_domain_event ORDER BY rowid DESC LIMIT 1').get()!.value))
    expect(event).toMatchObject({ kind: 'material.changed', source: 'material' })
    const unchanged = await commands.updateMaterials({ ...update, key: 'same-content', expectedRevision: 3 }, runtime.lifetime)
    expect(unchanged).toMatchObject({ unchanged: true, revision: 3 })
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(2)
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_budget').get()!.n).toBe(1)
    expect(workspace.cases('local')).toHaveLength(1)
    const material = repository.revisions(first.caseId).filter(r => r.kind === 'material').map(r => r.value as any).find(source => source.links?.length)!
    const cacheId = domainDigest([first.caseId, material.id, material.hash, 'https://example.com/sop'])
    store.db.prepare('INSERT INTO tacit_link_access VALUES(?,?,?)').run(cacheId, first.caseId, JSON.stringify({ state: 'unknown', url: 'https://example.com/sop' }))
    const refresh = { key: 'refresh', caseId: first.caseId, sourceId: material.id, url: 'https://example.com/sop', expectedRevision: 3,
      actor: 'human', reason: '已处理链接访问条件，允许另一次读取' }
    const refreshed = commands.refreshLink(refresh)
    expect(refreshed.revision).toBe(4)
    expect(commands.refreshLink(refresh)).toEqual(refreshed)
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_link_attempt').get()!.n).toBe(1)
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_link_access').get()!.n).toBe(0)
  } finally { await effects.drain(); store.close(); rmSync(root, { recursive: true, force: true }) }
})

test('source-scoped snapshots ignore unrelated inputs, replacement stales evidence, and invalidation blocks expert confirmation', async () => {
  const { materialSnapshot } = await import('../src/tacit/domain/tools.ts')
  const root = mkdtempSync(join(tmpdir(), 'tacit-scopes-')), state = join(root, 'state'), input = join(root, 'materials')
  mkdirSync(state); mkdirSync(input); writeFileSync(join(input, 'production.txt'), '投料需按工艺单')
  const store = new Store(join(state, 'orchestrator.sqlite')), effects = new Effects(store, new HealthBoard())
  const repository = new DomainRepository(store, effects), ledger = new BudgetLedger(store)
  const runtime = { store, machine: { stateDir: state }, lifetime: new AbortController().signal } as Runtime
  const commands = new DomainCommands(runtime, repository, ledger, input)
  try {
    await commands.investigate({ key: 'start', caseId: 'case', expectedRevision: 0, directory: '.', actor: 'human', title: '生产', objective: '恢复流程', scope: '' }, runtime.lifetime)
    const source = repository.revisions('case').find(r => r.kind === 'material')!
    const snapshot = materialSnapshot(repository, 'case', [source.objectId])
    const candidate = repository.write({ key: 'proposal', caseId: 'case', objectId: 'candidate', kind: 'candidate', expectedRevision: 0,
      actor: 'worker', origin: 'agent', inputSnapshot: snapshot, value: { inputSourceIds: [source.objectId], evidence: [{ sourceId: source.objectId }] } })
    writeFileSync(join(input, 'unrelated.txt'), '销售请独立处理')
    await commands.updateMaterials({ key: 'unrelated', caseId: 'case', expectedRevision: 1, directory: '.', actor: 'human' }, runtime.lifetime)
    expect(materialSnapshot(repository, 'case', [source.objectId])).toBe(snapshot)
    const review = { key: 'review', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
      actor: 'expert', decision: 'confirm', reason: '核对固定原文' }
    store.db.prepare('INSERT INTO tacit_invalidation VALUES(?,?,?)').run(candidate.id, 'counterevidence', '{}')
    expect(() => commands.review(review)).toThrow(/反证/)
    writeFileSync(join(input, 'production.txt'), '投料前需质量复核')
    await commands.updateMaterials({ key: 'replacement', caseId: 'case', expectedRevision: 2, directory: '.', actor: 'human' }, runtime.lifetime)
    expect(materialSnapshot(repository, 'case', [source.objectId])).not.toBe(snapshot)
    expect(() => commands.review(review)).toThrow(/来源已更新/)
    store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(() => commands.review({ ...review, decision: 'reject' })).toThrow(/read-only/)
    expect(repository.revisions('case').filter(r => r.kind === 'review')).toHaveLength(0)
  } finally { await effects.drain(); store.close(); rmSync(root, { recursive: true, force: true }) }
})
