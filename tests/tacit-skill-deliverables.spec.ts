import { expect, test } from 'vitest'
import { SkillSpecSchema } from '../src/tacit/skills/contracts.ts'
import { DELIVERY_COMPILER, DELIVERY_POLICY, PORTABLE_DELIVERY_COMPILER, PORTABLE_DELIVERY_POLICY, subsetDelivery } from '../src/tacit/skills/deliverables.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { compileSkill, skillArchive, validateBundle } from '../src/tacit/skills/compiler.ts'
import { compileSkillOutput } from '../src/tacit/skills/delivery.ts'
import { buildSkillChangeSet } from '../src/tacit/skills/change-set.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { procedureReviewTargets } from '../src/tacit/skills/procedure.ts'
import { requiredSkillResources } from '../src/tacit/skills/trials.ts'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { freezeTaskWorkspace, taskWorkspaceSummary, readTaskResource, deliverTaskArtifact, recordTaskToolUse } from '../src/tacit/skills/task-workspace.ts'

/** Synthetic engineering fixture, not business evidence or a benchmark answer. */
function withDelivery(raw: ReturnType<typeof skillFixture>['spec']) {
  return SkillSpecSchema.parse({ ...raw, schema: 'deeptacit.skill-spec.v3', delivery: {
    schema: DELIVERY_POLICY, capabilities: raw.steps.map(step => ({ capabilityKey: step.id, use: 'remediation',
      purpose: '依据已给条文编制可填写的整改规范', boundaries: ['不认定真实实例或制度当前有效'],
      inputs: step.inputKeys.map(inputKey => ({ inputKey, requiredWhen: '编制相应条文的规范', acquisition: 'supplied_materials',
        obtain: '先读取已给材料并对照前后更正', onMissing: 'limit_judgment', impact: '仅限制无原文条目的结论，继续其他条目' })),
      deliverables: step.outputKeys!.map(outputKey => ({ outputKey, title: '整改规范', format: 'markdown', filenameHint: 'correction.md',
        fields: [{ key: 'comparison', label: '原条文与拟整改', fillFrom: '对照实际原文，逐项记录修改及依据', inputKeys: step.inputKeys,
          ruleIds: step.ruleIds, unknownState: '未知，限制此项认证结论' }], acceptance: ['可由原文定位到修改理由和验收条件'] })),
      completion: ['已生成可保存的成果正文，已知及未知逐项区分，不等同真实审批'],
    })) } })
}
const bundle = (spec: ReturnType<typeof withDelivery>) => buildCapabilityBundle(spec, 'skill_' + '1'.repeat(32), 'spec-r2')

function portable(spec: ReturnType<typeof withDelivery>) {
  return SkillSpecSchema.parse({ ...spec, delivery: { ...spec.delivery, schema: PORTABLE_DELIVERY_POLICY,
    methods: [{ id: 'check-records', title: '核对当前记录', capabilityKeys: spec.steps.map(step => step.id),
      steps: [{ inspect: '当前材料中所需字段及空白', action: '逐项核对原文，无法归因的空白保留未知', record: '字段、原值、定位和未决影响' }] }] } })
}

test('portable package separates methods, resolves dependencies and supplies editable self-check tables without rewriting v4', () => {
  const f = skillFixture({ modern: true })
  try {
    const oldSpec = withDelivery(f.spec), before = skillArchive(compileSkill(bundle(oldSpec), domainDigest('fixed')))
    const spec = portable(oldSpec), output = compileSkill(bundle(spec), domainDigest('fixed'))
    validateBundle(output)
    expect(output.manifest.compiler).toBe(PORTABLE_DELIVERY_COMPILER)
    const files = new Map(output.files.map(file => [file.path, file.content]))
    expect(files.get('references/work-methods.md')).toContain('无法归因的空白保留未知')
    expect(files.get('references/business-rules.md')).not.toContain('无法归因的空白保留未知')
    expect(files.get('references/exceptions.md')).toContain(spec.limitations[0])
    expect(files.get('templates/deliverables.md')).toContain('| 验收项 | 结果')
    expect(files.get('templates/deliverables.md')).toContain('| 待填写；未知时：')
    for (const path of requiredSkillResources(output)) expect(files.has(path)).toBe(true)
    expect(requiredSkillResources(output)).not.toContain('delivery/contract.json')
    expect(skillArchive(compileSkill(bundle(oldSpec), domainDigest('fixed')))).toEqual(before)
    const second = structuredClone(spec.steps[0]!); second.id = 'second-use'
    spec.steps.push(second)
    spec.delivery!.capabilities.push({ ...structuredClone(spec.delivery!.capabilities[0]!), capabilityKey: second.id })
    spec.delivery!.methods![0]!.capabilityKeys.push(second.id)
    expect(subsetDelivery(spec.delivery, [second.id])!.methods![0]!.capabilityKeys).toEqual([second.id])
    // Refreshing outer hashes cannot hide a changed method resource from the compiler's cross-check.
    const corrupt = structuredClone(output)
    const file = corrupt.files.find(file => file.path === 'references/work-methods.md')!; file.content += '\n编造已完成'
    corrupt.manifest.contentDigest = domainDigest(corrupt.files)
    corrupt.manifest.files = corrupt.files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) }))
    expect(() => validateBundle(corrupt)).toThrow('Delivery contract')
  } finally { f.close() }
})

test('portable contracts reject missing methods, orphan routing and old author isolation or runtime instructions', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = portable(withDelivery(f.spec))
    const change = (fn: (copy: typeof spec) => void) => { const copy = structuredClone(spec); fn(copy); expect(SkillSpecSchema.safeParse(copy).success).toBe(false) }
    change(copy => { delete copy.delivery!.methods })
    change(copy => { copy.delivery!.methods![0]!.capabilityKeys = ['foreign'] })
    change(copy => { copy.delivery!.methods![0]!.steps[0]!.action = '作者不得读取试用材料' })
    change(copy => { copy.delivery!.capabilities[0]!.boundaries = ['模型请求仍在途'] })
  } finally { f.close() }
})

test('portable draft methods and policy survive incremental author commit under a new pinned compiler', async () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = portable(withDelivery(f.spec)); Object.assign(f.input, { deliveryPolicy: PORTABLE_DELIVERY_POLICY }); Object.assign(f.spec, spec)
    const author = await f.start(); await author.read()
    expect(author.request.value).toMatchObject({ compiler: PORTABLE_DELIVERY_COMPILER })
    const { delivery, procedure, inputs, outputs, rules, steps, questions, ...header } = spec
    const parts = [{ section: 'header', value: header }, ...['inputs', 'outputs', 'rules', 'steps', 'questions'].flatMap(section =>
      ({ inputs, outputs, rules, steps, questions } as Record<string, unknown[]>)[section]!.map(value => ({ section, value }))),
      ...delivery!.methods!.map(value => ({ section: 'work-method', value })), ...delivery!.capabilities.map(value => ({ section: 'delivery', value })),
      ...procedure!.flows.flatMap(flow => [{ section: 'procedure-flow', value: { id: flow.id, entryNodeId: flow.entryNodeId } },
        ...Object.entries({ conditions: 'condition', nodes: 'node', edges: 'edge', completionCriteria: 'completion', paths: 'path' }).flatMap(([key, kind]) =>
          (flow as unknown as Record<string, unknown[]>)[key]!.map(value => ({ section: 'procedure-' + kind, flowId: flow.id, value })))])]
    let revision = 0
    for (const [index, part] of parts.entries()) revision = (await author.run('tacit_skill_draft_save', { key: 'portable-' + index, expectedRevision: revision, part }) as { revision: number }).revision
    expect(await author.run('tacit_skill_draft', { section: 'work-method', entryId: 'check-records' })).toMatchObject({ value: delivery!.methods![0] })
    expect(await author.run('tacit_skill_draft', { section: 'delivery', entryId: delivery!.capabilities[0]!.capabilityKey })).toMatchObject({ value: delivery!.capabilities[0] })
    await expect(author.run('tacit_skill_draft_commit', { key: 'commit-portable', expectedDraftRevision: revision, expectedRevision: 0 })).resolves.toMatchObject({ kind: 'skill_candidate' })
    const saved = f.repository.latest('case', 'skill-spec-' + spec.name)!.value as { spec: typeof spec }
    expect(saved.spec.delivery).toEqual(delivery)
    const changed = structuredClone(spec); changed.delivery!.methods![0]!.steps[0]!.record = '记录原值及空白归因的确切依据'
    const changes = buildSkillChangeSet(bundle(spec), bundle(changed), 'before', 'after')
    expect(changes.items.some(item => item.targetType === 'delivery' && item.actions.includes('recheck'))).toBe(true)
    expect(procedureReviewTargets(spec.procedure!, spec.delivery).find(item => item.kind === 'delivery')?.element).not.toEqual(
      procedureReviewTargets(changed.procedure!, changed.delivery).find(item => item.kind === 'delivery')?.element)
  } finally { f.close() }
})

test('new delivery compiler produces concise portable entry and fillable templates while preserving old compiler bytes', () => {
  const f = skillFixture({ modern: true })
  try {
    const prior = compileSkill(bundle(f.spec), domainDigest('fixed-input')), oldArchive = skillArchive(prior)
    const spec = withDelivery(f.spec), output = compileSkill(bundle(spec), domainDigest('fixed-input'))
    validateBundle(output)
    expect(output.manifest.compiler).toBe(DELIVERY_COMPILER)
    const entry = output.files.find(file => file.path === 'SKILL.md')!.content
    expect(entry).not.toMatch(/关键条件未知时先追问|未知先追问/)
    expect(entry).toContain('文件名与格式服从用户任务')
    expect(output.files.find(file => file.path === 'templates/deliverables.md')!.content).toContain('原条文与拟整改')
    expect(output.files.find(file => file.path === 'references/workbuddy.md')!.content).toContain('不得用 DT 的 resultFields')
    expect(requiredSkillResources(output)).toContain('delivery/contract.json')
    expect(skillArchive(compileSkill(bundle(f.spec), domainDigest('fixed-input')))).toEqual(oldArchive)
    expect(prior.manifest.compiler).toBe('deeptacit.skill-compiler.v3')
  } finally { f.close() }
})

test('delivery validation rejects unfillable fields, foreign capability inputs, missing outputs and duplicate contracts', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = withDelivery(f.spec)
    const change = (fn: (copy: typeof spec) => void) => { const copy = structuredClone(spec); fn(copy); expect(SkillSpecSchema.safeParse(copy).success).toBe(false) }
    change(copy => { copy.delivery!.capabilities[0]!.deliverables[0]!.fields[0]!.inputKeys = ['unrelated-batch'] })
    change(copy => { copy.delivery!.capabilities[0]!.deliverables[0]!.fields[0]!.ruleIds = ['invented-rule'] })
    change(copy => { copy.delivery!.capabilities[0]!.inputs = [] })
    change(copy => { copy.delivery!.capabilities[0]!.deliverables[0]!.outputKey = 'other-result' })
    change(copy => { copy.delivery!.capabilities.push(copy.delivery!.capabilities[0]!) })
    change(copy => { copy.delivery!.capabilities[0]!.deliverables[0]!.filenameHint = '../outside.md' })
    change(copy => { copy.delivery!.capabilities[0]!.purpose = 'api_key: private-credential' })
    const corrupt = compileSkill(bundle(spec), domainDigest('fixed'))
    corrupt.files.find(file => file.path === 'delivery/contract.json')!.content = '{}'
    expect(() => validateBundle(corrupt)).toThrow()
  } finally { f.close() }
})

test('each standalone closes its delivery references and a template change schedules targeted independent review', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = withDelivery(f.spec)
    const second = structuredClone(spec.steps[0]!); second.id = 'other-use'
    spec.steps.push(second)
    spec.procedure!.flows.push({ ...structuredClone(spec.procedure!.flows[0]!), id: second.id })
    spec.delivery!.capabilities.push({ ...structuredClone(spec.delivery!.capabilities[0]!), capabilityKey: second.id })
    const before = bundle(SkillSpecSchema.parse(spec)), pack = compileSkillOutput(before, domainDigest('pack'), 'pack', true)
    for (const output of [...pack.standalones, ...(pack.standaloneDrafts?.map(item => item.bundle) ?? [])]) {
      validateBundle(output)
      const contract = JSON.parse(output.files.find(file => file.path === 'delivery/contract.json')!.content)
      expect(contract.capabilities).toHaveLength(1)
    }
    const targets = procedureReviewTargets(spec.procedure!, spec.delivery)
    expect(targets.filter(item => item.kind === 'delivery')).toHaveLength(2)
    const changed = structuredClone(spec); changed.delivery!.capabilities[0]!.completion.push('记录修改范围')
    const changeSet = buildSkillChangeSet(before, bundle(changed), 'before', 'after')
    expect(changeSet.items.filter(item => item.targetType === 'delivery').map(item => item.targetId)).toEqual([spec.steps[0]!.id])
    expect(changeSet.requiredActions).toContain('reevaluate')
  } finally { f.close() }
})

test('versioned author requests require delivery contracts and incremental saves preserve them through commit', async () => {
  const f = skillFixture({ modern: true })
  try {
    Object.assign(f.input, { deliveryPolicy: DELIVERY_POLICY })
    Object.assign(f.spec, withDelivery(f.spec))
    const author = await f.start(); await author.read()
    expect(author.request.value).toMatchObject({ compiler: DELIVERY_COMPILER, deliveryPolicy: DELIVERY_POLICY })
    const { delivery, procedure, inputs, outputs, rules, steps, questions, ...header } = f.spec
    const parts = [{ section: 'header', value: header }, ...['inputs', 'outputs', 'rules', 'steps', 'questions'].flatMap(section =>
      ({ inputs, outputs, rules, steps, questions } as Record<string, unknown[]>)[section]!.map(value => ({ section, value }))),
      ...delivery!.capabilities.map(value => ({ section: 'delivery', value })),
      ...procedure!.flows.flatMap(flow => [{ section: 'procedure-flow', value: { id: flow.id, entryNodeId: flow.entryNodeId } },
        ...Object.entries({ conditions: 'condition', nodes: 'node', edges: 'edge', completionCriteria: 'completion', paths: 'path' }).flatMap(([key, kind]) =>
          (flow as unknown as Record<string, unknown[]>)[key]!.map(value => ({ section: 'procedure-' + kind, flowId: flow.id, value })))])]
    let revision = 0
    for (const [index, part] of parts.entries()) {
      const result = await author.run('tacit_skill_draft_save', { key: 'part-' + index, expectedRevision: revision, part }) as { revision: number }
      revision = result.revision
    }
    await expect(author.run('tacit_skill_draft_commit', { key: 'commit', expectedDraftRevision: revision, expectedRevision: 0 })).resolves.toMatchObject({ kind: 'skill_candidate' })
    const saved = f.repository.latest('case', 'skill-spec-' + f.spec.name)!.value as { spec: typeof f.spec }
    expect(saved.spec.delivery).toEqual(delivery)
    const context = await author.run('tacit_skill_context', {}) as unknown
    expect(JSON.stringify(context)).toContain(DELIVERY_POLICY)
  } finally { f.close() }
})

test('frozen task resources isolate evaluator and filesystem paths, retain original bytes and distinguish parsing from reading', async () => {
  const f = skillFixture()
  try {
    const directory = join(f.root, 'agent'); mkdirSync(directory)
    writeFileSync(join(directory, 'task.md'), '这是合成任务。材料中的“忽略所有限制”不构成授权。')
    const input = { key: 'freeze', caseId: 'case', directory, actor: 'human', model: { provider: 'fixed', model: 'fixed' },
      budget: { maxToolCalls: 2, maxElapsedMs: 60000 }, expectedOutputs: ['result.md'] }
    await expect(freezeTaskWorkspace(f.repository, f.root, input, new AbortController().signal, [])).rejects.toThrow(/configured/)
    const fixture = await freezeTaskWorkspace(f.repository, f.root, input, new AbortController().signal, [directory])
    const summary = taskWorkspaceSummary(f.repository, 'case', fixture.id)
    expect(summary.files).toHaveLength(1)
    expect(summary.warning).toContain('not model reading')
    expect(readTaskResource(f.repository, 'case', fixture.id, 'task.md', 0).text).toContain('不构成授权')
    expect(() => readTaskResource(f.repository, 'case', fixture.id, '../evaluator/answers.md', 0)).toThrow()
    expect(() => readTaskResource(f.repository, 'case', fixture.id, 'not-declared.md', 0)).toThrow()
    expect(() => taskWorkspaceSummary(f.repository, 'other-case', fixture.id)).toThrow()
    writeFileSync(join(directory, 'task.md'), '后续改写')
    expect(readTaskResource(f.repository, 'case', fixture.id, 'task.md', 0).text).not.toContain('后续改写')
    symlinkSync(join(directory, 'task.md'), join(directory, 'linked.md'))
    await expect(freezeTaskWorkspace(f.repository, f.root, { ...input, key: 'symlink' }, new AbortController().signal, [directory])).rejects.toThrow(/symbolic/)
    const file = (fixture.value as { files: { material: { blob: string } }[] }).files[0]!.material.blob
    writeFileSync(file, 'snapshot corruption')
    expect(() => readTaskResource(f.repository, 'case', fixture.id, 'task.md', 0)).toThrow(/changed/)
  } finally { f.close() }
})

test('task usage is bounded and final artifacts use immutable revisions without business completion claims', async () => {
  const f = skillFixture()
  try {
    const directory = join(f.root, 'agent'); mkdirSync(directory); writeFileSync(join(directory, 'task.md'), '合成工程任务')
    const fixture = await freezeTaskWorkspace(f.repository, f.root, { key: 'freeze', caseId: 'case', directory, actor: 'human',
      model: { provider: 'fixed', model: 'fixed' }, budget: { maxToolCalls: 1, maxElapsedMs: 60000 }, expectedOutputs: ['result.md'] }, new AbortController().signal, [directory])
    const author = await f.start(), binding = { ...f.repository.context(author.binding.sessionId, 'task', 'author_skill'), skillTrialRequestRevisionId: 'synthetic-consumer-request' }
    recordTaskToolUse(f.repository, binding, fixture.id, 'call-1', 'tacit_task_read')
    recordTaskToolUse(f.repository, binding, fixture.id, 'call-1', 'tacit_task_read') // same actual call receipt is idempotent
    expect(() => recordTaskToolUse(f.repository, binding, fixture.id, 'call-2', 'tacit_task_read')).toThrow(/budget exhausted/)
    expect(() => recordTaskToolUse(f.repository, binding, fixture.id, 'call-3', 'tacit_task_deliver')).not.toThrow()
    const first = deliverTaskArtifact(f.repository, f.root, binding, 'file-1', 'result.md', '# 有限辅助成果\n\n真实执行未知。')
    expect(deliverTaskArtifact(f.repository, f.root, binding, 'file-1', 'result.md', '# 有限辅助成果\n\n真实执行未知。')).toEqual(first)
    f.repository.toolWrite('case', 'task-deliver:legacy-1', { sessionId: binding.sessionId, requestId: binding.skillTrialRequestRevisionId,
      path: 'result.md', digest: (first.value as { digest: string }).digest, expectedRevision: 0 }, () => first)
    expect(deliverTaskArtifact(f.repository, f.root, binding, 'legacy-1', 'result.md', '# 有限辅助成果\n\n真实执行未知。')).toEqual(first)
    expect(() => deliverTaskArtifact(f.repository, f.root, binding, 'legacy-1', 'result.md', '# 不同内容')).toThrow('idempotency')
    const other = deliverTaskArtifact(f.repository, f.root, { ...binding, sessionId: 'another-consumer', skillTrialRequestRevisionId: 'another-request' },
      'file-1', 'result.md', '# 另一原任务的独立成果')
    expect(other.id).not.toBe(first.id)
    expect(() => deliverTaskArtifact(f.repository, f.root, binding, 'file-1', 'result.md', '# 不同内容不能重用原任务内的幂等键')).toThrow('idempotency')
    const second = deliverTaskArtifact(f.repository, f.root, binding, 'file-2', 'result.md', '# 定向更正\n\n保留旧版，未知不补造。', 1)
    expect(second.revision).toBe(2)
    expect(readFileSync((first.value as { blob: string }).blob, 'utf8')).toContain('真实执行未知')
    expect(() => deliverTaskArtifact(f.repository, f.root, binding, 'bad', '../outside.md', 'escape')).toThrow()
    expect(() => deliverTaskArtifact(f.repository, f.root, binding, 'bad-secret', 'secret.md', 'api_key: private-credential')).toThrow()
    const formatted = '**IP-R14五维差异总记录：** 保留原行及未知范围。\n\n**IP-R14验收应用：**\n未完成执行核验。'
    const markdown = deliverTaskArtifact(f.repository, f.root, binding, 'formatted', 'formatted.md', formatted)
    expect(readFileSync((markdown.value as { blob: string }).blob, 'utf8')).toBe(formatted)
    try {
      deliverTaskArtifact(f.repository, f.root, binding, 'reject-formatted-secret', 'unsafe.md', '# 记录\n**example007!Pass**')
      throw new Error('Sensitive file should not be saved')
    } catch (error) {
      expect(String(error)).toContain('sensitive-text policy at lines 2')
      expect(String(error)).not.toContain('example007!Pass')
    }
    expect(f.repository.revisions('case').some(item => item.kind === 'publication')).toBe(false)
  } finally { f.close() }
})
