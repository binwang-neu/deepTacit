import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { inventory, parseMaterial } from '../src/tacit/ingest/index.ts'
import { importBilibiliVideo } from '../src/tacit/media/bilibili.ts'
import type { Material } from '../src/tacit/execution/types.ts'

vi.mock('../src/tacit/ingest/index.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/tacit/ingest/index.ts')>()
  return { ...actual, inventory: vi.fn(actual.inventory), parseMaterial: vi.fn() }
})

vi.mock('../src/tacit/domain/feishu-import.ts', () => ({ importFeishuMessage: vi.fn() }))

vi.mock('../src/tacit/media/bilibili.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/tacit/media/bilibili.ts')>()
  return { ...actual, importBilibiliVideo: vi.fn(actual.importBilibiliVideo) }
})

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
function parsed(source: Material) {
  return { source: { ...source, coverage: 'complete' as const, warnings: [], regions: [{ id: 'L1', locator: 'L1', text: 'synthetic material' }] },
    assets: [], method: 'isolated-test-parser' }
}
let directory: string, store: Store, repository: DomainRepository, commands: DomainCommands
const signal = () => new AbortController().signal
const input = (overrides: Record<string, unknown> = {}) => ({ key: 'submit-1', caseId: 'case-1', title: 'Synthetic investigation',
  objective: 'Synthetic local material submission; never call a model', scope: 'isolated fixture only', directory: 'input',
  actor: 'fixture-operator', expectedRevision: 0, ...overrides })
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'deeptacit-submit-'))
  mkdirSync(join(directory, 'input'))
  writeFileSync(join(directory, 'input', 'sample.txt'), 'synthetic fixture only\n')
  store = new Store(join(directory, 'orchestrator.sqlite'))
  repository = new DomainRepository(store, { enqueue: vi.fn() })
  const runtime = { store, machine: { stateDir: directory } } as Runtime
  commands = new DomainCommands(runtime, repository, new BudgetLedger(store), directory)
  vi.mocked(inventory).mockClear()
  vi.mocked(parseMaterial).mockReset().mockImplementation(async source => parsed(source))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

function gateParser() {
  const entered = deferred(), release = deferred()
  vi.mocked(parseMaterial).mockImplementation(async source => {
    entered.resolve(); await release.promise; return parsed(source)
  })
  return { entered, release }
}

test('same case, key and payload share one preparation and durable completion replays without parsing', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  const second = commands.investigate(input(), signal())
  expect(parseMaterial).toHaveBeenCalledTimes(1)
  expect(inventory).toHaveBeenCalledTimes(1)
  gate.release.resolve()
  const [one, two] = await Promise.all([first, second])
  expect(two).toEqual(one)
  expect(one).toMatchObject({ caseId: 'case-1', revision: 1, materialCount: 1 })
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_investigation_command').get()!.n).toBe(1)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_mandate').get()!.n).toBe(1)
  expect(await commands.investigate(input(), signal())).toEqual(one)
  expect(parseMaterial).toHaveBeenCalledTimes(1)
  // A receipt is authoritative even if the case version has changed or recovery is now read-only.
  store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
  expect(await commands.investigate(input(), signal())).toEqual(one)
  await expect(commands.investigate(input({ key: 'new' }), signal())).rejects.toThrow(/read-only/)
  expect(parseMaterial).toHaveBeenCalledTimes(1)
})

test('same in-flight key with different content is rejected before a second parse', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  await expect(commands.investigate(input({ objective: 'different payload' }), signal())).rejects.toThrow(/不同内容/)
  expect(parseMaterial).toHaveBeenCalledTimes(1)
  gate.release.resolve(); await first
  await expect(commands.investigate(input({ objective: 'different payload' }), signal())).rejects.toThrow(/key already belongs/)
  expect(parseMaterial).toHaveBeenCalledTimes(1)
})

test('another key for the same busy case is rejected instead of starting parallel OCR', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  await expect(commands.investigate(input({ key: 'refreshed-form-key' }), signal())).rejects.toThrow(/正在读取和解析材料/)
  expect(inventory).toHaveBeenCalledTimes(1)
  gate.release.resolve(); await first
})

test('a failed parse clears the case reservation and permits the original request to retry', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  const duplicate = commands.investigate(input(), signal())
  const failed = Promise.allSettled([first, duplicate])
  gate.release.reject(new Error('synthetic parse failure'))
  expect((await failed).map(item => item.status)).toEqual(['rejected', 'rejected'])
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_investigation_command').get()!.n).toBe(0)
  expect(repository.latest('case-1', 'case-1')).toBeUndefined()
  vi.mocked(parseMaterial).mockImplementation(async source => parsed(source))
  expect(await commands.investigate(input(), signal())).toMatchObject({ caseId: 'case-1', revision: 1 })
  expect(parseMaterial).toHaveBeenCalledTimes(2)
})

test('an aborted preparation clears the reservation without committing a receipt', async () => {
  const entered = deferred(), controller = new AbortController()
  vi.mocked(parseMaterial).mockImplementation(async (source, _blobs, abort) => {
    entered.resolve()
    await new Promise<void>((_resolve, reject) => {
      abort.addEventListener('abort', () => reject(abort.reason), { once: true })
      if (abort.aborted) reject(abort.reason)
    })
    return parsed(source)
  })
  const first = commands.investigate(input(), controller.signal)
  await entered.promise
  const rejected = expect(first).rejects.toThrow('synthetic abort')
  controller.abort(new Error('synthetic abort')); await rejected
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_investigation_command').get()!.n).toBe(0)
  vi.mocked(parseMaterial).mockImplementation(async source => parsed(source))
  await expect(commands.investigate(input(), signal())).resolves.toMatchObject({ revision: 1 })
})

test('different cases may prepare concurrently rather than entering a global serial queue', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  const second = commands.investigate(input({ caseId: 'case-2' }), signal())
  await vi.waitFor(() => expect(parseMaterial).toHaveBeenCalledTimes(2))
  gate.release.resolve()
  expect((await Promise.all([first, second])).map(item => item.caseId)).toEqual(['case-1', 'case-2'])
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_investigation_command').get()!.n).toBe(2)
})

test('stale case revisions are rejected before inventory or parsing', async () => {
  repository.write({ key: 'seed', caseId: 'case-1', objectId: 'case-1', kind: 'case', expectedRevision: 0,
    inputSnapshot: 'initial', actor: 'fixture', origin: 'user', value: { title: 'existing', objective: 'fixture', scope: '' } })
  await expect(commands.investigate(input(), signal())).rejects.toThrow(/版本已变化/)
  expect(inventory).not.toHaveBeenCalled()
  expect(parseMaterial).not.toHaveBeenCalled()
})

test.each(['  HTTPS://example.com/video  ', '//example.com/materials', 'file:///tmp/materials', 'ftp://example.com/data', '   '])(
  'non-directory input %s is rejected before scanning or creating domain records', async value => {
    const before = store.db.prepare('SELECT total_changes() n').get()!.n
    await expect(commands.investigate(input({ directory: value }), signal())).rejects.toThrow(/本机资料文件夹|公开视频链接/)
    expect(inventory).not.toHaveBeenCalled()
    expect(parseMaterial).not.toHaveBeenCalled()
    expect(store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    // Invalid input must not leave the case reserved or create a task.
    await expect(commands.investigate(input(), signal())).resolves.toMatchObject({ revision: 1 })
  })

test('missing paths, files and escaped symlinks give actionable errors without weakening containment', async () => {
  await expect(commands.investigate(input({ directory: 'does-not-exist' }), signal())).rejects.toThrow(/找不到这个本机资料文件夹/)
  await expect(commands.investigate(input({ directory: 'input/sample.txt' }), signal())).rejects.toThrow(/当前选择的是文件/)
  symlinkSync(tmpdir(), join(directory, 'outside'))
  await expect(commands.investigate(input({ directory: 'outside' }), signal())).rejects.toThrow(/超出/)
  expect(inventory).not.toHaveBeenCalled()
  expect(parseMaterial).not.toHaveBeenCalled()
  expect(repository.latest('case-1', 'case-1')).toBeUndefined()
})

test('read-only and invalid material-update requests do not inventory or parse', async () => {
  await expect(commands.investigate(input(), signal(), { materialUpdate: true })).rejects.toThrow(/关联现有案件/)
  store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
  await expect(commands.investigate(input(), signal())).rejects.toThrow(/read-only/)
  expect(inventory).not.toHaveBeenCalled()
  expect(parseMaterial).not.toHaveBeenCalled()
})

test('a revision changed while parsing is still protected by commit-time CAS and releases its reservation', async () => {
  const gate = gateParser(), first = commands.investigate(input(), signal())
  await gate.entered.promise
  repository.write({ key: 'changed-during-parse', caseId: 'case-1', objectId: 'case-1', kind: 'case', expectedRevision: 0,
    inputSnapshot: 'new-input', actor: 'fixture', origin: 'user', value: { title: 'updated', objective: 'fixture', scope: '' } })
  const rejected = expect(first).rejects.toThrow(/版本已变化/)
  gate.release.resolve(); await rejected
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_investigation_command').get()!.n).toBe(0)
  expect(repository.revisions('case-1')).toHaveLength(1)
  vi.mocked(parseMaterial).mockImplementation(async source => parsed(source))
  await expect(commands.investigate(input({ expectedRevision: 1 }), signal())).resolves.toMatchObject({ revision: 2 })
})


test('Bilibili URL preparation uses the existing single-flight command, scoped materials and transactional event', async () => {
  const entered = deferred(), release = deferred()
  vi.mocked(importBilibiliVideo).mockImplementationOnce(async () => {
    entered.resolve(); await release.promise
    return { directory: join(directory, 'input'), url: 'https://www.bilibili.com/video/BV18T4y1u7tN', bvid: 'BV18T4y1u7tN', page: 1, reused: false }
  })
  const command = input({ directory: 'https://www.bilibili.com/video/BV18T4y1u7tN?tracking=1' })
  const one = commands.investigate(command, signal()); await entered.promise
  const two = commands.investigate(command, signal()); release.resolve()
  const [a,b] = await Promise.all([one,two]); expect(a).toEqual(b)
  expect(repository.latest('case-1','case-1')!.value).toMatchObject({ mediaImport: { bvid: 'BV18T4y1u7tN', page: 1 } })
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(1)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_mandate').get()!.n).toBe(1)
  expect(await commands.investigate(command, signal())).toEqual(a)
})

test('a failed video acquisition leaves no mandate or domain event and is retryable', async () => {
  vi.mocked(importBilibiliVideo).mockRejectedValueOnce(new Error('B站风控拒绝读取'))
  await expect(commands.investigate(input({directory:'https://www.bilibili.com/video/BV18T4y1u7tN'}),signal())).rejects.toThrow('风控')
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(0)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_mandate').get()!.n).toBe(0)
  await expect(commands.investigate(input(), signal())).resolves.toMatchObject({revision:1})
})


test('explicit meter-only investigation is metered without an output cap and cannot silently change existing budget mode', async () => {
  const result=await commands.investigate(input({budgetMode:'meter-only'}),signal())
  const budget=store.db.prepare('SELECT value FROM tacit_budget WHERE case_id=?').get(result.caseId)!
  expect(JSON.parse(String(budget.value)).mode).toBe('meter-only')
  await expect(commands.investigate(input({key:'change-mode',expectedRevision:1,budgetMode:'limited'}),signal())).rejects.toThrow('审计调整')
  expect(parseMaterial).toHaveBeenCalledTimes(1)
})

test('all command entrances reject an unreservable limited budget before video acquisition, while meter-only and receipt replay work', async () => {
  let outputCap: number | undefined
  commands = new DomainCommands({ store, machine: { stateDir: directory } } as Runtime, repository, new BudgetLedger(store), directory,
    () => {}, () => outputCap)
  vi.mocked(importBilibiliVideo).mockClear()
  for (const budgetMode of [undefined, 'limited']) {
    await expect(commands.investigate(input({ directory: 'https://www.bilibili.com/video/BV18T4y1u7tN', budgetMode }), signal()))
      .rejects.toThrow('单次输出预留上限')
  }
  expect(importBilibiliVideo).not.toHaveBeenCalled()
  expect(parseMaterial).not.toHaveBeenCalled()
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(0)
  await expect(commands.investigate(input({ budgetMode: 'meter-only' }), signal())).resolves.toMatchObject({ revision: 1 })
  outputCap = 4000
  const bounded = input({ key: 'bounded', caseId: 'case-2', budgetMode: 'limited' })
  const result = await commands.investigate(bounded, signal())
  outputCap = undefined
  expect(await commands.investigate(bounded, signal())).toEqual(result)
})

test('authorized official message import uses case CAS and ordinary Source effects; one unparseable original does not discard readable messages', async () => {
  const { importFeishuMessage } = await import('../src/tacit/domain/feishu-import.ts')
  const rootBytes = Buffer.from('fixed official message fixture'), fileBytes = Buffer.from('unparseable downloaded attachment fixture')
  const { bytesHash } = await import('../src/tacit/ingest/index.ts')
  const blob = join(directory, 'official-message.json'), attachmentBlob = join(directory, 'download.bin')
  writeFileSync(blob, rootBytes); writeFileSync(attachmentBlob, fileBytes)
  const original: Material = { id: 'official-message', hash: bytesHash(rootBytes), kind: 'json', title: 'official received message', paths: ['feishu://oc_test/om_root'],
    blob, importedAt: new Date().toISOString(), parents: [], coverage: 'partial', regions: [{ id: 'om_root', locator: 'message:om_root', text: '原消息（合成工程样本）' }], warnings: [], images: [], attachments: [], links: [],
    remote: { version: 1, provider: 'feishu', chatId: 'oc_test', messageId: 'om_root' } }
  const attachment: Material = { ...original, id: 'attachment-file', hash: bytesHash(fileBytes), kind: 'bin', title: 'unknown.bin', blob: attachmentBlob, paths: [], regions: [],
    parents: [{ sourceId: original.id, locator: 'message:om_child/resource:file_test' }], remote: { ...original.remote!, resourceKey: 'file_test', resourceMessageId: 'om_child' } }
  vi.mocked(importFeishuMessage).mockResolvedValue({ materials: [original, attachment], report: { version: 1, anchor: { chatId: 'oc_test', messageId: 'om_root' }, sourceId: original.id, sourceHash: original.hash, at: original.importedAt,
    messages: 1, attempts: [], modelRead: false, warnings: [] }, reportPath: 'private-fixture-report' })
  vi.mocked(parseMaterial).mockRejectedValueOnce(new Error('local parser failure (fixture)'))
  const command = input({ directory: 'feishu:oc_test:om_root', budgetMode: 'meter-only' })
  const result = await commands.investigate(command, signal())
  expect(result.materialCount).toBe(2)
  expect((repository.latest('case-1', original.id)!.value as Material).regions).toEqual(original.regions)
  expect((repository.latest('case-1', attachment.id)!.value as Material).coverage).toBe('unreadable')
  expect(repository.sourceAllowed(result.mandateId, attachment.id)).toBe(true)
  expect(repository.revisions('case-1').filter(item => item.kind === 'case')).toHaveLength(1)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_domain_event').get()!.n).toBe(1)
  expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_read_receipt').get()!.n).toBe(0)
  expect(await commands.investigate(command, signal())).toEqual(result)
  expect(importFeishuMessage).toHaveBeenCalledTimes(1)
  await expect(commands.investigate({ ...command, key: 'stale-command' }, signal())).rejects.toThrow(/版本已变化/)
  expect(importFeishuMessage).toHaveBeenCalledTimes(1)
})
