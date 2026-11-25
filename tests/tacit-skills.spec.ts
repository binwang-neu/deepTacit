import { expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, { isSkillName } from '@deepseek-ai/dsh-skill'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/app/store.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import type { Runtime } from '../src/app/runtime.ts'
import { DomainRepository, domainDigest, canonical } from '../src/tacit/domain/repository.ts'
import { DomainCommands } from '../src/tacit/domain/commands.ts'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { materialSnapshot } from '../src/tacit/domain/materials.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { SkillSpecSchema, type SkillSpec, type SkillRequest, type SkillCandidate } from '../src/tacit/skills/contracts.ts'
import { bundleDigest, compileSkill, skillArchive, validateBundle } from '../src/tacit/skills/compiler.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { buildSkillChangeSet } from '../src/tacit/skills/change-set.ts'
import { compileSkillOutput, planSkillDelivery, skillOutputArchive, skillOutputDigest } from '../src/tacit/skills/delivery.ts'
import { assertForwardSkillCandidate, mountPublishedSkillRegistry, PublishSkillCommand, requireReleaseEvaluation, stageSkillRelease, verifyRegistryEntry } from '../src/tacit/skills/publication.ts'
import { requestSkill, currentSkillRequest, caseSkills, readSkillBundle, skillInputs } from '../src/tacit/skills/service.ts'
import { skillEvaluationReport } from '../src/tacit/skills/evaluation.ts'
import { skillSection } from '../src/tacit/skills/view.ts'
import { TacitBindings } from '../src/tacit/domain/bindings.ts'
import { bytesHash } from '../src/tacit/ingest/index.ts'
import { caseImpact, invalidateDependents, revisionChanges, revisionDependencies } from '../src/tacit/domain/impact.ts'
import { currentSkillCandidate } from '../src/tacit/skills/trials.ts'
import type { DomainRevision, TaskBinding } from '../src/tacit/domain/contracts.ts'
import type { Finding, Material } from '../src/tacit/execution/types.ts'

import { skillFixture as fixture } from './fixtures/tacit/skill-runtime.ts'
import { procedureSpec } from './fixtures/tacit/procedure.ts'

const capabilityBundle = (spec: SkillSpec) => buildCapabilityBundle(spec, 'skill_' + '0'.repeat(32), 'rev-spec-fixture')

test('deterministic advisory package is a valid tar archive with only the declared portable resources', () => {
  const f = fixture()
  try {
    const bundle = compileSkill(capabilityBundle(f.spec), domainDigest('input')), bytes = skillArchive(bundle)
    expect(skillArchive(compileSkill(capabilityBundle(JSON.parse(JSON.stringify(f.spec))), domainDigest('input')))).toEqual(bytes)
    const path = join(f.root, 'skill.tar.gz'); writeFileSync(path, bytes)
    const entries = execFileSync('tar', ['-tzf', path], { encoding: 'utf8' }).trim().split('\n')
    expect(entries).toHaveLength(10)
    expect(entries.every(path => path.startsWith(f.spec.name + '/') && !path.includes('..'))).toBe(true)
    mkdirSync(join(f.root, 'unpack')); execFileSync('tar', ['-xzf', path, '-C', join(f.root, 'unpack')])
    for (const file of bundle.files) expect(readFileSync(join(f.root, 'unpack', f.spec.name, file.path), 'utf8')).toBe(file.content)
    expect(JSON.stringify(bundle)).not.toContain('private-original')
    expect(bundle.files.find(item => item.path === 'provenance/rule-refs.json')!.content).not.toContain('测试流程需核对条件')
    expect(bundle.manifest).toMatchObject({ status: 'draft', expertConfirmation: false, target: 'harness@0.2.1-alpha.2' })
  } finally { f.close() }
})

test('Capability Bundle keeps stable capability_id, partitions all content, and audits business-task gaps', () => {
  const f = fixture()
  try {
    const lineage = 'skill_' + '1'.repeat(32)
    const first = buildCapabilityBundle(f.spec, lineage, 'rev-spec-1')
    const renamed: SkillSpec = { ...f.spec, name: 'deeptacit-renamed-check', title: '改名后的合成核查',
      inputs: [...f.spec.inputs, { key: 'unused', description: '尚未被步骤消费的必填业务输入', required: true }],
      toolDependencies: [{ name: 'external-reference', reason: '发布前确认宿主工具是否可用', required: true }] }
    const second = buildCapabilityBundle(renamed, lineage, 'rev-spec-2')
    expect(second.capabilities.map(item => item.capabilityId)).toEqual(first.capabilities.map(item => item.capabilityId))
    expect(new Set(second.content.map(item => item.disposition))).toEqual(new Set(['verified', 'reference', 'needs_review', 'rejected']))
    expect(second.content).toHaveLength(renamed.rules.length + renamed.questions.length + renamed.limitations.length + renamed.toolDependencies.length + renamed.notApplicableTo.length)
    expect(second.coverage.complete).toBe(false)
    expect(second.businessTasks.find(item => item.sourceKey === 'unused')).toMatchObject({ status: 'uncovered', capabilityIds: [] })
    expect(second.coverage.gapTaskIds).toContain(second.businessTasks.find(item => item.sourceKey === 'unused')!.taskId)
  } finally { f.close() }
})

test('promotion gate enforces one destination and emits deterministic single/pack outputs plus standard change_set', () => {
  const f = fixture()
  try {
    const lineage = 'skill_' + '2'.repeat(32), first = buildCapabilityBundle(f.spec, lineage, 'rev-spec-1')
    const single = planSkillDelivery(first, 'single'), pack = planSkillDelivery(first, 'pack')
    expect(single.destinations.every(item => item.destination === 'router')).toBe(true)
    expect(pack.destinations).toHaveLength(first.capabilities.length)
    expect(new Set(pack.destinations.map(item => item.capabilityId)).size).toBe(first.capabilities.length)
    expect(pack.destinations).toContainEqual(expect.objectContaining({ destination: 'standalone' }))
    const output = compileSkillOutput(first, domainDigest('pack-input'), 'pack')
    expect(output.standalones).toHaveLength(pack.destinations.filter(item => item.destination === 'standalone').length)
    expect(skillOutputArchive(compileSkillOutput(JSON.parse(JSON.stringify(first)), domainDigest('pack-input'), 'pack'))).toEqual(skillOutputArchive(output))
    const changed = buildCapabilityBundle({ ...f.spec,
      rules: [{ ...f.spec.rules[0]!, instruction: f.spec.rules[0]!.instruction + '，并记录复核时间' }],
      toolDependencies: [{ name: 'required-system', reason: '需要人工确认宿主工具', required: true }] }, lineage, 'rev-spec-2')
    expect(planSkillDelivery(changed, 'pack').destinations.every(item => item.destination === 'router')).toBe(true)
    const changeSet = buildSkillChangeSet(first, changed, 'cap-rev-1', 'cap-rev-2')
    expect(changeSet.requiredActions).toEqual(expect.arrayContaining(['recheck', 'reevaluate', 'recompile', 'human_review']))
    expect(changeSet.items.some(item => item.targetType === 'content' && item.actions.includes('human_review'))).toBe(true)
  } finally { f.close() }
})

test('strict spec rejects dangling rules, duplicate identifiers, sensitive text and arbitrary scripts', () => {
  const f = fixture()
  try {
    for (const spec of [{ ...f.spec, scripts: ['run.sh'] }, { ...f.spec, description: 'api_key: private-credential' },
      { ...f.spec, steps: [{ ...f.spec.steps[0], ruleIds: ['unknown'] }] }, { ...f.spec, rules: [f.spec.rules[0], f.spec.rules[0]] }])
      expect(SkillSpecSchema.safeParse(spec).success).toBe(false)
    const inferredSpec = SkillSpecSchema.parse({ ...f.spec, rules: [{ ...f.spec.rules[0]!, nature: 'inference' }], questions: [{ id: 'missing', question: '条件是什么', reason: '缺少依据', blocking: true, ruleIds: ['check-condition'] }] })
    const inferred = compileSkill(capabilityBundle(inferredSpec), domainDigest('input'))
    expect(inferred.manifest.blockers).toHaveLength(4)
  } finally { f.close() }
})

test('unpromoted capability drafts preserve questions and inferred rules without granting promotion or publication', () => {
  const f = fixture()
  try {
    const spec = SkillSpecSchema.parse({ ...f.spec, rules: [{ ...f.spec.rules[0]!, nature: 'inference' }],
      questions: [{ id: 'missing', question: '条件是什么', reason: '缺少依据，必须追问', blocking: true, ruleIds: ['check-condition'] }] })
    const bundle = capabilityBundle(spec), digest = domainDigest('unpromoted-draft')
    expect(compileSkillOutput(bundle, digest, 'pack').standalones).toHaveLength(0)
    const output = compileSkillOutput(bundle, digest, 'pack', true)
    expect(output.standalones).toHaveLength(0)
    expect(output.standaloneDrafts).toHaveLength(1)
    expect(output.plan.gates[0]).toMatchObject({ decision: 'router', eligible: false })
    expect(output.plan.destinations[0]!.destination).toBe('router')
    const draft = output.standaloneDrafts![0]!
    expect(draft.blockers).toEqual(output.plan.gates[0]!.blockers)
    expect(draft.bundle.files.find(file => file.path === 'SKILL.md')!.content).toContain('独立草稿尚未晋级')
    expect(draft.bundle.files.find(file => file.path === 'references/exceptions.md')!.content).toContain('必须追问')
    expect(draft.bundle.files.find(file => file.path === 'references/business-rules.md')!.content).toContain('推断，不能作为已确认规则')
    expect(draft.bundle.manifest.blockers).toEqual(expect.arrayContaining(draft.blockers))
    expect(() => stageSkillRelease(f.root, output, 'release_' + '5'.repeat(32), 'candidate', 'suite', '试图绕过晋级')).toThrow(/Unpromoted/)
    const path = join(f.root, 'draft.tar.gz'); writeFileSync(path, skillOutputArchive(output))
    expect(execFileSync('tar', ['-tzf', path], { encoding: 'utf8' })).toContain(draft.bundle.manifest.name + '/SKILL.md')
    expect(skillOutputArchive(compileSkillOutput(bundle, digest, 'pack', true))).toEqual(skillOutputArchive(output))
    const tampered = structuredClone(output); tampered.standaloneDrafts![0]!.blockers = []
    expect(() => skillOutputArchive(tampered)).toThrow(/promotion blockers/)
    expect(compileSkillOutput(bundle, digest, 'single', true).standaloneDrafts).toBeUndefined()
  } finally { f.close() }
})

test('standalone packaging closes question inputs and global questions without truncating workflow instructions', () => {
  const f = fixture()
  try {
    const instruction = '必须完整保留的业务步骤。'.repeat(30)
    const spec = SkillSpecSchema.parse({ ...f.spec,
      inputs: [...f.spec.inputs, { key: 'retest-evidence', description: '追问所需的复测依据', required: true }],
      steps: [{ ...f.spec.steps[0]!, instruction, outputKeys: ['result'] }],
      questions: [{ id: 'retest', question: '是否具备复测依据', reason: '独立能力必须保留此输入依赖', blocking: true,
        inputKey: 'retest-evidence', ruleIds: ['check-condition'] },
      { id: 'global', question: '适用范围是否明确', reason: '未指定规则的全局阻断也必须保留', blocking: true, ruleIds: [] }] })
    const bundle = capabilityBundle(spec)
    expect(bundle.capabilities[0]!.inputKeys).toContain('retest-evidence')
    expect(bundle.businessTasks.find(item => item.sourceKey === 'retest-evidence')!.status).toBe('covered')
    expect(bundle.content.find(item => item.sourceKey === 'global')!.capabilityIds).toEqual(bundle.capabilities.map(item => item.capabilityId))
    const output = compileSkillOutput(bundle, domainDigest('question-closure'), 'pack', true)
    const draft = output.standaloneDrafts![0]!.bundle
    expect(draft.manifest.title.length).toBeLessThanOrEqual(160)
    expect(draft.files.find(item => item.path === 'SKILL.md')!.content).toContain(instruction)
    expect(draft.files.find(item => item.path === 'SKILL.md')!.content).toContain('retest-evidence')
    expect(draft.files.find(item => item.path === 'references/exceptions.md')!.content).toContain('适用范围是否明确')
    expect(output.plan.gates[0]!.eligible).toBe(false)
  } finally { f.close() }
})

test('bundle validation rejects path escape, tampered bytes and expanded manifest claims', () => {
  const f = fixture()
  try {
    const bundle = compileSkill(capabilityBundle(f.spec), domainDigest('input'))
    const bad = [ { ...bundle, manifest: { ...bundle.manifest, status: 'published' } }, { ...bundle, manifest: { ...bundle.manifest, name: '../../bad' } },
      { ...bundle, files: bundle.files.map((file, i) => i ? file : { ...file, content: file.content + 'tamper' }) },
      { ...bundle, manifest: { ...bundle.manifest, files: [...bundle.manifest.files, bundle.manifest.files[0]] } } ]
    for (const value of bad) expect(() => validateBundle(value as never)).toThrow()
  } finally { f.close() }
})

test('generated Skill is accepted by the real Harness skill registry in an isolated context; it is not a behavior trial', async () => {
  const f = fixture(), ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    const bundle = compileSkill(capabilityBundle(f.spec), domainDigest('input')), content = bundle.files.find(item => item.path === 'SKILL.md')!.content
    expect(isSkillName(f.spec.name)).toBe(true)
    const dispose = ctx.skills.register({ name: f.spec.name, description: f.spec.description, content, source: 'runtime', resourceBase: { kind: 'directory', path: f.root } })
    expect((await ctx.skills.list()).map(item => item.name)).toContain(f.spec.name)
    expect((await ctx.skills.get(f.spec.name))?.content).toBe(content)
    dispose(); expect(await ctx.skills.get(f.spec.name)).toBeUndefined()
  } finally { await ctx.fiber.dispose(); f.close() }
})

test('BUILD_INFO staging activates through the host registry and local edits fail closed', async () => {
  const f = fixture(), ctx = new Context()
  try {
    await ctx.plugin(SkillRegistry)
    expect(() => requireReleaseEvaluation(skillEvaluationReport(f.repository, 'case'), 'rev-candidate-build')).toThrow(/real-model behavior evaluation/)
    expect(() => PublishSkillCommand.parse({ key: 'publish', caseId: 'case', candidateRevisionId: 'rev-candidate-build',
      expectedOutputDigest: '0'.repeat(64), expectedRegistryRevision: 0, businessApproval: false, reason: '未批准', actor: 'tester',
      signature: { principalId: 'tester', principalLabel: '测试人', authenticator: 'harness-browser-session', assurance: 'authenticated_local_operator' } })).toThrow()
    const bundle = buildCapabilityBundle(f.spec, 'skill_' + '3'.repeat(32), 'rev-spec-build')
    const output = compileSkillOutput(bundle, domainDigest('release-input'), 'pack')
    const buildInfo = JSON.parse(output.router.files.find(file => file.path === 'BUILD_INFO.json')!.content)
    expect(buildInfo).toMatchObject({ schema: 'deeptacit.skill-build-info.v1', outputMode: 'pack', lineageId: bundle.lineageId,
      sourceSpecRevisionId: 'rev-spec-build', skillName: f.spec.name })
    const candidate = f.write('registry-candidate', 'skill_candidate', { knowledgeRevisionIds: [f.knowledge.id] })
    const releaseId = 'release_' + '4'.repeat(32), packages = stageSkillRelease(f.root, output, releaseId, candidate.id, 'rev-suite-build', '隔离验收批准')
    expect(stageSkillRelease(f.root, output, releaseId, candidate.id, 'rev-suite-build', '隔离验收批准')).toEqual(packages)
    const changed = structuredClone(output)
    changed.router.files = changed.router.files.map(file => file.path === 'SKILL.md' ? { ...file, content: file.content + '\n冲突构建' } : file)
    expect(() => stageSkillRelease(f.root, changed, releaseId, candidate.id, 'rev-suite-build', '隔离验收批准')).toThrow(/Local modifications detected/)
    const entry = { schema: 'deeptacit.skill-registry-entry.v1', releaseId, candidateRevisionId: candidate.id, candidateRevision: 1,
      outputDigest: skillOutputDigest(output), capabilityBundleDigest: buildInfo.capabilityBundleDigest, mode: 'pack', evaluationSuiteRevisionId: 'rev-suite-build',
      businessApproval: true, approval: { reason: '隔离验收批准', signature: { principalId: 'tester', principalLabel: '测试批准人',
        authenticator: 'harness-browser-session', assurance: 'authenticated_local_operator' } }, packages }
    verifyRegistryEntry(entry)
    expect(() => assertForwardSkillCandidate(entry, 1)).toThrow(/Rollback protection/)
    expect(assertForwardSkillCandidate(entry, 2).candidateRevision).toBe(1)
    f.repository.write({ key: 'registry-test', caseId: 'case', objectId: 'skill-registry-' + f.spec.name, kind: 'skill_registry_entry', expectedRevision: 0,
      inputSnapshot: skillOutputDigest(output), actor: 'tester', origin: 'expert', value: entry })
    const bridge = mountPublishedSkillRegistry(ctx, f.repository, f.root)
    expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(expect.arrayContaining(packages.map(pkg => pkg.name)))
    writeFileSync(join(packages[0]!.root, 'SKILL.md'), readFileSync(join(packages[0]!.root, 'SKILL.md'), 'utf8') + '\n本地篡改')
    expect(() => verifyRegistryEntry(entry)).toThrow(/Local modifications detected/)
    bridge.sync(); expect(await ctx.skills.get(packages[0]!.name)).toBeUndefined()
    // Restore files, then prove transactional dependency changes control new-task availability.
    const skillFile = join(packages[0]!.root, 'SKILL.md')
    writeFileSync(skillFile, readFileSync(skillFile, 'utf8').replace('\n本地篡改', ''))
    bridge.sync(); expect(await ctx.skills.get(packages[0]!.name)).toBeDefined()
    const update = () => f.write('knowledge', 'knowledge', { ...(f.knowledge.value as object), statement: '合成更正规则' })
    expect(() => f.store.atomic(() => { update(); throw new Error('rollback change') })).toThrow(/rollback change/)
    expect(await ctx.skills.get(packages[0]!.name)).toBeDefined()
    update()
    expect(await ctx.skills.get(packages[0]!.name)).toBeUndefined()
    expect(() => verifyRegistryEntry(entry)).not.toThrow() // immutable files and human approval retained
    bridge.dispose()
    const restarted = mountPublishedSkillRegistry(ctx, f.repository, f.root)
    expect(await ctx.skills.get(packages[0]!.name)).toBeUndefined()
    restarted.dispose()
  } finally { await ctx.fiber.dispose(); f.close() }
})

test('human skill request atomically creates grant, revision, event and original source Effect with idempotency and CAS', () => {
  const f = fixture()
  try {
    const revision = requestSkill(f.repository, f.input), count = f.repository.revisions('case').length
    expect(requestSkill(f.repository, f.input)).toEqual(revision)
    expect(f.repository.revisions('case')).toHaveLength(count)
    const event = f.repository.event('evt-' + domainDigest([revision.id, 'skill.requested']))!
    expect(domainTrigger(event)).toMatchObject({ human: true, addressed: 'direct' })
    expect(f.store.db.prepare('SELECT count(*) n FROM test_source_effect').get()!.n).toBe(1)
    expect(f.repository.mandate(event.mandateId)).toMatchObject({ parentId: 'parent', budgetId: 'budget', operations: ['read', 'author_skill'] })
    expect(() => requestSkill(f.repository, { ...f.input, objective: '不同命令' })).toThrow(/idempotency/i)
    expect(() => requestSkill(f.repository, { ...f.input, key: 'wrong-cas', expectedRevision: 0 })).toThrow(/Revision conflict/)
    expect(f.store.db.prepare('SELECT count(*) n FROM tacit_mandate').get()!.n).toBe(2)
    f.fail()
    expect(() => requestSkill(f.repository, { ...f.input, key: 'failure', expectedRevision: 1, objective: '不同目标' })).toThrow(/effect failure/)
    expect(f.repository.revisions('case')).toHaveLength(count)
    expect(f.store.db.prepare('SELECT count(*) n FROM tacit_mandate').get()!.n).toBe(2)
  } finally { f.close() }
})

test.each(['running', 'completed'] as const)('Skill recompilation cannot revive or deliver new authorization to an old %s author', async state => {
  const f = fixture()
  try {
    const author = await f.start()
    if (state === 'completed') {
      await author.read(); await author.propose()
      await author.run('tacit_report', { state: 'ready', summary: '合成旧草案编制完成' })
    }
    const previous = f.store.tickets.get(author.ticket.id)!
    if (state === 'completed') expect(previous.ended?.by).toBe('executor')
    else expect(previous.assignments.at(-1)?.state).toBe('running')
    const request = f.commands.requestSkill({ ...f.input, key: 'recompile', expectedRevision: 1, lineageRevisionId: author.request.id,
      objective: '根据当前知识重新编制' })
    const event = f.repository.event('evt-' + domainDigest([request.id, 'skill.requested']))!
    expect(domainTrigger(event).threads).not.toEqual(domainTrigger(author.event).threads)
    expect(f.runtime.engine.receive(domainTrigger(event))).toBe('stored')
    expect(f.runtime.engine.receive(domainTrigger(event))).toBe('duplicate')
    expect(f.store.tickets.get(author.ticket.id)).toEqual(previous)
    expect(() => currentSkillRequest(f.repository, author.request.id, author.binding.mandateId)).toThrow(/superseded/)
    const result = await f.main('tacit_route', { ...author.route, triggerId: event.id }) as { ticketId: string }
    expect(result.ticketId).not.toBe(author.ticket.id)
    const ticket = f.store.tickets.get(result.ticketId)!, agent = new TacitBindings()
    Object.assign(agent, { repository: f.repository, runtime: f.runtime })
    agent.beforeLaunch(ticket, ticket.assignments.at(-1)!)
    const binding = f.repository.binding(ticket.id, ticket.assignments.at(-1)!.id)!
    expect(binding.skillRequestRevisionId).toBe(request.id)
    expect(binding.mandateId).toBe(event.mandateId)
    expect(binding.sessionId).not.toBe(author.binding.sessionId)
  } finally { f.close() }
})

test('recompiled Skill keeps an obsolete comparison baseline without inheriting its invalidation; new evidence still propagates', async () => {
  const f = fixture()
  try {
    const first = await f.start(); await first.read(); const old = await first.propose()
    await first.run('tacit_report', { state: 'ready', summary: '旧合成草案已提交' })
    const knowledge = f.write('knowledge', 'knowledge', { ...(f.knowledge.value as Finding), uncertainty: '更新后的合成规则，仍未经业务确认' })
    const request = f.commands.requestSkill({ ...f.input, key: 'updated-inputs', expectedRevision: 1, lineageRevisionId: first.request.id,
      knowledgeRevisionIds: [knowledge.id] })
    const event = f.repository.event('evt-' + domainDigest([request.id, 'skill.requested']))!
    f.runtime.engine.receive(domainTrigger(event))
    const routed = await f.main('tacit_route', { ...first.route, triggerId: event.id }) as { ticketId: string }
    const ticket = f.store.tickets.get(routed.ticketId)!, assignment = ticket.assignments.at(-1)!, agent = new TacitBindings()
    Object.assign(agent, { repository: f.repository, runtime: f.runtime })
    agent.beforeLaunch(ticket, assignment); f.runtime.engine.assignmentStarted(ticket.id, assignment.id)
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: workerSessionId(ticket.id) } as never, ticket)
    const call = async (name: string, input: unknown) => {
      const tool = tools.find(item => item.name === name)!
      return tool.execute(tool.schema.parse(input), f.runtime.lifetime)
    }
    await call('tacit_read', { sourceId: 'source', regionId: 'r' })
    const spec = procedureSpec({ ...f.spec, rules: f.spec.rules.map(rule => ({ ...rule, knowledgeRevisionIds: [knowledge.id] })) })
    const next = await call('tacit_skill_propose', { key: 'replacement', expectedRevision: 1, spec }) as DomainRevision
    const value = next.value as SkillCandidate
    expect(revisionChanges(f.repository, 'case', old.id).length).toBeGreaterThan(0)
    expect(revisionChanges(f.repository, 'case', next.id)).toEqual([])
    expect(() => currentSkillCandidate(f.repository, 'case', next.id)).not.toThrow()
    const changes = f.repository.revision(value.schema === 'deeptacit.skill-candidate.v2' ? value.changeSetRevisionId! : '')!
    const beforeId = (changes.value as { fromCapabilityBundleRevisionId: string }).fromCapabilityBundleRevisionId
    expect(revisionDependencies(f.repository.revisions('case')).find(edge => edge.revisionId === changes.id && edge.dependsOn === beforeId)?.propagates).toBe(false)
    await call('tacit_report', { state: 'ready', summary: '新版合成草案编制完成，未核验、未发布' })
    expect(f.store.tickets.get(ticket.id)?.ended?.by).toBe('executor')
    const cause = f.write('new-evidence', 'case', { reason: '合成反证' })
    invalidateDependents(f.repository, 'case', [knowledge.id], cause.id, '当前规则出现新证据')
    expect(revisionChanges(f.repository, 'case', next.id).length).toBeGreaterThan(0)
    expect(() => currentSkillCandidate(f.repository, 'case', next.id)).toThrow(/unresolved changes/)
    expect(f.repository.revision(old.id)).toEqual(old)
  } finally { f.close() }
})

test('business trial freezes its authorized work trace and rejects stale, foreign or holdout context', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const trace = f.write('business-trace', 'work_trace', { schema: 'deeptacit.work-trace.v1', key: 't', title: '合成真实试用契约测试', scope: f.spec.scope,
      basis: 'material_explicit', uncertainty: '仅工程测试，不构成真实业务实例', citations: [{ sourceId: 'source', regionId: 'r', quote: '测试流程需核对条件' }],
      traceType: 'requirement_evolution', identity: { project: null, model: null, stage: null, batch: null, inspectionBatch: null, acceptanceRound: null, sopVersion: null },
      identityGaps: ['未提供业务标识'], relatedTraceRevisionIds: [], materialRevisionIds: [f.source.id] })
    const raw = { key: 'business-trial', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
      mode: 'loaded', input: '测试本轨迹中的要求', actor: 'human', workTraceRevisionId: trace.id }
    const request = f.commands.requestSkillTrial(raw)
    expect(request.value).toMatchObject({ workContext: { traceRevisionId: trace.id, revisions: [{ revisionId: trace.id }] } })
    expect(f.commands.requestSkillTrial(raw).id).toBe(request.id)
    const { requestSkillTrial } = await import('../src/tacit/skills/trials.ts')
    expect(() => requestSkillTrial(f.repository, f.root, { ...raw, key: 'holdout' }, { suiteRevisionId: 'suite', scenarioId: 's', repetition: 1 })).toThrow(/Holdout evaluation/)
    expect(() => f.commands.requestSkillTrial({ ...raw, key: 'foreign', workTraceRevisionId: 'unknown' })).toThrow(/authorized exact work trace/)
    f.write('business-trace', 'work_trace', { ...(trace.value as object), title: '修订后的轨迹' })
    expect(caseImpact(f.repository, 'case').affected.some(item => item.revisionId === request.id)).toBe(true)
    expect(() => f.commands.requestSkillTrial({ ...raw, key: 'stale' })).toThrow(/authorized exact work trace/)
  } finally { f.close() }
})

test('real Engine dispatch binds the author to one exact request and rejects scope changes or ordinary investigation roles', async () => {
  const f = fixture()
  try {
    const author = await f.start()
    await expect(f.main('tacit_route', { ...author.route, role: 'investigator' })).rejects.toThrow(/dedicated request/)
    await expect(f.main('tacit_route', { ...author.route, sourceIds: ['foreign'] })).rejects.toThrow(/exact request scope/)
    expect(await f.main('tacit_route', author.route)).toMatchObject({ ticketId: author.ticket.id })
    expect(f.repository.projections('case')).toHaveLength(1)
    expect(author.binding).toMatchObject({ skillRequestRevisionId: author.request.id, role: 'skill_author' })
    expect(author.tools.map(tool => tool.name)).toContain('tacit_skill_context')
    for (const forbidden of ['tacit_propose', 'tacit_verify', 'tacit_publish', 'bash', 'skill']) expect(author.tools.map(tool => tool.name)).not.toContain(forbidden)
    expect(() => f.repository.context(author.binding.sessionId, 'forged', 'propose')).toThrow(/authorized/)
    await expect(author.run('tacit_report', { state: 'ready', summary: '尚未提交' })).rejects.toThrow(/Submit/)
  } finally { f.close() }
})

test('author must actually read mapped exact evidence before deterministic compilation; replay creates no duplicate artifacts', async () => {
  const f = fixture()
  try {
    const author = await f.start()
    await expect(author.propose()).rejects.toThrow(/Read every/)
    await author.read()
    const result = await author.propose(), count = f.repository.revisions('case').length
    expect(await author.propose()).toEqual(result)
    const bundle = readSkillBundle(f.repository, f.root, 'case', result.id)
    expect(bundleDigest(bundle)).toBe((result.value as SkillCandidate).bundleDigest)
    expect(bytesHash(readFileSync(join(f.root, 'blobs', bundleDigest(bundle) + '.skill.json')))).toBe(bundleDigest(bundle))
    expect(f.repository.revisions('case')).toHaveLength(count)
    expect(result).toMatchObject({ kind: 'skill_candidate', origin: 'agent', actor: author.binding.sessionId, value: { status: 'draft', expertConfirmation: false } })
    await author.run('tacit_report', { state: 'ready', summary: '仅完成草案编制' })
    const eventId = 'evt-' + domainDigest([result.id, 'skill.candidate_submitted'])
    f.runtime.engine.receive(domainTrigger(f.repository.event(eventId)!))
    await expect(f.main('tacit_route', { ...author.route, triggerId: eventId })).rejects.toThrow(/await independent evaluation/)
    expect(caseSkills(f.repository, 'case')).toMatchObject({ releaseAvailable: false, candidates: [{ current: true, needsRevalidation: false }] })
  } finally { f.close() }
})

test('candidate and spec roll back together if source Effect enqueue fails; content blob alone is never a published artifact', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read(); f.fail()
    await expect(author.propose()).rejects.toThrow(/effect failure/)
    expect(f.repository.revisions('case').filter(item => ['skill_candidate', 'skill_spec'].includes(item.kind))).toHaveLength(0)
    expect(f.store.db.prepare('SELECT count(*) n FROM test_source_effect').get()!.n).toBe(1)
  } finally { f.close() }
})

test('candidate CAS rejects obsolete writes while a semantically unchanged proposal produces no new revision or event', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read(); const result = await author.propose(), count = f.repository.revisions('case').length
    await expect(author.propose({ key: 'stale' })).rejects.toThrow(/revision conflict/)
    expect(await author.propose({ key: 'unchanged', expectedRevision: 1 })).toEqual(result)
    expect(f.repository.revisions('case')).toHaveLength(count)
    expect(f.store.db.prepare('SELECT count(*) n FROM test_source_effect').get()!.n).toBe(2)
  } finally { f.close() }
})

test('inferred business knowledge cannot be promoted to a factual rule by the skill author', async () => {
  const f = fixture()
  try {
    const knowledge = f.write('knowledge', 'knowledge', { ...(f.knowledge.value as Finding), kind: 'inference' })
    f.input.knowledgeRevisionIds = [knowledge.id]
    f.spec.rules[0]!.knowledgeRevisionIds = [knowledge.id]
    const author = await f.start(); await author.read()
    await expect(author.propose()).rejects.toThrow(/Inferred/)
    const result = await author.propose({ spec: { ...f.spec, rules: [{ ...f.spec.rules[0], nature: 'inference' }] } })
    expect((result.value as SkillCandidate).blockers.some(blocker => blocker.includes('关键规则仍为推断'))).toBe(true)
  } finally { f.close() }
})

test('unrelated material updates leave the exact selected knowledge fingerprint and compiled draft usable for review', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read()
    const prior = (author.request.value as SkillRequest).inputDigest
    f.write('unrelated', 'material', { ...(f.source.value as Material), id: 'unrelated', regions: [{ id: 'r', locator: 'line:1', text: '其他事项' }] })
    expect(currentSkillRequest(f.repository, author.request.id, author.event.mandateId).inputDigest).toBe(prior)
    await author.propose()
    await author.run('tacit_report', { state: 'ready', summary: '技能草案完成，待后续核验' })
    expect(caseSkills(f.repository, 'case').candidates[0]!.needsRevalidation).toBe(false)
  } finally { f.close() }
})

test('shared host recognizes the author execution role and builds its bounded prompt without adding a new executor', async () => {
  const f = fixture()
  try {
    const author = await f.start(), bindings = new TacitBindings()
    bindings.repository = f.repository
    const configured = bindings.execution(author.ticket, { kind: 'accept', name: 'skill_author', scope: '合成规则编制', title: '编制', reason: '测试' }, { stateDir: f.root } as never)
    expect(configured.directory).toBe(join(f.root, 'work', author.ticket.id))
    const prompt = bindings.prompt(f.runtime, { id: author.binding.sessionId } as never, author.ticket)
    expect(prompt).toContain('tacit_skill_context'); expect(prompt).toContain('未')
    expect(prompt).not.toContain('调查者通过 tacit_propose')
  } finally { f.close() }
})

test('skill writing rejects invented citations, wrong knowledge, promoted inference and mixed process scopes', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read()
    for (const rule of [{ ...f.spec.rules[0], knowledgeRevisionIds: ['foreign'] },
      { ...f.spec.rules[0], citations: [{ ...f.spec.rules[0]!.citations[0], quote: '并不存在' }] }])
      await expect(author.propose({ spec: { ...f.spec, rules: [rule] } })).rejects.toThrow(/unselected|citation/)
    await expect(author.propose({ spec: { ...f.spec, scope: { ...f.spec.scope, process: '另一流程' } } })).rejects.toThrow(/scope/)
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_candidate')).toHaveLength(0)
  } finally { f.close() }
})

test('dependency closure includes derived source ancestry and rejects changed knowledge or original versions', () => {
  const f = fixture()
  try {
    const derived = f.write('derived', 'material', { ...(f.source.value as Material), id: 'derived', parents: [{ sourceId: 'source', locator: 'attachment' }] })
    const knowledge = f.write('derived-knowledge', 'knowledge', { ...(f.knowledge.value as Finding), citations: [{ sourceId: 'derived', regionId: 'r', quote: '测试流程需核对条件' }] })
    const input = skillInputs(f.repository, 'case', [knowledge.id], 'parent', ['source'])
    expect(input.dependencies.map(item => item.id)).toEqual(expect.arrayContaining([derived.id, f.source.id, knowledge.id]))
    const request = requestSkill(f.repository, { ...f.input, knowledgeRevisionIds: [knowledge.id] })
    const event = f.repository.event('evt-' + domainDigest([request.id, 'skill.requested']))!
    f.write('source', 'material', { ...(f.source.value as Material), regions: [{ id: 'r', locator: 'line:1', text: '更正条件' }] })
    expect(() => currentSkillRequest(f.repository, request.id, event.mandateId)).toThrow(/stale|evidence changes/)
  } finally { f.close() }
})

test('original evidence invalidation propagates to skill spec and package without rewriting history', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read(); const result = await author.propose()
    invalidateDependents(f.repository, 'case', [f.source.id], f.knowledge.id, '合成反证')
    const impact = caseImpact(f.repository, 'case')
    expect(impact.affected.some(item => item.revisionId === result.id && item.path.includes(f.knowledge.id))).toBe(true)
    expect(caseSkills(f.repository, 'case').candidates[0]!.needsRevalidation).toBe(true)
    await expect(author.run('tacit_report', { state: 'ready', summary: '旧稿完成' })).rejects.toThrow(/evidence changes/)
    expect(readSkillBundle(f.repository, f.root, 'case', result.id).manifest.status).toBe('draft')
    expect(() => readSkillBundle(f.repository, f.root, 'other-case', result.id)).toThrow(/this case/)
  } finally { f.close() }
})

test('parent revocation stops child author and prevents recovery/tool access; readonly preserves draft downloads', async () => {
  const f = fixture()
  try {
    const author = await f.start(); await author.read(); const result = await author.propose()
    f.commands.revoke('case', 'parent')
    expect(f.repository.mandate(author.event.mandateId)?.active).toBe(false)
    expect(f.runtime.store.tickets.get(author.ticket.id)?.ended).toBeDefined()
    await expect(author.run('tacit_skill_context', {})).rejects.toThrow(/authorized/)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(() => requestSkill(f.repository, { ...f.input, key: 'readonly' })).toThrow(/read-only/)
    expect(readSkillBundle(f.repository, f.root, 'case', result.id).manifest.status).toBe('draft')
    expect(skillSection(f.repository, 'case', 'token')).not.toContain('<form')
  } finally { f.close() }
})

test('workbench exposes honest no-knowledge guidance and escapes business text without starting model calls', () => {
  const f = fixture()
  try {
    const before = f.repository.revisions('case').length
    f.write('knowledge', 'knowledge', { ...(f.knowledge.value as Finding), title: '<script>alert(1)</script>' })
    const html = skillSection(f.repository, 'case', 'token')
    expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>')
    f.write('empty', 'case', { title: '无知识', scope: '', objective: '空案件' })
    // Fixture writer shares case id, so create a separate case explicitly.
    f.repository.write({ key: 'empty-case', caseId: 'empty', objectId: 'empty', kind: 'case', expectedRevision: 0, inputSnapshot: 'empty', actor: 'user', origin: 'user', value: {} })
    expect(skillSection(f.repository, 'empty', 'token')).toContain('尚无可用于编制技能的当前知识')
    expect(f.repository.projections('case')).toHaveLength(0)
    expect(f.repository.revisions('case')).toHaveLength(before + 2)
  } finally { f.close() }
})


test('graph-grounded rules preserve their own exact applicability inside a common routing scope', async () => {
  const f = fixture()
  try {
    const scope = { ...f.spec.scope, stage: '合成阶段', sopVersion: 'V57', node: 'S-0349' }
    const graph = f.write('context', 'work_trace', { scope, citations: (f.knowledge.value as Finding).citations })
    const knowledge = f.write('scoped-knowledge', 'knowledge', { ...(f.knowledge.value as Finding), scope, workGraphRevisionIds: [graph.id],
      rule: { schema: 'deeptacit.work-rule.v1', conditions: ['仅合成阶段'], requiredInputs: ['SOP版本'], exceptions: ['版本未知先追问'], guidance: '核查条件', validFrom: null, validUntil: null } })
    f.input.knowledgeRevisionIds = [knowledge.id]
    const author = await f.start(); await author.read()
    const spec = { ...f.spec, rules: [{ ...f.spec.rules[0]!, knowledgeRevisionIds: [knowledge.id] }] }
    await expect(author.propose({ spec: { ...spec, scope: { ...spec.scope, process: '其他流程' } } })).rejects.toThrow(/scope/)
    await expect(author.propose({ spec: { ...spec, scope: { ...spec.scope, sopVersion: 'V58' } } })).rejects.toThrow(/scope/)
    await expect(author.propose({ spec: { ...spec, rules: [{ ...spec.rules[0]!, sourceScopes: [{ knowledgeRevisionId: knowledge.id, scope: f.spec.scope }] }] } })).rejects.toThrow(/server-bound/)
    const candidate = await author.propose({ spec })
    const compiled = f.repository.revision((candidate.value as SkillCandidate).specRevisionId)!.value as { spec: SkillSpec }
    expect(compiled.spec.rules[0]!.sourceScopes).toEqual([{ knowledgeRevisionId: knowledge.id, scope }])
    const bundle = readSkillBundle(f.repository, f.root, 'case', candidate.id)
    expect(bundle.files.find(item => item.path === 'references/business-rules.md')!.content).toContain('V57')
    expect(bundle.files.find(item => item.path === 'provenance/rule-refs.json')!.content).toContain('S-0349')
  } finally { f.close() }
})
