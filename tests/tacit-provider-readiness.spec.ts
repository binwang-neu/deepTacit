import { afterEach, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { providerGeneration, providerReadiness, providerReadinessText } from '../src/tacit/domain/provider-readiness.ts'
import type { ModelConfig } from '../src/tacit/deepseek.ts'

const config: ModelConfig = { provider: 'xai', model: 'fixture-model', apiKey: 'never-expose-this-credential',
  protocol: 'responses', apiBase: 'https://example.invalid/v1', supportsImages: false, timeoutMs: 1000 }
const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-readiness-')); roots.push(root)
  const store = new Store(join(root, 'store.sqlite')), ledger = new BudgetLedger(store)
  return { store, ledger }
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

test('an unknown 429 remains a durable admission block; readonly diagnosis neither probes nor releases it', async () => {
  const { store, ledger } = fixture(), network = vi.fn(() => { throw new Error('No network permitted') })
  vi.stubGlobal('fetch', network)
  try {
    ledger.waitForProvider(providerGeneration(config), 'QUOTA_UNKNOWN')
    const before = store.db.prepare('SELECT * FROM tacit_provider_wait').all()
    const status = await providerReadiness(ledger, async () => config)
    expect(status).toEqual({ schema: 'deeptacit.provider-readiness.v1', state: 'waiting', reason: 'QUOTA_UNKNOWN', supportsImages: false, networkChecked: false, automaticModelRestart: false })
    expect(providerReadinessText(status)).toContain('不能认定为额度不足')
    expect(await providerReadiness(ledger, () => config)).toEqual(status)
    expect(store.db.prepare('SELECT * FROM tacit_provider_wait').all()).toEqual(before)
    expect(ledger.calls('case')).toHaveLength(0); expect(network).not.toHaveBeenCalled()
    expect(JSON.stringify(status)).not.toContain(config.apiKey)
  } finally { store.close() }
})

test.each(['apiKey', 'model', 'apiBase'] as const)('waits from a previous %s cannot block the current generation', async field => {
  const { store, ledger } = fixture()
  try {
    ledger.waitForProvider(providerGeneration(config), 'ACCOUNT_QUOTA')
    const changed = { ...config, [field]: field === 'apiBase' ? 'https://other.invalid/v1' : 'new-value' }
    expect(await providerReadiness(ledger, () => changed)).toMatchObject({ state: 'unchecked', networkChecked: false })
    expect(await providerReadiness(ledger, () => config)).toMatchObject({ state: 'waiting', reason: 'ACCOUNT_QUOTA' })
  } finally { store.close() }
})

test('timed rate limits expire without claiming recovery or scheduling a request', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T00:00:00Z'))
  const { store, ledger } = fixture()
  try {
    const until = Date.now() + 30000
    ledger.waitForProvider(providerGeneration(config), 'RATE_LIMIT', until)
    expect(await providerReadiness(ledger, () => config)).toMatchObject({ state: 'waiting', reason: 'RATE_LIMIT', until })
    vi.advanceTimersByTime(30000)
    const expired = await providerReadiness(ledger, () => config)
    expect(expired).toMatchObject({ state: 'unchecked', automaticModelRestart: false })
    expect(providerReadinessText(expired)).toContain('尚未验证服务现在可用')
    expect(store.db.prepare('SELECT COUNT(*) n FROM tacit_provider_wait').get()!.n).toBe(1)
  } finally { store.close() }
})

test('unavailable credentials and nonstandard wait details are reduced to safe statuses', async () => {
  const { store, ledger } = fixture()
  try {
    const status = await providerReadiness(ledger, async () => { throw new Error(config.apiKey) })
    expect(status).toMatchObject({ state: 'unconfigured' }); expect(JSON.stringify(status)).not.toContain(config.apiKey)
    ledger.waitForProvider(providerGeneration(config), config.apiKey)
    const other = await providerReadiness(ledger, () => config)
    expect(other.reason).toBe('OTHER'); expect(JSON.stringify(other)).not.toContain(config.apiKey)
    expect((await providerReadiness(ledger, () => ({ ...config, supportsImages: true }))).supportsImages).toBe(true)
  } finally { store.close() }
})


test('legacy capped delays remain protected after the artificial one-day bound without rewriting history', async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T00:00:00Z'))
  const { store, ledger } = fixture(), generation = providerGeneration(config)
  try {
    ledger.configure({ id: 'b', caseId: 'c', maxCalls: 2, maxInputTokens: 100, maxOutputTokens: 100 })
    ledger.reserve({ callId: 'capped', caseId: 'c', budgetId: 'b', sessionId: 's' }, 10, 10)
    ledger.dispatch('capped', 'tacit', 'fixture-model', { protocol: 'responses', endpoint: 'https://example.invalid/v1/responses', digest: 'x', policyEvents: [], generation })
    ledger.reject('capped', { httpStatus: 429, category: 'rate_limit', retryAfterSeconds: 86400, retryAfterCapped: true })
    ledger.waitForProvider(generation, 'RATE_LIMIT', Date.now() + 86400000)
    const before = store.db.prepare('SELECT * FROM tacit_provider_wait').all()
    vi.advanceTimersByTime(2 * 86400000)
    const status = await providerReadiness(ledger, () => config)
    expect(status).toMatchObject({ state: 'waiting', reason: 'RATE_LIMIT', retryAfterCapped: true })
    expect(status.until).toBeUndefined()
    expect(providerReadinessText(status)).toContain('不能将24小时当作实际恢复时间')
    expect(store.db.prepare('SELECT * FROM tacit_provider_wait').all()).toEqual(before)
    ledger.releaseProviderWait(generation, 'human', '账户限制已解除，显式重新检查')
    expect(ledger.providerWait(generation)).toBeUndefined()
  } finally { store.close() }
})
