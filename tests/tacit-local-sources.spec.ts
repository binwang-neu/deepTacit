import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, renameSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository, domainDigest } from '../src/tacit/domain/repository.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { resolveLocalSource, revalidateLocalSource, caseLocalDirectories } from '../src/tacit/domain/local-sources.ts'
import { advanceDelegation, delegationOverview } from '../src/tacit/domain/delegation.ts'
import { delegationActions } from '../src/tacit/domain/delegation-actions.ts'
import { materialDirectory } from '../src/tacit/ingest/index.ts'

let root: string, inputRoot: string, external: string, store: Store, repo: DomainRepository, commands: DomainCommands, ledger: BudgetLedger, runtime: Runtime, caseId: string
const signal = () => new AbortController().signal
const eventFor = (revision: {id: string}) => 'evt-' + domainDigest([revision.id, 'delegation.submitted'])
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tacit-local-sources-')); inputRoot = join(root, 'default'); external = join(root, 'AI+chips')
  mkdirSync(inputRoot); mkdirSync(external); writeFileSync(join(external, 'requirements.txt'), '合成需求：必须形成方案。')
  store = new Store(join(root, 'state.sqlite')); repo = new DomainRepository(store, { enqueue: vi.fn() }); ledger = new BudgetLedger(store)
  runtime = { store, machine: { stateDir: root, inputRoot }, lifetime: signal() } as Runtime
  commands = new DomainCommands(runtime, repo, ledger, inputRoot)
  caseId = commands.delegate({ key: 'user-goal', actor: 'human', expectedRevision: 0, message: '理解材料并形成实施方案', source: external }).caseId
})
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }) })
const importArgs = (directory = external, overrides = {}) => ({ key: 'import', caseId, title: '合成目录调查', objective: '只验证目录授权', scope: '合成测试', actor: 'human', expectedRevision: repo.latest(caseId, caseId)!.revision, directory, ...overrides })

test('existing explicit user delegation grants exactly its external source and the normal Agent import obtains real parsed text and immutable originals', async () => {
  expect(() => materialDirectory(inputRoot, external)).toThrow('超出')
  const original = repo.revisions(caseId).map(r => r.id), message = repo.revisions(caseId).find(r => r.kind === 'delegation_message')!
  const result = await advanceDelegation(commands, repo, { eventId: eventFor(message), action: 'investigate', source: external, message: '继续读取原授权文件' }, signal())
  const material = repo.revisions(caseId).find(r => r.kind === 'material')!
  expect((material.value as {regions: {text: string}[]}).regions.some(r => r.text.includes('合成需求'))).toBe(true)
  const grant = repo.revisions(caseId).find(r => r.objectId.startsWith('local-source-grant-'))!
  expect(grant.origin).toBe('user'); expect(grant.value).toMatchObject({ canonicalPath: realpathSync(external), readOnly: true, authorization: { kind: 'delegation', revisionId: original[0] } })
  expect(repo.revisions(caseId).slice(0, original.length).map(r => r.id)).toEqual(original)
  expect(ledger.calls(caseId)).toHaveLength(0); expect(result).toBeDefined()
  expect(() => materialDirectory(inputRoot, external)).toThrow('超出') // The global fence did not change.
})

test('the native coordinator sees current eligibility after a historical refusal without a preflight minting consent or pretending to read', () => {
  const message = repo.revisions(caseId).find(r => r.kind === 'delegation_message')!
  const before = repo.revisions(caseId).map(r => r.id)
  const result = delegationOverview(repo, eventFor(message))
  expect(delegationActions(repo, eventFor(message)).localSources).toEqual(result.localSources)
  expect(result.localSources).toEqual([expect.objectContaining({ source: external, state: 'eligible', readOnly: true, modelRead: false })])
  const status = result.localSources[0]!
  expect('nextAction' in status && status.nextAction).toContain('existing investigate action')
  expect(repo.revisions(caseId).map(r => r.id)).toEqual(before)
  rmSync(external, { recursive: true })
  expect(delegationOverview(repo, eventFor(message)).localSources).toEqual([expect.objectContaining({ state: 'unavailable', reason: expect.stringContaining('不存在') })])
})

test('material text, arbitrary Agent paths and another case cannot borrow the directory consent', async () => {
  const grant = resolveLocalSource(repo, caseId, external)!
  const other = commands.delegate({ key: 'other', actor: 'human', expectedRevision: 0, message: '与该目录无关的另案' }).caseId
  expect(resolveLocalSource(repo, other, external)).toBeUndefined()
  const sibling = join(root, 'sibling'); mkdirSync(sibling); writeFileSync(join(sibling, 'private.txt'), '不在本案来源内')
  expect(resolveLocalSource(repo, caseId, sibling)).toBeUndefined()
  await expect(commands.investigate(importArgs(sibling), signal())).rejects.toThrow('超出')
  expect(() => repo.write({ key: 'fake', caseId, objectId: 'local-source-grant-forged', kind: 'artifact', expectedRevision: 0, inputSnapshot: 'fake', actor: 'agent', origin: 'agent', value: grant })).toThrow('不接受材料或模型')
  expect(repo.revisions(other).some(r => r.objectId.startsWith('local-source-grant-'))).toBe(false)
})

test('a file authorization cannot read its sibling files or the parent directory', async () => {
  const selected = join(external, 'requirements.txt'); writeFileSync(join(external, 'unselected.txt'), '不要导入')
  const delegated = commands.delegate({ key: 'file', actor: 'human', expectedRevision: 0, message: '只读取这个文件', source: selected })
  const userMessage = repo.revisions(delegated.caseId).find(r => r.kind === 'delegation_message')!
  await advanceDelegation(commands, repo, { eventId: eventFor(userMessage), action: 'investigate', source: selected, message: '读取原授权文件' }, signal())
  expect(repo.revisions(delegated.caseId).filter(r => r.kind === 'material').map(r => (r.value as {title: string}).title)).toEqual(['requirements.txt'])
  expect(resolveLocalSource(repo, delegated.caseId, external)).toBeUndefined()
  expect(caseLocalDirectories(repo, delegated.caseId).grants).toEqual([])
})

test('an authenticated explicit selection supports a new case without delegation, while ordinary programmatic requests remain restricted', async () => {
  const input = { ...importArgs(), caseId: 'direct-new-case', expectedRevision: 0 }
  await expect(commands.investigate(input, signal())).rejects.toThrow('超出')
  const result = await commands.investigate(input, signal(), { userSelectedSource: true })
  expect(result.materialCount).toBe(1)
  expect(repo.revisions(input.caseId).find(r => r.objectId.startsWith('local-source-grant-'))?.value).toMatchObject({ authorization: { kind: 'user-selection', requestKey: 'import' } })
})

test('directory replacement and symlink retargeting fail closed; a new explicit user selection can authorize the replacement', () => {
  const grant = resolveLocalSource(repo, caseId, external)!
  renameSync(external, external + '-original'); mkdirSync(external)
  expect(() => revalidateLocalSource(repo, caseId, grant)).toThrow('身份已变化')
  const replacement = resolveLocalSource(repo, caseId, external, { actor: 'human', key: 'explicit-reselect' })!
  expect(replacement.inode).not.toBe(grant.inode)
  rmSync(external, { recursive: true }); symlinkSync(inputRoot, external, 'dir')
  expect(() => revalidateLocalSource(repo, caseId, replacement)).toThrow('符号链接')
})

test('a nested symlink cannot carry documents from an unselected directory into the snapshot', async () => {
  const secret = join(root, 'not-selected'); mkdirSync(secret); writeFileSync(join(secret, 'hidden.txt'), 'outside')
  symlinkSync(secret, join(external, 'linked'), 'dir')
  await expect(commands.investigate(importArgs(), signal())).rejects.toThrow('符号链接')
  expect(repo.revisions(caseId).filter(r => r.kind === 'material')).toHaveLength(0)
})

test('revocation and case stop still prevent reuse; reading a stored grant never restores a mandate', () => {
  const grant = resolveLocalSource(repo, caseId, external)!
  const mandateId = (repo.latest(caseId, caseId)!.value as {mandateId: string}).mandateId; repo.revoke(mandateId)
  expect(() => revalidateLocalSource(repo, caseId, grant)).toThrow('授权已撤销')
  expect(repo.mandate(mandateId)?.active).toBe(false)
})

test('stopping a case prevents existing local grants from admitting a pending parse or attachment search', () => {
  const grant = resolveLocalSource(repo, caseId, external)!
  repo.write({ key: 'stop-for-test', caseId, objectId: 'case-execution-control', kind: 'artifact', expectedRevision: 0,
    inputSnapshot: 'test-stop', origin: 'user', actor: 'human', value: { schema: 'deeptacit.case-control.v1',
      action: 'stop', stopId: 'test-stop', at: new Date().toISOString(), actor: 'human', tickets: [], pendingTriggerIds: [], masterInterrupted: false } })
  expect(() => revalidateLocalSource(repo, caseId, grant)).toThrow('已停止')
  expect(caseLocalDirectories(repo, caseId).grants).toEqual([])
  expect(caseLocalDirectories(repo, caseId).unavailable).toHaveLength(1)
})

test('filesystem scope replacement during preparation is rejected before committing materials', async () => {
  const promise = commands.investigate(importArgs(), signal())
  // Parser preparation yields before commit. Replace the authorized directory while its immutable file parses.
  await Promise.resolve(); await Promise.resolve()
  if (repo.revisions(caseId).some(r => r.objectId.startsWith('local-source-grant-'))) {
    renameSync(external, external + '-before'); mkdirSync(external)
  }
  await expect(promise).rejects.toThrow(/身份已变化|ENOENT|no such file/)
  expect(repo.revisions(caseId).some(r => r.kind === 'material')).toBe(false)
})

test('a caller cannot smuggle the trusted selection flag through model-supplied command JSON', async () => {
  const other = commands.delegate({ key: 'no-source', actor: 'human', expectedRevision: 0, message: '没有提供本机来源' }).caseId
  const input = { ...importArgs(), caseId: other, expectedRevision: 1, userSelectedSource: true }
  await expect(commands.investigate(input, signal())).rejects.toThrow()
  expect(repo.revisions(other).some(r => r.objectId.startsWith('local-source-grant-'))).toBe(false)
})


test('adding a separately authorized source keeps earlier material permissions and immutable originals', async () => {
  await commands.investigate(importArgs(), signal())
  const first = repo.revisions(caseId).filter(r => r.kind === 'material'), before = first.map(r => JSON.stringify(r))
  const other = join(root, 'second-source'); mkdirSync(other); writeFileSync(join(other, 'new-message.txt'), '新增来源的业务记录。')
  await commands.investigate(importArgs(other, { key: 'second-import' }), signal(), { userSelectedSource: true })
  const mandate = repo.mandate((repo.latest(caseId, caseId)!.value as { mandateId: string }).mandateId)!
  for (const material of first) expect(mandate.sourceIds).toContain(material.objectId)
  expect(repo.revisions(caseId).filter(r => first.some(old => old.id === r.id)).map(r => JSON.stringify(r))).toEqual(before)
  expect(mandate.sourceIds.length).toBeGreaterThan(first.length)
})
