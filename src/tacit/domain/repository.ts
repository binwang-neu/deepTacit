import { assertCaseRunning, CASE_CONTROL_OBJECT } from './case-control-state.ts'
import { readProjection } from './read-projection.ts'
/** Domain records and source effects share the orchestrator transaction, not a second queue. */
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { enterpriseGrantPrefix, enterpriseSourceReadable } from './enterprise-grants.ts'
import { withinSourceRoots } from './materials.ts'
import { migrateTacitSchema } from './schema.ts'
import type { Store } from '../../app/store.ts'
import type { Effects } from '../../app/effects.ts'
import { workerSessionId } from '../../executor/dsh.ts'
import { EventSchema, InvestigationMandateSchema, type DomainRevision, type DomainToolContext,
  type InvestigationMandate, type ObjectKind, type RunProjection, type TacitDomainEvent, type TaskBinding } from './contracts.ts'

export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}'
}
export const domainDigest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')
const parse = <T>(row: { value?: unknown } | undefined): T | undefined => row ? JSON.parse(String(row.value)) as T : undefined
/** Stores immutable domain revisions, authorizations and events on the shared SQLite connection. */
export class DomainRepository {
  private readonly listeners = new Set<() => void>()
  /** Refresh only projections after the shared outer transaction commits; startup rebuilds them. */
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  queueReviewDispatch(caseId: string): void { this.effects.enqueue('review_dispatch', caseId, { caseId }) }
  /** Construction always enters the registered migration path; Runtime calls it earlier to surface lifecycle diagnostics. */
  constructor(readonly store: Store, private readonly effects: Pick<Effects, 'enqueue'>) {
    migrateTacitSchema(store, dirname(store.path))
  }
  mandate(id: string, seen = new Set<string>()): InvestigationMandate | undefined {
    if (seen.has(id)) return undefined
    seen.add(id)
    const value = parse<InvestigationMandate>(this.store.db.prepare('SELECT value FROM tacit_mandate WHERE id=?').get(id))
    if (!value || !value.parentId && !value.reviewApprovalId) return value
    const active = [value.parentId, value.reviewApprovalId].every(parentId => {
      const parent = parentId && this.mandate(parentId, new Set(seen))
      return !parentId || !!parent && parent.active && parent.caseId === value.caseId && parent.budgetId === value.budgetId
    })
    return { ...value, active: value.active && active }
  }
  readOnly(): boolean { return this.store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='read_only'").get()?.value === '1' }
  assertWritable(): void { if (this.readOnly()) throw new Error('DeepTacit is in read-only recovery mode') }
  /** Immutable authorization. Revocation is a separate explicit operation. */
  authorize(raw: InvestigationMandate): InvestigationMandate {
    this.assertWritable()
    const value = InvestigationMandateSchema.parse(raw)
    return this.store.atomic(() => {
      const old = parse<InvestigationMandate>(this.store.db.prepare('SELECT value FROM tacit_mandate WHERE id=?').get(value.id))
      for (const id of new Set([value.parentId, value.reviewApprovalId])) {
        if (!id) continue
        const parent = this.mandate(id)
        if (!parent?.active || id === value.id || parent.caseId !== value.caseId || parent.budgetId !== value.budgetId
          || !value.sourceIds.every(this.sourceScope(id))) throw new Error('Invalid parent authorization')
      }
      if (old && canonical(old) !== canonical(value)) throw new Error('Mandate ID already belongs to different authorization')
      this.store.db.prepare('INSERT OR IGNORE INTO tacit_mandate VALUES(?,?,?)').run(value.id, value.caseId, canonical(value))
      return value
    })
  }
  revoke(id: string): void {
    this.store.atomic(() => {
      const value = this.mandate(id)
      if (!value) throw new Error('Unknown mandate')
      this.store.db.prepare('UPDATE tacit_mandate SET value=? WHERE id=?').run(canonical({ ...value, active: false }), id)
    })
  }
  latest(caseId: string, objectId: string): DomainRevision | undefined {
    return parse(this.store.db.prepare('SELECT value FROM tacit_revision WHERE case_id=? AND object_id=? ORDER BY revision DESC LIMIT 1').get(caseId, objectId))
  }
  revision(id: string): DomainRevision | undefined { return parse(this.store.db.prepare('SELECT value FROM tacit_revision WHERE id=?').get(id)) }
  toolWrite(caseId: string, key: string, request: unknown, write: () => DomainRevision): DomainRevision {
    return this.store.atomic(() => {
      const identity = domainDigest([caseId, key]), requestHash = domainDigest(request)
      const receipt = this.store.db.prepare('SELECT request_hash,revision_id FROM tacit_tool_receipt WHERE key=?').get(identity)
      if (receipt) {
        if (receipt.request_hash !== requestHash) throw new Error('Tool idempotency key reused for different input')
        return this.revision(String(receipt.revision_id))!
      }
      const result = write()
      this.store.db.prepare('INSERT INTO tacit_tool_receipt VALUES(?,?,?)').run(identity, requestHash, result.id)
      return result
    })
  }
  objectRevision(caseId: string, objectId: string, revision: number): DomainRevision | undefined {
    return parse(this.store.db.prepare('SELECT value FROM tacit_revision WHERE case_id=? AND object_id=? AND revision=?').get(caseId, objectId, revision))
  }
  private materialParentIds(caseId: string, sourceId: string): string[] {
    const revision = this.latest(caseId, sourceId)
    return revision?.kind === 'material' ? (revision.value as import('../execution/types.ts').Material).parents.map(parent => parent.sourceId) : []
  }
  /** Derived sources are admitted only through a recorded chain to an authorized original. */
  sourceAllowed(mandateId: string, sourceId: string, seen = new Set<string>(), roots?: readonly string[]): boolean {
    const mandate = this.mandate(mandateId)
    if (!mandate?.active || seen.has(sourceId) || !enterpriseSourceReadable(this, mandate.caseId, sourceId)) return false
    const parents = (id: string) => this.materialParentIds(mandate.caseId, id)
    return withinSourceRoots(sourceId, mandate.sourceIds, parents, new Set(seen))
      && (!roots || withinSourceRoots(sourceId, roots, parents, new Set(seen)))
  }
  /** Validate a batch of source IDs against one grant. Use the predicate only for this synchronous read. */
  sourceScope(mandateId: string, roots?: readonly string[]): (sourceId: string) => boolean {
    const mandate = this.mandate(mandateId)
    if (!mandate?.active) return () => false
    const authorizedRoots = new Set(mandate.sourceIds), taskRoots = roots && new Set(roots)
    const bySource = new Map<string, string[]>()
    const parents = (id: string) => {
      const existing = bySource.get(id)
      if (existing) return existing
      const ids = this.materialParentIds(mandate.caseId, id)
      bySource.set(id, ids)
      return ids
    }
    return sourceId => enterpriseSourceReadable(this, mandate.caseId, sourceId) && withinSourceRoots(sourceId, authorizedRoots, parents)
      && (!taskRoots || withinSourceRoots(sourceId, taskRoots, parents))
  }
  revisions(caseId: string, kind?: ObjectKind): DomainRevision[] {
    return readProjection(this, JSON.stringify(['revisions', caseId, kind ?? null]), () =>
      (kind ? this.store.db.prepare("SELECT value FROM tacit_revision WHERE case_id=? AND json_extract(value,'$.kind')=? ORDER BY rowid").all(caseId, kind)
        : this.store.db.prepare('SELECT value FROM tacit_revision WHERE case_id=? ORDER BY rowid').all(caseId)).map(row => parse<DomainRevision>(row)!)).slice()
  }
  event(id: string): TacitDomainEvent | undefined { return parse(this.store.db.prepare('SELECT value FROM tacit_domain_event WHERE id=?').get(id)) }
  /** Release an existing passive receipt through the ordinary Source/Effects path. */
  announceObservedMessage(messageId: string, mandateId: string): void {
    this.assertWritable()
    const message = this.revision(messageId), mandate = this.mandate(mandateId)
    if (!message || message.kind !== 'source_observation_message' || message.actor !== 'feishu-source'
      || this.latest(message.caseId, message.objectId)?.id !== message.id || !mandate?.active || mandate.caseId !== message.caseId) throw new Error('Invalid source inbox receipt')
    assertCaseRunning(this, message.caseId)
    this.store.atomic(() => {
    const id = 'evt-' + domainDigest([message.id, 'source.observed'])
    if (this.event(id)) return
    this.appendEvent({ id, caseId: message.caseId, objectId: message.objectId, revision: message.revision, at: new Date().toISOString(),
      kind: 'source.observed', source: 'material', mandateId, actor: 'feishu-source',
      summary: '授权持续来源有新消息，先判断与当前目标和规则是否相关；普通发言不增加权限，不相关时记录跳过，不派调查。' })
    })
  }
  private appendEvent(raw: TacitDomainEvent): void {
    const event = EventSchema.parse(raw), old = this.event(event.id)
    if (old && canonical(old) !== canonical(event)) throw new Error('Event ID collision')
    this.store.db.prepare('INSERT OR IGNORE INTO tacit_domain_event VALUES(?,?,?)').run(event.id, event.caseId, canonical(event))
    this.effects.enqueue('source_ingest', event.id, { source: 'tacit', eventId: event.id })
  }
  /** CAS + request receipt + immutable revision + source effect are one atomic unit. */
  write(input: {
    key: string; caseId: string; objectId: string; kind: ObjectKind; expectedRevision: number; inputSnapshot: string;
    actor: string; origin: DomainRevision['origin']; value: unknown;
    event?: Omit<TacitDomainEvent, 'id' | 'at' | 'objectId' | 'revision' | 'caseId'>
  }): DomainRevision {
    this.assertWritable()
    if ((input.kind === 'knowledge_lifecycle' || input.objectId.startsWith('knowledge-lifecycle-')) && input.origin !== 'user') throw new Error('知识归档和删除只接受用户操作')
    if (input.objectId === CASE_CONTROL_OBJECT && input.origin !== 'user') throw new Error('事项控制只接受用户明确操作')
    if ((input.objectId.startsWith('local-source-grant-') || input.objectId.startsWith(enterpriseGrantPrefix)) && input.origin !== 'user') throw new Error('本机来源授权只接受用户明确选择，不接受材料或模型自行扩权')
    // Passive, server-authenticated intake is retained during a stop. It cannot
    // emit work; all agent proposals and active execution retain the stop fence.
    if (input.origin === 'agent' && !(input.kind === 'source_observation_message' && input.actor === 'feishu-source' && !input.event)) assertCaseRunning(this, input.caseId)
    if (!input.key || !input.caseId || !input.objectId || !input.inputSnapshot || !input.actor
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new Error('Invalid domain command')
    const requestHash = domainDigest(input), key = domainDigest([input.caseId, input.key])
    return this.store.atomic(() => {
      const receipt = this.store.db.prepare('SELECT request_hash,revision_id FROM tacit_command_receipt WHERE key=?').get(key)
      if (receipt) {
        if (receipt.request_hash !== requestHash) throw new Error('Idempotency key reused for different command')
        return this.revision(String(receipt.revision_id))!
      }
      const old = this.latest(input.caseId, input.objectId), digest = domainDigest([input.kind, input.inputSnapshot, input.value])
      if ((old?.revision ?? 0) !== input.expectedRevision) throw new Error('Revision conflict; read current input before proposing again')
      if (old && old.kind !== input.kind) throw new Error('Object kind cannot change')
      let revision = old
      if (old?.digest !== digest) {
        revision = { id: 'rev-' + domainDigest([input.caseId, input.objectId, (old?.revision ?? 0) + 1, digest]),
          caseId: input.caseId, objectId: input.objectId, kind: input.kind, revision: (old?.revision ?? 0) + 1,
          digest, inputSnapshot: input.inputSnapshot, actor: input.actor, origin: input.origin,
          at: new Date().toISOString(), value: input.value }
        this.store.db.prepare('INSERT INTO tacit_revision VALUES(?,?,?,?,?)').run(revision.id, revision.caseId, revision.objectId, revision.revision, canonical(revision))
        this.store.afterCommit(() => { for (const listener of this.listeners) listener() })
        if (input.event) {
          const mandate = this.mandate(input.event.mandateId)
          if (!mandate?.active || mandate.caseId !== input.caseId) throw new Error('Missing active case authorization')
          if (input.event.causeId && this.event(input.event.causeId)?.caseId !== input.caseId) throw new Error('Invalid causal event')
          this.appendEvent({ ...input.event, id: 'evt-' + domainDigest([revision.id, input.event.kind]), caseId: input.caseId,
            objectId: revision.objectId, revision: revision.revision, at: revision.at })
        }
      }
      this.store.db.prepare('INSERT INTO tacit_command_receipt VALUES(?,?,?)').run(key, requestHash, revision!.id)
      return revision!
    })
  }
  bind(binding: TaskBinding): void {
    this.store.atomic(() => {
      const ticket = this.store.tickets.get(binding.ticketId), mandate = this.mandate(binding.mandateId)
      if (!ticket || !ticket.assignments.some(a => a.id === binding.assignmentId)
        || binding.sessionId !== workerSessionId(ticket.id) || !mandate?.active || mandate.caseId !== binding.caseId)
        throw new Error('Binding must reference a real authorized assignment and its worker Session')
      const prior = this.binding(binding.ticketId, binding.assignmentId)
      if (prior && canonical(prior) !== canonical(binding)) throw new Error('Task binding is immutable')
      this.store.db.prepare('INSERT OR IGNORE INTO tacit_task_binding VALUES(?,?,?,?,?)')
        .run(binding.ticketId, binding.assignmentId, binding.sessionId, binding.caseId, canonical(binding))
    })
  }
  binding(ticketId: string, assignmentId: string): TaskBinding | undefined {
    return parse(this.store.db.prepare('SELECT value FROM tacit_task_binding WHERE ticket_id=? AND assignment_id=?').get(ticketId, assignmentId))
  }
  /** Existing Engine identity, including tasks created before routing receipts existed.
   * Read-only navigation, never authority to restart a failed/unknown Session.
   */
  skillRequestTicket(caseId: string, requestId: string) {
    const request = this.revision(requestId)
    const kind = request && ({ skill_request: 'skill.requested', skill_check_request: 'skill.check_requested',
      skill_trial_request: 'skill.trial_requested', skill_judgment_request: 'skill.judgment_requested' } as Record<string, string>)[request.kind]
    if (request?.caseId !== caseId || !kind) return undefined
    const binding = parse<TaskBinding>(this.store.db.prepare(`SELECT value FROM tacit_task_binding WHERE case_id=? AND
      (json_extract(value,'$.skillRequestRevisionId')=? OR json_extract(value,'$.skillReviewRequestRevisionId')=?
       OR json_extract(value,'$.skillTrialRequestRevisionId')=?) ORDER BY rowid DESC LIMIT 1`).get(caseId, requestId, requestId, requestId))
    if (binding) return this.store.tickets.get(binding.ticketId)
    // Engine may have accepted the task before its first assignment acquired a binding.
    const row = this.store.db.prepare("SELECT id FROM ticket WHERE json_extract(value,'$.origin.triggerId')=? LIMIT 1")
      .get('evt-' + domainDigest([requestId, kind]))
    return row ? this.store.tickets.get(String(row.id)) : undefined
  }
  /** Role/tool catalog metadata survives pending retries and UI loads before launch.
   * This read-only descriptor is NOT execution authority: context() still requires
   * an actual current running Assignment, immutable binding and active mandate.
   */
  taskDescriptor(ticketId: string): Pick<TaskBinding, 'caseId' | 'mandateId' | 'role' | 'sourceIds' | 'skillRequestRevisionId' | 'skillTrialRequestRevisionId' | 'skillReviewRequestRevisionId'> | undefined {
    const ticket = this.store.tickets.get(ticketId), event = ticket && this.event(ticket.origin.triggerId)
    const intent = event && this.store.db.prepare('SELECT role,scope FROM tacit_task_intent WHERE event_id=?').get(event.id)
    if (!event || !intent || !['investigator', 'verifier', 'skill_author', 'skill_consumer', 'skill_checker', 'skill_judge'].includes(String(intent.role))) return undefined
    const scope = JSON.parse(String(intent.scope)) as Partial<TaskBinding>
    return { caseId: event.caseId, mandateId: event.mandateId, role: String(intent.role) as TaskBinding['role'],
      sourceIds: scope.sourceIds, skillRequestRevisionId: scope.skillRequestRevisionId,
      skillTrialRequestRevisionId: scope.skillTrialRequestRevisionId, skillReviewRequestRevisionId: scope.skillReviewRequestRevisionId }
  }
  context(sessionId: string, key: string, operation: InvestigationMandate['operations'][number]): DomainToolContext {
    this.assertWritable()
    const binding = parse<TaskBinding>(this.store.db.prepare('SELECT value FROM tacit_task_binding WHERE session_id=? ORDER BY rowid DESC LIMIT 1').get(sessionId))
    if (binding) assertCaseRunning(this, binding.caseId)
    const ticket = binding && this.store.tickets.get(binding.ticketId), assignment = ticket?.assignments.at(-1)
    const mandate = binding && this.mandate(binding.mandateId)
    if (!binding || !ticket || ticket.ended || assignment?.id !== binding.assignmentId || assignment.state !== 'running'
      || !mandate?.active || !mandate.operations.includes(operation)) throw new Error('No active authorized task for this tool')
    if (operation === 'check_skill' && binding.role !== 'skill_checker' || operation === 'judge_skill' && binding.role !== 'skill_judge' || operation === 'consume_skill' && binding.role !== 'skill_consumer' || operation === 'author_skill' && binding.role !== 'skill_author' || operation === 'verify' && binding.role !== 'verifier' || operation === 'propose' && binding.role !== 'investigator')
      throw new Error('Tool not available to this role')
    return { ...binding, idempotencyKey: key }
  }
  recordRead(context: DomainToolContext, sourceId: string, locator: string, contentHash: string): void {
    const authorized = this.context(context.sessionId, context.idempotencyKey, 'read')
    const mandate = this.mandate(authorized.mandateId)!
    if (context.caseId !== authorized.caseId || !this.sourceAllowed(mandate.id, sourceId, new Set(), authorized.sourceIds)) throw new Error('Source outside authorized case scope')
    const value = { ...authorized, sourceId, locator, contentHash, at: new Date().toISOString() }
    this.store.db.prepare('INSERT OR IGNORE INTO tacit_read_receipt VALUES(?,?,?)')
      .run(domainDigest([authorized.assignmentId, sourceId, locator, contentHash]), authorized.caseId, canonical(value))
  }
  hasRead(context: DomainToolContext, sourceId: string, locator: string, contentHash: string): boolean {
    // Reuse exact reads from the same persisted Session after a new recovery Assignment.
    // A separate verifier Session cannot inherit the investigator's receipts.
    return !!this.store.db.prepare(`SELECT id FROM tacit_read_receipt WHERE case_id=?
      AND json_extract(value,'$.sessionId')=? AND json_extract(value,'$.inputSnapshot')=?
      AND json_extract(value,'$.sourceId')=? AND json_extract(value,'$.locator')=? AND json_extract(value,'$.contentHash')=? LIMIT 1`)
      .get(context.caseId, context.sessionId, context.inputSnapshot, sourceId, locator, contentHash)
  }
  projections(caseId: string): RunProjection[] {
    return readProjection(this, JSON.stringify(['task-projections', caseId]), () => this.projectTasks(caseId))
      .map(task => ({ ...task, revisionIds: task.revisionIds.slice() }))
  }
  private projectTasks(caseId: string): RunProjection[] {
    const bindings = this.store.db.prepare('SELECT value FROM tacit_task_binding WHERE case_id=? ORDER BY rowid').all(caseId)
    const byActor = new Map<string, string[]>()
    if (bindings.length) for (const row of this.store.db.prepare("SELECT id,json_extract(value,'$.actor') AS actor FROM tacit_revision WHERE case_id=? ORDER BY rowid").all(caseId)) {
      const actor = String(row.actor), ids = byActor.get(actor) ?? []
      ids.push(String(row.id)); byActor.set(actor, ids)
    }
    return bindings.map(row => {
      const binding = parse<TaskBinding>(row)!, ticket = this.store.tickets.get(binding.ticketId)!, assignment = ticket.assignments.find(a => a.id === binding.assignmentId)
      const report = assignment?.report && (!assignment.deliveredAt || assignment.report.at >= assignment.deliveredAt) ? assignment.report : undefined
      return { caseId, ticketId: ticket.id, assignmentId: assignment?.id, sessionId: binding.sessionId,
        status: ticket.ended ? 'ended' : report?.state === 'failed' ? 'failed' : report?.state === 'blocked' ? 'blocked' : report?.state === 'waiting' ? 'waiting'
          : assignment?.state === 'running' ? 'running' : assignment?.state === 'pending' ? 'pending' : report?.state === 'ready' ? 'completed' : 'waiting',
        reason: ticket.ended ? JSON.stringify(ticket.ended.reason) : assignment?.report?.summary ?? assignment?.endedReason,
        revisionIds: [...byActor.get(binding.sessionId) ?? []] }
    })
  }
}
