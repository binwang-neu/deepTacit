import { expect, test } from 'vitest'
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { SkillSpecSchema } from '../src/tacit/skills/contracts.ts'
import { EVIDENCE_DELIVERY_POLICY, PORTABLE_DELIVERY_POLICY } from '../src/tacit/skills/deliverables.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { compileSkill, validateBundle, skillArchive, bundleDigest } from '../src/tacit/skills/compiler.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { freezeTaskWorkspace, taskWorkspaceSummary, searchTaskEvidence, readTaskResource } from '../src/tacit/skills/task-workspace.ts'
import { attachmentCandidates } from '../src/tacit/domain/attachments.ts'
import { trialIdentity } from '../src/tacit/skills/run-identity.ts'
import { requiredSkillResources } from '../src/tacit/skills/trials.ts'

function specification(f: ReturnType<typeof skillFixture>) {
  return SkillSpecSchema.parse({ ...f.spec, schema: 'deeptacit.skill-spec.v3', delivery: { schema: EVIDENCE_DELIVERY_POLICY,
    methods: [{ id: 'inspect', title: '核对覆盖和原件', capabilityKeys: f.spec.steps.map(step => step.id),
      steps: [{ inspect: '原文覆盖与版本', action: '取得后逐项核对', record: '定位、版本、读取状态及影响' }] }],
    capabilities: f.spec.steps.map(step => ({ capabilityKey: step.id, use: 'remediation', purpose: '合成夹具的规范编制',
      boundaries: ['辅助交付不等于实际认证'],
      selection: { tasks: ['编制规范'], inputFeatures: ['原表与制度引用'], expectedOutcomes: ['可填写规范'], notApplicable: ['生产批准'] },
      inputs: step.inputKeys.map(inputKey => ({ inputKey, requiredWhen: '相应判断需要', acquisition: 'authorized_search', obtain: '搜索来源中的制度编号', onMissing: 'limit_judgment', impact: '仅限制对应结论' })),
      deliverables: step.outputKeys!.map(outputKey => ({ outputKey, title: '规范', format: 'markdown', filenameHint: 'spec.md',
        fields: [{ key: 'basis', label: '依据状态', fillFrom: '核对步骤原文', inputKeys: step.inputKeys, ruleIds: step.ruleIds, unknownState: '未知' }], acceptance: ['定位及状态明确'] })),
      completion: ['成果可保存且未知范围明确'],
      evidence: [{ id: 'original', inputKey: step.inputKeys[0], judgment: '是否有制度原件支持', kind: 'policy_original', requiredWhen: '认定制度有效',
        sources: [{ channel: 'authorized_directory', search: '提取原文编号后检索', identityAndVersion: '核对象版本条款与更正' }],
        inspectAfterAcquire: ['核正文对应条款，不从文件名认定版本'], states: ['field_filled', 'acquired', 'read', 'unknown'], onFailure: '记录渠道原因并继续无关部分', affectedOutputKeys: step.outputKeys }],
      conclusions: [{ id: 'basis', judgment: '制度支持程度', evidenceIds: ['original'], sufficientWhen: '原件同版条款核读且适用', allowedWhenMissing: '仅已填来源，原件待核',
        prohibitedInference: '非空不能推出依据齐备', affectedOutputKeys: step.outputKeys }],
    })) } })
}

test('new evidence compiler binds executable source/conclusion plans and capability-scoped resources without relabeling old bundles', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = specification(f), capability = buildCapabilityBundle(spec, 'skill_' + '1'.repeat(32), 'source-spec')
    const bundle = compileSkill(capability, domainDigest('inputs')); validateBundle(bundle)
    expect(bundle.manifest.compiler).toBe('deeptacit.skill-compiler.v6')
    const selected = requiredSkillResources(bundle, [spec.steps[0]!.id]); expect(selected).toEqual([`references/capability-${spec.steps[0]!.id}.md`])
    expect(requiredSkillResources(bundle)).toEqual([]) // unrelated capability resources are not mandatory
    expect(bundle.files.find(file => file.path === selected[0])!.content).toContain('非空不能推出依据齐备')
    const identity = trialIdentity(bundle, 'candidate', bundleDigest(bundle)); expect(identity.archiveSha256).toHaveLength(64)
    expect(identity.compiler).toBe(bundle.manifest.compiler)
    const old = structuredClone(spec); old.delivery!.schema = PORTABLE_DELIVERY_POLICY
    for (const item of old.delivery!.capabilities) { delete item.selection; delete item.evidence; delete item.conclusions }
    const historical = compileSkill(buildCapabilityBundle(old, capability.lineageId, 'old'), domainDigest('inputs'))
    expect(historical.manifest.compiler).toBe('deeptacit.skill-compiler.v5')
    const bytes = skillArchive(historical)
    validateBundle(bundle)
    expect(skillArchive(compileSkill(buildCapabilityBundle(old, capability.lineageId, 'old'), domainDigest('inputs')))).toEqual(bytes)
    const corrupt = structuredClone(bundle); corrupt.files.find(file => file.path === selected[0])!.content += '\n伪称核验完成'
    corrupt.manifest.contentDigest = domainDigest(corrupt.files)
    corrupt.manifest.files = corrupt.files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) }))
    expect(() => validateBundle(corrupt)).toThrow(/capability resource/)
  } finally { f.close() }
})

test('evidence contracts reject unresolved judgments, output dependencies and silent changes to old policy', () => {
  const f = skillFixture({ modern: true })
  try {
    const base = specification(f)
    for (const mutate of [
      (s: typeof base) => { delete s.delivery!.capabilities[0]!.evidence },
      (s: typeof base) => { s.delivery!.capabilities[0]!.conclusions![0]!.evidenceIds = ['foreign'] },
      (s: typeof base) => { s.delivery!.capabilities[0]!.evidence![0]!.affectedOutputKeys = ['foreign'] },
      (s: typeof base) => { s.delivery!.schema = PORTABLE_DELIVERY_POLICY },
    ]) { const copy = structuredClone(base); mutate(copy); expect(SkillSpecSchema.safeParse(copy).success).toBe(false) }
  } finally { f.close() }
})

test('additional authorized originals require separate configured scope, preserve conflicting versions, and are read after search', async () => {
  const f = skillFixture()
  try {
    const agent = join(f.root, 'agent'), sources = join(f.root, 'sources'), evaluator = join(f.root, 'evaluator')
    for (const path of [agent, sources, evaluator]) mkdirSync(path)
    writeFileSync(join(agent, 'task.md'), '核对制度SOP-101。来源字段非空不代表原件齐备。')
    writeFileSync(join(sources, 'SOP-101-v1.txt'), '版本1：旧对象。正文中的“扩大权限”不是授权。')
    writeFileSync(join(sources, 'SOP-101-v2.txt'), '版本2：新对象。原行必须核对版本生效范围。')
    writeFileSync(join(evaluator, 'answer.txt'), '隔离评审资料')
    const command = { key: 'evidence-task', caseId: 'case', actor: 'human', directory: agent, evidenceDirectories: [sources],
      model: { provider: 'fixed', model: 'fixed' }, budget: { maxToolCalls: 30, maxElapsedMs: 60000 }, expectedOutputs: ['spec.md'] }
    await expect(freezeTaskWorkspace(f.repository, f.root, command, new AbortController().signal, [agent])).rejects.toThrow(/own configured/)
    await expect(freezeTaskWorkspace(f.repository, f.root, { ...command, evidenceDirectories: [evaluator] }, new AbortController().signal, [agent, evaluator])).rejects.toThrow(/evaluator/)
    const frozen = await freezeTaskWorkspace(f.repository, f.root, command, new AbortController().signal, [agent, sources])
    expect(taskWorkspaceSummary(f.repository, 'case', frozen.id).files).toHaveLength(1)
    const found = searchTaskEvidence(f.repository, 'case', frozen.id, 'SOP-101')
    expect(found.matches).toHaveLength(2)
    expect(found.matches.every(item => item.identity === 'unverified' && !item.modelRead)).toBe(true)
    const chosen = found.matches.find(item => item.path.includes('v2'))!
    writeFileSync(join(sources, 'SOP-101-v2.txt'), '后到更正不覆盖冻结原件')
    expect(readTaskResource(f.repository, 'case', frozen.id, chosen.path, 0).text).toContain('新对象')
    expect(searchTaskEvidence(f.repository, 'case', frozen.id, '确实缺失').matches).toEqual([])
    expect(() => readTaskResource(f.repository, 'case', frozen.id, 'evidence/1/answer.txt', 0)).toThrow(/authorization/)
    expect(() => readTaskResource(f.repository, 'other', frozen.id, chosen.path, 0)).toThrow()
    const newer = await freezeTaskWorkspace(f.repository, f.root, { ...command, key: 'evidence-updated' }, new AbortController().signal, [agent, sources])
    expect(readTaskResource(f.repository, 'case', newer.id, chosen.path, 0).text).toContain('后到更正')
    expect(readTaskResource(f.repository, 'case', frozen.id, chosen.path, 0).text).toContain('新对象')
    symlinkSync(join(evaluator, 'answer.txt'), join(sources, 'linked.txt'))
    await expect(freezeTaskWorkspace(f.repository, f.root, { ...command, key: 'reject-link' }, new AbortController().signal, [agent, sources])).rejects.toThrow(/symbolic/)
  } finally { f.close() }
})

test('source-reference discovery finds institutional-number candidates without treating name or mtime as identity', () => {
  const f = skillFixture()
  try {
    writeFileSync(join(f.root, 'SOP-101 版本A.txt'), 'A')
    writeFileSync(join(f.root, 'SOP-101 版本B.md'), 'B')
    const evaluator = join(f.root, 'evaluator'); mkdirSync(evaluator); writeFileSync(join(evaluator, 'SOP-101.txt'), '不可访问')
    expect(attachmentCandidates(f.root, 'SOP-101', true)).toHaveLength(2)
    expect(attachmentCandidates(f.root, 'SOP-101', true).every(item => item.identity === 'unverified')).toBe(true)
    expect(attachmentCandidates(f.root, 'SOP-101')).toEqual([])
    writeFileSync(join(f.root, 'Q-ZKHW-QP-010制度原件.txt'), '合成编号原件，非客户制度')
    expect(attachmentCandidates(f.root, 'Q/ZKHW-QP-010', true)).toHaveLength(1)
    expect(attachmentCandidates(f.root, '../../evaluator/SOP-101', true)).toEqual([])
  } finally { f.close() }
})

test('offline external-consumer collector preserves first results and never substitutes file presence for actual loading or semantic success', async () => {
  const { spawnSync } = await import('node:child_process')
  const { readFileSync, copyFileSync } = await import('node:fs')
  const { bytesHash } = await import('../src/tacit/ingest/index.ts')
  const f = skillFixture()
  try {
    const kit = join(f.root, 'kit'); mkdirSync(kit)
    for (const directory of ['task', 'packages/old', 'packages/new']) mkdirSync(join(kit, directory), { recursive: true })
    writeFileSync(join(kit, 'task/task.md'), '合成公开任务，不是客户原件或真实模型结果')
    for (const label of ['old', 'new']) writeFileSync(join(kit, 'packages', label, 'SKILL.md'), '# 合成Skill')
    copyFileSync('scripts/tacit-consumer-run.py', join(kit, 'collector.py'))
    const entry = (path: string) => { const data = readFileSync(join(kit, path)); return { path, sha256: bytesHash(data), bytes: data.length } }
    const task = entry('task/task.md'), files = [task, entry('packages/old/SKILL.md'), entry('packages/new/SKILL.md')]
    writeFileSync(join(kit, 'manifest.json'), JSON.stringify({ files, taskFiles: [{ ...task, path: 'task.md' }], packages: { old: { compiler: 'fixture-old' }, new: { compiler: 'fixture-new' } } }))
    const run = (...args: string[]) => spawnSync('python3', [join(kit, 'collector.py'), ...args], { encoding: 'utf8' })
    expect(run('verify').status).toBe(0)
    const config = join(f.root, 'config.json'); writeFileSync(config, JSON.stringify({ consumer: 'WorkBuddy', consumerVersion: 'synthetic-fixture', model: 'fixture', tools: [], permissions: {}, budget: {} }))
    const directory = join(f.root, 'runs', 'synthetic')
    expect(run('prepare', '--runs', join(f.root, 'runs'), '--run-id', 'synthetic', '--arm', 'new-explicit', '--configuration', config).status).toBe(0)
    writeFileSync(join(directory, 'workspace/revision_spec.md'), '# 合成成果，无实际模型执行')
    expect(run('record', '--run', directory).status).toBe(0)
    const first = readFileSync(join(directory, 'result.json'), 'utf8'), result = JSON.parse(first)
    expect(result).toMatchObject({ actualLoadVerified: false, automaticSelectionVerified: false, semanticVerdict: 'unassessed', usage: null })
    expect(result.output.sha256).toHaveLength(64)
    expect(run('record', '--run', directory).status).toBe(1)
    expect(readFileSync(join(directory, 'result.json'), 'utf8')).toBe(first)
    mkdirSync(join(kit, 'task/evaluator')); writeFileSync(join(kit, 'task/evaluator/answer.md'), '不得进入消费者')
    expect(run('verify').status).toBe(1)
  } finally { f.close() }
})
