/** Case-wide transactional reservations. Unknown billing keeps its reservation after restart. */
import type { Store } from '../../app/store.ts'
import { canonical } from './repository.ts'
import { domainDigest } from './repository.ts'
import { z } from 'zod'
import type { ProviderTerminal } from '../provider-diagnostics.ts'
import type { ContextProjectionReport } from './provider-context.ts'
export const CaseBudgetSchema = z.object({ id: z.string().min(1).max(200), caseId: z.string().min(1).max(200),
  mode: z.enum(['limited', 'meter-only']).optional(),
  maxCalls: z.number().int().min(0).max(10000), maxInputTokens: z.number().int().min(0).max(100000000),
  maxOutputTokens: z.number().int().min(0).max(100000000), maxTotalTokens: z.number().int().min(0).max(100000000).optional(),
  maxElapsedMs: z.number().int().min(0).max(86400000).optional(), maxLinks: z.number().int().min(0).max(2000).optional(),
  maxDepth: z.number().int().min(0).max(5).optional(),
  pricing: z.object({ currency: z.string().min(1).max(16), inputPerMillion: z.number().min(0).max(1000000),
    outputPerMillion: z.number().min(0).max(1000000), maxEstimatedCost: z.number().min(0).max(1000000000) }).strict().optional(),
}).strict()
export type CaseBudget = z.infer<typeof CaseBudgetSchema>
/** An unresolved Session call blocks new charges across all of its case budgets. */
export class UnresolvedProviderCall extends Error {
  constructor(readonly callId: string) { super('Session has an unresolved provider result: ' + callId + '; reconcile or explicitly authorize another charged attempt') }
}
export interface CallAttribution { callId: string; budgetId: string; caseId: string; ticketId?: string; assignmentId?: string; eventId?: string; sessionId: string }
export interface CallReservation extends CallAttribution {
  inputTokens: number; outputTokens: number; state: 'reserved' | 'dispatched' | 'settled' | 'unknown' | 'rejected';
  at: string; provider?: string; model?: string; diagnostic?: unknown
  request?: { protocol: string; endpoint: string; digest: string; generation?: string; policyEvents: { path: string; rule: string }[]
    modelParameters?: { contextWindow?: number; maxOutputTokens?: number; reasoningEffort?: string };
    transport?: 'network' | 'injected'; imageHashes?: string[]; toolResultCount?: number; contextProjection?: ContextProjectionReport
    wireBytes?: number; inputItems?: number; toolDefinitions?: number }
  result?: { digest: string; responseId?: string; tools: { name: string; callId: string }[] }
  completionStatus?: 'incomplete' | 'failed'
  outputReservationUnknown?: boolean
  settledAt?: string
  retryAuthorization?: { actor: string; reason: string; at: string; grantRevisionId?: string }
  elapsedMs?: number; dispatchedAt?: number
  estimatedCost?: number; pricing?: CaseBudget['pricing']
}
/** Local protocol fixtures and older/incomplete receipts cannot close real-model gates. */
export function realModelCall(call: CallReservation): boolean {
  try {
    const url = new URL(call.request!.endpoint)
    return call.state === 'settled' && !call.completionStatus && call.request?.transport === 'network' && url.protocol === 'https:'
      && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !/\.(invalid|test|localhost)$/.test(url.hostname)
      && (!['xai', 'trustedtunnel'].includes(call.provider ?? '') || call.request.protocol === 'responses')
      && /^[a-f0-9]{64}$/.test(call.result?.digest ?? '') && Number.isFinite(Date.parse(call.settledAt ?? ''))
  } catch { return false }
}
const number = (value: number) => Number.isSafeInteger(value) && value >= 0
/** Serializes case-wide model reservations and retains uncertain provider charges. */
export class BudgetLedger {
  constructor(private readonly store: Store) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS tacit_budget(id TEXT PRIMARY KEY,case_id TEXT NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tacit_model_call(id TEXT PRIMARY KEY,budget_id TEXT NOT NULL,state TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,output_tokens INTEGER NOT NULL,value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tacit_call_budget ON tacit_model_call(budget_id,state);
      CREATE INDEX IF NOT EXISTS tacit_call_case ON tacit_model_call(json_extract(value,'$.caseId'));
      CREATE INDEX IF NOT EXISTS tacit_call_session ON tacit_model_call(json_extract(value,'$.sessionId'));
      CREATE INDEX IF NOT EXISTS tacit_recent_transport_failure ON tacit_model_call(
        json_extract(value,'$.request.generation'),json_extract(value,'$.diagnostic.transportFailedAt'))
        WHERE json_extract(value,'$.diagnostic.transportFailedAt') IS NOT NULL;`)
    store.db.exec('CREATE TABLE IF NOT EXISTS tacit_provider_wait(generation TEXT PRIMARY KEY,value TEXT NOT NULL)')
    store.db.exec('CREATE TABLE IF NOT EXISTS tacit_budget_adjustment(id TEXT PRIMARY KEY,value TEXT NOT NULL)')
  }
  configure(budget: CaseBudget): void { this.writeBudget(budget, false) }
  private writeBudget(budget: CaseBudget, auditedModeChange: boolean): void {
    CaseBudgetSchema.parse(budget)
    if (!budget.id || !budget.caseId || !number(budget.maxCalls) || !number(budget.maxInputTokens) || !number(budget.maxOutputTokens)
      || budget.maxTotalTokens !== undefined && !number(budget.maxTotalTokens))
      throw new Error('Invalid case budget')
    this.store.atomic(() => {
      const old = this.get(budget.id)
      if (old && old.caseId !== budget.caseId) throw new Error('Budget cannot move to another case')
      if (old && !auditedModeChange && (old.mode ?? 'limited') !== (budget.mode ?? 'limited'))
        throw new Error('Budget mode changes require an audited adjustment')
      this.store.db.prepare('INSERT INTO tacit_budget VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
        .run(budget.id, budget.caseId, canonical(budget))
    })
  }
  /** Human-only audited CAS; changing a cap never restarts a task or erases charges. */
  adjust(budget: CaseBudget, expectedDigest: string, key: string, actor: string, reason: string): CaseBudget {
    return this.store.atomic(() => {
      const id = domainDigest([budget.id, key]), request = domainDigest([budget, expectedDigest, actor, reason])
      const receipt = this.store.db.prepare('SELECT value FROM tacit_budget_adjustment WHERE id=?').get(id)
      if (receipt) {
        const value = JSON.parse(String(receipt.value))
        if (value.request !== request) throw new Error('Budget adjustment key reused')
        return value.budget
      }
      const previous = this.get(budget.id)
      if (!previous || domainDigest(previous) !== expectedDigest || !key.trim() || !actor.trim() || !reason.trim())
        throw new Error('Budget changed or adjustment attribution is missing')
      this.writeBudget(budget, true)
      this.store.db.prepare('INSERT INTO tacit_budget_adjustment VALUES(?,?)').run(id,
        canonical({ request, budget, previous, actor, reason, at: new Date().toISOString() }))
      return budget
    })
  }
  get(id: string): CaseBudget | undefined {
    const row = this.store.db.prepare('SELECT value FROM tacit_budget WHERE id=?').get(id)
    return row && JSON.parse(String(row.value)) as CaseBudget
  }
  /** Retained case budgets, including unused budgets with no model call yet. */
  forCase(caseId: string): CaseBudget[] {
    return this.store.db.prepare('SELECT value FROM tacit_budget WHERE case_id=? ORDER BY rowid')
      .all(caseId).map(row => JSON.parse(String(row.value)) as CaseBudget)
  }
  call(id: string): CallReservation | undefined {
    const row = this.store.db.prepare('SELECT value FROM tacit_model_call WHERE id=?').get(id)
    return row && JSON.parse(String(row.value)) as CallReservation
  }
  calls(caseId: string): CallReservation[] {
    return this.store.db.prepare("SELECT value FROM tacit_model_call WHERE json_extract(value,'$.caseId')=? ORDER BY rowid")
      .all(caseId).map(row => JSON.parse(String(row.value)) as CallReservation)
  }
  /** Preserve cross-case unknown-call protection without loading unrelated Session histories. */
  sessionCalls(sessionId: string, states?: readonly CallReservation['state'][]): CallReservation[] {
    if (states?.length === 0) return []
    const filter = states ? ' AND state IN (' + states.map(() => '?').join(',') + ')' : ''
    return this.store.db.prepare("SELECT value FROM tacit_model_call WHERE json_extract(value,'$.sessionId')=?" + filter + ' ORDER BY rowid')
      .all(sessionId, ...(states ?? [])).map(row => JSON.parse(String(row.value)) as CallReservation)
  }
  providerWait(generation: string): { reason: string; until?: number; retryAfterCapped?: boolean } | undefined {
    const row = this.store.db.prepare('SELECT value FROM tacit_provider_wait WHERE generation=?').get(generation)
    const value = row && JSON.parse(String(row.value)) as { reason: string; until?: number; retryAfterCapped?: boolean; at?: string }
    if (!value) return
    // Earlier hosts incorrectly used the diagnostic's capped delay as an exact reset.
    // Recover only the wait belonging to that same latest rejection; never shorten a provider delay.
    if (value.reason === 'RATE_LIMIT' && value.until && value.retryAfterCapped === undefined) {
      const latest = this.store.db.prepare("SELECT value FROM tacit_model_call WHERE state='rejected' AND json_extract(value,'$.request.generation')=? ORDER BY rowid DESC LIMIT 1").get(generation)
      const call = latest && JSON.parse(String(latest.value)) as CallReservation
      const diagnostic = call?.diagnostic as { retryAfterCapped?: boolean } | undefined
      const ended = (call?.dispatchedAt ?? NaN) + (call?.elapsedMs ?? NaN), recorded = Date.parse(value.at ?? '')
      if (diagnostic?.retryAfterCapped && recorded >= ended && recorded - ended < 10000) value.retryAfterCapped = true
    }
    if (value.retryAfterCapped) return { reason: value.reason, retryAfterCapped: true }
    return !value.until || value.until > Date.now() ? value : undefined
  }
  waitForProvider(generation: string, reason: string, until?: number, retryAfterCapped?: boolean): void {
    this.store.db.prepare('INSERT INTO tacit_provider_wait VALUES(?,?) ON CONFLICT(generation) DO UPDATE SET value=excluded.value')
      .run(generation, canonical({ reason, ...(retryAfterCapped ? { retryAfterCapped: true } : { until }), at: new Date().toISOString() }))
  }
  deferUnstableProvider(generation: string): number | undefined {
    return this.store.atomic(() => {
      const now = Date.now(), wait = this.providerWait(generation)
      if (wait) return wait.reason === 'TRANSPORT_COOLDOWN' && wait.until ? Math.max(500, wait.until - now) : undefined
      const recent = this.store.db.prepare(`SELECT id FROM tacit_model_call WHERE state IN ('unknown','rejected')
        AND json_extract(value,'$.request.generation')=?
        AND json_extract(value,'$.diagnostic.transportFailedAt') IS NOT NULL
        AND json_extract(value,'$.diagnostic.transportFailedAt')>=? LIMIT 2`).all(generation, now - 30_000)
      if (recent.length < 2) return
      this.waitForProvider(generation, 'TRANSPORT_COOLDOWN', now + 25_000)
      return 25_000
    })
  }
  releaseProviderWait(generation: string, actor: string, reason: string): void {
    if (!actor.trim() || !reason.trim()) throw new Error('An actor and explicit recheck reason are required')
    this.store.db.prepare('UPDATE tacit_provider_wait SET value=? WHERE generation=?')
      .run(canonical({ reason: 'Explicit provider recheck', until: Date.now(), actor, operatorReason: reason }), generation)
  }
  /** Check the same case limits without reserving or modifying the ledger. */
  checkBudgetCapacity(budgetId: string, caseId: string, inputTokens: number, outputTokens: number, elapsedMs: number) {
    const budget = this.get(budgetId)
    if (!budget || budget.caseId !== caseId) throw new Error('No case budget')
    const estimatedCost = budget.pricing && (inputTokens * budget.pricing.inputPerMillion + outputTokens * budget.pricing.outputPerMillion) / 1000000
    // Meter-only skips economic admission, not metering, attribution or unknown-result safety above.
    if (budget.mode !== 'meter-only') {
      const elapsed = this.calls(caseId).filter(call => call.budgetId === budget.id).reduce((sum, call) => sum + (call.elapsedMs ?? 0), 0)
      if (budget.maxElapsedMs !== undefined && elapsed + elapsedMs > budget.maxElapsedMs) throw new Error('Case elapsed-time budget exhausted; explicit adjustment is required')
      if (budget.pricing) {
        const charged = this.calls(caseId).filter(call => call.budgetId === budget.id)
        if (charged.some(call => call.state !== 'rejected' && (!call.pricing || call.pricing.currency !== budget.pricing!.currency)))
          throw new Error('Earlier calls have no compatible price estimate; reconcile before enabling a cost cap')
        if (charged.reduce((sum, call) => sum + (call.estimatedCost ?? 0), 0) + estimatedCost! > budget.pricing.maxEstimatedCost)
          throw new Error('Case estimated-cost budget exhausted; explicit adjustment is required')
      }
      const used = this.store.db.prepare('SELECT COUNT(*) calls,COALESCE(SUM(input_tokens),0) i,COALESCE(SUM(output_tokens),0) o FROM tacit_model_call WHERE budget_id=?').get(budget.id)!
      if (Number(used.calls) + 1 > budget.maxCalls || Number(used.i) + inputTokens > budget.maxInputTokens
        || Number(used.o) + outputTokens > budget.maxOutputTokens
        || budget.maxTotalTokens !== undefined && Number(used.i) + Number(used.o) + inputTokens + outputTokens > budget.maxTotalTokens)
        throw new Error('Case budget exhausted; explicit budget adjustment is required')
    }
    return { budget, estimatedCost }
  }
  reserve(attribution: CallAttribution, inputTokens: number, outputTokens: number, elapsedMs = 0): CallReservation {
    if (!number(inputTokens) || !number(outputTokens) || !number(elapsedMs) || !attribution
      || ![attribution.callId, attribution.budgetId, attribution.caseId, attribution.sessionId].every(value => typeof value === 'string' && value.length)
      || !Object.values(attribution).every(value => typeof value === 'string' && value.length))
      throw new Error('Invalid call reservation')
    return this.store.atomic(() => {
      if (this.call(attribution.callId)) throw new Error('Model call ID already reserved; never replay an uncertain dispatch')
      // A shared coordinator changes case attribution. Its unresolved request must
      // not become retryable merely by routing an event from another case/budget.
      const uncertain = this.store.db.prepare("SELECT value FROM tacit_model_call WHERE state='unknown'").all()
        .map(row => JSON.parse(String(row.value)) as CallReservation).find(call => call.sessionId === attribution.sessionId && !call.retryAuthorization)
      if (uncertain) throw new UnresolvedProviderCall(uncertain.callId)
      const { budget, estimatedCost } = this.checkBudgetCapacity(attribution.budgetId, attribution.caseId, inputTokens, outputTokens, elapsedMs)
      const value: CallReservation = { ...attribution, inputTokens, outputTokens, elapsedMs, estimatedCost, pricing: budget.pricing, state: 'reserved', at: new Date().toISOString() }
      this.store.db.prepare('INSERT INTO tacit_model_call VALUES(?,?,?,?,?,?)')
        .run(value.callId, value.budgetId, value.state, inputTokens, outputTokens, canonical(value))
      return value
    })
  }
  dispatch(id: string, provider: string, model: string, request?: CallReservation['request']): void {
    this.transition(id, ['reserved'], value => ({ ...value, state: 'dispatched', dispatchedAt: Date.now(), provider, model, ...request ? { request, ...(request.modelParameters && request.modelParameters.maxOutputTokens === undefined ? { outputReservationUnknown: true, estimatedCost: undefined } : {}) } : {} }))
  }
  settle(id: string, inputTokens: number, outputTokens: number, result?: CallReservation['result']): void {
    if (!number(inputTokens) || !number(outputTokens)) throw new Error('Invalid provider usage')
    this.transition(id, ['dispatched'], value => ({ ...value, state: 'settled', settledAt: new Date().toISOString(), ...result ? { result } : {}, elapsedMs: Date.now() - (value.dispatchedAt ?? Date.now()), inputTokens, outputTokens,
      estimatedCost: value.pricing && (inputTokens * value.pricing.inputPerMillion + outputTokens * value.pricing.outputPerMillion) / 1000000 }))
  }
  terminal(id: string, terminal: ProviderTerminal, transport: unknown): void {
    // Execution outcome and authoritative billing are committed together; no transient success state.
    this.transition(id, ['dispatched'], value => ({ ...value,
      state: terminal.usage ? 'settled' : 'unknown', completionStatus: terminal.status,
      ...(terminal.usage ? { settledAt: new Date().toISOString(), inputTokens: terminal.usage.inputTokens,
        outputTokens: terminal.usage.outputTokens, elapsedMs: Date.now() - (value.dispatchedAt ?? Date.now()),
        estimatedCost: value.pricing && (terminal.usage.inputTokens * value.pricing.inputPerMillion + terminal.usage.outputTokens * value.pricing.outputPerMillion) / 1000000 } : {}),
      diagnostic: { terminal, transport } }))
  }
  unknown(id: string, diagnostic?: unknown): void {
    this.transition(id, ['dispatched'], value => ({ ...value, state: 'unknown', diagnostic }))
  }
  reject(id: string, diagnostic?: unknown): void {
    this.transition(id, ['reserved', 'dispatched'], value => ({ ...value, state: 'rejected', elapsedMs: value.dispatchedAt ? Date.now() - value.dispatchedAt : 0,
      estimatedCost: value.pricing ? 0 : undefined, inputTokens: 0, outputTokens: 0, diagnostic }))
  }
  /** Human authorization, directly or by an exact bounded human grant. Usage stays unknown. */
  authorizeUnknownRetry(id: string, actor: string, reason: string, grantRevisionId?: string): void {
    if (!actor.trim() || !reason.trim()) throw new Error('An explicit actor and reason are required')
    this.transition(id, ['unknown'], value => {
      if (value.retryAuthorization) throw new Error('Unknown call retry already authorized')
      return { ...value, retryAuthorization: { actor, reason, at: new Date().toISOString(), ...(grantRevisionId ? { grantRevisionId } : {}) } }
    })
  }
  /** Run only after acquiring the host's exclusive state lock. */
  recover(): void {
    this.store.atomic(() => {
      const rows = this.store.db.prepare("SELECT id FROM tacit_model_call WHERE state IN ('reserved','dispatched')").all()
      for (const row of rows) {
        const id = String(row.id), value = this.call(id)!
        if (value.state === 'reserved') this.reject(id, { reason: 'Host stopped before dispatch' })
        else this.unknown(id, { reason: 'Host stopped with no durable provider result' })
      }
    })
  }
  private transition(id: string, allowed: CallReservation['state'][], change: (value: CallReservation) => CallReservation): void {
    this.store.atomic(() => {
      const old = this.call(id)
      if (!old || !allowed.includes(old.state)) throw new Error('Invalid model call state transition')
      const value = change(old)
      this.store.db.prepare('UPDATE tacit_model_call SET state=?,input_tokens=?,output_tokens=?,value=? WHERE id=?')
        .run(value.state, value.inputTokens, value.outputTokens, canonical(value), id)
    })
  }
}
