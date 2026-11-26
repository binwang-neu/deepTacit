import { feishuKind } from '../../sources/feishu.ts'
import { assertCaseRunning, caseIsStopped } from './case-control-state.ts'
import { KV } from '../../kv.ts'
/** Case-scoped subscriptions ride the existing Feishu Source; no polling or retry loop lives here. */
import { z } from 'zod'
import type { Runtime } from '../../app/runtime.ts'
import type { Trigger } from '../../core/index.ts'
import { currentDelegation, delegationForEvent } from './delegation.ts'
import { domainDigest, type DomainRepository } from './repository.ts'
import { serverLinkOptions } from './link-access.ts'
import type { DomainCommands } from './commands.ts'
import type { Material } from '../execution/types.ts'
import { safeText } from '../data-policy.ts'
import { caseImpact, invalidateDependents, revisionDependencies, traceImpact } from './impact.ts'
import type { DomainRevision } from './contracts.ts'
import { investigationCoverage } from './coverage.ts'
import { LinkFailure } from '../execution/link-network.ts'
import { linkDiagnostic } from '../execution/links.ts'
import { coordinatorSessions } from './coordinator.ts'

const id = z.string().min(1).max(200)
const ObservationV1 = z.object({ schema: z.literal('deeptacit.source-observation.v1'), provider: z.literal('feishu'),
  chatId: z.string().regex(/^oc_[A-Za-z0-9_-]+$/), anchor: z.string(), delegationRevisionId: id,
  state: z.enum(['active', 'pending', 'paused', 'disconnected']), identity: z.string(), reason: z.string(),
  coverage: z.literal('received-events-only; history-is-permission-dependent'), verifiedMaterialRevisionId: id }).strict()
const ObservationV2 = ObservationV1.omit({ schema: true, verifiedMaterialRevisionId: true }).extend({
  schema: z.literal('deeptacit.source-observation.v2'),
  coverageState: z.enum(['complete', 'partial', 'unknown']),
  coverageFrom: z.string().datetime().optional(), coverageTo: z.string().datetime().optional(), coverageCursor: z.string().max(1000).optional(),
  lastHistoryAttemptRevisionId: id.optional(),
  verifiedMaterialRevisionId: id.optional(),
  verifiedConnectionTestId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
}).strict().refine(value => !!(value.verifiedMaterialRevisionId || value.verifiedConnectionTestId), 'Missing verified Feishu anchor')
export const ObservationSchema = z.union([ObservationV1, ObservationV2])
export type Observation = z.infer<typeof ObservationV2>
const normalizedObservation = (raw: unknown): Observation => {
  const value = ObservationSchema.parse(raw)
  return value.schema === 'deeptacit.source-observation.v2' ? value : { ...value, schema: 'deeptacit.source-observation.v2', coverageState: 'unknown' }
}

export const ObservationAssessment = z.object({
  changeKind: z.enum(['new_knowledge', 'support', 'correction', 'counterexample', 'unrelated', 'duplicate', 'undetermined']),
  relatedRevisionIds: z.array(id).max(200).default([]), evidenceRevisionIds: z.array(id).max(200).default([]),
  rationale: z.string().trim().min(1).max(4000), unresolvedQuestions: z.array(z.string().trim().min(1).max(1000)).max(50).default([]),
}).strict()
export const ObservationAction = z.object({ eventId: id, action: z.enum(['acquire', 'skip']), reason: z.string().trim().min(1).max(2000),
  assessment: ObservationAssessment.optional() }).strict()
export const ObservationRecoveryAction = z.object({ eventId: id, observationObjectId: id }).strict()
const ObservedMessageV1 = z.object({ schema: z.literal('deeptacit.observed-message.v1'), triggerId: id,
  chatId: z.string().regex(/^oc_[A-Za-z0-9_-]+$/), messageId: z.string().regex(/^om_[A-Za-z0-9_-]+$/), sourceRevisionId: id,
  text: z.string(), at: z.string().datetime(), evidenceOnly: z.literal(true), acquired: z.literal(false) }).strict()
const ObservedMessageV2 = z.object({ schema: z.literal('deeptacit.observed-message.v2'), triggerId: id,
  chatId: z.string().regex(/^oc_[A-Za-z0-9_-]+$/), messageId: z.string().regex(/^om_[A-Za-z0-9_-]+$/), sourceRevisionId: id,
  contentVersion: z.string().min(1).max(200), contentDigest: z.string().regex(/^[a-f0-9]{64}$/), summary: z.string(), summaryTruncated: z.boolean(),
  hasImagesOrAttachments: z.boolean(), duplicateOfRevisionId: id.optional(), receivedAt: z.string().datetime(), businessAt: z.string().datetime(),
  evidenceOnly: z.literal(true), acquired: z.literal(false) }).strict()
export const ObservedMessageSchema = z.union([ObservedMessageV1, ObservedMessageV2])
type ObservedMessage = z.infer<typeof ObservedMessageV2>
const normalizedObservedMessage = (raw: unknown): ObservedMessage => {
  const value = ObservedMessageSchema.parse(raw)
  if (value.schema === 'deeptacit.observed-message.v2') return value
  const text = safeText(value.text), contentDigest = domainDigest(text)
  return { schema: 'deeptacit.observed-message.v2', triggerId: value.triggerId, chatId: value.chatId, messageId: value.messageId,
    sourceRevisionId: value.sourceRevisionId, contentVersion: contentDigest, contentDigest, summary: text, summaryTruncated: false,
    hasImagesOrAttachments: /(?:image_key|file_key|img_[a-z0-9_-]+|file_[a-z0-9_-]+|merge_forward|合并转发)/i.test(text),
    receivedAt: value.at, businessAt: value.at, evidenceOnly: true, acquired: false }
}
const observationChangeLabels = { support: '补充依据', correction: '更正', counterexample: '反例' } as const
export interface ObservationAcquisition {
  result: { revisionId: string; unchanged?: boolean }; materialRevisionIds: string[]; targetRevisionIds?: string[]
}
export function observationAcquisition(revision: DomainRevision | undefined): ObservationAcquisition | undefined {
  return revision?.kind === 'source_observation_review' ? (revision.value as { acquisition?: ObservationAcquisition }).acquisition : undefined
}
export function observations(repository: DomainRepository, caseId: string) {
  return [...new Map(repository.revisions(caseId, 'source_observation').map(item => [item.objectId, item])).values()]
    .map(revision => ({ revision, value: normalizedObservation(revision.value) }))
}
/** Capability is resolved independently of the model; do not confuse env credentials with a live bot Source. */
export const observationCapability = (runtime: Runtime, chatId: string) => feishuCapability(runtime, chatId, true)
/** Official history acquisition does not promise unmentioned future events. */
export const feishuReadCapability = (runtime: Runtime, chatId: string) => feishuCapability(runtime, chatId, false)
function feishuCapability(runtime: Runtime, chatId: string, observe: boolean, requireOnline = true) {
  const source = runtime.sources?.instance('feishu'), config = source?.config as { directMessages?: boolean; chats?: { chatId: string; listen: string }[] } | undefined
  const bot = runtime.deployment?.feishu
  if (!source?.enabled || !bot) return { ready: false, identity: '尚无已验证的常驻机器人连接', reason: '官方消息读取凭据与常驻事件来源是两种能力；需配置获授权的机器人 Source。' }
  const app = serverLinkOptions(runtime.machine.stateDir).options.app
  if (!app || app.id !== bot.appId) return { ready: false, identity: bot.name || '已配置机器人', reason: '事件连接与服务端读取身份尚未验证一致；不能混用不同应用的权限。' }
  if (requireOnline && runtime.health?.feishu?.state !== 'ready') return { ready: false, identity: bot.name, reason: '机器人连接未就绪，正在自动重连；新消息尚未确认收妥。可重试连接，已有材料保留。' }
  const explicit = config?.chats?.find(item => item.chatId === chatId)
  // Direct grants are checked at each authenticated event; group grants require all-message scope.
  if (explicit && (explicit.listen === 'none' || observe && explicit.listen !== 'all')) return { ready: false, identity: bot.name, reason: '该群当前仅接收 @ 消息，不能承诺持续读取全部业务讨论。' }
  const knownDirect = runtime.context?.(feishuKind).state.get(KV.feishu.chats)?.[chatId] === true
  if (!explicit && (!config?.directMessages || !knownDirect)) return { ready: false, identity: bot.name, reason: '来源未启用群或私聊接收；不扩大 Source 配置。' }
  return { ready: true, identity: bot.name || '已验证机器人身份', reason: '仅收集当前授权范围内实际收到的新事件；历史仅以官方接口实际返回范围为准。' }
}
/** The test receipt is supplied only after the same official reader verifies the anchor. */
export function connectReadObservation(runtime: Runtime, repository: DomainRepository, caseId: string, sourceInput: string, verifiedConnectionTestId?: string) {
  const delegation = currentDelegation(repository, caseId)
  if (!delegation?.value.observeInputs?.includes(sourceInput)) return
  const match = /^feishu(?:-chat)?:(oc_[A-Za-z0-9_-]+):(om_[A-Za-z0-9_-]+)$/.exec(sourceInput)
  if (!match) return
  const objectId = 'observe-' + domainDigest(['feishu', match[1]]), old = repository.latest(caseId, objectId)
  const previous = old && normalizedObservation(old.value)
  if (previous && ['paused', 'disconnected'].includes(previous.state)) return old
  const revisions = repository.revisions(caseId, 'material')
  const source = revisions.findLast(item => (item.value as Material).remote?.chatId === match[1] && (item.value as Material).remote?.messageId === match[2] && !(item.value as Material).remote?.resourceKey)
  if (verifiedConnectionTestId) {
    const test = runtime.store.get(KV.feishu.connectionTest(verifiedConnectionTestId))
    if (!test?.received || test.appId !== runtime.deployment?.feishu?.appId || test.received.chatId !== match[1] || test.received.messageId !== match[2])
      throw new Error('飞书收件验证与当前会话不一致')
  }
  const proof = verifiedConnectionTestId ?? (previous?.anchor === sourceInput ? previous.verifiedConnectionTestId : undefined)
  if (!source && !proof) throw new Error('持续来源尚无成功取得的官方消息原件')
  if (!proof && (source?.value as Material | undefined)?.coverage === 'permission_required') return
  const historySource = revisions.findLast(item => !(item.value as Material).historical
    && (item.value as Material).paths?.includes('feishu-chat://' + match[1]))
  const businessTimes = revisions.filter(item => (item.value as Material).remote?.chatId === match[1])
    .flatMap(item => (item.value as Material).regions.map(region => region.businessTime)).filter((value): value is string => !!value).sort()
  const capability = observationCapability(runtime, match[1]!), snapshot = source?.id ?? proof!
  const historyReadable = historySource && (historySource.value as Material).coverage !== 'permission_required'
  return repository.write({ key: 'observe-connect-' + domainDigest([delegation.revision.id, snapshot, proof, historySource?.id, capability]), caseId, objectId, kind: 'source_observation',
    expectedRevision: old?.revision ?? 0, inputSnapshot: snapshot, origin: 'agent', actor: 'delegation-coordinator',
    value: ObservationV2.parse({ schema: 'deeptacit.source-observation.v2', provider: 'feishu', chatId: match[1], anchor: sourceInput,
      delegationRevisionId: delegation.revision.id, state: capability.ready ? 'active' : 'pending', identity: capability.identity, reason: capability.reason,
      coverage: 'received-events-only; history-is-permission-dependent', coverageState: historyReadable ? 'partial' : 'unknown',
      ...(businessTimes.length ? { coverageFrom: businessTimes[0], coverageTo: businessTimes.at(-1) } : {}),
      ...(historySource ? { lastHistoryAttemptRevisionId: historySource.id } : {}),
      ...(source ? { verifiedMaterialRevisionId: source.id } : {}), ...(proof ? { verifiedConnectionTestId: proof } : {}) }) })
}
/** Invoked only by the existing authenticated Source consumer, after normal Source ingestion. */
export function captureSubscribedTrigger(runtime: Runtime, repository: DomainRepository, trigger: Trigger): boolean {
  if (trigger.source !== 'feishu' || !runtime.sources.scope(trigger).listened) return false
  const caseIds = [...new Set(repository.store.db.prepare("SELECT case_id FROM tacit_revision WHERE json_extract(value,'$.kind')='source_observation'").all().map(row => String(row.case_id)))]
  const subscribed = caseIds.some(caseId => {
    const delegation = currentDelegation(repository, caseId)
    return !!delegation && !!repository.mandate(delegation.value.mandateId)?.active
      && observations(repository, caseId).some(watch => ['active', 'paused'].includes(watch.value.state) && watch.value.chatId === trigger.meta.chatId)
  })
  if (!subscribed) return false
  // Source-bound messages are evidence, not a second unscoped chat command.
  // Saving and case receipts commit together before the history cursor advances.
  repository.store.atomic(() => { runtime.store.triggers.save(trigger); recordObservedTrigger(runtime, repository, trigger) })
  return true
}

export function recordObservedTrigger(runtime: Runtime, repository: DomainRepository, trigger: Trigger, onlyCase?: string) {
  if (trigger.source !== 'feishu' || !runtime.sources.scope(trigger).listened || !/^om_[A-Za-z0-9_-]+$/.test(String(trigger.meta.messageId ?? ''))) return
  const caseIds = [...new Set(repository.store.db.prepare("SELECT case_id FROM tacit_revision WHERE json_extract(value,'$.kind')='source_observation'").all().map(row => String(row.case_id)))]
  for (const caseId of caseIds) {
    if (onlyCase && caseId !== onlyCase) continue
    const delegation = currentDelegation(repository, caseId)
    if (!delegation || !repository.mandate(delegation.value.mandateId)?.active) continue
    const watch = observations(repository, caseId).find(item => item.value.state === 'active' && item.value.chatId === trigger.meta.chatId)
    // The caller is the authenticated Source. A transient health warning must not
    // discard an already received event. Identity, source scope and grants still apply.
    if (!watch || !feishuCapability(runtime, watch.value.chatId, true, false).ready) continue
    const config = runtime.sources.instance('feishu')?.config as { chats?: { chatId: string; listen: string }[] }
    if (trigger.meta.direct !== true && !config.chats?.some(item => item.chatId === trigger.meta.chatId && item.listen === 'all')) continue
    const caseMandate = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
    if (!caseMandate || !repository.mandate(caseMandate)?.active) continue
    const content = safeText(trigger.text), contentDigest = domainDigest(content)
    const versionHint = [trigger.meta.updateTime, trigger.meta.updatedAt, trigger.meta.editTime].find(value => typeof value === 'string' || typeof value === 'number')
    const contentVersion = String(versionHint ?? contentDigest)
    const objectId = 'observed-' + domainDigest([watch.revision.objectId, trigger.meta.chatId, trigger.meta.messageId]), old = repository.latest(caseId, objectId)
    if (old) {
      const previous = normalizedObservedMessage(old.value)
      if (previous.contentDigest === contentDigest) { dispatchObservedMessage(runtime, repository, caseId, old); continue }
      if (/^\d+$/.test(previous.contentVersion) && /^\d+$/.test(contentVersion) && Number(previous.contentVersion) > Number(contentVersion)) continue
    }
    const messageText = content.toLowerCase()
    const hasImagesOrAttachments = /(?:image_key|file_key|img_[a-z0-9_-]+|file_[a-z0-9_-]+|merge_forward|合并转发)/i.test(messageText)
    const watchRevisionIds = new Set(repository.revisions(caseId, 'source_observation').filter(item => item.objectId === watch.revision.objectId).map(item => item.id))
    const priorMessages = repository.revisions(caseId, 'source_observation_message')
    const duplicate = !old && priorMessages.findLast(item => {
      const value = item.value as { sourceRevisionId?: string; contentDigest?: string }
      return !!value.sourceRevisionId && watchRevisionIds.has(value.sourceRevisionId) && value.contentDigest === contentDigest
    })
    const value = ObservedMessageV2.parse({ schema: 'deeptacit.observed-message.v2', triggerId: trigger.id, chatId: trigger.meta.chatId, messageId: trigger.meta.messageId,
      sourceRevisionId: watch.revision.id, contentVersion, contentDigest, summary: content.slice(0, 8000), summaryTruncated: content.length > 8000,
      hasImagesOrAttachments, ...(duplicate ? { duplicateOfRevisionId: duplicate.id } : {}), receivedAt: new Date().toISOString(), businessAt: trigger.at,
      evidenceOnly: true, acquired: false })
    const digest = domainDigest({ chatId: value.chatId, messageId: value.messageId, contentVersion, contentDigest })
    // Backfill may encounter an older raw version after a newer receipt was
    // saved. Preserve both histories without reverting the current message.
    const priorVersion = priorMessages.findLast(item => item.objectId === objectId && item.inputSnapshot === digest)
    if (priorVersion) continue
    repository.store.atomic(() => {
      const message = repository.write({ key: 'observe-receive-' + digest, caseId, objectId, kind: 'source_observation_message', expectedRevision: old?.revision ?? 0,
        inputSnapshot: digest, actor: 'feishu-source', origin: 'agent', value })
      dispatchObservedMessage(runtime, repository, caseId, message)
    })
  }
}

function dispatchObservedMessage(runtime: Runtime, repository: DomainRepository, caseId: string, message: import('./contracts.ts').DomainRevision) {
  const delegation = currentDelegation(repository, caseId), value = normalizedObservedMessage(message.value)
  if (caseIsStopped(repository, caseId) || delegation?.value.state !== 'active' || value.duplicateOfRevisionId) return
  const watch = observations(repository, caseId).find(item => item.revision.objectId === repository.revision(value.sourceRevisionId)?.objectId)
  if (watch?.value.state !== 'active' || !feishuCapability(runtime, watch.value.chatId, true, false).ready) return
  const mandateId = (repository.latest(caseId, caseId)?.value as { mandateId?: string })?.mandateId
  if (!mandateId || !repository.mandate(mandateId)?.active || !repository.mandate(delegation.value.mandateId)?.active) return
  const eventId = 'evt-' + domainDigest([message.id, 'source.observed'])
  if (repository.event(eventId)) return
  repository.announceObservedMessage(message.id, mandateId)
}

/** Bounded replay uses the existing authenticated raw inbox and immutable per-message receipts.
 * The durable subscription cursor acknowledges capture only; dispatch is separately idempotent. */
export function reconcileObservedInbox(runtime: Runtime, repository: DomainRepository, onlyCase?: string, limit = 200) {
  const caseIds = onlyCase ? [onlyCase] : [...new Set(repository.store.db.prepare("SELECT case_id FROM tacit_revision WHERE json_extract(value,'$.kind')='source_observation'").all().map(row => String(row.case_id)))]
  let pendingCapture = false
  for (const caseId of caseIds) {
    for (const watch of observations(repository, caseId).filter(item => item.value.state === 'active')) {
      if (!feishuCapability(runtime, watch.value.chatId, true, false).ready) continue
      const key = 'source-inbox-cursor:' + domainDigest([caseId, watch.revision.objectId])
      const cursor = Number(repository.store.db.prepare('SELECT value FROM tacit_domain_meta WHERE key=?').get(key)?.value ?? 0)
      const since = repository.revisions(caseId, 'source_observation').find(item => item.objectId === watch.revision.objectId)!.at
      const rows = repository.store.db.prepare("SELECT rowid,value FROM trigger WHERE rowid>? AND json_extract(value,'$.source')='feishu' AND json_extract(value,'$.meta.chatId')=? ORDER BY rowid LIMIT ?").all(cursor, watch.value.chatId, limit)
      for (const row of rows) repository.store.atomic(() => {
        const trigger = JSON.parse(String(row.value)) as Trigger
        if (trigger.at >= since) recordObservedTrigger(runtime, repository, trigger, caseId)
        repository.store.db.prepare('INSERT OR REPLACE INTO tacit_domain_meta(key,value) VALUES(?,?)').run(key, String(row.rowid))
      })
      pendingCapture ||= rows.length === limit
    }
    // Only the latest version of each message is eligible after a pause.
    const latest = [...new Map(repository.revisions(caseId, 'source_observation_message').map(item => [item.objectId, item])).values()]
    for (const message of latest) dispatchObservedMessage(runtime, repository, caseId, message)
  }
  return { pendingCapture }
}
export async function processObservedSource(runtime: Runtime, commands: DomainCommands, repository: DomainRepository, raw: unknown, signal: AbortSignal) {
  const input = ObservationAction.parse(raw), context = delegationForEvent(repository, input.eventId, true), caseId = context.event.caseId
  if (context.event.kind !== 'source.observed' || context.value.state !== 'active') throw new Error('来源事件未授权或委托暂停')
  const revision = repository.objectRevision(caseId, context.event.objectId, context.event.revision)!
  if (repository.latest(caseId, revision.objectId)?.id !== revision.id) throw new Error('来源消息已有新版本')
  const message = normalizedObservedMessage(revision.value)
  const watchRevision = repository.revision(message.sourceRevisionId), watch = observations(repository, caseId).find(item => item.revision.objectId === watchRevision?.objectId)
  if (!watch || watch.value.state !== 'active' || watch.value.chatId !== message.chatId) throw new Error('观察已暂停或断开')
  const legacyObjectId = 'observation-review-' + revision.id, objectId = 'observation-review-' + revision.objectId
  const prior = repository.latest(caseId, objectId) ?? repository.latest(caseId, legacyObjectId)
  const priorFailure = (prior?.value as { acquisitionFailure?: string } | undefined)?.acquisitionFailure
  if (prior?.inputSnapshot === revision.id && !input.assessment && !priorFailure) return { replayed: true, revisionId: prior.id }
  const assessment = input.assessment ?? { changeKind: input.action === 'skip' ? 'unrelated' as const : 'undetermined' as const,
    relatedRevisionIds: [], evidenceRevisionIds: [revision.id], rationale: input.reason, unresolvedQuestions: [] }
  const references = [...new Set([...assessment.relatedRevisionIds, ...assessment.evidenceRevisionIds])]
  if (references.some(referenceId => repository.revision(referenceId)?.caseId !== caseId)) throw new Error('分类依据必须属于同一事项')
  if (input.action === 'skip' && ['new_knowledge', 'support', 'correction', 'counterexample'].includes(assessment.changeKind)) throw new Error('相关业务变化必须先取得原件')
  if (input.action === 'skip' && assessment.changeKind === 'undetermined' && !assessment.unresolvedQuestions.length) throw new Error('暂不能判断时必须记录未解决问题')
  if (input.action === 'skip' && (message.summaryTruncated || message.hasImagesOrAttachments)
    && !(assessment.changeKind === 'duplicate' && message.duplicateOfRevisionId)) throw new Error('截断摘要、图片、附件或合并转发必须先取得原件，不能仅凭摘要跳过')
  const valueDigest = domainDigest({ action: input.action, assessment })
  const priorValue = prior?.value as { action?: string; assessment?: z.infer<typeof ObservationAssessment> } | undefined
  if (prior?.inputSnapshot === revision.id && !priorFailure && domainDigest({ action: priorValue?.action, assessment: priorValue?.assessment }) === valueDigest)
    return { replayed: true, revisionId: prior.id }
  if (prior) {
    const oldEvidence = new Set(priorValue?.assessment?.evidenceRevisionIds ?? [])
    const newBasis = assessment.evidenceRevisionIds.some(item => !oldEvidence.has(item)) || prior.inputSnapshot !== revision.id
    if (!newBasis && !priorFailure) throw new Error('重新评估必须引用新取得的依据或消息新版本；旧判断保持不变')
  }
  const assertCurrent = () => {
    assertCaseRunning(repository, caseId)
    const live = delegationForEvent(repository, input.eventId, true)
    if (live.value.state !== 'active' || live.revision.id !== context.revision.id
      || observations(repository, caseId).find(item => item.revision.objectId === watch.revision.objectId)?.value.state !== 'active'
      || !feishuCapability(runtime, message.chatId, true, false).ready
      || repository.latest(caseId, revision.objectId)?.id !== revision.id)
      throw new Error('观察授权或消息版本已变化')
  }
  const save = (result?: ObservationAcquisition['result'], materials: DomainRevision[] = [], failure?: string) => repository.store.atomic(() => {
    assertCurrent()
    const saved = materials.filter(item => item.kind === 'material' && item.caseId === caseId)
    const current = repository.latest(caseId, caseId)!, mandateId = (current.value as { mandateId: string }).mandateId
    const history = repository.revisions(caseId), owners = new Set(history.filter(item => item.kind === 'candidate')
      .flatMap(item => (item.value as { componentRevisionIds?: string[] }).componentRevisionIds ?? []))
    const label = observationChangeLabels[assessment.changeKind as keyof typeof observationChangeLabels]
    const readable = saved.some(item => {
      const source = item.value as Material
      return repository.sourceAllowed(mandateId, item.objectId) && source.coverage !== 'permission_required' &&
        source.regions.some(region => region.text.trim() && !/^\[(?:正文未返回|原消息已删除|合并转发容器)/.test(region.text) &&
          !(source.remote && !source.remote.resourceKey && /^\s*\{\s*"(?:file_key|image_key)"\s*:/.test(region.text)))
    })
    // A classifier can nominate a current, owned conclusion for review. Only
    // the targeted investigator and independent verifier may revise its facts.
    const exact = result && !result.unchanged && saved.length
      ? caseImpact(repository, caseId).affected.filter(item => item.causeId === result.revisionId).map(item => item.revisionId) : []
    const targetIds = [...new Set([...exact, ...label && readable ? assessment.relatedRevisionIds : []])].filter(targetId => {
      const target = repository.revision(targetId)
      return target?.caseId === caseId && target.kind === 'knowledge' && owners.has(target.id)
        && repository.latest(caseId, target.objectId)?.id === target.id
    })
    if (failure && prior?.inputSnapshot === revision.id && priorFailure === failure) return prior.id
    const review = repository.write({ key: 'observation-review-write-' + domainDigest([revision.id, valueDigest, prior?.id, failure]), caseId, objectId, kind: 'source_observation_review',
      expectedRevision: prior?.objectId === objectId ? prior.revision : 0, inputSnapshot: revision.id, origin: 'agent', actor: 'source-observer',
      value: { schema: 'deeptacit.observation-review.v2', action: input.action, reason: safeText(input.reason), assessment, sourceRevisionId: revision.id,
        ...(prior ? { reassessmentOfRevisionId: prior.id } : {}), ...(failure ? { acquisitionFailure: failure } : {}),
        ...(result ? { acquisition: { result, materialRevisionIds: saved.map(item => item.id), targetRevisionIds: targetIds } } : {}) } })
    if (targetIds.length) invalidateDependents(repository, caseId, targetIds, review.id, '飞书新材料' + (label ? ' · ' + label : ' · 原件版本变化') +
      '，需核对原文：' + safeText(assessment.rationale))
    return review.id
  })
  let result: ObservationAcquisition['result'] | undefined, reviewRevisionId: string | undefined
  if (input.action === 'acquire') {
    const stored = prior?.inputSnapshot === revision.id ? observationAcquisition(prior) : undefined
    if (stored) {
      result = stored.result
      reviewRevisionId = save(result, stored.materialRevisionIds.flatMap(id => repository.revision(id) ?? []))
    } else {
      const current = repository.latest(caseId, caseId)!, info = current.value as { title: string; objective: string; scope: string }
      try {
        result = await commands.investigate({ key: 'observation-acquire-' + revision.id, caseId, title: info.title, objective: info.objective, scope: info.scope,
          directory: 'feishu:' + message.chatId + ':' + message.messageId, expectedRevision: current.revision, actor: 'source-observer' }, signal,
        { materialUpdate: true, admit: assertCurrent, onSaved: (receipt, materials) => { reviewRevisionId = save(receipt, materials) } })
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof LinkFailure)) throw error
        const diagnostic = linkDiagnostic(error)
        const failure = (diagnostic.stage === 'authorization' ? '飞书未授予该消息的读取权限'
          : diagnostic.stage === 'policy' ? '返回的原件与授权消息不匹配'
          : diagnostic.stage === 'parse' ? '飞书返回内容无法解析' : '飞书接口暂未返回原件') + '（' + diagnostic.category + '）'
        return { acquisitionFailure: failure, reviewRevisionId: save(undefined, [], failure) }
      }
    }
  }
  if (!reviewRevisionId && result) {
    const existing = repository.latest(caseId, objectId)
    if (existing?.inputSnapshot === revision.id && observationAcquisition(existing)?.result.revisionId === result.revisionId)
      return { result, reviewRevisionId: existing.id, replayed: true }
  }
  return { result, reviewRevisionId: reviewRevisionId ?? save(result) }
}

/** One bounded, explicitly routed history read through the existing investigation command; never a listener or retry loop. */
export async function recoverObservationCoverage(commands: DomainCommands, repository: DomainRepository, raw: unknown, signal: AbortSignal): Promise<unknown> {
  const input = ObservationRecoveryAction.parse(raw), context = delegationForEvent(repository, input.eventId), caseId = context.event.caseId
  if (context.value.state !== 'active') throw new Error('委托已暂停，不能补读持续来源')
  const watch = observations(repository, caseId).find(item => item.revision.objectId === input.observationObjectId)
  if (!watch || watch.value.state !== 'active') throw new Error('持续来源未启用')
  if (!watch.value.anchor.startsWith('feishu-chat:') || !context.value.sourceInputs.includes(watch.value.anchor))
    throw new Error('当前授权只覆盖单条消息和新事件，未授权会话历史补读；覆盖保持未知')
  const current = repository.latest(caseId, caseId)!, info = current.value as { title: string; objective: string; scope: string }
  const result = await commands.investigate({ key: 'observation-history-' + domainDigest([watch.revision.id, watch.value.coverageTo ?? 'unknown']), caseId,
    title: info.title, objective: info.objective, scope: info.scope, directory: watch.value.anchor, expectedRevision: current.revision,
    actor: 'source-observer' }, signal, { materialUpdate: true, admit: () => {
      const live = observations(repository, caseId).find(item => item.revision.objectId === input.observationObjectId)
      if (live?.value.state !== 'active' || currentDelegation(repository, caseId)?.value.state !== 'active') throw new Error('观察授权已变化')
    } })
  return { result, progress: observationProgress(repository, caseId, input.observationObjectId) }
}

/** Pure projection from immutable receipts and revisions; it is not another task state machine. */
export function observationProgress(repository: DomainRepository, caseId: string, observationObjectId: string) {
  const watch = observations(repository, caseId).find(item => item.revision.objectId === observationObjectId)
  if (!watch) throw new Error('Unknown observation')
  const revisions = repository.revisions(caseId)
  const watchRevisionIds = new Set(revisions.filter(item => item.objectId === watch.revision.objectId).map(item => item.id))
  const messages = revisions.filter(item => item.kind === 'source_observation_message'
    && watchRevisionIds.has(String((item.value as { sourceRevisionId?: string }).sourceRevisionId)))
  const currentMessages = [...new Map(messages.map(item => [item.objectId, item])).values()]
  const messageRevisionIds = new Set(messages.map(item => item.id))
  const reviews = revisions.filter(item => item.kind === 'source_observation_review'
    && messageRevisionIds.has(String((item.value as { sourceRevisionId?: string }).sourceRevisionId)))
  const reviewed = new Set(reviews.map(item => (item.value as { sourceRevisionId?: string }).sourceRevisionId).filter(Boolean))
  const materials = [...new Map(revisions.filter(item => item.kind === 'material').map(item => [item.objectId, item])).values()]
    .filter(item => (item.value as Material).remote?.chatId === watch.value.chatId && !(item.value as Material).supersededBy?.length)
  const acquired = reviews.filter(item => observationAcquisition(item)?.materialRevisionIds.length)
  const originalRevisions = new Set(acquired.flatMap(item => observationAcquisition(item)!.materialRevisionIds))
  const originalSources = [...originalRevisions].flatMap(id => repository.revision(id)?.objectId ?? [])
  const materialIds = [...new Set([...materials.map(item => item.objectId), ...originalSources])]
  const readMaterials = materialIds.length ? investigationCoverage(repository, caseId, { sourceIds: materialIds }).materials
    .filter(item => item.readPages > 0 || item.state === 'image_sent') : []
  const readSourceIds = new Set(readMaterials.map(item => item.sourceId))
  const readRows = repository.store.db.prepare("SELECT json_extract(value,'$.sourceId') AS source_id,json_extract(value,'$.at') AS at FROM tacit_read_receipt WHERE case_id=? ORDER BY rowid").all(caseId)
    .filter(row => readSourceIds.has(String(row.source_id)))
  const acquiredIds = new Set([...materials.map(item => item.id), ...originalRevisions])
  const edges = revisionDependencies(revisions)
  const changed = new Set(traceImpact(edges, [...acquiredIds].map(revisionId => ({ revisionId, causeId: watch.revision.id, reason: '持续来源原件' })))
    .filter(item => !acquiredIds.has(item.revisionId)).map(item => item.revisionId))
  const reviewIds = new Set(reviews.map(item => item.id))
  for (const impact of caseImpact(repository, caseId).affected) if (reviewIds.has(impact.causeId)) changed.add(impact.revisionId)
  const meaningful = reviews.filter(item => !['unrelated', 'duplicate'].includes(String((item.value as { assessment?: { changeKind?: string } }).assessment?.changeKind)))
  const latestAt = (items: typeof revisions) => items.length ? items.at(-1)!.at : undefined
  const reviewedByMessage = new Map(reviews.map(item => [(item.value as { sourceRevisionId: string }).sourceRevisionId, item]))
  const recentReceipts = currentMessages.sort((left, right) => right.at.localeCompare(left.at)).slice(0, 5).map(item => {
    const message = normalizedObservedMessage(item.value), review = reviewedByMessage.get(item.id)
    const result = observationAcquisition(review)
    const originals = (result?.materialRevisionIds ?? []).flatMap(id => {
      const original = repository.revision(id)
      if (original?.kind !== 'material' || original.caseId !== caseId) return []
      const source = original.value as Material
      return [{ revisionId: id, title: source.title }]
    })
    return { version: item.revision, receivedAt: item.at, savedAt: originals.length ? review?.at : undefined, originals,
      summary: message.summary.slice(0, 180), duplicate: !!message.duplicateOfRevisionId, classified: !!review,
      failure: (review?.value as { acquisitionFailure?: string } | undefined)?.acquisitionFailure,
      priorVersions: messages.filter(row => row.objectId === item.objectId && row.revision < item.revision).slice(-5).reverse()
        .map(row => ({ version: row.revision, receivedAt: row.at, summary: normalizedObservedMessage(row.value).summary.slice(0, 180) })) }
  })
  return {
    schema: 'deeptacit.observation-progress.v1' as const, state: watch.value.state, coverageState: watch.value.coverageState,
    coverageFrom: watch.value.coverageFrom, coverageTo: watch.value.coverageTo,
    lastReceivedAt: latestAt(messages), lastClassifiedAt: latestAt(reviews), lastAcquiredAt: latestAt(acquired), lastModelReadAt: readRows.length ? String(readRows.at(-1)!.at) : undefined,
    lastRevisionAt: latestAt(revisions.filter(item => changed.has(item.id))), receivedCount: messages.length,
    pendingCount: [...new Map(messages.map(item => [item.objectId, item])).values()].filter(item => !reviewed.has(item.id) && !(item.value as { duplicateOfRevisionId?: string }).duplicateOfRevisionId).length,
    duplicateCount: messages.filter(item => !!(item.value as { duplicateOfRevisionId?: string }).duplicateOfRevisionId).length,
    acquiredCount: new Set(acquired.map(item => (item.value as { sourceRevisionId: string }).sourceRevisionId)).size,
    readCount: readMaterials.length, affectedRevisionCount: changed.size,
    recentReceipts, recentMeaningfulChange: meaningful.at(-1)?.value as unknown,
  }
}
/** Runtime health and processing authorization are separate from the saved subscription. */
export function sourceSubscriptionStatus(runtime: Runtime, repository: DomainRepository, caseId: string) {
  const stopped = caseIsStopped(repository, caseId), delegation = currentDelegation(repository, caseId)
  const sessions = coordinatorSessions(runtime, caseId)
  const waitingForRecovery = sessions.some(sessionId => repository.store.db.prepare(`SELECT 1 FROM tacit_model_call
    WHERE state='unknown' AND json_extract(value,'$.sessionId')=? AND (? OR json_extract(value,'$.caseId')=?)
    AND json_extract(value,'$.retryAuthorization') IS NULL LIMIT 1`).get(sessionId, sessions.length === 1 ? 1 : 0, caseId))
  return observations(repository, caseId).map(watch => {
    // The 10-second live status only needs inbox receipts. Dependency traversal
    // belongs to the detailed progress view, never a connection heartbeat.
    const watchIds = new Set(repository.revisions(caseId, 'source_observation').filter(item => item.objectId === watch.revision.objectId).map(item => item.id))
    const messages = repository.revisions(caseId, 'source_observation_message').filter(item => watchIds.has(normalizedObservedMessage(item.value).sourceRevisionId))
    const messageIds = new Set(messages.map(item => item.id))
    const reviews = repository.revisions(caseId, 'source_observation_review').filter(item => messageIds.has(String((item.value as { sourceRevisionId?: string }).sourceRevisionId)))
    const reviewed = new Set(reviews.map(item => (item.value as { sourceRevisionId?: string }).sourceRevisionId))
    const latest = [...new Map(messages.map(item => [item.objectId, item])).values()]
    const progress = {lastReceivedAt:messages.at(-1)?.at,lastClassifiedAt:reviews.at(-1)?.at,
      pendingCount:latest.filter(item=>!reviewed.has(item.id)&&!normalizedObservedMessage(item.value).duplicateOfRevisionId).length}
    const live = observationCapability(runtime, watch.value.chatId)
    const health = runtime.health?.feishu, enabled = runtime.sources.instance('feishu')?.enabled
    const reason = /\[(?:connect|proxy|dns)\]/.test(health?.detail ?? '') ? '网络连接异常；DT 正在按退避策略重连。请检查本机网络或既有代理。' : /\[authorization\]/.test(health?.detail ?? '') ? '应用授权异常；请在连接飞书中核对原应用权限。' : live.reason
    return { objectId: watch.revision.objectId,
      connection: !enabled ? '来源已关闭' : watch.value.state === 'disconnected' ? '已断开' : watch.value.state === 'paused' ? '观察已暂停' : live.ready ? '在线收件' : health?.state === 'starting' ? '正在重连' : '连接异常 · 自动重连中',
      processing: stopped ? '事项已停止 · 仅保存消息，不执行任务' : delegation?.value.state !== 'active' ? '委托已暂停 · 消息待处理'
        : runtime.store.settings().paused ? '系统处理已暂停 · 消息待处理' : waitingForRecovery ? '收件继续 · 主 Agent 等待恢复授权' : '自动处理新消息',
      lastReceivedAt: progress.lastReceivedAt ?? null, lastClassifiedAt: progress.lastClassifiedAt ?? null, pendingCount: progress.pendingCount,
      reason }
  })
}
/** Pause and disconnect are operator commands, never permissions inferred from business messages. */
export function controlObservation(runtime: Runtime, repository: DomainRepository, raw: unknown) {
  const input = z.object({ key: id, caseId: id, objectId: id, expectedRevision: z.number().int().positive(),
    state: z.enum(['active', 'paused', 'disconnected']), actor: id }).strict().parse(raw)
  return repository.toolWrite(input.caseId, 'observation-state:' + input.key, input, () => {
    const current = observations(repository, input.caseId).find(item => item.revision.objectId === input.objectId)
    const delegation = currentDelegation(repository, input.caseId)
    if (!current || current.revision.revision !== input.expectedRevision || !delegation || !repository.mandate(delegation.value.mandateId)?.active) throw new Error('来源版本已变化或授权已撤销')
    const capability = observationCapability(runtime, current.value.chatId)
    if (input.state === 'active' && !capability.ready) throw new Error('当前身份、权限或事件连接能力尚未核实，不能启用持续观察')
    return repository.write({ key: 'observation-state-write:' + input.key, caseId: input.caseId, objectId: input.objectId, kind: 'source_observation',
      expectedRevision: input.expectedRevision, inputSnapshot: current.revision.inputSnapshot, actor: input.actor, origin: 'user', value: ObservationV2.parse({ ...current.value, state: input.state, ...(input.state === 'active' ? { identity: capability.identity, reason: capability.reason } : {}) }) })
  })
}
