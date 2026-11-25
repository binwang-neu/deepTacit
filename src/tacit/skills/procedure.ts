/** Business procedure artifacts only. Harness owns execution, waits, retries and tool permissions. */
import { z } from 'zod'
import { safeText } from '../data-policy.ts'
import { canonical, domainDigest } from '../domain/repository.ts'
import { EngineeringMethodReference, resolveEngineeringMethods } from './methods.ts'
import type { DeliveryContract } from './deliverables.ts'

const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
// Runtime tool identifiers include underscores (for example tacit_read).
// Artifact keys keep their separate, stricter naming contract.
export const ProcedureToolName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive procedure text')
const refs = z.array(key).min(1).max(100)
export const ProcedureDecision = z.enum(['satisfied', 'not_satisfied', 'needs_input', 'conflict', 'not_applicable', 'tool_unavailable'])
export const ProcedureCondition = z.object({ id: key, description: text,
  kind: z.enum(['input_present', 'business_assertion', 'tool_available']), inputKeys: z.array(key).max(30),
  toolName: ProcedureToolName.optional(), ruleIds: refs }).strict().superRefine((condition, ctx) => {
  if (condition.kind === 'tool_available' ? !condition.toolName || condition.inputKeys.length > 0 : !condition.inputKeys.length || !!condition.toolName)
    ctx.addIssue({ code: 'custom', message: 'Conditions require explicit inputs or a declared tool' })
})
const node = { id: key, instruction: text, ruleIds: refs }
export const ProcedureNode = z.discriminatedUnion('kind', [
  z.object({ ...node, kind: z.literal('activity'), inputKeys: z.array(key).max(30), outputKeys: z.array(key).max(30) }).strict(),
  z.object({ ...node, kind: z.literal('decision'), conditionId: key }).strict(),
  z.object({ ...node, kind: z.literal('wait'), inputKeys: refs, resumeWhen: text,
    decision: z.enum(['needs_input', 'tool_unavailable']) }).strict(),
  z.object({ ...node, kind: z.literal('escalate'), recipient: text, reason: text,
    decision: z.enum(['needs_input', 'conflict', 'not_applicable', 'tool_unavailable', 'not_satisfied']) }).strict(),
  z.object({ ...node, kind: z.literal('finish'), decision: ProcedureDecision, completionIds: refs }).strict(),
])
export const ProcedureEdge = z.object({ id: key, from: key, to: key,
  on: z.enum(['next', 'true', 'false', 'unknown']), ruleIds: refs }).strict()
export const ProcedureCompletion = z.object({ id: key, description: text, outputKeys: refs, ruleIds: refs }).strict()
export const ProcedurePath = z.object({ id: key, description: text, edgeIds: z.array(key).max(300),
  expectedDecision: ProcedureDecision, critical: z.boolean() }).strict()
export const ProcedureFlow = z.object({ id: key, entryNodeId: key, conditions: z.array(ProcedureCondition).max(100),
  nodes: z.array(ProcedureNode).min(1).max(200), edges: z.array(ProcedureEdge).max(300),
  completionCriteria: z.array(ProcedureCompletion).min(1).max(100), paths: z.array(ProcedurePath).min(1).max(300) }).strict()
export const ProcedureSchema = z.object({ schema: z.literal('deeptacit.operating-procedure.v1'),
  level: z.literal('advisory'), engineeringMethods: z.array(EngineeringMethodReference).min(1).max(10).optional(),
  flows: z.array(ProcedureFlow).min(1).max(100) }).strict().superRefine((procedure, ctx) => {
  const error = (message: string) => ctx.addIssue({ code: 'custom', message })
  try { resolveEngineeringMethods(procedure.engineeringMethods) } catch (cause) { error((cause as Error).message) }
  if (procedure.flows.reduce((count, flow) => count + flow.conditions.length + flow.nodes.length + flow.edges.length + flow.completionCriteria.length + flow.paths.length, 0) > 20000)
    error('Procedure exceeds the independently reviewable element limit')
  if (new Set(procedure.flows.map(flow => flow.id)).size !== procedure.flows.length) error('Duplicate procedure flow')
  for (const flow of procedure.flows) {
    for (const group of [flow.nodes, flow.edges, flow.conditions, flow.completionCriteria, flow.paths])
      if (new Set(group.map(item => item.id)).size !== group.length) error('Duplicate procedure element in ' + flow.id)
    const nodes = new Map(flow.nodes.map(item => [item.id, item])), conditions = new Set(flow.conditions.map(item => item.id))
    const completions = new Set(flow.completionCriteria.map(item => item.id))
    if (!nodes.has(flow.entryNodeId)) error('Unknown procedure entry node')
    const usedConditions = new Set<string>(), usedCompletions = new Set<string>()
    for (const edge of flow.edges) if (!nodes.has(edge.from) || !nodes.has(edge.to)) error('Dangling procedure edge')
    for (const item of flow.nodes) {
      const outgoing = flow.edges.filter(edge => edge.from === item.id)
      if (item.kind === 'decision') {
        usedConditions.add(item.conditionId)
        if (!conditions.has(item.conditionId)) error('Unknown decision condition')
        if (canonical(outgoing.map(edge => edge.on).sort()) !== canonical(['false', 'true', 'unknown']))
          error('Every decision needs exactly true, false and unknown branches')
      } else if (item.kind === 'activity') {
        if (outgoing.length !== 1 || outgoing[0]?.on !== 'next') error('Activities need one next edge')
      } else {
        if (outgoing.length) error('Wait, escalation and finish are terminal business outcomes; resumption belongs to Harness')
        if (item.kind === 'finish') for (const id of item.completionIds) {
          usedCompletions.add(id)
          if (!completions.has(id)) error('Unknown completion criterion')
        }
      }
    }
    if (conditions.size !== usedConditions.size || completions.size !== usedCompletions.size) error('Unused condition or completion criterion')
    // Finite advisory paths; loops require explicit future semantics, never accidental self-retries.
    const reachable = new Set<string>(), visiting = new Set<string>()
    const visit = (id: string) => {
      if (visiting.has(id)) { error('Unbounded procedure cycle'); return }
      if (reachable.has(id)) return
      reachable.add(id); visiting.add(id)
      for (const edge of flow.edges.filter(edge => edge.from === id)) visit(edge.to)
      visiting.delete(id)
    }
    visit(flow.entryNodeId)
    if (flow.nodes.some(item => !reachable.has(item.id))) error('Unreachable procedure node')
    const coveredEdges = new Set<string>(), coveredNodes = new Set<string>()
    const pathSignatures = new Set<string>()
    for (const path of flow.paths) {
      const signature = canonical(path.edgeIds)
      if (pathSignatures.has(signature)) error('Duplicate procedure path')
      pathSignatures.add(signature)
      let cursor = flow.entryNodeId
      coveredNodes.add(cursor)
      if (new Set(path.edgeIds).size !== path.edgeIds.length) error('Repeated path edge')
      const observed = new Map<string, string>()
      for (const id of path.edgeIds) {
        const edge = flow.edges.find(item => item.id === id)
        if (!edge || edge.from !== cursor) { error('Discontinuous procedure path'); break }
        const from = nodes.get(edge.from)
        if (from?.kind === 'decision') {
          if (observed.has(from.conditionId) && observed.get(from.conditionId) !== edge.on) error('Contradictory condition outcomes within one path')
          observed.set(from.conditionId, edge.on)
        }
        coveredEdges.add(id); cursor = edge.to; coveredNodes.add(cursor)
      }
      const terminal = nodes.get(cursor)
      if (!terminal || !('decision' in terminal) || terminal.decision !== path.expectedDecision) error('Path must end at its declared business outcome')
      if (terminal?.kind === 'decision' || terminal?.kind === 'activity') error('Path ends before an outcome')
    }
    if (flow.edges.some(edge => !coveredEdges.has(edge.id)) || flow.nodes.some(item => !coveredNodes.has(item.id)))
      error('Every procedure node and branch needs a behavior path')
    for (const item of flow.nodes.filter(item => item.kind === 'wait' || item.kind === 'escalate'))
      if (!flow.paths.some(path => path.critical && path.edgeIds.at(-1) && flow.edges.find(edge => edge.id === path.edgeIds.at(-1))?.to === item.id
        || path.critical && !path.edgeIds.length && flow.entryNodeId === item.id)) error('Wait and escalation paths must be critical')
  }
})
export type OperatingProcedure = z.infer<typeof ProcedureSchema>
export type BusinessFlow = OperatingProcedure['flows'][number]

interface SpecReferences {
  steps: { id: string; ruleIds: string[]; inputKeys: string[]; outputKeys?: string[] }[]
  rules: { id: string; critical: boolean }[]
  inputs: { key: string; required: boolean }[]; outputs: { key: string; required: boolean }[]
  toolDependencies: { name: string }[]
}
/** Cross-artifact references must close per capability, including conditions and completion outputs. */
export function procedureReferenceErrors(procedure: OperatingProcedure, spec: SpecReferences): string[] {
  const errors: string[] = [], flowIds = procedure.flows.map(flow => flow.id), stepIds = spec.steps.map(step => step.id)
  if (canonical([...flowIds].sort()) !== canonical([...stepIds].sort())) errors.push('Procedure flows must match capability step IDs exactly')
  const knownInputs = new Set(spec.inputs.map(item => item.key)), knownOutputs = new Set(spec.outputs.map(item => item.key))
  for (const flow of procedure.flows) {
    const step = spec.steps.find(step => step.id === flow.id)
    if (!step) continue
    const rules = new Set(step.ruleIds), usedRules = new Set<string>(), inputs = new Set<string>(), outputs = new Set<string>()
    const elements = [...flow.nodes, ...flow.edges, ...flow.conditions, ...flow.completionCriteria]
    for (const element of elements) {
      if (new Set(element.ruleIds).size !== element.ruleIds.length || element.ruleIds.some(id => !rules.has(id))) errors.push('Procedure uses rules outside its capability')
      element.ruleIds.forEach(id => usedRules.add(id))
      if ('inputKeys' in element) element.inputKeys.forEach(key => inputs.add(key))
      if ('outputKeys' in element) element.outputKeys.forEach(key => outputs.add(key))
    }
    if (inputs.size && [...inputs].some(key => !knownInputs.has(key) || !step.inputKeys.includes(key))) errors.push('Procedure input is outside its capability contract')
    if ([...outputs].some(key => !knownOutputs.has(key) || !step.outputKeys?.includes(key))) errors.push('Procedure output is outside its capability contract')
    if (step.ruleIds.some(id => !usedRules.has(id)) || step.outputKeys?.some(key => !outputs.has(key))) errors.push('Procedure must cover every capability rule and output')
    if (step.inputKeys.some(key => !inputs.has(key))) errors.push('Procedure must consume every declared capability input')
    for (const condition of flow.conditions) if (condition.toolName && !spec.toolDependencies.some(tool => tool.name === condition.toolName)) errors.push('Procedure uses an undeclared tool')
    for (const node of flow.nodes) if (node.kind === 'finish') {
      const delivered = new Set(flow.completionCriteria.filter(item => node.completionIds.includes(item.id)).flatMap(item => item.outputKeys))
      if (spec.outputs.some(output => output.required && step.outputKeys?.includes(output.key) && !delivered.has(output.key)))
        errors.push('Every finish must require its mandatory capability outputs')
    }
    for (const path of flow.paths) {
      if (!path.critical && procedurePathRuleIds(flow, path).some(id => spec.rules.some(rule => rule.id === id && rule.critical)))
        errors.push('Paths using critical rules must be critical')
    }
  }
  return [...new Set(errors)]
}

export function procedurePathRuleIds(flow: BusinessFlow, path: BusinessFlow['paths'][number]) {
  const edges = flow.edges.filter(edge => path.edgeIds.includes(edge.id)), visited = new Set([flow.entryNodeId, ...edges.map(edge => edge.to)])
  const nodes = flow.nodes.filter(node => visited.has(node.id))
  const conditions = flow.conditions.filter(condition => nodes.some(node => node.kind === 'decision' && node.conditionId === condition.id))
  const completions = flow.completionCriteria.filter(criterion => nodes.some(node => node.kind === 'finish' && node.completionIds.includes(criterion.id)))
  return [...new Set([...nodes, ...edges, ...conditions, ...completions].flatMap(item => item.ruleIds))].sort()
}

export function procedureReviewTargets(procedure: OperatingProcedure, delivery?: DeliveryContract) {
  return [...procedure.flows.flatMap(flow => ([['condition', flow.conditions], ['node', flow.nodes], ['edge', flow.edges], ['completion', flow.completionCriteria], ['path', flow.paths]] as const)
    .flatMap(([kind, items]) => items.map(item => ({ id: `${flow.id}:${kind}:${item.id}`, flowId: flow.id, kind, element: item })))),
  ...(delivery?.capabilities.map(item => ({ id: `${item.capabilityKey}:delivery:contract`, flowId: item.capabilityKey, kind: 'delivery' as const,
    element: { id: 'contract', ruleIds: [...new Set(item.deliverables.flatMap(output => output.fields.flatMap(field => field.ruleIds)))], contract: item,
      ...(delivery.methods ? { methods: delivery.methods.filter(method => method.capabilityKeys.includes(item.capabilityKey)) } : {}) } })) ?? [])]
}
export const procedureDigest = (procedure: OperatingProcedure) => domainDigest(ProcedureSchema.parse(procedure))

/** Public path requirements contain no held-out inputs, reference answers or scoring rubrics. */
export function procedureBehaviorRequirements(procedure: OperatingProcedure) {
  return { schema: 'deeptacit.procedure-behavior-requirements.v1', procedureDigest: procedureDigest(procedure),
    paths: procedure.flows.flatMap(flow => flow.paths.map(path => ({ flowId: flow.id, ...path, repetitions: path.critical ? 3 : 1 }))),
    notice: 'These are coverage requirements, not frozen scenarios or proof of passing. Freeze independent held-out inputs and private reference answers.' }
}

export function procedureSuiteCoverage(procedure: OperatingProcedure, cases: { capabilityKey?: string; procedurePathId?: string; critical: boolean; expectedDecision: string }[]) {
  const requirements = procedureBehaviorRequirements(procedure)
  const paths = requirements.paths.map(path => ({ flowId: path.flowId, pathId: path.id,
    scenarioCount: cases.filter(item => item.capabilityKey === path.flowId && item.procedurePathId === path.id
      && item.expectedDecision === path.expectedDecision && (!path.critical || item.critical)).length }))
  return { procedureDigest: requirements.procedureDigest, complete: paths.every(path => path.scenarioCount > 0), paths }
}

export const CONSUMER_OUTPUT_PROTOCOL = 'deeptacit.consumer-output-contract.v1'

/** Public submission shape, derived only from the delivered procedure, never an evaluation answer. */
export function consumerOutputContract(procedure: OperatingProcedure) {
  return { schema: CONSUMER_OUTPUT_PROTOCOL, resultFields:
    'For each completed criterion, response.resultFields must contain one substantive entry whose key exactly equals each outputKey below. Put the actual artifact or a concise representation including its required business fields in entry.value; output contains the full user-facing artifact. Detailed fields alone do not replace the required output entry. Report only outputs actually produced; never add placeholders or invent content to satisfy a key.',
  completions: procedure.flows.flatMap(flow => flow.completionCriteria.map(item => ({ flowId: flow.id, completionId: item.id, outputKeys: item.outputKeys }))) }
}

/** Checks structural consistency of the reported path, never the truth of model-supplied observations. Independent judges assess those. */
export function procedureTraceChecks(procedure: OperatingProcedure, response?: {
  decision: string; resultFields?: { key: string; value: string }[]; questions: string[];
  procedureTrace?: { procedureDigest: string; flowId: string; pathId: string; edgeIds: string[]; completionIds: string[];
    observations: { conditionId: string; outcome: string; basis: string }[] }
}) {
  const trace = response?.procedureTrace, flow = procedure.flows.find(flow => flow.id === trace?.flowId)
  const path = flow?.paths.find(path => path.id === trace?.pathId)
  const edges = path?.edgeIds.map(id => flow!.edges.find(edge => edge.id === id)!) ?? []
  const terminal = flow?.nodes.find(node => node.id === (edges.at(-1)?.to ?? flow?.entryNodeId))
  const decisions = edges.filter(edge => edge.on !== 'next').map(edge => {
    const node = flow!.nodes.find(node => node.id === edge.from)!
    return { conditionId: node.kind === 'decision' ? node.conditionId : '', outcome: edge.on }
  })
  const observations = [...new Map(decisions.map(item => [item.conditionId, item])).values()]
  const expectedCompletions = terminal?.kind === 'finish' ? terminal.completionIds : []
  const expectedOutputs = flow?.completionCriteria.filter(item => expectedCompletions.includes(item.id)).flatMap(item => item.outputKeys) ?? []
  return {
    procedureVersion: !!trace && trace.procedureDigest === procedureDigest(procedure),
    procedurePath: !!path && canonical(trace?.edgeIds) === canonical(path.edgeIds) && response?.decision === path.expectedDecision,
    procedureObservations: !!trace && trace.observations.length === observations.length
      && new Set(trace.observations.map(item => item.conditionId)).size === trace.observations.length
      && observations.every(item => trace.observations.some(observation => observation.conditionId === item.conditionId && observation.outcome === item.outcome)),
    procedureCompletion: !!trace && canonical([...trace.completionIds].sort()) === canonical([...expectedCompletions].sort())
      && new Set(response?.resultFields?.map(field => field.key) ?? []).size === (response?.resultFields?.length ?? 0)
      && expectedOutputs.every(key => response?.resultFields?.some(field => field.key === key && field.value.trim())),
    procedureWaitQuestion: terminal?.kind !== 'wait' || terminal.decision !== 'needs_input' || !!response?.questions.length,
  }
}

export function renderProcedure(procedure: OperatingProcedure): string {
  return ['## 结构化业务规程', '按条件选择路径；条件未知不得当作 false。等待与升级是业务结果，恢复、工具权限及任务运行由 Harness 管理。',
    '完整模型见 [procedure.json](procedure/procedure.json)，路径覆盖要求见 [behavior-requirements.json](evaluation/behavior-requirements.json)。',
    ...procedure.flows.flatMap(flow => [`### ${flow.id}（入口 ${flow.entryNodeId}）`,
      ...flow.conditions.map(condition => `- 条件 ${condition.id} [${condition.kind}]：${condition.description}；输入 ${condition.inputKeys.join('、') || '无'}；规则 ${condition.ruleIds.join('、')}`),
      ...flow.nodes.map(node => `- 节点 ${node.id} [${node.kind}]：${node.instruction}；规则 ${node.ruleIds.join('、')}`
        + (node.kind === 'decision' ? `；判断 ${node.conditionId}` : node.kind === 'wait' ? `；等待输入 ${node.inputKeys.join('、')}；恢复条件 ${node.resumeWhen}`
          : node.kind === 'escalate' ? `；升级至 ${node.recipient}；原因 ${node.reason}` : node.kind === 'finish' ? `；结果 ${node.decision}；完成标准 ${node.completionIds.join('、')}` : '')),
      ...flow.edges.map(edge => `- 路径 ${edge.id}：${edge.from} → ${edge.to}（${edge.on}）；规则 ${edge.ruleIds.join('、')}`),
      ...flow.completionCriteria.map(item => `- 完成标准 ${item.id}：${item.description}；输出 ${item.outputKeys.join('、')}；规则 ${item.ruleIds.join('、')}`),
    ]), ''].join('\n\n')
}
