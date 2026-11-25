import { test, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import type { Store } from '../src/app/store.ts'
import { BudgetLedger, CaseBudgetSchema, type CaseBudget, type CallAttribution } from '../src/tacit/domain/budget.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { TacitProviderAdapter } from '../src/tacit/domain/provider.ts'
import { modelEndpoint } from '../src/tacit/deepseek.ts'
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ensureFeishuInboxBudget } from '../src/tacit/domain/bindings.ts'

const budget = (patch: Partial<CaseBudget> = {}): CaseBudget => ({ id: 'budget-a', caseId: 'case-a', maxCalls: 10,
  maxInputTokens: 1000, maxOutputTokens: 1000, maxTotalTokens: 2000, maxElapsedMs: 5000, maxLinks: 0, maxDepth: 0,
  pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, maxEstimatedCost: 1000 }, ...patch })
const attribution = (id: string, patch: Partial<CallAttribution> = {}): CallAttribution => ({ callId: id, budgetId: 'budget-a', caseId: 'case-a', sessionId: 'session-a', ...patch })
function fixture(initial = budget()) {
  const db = new DatabaseSync(':memory:'); let sequence = 0
  const store = { db, atomic<T>(fn: () => T): T { const key = 'fixture_' + ++sequence; db.exec('SAVEPOINT ' + key)
    try { const result = fn(); db.exec('RELEASE ' + key); return result } catch (error) { db.exec('ROLLBACK TO ' + key + '; RELEASE ' + key); throw error } } } as unknown as Store
  const ledger = new BudgetLedger(store); ledger.configure(initial)
  return { db, ledger, close: () => { vi.restoreAllMocks(); db.close() } }
}
const change = (ledger: BudgetLedger, mode: CaseBudget['mode'], key: string) => {
  const old = ledger.get('budget-a')!
  return ledger.adjust({ ...old, mode }, domainDigest(old), key, 'human-operator', 'Explicit case-only budget authorization')
}
const callsJson = (f: ReturnType<typeof fixture>) => JSON.stringify(f.db.prepare('SELECT * FROM tacit_model_call ORDER BY rowid').all())

test('Feishu inbox budget starts meter-only and audits migration of an unused legacy limited budget', () => {
  const fresh = fixture(budget({ id: 'unrelated', caseId: 'unrelated' }))
  try {
    ensureFeishuInboxBudget(fresh.ledger)
    expect(fresh.ledger.get('budget-feishu-inbox')).toMatchObject({ caseId: 'feishu-inbox', mode: 'meter-only' })
  } finally { fresh.close() }

  const legacy = fixture(budget({ id: 'budget-feishu-inbox', caseId: 'feishu-inbox', mode: undefined }))
  try {
    const previous = legacy.ledger.get('budget-feishu-inbox')!
    ensureFeishuInboxBudget(legacy.ledger)
    expect(legacy.ledger.get('budget-feishu-inbox')).toEqual({ ...previous, mode: 'meter-only' })
    expect(legacy.db.prepare('SELECT COUNT(*) count FROM tacit_budget_adjustment').get()).toEqual({ count: 1 })
    ensureFeishuInboxBudget(legacy.ledger)
    expect(legacy.db.prepare('SELECT COUNT(*) count FROM tacit_budget_adjustment').get()).toEqual({ count: 1 })
  } finally { legacy.close() }
})

for (const mode of [undefined, 'limited'] as const) {
  for (const cap of ['maxCalls', 'maxInputTokens', 'maxOutputTokens', 'maxTotalTokens', 'maxElapsedMs', 'maxEstimatedCost'] as const) {
    test(`${mode ?? 'omitted'} preserves ${cap} economic admission`, () => {
      const initial = budget({ mode }); if (cap === 'maxEstimatedCost') initial.pricing!.maxEstimatedCost = 0; else initial[cap] = 0
      const f = fixture(initial)
      try { expect(() => f.ledger.reserve(attribution('blocked'), 10, 10, 10)).toThrow(/budget exhausted/); expect(f.ledger.calls('case-a')).toEqual([]) }
      finally { f.close() }
    })
  }
}

test('meter-only with every economic cap zero retains real reserve/dispatch/settle time, usage and prices', () => {
  const initial = budget({ mode: 'meter-only', maxCalls: 0, maxInputTokens: 0, maxOutputTokens: 0, maxTotalTokens: 0, maxElapsedMs: 0,
    pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, maxEstimatedCost: 0 } })
  const f = fixture(initial), clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    for (let index = 0; index < 3; index++) {
      const id = 'meter-' + index, reserved = f.ledger.reserve(attribution(id), 100, 200, 90000)
      expect(reserved).toMatchObject({ state: 'reserved', inputTokens: 100, outputTokens: 200, elapsedMs: 90000, estimatedCost: 0.0005, pricing: initial.pricing })
      clock.mockReturnValue(1000); f.ledger.dispatch(id, 'synthetic', 'synthetic')
      clock.mockReturnValue(1600); f.ledger.settle(id, 31, 7)
      expect(f.ledger.call(id)).toMatchObject({ state: 'settled', inputTokens: 31, outputTokens: 7, elapsedMs: 600, estimatedCost: 0.000045, pricing: initial.pricing })
    }
    expect(f.db.prepare('SELECT SUM(input_tokens) i,SUM(output_tokens) o,COUNT(*) n FROM tacit_model_call').get()).toMatchObject({ i: 93, o: 21, n: 3 })
    expect(f.ledger.get('budget-a')).toEqual(initial)
    expect(f.ledger.get('budget-a')).toMatchObject({ maxLinks: 0, maxDepth: 0 })
  } finally { f.close() }
})

test('only the adjusted case becomes meter-only and an unused case budget is listed without calls', () => {
  const f = fixture(budget({ maxCalls: 0 }))
  try {
    const other = budget({ id: 'budget-b', caseId: 'case-b', maxCalls: 0 })
    f.ledger.configure(other); change(f.ledger, 'meter-only', 'enable')
    expect(f.ledger.forCase('case-a')).toEqual([f.ledger.get('budget-a')]); expect(f.ledger.forCase('case-b')).toEqual([other])
    expect(f.ledger.forCase('absent')).toEqual([])
    expect(f.ledger.calls('case-b')).toEqual([])
    f.ledger.reserve(attribution('allowed'), 10, 10, 10)
    expect(() => f.ledger.reserve(attribution('other', { budgetId: 'budget-b', caseId: 'case-b' }), 10, 10, 10)).toThrow(/budget exhausted/)
    expect(() => f.ledger.reserve(attribution('cross-case', { caseId: 'case-b' }), 10, 10, 10)).toThrow('No case budget')
    expect(() => f.ledger.reserve(attribution('missing', { budgetId: 'absent' }), 10, 10, 10)).toThrow('No case budget')
  } finally { f.close() }
})

test.each([[-1, 1, 1], [0.5, 1, 1], [NaN, 1, 1], [Infinity, 1, 1], [1, -1, 1], [1, 1, -1], [1, 1, 1.2]])('meter-only still rejects invalid reservation %j', (input, output, elapsed) => {
  const f = fixture(budget({ mode: 'meter-only' }))
  try {
    expect(() => f.ledger.reserve(attribution('invalid'), input, output, elapsed)).toThrow('Invalid call reservation')
    expect(() => f.ledger.reserve(attribution('invalid-actor', { sessionId: '' }), 1, 1, 1)).toThrow('Invalid call reservation')
    expect(f.ledger.calls('case-a')).toEqual([])
  } finally { f.close() }
})

test('meter-only requires all mandatory attribution fields, including Session, rather than accepting omitted keys', () => {
  const f = fixture(budget({ mode: 'meter-only' }))
  try {
    for (const field of ['callId', 'budgetId', 'caseId', 'sessionId'] as const) {
      const partial: Partial<CallAttribution> = attribution('missing-' + field); delete partial[field]
      expect(() => f.ledger.reserve(partial as CallAttribution, 1, 1, 1)).toThrow('Invalid call reservation')
    }
    expect(() => f.ledger.reserve(undefined as never, 1, 1, 1)).toThrow('Invalid call reservation')
    expect(f.ledger.calls('case-a')).toEqual([])
  } finally { f.close() }
})

test('meter-only does not disable unique call IDs or same-Session unknown protection', () => {
  const f = fixture(budget({ mode: 'meter-only', maxCalls: 0 }))
  try {
    f.ledger.reserve(attribution('first'), 300, 400, 45000); f.ledger.dispatch('first', 'synthetic', 'synthetic'); f.ledger.unknown('first', { reason: 'synthetic unknown' })
    const old = f.ledger.call('first')!
    expect(() => f.ledger.reserve(attribution('first'), 1, 1, 1)).toThrow(/already reserved/)
    expect(() => f.ledger.reserve(attribution('blocked'), 1, 1, 1)).toThrow(/unresolved provider result/)
    f.ledger.authorizeUnknownRetry('first', 'human-operator', 'Explicitly accept another charged attempt')
    expect(f.ledger.call('first')).toMatchObject({ ...old, retryAuthorization: { actor: 'human-operator' } })
    f.ledger.reserve(attribution('second'), 100, 100, 60000); f.ledger.dispatch('second', 'synthetic', 'synthetic'); f.ledger.unknown('second')
    expect(() => f.ledger.reserve(attribution('third'), 1, 1, 1)).toThrow(/unresolved provider result: second/)
    expect(f.ledger.call('first')).toMatchObject({ state: 'unknown', inputTokens: 300, outputTokens: 400, elapsedMs: 45000 })
    expect(f.ledger.call('second')).toMatchObject({ state: 'unknown', inputTokens: 100, outputTokens: 100, elapsedMs: 60000 })
    expect(f.ledger.calls('case-a')).toHaveLength(2)
  } finally { f.close() }
})

test('mode adjustment is audited, CAS-checked and idempotent, and configure cannot silently switch mode', () => {
  const f = fixture()
  try {
    const old = f.ledger.get('budget-a')!, next = { ...old, mode: 'meter-only' as const }, digest = domainDigest(old)
    expect(() => f.ledger.configure(next)).toThrow(/audited adjustment/)
    expect(() => f.ledger.adjust(next, 'stale', 'stale', 'human', 'reason')).toThrow(/Budget changed/)
    expect(() => f.ledger.adjust(next, digest, 'empty', ' ', 'reason')).toThrow(/attribution is missing/)
    f.ledger.adjust(next, digest, 'human-mode-change', 'human', 'Finish this case without economic admission caps')
    expect(f.ledger.adjust(next, digest, 'human-mode-change', 'human', 'Finish this case without economic admission caps')).toEqual(next)
    expect(() => f.ledger.adjust({ ...next, maxLinks: 1 }, digest, 'human-mode-change', 'human', 'Finish this case without economic admission caps')).toThrow(/key reused/)
    const receipts = f.db.prepare('SELECT value FROM tacit_budget_adjustment').all().map(row => JSON.parse(String(row.value)))
    expect(receipts).toHaveLength(1); expect(receipts[0]).toMatchObject({ previous: old, budget: next, actor: 'human', reason: 'Finish this case without economic admission caps' })
    expect(() => f.ledger.configure({ ...next, mode: 'limited' })).toThrow(/audited adjustment/)
    expect(f.ledger.get('budget-a')).toEqual(next)
    expect(f.ledger.calls('case-a')).toEqual([])
  } finally { f.close() }
})

test('unknown protection follows the Session across cases and budget changes without blocking independent Sessions', () => {
  const f = fixture(budget({ mode: 'meter-only' }))
  try {
    f.ledger.configure(budget({ id: 'budget-b', caseId: 'case-b', mode: 'meter-only' }))
    f.ledger.reserve(attribution('first'), 1, 1)
    f.ledger.dispatch('first', 'synthetic', 'synthetic'); f.ledger.unknown('first', { reason: 'unknown in first case' })
    const second = { budgetId: 'budget-b', caseId: 'case-b' }
    expect(() => f.ledger.reserve(attribution('cross-case', second), 1, 1)).toThrow('unresolved provider result: first')
    expect(f.ledger.calls('case-b')).toHaveLength(0)
    expect(f.ledger.reserve(attribution('independent', { ...second, sessionId: 'independent' }), 1, 1).state).toBe('reserved')
    f.ledger.authorizeUnknownRetry('first', 'human', 'One explicitly authorized continuation, preserving uncertainty')
    expect(f.ledger.reserve(attribution('second', second), 1, 1).state).toBe('reserved')
    f.ledger.dispatch('second', 'synthetic', 'synthetic'); f.ledger.unknown('second')
    expect(() => f.ledger.reserve(attribution('switch-back'), 1, 1)).toThrow('unresolved provider result: second')
    expect(f.ledger.call('first')!.state).toBe('unknown')
    expect(f.ledger.call('second')!.state).toBe('unknown')
  } finally { f.close() }
})

test.each(['maxCalls', 'maxInputTokens', 'maxOutputTokens', 'maxTotalTokens', 'maxElapsedMs', 'maxEstimatedCost'] as const)('switching back to limited restores historical %s admission without rewriting calls', cap => {
  const initial = budget({ mode: 'meter-only' }); if (cap === 'maxEstimatedCost') initial.pricing!.maxEstimatedCost = 0; else initial[cap] = 0
  const f = fixture(initial)
  try {
    f.ledger.reserve(attribution('retained'), 20, 30, 100); f.ledger.dispatch('retained', 'synthetic', 'synthetic'); f.ledger.settle('retained', 7, 8)
    const before = callsJson(f); change(f.ledger, 'limited', 'restore')
    expect(callsJson(f)).toBe(before)
    expect(() => f.ledger.reserve(attribution('limited-again'), 1, 1, 1)).toThrow(/budget exhausted/)
    expect(callsJson(f)).toBe(before)
  } finally { f.close() }
})

test('restored limits count historical charges, tokens and time rather than resetting an economic counter', () => {
  const f = fixture(budget({ mode: 'meter-only', maxCalls: 1, maxInputTokens: 7, maxOutputTokens: 8, maxTotalTokens: 15, maxElapsedMs: 99,
    pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, maxEstimatedCost: 0.000023 } }))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  const update = (patch: Partial<CaseBudget>, key: string) => { const old = f.ledger.get('budget-a')!; f.ledger.adjust({ ...old, ...patch }, domainDigest(old), key, 'human', 'Restore audited limits without resetting history') }
  try {
    f.ledger.reserve(attribution('historical'), 100, 100, 10000); f.ledger.dispatch('historical', 'synthetic', 'synthetic')
    clock.mockReturnValue(1099); f.ledger.settle('historical', 7, 8)
    const before = callsJson(f); change(f.ledger, 'limited', 'restore-cumulative')
    expect(() => f.ledger.reserve(attribution('calls'), 0, 0, 0)).toThrow(/budget exhausted/)
    update({ maxCalls: 10, pricing: { ...f.ledger.get('budget-a')!.pricing!, maxEstimatedCost: 1 } }, 'permit-calls')
    expect(() => f.ledger.reserve(attribution('input'), 1, 0, 0)).toThrow(/budget exhausted/)
    update({ maxInputTokens: 100 }, 'permit-input')
    expect(() => f.ledger.reserve(attribution('output'), 0, 1, 0)).toThrow(/budget exhausted/)
    update({ maxOutputTokens: 100 }, 'permit-output')
    expect(() => f.ledger.reserve(attribution('total'), 1, 0, 0)).toThrow(/budget exhausted/)
    update({ maxTotalTokens: 200 }, 'permit-total')
    expect(() => f.ledger.reserve(attribution('elapsed'), 0, 0, 1)).toThrow(/elapsed-time budget exhausted/)
    update({ maxElapsedMs: 1000, pricing: { ...f.ledger.get('budget-a')!.pricing!, maxEstimatedCost: 0.000023 } }, 'restore-price')
    expect(() => f.ledger.reserve(attribution('cost'), 1, 1, 0)).toThrow(/estimated-cost budget exhausted/)
    expect(callsJson(f)).toBe(before)
  } finally { f.close() }
})

test('meter-only records new price snapshots despite older unpriced usage; limited restores the reconciliation gate', () => {
  const f = fixture(budget({ pricing: undefined }))
  try {
    f.ledger.reserve(attribution('unpriced'), 10, 10, 10); f.ledger.dispatch('unpriced', 'synthetic', 'synthetic'); f.ledger.settle('unpriced', 4, 5)
    const oldCall = f.ledger.call('unpriced'), previous = f.ledger.get('budget-a')!, next = budget({ mode: 'meter-only', pricing: { currency: 'EUR', inputPerMillion: 2, outputPerMillion: 3, maxEstimatedCost: 0 } })
    f.ledger.adjust(next, domainDigest(previous), 'meter-pricing', 'human', 'Only estimate future calls; preserve old unknown prices')
    f.ledger.reserve(attribution('priced'), 10, 10, 10); f.ledger.dispatch('priced', 'synthetic', 'synthetic'); f.ledger.settle('priced', 4, 5)
    expect(f.ledger.call('priced')).toMatchObject({ estimatedCost: 0.000023, pricing: next.pricing })
    expect(f.ledger.call('unpriced')).toEqual(oldCall)
    change(f.ledger, 'limited', 'restore-price-cap')
    expect(() => f.ledger.reserve(attribution('needs-reconciliation'), 1, 1, 1)).toThrow(/compatible price estimate/)
  } finally { f.close() }
})

test('meter-only does not run an economic SUM that can overflow despite valid per-call integers', () => {
  const f = fixture(budget({ mode: 'meter-only', maxCalls: 0, maxInputTokens: 0 }))
  try {
    for (let index = 0; index < 1025; index++) f.ledger.reserve(attribution('large-' + index), Number.MAX_SAFE_INTEGER, 0, 0)
    expect(() => f.db.prepare('SELECT SUM(input_tokens) FROM tacit_model_call').get()).toThrow(/integer overflow/)
    expect(f.ledger.reserve(attribution('still-metered'), 1, 0, 0)).toMatchObject({ inputTokens: 1, state: 'reserved' })
    expect(f.ledger.calls('case-a')).toHaveLength(1026)
  } finally { f.close() }
})

test('schema does not accept an implicit unlimited number or unknown mode', () => {
  for (const invalid of [{ mode: 'unlimited' }, { maxCalls: Infinity }, { maxTotalTokens: Number.MAX_SAFE_INTEGER }])
    expect(CaseBudgetSchema.safeParse({ ...budget(), ...invalid }).success).toBe(false)
  expect(CaseBudgetSchema.parse(budget()).mode).toBeUndefined()
})

test('production provider still obeys provider wait while meter-only settles authoritative usage beyond every zero cap', async () => {
  const f = fixture(budget({ mode: 'meter-only', maxCalls: 0, maxInputTokens: 0, maxOutputTokens: 0, maxTotalTokens: 0, maxElapsedMs: 0,
    pricing: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, maxEstimatedCost: 0 } }))
  const config = { apiKey: 'synthetic-no-network-key', provider: 'compatible' as const, protocol: 'responses' as const, model: 'synthetic', apiBase: 'https://example.invalid/v1', timeoutMs: 1000 }
  let requests = 0, forbiddenNetwork = 0; const fetch = globalThis.fetch
  globalThis.fetch = async () => { forbiddenNetwork++; throw new Error('Network forbidden in offline fixture') }
  const adapter = new TacitProviderAdapter({ configuration: () => config, ledger: f.ledger,
    attribution: sessionId => ({ budgetId: 'budget-a', caseId: 'case-a', sessionId }), attachments: { readImage: async () => { throw new Error('No image expected') } },
    transport: async () => { requests++; return new Response(JSON.stringify({ id: 'synthetic-response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
      usage: { input_tokens: 13, output_tokens: 5 } }), { headers: { 'Content-Type': 'application/json' } }) } })
  const options: GenerateOptions = { provider: 'tacit', model: 'synthetic', maxTokens: 50, sessionId: SessionId('synthetic-meter-session'),
    messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic only.' }] })] }
  const collect = async () => { for await (const _chunk of adapter.stream(options)) { /* production pipeline, injected response */ } }
  try {
    const generation = domainDigest([modelEndpoint(config), config.apiKey, config.model])
    f.ledger.waitForProvider(generation, 'ACCOUNT_QUOTA')
    await expect(collect()).rejects.toThrow(/Provider is waiting/)
    expect(requests).toBe(0); expect(f.ledger.calls('case-a')).toEqual([])
    f.ledger.releaseProviderWait(generation, 'human', 'Explicit account recheck')
    await collect()
    expect(requests).toBe(1); expect(forbiddenNetwork).toBe(0)
    expect(f.ledger.calls('case-a')[0]).toMatchObject({ state: 'settled', inputTokens: 13, outputTokens: 5, estimatedCost: 0.000023 })
  } finally { globalThis.fetch = fetch; f.close() }
})
