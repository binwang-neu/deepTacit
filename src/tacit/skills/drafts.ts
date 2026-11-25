import { commonSkillScope, scopeEnvelopeConflicts } from './scope.ts'
/** Incremental domain artifacts, not a task queue or Agent loop. Finalization reuses all original release gates. */
import { z } from 'zod'
import { SkillSpecSchema, type SkillSpec } from './contracts.ts'
import { currentSkillRequest, proposeSkill } from './service.ts'
import { canonical, domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { DomainToolContext, DomainRevision } from '../domain/contracts.ts'
import { ProcedureCondition, ProcedureNode, ProcedureEdge, ProcedureCompletion, ProcedurePath, type OperatingProcedure } from './procedure.ts'
import { EngineeringMethodReference, resolveEngineeringMethods } from './methods.ts'
import { skillAuthorHistory } from './history.ts'
import { CapabilityDelivery, isPortablePolicy, DELIVERY_POLICY, PORTABLE_DELIVERY_POLICY, WorkMethod } from './deliverables.ts'

const shape = SkillSpecSchema.shape
export const SkillDraftHeader = z.object({ schema: shape.schema, name: shape.name, title: shape.title,
  description: shape.description, purpose: shape.purpose, scope: shape.scope, level: shape.level,
  appliesTo: shape.appliesTo, notApplicableTo: shape.notApplicableTo, limitations: shape.limitations,
  toolDependencies: shape.toolDependencies }).strict()
export const SkillDraftPart = z.discriminatedUnion('section', [
  z.object({ section: z.literal('header'), value: SkillDraftHeader }).strict(),
  z.object({ section: z.literal('engineering-methods'), value: z.array(EngineeringMethodReference).min(1).max(10) }).strict(),
  z.object({ section: z.literal('delivery'), value: CapabilityDelivery }).strict(),
  z.object({ section: z.literal('work-method'), value: WorkMethod }).strict(),
  ...(['inputs', 'outputs', 'rules', 'steps', 'questions'] as const).map(section =>
    z.object({ section: z.literal(section), value: shape[section].element }).strict()),
  z.object({ section: z.literal('procedure-flow'), value: z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), entryNodeId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/) }).strict() }).strict(),
  ...([['procedure-condition', ProcedureCondition], ['procedure-node', ProcedureNode], ['procedure-edge', ProcedureEdge],
    ['procedure-completion', ProcedureCompletion], ['procedure-path', ProcedurePath]] as const).map(([section, schema]) =>
    z.object({ section: z.literal(section), flowId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), value: schema }).strict()),
])
type Section = 'inputs' | 'outputs' | 'rules' | 'steps' | 'questions'
interface Draft {
  schema: 'deeptacit.skill-draft.v1'; requestRevisionId: string; inputDigest: string; authorSessionId: string
  header?: z.infer<typeof SkillDraftHeader>
  inputs: SkillSpec['inputs']; outputs: SkillSpec['outputs']; rules: SkillSpec['rules']; steps: SkillSpec['steps']; questions: SkillSpec['questions']
  procedure?: OperatingProcedure
  delivery?: SkillSpec['delivery']
  seededFromRevisionId?: string
}
const identity = (context: DomainToolContext) => 'skill-draft-' + domainDigest(context.skillRequestRevisionId)
export function skillDraft(repository: DomainRepository, binding: DomainToolContext): DomainRevision | undefined {
  const context = repository.context(binding.sessionId, binding.idempotencyKey, 'author_skill')
  currentSkillRequest(repository, context.skillRequestRevisionId ?? '', context.mandateId)
  const revision = repository.latest(context.caseId, identity(context))
  if (revision && (revision.value as Draft).authorSessionId !== context.sessionId) throw new Error('Draft belongs to another author Session')
  return revision
}
export function draftSummary(revision?: DomainRevision) {
  const value = revision?.value as Draft | undefined
  return { schema: 'deeptacit.skill-draft-summary.v1', revision: revision?.revision ?? 0, revisionId: revision?.id,
    digest: revision?.digest, headerSaved: !!value?.header, ...(value?.seededFromRevisionId ? { seededFromRevisionId: value.seededFromRevisionId } : {}),
    deliveryCapabilities: value?.delivery?.capabilities.map(item => item.capabilityKey) ?? [],
    ...(value?.delivery?.methods ? { workMethods: value.delivery.methods.map(item => item.id) } : {}),
    ...(value?.procedure ? { procedure: { schema: value.procedure.schema, flows: value.procedure.flows.map(flow => ({ id: flow.id, entryNodeId: flow.entryNodeId,
      nodes: flow.nodes.map(item => item.id), edges: flow.edges.map(item => item.id), conditions: flow.conditions.map(item => item.id),
      completionCriteria: flow.completionCriteria.map(item => item.id), paths: flow.paths.map(item => item.id) })) } } : {}),
    entries: Object.fromEntries((['inputs', 'outputs', 'rules', 'steps', 'questions'] as const)
      .map(section => [section, value?.[section].map(item => 'key' in item ? item.key : item.id) ?? []])) }
}
/** Explicit draft reuse only: the current author must independently re-read all evidence before commit. */
export function seedSkillDraft(repository: DomainRepository, binding: DomainToolContext, key: string) {
  const context = repository.context(binding.sessionId, key, 'author_skill')
  return repository.toolWrite(context.caseId, 'skill-draft-seed:' + key, { sessionId: context.sessionId, requestId: context.skillRequestRevisionId }, () => {
    const input = currentSkillRequest(repository, context.skillRequestRevisionId ?? '', context.mandateId)
    if (skillDraft(repository, context)) throw new Error('Only an empty author draft can be seeded')
    const baseline = skillAuthorHistory(repository, input.revision.id, context.mandateId).baseline
    if (!baseline) throw new Error('No authorized prior draft in this lineage')
    const { inputs, outputs, rules, steps, questions, procedure, delivery, ...header } = baseline.spec
    const value: Draft = { schema: 'deeptacit.skill-draft.v1', requestRevisionId: input.revision.id, inputDigest: input.inputDigest,
      authorSessionId: context.sessionId, seededFromRevisionId: baseline.id, header: SkillDraftHeader.parse({ ...header, name: input.request.name }),
      inputs, outputs, rules: rules.map(({ sourceScopes: _scope, workContext: _work, discoveryReferences: _discovery, evidenceSources: _sources, ...rule }) => rule), steps, questions,
      ...(procedure ? { procedure } : {}), ...(delivery ? { delivery } : {}) }
    return repository.write({ key: 'skill-draft-seed:' + key, caseId: context.caseId, objectId: identity(context), kind: 'skill_draft',
      expectedRevision: 0, inputSnapshot: context.inputSnapshot, actor: context.sessionId, origin: 'agent', value })
  })
}
export function saveSkillDraft(repository: DomainRepository, binding: DomainToolContext, key: string, expectedRevision: number, raw: unknown) {
  const context = repository.context(binding.sessionId, key, 'author_skill'), part = SkillDraftPart.parse(raw)
  if (Buffer.byteLength(canonical(part)) > 24000) throw new Error('Draft part exceeds 24000 bytes; save one concise item at a time')
  return repository.toolWrite(context.caseId, 'skill-draft-save:' + key, { sessionId: context.sessionId, request: context.skillRequestRevisionId, expectedRevision, part }, () => {
    const input = currentSkillRequest(repository, context.skillRequestRevisionId ?? '', context.mandateId)
    const previous = skillDraft(repository, context)
    if ((previous?.revision ?? 0) !== expectedRevision) throw new Error('Skill draft revision conflict')
    const value: Draft = previous ? structuredClone(previous.value as Draft) : { schema: 'deeptacit.skill-draft.v1',
      requestRevisionId: input.revision.id, inputDigest: input.inputDigest, authorSessionId: context.sessionId,
      inputs: [], outputs: [], rules: [], steps: [], questions: [] }
    if (part.section === 'header') {
      if (part.value.name !== input.request.name) throw new Error('Draft name must match request')
      value.header = part.value
    } else if (part.section === 'delivery' || part.section === 'work-method') {
      const policy = input.request.schema === 'deeptacit.skill-request.v2' ? input.request.deliveryPolicy ?? DELIVERY_POLICY : DELIVERY_POLICY
      value.delivery ??= { schema: policy, capabilities: [] }
      // A new request can seed a historical contract; upgrade only this new draft.
      value.delivery.schema = policy
      if (part.section === 'work-method') {
        if (!isPortablePolicy(policy)) throw new Error('Work methods require a v2 delivery request')
        value.delivery.methods ??= []
        const index = value.delivery.methods.findIndex(item => item.id === part.value.id)
        if (index < 0) value.delivery.methods.push(part.value)
        else value.delivery.methods[index] = part.value
        if (value.delivery.methods.length > 20) throw new Error('Too many work methods')
      } else {
        const index = value.delivery.capabilities.findIndex(item => item.capabilityKey === part.value.capabilityKey)
        if (index < 0) value.delivery.capabilities.push(part.value)
        else value.delivery.capabilities[index] = part.value
      }
      if (value.delivery.capabilities.length > 100) throw new Error('Too many delivery capabilities')
    } else if (part.section === 'engineering-methods') {
      resolveEngineeringMethods(part.value)
      value.procedure ??= { schema: 'deeptacit.operating-procedure.v1', level: 'advisory', flows: [] }
      value.procedure.engineeringMethods = part.value
    } else if (part.section === 'procedure-flow' || 'flowId' in part) {
      value.procedure ??= { schema: 'deeptacit.operating-procedure.v1', level: 'advisory', flows: [] }
      if (part.section === 'procedure-flow') {
        const flow = value.procedure.flows.find(flow => flow.id === part.value.id)
        if (flow) flow.entryNodeId = part.value.entryNodeId
        else value.procedure.flows.push({ ...part.value, conditions: [], nodes: [], edges: [], completionCriteria: [], paths: [] })
        if (value.procedure.flows.length > 100) throw new Error('Too many procedure flows')
      } else {
        const flow = value.procedure.flows.find(flow => flow.id === part.flowId)
        if (!flow) throw new Error('Save procedure-flow before its elements')
        const section = ({ 'procedure-condition': 'conditions', 'procedure-node': 'nodes', 'procedure-edge': 'edges',
          'procedure-completion': 'completionCriteria', 'procedure-path': 'paths' } as const)[part.section]
        const list = flow[section] as { id: string }[], index = list.findIndex(item => item.id === part.value.id)
        if (index >= 0) list[index] = part.value
        else list.push(part.value)
        if (list.length > (section === 'nodes' ? 200 : section === 'edges' || section === 'paths' ? 300 : 100)) throw new Error('Too many procedure elements')
      }
    } else {
      const section = part.section as Section, entry = part.value as { id?: string; key?: string }
      const list = value[section] as { id?: string; key?: string }[]
      const index = list.findIndex(item => (item.id ?? item.key) === (entry.id ?? entry.key))
      if (index >= 0) list[index] = entry
      else list.push(entry)
      if (list.length > (section === 'inputs' || section === 'outputs' ? 30 : 100)) throw new Error('Too many draft entries')
    }
    return repository.write({ key: 'skill-draft-save:' + key, caseId: context.caseId, objectId: identity(context), kind: 'skill_draft',
      expectedRevision, inputSnapshot: context.inputSnapshot, actor: context.sessionId, origin: 'agent', value })
  })
}
/** One bounded tool round-trip; the original immutable per-part CAS writes stay authoritative. */
export function saveSkillDraftBatch(repository: DomainRepository, binding: DomainToolContext, key: string, expectedRevision: number, raw: unknown) {
  const context = repository.context(binding.sessionId, key, 'author_skill')
  const parts = z.array(SkillDraftPart).min(1).max(12).parse(raw)
  if (Buffer.byteLength(canonical(parts)) > 64000) throw new Error('Draft batch exceeds 64000 bytes; split into smaller batches')
  return repository.toolWrite(context.caseId, 'skill-draft-batch:' + key,
    { sessionId: context.sessionId, request: context.skillRequestRevisionId, expectedRevision, parts }, () => {
      let revision: DomainRevision | undefined
      for (const [index, part] of parts.entries())
        revision = saveSkillDraft(repository, context, 'batch:' + key + ':' + index, expectedRevision + index, part)
      return revision!
    })
}
export function commitSkillDraft(repository: DomainRepository, stateDir: string, binding: DomainToolContext, key: string,
  expectedDraftRevision: number, expectedRevision: number) {
  const context = repository.context(binding.sessionId, key, 'author_skill')
  return repository.toolWrite(context.caseId, 'skill-draft-commit:' + key,
    { sessionId: context.sessionId, request: context.skillRequestRevisionId, expectedDraftRevision, expectedRevision }, () => {
      const revision = skillDraft(repository, context)
      if (!revision || revision.revision !== expectedDraftRevision) throw new Error('Skill draft revision conflict')
      const { header, inputs, outputs, rules, steps, questions, procedure, delivery } = revision.value as Draft
      if (!header) throw new Error('Save the draft header first')
      const spec = SkillSpecSchema.parse({ ...header, inputs, outputs, rules, steps, questions, ...(procedure ? { procedure } : {}), ...(delivery ? { delivery } : {}) })
      return proposeSkill(repository, stateDir, context, 'draft:' + key, spec, expectedRevision)
    })
}

/** Read-only diagnosis; missing/foreign references cannot be silently dropped to obtain a broader scope. */
export function draftScopeRepair(repository: DomainRepository, revision: DomainRevision) {
  const draft = revision.value as Draft
  if (revision.kind !== 'skill_draft' || draft.header?.schema !== 'deeptacit.skill-spec.v3' || !draft.rules.length) return
  const request = repository.revision(draft.requestRevisionId)
  const selected = (request?.value as { knowledgeRevisionIds?: string[] } | undefined)?.knowledgeRevisionIds
  const ids = [...new Set(draft.rules.flatMap(rule => rule.knowledgeRevisionIds))]
  const knowledge = ids.map(id => repository.revision(id))
  if (request?.kind !== 'skill_request' || request.caseId !== revision.caseId || !selected || knowledge.some(item => !item || item.kind !== 'knowledge' || item.caseId !== revision.caseId || !selected.includes(item.id))) return
  const routingScope = commonSkillScope(knowledge as DomainRevision[])
  if (!knowledge.some(item => scopeEnvelopeConflicts(draft.header!.scope, (item!.value as import('../execution/types.ts').Finding).scope))) return
  return { code: 'routing-scope-conflict' as const, draftRevision: revision.revision, routingScope,
    reason: 'Skill 总范围包含与原知识不一致的字段。可从原知识计算共同路由范围，逐条规则仍保留各自流程、版本和节点；不必重编内容或修改业务依据。',
    tool: 'tacit_skill_draft_repair_scope' }
}

/** Bounded, deterministic author repair. Only the header envelope changes; evidence and release gates are untouched. */
export function repairSkillDraftScope(repository: DomainRepository, binding: DomainToolContext, key: string, expectedRevision: number) {
  const context = repository.context(binding.sessionId, key, 'author_skill')
  return repository.toolWrite(context.caseId, 'skill-draft-repair-scope:' + key, { sessionId: context.sessionId, request: context.skillRequestRevisionId, expectedRevision }, () => {
    const revision = skillDraft(repository, context)
    if (!revision || revision.revision !== expectedRevision) throw new Error('Skill draft revision conflict')
    const repair = draftScopeRepair(repository, revision)
    if (!repair) throw new Error('No safe routing scope repair available; read current draft and context')
    return saveSkillDraft(repository, context, 'scope-repair:' + key, expectedRevision, { section: 'header',
      value: { ...(revision.value as Draft).header!, scope: repair.routingScope } })
  })
}
