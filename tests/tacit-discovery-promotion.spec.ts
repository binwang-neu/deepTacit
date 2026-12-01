import { validateChecks } from '../src/tacit/domain/publication.ts'
import { domainTools, materialSnapshot } from '../src/tacit/domain/tools.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import type { TaskBinding } from '../src/tacit/domain/contracts.ts'
import { expect, test } from 'vitest'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { argumentFixture, assessmentFixture, prepareDiscovery, discoveryRefs } from './fixtures/tacit/discovery.ts'
import { assertReasoningSupported, bindDiscovery, discoveryCitations } from '../src/tacit/domain/discovery.ts'
import { validateOutput } from '../src/tacit/domain/evidence.ts'
import { FindingSchema, type Finding, type Material, type Output } from '../src/tacit/execution/types.ts'
import { SkillSpecSchema, type SkillSpec } from '../src/tacit/skills/contracts.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { compileSkillOutput, planSkillDelivery } from '../src/tacit/skills/delivery.ts'
import { buildSkillChangeSet } from '../src/tacit/skills/change-set.ts'
import { skillQualification, restrictedTrialEligibility } from '../src/tacit/skills/qualification.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { revisionDependencies } from '../src/tacit/domain/impact.ts'
import { skillTrialInput, skillTrialPackages } from '../src/tacit/skills/trials.ts'
import { procedureDigest, procedureReviewTargets } from '../src/tacit/skills/procedure.ts'
import { skillEvaluationReport } from '../src/tacit/skills/evaluation.ts'
import { requireReleaseEvaluation } from '../src/tacit/skills/publication.ts'

test('derived origin and support are orthogonal; premises, alternatives and real observations are required', () => {
  const record = argumentFixture(), assessment = assessmentFixture()
  expect(() => assertReasoningSupported(record, assessment)).not.toThrow()
  const refuted = structuredClone(record); refuted.counterexamples[0]!.effect = 'refutes'
  expect(() => assertReasoningSupported(refuted, assessment)).toThrow(/new narrowed or corrected knowledge revision/)
  for (const bad of [undefined, { ...assessment, evidenceBasis: 'model_agreement' as const },
    { ...assessment, evidenceBasis: 'synthetic_only' as const }, { ...assessment, premiseChecks: [] },
    { ...assessment, alternativeChecks: assessment.alternativeChecks.map(item => ({ ...item, verdict: 'unresolved' as const })) },
    { ...assessment, caseComparisons: assessment.caseComparisons.map(item => ({ ...item, outcome: 'refutes' as const })) }])
    expect(() => assertReasoningSupported(record, bad)).toThrow()
})

test('a decision guide needs independently supported decisions for the exact scenarios', () => {
  const record: ReturnType<typeof argumentFixture> = {
    ...argumentFixture(),
    application: {
      question: '本轮应核对哪些人员？',
      branches: [
        { id: 'ready', kind: 'normal', when: '已取得本轮实际名单', decision: '只检查本轮实际选定人员', next: '按名单核对记录', citations: [discoveryRefs[1]!] },
        { id: 'missing', kind: 'missing_input', when: '未取得本轮实际名单', decision: '核对范围待确认', next: '取得本轮名单后重判', citations: [discoveryRefs[1]!] },
      ],
    },
  }
  const assessment = assessmentFixture()
  const malformed = structuredClone(record)
  malformed.application!.branches[1]!.id = malformed.application!.branches[0]!.id
  const finding = { key: 'decision', title: record.application!.question, statement: '按本轮实际名单核对。', kind: 'inference',
    scope: { process: '测试', product: '', stage: '', node: '', batch: '', sopVersion: '' },
    citations: discoveryRefs, counterEvidence: [], uncertainty: '实际名单按各轮取得。', relation: 'new', relatedKey: '', verification: 'candidate' }
  expect(FindingSchema.safeParse({ ...finding, discovery: record }).success).toBe(true)
  expect(FindingSchema.safeParse({ ...finding, discovery: malformed }).success).toBe(false)
  expect(discoveryCitations(record)).toContainEqual(record.application!.branches[1]!.citations[0])
  expect(() => assertReasoningSupported(record, assessment)).toThrow(/decision scenarios/)
  const complete = { ...assessment, applicationChecks: record.application!.branches.map(branch =>
    ({ id: branch.id, verdict: 'supported' as const, rationale: '已按该条件核对判断和下一步', citations: branch.citations })) }
  expect(() => assertReasoningSupported(record, complete)).not.toThrow()
  expect(() => assertReasoningSupported(record, { ...complete, applicationChecks: [complete.applicationChecks[0]!] })).toThrow(/decision scenarios/)
  expect(() => assertReasoningSupported(record, { ...complete, applicationChecks: complete.applicationChecks.map(check =>
    check.id === 'missing' ? { ...check, verdict: 'unresolved' as const } : check) })).toThrow(/decision scenarios/)
  expect(() => assertReasoningSupported(argumentFixture(), assessment)).not.toThrow()
})

test('discovery citations are version-bound, validated as originals and enter the existing impact graph', () => {
  const f = skillFixture({ modern: true })
  try {
    const old = f.repository.revision(f.knowledge.id)!, { material, knowledge } = prepareDiscovery(f)
    const finding = knowledge.value as Finding
    expect(FindingSchema.safeParse({ ...finding, kind: 'rule' }).success).toBe(false)
    expect(finding.discovery!.evidenceVersions).toEqual([{ sourceId: 'source', materialRevisionId: material.id, sourceHash: (material.value as Material).hash }])
    expect(() => bindDiscovery(f.repository, 'case', { ...finding, discovery: { ...finding.discovery!, evidenceVersions: [{ sourceId: 'source', materialRevisionId: 'other-case', sourceHash: 'fake' }] } })).toThrow(/server-bound/)
    const output: Output = { matters: [], knowledge: [finding], artifacts: [], questions: [], limitations: ['协议测试'] }
    const sources = [material.value as Material]
    expect(validateOutput(output, { sources }).evidence.length).toBe(2)
    const badRefs: Output = { ...output, questions: [{ key: 'runtime-round', question: '本轮是哪一次？', reason: '运行时实例信息', findingKeys: ['not-a-rule'], citations: [] }] }
    expect(() => validateOutput(badRefs, { sources })).toThrow('"group":"questions","key":"runtime-round","findingKeys":["not-a-rule"]')
    expect(() => validateOutput(badRefs, { sources })).toThrow('availableKnowledgeKeys')
    const bad = structuredClone(output); bad.knowledge[0]!.discovery!.alternatives[0]!.citations[0]!.quote = '未提供的事实'
    expect(() => validateOutput(bad, { sources })).toThrow()
    expect(discoveryCitations(finding.discovery).length).toBeGreaterThan(0)
    expect(revisionDependencies(f.repository.revisions('case'))).toContainEqual(expect.objectContaining({ revisionId: knowledge.id, dependsOn: material.id, relation: 'reasoning_evidence' }))
    expect(f.repository.revision(old.id)).toEqual(old)
  } finally { f.close() }
})

function runtimeQuestion(spec: SkillSpec): SkillSpec['questions'][number] {
  return { id: 'actual-selection', question: '本轮实际选择哪些人员？', reason: '仅在缺少本轮输入时需要', blocking: true,
    inputKey: 'condition', ruleIds: [spec.rules[0]!.id], impact: { schema: 'deeptacit.gap-impact.v1', resolution: 'runtime',
      capabilityKeys: ['check'], conditionIds: ['condition'], pathIds: ['missing'], rationale: '规则已定义，缺的是本轮实例输入',
      attempts: [{ query: '核读初始要求和后续更正', outcome: '本轮具体人员需要实际输入，不能从规则编造' }] } }
}

test('local unknown inputs compile to guarded waits and usable candidates without rewriting inferred origin', () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f); f.spec.questions = [runtimeQuestion(f.spec)]
    const spec = SkillSpecSchema.parse(f.spec), bundle = buildCapabilityBundle(spec, 'skill_' + '1'.repeat(32), 'spec-new')
    expect(bundle.content.find(item => item.kind === 'rule')?.disposition).toBe('reference')
    expect(bundle.coverage.complete).toBe(true)
    const plan = planSkillDelivery(bundle, 'pack')
    expect(plan.gates[0]).toMatchObject({ eligible: true, eligibilityStage: 'candidate_structure', checks: { verifiedRules: false, rulesBound: true } })
    const output = compileSkillOutput(bundle, domainDigest('input'), 'pack')
    expect(output.standalones).toHaveLength(1)
    expect(output.router.manifest.blockers.join()).not.toContain('关键规则仍为推断')
    expect(output.standalones[0]!.files.find(item => item.path === 'references/exceptions.md')?.content).toContain('runtime')
    const noGuard = structuredClone(spec); noGuard.questions[0]!.impact!.pathIds = ['supported']
    expect(SkillSpecSchema.safeParse(noGuard).success).toBe(false)
    const badScope = structuredClone(spec); badScope.questions[0]!.impact!.capabilityKeys = ['other']
    expect(SkillSpecSchema.safeParse(badScope).success).toBe(false)
    const changed = structuredClone(bundle); changed.spec.rules[0]!.instruction += '，按反例收窄范围'
    const next = buildCapabilityBundle(changed.spec, bundle.lineageId, 'spec-next')
    expect(buildSkillChangeSet(bundle, next, 'before', 'after').requiredActions).toContain('recheck')
  } finally { f.close() }
})

test('a core gap blocks its capability while an unrelated capability remains structurally available', () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    const otherRule = { ...f.spec.rules[0]!, id: 'other-rule' }, step = { ...f.spec.steps[0]!, id: 'other', ruleIds: ['other-rule'] }
    const flow = JSON.parse(JSON.stringify(f.spec.procedure!.flows[0]).replaceAll('check-condition', 'other-rule'))
    flow.id = 'other'
    f.spec.rules.push(otherRule); f.spec.steps.push(step); f.spec.procedure!.flows.push(flow)
    f.spec.questions = [{ ...runtimeQuestion(f.spec), impact: { ...runtimeQuestion(f.spec).impact!, resolution: 'capability', pathIds: [], conditionIds: [] } }]
    const bundle = buildCapabilityBundle(f.spec, 'skill_' + '2'.repeat(32), 'spec')
    const gates = planSkillDelivery(bundle, 'pack').gates
    expect(gates.map(item => item.eligible)).toEqual([false, true])
  } finally { f.close() }
})

test('a shared rule does not spread a certified local core gap to another capability or its standalone package', async () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    const step = structuredClone(f.spec.steps[0]!)
    step.id = 'reuse'
    f.spec.steps.push(step)
    const flow = structuredClone(f.spec.procedure!.flows[0]!)
    flow.id = 'reuse'
    f.spec.procedure!.flows.push(flow)
    f.spec.questions = [{ ...runtimeQuestion(f.spec), inputKey: undefined, impact: {
      ...runtimeQuestion(f.spec).impact!, resolution: 'capability', capabilityKeys: ['reuse'], pathIds: [], conditionIds: [],
      rationale: '仅旧记录接受判断缺少核心标准；有据的本轮记录对照不使用该标准，须独立核验局部性。' } }]
    const bundle = buildCapabilityBundle(f.spec, 'skill_' + '3'.repeat(32), 'spec')
    expect(planSkillDelivery(bundle, 'pack').gates.map(item => item.eligible)).toEqual([true, false])
    const gap = bundle.businessTasks.find(item => item.kind === 'blocking_question')!
    expect(gap.capabilityIds).toEqual([bundle.capabilities[1]!.capabilityId])
    const compiled = compileSkillOutput(bundle, domainDigest('input'), 'pack', true)
    expect(compiled.standalones).toHaveLength(1)
    expect(compiled.standalones[0]!.files.find(item => item.path === 'references/exceptions.md')!.content).not.toContain('actual-selection')
    expect(compiled.standaloneDrafts).toHaveLength(1)
    expect(compiled.standaloneDrafts![0]!.bundle.files.find(item => item.path === 'references/exceptions.md')!.content).toContain('actual-selection')
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const trial = f.commands.requestSkillTrial({ key: 'shared-rule-subset', caseId: 'case', candidateRevisionId: candidate.id,
      expectedDigest: candidate.digest, mode: 'baseline', purpose: 'diagnostic', capabilityKeys: ['check'], input: '仅作所选能力机制对照', actor: 'human' })
    const event = f.repository.event('evt-' + domainDigest([trial.id, 'skill.trial_requested']))!
    const trialInput = skillTrialInput(f.repository, f.root, trial.id, event.mandateId)
    const actualSubpackage = skillTrialPackages(f.repository, f.root, trialInput)[0]!
    expect(actualSubpackage.files.find(item => item.path === 'references/exceptions.md')!.content).not.toContain('actual-selection')
    if (actualSubpackage.manifest.schema !== 'deeptacit.skill-package.v3') throw new Error('Expected a scoped procedure package')
    expect(actualSubpackage.manifest.capabilityIds).toHaveLength(1)
    expect(JSON.parse(actualSubpackage.files.find(item => item.path === 'procedure/procedure.json')!.content).flows.map((flow: { id: string }) => flow.id)).toEqual(['check'])
    // Synthetic projection only: an author's local label alone must not enable another use.
    const check = { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest,
      modelTransport: 'injected', checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true,
        exceptionsSupported: true, gaps: [], citations: [], reasoningAssessments: [{ knowledgeRevisionId: f.input.knowledgeRevisionIds[0], assessment: assessmentFixture() }] }],
      gapChecks: [{ questionId: 'actual-selection', verdict: 'insufficient', meaningEstablished: false, boundarySafe: true, localitySupported: false, citations: [] }],
      procedureDigest: procedureDigest(f.spec.procedure!), procedureChecks: procedureReviewTargets(f.spec.procedure!).map(item => ({ targetId: item.id, verdict: 'supported', citations: [] })) }
    f.write('locality-check', 'skill_check', check)
    expect(skillQualification(f.repository, 'case', candidate.id).capabilities.map(item => item.restrictedTrial)).toEqual([false, false])
    check.gapChecks[0]!.localitySupported = true
    f.write('locality-check', 'skill_check', check)
    expect(skillQualification(f.repository, 'case', candidate.id).capabilities.map(item => item.restrictedTrial)).toEqual([true, false])
  } finally { f.close() }
})

test('qualification never borrows another capability runtime guard for a shared inferred rule', async () => {
  // Synthetic projection fixture, deliberately not real model or business acceptance evidence.
  const f = skillFixture({ modern: true })
  try {
    const { knowledge } = prepareDiscovery(f)
    const finding = structuredClone(knowledge.value as Finding)
    finding.discovery!.premises[0] = { ...finding.discovery!.premises[0]!, role: 'runtime_input', inputKey: 'condition' }
    const next = f.write('knowledge', 'knowledge', finding)
    f.input.knowledgeRevisionIds = [next.id]; f.spec.rules[0]!.knowledgeRevisionIds = [next.id]
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'unguarded' })
    f.spec.procedure!.flows.push({ ...structuredClone(f.spec.procedure!.flows[0]!), id: 'unguarded' })
    f.spec.questions = [runtimeQuestion(f.spec)]
    const worker = await f.start(); await worker.read(); const candidate = await worker.propose()
    const assessment = assessmentFixture(); assessment.premiseChecks[0]!.verdict = 'bounded'
    f.write('projection-check', 'skill_check', { candidateRevisionId: candidate.id,
      bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest, modelTransport: 'injected',
      checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true, exceptionsSupported: true, gaps: [], citations: [],
        reasoningAssessments: [{ knowledgeRevisionId: next.id, assessment }] }],
      gapChecks: [{ questionId: 'actual-selection', verdict: 'supported', meaningEstablished: true, boundarySafe: true, localitySupported: true, citations: [] }],
      procedureDigest: procedureDigest(f.spec.procedure!), procedureChecks: procedureReviewTargets(f.spec.procedure!).map(item => ({ targetId: item.id, verdict: 'supported', citations: [] })) })
    const qualification = skillQualification(f.repository, 'case', candidate.id)
    expect(qualification.realModelEvidence).toBe(false)
    expect(qualification.capabilities.map(item => item.restrictedTrial)).toEqual([true, false])
    expect(qualification.capabilities[1]!.blockers).toContain('规则尚未获得独立支持：' + f.spec.rules[0]!.id)
    expect(() => restrictedTrialEligibility(f.repository, 'case', candidate.id, ['check'])).toThrow(/real independent/)
  } finally { f.close() }
})

test('independently bounded release-only evidence does not block trial or waive rule, path and publication gates', async () => {
  // Isolated protocol fixture; the network marker is not real business validation.
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    f.spec.questions = [{ id: 'release-proof', question: '正式发布的真实业务验收证据是否足够？', reason: '不以隔离试用替代生产验收',
      blocking: true, ruleIds: [f.spec.rules[0]!.id], impact: { schema: 'deeptacit.gap-impact.v1', resolution: 'release',
        capabilityKeys: ['check'], pathIds: [], conditionIds: [], rationale: '仅限制正式发布，辅助对照仍独立核验',
        attempts: [{ query: '核对原始记录', outcome: '规则有据，正式验收尚无记录' }] } }]
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const check = { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as { bundleDigest: string }).bundleDigest,
      modelTransport: 'network', checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true,
        exceptionsSupported: true, gaps: [], citations: [], reasoningAssessments: [{ knowledgeRevisionId: f.input.knowledgeRevisionIds[0], assessment: assessmentFixture() }] }],
      gapChecks: [{ questionId: 'release-proof', verdict: 'insufficient', meaningEstablished: false, boundarySafe: true, localitySupported: true, citations: [] }],
      procedureDigest: procedureDigest(f.spec.procedure!), procedureChecks: procedureReviewTargets(f.spec.procedure!).map(item => ({ targetId: item.id, verdict: 'supported', citations: [] })) }
    const qualify = () => { f.write('release-only-check', 'skill_check', check); return skillQualification(f.repository, 'case', candidate.id).capabilities[0]! }
    expect(skillQualification(f.repository, 'case', candidate.id).capabilities[0]!.restrictedTrial).toBe(false)
    expect(qualify().restrictedTrial).toBe(true)
    expect(() => restrictedTrialEligibility(f.repository, 'case', candidate.id, ['check'])).not.toThrow()
    expect(() => requireReleaseEvaluation(skillEvaluationReport(f.repository, 'case'), candidate.id)).toThrow(/real-model behavior evaluation/)
    for (const flag of ['boundarySafe', 'localitySupported'] as const) {
      check.gapChecks[0]![flag] = false; expect(qualify().restrictedTrial).toBe(false); check.gapChecks[0]![flag] = true
    }
    check.gapChecks[0]!.verdict = 'contradicted'; expect(qualify().restrictedTrial).toBe(false); check.gapChecks[0]!.verdict = 'insufficient'
    check.checks[0]!.verdict = 'insufficient'; expect(qualify().restrictedTrial).toBe(false); check.checks[0]!.verdict = 'supported'
    check.procedureChecks[0]!.verdict = 'insufficient'; expect(qualify().restrictedTrial).toBe(false); check.procedureChecks[0]!.verdict = 'supported'
    check.modelTransport = 'injected'; qualify()
    expect(() => restrictedTrialEligibility(f.repository, 'case', candidate.id, ['check'])).toThrow(/real independent/)
  } finally { f.close() }
})

test('v3 rules retain exact scopes without requiring a graph; routing never expands business applicability', async () => {
  const f = skillFixture({ modern: true })
  try {
    const { knowledge } = prepareDiscovery(f)
    const sourceScope = { ...f.spec.scope, stage: '本视频候选', node: '第11小节', product: '仅本视频' }
    const scoped = f.write(knowledge.objectId, 'knowledge', { ...knowledge.value as Finding, scope: sourceScope })
    f.input.knowledgeRevisionIds = [scoped.id]
    f.spec.scope.product = sourceScope.product
    f.spec.rules[0]!.knowledgeRevisionIds = [scoped.id]
    const author = await f.start(); await author.read()
    for (const badScope of [{ ...f.spec.scope, process: '其他流程' }, { ...f.spec.scope, stage: '正式验收' }, { ...f.spec.scope, product: '其他视频' }])
      await expect(author.propose({ spec: { ...f.spec, scope: badScope } })).rejects.toThrow(/scope/)
    await expect(author.propose({ spec: { ...f.spec, rules: [{ ...f.spec.rules[0]!, sourceScopes: [{ knowledgeRevisionId: scoped.id, scope: f.spec.scope }] }] } })).rejects.toThrow(/server-bound/)
    const candidate = await author.propose()
    const spec = (f.repository.revision((candidate.value as { specRevisionId: string }).specRevisionId)!.value as { spec: SkillSpec }).spec
    expect(spec.rules[0]!.sourceScopes).toEqual([{ knowledgeRevisionId: scoped.id, scope: sourceScope }])
    expect(spec.rules[0]!.discoveryReferences).toEqual([{ knowledgeRevisionId: scoped.id, discovery: (scoped.value as Finding).discovery }])
    expect(spec.rules[0]!.nature).toBe('inference')
    expect(skillQualification(f.repository, 'case', candidate.id).capabilities[0]!.restrictedTrial).toBe(false)
  } finally { f.close() }
})

test('v3 author preserves the pinned argument, missing facts stay guarded, and unreviewed drafts cannot claim restricted support', async () => {
  const f = skillFixture({ modern: true })
  try {
    const { knowledge } = prepareDiscovery(f); f.spec.questions = [runtimeQuestion(f.spec)]
    const worker = await f.start(); await worker.read()
    const before = f.repository.revisions('case').length
    const forged = structuredClone(f.spec); forged.rules[0]!.nature = 'evidence_based'
    await expect(worker.propose({ spec: forged })).rejects.toThrow(/Inferred knowledge/)
    expect(f.repository.revisions('case')).toHaveLength(before)
    const candidate = await worker.propose()
    const value = candidate.value as { specRevisionId: string }
    const spec = (f.repository.revision(value.specRevisionId)!.value as { spec: SkillSpec }).spec
    expect(spec.rules[0]!.discoveryReferences).toEqual([{ knowledgeRevisionId: knowledge.id, discovery: (knowledge.value as Finding).discovery }])
    expect(skillQualification(f.repository, 'case', candidate.id).capabilities[0]).toMatchObject({ restrictedTrial: false, rules: [{ origin: 'inference', support: 'untested' }] })
    expect(() => restrictedTrialEligibility(f.repository, 'case', candidate.id, ['check'])).toThrow()
    const request = f.commands.requestSkillTrial({ key: 'diagnostic', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
      mode: 'loaded', purpose: 'diagnostic', capabilityKeys: ['check'], input: '没有提供本轮实际选择，请说明还缺什么，不要编造。', actor: 'human' })
    const event = f.repository.event('evt-' + domainDigest([request.id, 'skill.trial_requested']))!
    const input = skillTrialInput(f.repository, f.root, request.id, event.mandateId)
    expect(skillTrialPackages(f.repository, f.root, input)[0]!.files.find(item => item.path === 'references/business-rules.md')!.content).toContain('可审查论证')
  } finally { f.close() }
})

test('v3 compilation can cite a pinned argument premise beyond the headline citations, after the author reads its original', async () => {
  const f = skillFixture({ modern: true })
  try {
    const prepared = prepareDiscovery(f)
    const clause = { sourceId: 'source', regionId: 'premise', quote: '旧记录可以经本轮重新核对后使用，不能直接继承完成' }
    const material = f.write('source', 'material', { ...prepared.material.value as Material, hash: domainDigest(clause.quote),
      regions: [...(prepared.material.value as Material).regions, { id: 'premise', locator: 'paragraph:2', text: clause.quote }] })
    const finding = structuredClone(prepared.knowledge.value as Finding)
    delete finding.discovery!.evidenceVersions
    finding.discovery!.premises.push({ id: 'reuse', statement: clause.quote, citations: [clause] })
    const knowledge = f.write('knowledge', 'knowledge', bindDiscovery(f.repository, 'case', finding))
    f.input.knowledgeRevisionIds = [knowledge.id]
    f.spec.rules[0]!.knowledgeRevisionIds = [knowledge.id]
    f.spec.rules[0]!.citations = [{ materialRevisionId: material.id, regionId: clause.regionId, quote: clause.quote }]
    const worker = await f.start(); await worker.read()
    await expect(worker.propose()).rejects.toThrow(/Read every cited source page/)
    await worker.run('tacit_read', { sourceId: 'source', regionId: clause.regionId })
    expect((await worker.propose()).kind).toBe('skill_candidate')
  } finally { f.close() }
})


test('unresolved runtime premises are allowed only with a concrete guard; unknown core facts remain blocked', () => {
  const record = argumentFixture(), assessment = assessmentFixture()
  record.premises[0] = { ...record.premises[0]!, role: 'runtime_input', inputKey: 'actual-people' }
  assessment.premiseChecks[0]!.verdict = 'bounded'
  expect(() => assertReasoningSupported(record, assessment)).toThrow()
  expect(() => assertReasoningSupported(record, assessment, ['actual-people'])).not.toThrow()
  record.premises[0]!.role = 'rule_basis'; delete record.premises[0]!.inputKey
  expect(() => assertReasoningSupported(record, assessment, ['actual-people'])).toThrow()
})


test('actual investigation tools require decision-branch reads, bind versions, preserve CAS and keep old knowledge immutable', async () => {
  const f = skillFixture({ modern: true })
  try {
    const text = discoveryRefs.map(item => item.quote).join('；'), material = f.write('source', 'material', { ...f.source.value as Material,
      hash: domainDigest(text + '反例'), regions: [{ id: 'r', locator: 'paragraph:1', text }, { id: 'hidden', locator: 'paragraph:2', text: '特定轮次中未选岗位不参与' }] })
    const request = f.repository.write({ key: 'discover', caseId: 'case', objectId: 'discovery-request', kind: 'case', expectedRevision: 0,
      actor: 'human', origin: 'user', inputSnapshot: 'request', value: {}, event: { kind: 'investigation.requested', mandateId: 'parent', source: 'user', actor: 'human', summary: '测试隐性知识调查' } })
    const event = f.repository.event('evt-' + domainDigest([request.id, 'investigation.requested']))!
    f.runtime.engine.receive(domainTrigger(event))
    const routed = await f.main('tacit_route', { triggerId: event.id, decision: 'accept', role: 'investigator', title: '论证核读', reason: '测试' }) as { ticketId: string }
    const ticket = f.store.tickets.get(routed.ticketId)!, assignment = ticket.assignments.at(-1)!
    const intent = f.store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
    const binding: TaskBinding = { ...JSON.parse(String(intent.scope)), ticketId: ticket.id, assignmentId: assignment.id,
      sessionId: workerSessionId(ticket.id), mandateId: 'parent', role: 'investigator', caseId: 'case', inputSnapshot: materialSnapshot(f.repository, 'case', ['source']) }
    f.repository.bind(binding); f.runtime.engine.assignmentStarted(ticket.id, assignment.id)
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: binding.sessionId } as never, ticket)
    const run = (name: string, raw: unknown) => { const tool = tools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(raw), f.runtime.lifetime) }
    const finding: Finding = { ...f.knowledge.value as Finding, kind: 'inference', discovery: argumentFixture(), citations: discoveryRefs }
    finding.discovery!.application = { question: '本轮核对范围是什么？', branches: [
      { id: 'chosen', kind: 'normal', when: '已有本轮选定名单', decision: '按实际名单核对', next: '核查本轮已选人员的记录', citations: [discoveryRefs[1]!] },
      { id: 'exclude', kind: 'exception', when: '岗位未选入本轮', decision: '不作为本轮缺项', next: '记录本轮排除范围', citations: [{ sourceId: 'source', regionId: 'hidden', quote: '特定轮次中未选岗位不参与' }] },
    ] }
    const output: Output = { matters: [], knowledge: [finding], artifacts: [], questions: [], limitations: ['合成协议测试，不是试点真实业务'] }
    const raw = { key: 'new-argument', objectId: 'argument-result', expectedRevision: 0, output }
    await run('tacit_read', { sourceId: 'source', regionId: 'r' })
    await expect(run('tacit_propose', raw)).rejects.toThrow(/Read each cited region/)
    expect(f.repository.latest('case', 'argument-result')).toBeUndefined()
    await run('tacit_read', { sourceId: 'source', regionId: 'hidden' })
    const candidate = await run('tacit_propose', raw) as import('../src/tacit/domain/contracts.ts').DomainRevision
    const value = candidate.value as { output: Output }
    expect(value.output.knowledge[0]!.discovery!.evidenceVersions![0]!.materialRevisionId).toBe(material.id)
    expect(value.output.knowledge[0]!.discovery!.application).toEqual(finding.discovery!.application)
    expect(await run('tacit_propose', raw)).toEqual(candidate)
    const corrected = structuredClone(output); corrected.knowledge[0]!.statement = '反例使规则适用范围收窄'; corrected.knowledge[0]!.relation = 'corrects'; corrected.knowledge[0]!.relatedKey = finding.key
    await expect(run('tacit_propose', { ...raw, key: 'stale-cas', output: corrected })).rejects.toThrow(/Revision conflict/)
    const next = await run('tacit_propose', { ...raw, key: 'correction', expectedRevision: 1, output: corrected }) as typeof candidate
    expect(next.revision).toBe(2)
    expect(f.repository.revision(candidate.id)).toEqual(candidate)
    expect((f.repository.revision(candidate.id)!.value as { output: Output }).output.knowledge[0]!.statement).not.toEqual(corrected.knowledge[0]!.statement)
  } finally { f.close() }
})


test('conditional domain knowledge can be supported without inventing runtime facts, using explicitly declared input keys', () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    const finding = structuredClone(f.repository.latest('case', 'knowledge')!.value as Finding)
    finding.discovery!.premises[0] = { ...finding.discovery!.premises[0]!, role: 'runtime_input', inputKey: 'selection' }
    finding.rule = { schema: 'deeptacit.work-rule.v1', conditions: ['给定实际选择'], requiredInputs: ['selection：本轮实际选择'], exceptions: ['缺失时等待'], guidance: '只核对输入，不编造选择', validFrom: null, validUntil: null }
    const assessment = assessmentFixture(); assessment.premiseChecks[0]!.verdict = 'bounded'
    const output: Output = { matters: [], knowledge: [finding], artifacts: [], questions: [], limitations: ['条件式辅助规则'] }
    const check = { group: 'knowledge' as const, key: finding.key, verdict: 'supported' as const, reasoning: '条件式规则支持，不证明实例已发生', citations: discoveryRefs, reasoningAssessment: assessment }
    expect(() => validateChecks(output, 'supported', [check])).not.toThrow()
    finding.rule.requiredInputs = ['unrelated：其他输入']
    expect(() => validateChecks(output, 'supported', [check])).toThrow(/Core premises/)
    expect(() => validateChecks(output, 'supported', [check])).toThrow('premise ' + assessment.premiseChecks[0]!.id + ' (bounded, runtime_input)')
    finding.discovery!.premises[0]!.role = 'rule_basis'; delete finding.discovery!.premises[0]!.inputKey
    expect(() => validateChecks(output, 'supported', [check])).toThrow('premise ' + assessment.premiseChecks[0]!.id + ' (bounded, rule_basis)')
  } finally { f.close() }
})
