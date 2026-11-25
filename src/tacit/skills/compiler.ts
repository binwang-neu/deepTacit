/** Pure text-only compiler: no model calls, arbitrary output paths or business operations. */
import { gzipSync } from 'node:zlib'
import { domainDigest, canonical } from '../domain/repository.ts'
import { LEGACY_SKILL_COMPILER, CAPABILITY_SKILL_COMPILER, SKILL_COMPILER, SKILL_TARGET, SkillName, type SkillSpec } from './contracts.ts'
import { CapabilityBundleSchema, capabilityBundleDigest, type CapabilityBundle } from './capabilities.ts'
import { ProcedureSchema, procedureDigest, procedureBehaviorRequirements, procedureReviewTargets, procedurePathRuleIds, renderProcedure } from './procedure.ts'
import { z } from 'zod'
import { portableEntry, portableDescription, portableRules, portableExceptions } from './portable.ts'
import { resolveEngineeringMethods } from './methods.ts'
import { DELIVERY_COMPILER, PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_POLICY, isPortablePolicy, isPortableCompiler, capabilityResources, renderEvidencePlan, PORTABLE_DELIVERY_POLICY, isDeliveryCompiler, deliveryCompiler, renderWorkMethods, SkillDeliveryContract, deliveryPaths, renderDeliverables, renderOperations, workbuddyAdapter } from './deliverables.ts'

interface SkillManifestCommon {
  name: string; title: string; status: 'draft'; level: 'advisory'; compiler: string; target: string; inputDigest: string;
  contentDigest: string; blockers: string[]; expertConfirmation: false; files: { path: string; digest: string; bytes: number }[]
}
export interface LegacySkillManifest extends SkillManifestCommon { schema: 'deeptacit.skill-package.v1' }
export interface CapabilitySkillManifest extends SkillManifestCommon {
  schema: 'deeptacit.skill-package.v2'; capabilityBundleDigest: string; capabilityIds: string[]; outputMode: 'single' | 'pack';
  businessTaskCoverage: { total: number; covered: number; partial: number; uncovered: number; complete: boolean }
}
export interface ProcedureSkillManifest extends Omit<CapabilitySkillManifest, 'schema'> {
  schema: 'deeptacit.skill-package.v3'; procedureDigest: string; deliveryDigest?: string
}
export interface SkillBundle {
  manifest: LegacySkillManifest | CapabilitySkillManifest | ProcedureSkillManifest
  files: { path: string; content: string }[]
}
export const bundleDigest = (bundle: SkillBundle) => domainDigest(bundle)
const list = (values: string[]) => values.map(value => '- ' + value).join('\n')
const fieldTable = (fields: SkillSpec['inputs']) => fields.map(item => `- ${item.key}${item.required ? '（必填）' : '（选填）'}：${item.description}`).join('\n')

/** Packages are compiled only from a validated Capability Bundle; the source SkillSpec is retained inside that immutable bundle. */
export function compileSkill(raw: unknown, inputDigest: string, outputMode: 'single' | 'pack' = 'single'): SkillBundle {
  const capabilityBundle = CapabilityBundleSchema.parse(raw), spec = capabilityBundle.spec
  const procedure = spec.procedure, delivery = spec.delivery, compiler = delivery ? deliveryCompiler(delivery.schema) : procedure ? SKILL_COMPILER : CAPABILITY_SKILL_COMPILER
  if (!/^[a-f0-9]{64}$/.test(inputDigest)) throw new Error('Invalid skill input digest')
  const blockers = [...spec.rules.filter(rule => spec.schema !== 'deeptacit.skill-spec.v3' && rule.critical && rule.nature === 'inference').map(rule => '关键规则仍为推断：' + rule.id),
    ...spec.questions.filter(question => spec.schema === 'deeptacit.skill-spec.v3' ? !['runtime', 'release'].includes(question.impact!.resolution) : question.blocking).map(question => '关键追问尚未解决：' + question.id),
    ...capabilityBundle.coverage.gapTaskIds.map(taskId => '业务任务覆盖仍有缺口：' + taskId),
    '尚未通过独立规则核验、实际装载行为评测及业务审阅']
  const portable = isPortablePolicy(delivery?.schema)
  const instructions = portable ? portableEntry(spec) : delivery ? [ `# ${spec.title}`, spec.purpose,
    '辅助用途，尚未正式发布或获得专家确认；不能声称已完成真实执行、审计或批准。',
    '## 选择用途', ...delivery.capabilities.map(item => `- ${item.capabilityKey}（${item.use}）：${item.purpose}`),
    '## 执行与交付',
    '1. 按当前任务选择用途，读取[操作步骤](references/operations.md)中的对应能力；只取得该用途需要的输入。',
    '2. 按需核读[业务规则](references/business-rules.md)、[例外](references/exceptions.md)及[结构化规程](procedure/procedure.json)，保留范围、来源版本及推断性质。',
    '3. 使用[成果模板](templates/deliverables.md)完成用户要求的实际成果。文件名与格式服从用户任务；内部逻辑输出键不替代业务交付。',
    '4. 缺口先在授权材料内检索核对；不影响当前成果则标记后继续，只影响某项判断则限制该项。核心语义、权限或真实执行证据不足时，仅保留对应认证/执行结论。不得编造事实。',
    '## 依赖与回查', spec.toolDependencies.length ? list(spec.toolDependencies.map(tool => `${tool.name}（${tool.required ? '必需' : '可选'}）：${tool.reason}`)) : '使用消费者实际提供且获授权的材料读取和成果编辑能力，不假设业务系统权限。',
    '[来源与版本](provenance/rule-refs.json) · [完成契约](delivery/contract.json) · [WorkBuddy 装载说明](references/workbuddy.md)',
    '工具声明不授予权限；缺少工具只限制相关操作。无法生成文件时如实说明并保留可保存的成果正文。',
    '## 边界', list(spec.limitations), '',
  ].join('\n\n') : [ `# ${spec.title}`, '技能草案：仅用于隔离试用，未发布，未获得专家确认。', spec.purpose,
    '## 适用范围', canonical(spec.scope), ...(spec.schema === 'deeptacit.skill-spec.v3' ? ['以上为共同路由范围，空字段不代表通用授权。每条规则的原始流程、版本和节点见 [业务规则](references/business-rules.md)；使用前逐项匹配，未知仅暂停相关路径，冲突则不适用。多个原始范围不自动合并为一个业务流程。'] : []), list(spec.appliesTo), '## 不适用范围', list(spec.notApplicableTo),
    '## 输入', fieldTable(spec.inputs), '## 工作步骤',
    ...(procedure ? [renderProcedure(procedure)] : spec.steps.map((step, index) => `${index + 1}. ${step.instruction}\n   规则：${step.ruleIds.join('、')}；输入：${step.inputKeys.join('、') || '按场景核对'}`)),
    '详细判断条件见 [业务规则](references/business-rules.md)，例外与追问见 [例外处理](references/exceptions.md)。',
    '## 输出', fieldTable(spec.outputs), '使用 [结果模板](templates/check-result.md)，区分事实、推断、不确定性及依据。',
    '## 工具依赖', spec.toolDependencies.length ? spec.toolDependencies.map(tool => `- ${tool.name}（${tool.required ? '必需' : '可选'}）：${tool.reason}`).join('\n') : '仅依据用户提供的业务材料进行辅助判断。',
    '声明依赖不授予工具或系统权限；依赖不足时说明缺失，不编造读取或业务操作结果。',
    ...(procedure?.engineeringMethods?.length ? ['## 工程方法依据', '工程方法契约及条款见 [规程依据](provenance/procedure-refs.json)。它只定义辅助对照方法，不是客户业务事实、工具执行回执或专家批准。'] : []),
    '## 完成标准', '输出约定字段，交代核查范围、适用规则、依据和未决问题；关键条件未知时先追问。不得把建议或草案表述为生产系统已执行。',
    '## 限制', list(spec.limitations), '## 当前草案缺口', list(blockers), '' ].join('\n\n')
  const buildInfo = { schema: 'deeptacit.skill-build-info.v1', buildId: domainDigest([capabilityBundle.lineageId, capabilityBundle.sourceSpecRevisionId,
    capabilityBundleDigest(capabilityBundle), inputDigest, spec.name, outputMode, compiler, SKILL_TARGET]), compiler, target: SKILL_TARGET,
    lineageId: capabilityBundle.lineageId, sourceSpecRevisionId: capabilityBundle.sourceSpecRevisionId,
    capabilityBundleDigest: capabilityBundleDigest(capabilityBundle), inputDigest, skillName: spec.name, outputMode,
    ...(procedure ? { procedureDigest: procedureDigest(procedure), procedureSchema: procedure.schema } : {}),
    ...(delivery ? { deliveryDigest: domainDigest(delivery) } : {}) }
  const files = [
    ...capabilityResources(delivery ?? { schema: 'deeptacit.skill-delivery-contract.v1', capabilities: [] }, spec.steps),
    ...(delivery?.schema === EVIDENCE_DELIVERY_POLICY ? [{ path: 'references/evidence-plan.md', content: renderEvidencePlan(delivery) }, { path: 'delivery/steps.json', content: canonical(spec.steps.map(({ id, instruction }) => ({ id, instruction }))) }] : []),
    { path: 'BUILD_INFO.json', content: canonical(buildInfo) },
    { path: 'SKILL.md', content: `---\nname: ${spec.name}\ndescription: ${JSON.stringify(portableDescription(spec))}\n---\n\n${instructions}` },
    { path: 'capabilities/index.json', content: canonical({ schema: 'deeptacit.skill-capability-index.v1', lineageId: capabilityBundle.lineageId,
      capabilities: capabilityBundle.capabilities }) },
    { path: 'references/business-rules.md', content: portable ? portableRules(spec) : ['# 业务规则', ...spec.rules.map(rule =>
      `## ${rule.id}\n\n性质：${rule.nature === 'inference' ? spec.schema === 'deeptacit.skill-spec.v3' ? '推断产生；支持程度由独立核验另行记录，不能改标为原文明示' : '推断，不能作为已确认规则' : '有业务证据，仍待技能核验'}\n\n逐规则原始适用范围：${rule.sourceScopes ? canonical(rule.sourceScopes) + (delivery ? '。按当前用途匹配必要范围；未知仅限制对应实例判断，继续完成有依据的解释、比较和规范交付。范围冲突不适用，空值不代表授权。' : '。必须逐项匹配；未知先追问，范围冲突不适用。总范围仅用于路由，不能把空值解释为通用授权。') : '与技能范围相同'}\n\n条件：${rule.condition}\n\n处理：${rule.instruction}\n\n例外：\n${list(rule.exceptions)}\n\n知识修订：${rule.knowledgeRevisionIds.join('、')}\n\n工作上下文：\n${(rule.workContext ?? []).map(context => canonical(context)).join('\n')}${rule.discoveryReferences ? '\n\n可审查论证（确切知识与原件修订）：\n' + canonical(rule.discoveryReferences) : ''}`), '' ].join('\n\n') },
    { path: 'references/exceptions.md', content: portable ? portableExceptions(spec) : ['# 例外与追问', ...spec.questions.map(question =>
      `## ${question.id}\n\n${question.question}\n\n原因：${question.reason}\n\n${question.impact ? '缺口处理：' + canonical(question.impact) + (delivery ? '。先在授权材料内解决；仍未知时按用途限定对应判断，保留已有交付。仅影响下一步行动时提出必要追问。' : '。只在对应路径触发必要追问；辅助对照完成不等于真实业务完成。') : question.blocking ? '该问题阻断正式发布。' : '使用技能时按适用场景补充。'}`), '' ].join('\n\n') },
    { path: 'templates/check-result.md', content: delivery ? '# 逻辑结果追踪\n\n内部输出键只用于规程追踪，不是最终交付格式。按[成果模板](deliverables.md)交付用户要求的成果，保留来源、未知及适用边界。\n' : ['# 核查结果', ...spec.outputs.map(field => `## ${field.key}\n\n${field.description}`), '## 依据与未决问题\n\n逐项标明规则 ID、输入依据、推断和需要业务人员回答的问题。', '' ].join('\n\n') },
    { path: 'provenance/rule-refs.json', content: canonical({ schema: 'deeptacit.skill-provenance.v1', rules: spec.rules.map(rule => ({
      ...(rule.evidenceSources ? { evidenceSources: rule.evidenceSources } : {}),
      id: rule.id, ...(rule.discoveryReferences ? { origin: rule.nature, discoveryReferences: rule.discoveryReferences } : {}), ...(rule.sourceScopes ? { sourceScopes: rule.sourceScopes } : {}), ...(rule.workContext ? { workContext: rule.workContext } : {}), knowledgeRevisionIds: [...rule.knowledgeRevisionIds].sort(), citations: rule.citations.map(({ materialRevisionId, regionId }) => ({ materialRevisionId, regionId })) })) }) },
    { path: 'provenance/content-routing.json', content: canonical({ schema: 'deeptacit.content-routing.v1', items: capabilityBundle.content }) },
    { path: 'provenance/business-task-coverage.json', content: canonical({ ...capabilityBundle.coverage, tasks: capabilityBundle.businessTasks }) },
    ...(isPortablePolicy(delivery?.schema) ? [{ path: 'references/work-methods.md', content: renderWorkMethods(delivery!) }] : []),
    ...(delivery ? [
      { path: 'delivery/contract.json', content: canonical(delivery) },
      { path: 'references/operations.md', content: renderOperations(delivery, spec.steps) },
      { path: 'templates/deliverables.md', content: renderDeliverables(delivery) },
      { path: 'references/workbuddy.md', content: workbuddyAdapter },
    ] : []),
    ...(procedure ? [
      { path: 'procedure/procedure.json', content: canonical(procedure) },
      { path: 'evaluation/behavior-requirements.json', content: canonical(procedureBehaviorRequirements(procedure)) },
      { path: 'provenance/procedure-refs.json', content: canonical({ schema: 'deeptacit.procedure-provenance.v1',
        sourceSpecRevisionId: capabilityBundle.sourceSpecRevisionId, capabilityBundleDigest: capabilityBundleDigest(capabilityBundle),
        procedureDigest: procedureDigest(procedure), expertConfirmation: false,
        ...(procedure.engineeringMethods?.length ? { engineeringMethods: resolveEngineeringMethods(procedure.engineeringMethods) } : {}),
        targets: procedureReviewTargets(procedure, delivery).map(target => {
          const flow = procedure.flows.find(flow => flow.id === target.flowId)!
          const ids = 'ruleIds' in target.element ? target.element.ruleIds : procedurePathRuleIds(flow, target.element)
          return { id: target.id, kind: target.kind, flowId: target.flowId, ruleIds: ids,
            sources: spec.rules.filter(rule => ids.includes(rule.id)).map(rule => ({ ruleId: rule.id, nature: rule.nature,
              knowledgeRevisionIds: rule.knowledgeRevisionIds, ...(rule.workContext ? { workContext: rule.workContext } : {}),
              citations: rule.citations.map(({ materialRevisionId, regionId }) => ({ materialRevisionId, regionId })) })) }
        }) }) },
    ] : []),
  ].sort((a, b) => a.path.localeCompare(b.path))
  const coverage = capabilityBundle.coverage
  return { files, manifest: { ...(procedure ? { schema: 'deeptacit.skill-package.v3' as const, procedureDigest: procedureDigest(procedure) }
    : { schema: 'deeptacit.skill-package.v2' as const }), name: spec.name, title: spec.title, status: 'draft', level: 'advisory',
    compiler, ...(delivery ? { deliveryDigest: domainDigest(delivery) } : {}), target: SKILL_TARGET, inputDigest, capabilityBundleDigest: capabilityBundleDigest(capabilityBundle),
    capabilityIds: capabilityBundle.capabilities.map(item => item.capabilityId), outputMode,
    businessTaskCoverage: { total: coverage.total, covered: coverage.covered, partial: coverage.partial, uncovered: coverage.uncovered, complete: coverage.complete },
    contentDigest: domainDigest(files), blockers, expertConfirmation: false,
    files: files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) })) } }
}
const legacyPaths = ['SKILL.md', 'references/business-rules.md', 'references/exceptions.md', 'templates/check-result.md', 'provenance/rule-refs.json']
const capabilityPaths = [...legacyPaths, 'BUILD_INFO.json', 'capabilities/index.json', 'provenance/content-routing.json', 'provenance/business-task-coverage.json']
const procedurePaths = [...capabilityPaths, 'procedure/procedure.json', 'provenance/procedure-refs.json', 'evaluation/behavior-requirements.json']
export function validateBundle(bundle: SkillBundle): void {
  const digest = z.string().regex(/^[a-f0-9]{64}$/), common = {
    name: SkillName, title: z.string().min(1), status: z.literal('draft'), level: z.literal('advisory'), target: z.literal(SKILL_TARGET),
    inputDigest: digest, contentDigest: digest, expertConfirmation: z.literal(false), blockers: z.array(z.string()).min(1),
    files: z.array(z.object({ path: z.string(), digest, bytes: z.number().int().min(0) }).strict()),
  }
  const capability = { capabilityBundleDigest: digest,
    capabilityIds: z.array(z.string().regex(/^cap_[a-f0-9]{32}$/)).min(1), outputMode: z.enum(['single', 'pack']),
    businessTaskCoverage: z.object({ total: z.number().int().min(1), covered: z.number().int().min(0), partial: z.number().int().min(0),
      uncovered: z.number().int().min(0), complete: z.boolean() }).strict() }
  const schema = z.object({ files: z.array(z.object({ path: z.string(), content: z.string() }).strict()),
    manifest: z.discriminatedUnion('schema', [
      z.object({ schema: z.literal('deeptacit.skill-package.v1'), ...common, compiler: z.literal(LEGACY_SKILL_COMPILER) }).strict(),
      z.object({ schema: z.literal('deeptacit.skill-package.v2'), ...common, ...capability, compiler: z.literal(CAPABILITY_SKILL_COMPILER) }).strict(),
      z.object({ schema: z.literal('deeptacit.skill-package.v3'), ...common, ...capability, compiler: z.enum([SKILL_COMPILER, DELIVERY_COMPILER, PORTABLE_DELIVERY_COMPILER, EVIDENCE_DELIVERY_COMPILER]), procedureDigest: digest, deliveryDigest: digest.optional() }).strict(),
    ]) }).strict()
  schema.parse(bundle)
  const deliveryContract = bundle.manifest.compiler === EVIDENCE_DELIVERY_COMPILER ? SkillDeliveryContract.parse(JSON.parse(bundle.files.find(file => file.path === 'delivery/contract.json')?.content ?? '{}')) : undefined
  const paths = isDeliveryCompiler(bundle.manifest.compiler) ? [...procedurePaths, ...deliveryPaths, ...(isPortableCompiler(bundle.manifest.compiler) ? ['references/work-methods.md', ...(bundle.manifest.compiler === EVIDENCE_DELIVERY_COMPILER ? ['references/evidence-plan.md', 'delivery/steps.json', ...deliveryContract!.capabilities.map(item => `references/capability-${item.capabilityKey}.md`)] : [])] : [])] : bundle.manifest.schema === 'deeptacit.skill-package.v1' ? legacyPaths : bundle.manifest.schema === 'deeptacit.skill-package.v3' ? procedurePaths : capabilityPaths
  if (bundle.manifest.files.length !== paths.length || bundle.files.length !== paths.length
    || canonical(bundle.manifest.files.map(file => file.path).sort()) !== canonical([...paths].sort())
    || canonical(bundle.files.map(file => file.path).sort()) !== canonical([...paths].sort())
    || bundle.manifest.contentDigest !== domainDigest(bundle.files) || bundle.manifest.status !== 'draft' || bundle.manifest.expertConfirmation !== false)
    throw new Error('Invalid skill bundle structure or digest')
  for (const file of bundle.files) {
    const entry = bundle.manifest.files.find(item => item.path === file.path)
    if (!entry || entry.digest !== domainDigest(file.content) || entry.bytes !== Buffer.byteLength(file.content)) throw new Error('Skill resource digest mismatch')
  }
  if (bundle.manifest.schema === 'deeptacit.skill-package.v3') {
    const resource = (path: string) => JSON.parse(bundle.files.find(file => file.path === path)!.content)
    const procedure = ProcedureSchema.parse(resource('procedure/procedure.json')), provenance = resource('provenance/procedure-refs.json'), build = resource('BUILD_INFO.json')
    if (isDeliveryCompiler(bundle.manifest.compiler)) {
      const delivery = SkillDeliveryContract.parse(resource('delivery/contract.json'))
      if (domainDigest(delivery) !== bundle.manifest.deliveryDigest || build.deliveryDigest !== bundle.manifest.deliveryDigest
        || deliveryCompiler(delivery.schema) !== bundle.manifest.compiler
        || isPortablePolicy(delivery.schema) && bundle.files.find(file => file.path === 'references/work-methods.md')?.content !== renderWorkMethods(delivery)
        || delivery.schema === EVIDENCE_DELIVERY_POLICY && bundle.files.find(file => file.path === 'references/evidence-plan.md')?.content !== renderEvidencePlan(delivery)
        || bundle.files.find(file => file.path === 'templates/deliverables.md')!.content !== renderDeliverables(delivery)
        || bundle.files.find(file => file.path === 'references/workbuddy.md')!.content !== workbuddyAdapter)
        throw new Error('Delivery contract, template and version must agree')
      if (delivery.schema === EVIDENCE_DELIVERY_POLICY) {
        const steps = z.array(z.object({ id: z.string(), instruction: z.string() }).strict()).parse(resource('delivery/steps.json'))
        if (bundle.files.find(item => item.path === 'references/operations.md')?.content !== renderOperations(delivery, steps)) throw new Error('Delivery operations differ from contract')
        for (const file of capabilityResources(delivery, steps)) if (bundle.files.find(item => item.path === file.path)?.content !== file.content)
          throw new Error('Delivery capability resource differs from contract')
      }
    } else if (bundle.manifest.deliveryDigest) throw new Error('Legacy compiler cannot declare a delivery contract')
    if (canonical(provenance.engineeringMethods ?? []) !== canonical(resolveEngineeringMethods(procedure.engineeringMethods)))
      throw new Error('Engineering method contracts must match the pinned procedure references')
    if (procedureDigest(procedure) !== bundle.manifest.procedureDigest || build.procedureDigest !== bundle.manifest.procedureDigest
      || provenance.procedureDigest !== bundle.manifest.procedureDigest || provenance.capabilityBundleDigest !== bundle.manifest.capabilityBundleDigest
      || provenance.sourceSpecRevisionId !== build.sourceSpecRevisionId || provenance.expertConfirmation !== false
      || canonical(resource('evaluation/behavior-requirements.json')) !== canonical(procedureBehaviorRequirements(procedure))
      || canonical(provenance.targets?.map((target: { id: string }) => target.id)) !== canonical(procedureReviewTargets(procedure, isDeliveryCompiler(bundle.manifest.compiler) ? SkillDeliveryContract.parse(resource('delivery/contract.json')) : undefined).map(target => target.id)))
      throw new Error('Procedure, evidence, version and behavior requirements must agree')
  }
}
/** Deterministic ustar/gzip download. Only regular UTF-8 files, no arbitrary paths or symlinks. */
export function skillArchive(bundle: SkillBundle): Buffer {
  validateBundle(bundle)
  const entries = [...bundle.files, { path: 'manifest.json', content: canonical(bundle.manifest) }].sort((a, b) => a.path.localeCompare(b.path))
  const parts: Buffer[] = []
  for (const entry of entries) {
    const path = bundle.manifest.name + '/' + entry.path
    if (!/^deeptacit-[a-z0-9-]+\/(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9_.-]+$/.test(path) || Buffer.byteLength(path) > 100) throw new Error('Unsupported archive path')
    const content = Buffer.from(entry.content), header = Buffer.alloc(512)
    header.write(path, 0, 100, 'utf8')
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
