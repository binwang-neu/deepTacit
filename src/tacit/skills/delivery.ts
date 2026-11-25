/** Deterministic promotion gate and single/pack delivery planning. This produces draft artifacts, never a formal release. */
import { gzipSync } from 'node:zlib'
import { canonical, domainDigest } from '../domain/repository.ts'
import { SkillSpecSchema, type SkillSpec } from './contracts.ts'
import { buildCapabilityBundle, CapabilityBundleSchema, type CapabilityBundle, type Capability } from './capabilities.ts'
import { compileSkill, validateBundle, type SkillBundle } from './compiler.ts'
import { renderProcedure } from './procedure.ts'
import { subsetDelivery } from './deliverables.ts'

export type OutputMode = 'single' | 'pack'
export interface PromotionGate {
  capabilityId: string
  decision: 'promote' | 'candidate' | 'router'
  eligible: boolean
  checks: { verifiedRules: boolean; noReviewContent: boolean; taskCoverage: boolean; standaloneContract: boolean; rulesBound?: boolean }
  blockers: string[]
  eligibilityStage?: 'candidate_structure'
}
export interface CapabilityDestination {
  capabilityId: string
  destination: 'router' | 'standalone'
  skillName: string
  reason: string
}
export interface SkillDeliveryPlan {
  schema: 'deeptacit.skill-delivery-plan.v1'
  mode: OutputMode
  routerName: string
  gates: PromotionGate[]
  destinations: CapabilityDestination[]
}
export interface SkillOutput {
  schema: 'deeptacit.skill-output.v1'
  mode: OutputMode
  capabilityBundleDigest: string
  plan: SkillDeliveryPlan
  router: SkillBundle
  standalones: SkillBundle[]
  /** Isolated review artifacts only; these do not acquire an execution destination or pass promotion. */
  standaloneDrafts?: { capabilityId: string; blockers: string[]; bundle: SkillBundle }[]
}
export const skillOutputDigest = (output: SkillOutput) => domainDigest(output)

function gateCapability(bundle: CapabilityBundle, capability: Capability): PromotionGate {
  const content = bundle.content.filter(item => item.capabilityIds.includes(capability.capabilityId))
  const tasks = bundle.businessTasks.filter(item => item.capabilityIds.includes(capability.capabilityId) || item.required && !item.capabilityIds.length)
  const discoveryPolicy = bundle.spec.schema === 'deeptacit.skill-spec.v3'
  const rulesBound = content.filter(item => item.kind === 'rule').length > 0 && content.filter(item => item.kind === 'rule').every(item => ['reference', 'verified'].includes(item.disposition))
  const checks = {
    ...(discoveryPolicy ? { rulesBound } : {}),
    verifiedRules: content.filter(item => item.kind === 'rule').length > 0 && content.filter(item => item.kind === 'rule').every(item => item.disposition === 'verified'),
    noReviewContent: !content.some(item => item.disposition === 'needs_review'),
    taskCoverage: !tasks.some(item => item.status === 'partial' || item.status === 'uncovered'),
    standaloneContract: capability.inputKeys.length > 0 && capability.outputKeys.length > 0,
  }
  const blockers = [!(discoveryPolicy ? rulesBound : checks.verifiedRules) && (discoveryPolicy ? '能力规则未全部绑定可编制依据' : '能力规则未全部进入 verified 分流'), !checks.noReviewContent && '能力仍含 needs_review 内容',
    !checks.taskCoverage && '能力关联的业务任务存在覆盖缺口', !checks.standaloneContract && '能力缺少独立输入或输出契约'].filter((item): item is string => !!item)
  return { capabilityId: capability.capabilityId, decision: blockers.length ? 'router' : discoveryPolicy ? 'candidate' : 'promote', eligible: blockers.length === 0, checks, blockers, ...(discoveryPolicy ? { eligibilityStage: 'candidate_structure' as const } : {}) }
}

/** Every active capability receives exactly one execution destination. A router may route to a standalone but does not own its execution. */
export function planSkillDelivery(raw: unknown, mode: OutputMode, maxStandalone = 5): SkillDeliveryPlan {
  const bundle = CapabilityBundleSchema.parse(raw)
  if (!Number.isSafeInteger(maxStandalone) || maxStandalone < 0 || maxStandalone > 20) throw new Error('Invalid standalone Skill limit')
  const gates = bundle.capabilities.map(capability => gateCapability(bundle, capability))
  const selected = new Set(mode === 'pack' ? gates.filter(gate => gate.eligible).slice(0, maxStandalone).map(gate => gate.capabilityId) : [])
  const destinations = bundle.capabilities.map(capability => {
    const standalone = selected.has(capability.capabilityId)
    return { capabilityId: capability.capabilityId, destination: standalone ? 'standalone' as const : 'router' as const,
      skillName: standalone ? `deeptacit-cap-${capability.capabilityId.slice(4, 24)}` : bundle.spec.name,
      reason: standalone ? bundle.spec.schema === 'deeptacit.skill-spec.v3' ? '候选结构完整，已拆分为独立草案；支持资格由独立核验投影，不表示试用或发布通过。' : '通过独立 Skill 晋级门并进入 pack。' : mode === 'single' ? 'single 输出由路由 Skill 内部交付。'
        : gates.find(gate => gate.capabilityId === capability.capabilityId)?.blockers.join('；') || '超过 pack 的独立 Skill 数量上限。' }
  })
  if (destinations.length !== bundle.capabilities.length || new Set(destinations.map(item => item.capabilityId)).size !== bundle.capabilities.length
    || destinations.some(item => mode === 'single' && item.destination !== 'router')) throw new Error('Every capability must have exactly one delivery destination')
  return { schema: 'deeptacit.skill-delivery-plan.v1', mode, routerName: bundle.spec.name, gates, destinations }
}

function standaloneSpec(bundle: CapabilityBundle, capability: Capability, skillName: string): SkillSpec {
  const ruleIds = new Set(capability.ruleIds), inputKeys = new Set(capability.inputKeys), stepIds = new Set(capability.stepIds)
  const questions = bundle.spec.questions.filter(item => bundle.spec.schema === 'deeptacit.skill-spec.v3'
    ? item.impact!.capabilityKeys.some(key => stepIds.has(key)) : !item.ruleIds.length || item.ruleIds.some(id => ruleIds.has(id)))
  // Question inputs belong to the capability's dependency closure, even when not listed on its step.
  for (const question of questions) if (question.inputKey) inputKeys.add(question.inputKey)
  return SkillSpecSchema.parse({ ...bundle.spec, name: skillName, title: capability.title.length > 160 ? capability.title.slice(0, 159) + '…' : capability.title,
    ...(bundle.spec.delivery ? { delivery: subsetDelivery(bundle.spec.delivery, [...stepIds]) } : {}),
    description: `独立交付能力：${capability.title}`.slice(0, 1000),
    outputs: bundle.spec.outputs.filter(item => capability.outputKeys.includes(item.key)),
    inputs: bundle.spec.inputs.filter(item => inputKeys.has(item.key)),
    rules: bundle.spec.rules.filter(item => ruleIds.has(item.id)),
    steps: bundle.spec.steps.filter(item => stepIds.has(item.id)).map(step => ({ ...step, ruleIds: step.ruleIds.filter(id => ruleIds.has(id)), inputKeys: step.inputKeys.filter(key => inputKeys.has(key)) })),
    questions: questions.map(item => ({ ...item, ruleIds: item.ruleIds.filter(id => ruleIds.has(id)), ...(item.impact ? { impact: { ...item.impact,
      capabilityKeys: item.impact.capabilityKeys.filter(key => stepIds.has(key)),
      pathIds: item.impact.pathIds.filter(id => bundle.spec.procedure!.flows.some(flow => stepIds.has(flow.id) && flow.paths.some(path => path.id === id))),
      conditionIds: item.impact.conditionIds.filter(id => bundle.spec.procedure!.flows.some(flow => stepIds.has(flow.id) && flow.conditions.some(condition => condition.id === id))) } } : {}) })),
    ...(bundle.spec.procedure ? { procedure: { ...bundle.spec.procedure, flows: bundle.spec.procedure.flows.filter(flow => stepIds.has(flow.id)) } } : {}),
  })
}

function rewriteRouter(bundle: CapabilityBundle, compiled: SkillBundle, plan: SkillDeliveryPlan): SkillBundle {
  if (plan.mode === 'single') return compiled
  const internal = new Set(plan.destinations.filter(item => item.destination === 'router').map(item => item.capabilityId))
  const standalone = plan.destinations.filter(item => item.destination === 'standalone')
  const internalCapabilities = bundle.capabilities.filter(item => internal.has(item.capabilityId))
  const internalRuleIds = new Set(internalCapabilities.flatMap(item => item.ruleIds))
  const routeLines = standalone.map(item => `- ${item.capabilityId} → ${item.skillName}`).join('\n') || '- 当前 pack 没有晋级的独立 Skill。'
  const internalLines = internalCapabilities.map((item, index) => `${index + 1}. ${item.title}（${item.capabilityId}）`).join('\n') || '无；本包路由只负责选择独立 Skill。'
  const files = compiled.files.map(file => {
    if (file.path === 'SKILL.md') return { ...file, content: `---\nname: ${bundle.spec.name}\ndescription: ${JSON.stringify(bundle.spec.description)}\n---\n\n# ${bundle.spec.title} 路由\n\n技能草案：仅用于隔离试用，未发布，未获得专家确认。\n\n## 独立 Skill 路由\n\n${routeLines}\n\n## 路由内部交付\n\n${internalLines}\n\n路由不得执行已分配给独立 Skill 的能力；缺少目标 Skill 时明确报告，不降级伪装执行。\n`
      + (bundle.spec.procedure ? '\n规程与版本索引：[procedure.json](procedure/procedure.json)。完整模型用于路由与核对依据；仅执行本包内部负责的能力。\n'
        + (internalCapabilities.length ? renderProcedure({ ...bundle.spec.procedure, flows: bundle.spec.procedure.flows.filter(flow => internalCapabilities.some(capability => capability.lineageKey === flow.id)) }) : '') : '') }
    if (file.path === 'references/business-rules.md') return { ...file, content: ['# 路由内部业务规则', ...bundle.spec.rules.filter(rule => internalRuleIds.has(rule.id)).map(rule => `## ${rule.id}\n\n${rule.condition}\n\n${rule.instruction}`), ''].join('\n\n') }
    if (file.path === 'references/exceptions.md') return { ...file, content: ['# 路由内部例外与追问', ...bundle.spec.questions.filter(question => question.ruleIds.some(id => internalRuleIds.has(id))).map(question => `## ${question.id}\n\n${question.question}\n\n${question.reason}`), ''].join('\n\n') }
    if (file.path === 'capabilities/index.json') return { ...file, content: canonical({ schema: 'deeptacit.skill-capability-index.v1', lineageId: bundle.lineageId, deliveryPlan: plan }) }
    if (file.path === 'provenance/rule-refs.json') return { ...file, content: canonical({ schema: 'deeptacit.skill-provenance.v1', rules: bundle.spec.rules.filter(rule => internalRuleIds.has(rule.id)).map(rule => ({ id: rule.id, ...(rule.evidenceSources ? { evidenceSources: rule.evidenceSources } : {}), ...(rule.sourceScopes ? { sourceScopes: rule.sourceScopes } : {}), ...(rule.workContext ? { workContext: rule.workContext } : {}), knowledgeRevisionIds: [...rule.knowledgeRevisionIds].sort(), citations: rule.citations.map(({ materialRevisionId, regionId }) => ({ materialRevisionId, regionId })) })) }) }
    if (file.path === 'provenance/content-routing.json') return { ...file, content: canonical({ schema: 'deeptacit.content-routing.v1', deliveryPlan: plan, items: bundle.content }) }
    if (file.path === 'provenance/business-task-coverage.json') return { ...file, content: canonical({ ...bundle.coverage, deliveryPlan: plan, tasks: bundle.businessTasks }) }
    return file
  }).sort((a, b) => a.path.localeCompare(b.path))
  const manifest = { ...compiled.manifest, outputMode: 'pack' as const, contentDigest: domainDigest(files),
    files: files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) })) }
  const result: SkillBundle = { files, manifest }
  validateBundle(result)
  return result
}

export function compileSkillOutput(raw: unknown, inputDigest: string, mode: OutputMode, includeUnpromotedDrafts = false): SkillOutput {
  const bundle = CapabilityBundleSchema.parse(raw), plan = planSkillDelivery(bundle, mode)
  const router = rewriteRouter(bundle, compileSkill(bundle, inputDigest, mode), plan)
  const compileStandalone = (capability: Capability, name: string) => {
    const spec = standaloneSpec(bundle, capability, name)
    const standaloneBundle = buildCapabilityBundle(spec, bundle.lineageId, bundle.sourceSpecRevisionId)
    return compileSkill(standaloneBundle, domainDigest([inputDigest, capability.capabilityId, name]), 'pack')
  }
  const standalones = plan.destinations.filter(item => item.destination === 'standalone').map(destination => {
    return compileStandalone(bundle.capabilities.find(item => item.capabilityId === destination.capabilityId)!, destination.skillName)
  })
  const standaloneDrafts = mode === 'pack' && includeUnpromotedDrafts ? plan.gates.filter(gate => !gate.eligible).map(gate => {
    const capability = bundle.capabilities.find(item => item.capabilityId === gate.capabilityId)!
    const compiled = compileStandalone(capability, `deeptacit-cap-${capability.capabilityId.slice(4, 24)}`)
    const files = compiled.files.map(file => file.path === 'SKILL.md'
      ? { ...file, content: file.content + '\n\n## 独立草稿尚未晋级\n\n仅供隔离核验；路由仍在内部负责此能力，不可装载为已发布 Skill。\n' + gate.blockers.map(item => '- ' + item).join('\n') + '\n' }
      : file.path === 'provenance/content-routing.json'
        ? { ...file, content: canonical({ ...JSON.parse(file.content), promotion: gate }) } : file)
    const draftBundle: SkillBundle = { files, manifest: { ...compiled.manifest,
      blockers: [...new Set([...compiled.manifest.blockers, ...gate.blockers])], contentDigest: domainDigest(files),
      files: files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) })) } }
    return { capabilityId: gate.capabilityId, blockers: [...gate.blockers],
      bundle: draftBundle }
  }) : []
  const output: SkillOutput = { schema: 'deeptacit.skill-output.v1', mode, capabilityBundleDigest: domainDigest(bundle), plan, router, standalones,
    ...(standaloneDrafts.length ? { standaloneDrafts } : {}) }
  validateSkillOutput(output)
  return output
}

export function validateSkillOutput(output: SkillOutput): void {
  if (output.schema !== 'deeptacit.skill-output.v1' || !['single', 'pack'].includes(output.mode)) throw new Error('Invalid Skill output')
  validateBundle(output.router)
  for (const bundle of output.standalones) validateBundle(bundle)
  const drafts = output.standaloneDrafts ?? []
  for (const draft of drafts) {
    validateBundle(draft.bundle)
    const gate = output.plan.gates.find(item => item.capabilityId === draft.capabilityId)
    if (!gate || gate.eligible || gate.decision !== 'router' || !gate.blockers.length
      || canonical(draft.blockers) !== canonical(gate.blockers)
      || draft.bundle.manifest.name !== `deeptacit-cap-${draft.capabilityId.slice(4, 24)}`
      || !output.plan.destinations.some(item => item.capabilityId === draft.capabilityId && item.destination === 'router'))
      throw new Error('Unpromoted standalone draft must retain its promotion blockers and router ownership')
  }
  const packages = [output.router, ...output.standalones, ...drafts.map(item => item.bundle)]
  if (new Set(drafts.map(item => item.capabilityId)).size !== drafts.length
    || new Set(packages.map(item => item.manifest.name)).size !== packages.length
    || output.mode === 'single' && drafts.length) throw new Error('Invalid standalone draft inventory')
  const standaloneNames = output.plan.destinations.filter(item => item.destination === 'standalone').map(item => item.skillName).sort()
  if (new Set(output.plan.destinations.map(item => item.capabilityId)).size !== output.plan.destinations.length
    || canonical(standaloneNames) !== canonical(output.standalones.map(item => item.manifest.name).sort())
    || output.mode === 'single' && output.standalones.length) throw new Error('Skill output violates unique delivery destinations')
}

/** Deterministic multi-package ustar/gzip archive for pack output. */
export function skillOutputArchive(output: SkillOutput): Buffer {
  validateSkillOutput(output)
  const packages = [output.router, ...output.standalones, ...(output.standaloneDrafts ?? []).map(item => item.bundle)]
  const entries = packages.flatMap(bundle => [...bundle.files, { path: 'manifest.json', content: canonical(bundle.manifest) }]
    .map(entry => ({ path: bundle.manifest.name + '/' + entry.path, content: entry.content }))).sort((a, b) => a.path.localeCompare(b.path))
  const parts: Buffer[] = []
  for (const entry of entries) {
    if (!/^deeptacit-[a-z0-9-]+\/(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9_.-]+$/.test(entry.path) || Buffer.byteLength(entry.path) > 100) throw new Error('Unsupported archive path')
    const content = Buffer.from(entry.content), header = Buffer.alloc(512)
    header.write(entry.path, 0, 100, 'utf8')
    const octal = (value: number, offset: number, length: number) => header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii')
    octal(0o644, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(content.length, 124, 12); octal(0, 136, 12)
    header.fill(32, 148, 156); header[156] = 48; header.write('ustar\0', 257, 6, 'ascii'); header.write('00', 263, 2, 'ascii')
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    parts.push(header, content, Buffer.alloc((512 - content.length % 512) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts), { level: 9 })
}
