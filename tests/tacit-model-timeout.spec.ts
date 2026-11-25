import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { Config, machineOf, type DeploymentConfig } from '../src/deployment.ts'
import { stateView } from '../src/app/http.ts'
import { Store } from '../src/app/store.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { TacitProviderAdapter } from '../src/tacit/domain/provider.ts'
import { harnessModelConfiguration } from '../src/tacit/domain/model-configuration.ts'
import { MODEL_TIMEOUT_SECONDS, modelTimeoutMs, modelTimeoutSeconds } from '../src/tacit/model-timeout.ts'
import { reference, testMachine } from './fixtures/deployment.ts'

const configuration = (modelTimeoutSeconds?: unknown) => Config({ stateDir: '/synthetic-host-state', inputRoot: '/synthetic-approved-input',
  ...(modelTimeoutSeconds === undefined ? {} : { modelTimeoutSeconds }) } as never)
const credentials = () => ({ resolve: vi.fn(async () => ({ value: 'synthetic-model-key', source: 'synthetic' })) })

test('legacy hosted configuration defaults to no total request deadline', async () => {
  const config = configuration(), machine = machineOf(config), source = harnessModelConfiguration(credentials() as never, machine)
  expect(config.modelTimeoutSeconds.get()).toBe(0)
  expect((Config.dict?.modelTimeoutSeconds as { meta?: { volatile?: boolean } }).meta?.volatile).toBe(true)
  expect(machine.model.timeoutMs).toBe(0)
  expect(source.settings().timeoutMs).toBe(0)
  expect((await source.resolve()).timeoutMs).toBe(0)
  expect(harnessModelConfiguration(credentials() as never, testMachine()).settings().timeoutMs).toBe(0)
  expect(MODEL_TIMEOUT_SECONDS).toEqual({ min: 15, max: 300, default: 0 })
})

test.each([0, 15, 120, 180, 300])('hosted schema, Machine and credential resolver preserve %s seconds exactly', async seconds => {
  const machine = machineOf(configuration(seconds)), resolver = harnessModelConfiguration(credentials() as never, machine)
  expect(machine.model.timeoutMs).toBe(seconds * 1000)
  expect(resolver.settings().timeoutMs).toBe(seconds * 1000)
  expect((await resolver.resolve()).timeoutMs).toBe(seconds * 1000)
})

test.each([NaN, Infinity, -Infinity, -1, 1, 14, 301, 120.5, '120', false])('explicit illegal hosted seconds are rejected without clamping: %s', value => {
  expect(() => configuration(value)).toThrow()
  expect(() => modelTimeoutSeconds(value)).toThrow(/integer between 15 and 300/)
  const valid = configuration()
  expect(() => machineOf({ ...valid, modelTimeoutSeconds: reference(value) } as DeploymentConfig)).toThrow(/integer between 15 and 300/)
})

test.each([NaN, Infinity, -1000, 1000, 14000, 300001, 120000.5, 120001, null, '120000'])('explicit invalid Machine milliseconds fail before credential resolution: %s', async timeoutMs => {
  const provider = credentials(), resolver = harnessModelConfiguration(provider as never,
    testMachine({ model: { ...testMachine().model, timeoutMs: timeoutMs as number } }))
  expect(() => modelTimeoutMs(timeoutMs)).toThrow(/integer between 15 and 300/)
  expect(() => resolver.settings()).toThrow(/integer between 15 and 300/)
  await expect(resolver.configured()).rejects.toThrow(/integer between 15 and 300/)
  await expect(resolver.resolve()).rejects.toThrow(/integer between 15 and 300/)
  expect(provider.resolve).not.toHaveBeenCalled()
})

test('HTTP state displays the live normalized deadline and old Machine default', () => {
  const timeout = reference(120), machine = machineOf({ ...configuration(), modelTimeoutSeconds: timeout })
  const make = (model = machine.model) => ({ machine: testMachine({ model }),
    store: { settings: () => ({ paused: true, executor: { maxWorkers: 1 } }), tickets: { open: () => [] } },
    executor: { activeCount: () => 0 }, configured: () => false, masterId: 'synthetic-master', health: {} })
  expect(stateView(make() as never).setup.machine.model.timeoutMs).toBe(120000)
  timeout.set(180)
  expect(stateView(make() as never).setup.machine.model.timeoutMs).toBe(180000)
  expect(stateView(make(testMachine().model) as never).setup.machine.model.timeoutMs).toBe(0)
  timeout.set(NaN)
  expect(() => stateView(make() as never)).toThrow(/integer between 15 and 300/)
})

test('live limits retain a strict readonly getter and each credential operation captures its own value before awaiting', async () => {
  const timeout = reference(45), config = { ...configuration(), modelTimeoutSeconds: timeout }, machine = machineOf(config)
  let release: (() => void) | undefined
  const provider = { resolve: vi.fn(() => new Promise<{ value: string }>(done => { release = () => done({ value: 'synthetic-key' }) })) }
  const source = harnessModelConfiguration(provider as never, machine), pending = source.resolve()
  expect(Object.getOwnPropertyDescriptor(machine.model, 'timeoutMs')?.set).toBeUndefined()
  timeout.set(180)
  expect(machine.model.timeoutMs).toBe(180000)
  release!()
  expect((await pending).timeoutMs).toBe(45000)
  expect(source.settings().timeoutMs).toBe(180000)
  timeout.set(120.5)
  expect(() => source.settings()).toThrow(/integer between 15 and 300/)
  expect(config).not.toHaveProperty('maxTotalTokens')
  expect(config).not.toHaveProperty('budget')
})

function providerFixture() {
  const prefix = join(tmpdir(), 'tacit-timeout-freeze-'), root = mkdtempSync(prefix), store = new Store(join(root, 'fixture.sqlite'))
  const ledger = new BudgetLedger(store), timeout = reference(45)
  ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 100000, maxOutputTokens: 20000, maxElapsedMs: 1800000 })
  const machine = machineOf({ ...configuration(), modelProvider: 'compatible', modelApiBase: 'https://example.invalid/v1', modelProtocol: 'responses', modelTimeoutSeconds: timeout }), source = harnessModelConfiguration(credentials() as never, machine)
  let fail = false, injectedCalls = 0
  const reservations: number[] = []
  const adapter = new TacitProviderAdapter({ configuration: () => source.resolve(), ledger,
    attribution: sessionId => ({ budgetId: 'budget', caseId: 'case', ticketId: 'ticket', assignmentId: 'assignment', sessionId }),
    attachments: { readImage: async () => { throw new Error('No synthetic image requested') } },
    transport: async () => {
      injectedCalls++; reservations.push(ledger.calls('case').find(row => row.state === 'dispatched')!.elapsedMs!)
      if (fail) throw new Error('synthetic transport result unavailable')
      return Response.json({ id: 'synthetic-response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'synthetic completed' }] }],
        usage: { input_tokens: 120, output_tokens: 25 } })
    } })
  const options: GenerateOptions = { provider: 'tacit', model: machine.model.model, sessionId: SessionId('synthetic-timeout-worker'), maxTokens: 100,
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic freeze check only.' }] })] }
  return { ledger, timeout, adapter, options, reservations, fail: () => { fail = true }, calls: () => injectedCalls,
    close() { store.close(); expect(resolve(root).startsWith(prefix)).toBe(true); rmSync(root, { recursive: true, force: true }) } }
}

test('prepared calls pin deadline and conservative reservation while the next prepared operation uses the changed resource limit', async () => {
  const fixture = providerFixture(), timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
  try {
    const first = await fixture.adapter.prepareCall('tacit', fixture.options.model)
    fixture.timeout.set(120)
    for await (const _chunk of first.stream(fixture.options)) { /* Drain the injected authoritative response. */ }
    const next = await fixture.adapter.prepareCall('tacit', fixture.options.model)
    fixture.timeout.set(180)
    for await (const _chunk of next.stream(fixture.options)) { /* No real network is involved. */ }
    expect(timeoutSpy.mock.calls.map(call => call[0])).toEqual([45000, 120000])
    expect(fixture.reservations).toEqual([45000, 120000])
    expect(fixture.ledger.calls('case').map(row => row.state)).toEqual(['settled', 'settled'])
    expect(fixture.calls()).toBe(2)
  } finally { timeoutSpy.mockRestore(); fixture.close() }
})

test('live changes do not rewrite an unknown charge or permit any unknown-call retry', async () => {
  const fixture = providerFixture()
  try {
    fixture.fail()
    const first = await fixture.adapter.prepareCall('tacit', fixture.options.model)
    fixture.timeout.set(180)
    await expect((async () => { for await (const _chunk of first.stream(fixture.options)) { /* Expected unknown. */ } })()).rejects.toMatchObject({ failure: { code: 'CALL_RESULT_UNKNOWN' } })
    const before = structuredClone(fixture.ledger.calls('case')[0])
    expect(before).toMatchObject({ state: 'unknown', elapsedMs: 45000 })
    fixture.timeout.set(300)
    const next = await fixture.adapter.prepareCall('tacit', fixture.options.model)
    await expect((async () => { for await (const _chunk of next.stream(fixture.options)) { /* Budget gate must prevent dispatch. */ } })()).rejects.toBeDefined()
    expect(fixture.calls()).toBe(1)
    expect(fixture.ledger.calls('case')[0]).toEqual(before)
    expect(fixture.ledger.calls('case')[0]?.retryAuthorization).toBeUndefined()
  } finally { fixture.close() }
})
