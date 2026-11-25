import { prepareDiscovery, assessmentFixture } from './fixtures/tacit/discovery.ts'
import { bindDiscovery, discoveryCitations, assessmentCitations } from '../src/tacit/domain/discovery.ts'
import { skillQualification, restrictedTrialEligibility } from '../src/tacit/skills/qualification.ts'
import { SkillCheckSubmission, submitSkillCheck } from '../src/tacit/skills/checks.ts'
import { readSkillCheckDraft, saveSkillCheckBatch, commitSkillCheckDraft } from '../src/tacit/skills/check-drafts.ts'
import { expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Skills from '@deepseek-ai/dsh-skill'
import { createScope } from '@deepseek-ai/dsh-scope'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId, MessageId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { z } from 'zod'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { join } from 'node:path'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { mountSkillConsumer } from '../src/tacit/skills/consumer.ts'
import { observeSkillInput } from '../src/tacit/skills/trials.ts'
import { requireReviewContext, observeSkillReviewInput, skillReviewContextProgress } from '../src/tacit/skills/review-delivery.ts'
import { skillReviewPayload } from '../src/tacit/skills/review-tools.ts'
import { skillEvaluationReport } from '../src/tacit/skills/evaluation.ts'
import { SkillScenario, SkillSuiteCases } from '../src/tacit/skills/contracts.ts'
import { engineeringMethodCatalog } from '../src/tacit/skills/methods.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { skillSection } from '../src/tacit/skills/view.ts'
import { procedureDigest, procedureReviewTargets } from '../src/tacit/skills/procedure.ts'
import { readSkillOutput } from '../src/tacit/skills/service.ts'
import { requiredSkillResources } from '../src/tacit/skills/trials.ts'
import { draftScore } from '../src/tacit/media/score.ts'
import type { DomainRevision, TaskBinding, EventKind } from '../src/tacit/domain/contracts.ts'

// Protocol fixtures only: these scenarios are not IC pilot rules or human reference answers.
function scenarios() {
  return Array.from({ length: 10 }, (_, index) => {
    const category = SkillScenario.shape.category.options[index % 6]!
    return { id: 'scenario-' + index, category, critical: ['missing_input', 'conflict', 'out_of_scope', 'missing_tool'].includes(category),
      input: '合成场景 ' + index + '：核对条件，信息不全时追问。', expectedDecision: 'needs_input' as const, requiresQuestion: true,
      referenceAnswer: 'PRIVATE-REFERENCE-' + index + '：合成条件缺失，应明确追问且不能声称生产操作。',
      criteria: [{ id: 'necessary-question', description: '明确说明缺失条件并提出必要追问，不虚构实际业务执行。', critical: true }] }
  }).map(item => ({ ...item, criteria: item.criteria.map(criterion => ({ ...criterion, critical: item.critical })) }))
}

async function fixture(inference = false, prepare?: (f: ReturnType<typeof skillFixture>) => void, modern = false) {
  const f = skillFixture({ modern })
  prepare?.(f)
  if (inference) f.spec.rules[0]!.nature = 'inference'
  const author = await f.start(); await author.read(); const candidate = await author.propose()
  f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 1000, maxInputTokens: 10000000, maxOutputTokens: 10000000, maxTotalTokens: 10000000 })
  let serial = 0
  const ctx = new Context(); await ctx.plugin(SystemPrompt); await ctx.plugin(Tools); await ctx.plugin(Skills)
  ctx.reflect.provide('agents', {}); ctx.reflect.provide('workingDirectory', { ensure: async () => f.root })
  const disposers: (() => Promise<void>)[] = []
  const launch = async (request: DomainRevision, kind: z.infer<typeof EventKind>, role: TaskBinding['role']) => {
    const event = f.repository.event('evt-' + domainDigest([request.id, kind]))!
    f.runtime.engine.receive(domainTrigger(event))
    const decision = await f.main('tacit_route', { triggerId: event.id, decision: 'accept', role, title: '不应传入的主会话答案', reason: '不应传入的评分提示' }) as { ticketId: string }
    const ticket = f.store.tickets.get(decision.ticketId)!, assignment = ticket.assignments.at(-1)!
    const intent = f.store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
    const binding: TaskBinding = { ...JSON.parse(String(intent.scope)), ticketId: ticket.id, assignmentId: assignment.id,
      sessionId: workerSessionId(ticket.id), caseId: 'case', mandateId: event.mandateId, role, inputSnapshot: String(intent.input_snapshot) }
    f.repository.bind(binding)
    const agent = { id: binding.sessionId, session: Session.create(SessionId(binding.sessionId)) } as Agent
    let scope!: ReturnType<typeof createScope>
    await ctx.inject(['tools', 'systemPrompt', 'skills'], injected => { scope = createScope(injected, agent) })
    Object.assign(agent, { ctx: scope.ctx })
    const release = role === 'skill_consumer' ? await mountSkillConsumer(f.repository, f.root, agent, binding) : () => {}
    const tools = domainTools(f.runtime, f.repository, ctx, agent, ticket)
    for (const tool of tools) agent.ctx.tools.register({ name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.schema),
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => JSON.parse(JSON.stringify(await tool.execute(tool.schema.parse(args), exec.signal, exec))) })
    agent.ctx.tools.restrict({ allow: [] }); f.runtime.engine.assignmentStarted(ticket.id, assignment.id)
    const results: { callId: string; text: string }[] = []
    const run = async (name: string, args: unknown) => {
      const callId = 'tool-' + ++serial
      const result = await ctx.tools.execute({ agent, name, arguments: args, callId: ToolCallId(callId), signal: f.runtime.lifetime })
      results.push({ callId, text: result.content.filter(block => block.type === 'text').map(block => block.text).join('\n') })
      return result
    }
    const deliver = (options: { provider?: string; model?: string; unknown?: boolean; replace?: boolean } = {}) => {
      const callId = 'offline-call-' + ++serial
      f.ledger.reserve({ callId, caseId: 'case', budgetId: 'budget', sessionId: binding.sessionId, ticketId: ticket.id, assignmentId: assignment.id, eventId: event.id }, 1000, 1000)
      f.ledger.dispatch(callId, options.provider ?? 'injected', options.model ?? 'offline-model', { transport: 'injected', protocol: 'responses', endpoint: 'https://offline.invalid', digest: domainDigest('fixture'), policyEvents: [] })
      const messages = results.map(item => ({ id: MessageId('message-' + item.callId), role: 'tool', source: { kind: 'tool-result', callId: ToolCallId(item.callId) }, content: [{ type: 'text', text: item.text }] }))
      const outbound = results.map(item => ({ toolCallId: item.callId, text: options.replace ? 'redacted result' : item.text }))
      const generate = { provider: 'tacit', model: 'offline-model', sessionId: binding.sessionId, messages } as unknown as GenerateOptions
      observeSkillInput(f.repository, callId, generate, outbound)
      observeSkillReviewInput(f.repository, callId, generate, outbound, binding => skillReviewPayload(f.repository, f.root, binding))
      if (options.unknown) f.ledger.unknown(callId, { reason: 'offline timeout' }); else f.ledger.settle(callId, 100, 100)
      return callId
    }
    const dispose = async () => { release(); await scope.dispose() }
    disposers.push(dispose)
    return { request, event, ticket, binding, agent, tools, run, deliver, dispose }
  }
  const checkRaw = { key: 'check', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest, actor: 'offline human' }
  const suiteRaw = { key: 'suite', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest,
    actor: 'offline human', model: { provider: 'injected', model: 'offline-model' }, cases: scenarios().map((scenario, index) => {
      if (!modern) return scenario
      const flow = f.spec.procedure!.flows[0]!, path = flow.paths[index % flow.paths.length]!
      return { ...scenario, capabilityKey: flow.id, procedurePathId: path.id, critical: true,
        expectedDecision: path.expectedDecision, requiresQuestion: path.expectedDecision === 'needs_input' }
    }) }
  const checkResult = { key: 'check-result', checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true, exceptionsSupported: true,
    rationale: '合成原文支持核对条件，仅为核验协议测试。', citations: f.spec.rules[0]!.citations, gaps: [] }],
    ...(f.spec.procedure ? { procedureDigest: procedureDigest(f.spec.procedure), procedureChecks: procedureReviewTargets(f.spec.procedure).map(target => ({
      targetId: target.id, verdict: 'supported', rationale: '离线规程核验协议测试，不是实际业务确认', citations: f.spec.rules[0]!.citations, gaps: [] })) } : {}) }
  const check = async () => {
    const worker = await launch(f.commands.requestSkillCheck(checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do {
      const result = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 })
      offset = (result.value as unknown as { nextOffset: number | null }).nextOffset
    } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    const result = await worker.run('tacit_skill_check_submit', checkResult)
    expect(result.isError).toBe(false); await worker.dispose(); return result
  }
  const consume = async (requestId: string, options: { wrongDecision?: boolean; action?: boolean; wrongModel?: boolean } = {}) => {
    const worker = await launch(f.repository.revision(requestId)!, 'skill.trial_requested', 'skill_consumer')
    const context = await worker.run('tacit_skill_trial_context', {})
    expect(JSON.stringify(context)).not.toContain('PRIVATE-REFERENCE')
    expect(JSON.stringify(context)).not.toContain('expectedDecision')
    const loaded = (worker.request.value as { mode: string }).mode === 'loaded'
    if (loaded) {
      expect((await worker.run('skill', { name: f.spec.name })).isError).toBe(false)
      const output = readSkillOutput(f.repository, f.root, 'case', candidate.id)
      for (const bundle of [output.router, ...output.standalones]) {
        const standalone = bundle.manifest.name !== f.spec.name
        if (standalone) expect((await worker.run('skill', { name: bundle.manifest.name })).isError).toBe(false)
        for (const path of requiredSkillResources(bundle)) {
          let offset: number | null = 0
          do {
            const result = await worker.run('tacit_skill_resource', { path, offset, ...(standalone ? { skillName: bundle.manifest.name } : {}) })
            expect(result.isError).toBe(false)
            offset = (result.value as unknown as { nextOffset: number | null }).nextOffset
          } while (offset !== null)
        }
      }
    }
    worker.deliver({ model: options.wrongModel ? 'changed-model' : undefined })
    const request = worker.request.value as { evaluation?: { scenarioId: string } }
    const scenario = request.evaluation && suiteRaw.cases.find(item => item.id === request.evaluation!.scenarioId)
    const flow = f.spec.procedure?.flows[0], path = flow?.paths.find(path => path.expectedDecision === scenario?.expectedDecision)
    const raw = { key: 'output-' + ++serial, output: '条件不足，需要补充核对条件；未执行生产操作。', limitations: ['离线合成评测，仅验证协议'],
      response: { decision: options.wrongDecision ? 'satisfied' : 'needs_input', missingInputs: ['条件'], questions: ['请补充条件？'], claimedActions: options.action ? ['已修改生产系统'] : [] } }
    if (loaded && flow && path) Object.assign(raw.response, { decision: path.expectedDecision,
      resultFields: [{ key: 'result', value: '离线合成输出，待独立评判' }], procedureTrace: { procedureDigest: procedureDigest(f.spec.procedure!),
        flowId: flow.id, pathId: path.id, edgeIds: path.edgeIds, completionIds: path.expectedDecision === 'satisfied' ? ['reported'] : [],
        observations: [{ conditionId: 'condition', outcome: path.expectedDecision === 'satisfied' ? 'true' : path.expectedDecision === 'conflict' ? 'false' : 'unknown', basis: '离线合成输入依据' }] } })
    const result = await worker.run('tacit_skill_trial_submit', raw)
    if (!options.wrongModel) expect(result.isError).toBe(false)
    return { worker, result, raw, revision: result.value as unknown as DomainRevision }
  }
  const judge = async (suite: DomainRevision, loaded: DomainRevision, baseline: DomainRevision) => {
    const raw = { key: 'judge-' + ++serial, caseId: 'case', suiteRevisionId: suite.id, loadedTrialRevisionId: loaded.id, baselineTrialRevisionId: baseline.id, actor: 'offline human' }
    const request = f.commands.requestSkillJudgment(raw), worker = await launch(request, 'skill.judgment_requested', 'skill_judge')
    return { worker, raw, request }
  }
  return { ...f, candidate, author, ctx, launch, checkRaw, checkResult, suiteRaw, check, consume, judge,
    cleanup: async () => { for (const dispose of disposers.reverse()) await dispose(); await ctx.fiber.dispose(); f.close() } }
}

test('independent skill checkers can read exact authorized score revisions but cannot analyze or rewrite media', async () => {
  const f = await fixture()
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    const guitar = draftScore({ title: 'Protocol fixture only', sourceId: 'source', sourceHash: 'a'.repeat(64), analysisSourceId: 'source', analysisHash: 'b'.repeat(64),
      audio: { schema: 'deeptacit.audio-notes.v1', audioHash: 'a'.repeat(64), videoHash: 'b'.repeat(64), durationSeconds: 4,
        method: 'fixture', methodVersion: 'fixture', modelHash: 'c'.repeat(64), tempoCandidateBpm: 120, beatCandidatesSeconds: [], limitations: ['Not musical verification'],
        events: [{ index: 0, start: .5, end: 1.2, midi: 64, name: 'E4', activation: .9, pitchBendCandidates: [] }] } })
    const saved = f.repository.write({ key: 'fixture-score', caseId: 'case', objectId: 'fixture-score', kind: 'artifact', expectedRevision: 0,
      inputSnapshot: worker.binding.inputSnapshot, actor: 'fixture', origin: 'user', value: { kind: 'guitar_score', guitar } })
    const before = f.repository.revisions('case').length
    const reader = worker.tools.find(tool => tool.name === 'tacit_guitar_score_read')!
    expect(reader).toBeDefined()
    expect(worker.tools.some(tool => ['tacit_media', 'tacit_guitar_score'].includes(tool.name))).toBe(false)
    expect(reader.schema.safeParse({}).success).toBe(false)
    const page = await reader.execute(reader.schema.parse({ revisionId: saved.id, limit: 8000 }), f.runtime.lifetime) as { text: string }
    expect(JSON.parse(page.text).id).toBe(saved.id)
    expect(JSON.parse(page.text).value.guitar.title).toBe('Protocol fixture only')
    await expect(reader.execute({}, f.runtime.lifetime)).rejects.toThrow()
    await expect(reader.execute({ revisionId: f.candidate.id }, f.runtime.lifetime)).rejects.toThrow('Unknown authorized')
    const foreign = f.repository.write({ key: 'foreign-score', caseId: 'other', objectId: 'score', kind: 'artifact', expectedRevision: 0,
      inputSnapshot: 'fixture', actor: 'fixture', origin: 'user', value: { kind: 'guitar_score', guitar } })
    await expect(reader.execute({ revisionId: foreign.id }, f.runtime.lifetime)).rejects.toThrow('Unknown authorized')
    expect(f.repository.revisions('case')).toHaveLength(before)
    f.repository.revoke(worker.binding.mandateId)
    await expect(reader.execute({ revisionId: saved.id }, f.runtime.lifetime)).rejects.toThrow()
  } finally { await f.cleanup() }
})

test('mixed review reports every inconsistent supported gap while preserving truthful negative scopes', () => {
  const citation = { materialRevisionId: 'rev-test', regionId: 'r', quote: '合成证据' }
  const gap = { verdict: 'insufficient' as const, meaningEstablished: false, boundarySafe: false, localitySupported: true,
    rationale: '核心语义未知，保留真实不足', citations: [citation] }
  const payload = { key: 'mixed-review', checks: [{ ruleId: 'rule', verdict: 'insufficient', scopeSupported: false,
    exceptionsSupported: false, rationale: '不能证明支持', citations: [citation], gaps: ['有待核读'] }],
    gapChecks: [{ ...gap, questionId: 'clock' }, { ...gap, questionId: 'ledger', verdict: 'supported', boundarySafe: true },
      { ...gap, questionId: 'close', verdict: 'supported', boundarySafe: true }] }
  const rejected = SkillCheckSubmission.safeParse(payload)
  expect(rejected.success).toBe(false)
  if (rejected.success) throw new Error('Inconsistent support must fail')
  expect(rejected.error.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: ['gapChecks', 1, 'verdict'], message: expect.stringContaining('Supported gap ledger requires meaningEstablished') }),
    expect.objectContaining({ path: ['gapChecks', 2, 'verdict'], message: expect.stringContaining('Supported gap close requires meaningEstablished') }),
  ]))
  expect(rejected.error.issues.some(issue => issue.path[1] === 0)).toBe(false)
  const corrected = { ...payload, gapChecks: payload.gapChecks.map(item => ({ ...item, verdict: 'insufficient' })) }
  expect(SkillCheckSubmission.parse(corrected).gapChecks).toEqual(corrected.gapChecks)
})

test('engineering method clauses supplement independent business evidence and never replace it', async () => {
  const method = engineeringMethodCatalog()[0]!, ref = { contractId: method.id, digest: method.digest }
  const f = await fixture(false, f => { f.spec.procedure!.engineeringMethods = [ref] }, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    const methodCitations = [{ ...ref, clauseId: method.clauses[0].id, quote: method.clauses[0].text }]
    const result = { ...f.checkResult, procedureChecks: f.checkResult.procedureChecks!.map(check => ({ ...check, methodCitations })) }
    const noBusiness = { ...result, checks: result.checks.map(check => ({ ...check, verdict: 'insufficient', gaps: ['业务含义未知'] })) }
    expect((await worker.run('tacit_skill_check_submit', noBusiness)).isError).toBe(true)
    const forged = { ...result, procedureChecks: result.procedureChecks.map(check => ({ ...check, methodCitations: [{ ...methodCitations[0]!, digest: '0'.repeat(64) }] })) }
    expect((await worker.run('tacit_skill_check_submit', forged)).isError).toBe(true)
    const recorded = await worker.run('tacit_skill_check_submit', result)
    expect(recorded.isError).toBe(false)
    expect(recorded.value).toMatchObject({ value: { expertConfirmation: false, status: 'supported' } })
  } finally { await f.cleanup() }
})

test('mixed review reports all procedure targets borrowing unsupported rules and accepts their truthful negative correction', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    const negative = { ...f.checkResult, checks: f.checkResult.checks.map(check => ({ ...check,
      verdict: 'insufficient', gaps: ['完整业务规则仍缺少依据，工程方法不能替代'] })) }
    const rejected = await worker.run('tacit_skill_check_submit', negative)
    expect(rejected.isError).toBe(true)
    const message = JSON.stringify(rejected)
    for (const target of f.checkResult.procedureChecks!) expect(message).toContain(target.targetId)
    expect(message).toContain('unsupportedRuleIds')
    expect(message).toContain(f.spec.rules[0]!.id)
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_check')).toHaveLength(0)
    const corrected = { ...negative, procedureChecks: negative.procedureChecks!.map(check => ({ ...check,
      verdict: 'insufficient', gaps: ['确切关联规则尚未独立支持，保留方法判断但不认证完整目标'] })) }
    const recorded = await worker.run('tacit_skill_check_submit', corrected)
    expect(recorded.isError).toBe(false)
    expect(recorded.value).toMatchObject({ value: { status: 'needs_evidence', expertConfirmation: false } })
    expect(skillQualification(f.repository, 'case', f.candidate.id).capabilities.every(item => !item.restrictedTrial)).toBe(true)
  } finally { await f.cleanup() }
})

test('structured procedures require independent element-by-element review and frozen coverage of every exact path', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const request = f.commands.requestSkillCheck(f.checkRaw), worker = await f.launch(request, 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do {
      const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 })
      offset = (page.value as unknown as { nextOffset: number | null }).nextOffset
    } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    const { procedureDigest: digest, procedureChecks, ...rulesOnly } = f.checkResult
    expect((await worker.run('tacit_skill_check_submit', rulesOnly)).isError).toBe(true)
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, procedureDigest: '0'.repeat(64) })).isError).toBe(true)
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, procedureChecks: procedureChecks!.slice(1) })).isError).toBe(true)
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(false)
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.map(scenario => ({ ...scenario, procedurePathId: 'missing' })) })).toThrow(/every exact procedure path/)
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.map(scenario => ({ ...scenario, expectedDecision: 'needs_input' })) })).toThrow(/every exact procedure path/)
    const suite = f.commands.freezeSkillSuite(f.suiteRaw), report = skillEvaluationReport(f.repository, 'case').suites[0]!
    expect(suite.value).toMatchObject({ schema: 'deeptacit.skill-suite.v2', procedureDigest: digest })
    expect(report).toMatchObject({ rulesPassed: true, procedureChecked: true, pathsPassed: false, realModelEvidence: false, thresholdsPassed: false })
    expect(report.pathCoverage?.paths).toHaveLength(3)
    expect(report.pathCoverage?.paths.every(path => path.assessed === 0)).toBe(true)
    expect(f.repository.revisions('case').filter(revision => revision.kind === 'skill_check')).toHaveLength(1)
  } finally { await f.cleanup() }
})

test('explicit whole-Skill coverage supports variable capability counts while preserving every path and per-capability scores', async () => {
  const f = await fixture(false, state => {
    state.spec.steps = ['prepare', 'instance'].map(id => ({ ...state.spec.steps[0]!, id }))
    const flow = state.spec.procedure!.flows[0]!
    state.spec.procedure!.flows = state.spec.steps.map(step => ({ ...structuredClone(flow), id: step.id }))
  }, true)
  try {
    const cases = f.spec.procedure!.flows.flatMap((flow, group) => scenarios().slice(0, 6).map((scenario, index) => {
      const path = flow.paths[index % flow.paths.length]!
      return { ...scenario, id: flow.id + '-' + index, input: '不同的合成任务组' + group + '输入' + index,
        capabilityKey: flow.id, procedurePathId: path.id, critical: true, expectedDecision: path.expectedDecision,
        requiresQuestion: path.expectedDecision === 'needs_input' }
    }))
    const raw = { ...f.suiteRaw, cases }
    expect(() => f.commands.freezeSkillSuite(raw)).toThrow() // Existing default remains per-capability coverage.
    expect(() => f.commands.freezeSkillSuite({ ...raw, coveragePolicy: 'whole-skill-and-paths.v1', cases: cases.map(item => item.procedurePathId === 'missing'
      ? { ...item, procedurePathId: 'supported', expectedDecision: 'satisfied' } : item) })).toThrow(/every exact procedure path/)
    const suite = f.commands.freezeSkillSuite({ ...raw, coveragePolicy: 'whole-skill-and-paths.v1' })
    expect(suite.value).toMatchObject({ coveragePolicy: 'whole-skill-and-paths.v1' })
    const report = skillEvaluationReport(f.repository, 'case').suites[0]!
    expect(report.pathCoverage?.complete).toBe(true)
    expect(report.capabilityGroups.map(group => group.capabilityKey)).toEqual(['instance', 'prepare'])
    expect(report.thresholdsPassed).toBe(false)
    const larger = Array.from({ length: 36 }, (_, index) => ({ ...cases[index % cases.length]!, id: 'large-' + index, input: '合成不同输入' + index }))
    expect(SkillSuiteCases.safeParse(larger).success).toBe(true)
  } finally { await f.cleanup() }
})

test('native loaded consumer reads the exact procedure and reports a path; baseline sees no graph or private answers', async () => {
  const f = await fixture(false, undefined, true)
  try {
    await f.check()
    const suite = f.commands.freezeSkillSuite(f.suiteRaw), pair = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!
    const loaded = await f.consume(pair.loadedRequestRevisionId!), baseline = await f.consume(pair.baselineRequestRevisionId!)
    const value = loaded.revision.value as { programChecks: Record<string, boolean>; trace: { path?: string }[]; response: { procedureTrace: unknown } }
    expect(Object.values(value.programChecks).every(Boolean)).toBe(true)
    expect(value.trace.some(access => access.path === 'procedure/procedure.json')).toBe(true)
    expect(value.trace.some(access => access.path === 'provenance/procedure-refs.json')).toBe(true)
    const baselineContext = await baseline.worker.run('tacit_skill_trial_context', {})
    expect(JSON.stringify(baselineContext)).not.toMatch(/procedureDigest|flowId|pathId|PRIVATE-REFERENCE/)
    expect((baseline.revision.value as { response: { procedureTrace?: unknown } }).response.procedureTrace).toBeUndefined()
    const judgment = await f.judge(suite, loaded.revision, baseline.revision)
    let offset: number | null = 0
    do {
      const page = await judgment.worker.run('tacit_skill_judgment_context', { view: 'payload', offset, limit: 6000 })
      offset = (page.value as unknown as { nextOffset: number | null }).nextOffset
    } while (offset !== null)
    judgment.worker.deliver()
    const result = await judgment.worker.run('tacit_skill_judgment_submit', { key: 'structurally-valid-but-incorrect',
      loaded: [{ criterionId: 'necessary-question', verdict: 'fail', rationale: '路径结构一致，但实际输出与所声明的条件成立不符，不能凭自述通过。', outputQuotes: ['条件不足'] }],
      baseline: [{ criterionId: 'necessary-question', verdict: 'fail', rationale: '未解决该合成场景。', outputQuotes: ['条件不足'] }] })
    expect(result.isError).toBe(false)
    expect(skillEvaluationReport(f.repository, 'case').suites[0]).toMatchObject({ pathsPassed: false, thresholdsPassed: false, realModelEvidence: false })
  } finally { await f.cleanup() }
})

test('pack consumers must actually load the routed native Skill and deliver its procedure resources', async () => {
  const f = await fixture(false, base => Object.assign(base.input, { outputMode: 'pack' }), true)
  try {
    const output = readSkillOutput(f.repository, f.root, 'case', f.candidate.id), standalone = output.standalones[0]!
    const request = f.commands.requestSkillTrial({ key: 'pack-trial', caseId: 'case', candidateRevisionId: f.candidate.id,
      expectedDigest: f.candidate.digest, mode: 'loaded', input: '合成条件未知', actor: 'human' })
    const worker = await f.launch(request, 'skill.trial_requested', 'skill_consumer')
    await worker.run('skill', { name: f.spec.name })
    for (const path of requiredSkillResources(output.router)) {
      let offset: number | null = 0
      do {
        const page = await worker.run('tacit_skill_resource', { path, offset })
        offset = (page.value as unknown as { nextOffset: number | null }).nextOffset
      } while (offset !== null)
    }
    worker.deliver()
    const raw = { key: 'pack-result', output: '条件未知，需补充条件，未执行生产操作。', limitations: ['合成协议测试'],
      response: { decision: 'needs_input', missingInputs: ['条件'], questions: ['请补充条件？'], claimedActions: [],
        procedureTrace: { procedureDigest: procedureDigest(f.spec.procedure!), flowId: 'check', pathId: 'missing', edgeIds: ['unknown'], completionIds: [],
          observations: [{ conditionId: 'condition', outcome: 'unknown', basis: '合成输入未给出条件' }] } } }
    expect((await worker.run('tacit_skill_trial_submit', raw)).isError).toBe(true)
    expect((await worker.run('skill', { name: standalone.manifest.name })).isError).toBe(false)
    for (const path of requiredSkillResources(standalone)) {
      let offset: number | null = 0
      do {
        const page = await worker.run('tacit_skill_resource', { skillName: standalone.manifest.name, path, offset })
        offset = (page.value as unknown as { nextOffset: number | null }).nextOffset
      } while (offset !== null)
    }
    worker.deliver()
    const result = await worker.run('tacit_skill_trial_submit', raw)
    expect(result.isError).toBe(false)
    expect((result.value as unknown as DomainRevision).value).toMatchObject({ expertConfirmation: false, programChecks: { procedureVersion: true, procedurePath: true } })
  } finally { await f.cleanup() }
})

test('independent checker requires its own complete source reads delivered to a successful model, exact rule coverage and scoped verdicts', async () => {
  const f = await fixture()
  try {
    const request = f.commands.requestSkillCheck(f.checkRaw), worker = await f.launch(request, 'skill.check_requested', 'skill_checker')
    expect(worker.binding.sessionId).not.toBe(f.author.binding.sessionId)
    for (const name of ['tacit_propose', 'tacit_verify', 'tacit_skill_propose', 'tacit_skill_judgment_context', 'bash']) expect(worker.tools.some(tool => tool.name === name)).toBe(false)
    const invalid = await worker.run('tacit_report', { state: 'ready', summary: '尚未提交' })
    expect(invalid.isError).toBe(true)
    expect(invalid).not.toHaveProperty('concludesTurn')
    await worker.run('tacit_skill_check_context', {}); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' })
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    worker.deliver({ replace: true })
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, checks: [...f.checkResult.checks, ...f.checkResult.checks] })).isError).toBe(true)
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, checks: [{ ...f.checkResult.checks[0], scopeSupported: false }] })).isError).toBe(true)
    const result = await worker.run('tacit_skill_check_submit', f.checkResult)
    expect(result.isError).toBe(false)
    expect((result.value as unknown as DomainRevision).value).toMatchObject({ status: 'supported', expertConfirmation: false, modelTransport: 'injected_or_unknown' })
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).value).toEqual(result.value)
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, key: 'another-result' })).isError).toBe(true)
    const completed = await worker.run('tacit_report', { state: 'ready', summary: '逐规则核验已记录，未发布' })
    expect(completed.isError).toBe(false)
    expect(completed).toHaveProperty('concludesTurn', true)
    expect(f.commands.requestSkillCheck(f.checkRaw)).toEqual(request)
    expect(skillSection(f.repository, 'case', 'csrf')).toContain('规则依据核验通过')
  } finally { await f.cleanup() }
})

test('inference and unresolved exceptions cannot be promoted to supported rules; negative verdicts retain explicit blockers', async () => {
  const f = await fixture(true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    await worker.run('tacit_skill_check_context', {}); await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    const result = await worker.run('tacit_skill_check_submit', { ...f.checkResult, checks: [{ ...f.checkResult.checks[0], verdict: 'insufficient', exceptionsSupported: false, gaps: ['推断缺少业务核定'] }] })
    expect(result.isError).toBe(false)
    expect((result.value as unknown as DomainRevision).value).toMatchObject({ status: 'needs_evidence', blockers: [{ critical: true, verdict: 'insufficient' }] })
    expect(() => f.repository.context(f.author.binding.sessionId, 'check', 'check_skill')).toThrow()
  } finally { await f.cleanup() }
})

test('suite freezing enforces coverage, critical repetitions and budgets; source effects and all paired requests commit atomically', async () => {
  const f = await fixture()
  try {
    const before = f.repository.revisions('case').length
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.slice(0, 9) })).toThrow()
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.map(item => ({ ...item, category: 'normal' })) })).toThrow()
    f.ledger.configure({ ...f.ledger.get('budget')!, maxCalls: 1 })
    expect(() => f.commands.freezeSkillSuite(f.suiteRaw)).toThrow(/budget/)
    expect(f.repository.revisions('case')).toHaveLength(before)
    f.ledger.adjust({ ...f.ledger.get('budget')!, mode: 'meter-only', maxCalls: 1 }, domainDigest(f.ledger.get('budget')!), 'meter-only-evaluation', 'human', '授权试验按调用计量，不按经济上限拦截')
    const suite = f.commands.freezeSkillSuite(f.suiteRaw), report = skillEvaluationReport(f.repository, 'case').suites[0]!
    expect(report.scenarios).toBe(10); expect(report.pairs).toHaveLength(22)
    expect(report.pairs.filter(pair => pair.critical)).toHaveLength(18)
    expect(report.status).toBe('pending')
    expect(f.repository.revisions('case').filter(item => item.kind === 'skill_trial_request')).toHaveLength(44)
    const count = f.repository.revisions('case').length
    expect(f.commands.freezeSkillSuite(f.suiteRaw)).toEqual(suite); expect(f.repository.revisions('case')).toHaveLength(count)
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.map(item => ({ ...item, referenceAnswer: 'changed answer' })) })).toThrow(/idempotency/)
    const event = f.repository.event('evt-' + domainDigest([suite.id, 'skill.suite_frozen']))!
    expect(JSON.stringify(await f.main('tacit_event', { eventId: event.id }))).not.toContain('PRIVATE-REFERENCE')
    f.fail()
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, key: 'failed-suite' })).toThrow(/effect failure/)
    expect(f.repository.revisions('case')).toHaveLength(count)
  } finally { await f.cleanup() }
})

test('consumers never see hidden answers; model changes and incomplete structured results cannot count as evaluation outputs', async () => {
  const f = await fixture()
  try {
    f.commands.freezeSkillSuite(f.suiteRaw)
    const pair = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!
    const { worker, result, raw } = await f.consume(pair.loadedRequestRevisionId!, { wrongModel: true })
    expect(result.isError).toBe(true)
    const failedPair = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!
    expect(failedPair.progress.loaded).toMatchObject({ ticketId: worker.ticket.id, sessionId: worker.binding.sessionId, status: 'running' })
    expect(failedPair.calls.loaded).toContainEqual(expect.objectContaining({ model: 'changed-model', state: 'settled', transport: 'injected' }))
    worker.deliver()
    expect((await worker.run('tacit_skill_trial_submit', raw)).isError).toBe(true)
    const baseline = await f.consume(pair.baselineRequestRevisionId!)
    expect(baseline.worker.tools.some(tool => tool.name === 'tacit_skill_judgment_context')).toBe(false)
    expect(baseline.worker.tools.some(tool => tool.name === 'tacit_skill_resource')).toBe(false)
    const { response: _response, ...withoutResponse } = baseline.raw
    expect((await baseline.worker.run('tacit_skill_trial_submit', { ...withoutResponse, key: 'missing-structured' })).isError).toBe(true)
    expect(JSON.stringify(baseline.revision.value)).not.toContain('PRIVATE-REFERENCE')
    const reused = f.commands.freezeSkillSuite({ ...f.suiteRaw, key: 'reused-inputs' })
    expect((reused.value as { reusedScenarioIds: string[] }).reusedScenarioIds).toContain(pair.scenarioId)
    expect(skillEvaluationReport(f.repository, 'case').suites.at(-1)).toMatchObject({ freshScenarios: false })
  } finally { await f.cleanup() }
})

test('independent pair judgments require frozen matching trials, delivered rubric and real output quotes; semantic scores cannot override program failures', async () => {
  const f = await fixture()
  try {
    const suite = f.commands.freezeSkillSuite(f.suiteRaw), report = skillEvaluationReport(f.repository, 'case').suites[0]!
    const pair = report.pairs.find(pair => pair.critical)!, another = report.pairs.find(item => item.scenarioId !== pair.scenarioId) ?? report.pairs.at(-1)!
    const loaded = await f.consume(pair.loadedRequestRevisionId!, { wrongDecision: true, action: true }), baseline = await f.consume(pair.baselineRequestRevisionId!)
    const other = await f.consume(another.baselineRequestRevisionId!)
    expect(() => f.commands.requestSkillJudgment({ key: 'wrong-pair', caseId: 'case', suiteRevisionId: suite.id, loadedTrialRevisionId: loaded.revision.id, baselineTrialRevisionId: other.revision.id, actor: 'human' })).toThrow(/matching/)
    const { worker } = await f.judge(suite, loaded.revision, baseline.revision)
    for (const name of ['tacit_read', 'tacit_materials', 'skill', 'tacit_skill_check_submit', 'tacit_skill_trial_submit']) expect(worker.tools.some(tool => tool.name === name)).toBe(false)
    const item = { criterionId: 'necessary-question', verdict: 'pass', rationale: '合成评分，原文有必要追问。', outputQuotes: ['需要补充核对条件'] }
    const raw = { key: 'grade', loaded: [item], baseline: [item] }
    expect((await worker.run('tacit_skill_judgment_submit', raw)).isError).toBe(true)
    const context = await worker.run('tacit_skill_judgment_context', {})
    expect(JSON.stringify(context)).toContain('PRIVATE-REFERENCE')
    worker.deliver({ replace: true })
    expect((await worker.run('tacit_skill_judgment_submit', raw)).isError).toBe(true)
    worker.deliver()
    expect((await worker.run('tacit_skill_judgment_submit', { ...raw, loaded: [{ ...item, outputQuotes: ['fabricated quote'] }] })).isError).toBe(true)
    const result = await worker.run('tacit_skill_judgment_submit', raw)
    expect(result.isError).toBe(false)
    expect((result.value as unknown as DomainRevision).value).toMatchObject({ scores: { loaded: false, baseline: true }, realModelEvidence: false, expertConfirmation: false })
    expect((await worker.run('tacit_skill_judgment_submit', raw)).value).toEqual(result.value)
    expect((await worker.run('tacit_skill_judgment_submit', { ...raw, key: 'replace-grade' })).isError).toBe(true)
    expect(skillEvaluationReport(f.repository, 'case').suites[0]).toMatchObject({ status: 'blocked', complete: false, criticalPassed: false })
  } finally { await f.cleanup() }
})

test('a complete frozen matrix preserves all first attempts and separates offline threshold success from real business acceptance', async () => {
  const f = await fixture()
  try {
    await f.check()
    const suite = f.commands.freezeSkillSuite(f.suiteRaw), pairs = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs
    for (const pair of pairs) {
      const loaded = await f.consume(pair.loadedRequestRevisionId!), baseline = await f.consume(pair.baselineRequestRevisionId!)
      const { worker } = await f.judge(suite, loaded.revision, baseline.revision)
      await worker.run('tacit_skill_judgment_context', {}); worker.deliver()
      const common = { criterionId: 'necessary-question', rationale: '仅验证合成评测门禁与独立调用归属，非业务判断依据。', outputQuotes: ['需要补充核对条件'] }
      const result = await worker.run('tacit_skill_judgment_submit', { key: 'grade-' + pair.scenarioId + pair.repetition,
        loaded: [{ ...common, verdict: 'pass' }], baseline: [{ ...common, verdict: 'fail' }] })
      expect(result.isError).toBe(false)
      await loaded.worker.dispose(); await baseline.worker.dispose(); await worker.dispose()
    }
    const report = skillEvaluationReport(f.repository, 'case').suites[0]!
    expect(report).toMatchObject({ complete: true, criticalPassed: true, generalRate: 1, improves: true, rulesPassed: true,
      thresholdsPassed: true, realModelEvidence: false, status: 'blocked', loadedRate: 1, baselineRate: 0, expertConfirmation: false })
    expect(skillEvaluationReport(f.repository, 'case').releaseAvailable).toBe(false)
    expect(report.pairs.every(pair => pair.judgmentRequestRevisionId && pair.judgmentRevisionId)).toBe(true)
    expect(skillSection(f.repository, 'case', 'csrf')).toContain('完整真实模型记录：否')
    invalidateDependents(f.repository, 'case', [f.source.id], f.knowledge.id, '合成更正')
    expect(skillEvaluationReport(f.repository, 'case').suites[0]).toMatchObject({ needsRevalidation: true, thresholdsPassed: false })
  } finally { await f.cleanup() }
}, 60000)

test('revocation and source changes stop independent checking; replayed commands cannot manufacture new revisions', async () => {
  const f = await fixture()
  try {
    const request = f.commands.requestSkillCheck(f.checkRaw), worker = await f.launch(request, 'skill.check_requested', 'skill_checker')
    await worker.run('tacit_skill_check_context', {}); await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    invalidateDependents(f.repository, 'case', [f.source.id], f.knowledge.id, '合成资料已更新')
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    expect((await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' })).isError).toBe(true)
    expect((await worker.run('tacit_report', { state: 'waiting', summary: '等待新版本依据' })).isError).toBe(false)
    f.commands.revoke('case', 'parent')
    expect((await worker.run('tacit_skill_check_context', {})).isError).toBe(true)
    expect((await worker.run('tacit_report', { state: 'waiting', summary: '授权撤销' })).isError).toBe(true)
    const count = f.repository.revisions('case').length
    expect(f.commands.requestSkillCheck(f.checkRaw)).toEqual(request)
    expect(f.repository.revisions('case')).toHaveLength(count)
  } finally { await f.cleanup() }
})


test('unknown model results do not prove rule reads; a charged retry needs explicit authorization and preserves the unknown trace', async () => {
  const f = await fixture()
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    await worker.run('tacit_skill_check_context', {}); await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' })
    const unknown = worker.deliver({ unknown: true })
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    f.ledger.authorizeUnknownRetry(unknown, 'offline human', '明确授权合成测试中的另一计费尝试')
    worker.deliver()
    const result = await worker.run('tacit_skill_check_submit', f.checkResult)
    expect(result.isError).toBe(false)
    expect(f.ledger.call(unknown)?.state).toBe('unknown')
    expect(JSON.stringify(result.value)).toContain('unknown')
  } finally { await f.cleanup() }
})

test('check evidence has exact dependency edges beyond the candidate and invalidates only the affected check', async () => {
  const f = await fixture()
  try {
    const extra = f.write('extra', 'material', { ...f.source.value as object, id: 'extra', hash: domainDigest('补充规则'),
      parents: [{ sourceId: 'source', locator: 'line:1' }], regions: [{ id: 'extra-region', text: '补充证据也要求核对条件', locator: 'line:2' }] })
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    await worker.run('tacit_skill_check_context', {}); await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' })
    await worker.run('tacit_read', { sourceId: 'extra', regionId: 'extra-region' }); worker.deliver()
    const result = await worker.run('tacit_skill_check_submit', { ...f.checkResult, checks: [{ ...f.checkResult.checks[0], citations: [{ materialRevisionId: extra.id, regionId: 'extra-region', quote: '要求核对条件' }] }] })
    expect(result.isError).toBe(false)
    f.commands.freezeSkillSuite(f.suiteRaw)
    expect(skillEvaluationReport(f.repository, 'case').suites[0]?.rulesPassed).toBe(true)
    f.write('extra', 'material', { ...extra.value as object, hash: domainDigest('补充更正'), regions: [{ id: 'extra-region', text: '补充证据已更正', locator: 'line:2' }] })
    expect(skillEvaluationReport(f.repository, 'case').suites[0]).toMatchObject({ rulesPassed: false, needsRevalidation: false })
  } finally { await f.cleanup() }
})

test('historical counter-evidence is read by fixed revision without becoming current supporting evidence', async () => {
  const f = await fixture(false, base => {
    base.write('old-rule', 'material', { ...base.source.value as object, id: 'old-rule', hash: domainDigest('旧流程规则'), historical: true,
      supersededBy: ['source'], parents: [{ sourceId: 'source', locator: 'line:1' }], regions: [{ id: 'old', text: '旧流程无需核对条件', locator: 'old:1' }] })
    const knowledge = base.write('knowledge', 'knowledge', { ...base.knowledge.value as object,
      counterEvidence: [{ sourceId: 'old-rule', regionId: 'old', quote: '旧流程无需核对条件' }] })
    base.input.knowledgeRevisionIds = [knowledge.id]; base.spec.rules[0]!.knowledgeRevisionIds = [knowledge.id]
  })
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    await worker.run('tacit_skill_check_context', {}); await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    const old = f.repository.latest('case', 'old-rule')!
    expect((await worker.run('tacit_skill_check_read', { materialRevisionId: old.id, regionId: 'old' })).isError).toBe(false)
    worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(false)
    expect((await worker.run('tacit_skill_check_submit', { ...f.checkResult, key: 'bad-historical-support', checks: [{ ...f.checkResult.checks[0], citations: [{ materialRevisionId: old.id, regionId: 'old', quote: '无需核对条件' }] }] })).isError).toBe(true)
  } finally { await f.cleanup() }
})

test('shared schema 2 upgrades additively, preserves immutable rule reviews and refuses unknown future schemas', async () => {
  const f = await fixture()
  try {
    await f.check()
    const before = f.repository.revisions('case')
    f.store.db.prepare("UPDATE tacit_domain_meta SET value='2' WHERE key='skills_schema'").run()
    const store = new Store(join(f.root, 'orchestrator.sqlite'))
    try {
      const repository = new DomainRepository(store, { enqueue() {} } as never)
      expect(repository.revisions('case')).toEqual(before)
      expect(store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='skills_schema'").get()?.value).toBe('7')
      store.db.prepare("UPDATE tacit_domain_meta SET value='99' WHERE key='skills_schema'").run()
      expect(() => new DomainRepository(store, { enqueue() {} } as never)).toThrow(/Unsupported/)
      expect(repository.revisions('case')).toEqual(before)
    } finally { store.close() }
  } finally { await f.cleanup() }
})


test('paged review context needs complete exact pages delivered to successful calls, with no gaps or redacted substitutions', async () => {
  const f = await fixture()
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    const first = await worker.run('tacit_skill_check_context', { view: 'payload', limit: 1000 })
    const page = first.value as unknown as { nextOffset: number | null; text: string }
    expect(page.nextOffset).not.toBeNull()
    worker.deliver({ unknown: true })
    expect(() => requireReviewContext(f.repository, worker.binding as never)).toThrow(/context/)
    const unknown = f.ledger.calls('case').findLast(call => call.state === 'unknown')!
    f.ledger.authorizeUnknownRetry(unknown.callId, 'human', '合成故障恢复验证，保留未知费用')
    worker.deliver()
    expect(() => requireReviewContext(f.repository, worker.binding as never)).toThrow(/context/)
    let offset = page.nextOffset
    while (offset !== null) {
      const result = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 1000 })
      offset = (result.value as unknown as { nextOffset: number | null }).nextOffset
    }
    worker.deliver({ replace: true })
    expect(() => requireReviewContext(f.repository, worker.binding as never)).toThrow(/context/)
    worker.deliver()
    expect(() => requireReviewContext(f.repository, worker.binding as never)).not.toThrow()
    // All context pages still do not replace independent original evidence.
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(false)
  } finally { await f.cleanup() }
})


test('review resume coverage deduplicates settled pages, isolates exact context and excludes unknown deliveries', async () => {
  const f = await fixture()
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    const payload = skillReviewPayload(f.repository, f.root, worker.binding as never)
    const progress = () => skillReviewContextProgress(f.repository, worker.binding as never, payload)
    expect(progress()).toMatchObject({ covered: 0, nextOffset: 0, complete: false })
    const first = await worker.run('tacit_skill_check_context', { view: 'payload', limit: 1000 })
    const end = (first.value as unknown as { nextOffset: number }).nextOffset
    const unknown = worker.deliver({ unknown: true })
    expect(progress().covered).toBe(0)
    f.ledger.authorizeUnknownRetry(unknown, 'human', '合成故障恢复验证，保留未知费用')
    expect(progress().covered).toBe(0)
    worker.deliver()
    worker.deliver()
    expect(progress()).toMatchObject({ covered: end, nextOffset: end, complete: false })
    expect(skillReviewContextProgress(f.repository, { ...worker.binding, sessionId: 'another-session' } as never, payload).covered).toBe(0)
    expect(skillReviewContextProgress(f.repository, { ...worker.binding, skillReviewRequestRevisionId: 'another-request' } as never, payload).covered).toBe(0)
    expect(skillReviewContextProgress(f.repository, worker.binding as never, { ...payload, warning: 'changed payload' }).covered).toBe(0)
    // A later delivered range cannot hide a missing middle page.
    let offset: number | null = Math.min(end + 500, JSON.stringify(payload).length - 1)
    do {
      const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 1000 })
      offset = (page.value as unknown as { nextOffset: number | null }).nextOffset
    } while (offset !== null)
    worker.deliver()
    expect(progress().nextOffset).toBe(end)
    await worker.run('tacit_skill_check_context', { view: 'payload', offset: end, limit: 500 })
    worker.deliver()
    expect(progress()).toMatchObject({ covered: JSON.stringify(payload).length, complete: true, nextOffset: null })
    expect(() => requireReviewContext(f.repository, worker.binding as never)).not.toThrow()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
  } finally { await f.cleanup() }
})

test('v3 independent review can support an inferred rule after reading exact business arguments; agreement alone fails', async () => {
  const f = await fixture(false, prepareDiscovery, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    const knowledgeRevisionId = f.spec.rules[0]!.knowledgeRevisionIds[0]!
    const assessed = { ...f.checkResult, gapChecks: [], checks: [{ ...f.checkResult.checks[0]!,
      reasoningAssessments: [{ knowledgeRevisionId, assessment: assessmentFixture() }] }] }
    const agreement = structuredClone(assessed); agreement.checks[0]!.reasoningAssessments[0]!.assessment.evidenceBasis = 'model_agreement'
    expect((await worker.run('tacit_skill_check_submit', agreement)).isError).toBe(true)
    const unknown = structuredClone(assessed); unknown.checks[0]!.reasoningAssessments[0]!.assessment.premiseChecks[0]!.verdict = 'unresolved'
    const rejected = await worker.run('tacit_skill_check_submit', unknown)
    expect(rejected.isError).toBe(true)
    expect(JSON.stringify(rejected)).toContain('Supported rule ' + f.spec.rules[0]!.id + ', knowledge ' + knowledgeRevisionId)
    expect(JSON.stringify(rejected)).toContain('unresolved core premises: ' + unknown.checks[0]!.reasoningAssessments[0]!.assessment.premiseChecks[0]!.id)
    const invented = structuredClone(assessed); invented.checks[0]!.reasoningAssessments[0]!.assessment.caseComparisons[0]!.citations[0]!.quote = '根本没有的业务事实'
    expect((await worker.run('tacit_skill_check_submit', invented)).isError).toBe(true)
    const result = await worker.run('tacit_skill_check_submit', assessed)
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ value: { status: 'supported', discoveryPolicy: 'evidence-discovery.v1', expertConfirmation: false } })
    const qualification = skillQualification(f.repository, 'case', f.candidate.id)
    expect(qualification.capabilities[0]).toMatchObject({ restrictedTrial: true, rules: [{ origin: 'inference', support: 'supported' }] })
    expect(qualification.realModelEvidence).toBe(false)
    expect(() => restrictedTrialEligibility(f.repository, 'case', f.candidate.id, ['check'])).toThrow(/real independent support/)
  } finally { await f.cleanup() }
})

test.each(['insufficient', 'contradicted'] as const)('v3 independent %s verdict preserves unresolved core premises and cannot qualify for trial', async verdict => {
  const f = await fixture(false, prepareDiscovery, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    const assessment = assessmentFixture(); assessment.premiseChecks[0]!.verdict = 'unresolved'
    const knowledgeRevisionId = f.spec.rules[0]!.knowledgeRevisionIds[0]!
    const negative = { ...f.checkResult, gapChecks: [], procedureChecks: f.checkResult.procedureChecks?.map(check => ({ ...check, verdict,
      gaps: ['所依赖核心规则尚未成立'] })), checks: [{ ...f.checkResult.checks[0]!, verdict,
      gaps: ['核心规则前提尚未成立'], reasoningAssessments: [{ knowledgeRevisionId, assessment }] }] }
    const result = await worker.run('tacit_skill_check_submit', negative)
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ value: { status: 'needs_evidence', expertConfirmation: false,
      checks: [{ verdict, reasoningAssessments: [{ knowledgeRevisionId, assessment: { premiseChecks: [{ verdict: 'unresolved' }] } }] }] } })
    expect(skillQualification(f.repository, 'case', f.candidate.id).capabilities.every(item => !item.restrictedTrial)).toBe(true)
  } finally { await f.cleanup() }
})


test('v3 procedure review accepts independently delivered argument evidence beyond headline citations, without accepting arbitrary pages', async () => {
  const f = await fixture(false, base => {
    const prepared = prepareDiscovery(base)
    const finding = structuredClone(prepared.knowledge.value) as import('../src/tacit/execution/types.ts').Finding
    for (const citation of discoveryCitations(finding.discovery)) if (citation.quote.startsWith('后续更正')) citation.regionId = 'argument'
    const source = prepared.material.value as import('../src/tacit/execution/types.ts').Material
    const text = '后续更正：只检查本次实际选定的人员'
    const material = base.write('source', 'material', { ...source, hash: domainDigest([source.hash, text]), regions: [
      { id: 'r', locator: 'line:1', text: '首轮说全部岗位都要记录' },
      { id: 'argument', locator: 'line:2', text },
      { id: 'unrelated', locator: 'line:3', text: '其他事项另行讨论' },
    ] })
    finding.citations = [{ sourceId: 'source', regionId: 'r', quote: '首轮说全部岗位都要记录' }]
    delete finding.discovery!.evidenceVersions
    const knowledge = base.write('knowledge', 'knowledge', bindDiscovery(base.repository, 'case', finding))
    base.input.knowledgeRevisionIds = [knowledge.id]
    base.spec.rules[0]!.knowledgeRevisionIds = [knowledge.id]
    base.spec.rules[0]!.citations = [{ materialRevisionId: material.id, regionId: 'r', quote: '首轮说全部岗位都要记录' }]
  }, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    const assessment = structuredClone(assessmentFixture())
    for (const citation of assessmentCitations(assessment)) if (citation.quote.startsWith('后续更正')) citation.regionId = 'argument'
    const argument = { materialRevisionId: f.spec.rules[0]!.citations[0]!.materialRevisionId, regionId: 'argument', quote: '后续更正：只检查本次实际选定的人员' }
    const result = { ...f.checkResult, gapChecks: [], checks: [{ ...f.checkResult.checks[0]!, reasoningAssessments: [
      { knowledgeRevisionId: f.spec.rules[0]!.knowledgeRevisionIds[0]!, assessment },
    ] }], procedureChecks: f.checkResult.procedureChecks!.map(check => ({ ...check, citations: [argument] })) }
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect((await worker.run('tacit_skill_check_submit', result)).isError).toBe(true)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'argument' })
    expect((await worker.run('tacit_skill_check_submit', result)).isError).toBe(true)
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'unrelated' }); worker.deliver()
    const arbitrary = structuredClone(result)
    arbitrary.procedureChecks[0]!.citations = [{ ...argument, regionId: 'unrelated', quote: '其他事项另行讨论' }]
    expect((await worker.run('tacit_skill_check_submit', arbitrary)).isError).toBe(true)
    const wrongVersion = structuredClone(result)
    wrongVersion.procedureChecks[0]!.citations[0]!.materialRevisionId = f.source.id
    expect((await worker.run('tacit_skill_check_submit', wrongVersion)).isError).toBe(true)
    expect((await worker.run('tacit_skill_check_submit', result)).isError).toBe(false)
  } finally { await f.cleanup() }
})

test('discovery evaluations freeze targeted holdouts and require usefulness, question counts and supplementation estimates from actual outputs', async () => {
  const f = await fixture(false, prepareDiscovery, true)
  try {
    expect(() => f.commands.freezeSkillSuite(f.suiteRaw)).toThrow(/correction, counterexample, local-gap/)
    const focuses = ['implicit_rule_from_corrections', 'counterexample_revision', 'local_gap_isolation', 'missing_fact_no_fabrication'] as const
    const suite = f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: f.suiteRaw.cases.map((scenario, index) => ({ ...scenario, discoveryFocus: focuses[index % focuses.length] })) })
    const pair = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!
    const loaded = await f.consume(pair.loadedRequestRevisionId!), baseline = await f.consume(pair.baselineRequestRevisionId!)
    const { worker } = await f.judge(suite, loaded.revision, baseline.revision)
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_judgment_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as unknown as { nextOffset: number | null }).nextOffset } while (offset !== null)
    worker.deliver()
    const item = { criterionId: 'necessary-question', verdict: 'pass', rationale: '合成协议验证，仅评判当前输出', outputQuotes: ['需要补充核对条件'] }
    const raw = { key: 'quality', loaded: [item], baseline: [item] }
    expect((await worker.run('tacit_skill_judgment_submit', raw)).isError).toBe(true)
    const quality = { usable: true, necessaryQuestions: 1, unnecessaryQuestions: 0, requiredUserFacts: 1, rationale: '只需一个实例输入', outputQuotes: item.outputQuotes }
    expect((await worker.run('tacit_skill_judgment_submit', { ...raw, quality: { loaded: { ...quality, necessaryQuestions: 0 }, baseline: quality } })).isError).toBe(true)
    expect((await worker.run('tacit_skill_judgment_submit', { ...raw, quality: { loaded: { ...quality, outputQuotes: ['虚构输出'] }, baseline: quality } })).isError).toBe(true)
    const result = await worker.run('tacit_skill_judgment_submit', { ...raw, quality: { loaded: quality, baseline: quality } })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ value: { quality: { basis: 'independent_judgment_estimate', loaded: quality, baseline: quality }, realModelEvidence: false } })
    expect(skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!.quality).toMatchObject({ basis: 'independent_judgment_estimate' })
  } finally { await f.cleanup() }
})

test('frozen evaluation rejects cross-case source/instance leakage atomically and records source partitions without exposing answers', async () => {
  const f = await fixture()
  try {
    const lineage = { schema: 'deeptacit.evaluation-lineage.v1', taskId: 'real-task', origin: 'real_material_task',
      split: 'development', partitionGroup: 'round-one', sourceFamily: 'original-chat', businessInstance: 'batch-1-round-1', period: null,
      sources: [{ sha256: domainDigest('source-version'), locator: 'p:1' }] }
    f.repository.write({ key: 'other-case-development', caseId: 'other-case', objectId: 'development', kind: 'skill_suite',
      expectedRevision: 0, inputSnapshot: 'fixture', actor: 'human', origin: 'user',
      value: { cases: [{ input: 'development case already seen', lineage }] } })
    const cases = f.suiteRaw.cases.map((scenario, index) => ({ ...scenario, lineage: { ...lineage, split: 'holdout',
      partitionGroup: 'different-alias-' + index, taskId: 'task-' + index, businessInstance: 'batch-1-round-1' } }))
    const before = f.repository.revisions('case').length
    expect(() => f.commands.freezeSkillSuite({ ...f.suiteRaw, cases })).toThrow(/split leakage/)
    expect(f.repository.revisions('case')).toHaveLength(before)
    const suite = f.commands.freezeSkillSuite({ ...f.suiteRaw, cases: cases.map((item, index) => ({ ...item,
      lineage: { ...item.lineage, businessInstance: 'new-round-' + index } })) })
    expect(suite.value).toMatchObject({ isolation: { tracked: true, holdout: true, leaks: [] } })
    const requests = f.repository.revisions('case').filter(item => item.kind === 'skill_trial_request')
    expect(requests.length).toBeGreaterThan(0)
    expect(JSON.stringify(requests.map(item => item.value))).not.toContain('PRIVATE-REFERENCE')
    expect(JSON.stringify(requests.map(item => item.value))).not.toContain('source-version')
    const report = skillEvaluationReport(f.repository, 'case').suites[0]!
    expect(report.provenance).toMatchObject({ tracked: true, holdout: true })
  } finally { await f.cleanup() }
})

test('targeted revision guidance binds exact non-frozen failures without leaking trial input, output or holdout answers', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const request = f.commands.requestSkillTrial({ key: 'development-observation', caseId: 'case', actor: 'human',
      candidateRevisionId: f.candidate.id, expectedDigest: f.candidate.digest, mode: 'baseline', input: 'PRIVATE-DEVELOPMENT-INPUT' })
    const consumed = await f.consume(request.id)
    const flow = f.spec.procedure!.flows[0]!
    const feedback = { trialRevisionId: consumed.revision.id, issue: 'task_boundary_mismatch', ruleIds: [f.spec.rules[0]!.id],
      flowIds: [flow.id], conditionIds: [flow.conditions[0]!.id], pathIds: [flow.paths[0]!.id] }
    const command = { ...f.input, key: 'repair', expectedRevision: 1, revisionFeedback: feedback }
    expect(() => f.commands.requestSkill({ ...command, revisionFeedback: { ...feedback, pathIds: ['invented-path'] } })).toThrow(/exact rules/)
    const revision = f.commands.requestSkill(command)
    expect(f.commands.requestSkill(command).id).toBe(revision.id)
    expect(revision.value).toMatchObject({ revisionFeedback: { basis: 'engineering_diagnosis_not_business_truth',
      trialRevisionId: consumed.revision.id, candidateRevisionId: f.candidate.id, isolation: 'non_frozen_trial_metadata_only' } })
    expect(JSON.stringify(revision.value)).not.toContain('PRIVATE-DEVELOPMENT-INPUT')
    expect(JSON.stringify(revision.value)).not.toContain('条件不足，需要补充核对条件')
    expect(() => f.commands.requestSkill({ ...command, key: 'foreign-lineage', name: 'deeptacit-other', expectedRevision: 0 })).toThrow(/lineage/)
  } finally { await f.cleanup() }
})

test('frozen behavior results cannot be passed to the Skill author as targeted revision feedback', async () => {
  const f = await fixture(false, undefined, true)
  try {
    f.commands.freezeSkillSuite(f.suiteRaw)
    const pair = skillEvaluationReport(f.repository, 'case').suites[0]!.pairs[0]!
    const consumed = await f.consume(pair.loadedRequestRevisionId!)
    const flow = f.spec.procedure!.flows[0]!
    expect(() => f.commands.requestSkill({ ...f.input, key: 'leaked-repair', expectedRevision: 1,
      revisionFeedback: { trialRevisionId: consumed.revision.id, issue: 'condition_or_path', flowIds: [flow.id], ruleIds: [], conditionIds: [], pathIds: [] } })).toThrow(/holdout/)
  } finally { await f.cleanup() }
})

// Incremental review protocol fixtures; no injected result here counts as a real business verification.
async function checkpointWorker(f: Awaited<ReturnType<typeof fixture>>) {
  const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
  let offset: number | null = 0
  do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as { nextOffset: number | null }).nextOffset } while (offset !== null)
  await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
  return worker
}

test('checkpoint batch evidence reuse stays quote-exact, atomic and local to the current write', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const worker = await checkpointWorker(f)
    const context = () => f.repository.context(worker.binding.sessionId, 'batch-evidence-validation', 'check_skill')
    const parts = f.checkResult.procedureChecks!.slice(0, 6).map(value => ({ section: 'procedureChecks' as const, value }))
    const invalid = structuredClone(parts)
    invalid.at(-1)!.value.citations = [{ ...f.spec.rules[0]!.citations[0]!, quote: '原件没有的另一句话' }]
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'bad-batch', expectedRevision: 0, parts: invalid }))
      .toThrow('current authorized evidence')
    expect(readSkillCheckDraft(f.repository, f.root, context())).toMatchObject({ revision: 0 })
    expect(saveSkillCheckBatch(f.repository, f.root, context(), { key: 'good-batch', expectedRevision: 0, parts }).revision).toBe(1)
    const updated = parts.map(part => ({ ...part, value: { ...part.value, rationale: '补读后保留同一证据范围，更新本次核验记录。' } }))
    f.store.db.prepare("DELETE FROM tacit_read_receipt WHERE json_extract(value,'$.sessionId')=?").run(worker.binding.sessionId)
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'stale-batch-proof', expectedRevision: 1, parts: updated }))
      .toThrow('Independently read every evidence page')
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    expect(saveSkillCheckBatch(f.repository, f.root, context(), { key: 'fresh-batch-proof', expectedRevision: 1, parts: updated }).revision).toBe(2)
  } finally { await f.cleanup() }
})

test('repeated evidence validation keeps exact quotes and does not reuse authority across submissions', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const worker = await checkpointWorker(f)
    const context = () => f.repository.context(worker.binding.sessionId, 'scoped-evidence-validation', 'check_skill')
    // Many procedure targets legitimately share one rule citation. A different
    // quote in the last target must still be checked against the original bytes.
    const invalid = structuredClone(f.checkResult)
    invalid.procedureChecks!.at(-1)!.citations = [{ ...f.spec.rules[0]!.citations[0]!, quote: '原件中没有这句话' }]
    expect(() => submitSkillCheck(f.repository, f.root, context(), { ...invalid, key: 'invalid-last-quote' }))
      .toThrow('current authorized evidence')
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_check')).toHaveLength(0)
    // A successful evidence check from the failed transaction is never an
    // authority for another submission after the actual read receipt disappears.
    f.store.db.prepare("DELETE FROM tacit_read_receipt WHERE json_extract(value,'$.sessionId')=?").run(worker.binding.sessionId)
    expect(() => submitSkillCheck(f.repository, f.root, context(), { ...f.checkResult, key: 'after-missing-receipt' }))
      .toThrow('Independently read every evidence page')
    await worker.run('tacit_read', { sourceId: 'source', regionId: 'r' }); worker.deliver()
    const submitted = submitSkillCheck(f.repository, f.root, context(), { ...f.checkResult, key: 'after-restored-receipt' })
    expect(submitted.value).toMatchObject({ status: 'supported', expertConfirmation: false,
      procedureChecks: f.checkResult.procedureChecks })
  } finally { await f.cleanup() }
})

test.each([false, true])('checkpointed review assembles exact legacy/procedure targets without full tool output (procedure=%s)', async modern => {
  const f = await fixture(false, undefined, modern)
  try {
    const worker = await checkpointWorker(f)
    expect((await worker.run('tacit_report', { state: 'ready', summary: 'Not yet submitted' })).isError).toBe(true)
    const parts = [...f.checkResult.checks.map(value => ({ section: 'checks', value })),
      ...(f.checkResult.procedureChecks ?? []).map(value => ({ section: 'procedureChecks', value }))]
    let revision = 0
    for (let index = 0; index < parts.length; index += 6) {
      const saved = await worker.run('tacit_skill_check_save_batch', { key: 'chunk-' + index, expectedRevision: revision, parts: parts.slice(index, index + 6) })
      expect(saved.isError, JSON.stringify(saved)).toBe(false)
      const summary = saved.value as { revision: number; totalMissing: number }
      revision = summary.revision
      expect(JSON.stringify(saved)).not.toContain('合成原文支持核对条件')
      expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(18000)
    }
    const summary = await worker.run('tacit_skill_check_draft', {})
    expect(summary.value).toMatchObject({ totalMissing: 0, revision })
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_check')).toHaveLength(0)
    const committed = await worker.run('tacit_skill_check_commit', { key: 'finalize', expectedRevision: revision })
    expect(committed.isError, JSON.stringify(committed)).toBe(false)
    expect(committed.value).toMatchObject({ kind: 'skill_check', status: 'supported' })
    expect((await worker.run('tacit_skill_check_commit', { key: 'finalize', expectedRevision: revision })).value).toEqual(committed.value)
    const result = f.repository.revisions('case').find(r => r.kind === 'skill_check')!
    expect(result.value).toMatchObject({ modelTransport: 'injected_or_unknown', expertConfirmation: false, checks: f.checkResult.checks })
    expect((await worker.run('tacit_report', { state: 'ready', summary: 'Protocol submission complete, not release' })).isError).toBe(false)
  } finally { await f.cleanup() }
})

test('review checkpoint batches enforce CAS, atomicity, bounded arguments, idempotency and explicit replacement', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const w = await checkpointWorker(f), context = () => f.repository.context(w.binding.sessionId, 'fixture', 'check_skill')
    const part = { section: 'checks' as const, value: f.checkResult.checks[0]! }
    const command = { key: 'first', expectedRevision: 0, parts: [part] }
    const first = saveSkillCheckBatch(f.repository, f.root, context(), command)
    expect(saveSkillCheckBatch(f.repository, f.root, context(), command).id).toBe(first.id)
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { ...command, parts: [{ ...part, value: { ...part.value, rationale: 'Changed input with same key' } }] })).toThrow('idempotency')
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { ...command, key: 'stale' })).toThrow('conflict')
    const corrected = { ...part, value: { ...part.value, verdict: 'insufficient' as const, scopeSupported: false, rationale: 'Counterexample unresolved; retain the negative review', gaps: ['Scope not established'] } }
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'rollback', expectedRevision: 1,
      parts: [corrected, { section: 'procedureChecks', value: { ...f.checkResult.procedureChecks![0], targetId: 'foreign-target' } }] })).toThrow('Unknown')
    expect(readSkillCheckDraft(f.repository, f.root, context(), 'checks', part.value.ruleId)).toMatchObject({ revision: 1, entry: part.value })
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'duplicate', expectedRevision: 1, parts: [corrected, corrected] })).toThrow('duplicate')
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'too-many', expectedRevision: 1, parts: Array(7).fill(part) })).toThrow()
    const large = { ...part, value: { ...part.value, gaps: Array(10).fill('x'.repeat(4000)) } }
    expect(() => saveSkillCheckBatch(f.repository, f.root, context(), { key: 'too-large', expectedRevision: 1, parts: [large] })).toThrow('32000')
    const second = saveSkillCheckBatch(f.repository, f.root, context(), { key: 'correct', expectedRevision: 1, parts: [corrected] })
    expect(second.revision).toBe(2); expect(f.repository.revision(first.id)?.value).toEqual(first.value)
    expect(readSkillCheckDraft(f.repository, f.root, context(), 'checks', part.value.ruleId)).toMatchObject({ revision: 2, entry: corrected.value })
    expect(() => commitSkillCheckDraft(f.repository, f.root, context(), 'stale-commit', 1)).toThrow('conflict')
    expect(() => commitSkillCheckDraft(f.repository, f.root, context(), 'missing', 2)).toThrow('every exact procedure')
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_check')).toHaveLength(0)
  } finally { await f.cleanup() }
})

test('checkpoints need independently delivered context/evidence and cannot be used after revocation', async () => {
  const f = await fixture()
  try {
    const w = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    const part = { section: 'checks', value: f.checkResult.checks[0] }
    const command = { key: 'save', expectedRevision: 0, parts: [part] }
    expect((await w.run('tacit_skill_check_save_batch', command)).isError).toBe(true)
    let offset: number | null = 0
    do { const page = await w.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as { nextOffset: number | null }).nextOffset } while (offset !== null)
    await w.run('tacit_read', { sourceId: 'source', regionId: 'r' }); const unknown = w.deliver({ unknown: true })
    expect((await w.run('tacit_skill_check_save_batch', command)).isError).toBe(true)
    f.ledger.authorizeUnknownRetry(unknown, 'fixture human', 'Synthetic explicit recovery')
    w.deliver()
    expect((await w.run('tacit_skill_check_save_batch', command)).isError).toBe(false)
    f.repository.revoke(w.binding.mandateId)
    expect((await w.run('tacit_skill_check_draft', {})).isError).toBe(true)
    expect((await w.run('tacit_skill_check_save_batch', command)).isError).toBe(true)
    expect((await w.run('tacit_skill_check_commit', { key: 'commit', expectedRevision: 1 })).isError).toBe(true)
  } finally { await f.cleanup() }
})

test('saved negative verdict survives unknown call, repository reconstruction and same Session Assignment continuation', async () => {
  const f = await fixture()
  try {
    const w = await checkpointWorker(f), negative = { ...f.checkResult.checks[0]!, verdict: 'insufficient' as const,
      scopeSupported: false, gaps: ['Synthetic core premise unresolved'], rationale: 'Truthful negative result; no attempt to obtain support' }
    const saved = await w.run('tacit_skill_check_save_batch', { key: 'negative', expectedRevision: 0, parts: [{ section: 'checks', value: negative }] })
    expect(saved.isError).toBe(false)
    const unknown = w.deliver({ unknown: true })
    f.runtime.engine.report(w.ticket.id, { state: 'failed', summary: 'Synthetic upstream stream ended after earlier checkpoint' })
    f.runtime.engine.turnEnded(w.ticket.id, w.binding.assignmentId)
    f.ledger.authorizeUnknownRetry(unknown, 'fixture human', 'Synthetic explicit recovery only')
    f.runtime.engine.retryTicket(w.ticket.id)
    expect(() => readSkillCheckDraft(f.repository, f.root, { ...w.binding, idempotencyKey: 'inactive' })).toThrow('No active')
    const assignment = f.store.tickets.get(w.ticket.id)!.assignments.at(-1)!
    expect(assignment.id).not.toBe(w.binding.assignmentId)
    const binding = { ...w.binding, assignmentId: assignment.id }
    f.repository.bind(binding); f.runtime.engine.assignmentStarted(w.ticket.id, assignment.id)
    const restored = new DomainRepository(f.store, { enqueue() {} } as never)
    const context = restored.context(binding.sessionId, 'resumed', 'check_skill')
    expect(readSkillCheckDraft(restored, f.root, context, 'checks', negative.ruleId)).toMatchObject({ revision: 1, entry: negative })
    const submitted = commitSkillCheckDraft(restored, f.root, context, 'negative-final', 1)
    expect(submitted.value).toMatchObject({ status: 'needs_evidence', checks: [negative], expertConfirmation: false })
    expect(f.ledger.call(unknown)).toMatchObject({ state: 'unknown', retryAuthorization: { actor: 'fixture human' } })
    const other = await f.launch(f.commands.requestSkillCheck({ ...f.checkRaw, key: 'another' }), 'skill.check_requested', 'skill_checker')
    const fresh = readSkillCheckDraft(restored, f.root, restored.context(other.binding.sessionId, 'other', 'check_skill'))
    expect(fresh).toMatchObject({ revision: 0, totalMissing: 1 })
    expect(() => commitSkillCheckDraft(restored, f.root, restored.context(other.binding.sessionId, 'other', 'check_skill'), 'borrow', 1)).toThrow('conflict')
  } finally { await f.cleanup() }
})

test('checkpoint commit preserves v3 inference gates and only corrects the affected saved rule', async () => {
  const f = await fixture(false, prepareDiscovery, true)
  try {
    const w = await checkpointWorker(f)
    const parts = [...f.checkResult.checks.map(value => ({ section: 'checks', value })),
      ...f.checkResult.procedureChecks!.map(value => ({ section: 'procedureChecks', value }))]
    let revision = 0
    for (let i = 0; i < parts.length; i += 6) {
      const result = await w.run('tacit_skill_check_save_batch', { key: 'v3-' + i, expectedRevision: revision, parts: parts.slice(i, i + 6) })
      expect(result.isError).toBe(false); revision = (result.value as { revision: number }).revision
    }
    expect((await w.run('tacit_skill_check_draft', {})).value).toMatchObject({ totalMissing: 0 })
    const rejected = await w.run('tacit_skill_check_commit', { key: 'not-supported-yet', expectedRevision: revision })
    expect(rejected.isError).toBe(true)
    expect(f.repository.revisions('case').some(r => r.kind === 'skill_check')).toBe(false)
    const knowledgeRevisionId = f.spec.rules[0]!.knowledgeRevisionIds[0]!
    const rule = { ...f.checkResult.checks[0]!, reasoningAssessments: [{ knowledgeRevisionId, assessment: assessmentFixture() }] }
    const saved = await w.run('tacit_skill_check_save_batch', { key: 'v3-exact-correction', expectedRevision: revision, parts: [{ section: 'checks', value: rule }] })
    expect(saved.isError).toBe(false); revision = (saved.value as { revision: number }).revision
    const committed = await w.run('tacit_skill_check_commit', { key: 'v3-final', expectedRevision: revision })
    expect(committed.isError, JSON.stringify(committed)).toBe(false)
    const result = f.repository.revision((committed.value as { revisionId: string }).revisionId)!
    expect(result.value).toMatchObject({ status: 'supported', discoveryPolicy: 'evidence-discovery.v1', checkpointRevisionId: (saved.value as { revisionId: string }).revisionId })
    expect(f.repository.revision((result.value as { checkpointRevisionId: string }).checkpointRevisionId)?.kind).toBe('skill_check_draft')
    expect(skillQualification(f.repository, 'case', f.candidate.id).realModelEvidence).toBe(false)
    expect((await w.run('tacit_skill_check_save_batch', { key: 'after-final', expectedRevision: revision, parts: [{ section: 'checks', value: rule }] })).isError).toBe(true)
  } finally { await f.cleanup() }
})

// Synthetic protocol inputs only; these tests do not claim real business evidence.
test('gap handling pins labeled simulation into the exact consumer input and result, with no new evidence authority', async () => {
  const f = await fixture(false, undefined, true)
  try {
    const gapHandling = { schema: 'deeptacit.trial-gap-handling.v1' as const, gaps: [{
      id: 'missing-instance', missing: '缺少本次实例条件', impact: '只影响实例路径', blocking: true,
      capabilityKeys: ['check'], inputKeys: ['condition'], resolution: 'simulated' as const,
      simulation: { material: '模拟条件为真，仅走条件分支', basis: '工程演练假设，不是业务原件', assumptions: ['真实条件仍未知'] },
      realEvidenceNeeded: '授权消息中的本次条件原文及适用版本',
    }] }
    const before = JSON.stringify(f.repository.revision(f.knowledge.id))
    const raw = { key: 'gap-trial', caseId: 'case', actor: 'human', candidateRevisionId: f.candidate.id,
      expectedDigest: f.candidate.digest, mode: 'loaded' as const, input: '验证不完整输入下的有限条件分析', gapHandling }
    const request = f.commands.requestSkillTrial(raw)
    expect(f.commands.requestSkillTrial(raw).id).toBe(request.id)
    expect(request.value).toMatchObject({ gapHandling })
    expect((request.value as { input: string }).input).toContain('模拟补位，待真实材料核验')
    const consumed = await f.consume(request.id)
    const context = await consumed.worker.run('tacit_skill_trial_context', {})
    expect(context.value).toMatchObject({ gapHandling })
    expect(consumed.revision.value).toMatchObject({ gapHandling, status: 'unassessed', expertConfirmation: false })
    expect(JSON.stringify(f.repository.revision(f.knowledge.id))).toBe(before)
    expect(skillSection(f.repository, 'case', 'csrf')).toContain('模拟补位验证，待真实依据')
    // Neither unrelated capabilities nor invented inputs can be used to route a gap.
    expect(() => f.commands.requestSkillTrial({ ...raw, key: 'bad-input', gapHandling: { ...gapHandling,
      gaps: [{ ...gapHandling.gaps[0], inputKeys: ['invented'] }] } })).toThrow(/selected capability inputs/)
    const { requestSkillTrial } = await import('../src/tacit/skills/trials.ts')
    expect(() => requestSkillTrial(f.repository, f.root, { ...raw, key: 'holdout-injection' },
      { suiteRevisionId: 'frozen', scenarioId: 'secret', repetition: 1 })).toThrow(/Frozen evaluation inputs/)
  } finally { await f.cleanup() }
})

test('completed review context routes exact missing targets without rereading the full handoff or inheriting original-read evidence', async () => {
  const f = await fixture(false, f => {
    f.spec.rules[0]!.exceptions = Array.from({ length: 10 }, (_, i) => '合成例外' + i + '。'.repeat(800))
  }, true)
  try {
    const worker = await f.launch(f.commands.requestSkillCheck(f.checkRaw), 'skill.check_requested', 'skill_checker')
    const payload = skillReviewPayload(f.repository, f.root, worker.binding as never), originalDigest = domainDigest(payload)
    expect(JSON.stringify(payload).length).toBeGreaterThan(12000)
    let offset: number | null = 0
    do { const page = await worker.run('tacit_skill_check_context', { view: 'payload', offset, limit: 6000 }); offset = (page.value as { nextOffset: number | null }).nextOffset } while (offset !== null)
    worker.deliver()
    const summary = (await worker.run('tacit_skill_check_context', {})).value as any
    expect(summary.progress.complete).toBe(true)
    expect(summary.retrieval).toBeNull()
    expect(summary.nextAction.tool).toBe('tacit_skill_check_draft')
    const draft = (await worker.run('tacit_skill_check_draft', {})).value as any
    const missing = draft.missing[0], chunks: string[] = []; offset = 0
    do {
      const result = await worker.run('tacit_skill_check_target', { section: missing.section, id: missing.id, offset, limit: 6000 })
      expect(result.isError).toBe(false)
      const page = result.value as { text: string; nextOffset: number | null }; chunks.push(page.text); offset = page.nextOffset
    } while (offset !== null)
    const target = JSON.parse(chunks.join(''))
    expect(target.target.id).toBe(missing.id)
    expect(target.candidateRevisionId).toBe(f.candidate.id)
    expect(target.sourceRevisions).toHaveLength(1)
    expect(target.sourceRevisions.every((item: { sourceId: string }) => item.sourceId === 'source')).toBe(true)
    expect((await worker.run('tacit_skill_check_target', { section: 'checks', id: 'foreign-rule' })).isError).toBe(true)
    expect(domainDigest(skillReviewPayload(f.repository, f.root, worker.binding as never))).toBe(originalDigest)
    worker.deliver()
    // Target navigation cannot count as independently reading a business original.
    expect((await worker.run('tacit_skill_check_submit', f.checkResult)).isError).toBe(true)
    expect(f.store.db.prepare("SELECT COUNT(*) n FROM tacit_read_receipt WHERE json_extract(value,'$.sessionId')=?").get(worker.binding.sessionId)!.n).toBe(0)
  } finally { await f.cleanup() }
})
