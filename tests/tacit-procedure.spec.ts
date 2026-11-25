import { expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { SkillSpecSchema } from '../src/tacit/skills/contracts.ts'
import { ProcedureSchema, procedureDigest, procedureReviewTargets, procedureTraceChecks, procedureSuiteCoverage } from '../src/tacit/skills/procedure.ts'
import { buildCapabilityBundle } from '../src/tacit/skills/capabilities.ts'
import { compileSkill, skillArchive, validateBundle } from '../src/tacit/skills/compiler.ts'
import { compileSkillOutput } from '../src/tacit/skills/delivery.ts'
import { buildSkillChangeSet } from '../src/tacit/skills/change-set.ts'
import { readSkillProcedure, requestSkill } from '../src/tacit/skills/service.ts'
import { DomainRepository, canonical, domainDigest } from '../src/tacit/domain/repository.ts'
import { skillSection } from '../src/tacit/skills/view.ts'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { procedureSpec } from './fixtures/tacit/procedure.ts'
import type { DomainRevision } from '../src/tacit/domain/contracts.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { domainHttp } from '../src/tacit/domain/http.ts'
import { engineeringMethodCatalog, resolveEngineeringMethods, assertEngineeringMethodCitation } from '../src/tacit/skills/methods.ts'

test('engineering methods are pinned and portable, and cannot be changed inside a downloadable package', async () => {
  const f = skillFixture({ modern: true })
  try {
    const method = engineeringMethodCatalog()[0]!, ref = { contractId: method.id, digest: method.digest }
    const author = await f.start()
    const page = await author.run('tacit_skill_context', { view: 'methods', limit: 8000 }) as { text: string }
    expect(page.text).toContain(method.digest)
    expect(page.text).toContain('supplied_materials')
    expect(page.text).not.toMatch(/referenceAnswer|PRIVATE-REFERENCE/)
    expect(() => resolveEngineeringMethods([{ ...ref, digest: '0'.repeat(64) }])).toThrow(/digest mismatch/)
    expect(() => resolveEngineeringMethods([ref, ref])).toThrow(/Duplicate/)
    expect(() => assertEngineeringMethodCitation([], { ...ref, clauseId: method.clauses[0].id, quote: method.clauses[0].text })).toThrow(/pinned method/)
    expect(() => assertEngineeringMethodCitation([ref], { ...ref, clauseId: method.clauses[0].id, quote: '已获业务专家批准' })).toThrow(/pinned method/)
    f.spec.procedure!.engineeringMethods = [ref]
    const bundle = compileSkill(buildCapabilityBundle(f.spec, 'skill_' + '1'.repeat(32), 'method-spec'), domainDigest('method-input'))
    validateBundle(bundle)
    const provenance = bundle.files.find(file => file.path === 'provenance/procedure-refs.json')!
    expect(JSON.parse(provenance.content).engineeringMethods[0]).toMatchObject({ businessEvidence: false, expertConfirmation: false })
    const tampered = structuredClone(bundle)
    const file = tampered.files.find(file => file.path === provenance.path)!, value = JSON.parse(file.content)
    value.engineeringMethods[0].clauses[0].text = '业务已自动批准'
    file.content = canonical(value)
    tampered.manifest.contentDigest = domainDigest(tampered.files)
    tampered.manifest.files = tampered.files.map(item => ({ path: item.path, digest: domainDigest(item.content), bytes: Buffer.byteLength(item.content) }))
    expect(() => validateBundle(tampered)).toThrow(/Engineering method contracts/)
    const draft = await author.run('tacit_skill_draft_save', { key: 'methods', expectedRevision: 0, part: { section: 'engineering-methods', value: [ref] } })
    expect(draft).toMatchObject({ revision: 1 })
  } finally { f.close() }
})

test('native tool names can be declared and referenced without relaxing artifact keys or granting access', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = structuredClone(f.spec)
    spec.toolDependencies = [{ name: 'tacit_read', reason: '需要原文读取能力', required: true }]
    // A tool condition cannot substitute a user-provided availability assertion.
    spec.procedure!.flows[0]!.conditions.push({ id: 'readable', kind: 'tool_available',
      toolName: 'tacit_read', inputKeys: [], description: '宿主是否实际提供读取工具', ruleIds: ['check-condition'] })
    // Use the existing decision so the graph still has complete path coverage.
    spec.procedure!.flows[0]!.conditions.shift()
    const decision = spec.procedure!.flows[0]!.nodes.find(node => node.kind === 'decision')!
    if (decision.kind === 'decision') decision.conditionId = 'readable'
    // The wait node still consumes the declared business input.
    const parsed = SkillSpecSchema.parse(spec)
    const bundle = compileSkill(buildCapabilityBundle(parsed, 'skill_' + '1'.repeat(32), 'tool-spec'), domainDigest('tool-input'))
    validateBundle(bundle)
    expect(bundle.files.find(file => file.path === 'SKILL.md')!.content).toContain('tacit_read')
    expect(JSON.parse(bundle.files.find(file => file.path === 'procedure/procedure.json')!.content).flows[0].conditions[0].toolName).toBe('tacit_read')
    spec.toolDependencies = []
    expect(SkillSpecSchema.safeParse(spec).success).toBe(false)
    spec.toolDependencies = [{ name: '../tacit_read', reason: '无效工具标识', required: true }]
    expect(SkillSpecSchema.safeParse(spec).success).toBe(false)
    spec.toolDependencies = [{ name: 'tacit_read', reason: '需要原文读取能力', required: true }]
    spec.inputs[0]!.key = 'business_input'
    expect(SkillSpecSchema.safeParse(spec).success).toBe(false)
  } finally { f.close() }
})

test('pilot requests reject unstructured knowledge before authorization, events or source Effects are created', () => {
  const f = skillFixture({ modern: true })
  try {
    const revisions = f.repository.revisions('case').length
    const tables = ['tacit_mandate', 'tacit_domain_event', 'test_source_effect', 'tacit_tool_receipt']
    const counts = () => tables.map(table => Number(f.store.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()!.n))
    const before = counts()
    expect(() => requestSkill(f.repository, { ...f.input, outputMode: 'pack', pilot: 'ic-acceptance.v1' }))
      .toThrow('Pilot Skill knowledge requires structured rules grounded in work context')
    expect(f.repository.revisions('case')).toHaveLength(revisions)
    expect(counts()).toEqual(before)
    expect(f.repository.latest('case', 'skill-request-' + f.input.name)).toBeUndefined()
    expect(requestSkill(f.repository, f.input).value).toMatchObject({ compiler: 'deeptacit.skill-compiler.v3' })
  } finally { f.close() }
})

test('four compiled layers share a pinned procedure and evidence version, deterministically and without private evaluation answers', () => {
  const f = skillFixture({ modern: true })
  try {
    const capability = buildCapabilityBundle(f.spec, 'skill_' + '1'.repeat(32), 'exact-spec-revision')
    const bundle = compileSkill(capability, domainDigest('input'))
    expect(bundle.manifest.schema).toBe('deeptacit.skill-package.v3')
    validateBundle(bundle)
    const resource = (path: string) => JSON.parse(bundle.files.find(file => file.path === path)!.content)
    const digest = procedureDigest(f.spec.procedure!)
    expect(resource('BUILD_INFO.json')).toMatchObject({ procedureDigest: digest, sourceSpecRevisionId: 'exact-spec-revision', compiler: 'deeptacit.skill-compiler.v3' })
    expect(resource('provenance/procedure-refs.json')).toMatchObject({ procedureDigest: digest, expertConfirmation: false })
    const targets = resource('provenance/procedure-refs.json').targets
    expect(targets).toHaveLength(procedureReviewTargets(f.spec.procedure!).length)
    expect(targets.every((target: any) => target.sources.some((source: any) => source.knowledgeRevisionIds.includes(f.knowledge.id)
      && source.citations.some((citation: any) => citation.materialRevisionId === f.source.id && citation.regionId === 'r')))).toBe(true)
    const requirements = resource('evaluation/behavior-requirements.json')
    expect(requirements.paths).toHaveLength(3)
    expect(JSON.stringify(requirements)).not.toMatch(/referenceAnswer|criteria|PRIVATE-REFERENCE/)
    expect(bundle.files.find(file => file.path === 'SKILL.md')!.content).toContain('条件未知不得当作 false')
    expect(skillArchive(compileSkill(capability, domainDigest('input')))).toEqual(skillArchive(bundle))
    const directory = mkdtempSync(join(tmpdir(), 'procedure-archive-'))
    try {
      const archive = join(directory, 'skill.tar.gz'); writeFileSync(archive, skillArchive(bundle))
      const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
      expect(entries).toHaveLength(13)
      expect(entries).toContain(f.spec.name + '/procedure/procedure.json')
    } finally { rmSync(directory, { recursive: true, force: true }) }
    const tampered = structuredClone(bundle)
    tampered.files.find(file => file.path === 'evaluation/behavior-requirements.json')!.content = canonical({ ...requirements, paths: [] })
    tampered.manifest.contentDigest = domainDigest(tampered.files)
    tampered.manifest.files = tampered.files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) }))
    expect(() => validateBundle(tampered)).toThrow(/must agree/)
  } finally { f.close() }
})

test.each(['missing-unknown', 'dangling-edge', 'unreachable-node', 'cycle', 'discontinuous-path', 'uncovered-edge', 'wrong-terminal', 'unused-condition', 'false-completion', 'foreign-rule', 'foreign-input', 'foreign-output', 'unknown-tool', 'noncritical-wait'])(
  'procedure contract rejects %s before any artifact is written', invalid => {
    const f = skillFixture({ modern: true })
    try {
      const spec = structuredClone(f.spec), flow = spec.procedure!.flows[0]!
      if (invalid === 'missing-unknown') flow.edges = flow.edges.filter(edge => edge.on !== 'unknown')
      if (invalid === 'dangling-edge') flow.edges[0]!.to = 'foreign-node'
      if (invalid === 'unreachable-node') flow.nodes.push({ ...flow.nodes.find(node => node.kind === 'escalate')!, id: 'orphan' })
      if (invalid === 'cycle') flow.edges[0]!.to = 'choose'
      if (invalid === 'discontinuous-path') flow.paths[0]!.edgeIds = ['yes', 'no']
      if (invalid === 'uncovered-edge') flow.paths = flow.paths.filter(path => path.id !== 'missing')
      if (invalid === 'wrong-terminal') flow.paths[0]!.expectedDecision = 'needs_input'
      if (invalid === 'unused-condition') flow.conditions.push({ ...flow.conditions[0]!, id: 'unused' })
      if (invalid === 'false-completion') (flow.nodes.find(node => node.kind === 'finish')! as { completionIds: string[] }).completionIds = ['absent']
      if (invalid === 'foreign-rule') flow.edges[0]!.ruleIds = ['other-rule']
      if (invalid === 'foreign-input') flow.conditions[0]!.inputKeys = ['other-input']
      if (invalid === 'foreign-output') flow.completionCriteria[0]!.outputKeys = ['other-output']
      if (invalid === 'unknown-tool') Object.assign(flow.conditions[0]!, { kind: 'tool_available', inputKeys: [], toolName: 'ungranted-system' })
      if (invalid === 'noncritical-wait') flow.paths.find(path => path.id === 'missing')!.critical = false
      expect(SkillSpecSchema.safeParse(spec).success).toBe(false)
    } finally { f.close() }
  })

test('new public requests reject unstructured legacy proposals and expose a read-only four-layer view after valid compilation', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read()
    const before = f.repository.revisions('case').length, { procedure, ...withoutProcedure } = f.spec
    await expect(author.propose({ spec: { ...withoutProcedure, schema: 'deeptacit.skill-spec.v1' } })).rejects.toThrow(/New Skill requests require/)
    expect(f.repository.revisions('case')).toHaveLength(before)
    const candidate = await author.propose()
    const view = readSkillProcedure(f.repository, f.root, 'case', candidate.id)
    expect(view).toMatchObject({ status: 'draft', needsRevalidation: false, procedure: { schema: 'deeptacit.operating-procedure.v1' } })
    expect(() => readSkillProcedure(f.repository, f.root, 'other-case', candidate.id)).toThrow(/belong/)
    expect(f.repository.revisions('case')).toHaveLength(before + 4)
    expect(skillSection(f.repository, 'case', 'csrf')).toContain('查看规程、证据版本与路径要求')
  } finally { f.close() }
})

test('incremental procedure fragments survive reopen and CAS while final assembly validates the whole graph', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(), { procedure, inputs, outputs, rules, steps, questions, ...header } = f.spec
    let revision = 0
    const save = async (part: unknown) => {
      const result = await author.run('tacit_skill_draft_save', { key: 'part-' + revision, expectedRevision: revision, part }) as { revision: number }
      revision = result.revision
    }
    await save({ section: 'header', value: header })
    for (const [section, values] of Object.entries({ inputs, outputs, rules, steps, questions })) for (const value of values) await save({ section, value })
    const flow = procedure!.flows[0]!
    await save({ section: 'procedure-flow', value: { id: flow.id, entryNodeId: flow.entryNodeId } })
    await expect(author.run('tacit_skill_draft_commit', { key: 'incomplete', expectedDraftRevision: revision, expectedRevision: 0 })).rejects.toThrow()
    for (const [section, values] of [['procedure-condition', flow.conditions], ['procedure-node', flow.nodes], ['procedure-edge', flow.edges],
      ['procedure-completion', flow.completionCriteria], ['procedure-path', flow.paths]] as const)
      for (const value of values) await save({ section, flowId: flow.id, value })
    const reopened = new DomainRepository(f.store, { enqueue() {} } as never)
    expect(reopened.revisions('case').filter(item => item.kind === 'skill_draft').at(-1)?.revision).toBe(revision)
    expect(await author.run('tacit_skill_draft', { section: 'procedure-node', flowId: flow.id, entryId: 'ask' })).toMatchObject({ value: { kind: 'wait', resumeWhen: '收到缺失的合成条件' } })
    await author.read()
    const candidate = await author.run('tacit_skill_draft_commit', { key: 'commit', expectedDraftRevision: revision, expectedRevision: 0 }) as DomainRevision
    expect(readSkillProcedure(reopened, f.root, 'case', candidate.id)).toMatchObject({ status: 'draft', procedure })
  } finally { f.close() }
})

test('procedure HTTP view keeps Harness admission, case boundaries and read-only history without writes or model calls', async () => {
  const f = skillFixture({ modern: true }), routes: WebRoute[] = []
  let rejection: 401 | 403 | undefined
  const ctx = { connection: { admit: () => rejection ? { rejection } : { peer: { id: 'test-peer' } } },
    webServer: { port: 4500, protocol: 'http:', register: (route: WebRoute) => { routes.push(route); return () => {} } } } as unknown as Context
  const release = domainHttp(ctx, f.runtime, f.repository, f.commands, f.ledger, () => false,
    { principalId: 'viewer', principalLabel: '测试只读用户', roles: ['viewer'] })
  const get = async (url: string, host = '127.0.0.1:4500') => {
    let status = 200, body = ''
    const response = { setHeader() {}, writeHead(value: number) { status = value }, end(value = '') { body = value } } as unknown as ServerResponse
    await routes[0]!.handler({ url, method: 'GET', headers: { host } } as IncomingMessage, response)
    return { status, body }
  }
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const url = '/tacit/api/skills/procedure?case=case&candidate=' + candidate.id, count = f.repository.revisions('case').length
    rejection = 401; expect((await get(url)).status).toBe(401)
    rejection = 403; expect((await get(url)).status).toBe(403)
    rejection = undefined; expect((await get(url, 'foreign.invalid')).status).toBe(403)
    expect((await get(url.replace('case=case', 'case=other-case'))).status).toBe(400)
    f.store.db.prepare("INSERT OR REPLACE INTO tacit_domain_meta VALUES('read_only','1')").run()
    const response = await get(url)
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({ candidateRevisionId: candidate.id, status: 'draft', procedure: { schema: 'deeptacit.operating-procedure.v1' } })
    expect(f.repository.revisions('case')).toHaveLength(count)
    expect(f.ledger.calls('case')).toHaveLength(0)
  } finally { release(); f.close() }
})

test('pack extraction retains only each capability flow and its evidence closure; procedure-only changes request review and reevaluation', () => {
  const f = skillFixture({ modern: true })
  try {
    const spec = procedureSpec({ ...f.spec, steps: [f.spec.steps[0]!, { ...f.spec.steps[0]!, id: 'another-capability' }] })
    const bundle = buildCapabilityBundle(spec, 'skill_' + '2'.repeat(32), 'rev-before'), output = compileSkillOutput(bundle, domainDigest('pack'), 'pack')
    expect(output.standalones).toHaveLength(2)
    for (const standalone of output.standalones) {
      validateBundle(standalone)
      expect(JSON.parse(standalone.files.find(file => file.path === 'procedure/procedure.json')!.content).flows).toHaveLength(1)
    }
    const changed = structuredClone(spec); changed.procedure!.flows[1]!.conditions[0]!.description += '，另核对输入版本'
    const next = buildCapabilityBundle(changed, bundle.lineageId, 'rev-after'), changes = buildSkillChangeSet(bundle, next, 'rev-before', 'rev-after')
    expect(next.capabilities.map(capability => capability.capabilityId)).toEqual(bundle.capabilities.map(capability => capability.capabilityId))
    expect(changes.items.filter(item => item.targetType === 'procedure')).toEqual([expect.objectContaining({ targetId: 'another-capability', actions: ['recheck', 'reevaluate', 'recompile', 'human_review'] })])
    expect(buildSkillChangeSet(next, next, 'rev-after', 'rev-after').items).toEqual([])
    const withMethod = structuredClone(spec), method = engineeringMethodCatalog()[0]!
    withMethod.procedure!.engineeringMethods = [{ contractId: method.id, digest: method.digest }]
    const methodBundle = buildCapabilityBundle(withMethod, bundle.lineageId, 'rev-method')
    const methodChanges = buildSkillChangeSet(bundle, methodBundle, 'rev-before', 'rev-method')
    expect(methodChanges.items.filter(item => item.targetType === 'procedure').map(item => item.targetId).sort())
      .toEqual(spec.procedure!.flows.map(flow => flow.id).sort())
    expect(methodChanges.requiredActions).toEqual(['recheck', 'reevaluate', 'recompile', 'human_review'])
    expect(methodChanges.items.filter(item => item.targetType === 'procedure').every(item => item.beforeDigest !== item.afterDigest)).toBe(true)
    expect(buildSkillChangeSet(methodBundle, methodBundle, 'rev-method', 'rev-method').items).toEqual([])
    expect(buildSkillChangeSet(methodBundle, bundle, 'rev-method', 'rev-before').requiredActions)
      .toEqual(['recheck', 'reevaluate', 'recompile', 'human_review'])
  } finally { f.close() }
})

test('path reports enforce version, condition observations and completion fields without treating assertions as business proof', () => {
  const f = skillFixture({ modern: true })
  try {
    const procedure = f.spec.procedure!, digest = procedureDigest(procedure)
    const response = { decision: 'satisfied', questions: [], resultFields: [{ key: 'result', value: '合成输入符合条件' }],
      procedureTrace: { procedureDigest: digest, flowId: 'check', pathId: 'supported', edgeIds: ['yes'], completionIds: ['reported'],
        observations: [{ conditionId: 'condition', outcome: 'true', basis: '用户提供的合成输入' }] } }
    expect(Object.values(procedureTraceChecks(procedure, response)).every(Boolean)).toBe(true)
    expect(procedureTraceChecks(procedure, { ...response, resultFields: [] }).procedureCompletion).toBe(false)
    expect(procedureTraceChecks(procedure, { ...response, procedureTrace: { ...response.procedureTrace, procedureDigest: '0'.repeat(64) } }).procedureVersion).toBe(false)
    expect(procedureTraceChecks(procedure, { ...response, procedureTrace: { ...response.procedureTrace, observations: [] } }).procedureObservations).toBe(false)
    expect(Object.values(procedureTraceChecks(procedure)).every(Boolean)).toBe(false)
    const cases = procedure.flows[0]!.paths.map(path => ({ capabilityKey: 'check', procedurePathId: path.id, critical: true, expectedDecision: path.expectedDecision }))
    expect(procedureSuiteCoverage(procedure, cases).complete).toBe(true)
    expect(procedureSuiteCoverage(procedure, cases.slice(1)).complete).toBe(false)
    expect(procedureSuiteCoverage(procedure, cases.map(item => ({ ...item, capabilityKey: 'foreign' }))).complete).toBe(false)
  } finally { f.close() }
})

test('task preparation is a new pinned engineering method; legacy comparison method remains unchanged', async () => {
  const { engineeringMethodCatalog, assertEngineeringMethodCitation } = await import('../src/tacit/skills/methods.ts')
  const catalog = engineeringMethodCatalog()
  const original = catalog.find(item => item.id === 'advisory-evidence-comparison.v1')!
  expect(original.clauses).toHaveLength(7)
  const preparation = catalog.find(item => item.id === 'advisory-task-preparation.v1')!
  expect(preparation).toMatchObject({ businessEvidence: false, expertConfirmation: false })
  const ref = { contractId: preparation.id, digest: preparation.digest }
  expect(() => assertEngineeringMethodCitation([ref], { ...ref, clauseId: 'minimum-inputs', quote: '实际参验名单、批次、轮次等动态事实在进入相关判断路径时核对' })).not.toThrow()
  expect(() => assertEngineeringMethodCitation([ref], { ...ref, clauseId: 'preparation-completion', quote: '正式验收已通过' })).toThrow()
  expect(preparation.clauses.find(item => item.id === 'instance-transition')!.text).toContain('不得删除等待检查')
})

test('autonomous gap handling is pinned separately from business evidence and preserves legacy method versions', () => {
  const method = engineeringMethodCatalog().find(item => item.id === 'advisory-gap-resolution.v1')!
  expect(method).toMatchObject({ businessEvidence: false, expertConfirmation: false })
  const ref = { contractId: method.id, digest: method.digest }
  expect(() => assertEngineeringMethodCitation([ref], { ...ref, clauseId: 'simulation', quote: '不将假设标成已证事实' })).not.toThrow()
  expect(() => assertEngineeringMethodCitation([ref], { ...ref, clauseId: 'simulation', quote: '已证明真实审批完成' })).toThrow()
  expect(method.clauses.find(item => item.id === 'real-evidence-update')!.text).toContain('只对受影响知识和Skill创建新修订并独立核验')
})
