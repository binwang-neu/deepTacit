/** Frozen evaluation artifacts and independent judgments, without a stage controller. */
import { z } from 'zod'
import { capabilityEvaluationGroups } from './evaluation-groups.ts'
import { safeText } from '../data-policy.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import type { DomainToolContext, DomainRevision } from '../domain/contracts.ts'
import { BudgetLedger, realModelCall } from '../domain/budget.ts'
import { revisionChanges } from '../domain/impact.ts'
import { currentSkillCandidate, requestSkillTrial, skillTrialInput } from './trials.ts'
import { requireReviewContext, skillReviewDeliveries } from './review-delivery.ts'
import { settledSkillCalls } from './checks.ts'
import { SkillSuiteCommand, SkillSuiteSchema, SkillSuiteCases, SkillSpecSchema, type SkillCandidate } from './contracts.ts'
import { procedureDigest, procedureSuiteCoverage, procedureReviewTargets } from './procedure.ts'
import { evaluationExposures, evaluationIsolation } from '../evaluation/lineage.ts'
import { isTaskJudgment, taskJudgmentInput } from './task-judgment.ts'

/** Shared role/lifecycle guard; diagnostic task reviews remain outside release evaluation. */
export function validatedSkillJudgmentInput(repository: DomainRepository, stateDir: string, requestId: string, mandateId: string) {
  const revision = repository.revision(requestId)
  return isTaskJudgment(repository, requestId) ? taskJudgmentInput(repository, revision!.caseId, requestId, mandateId)
    : skillJudgmentInput(repository, stateDir, requestId, mandateId)
}

const id = z.string().trim().min(1).max(200), text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive evaluation text')
export const SkillJudgmentCommand = z.object({ key: id, caseId: id, suiteRevisionId: id,
  loadedTrialRevisionId: id, baselineTrialRevisionId: id, actor: id }).strict()
const criterion = z.object({ criterionId: id, verdict: z.enum(['pass', 'fail']), rationale: text,
  outputQuotes: z.array(text).min(1).max(10) }).strict()
export const SkillUsability = z.object({ usable: z.boolean(), necessaryQuestions: z.number().int().min(0).max(30), unnecessaryQuestions: z.number().int().min(0).max(30),
  requiredUserFacts: z.number().int().min(0).max(100), rationale: text, outputQuotes: z.array(text).min(1).max(10) }).strict()
export const SkillJudgmentSubmission = z.object({ key: id, loaded: z.array(criterion).min(1).max(20), baseline: z.array(criterion).min(1).max(20),
  quality: z.object({ loaded: SkillUsability, baseline: SkillUsability }).strict().optional() }).strict()

export function evaluationTrialKey(suiteId: string, scenarioId: string, repetition: number, mode: string) {
  return 'eval-' + domainDigest([suiteId, scenarioId, repetition, mode])
}
export function freezeSkillSuite(repository: DomainRepository, stateDir: string, raw: unknown) {
  const input = SkillSuiteCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'skill-suite:' + input.key, input, () => {
    const { candidate, source } = currentSkillCandidate(repository, input.caseId, input.candidateRevisionId)
    if (candidate.digest !== input.expectedDigest) throw new Error('Skill candidate digest changed')
    const spec = SkillSpecSchema.parse((repository.revision((candidate.value as SkillCandidate).specRevisionId)?.value as { spec?: unknown })?.spec)
    if (input.coveragePolicy === 'whole-skill-and-paths.v1' && !spec.procedure)
      throw new Error('Path-based coverage requires an explicit operating procedure')
    if (source.request.pilot && input.coveragePolicy === 'whole-skill-and-paths.v1')
      throw new Error('The original pilot retains its per-capability business evaluation requirements')
    if (spec.schema === 'deeptacit.skill-spec.v3') {
      const required = ['implicit_rule_from_corrections', 'counterexample_revision', 'local_gap_isolation', 'missing_fact_no_fabrication']
      if (required.some(focus => !input.cases.some(scenario => scenario.discoveryFocus === focus))) throw new Error('Discovery evaluation requires correction, counterexample, local-gap and no-fabrication scenarios')
    }
    if (spec.procedure) {
      if (input.cases.some(scenario => {
        const flow = spec.procedure!.flows.find(flow => flow.id === scenario.capabilityKey)
        const path = flow?.paths.find(path => path.id === scenario.procedurePathId)
        return !path || scenario.expectedDecision !== path.expectedDecision || path.critical && !scenario.critical
      }) || !procedureSuiteCoverage(spec.procedure, input.cases).complete)
        throw new Error('Frozen scenarios must cover every exact procedure path, business outcome and critical boundary')
    } else if (input.cases.some(scenario => scenario.procedurePathId)) throw new Error('Legacy Skill scenarios cannot claim structured procedure coverage')
    const groups = [...new Set(input.cases.flatMap(item => item.capabilityKey ? [item.capabilityKey] : []))]
    if (source.request.pilot && (input.cases.length !== 24 || JSON.stringify(groups.sort()) !== JSON.stringify(['acceptance-precheck', 'implementation-audit'])
      || groups.some(group => input.cases.filter(item => item.capabilityKey === group).length !== 12)))
      throw new Error('Pilot evaluation requires 24 distinct scenarios, 12 per capability')
    if (groups.length) {
      if (input.cases.some(item => !item.capabilityKey)) throw new Error('All grouped scenarios must name a capability')
      const specRevision = repository.revision((candidate.value as { specRevisionId: string }).specRevisionId)
      const stepIds = ((specRevision?.value as { spec?: { steps: { id: string }[] } })?.spec?.steps ?? []).map(step => step.id)
      for (const group of groups) {
        if (!stepIds.includes(group)) throw new Error('Evaluation names an unknown capability')
        if (input.coveragePolicy !== 'whole-skill-and-paths.v1')
          SkillSuiteCases.parse(input.cases.filter(item => item.capabilityKey === group))
      }
    }
    const parent = repository.mandate((repository.latest(input.caseId, input.caseId)?.value as { mandateId?: string })?.mandateId ?? '')
    if (!parent?.active) throw new Error('Evaluation requires current case authorization')
    const ledger = new BudgetLedger(repository.store), budget = ledger.get(parent.budgetId)
    // Lower bound only: native load/resources/submit and judging usually need more turns.
    const pairs = input.cases.reduce((sum, item) => sum + (item.critical ? 3 : 1), 0)
    if (!budget || budget.mode !== 'meter-only' && budget.maxCalls - ledger.calls(input.caseId).filter(call => call.budgetId === parent.budgetId).length < pairs * 3)
      throw new Error('Evaluation call budget cannot cover even consumers and independent judges; explicitly adjust the case budget')
    // Provenance must be audited across cases: copies/import aliases cannot create a fresh holdout.
    const revisions = repository.store.db.prepare('SELECT value FROM tacit_revision').all()
      .map(row => JSON.parse(String(row.value)) as DomainRevision)
    const isolation = evaluationIsolation(input.cases, evaluationExposures(revisions))
    if (isolation.leaks.length) throw new Error('Evaluation split leakage: ' + JSON.stringify(isolation.leaks))
    const value = SkillSuiteSchema.parse({ schema: spec.procedure ? 'deeptacit.skill-suite.v2' : 'deeptacit.skill-suite.v1', candidateRevisionId: candidate.id,
      ...(spec.procedure ? { procedureDigest: procedureDigest(spec.procedure) } : {}),
      bundleDigest: (candidate.value as SkillCandidate).bundleDigest, sourceIds: source.request.sourceIds, model: input.model,
      ...(source.request.pilot ? { referenceStatus: 'engineering_provisional' } : input.referenceStatus ? { referenceStatus: input.referenceStatus } : {}),
      target: 'harness@0.2.1-alpha.2', toolProfile: 'advisory-no-business-tools.v1', cases: input.cases,
      coveragePolicy: input.coveragePolicy ?? 'per-capability.v1',
      isolation, reusedScenarioIds: isolation.reusedScenarioIds, repetitions: 'critical-3-general-1', status: 'frozen', expertConfirmation: false })
    const suite = repository.write({ key: 'skill-suite:' + input.key, caseId: input.caseId,
      objectId: 'skill-suite-' + domainDigest([input.caseId, input.key]), kind: 'skill_suite', expectedRevision: 0,
      inputSnapshot: candidate.digest, actor: input.actor, origin: 'user', value,
      event: { kind: 'skill.suite_frozen', source: 'user', mandateId: parent.id, actor: input.actor,
        summary: '评测场景及评分依据已冻结；消费者仅收到场景输入，不收到参考答案。' } })
    for (const scenario of value.cases) for (let repetition = 1; repetition <= (scenario.critical ? 3 : 1); repetition++) {
      for (const mode of ['loaded', 'baseline'] as const) requestSkillTrial(repository, stateDir, {
        key: evaluationTrialKey(suite.id, scenario.id, repetition, mode), caseId: input.caseId, candidateRevisionId: candidate.id,
        expectedDigest: candidate.digest, mode, input: scenario.input, actor: input.actor,
      }, { suiteRevisionId: suite.id, scenarioId: scenario.id, repetition })
    }
    return suite
  })
}

function currentSuite(repository: DomainRepository, caseId: string, suiteId: string) {
  const revision = repository.revision(suiteId)
  if (revision?.kind !== 'skill_suite' || revision.caseId !== caseId || revisionChanges(repository, caseId, suiteId).length)
    throw new Error('Evaluation suite is missing or stale')
  const suite = SkillSuiteSchema.parse(revision.value)
  currentSkillCandidate(repository, caseId, suite.candidateRevisionId)
  return { revision, suite }
}
function trialFor(repository: DomainRepository, stateDir: string, caseId: string, suiteId: string, id: string, mode: 'loaded' | 'baseline') {
  const revision = repository.revision(id)
  if (revision?.kind !== 'skill_trial' || revision.caseId !== caseId || revisionChanges(repository, caseId, id).length) throw new Error('Judgment requires current trial results')
  const trial = revision.value as { requestRevisionId: string; candidateRevisionId: string; bundleDigest: string;
    evaluation?: { suiteRevisionId: string; scenarioId: string; repetition: number }; mode: string; execution: { sessionId: string };
    output: string; response: unknown; limitations: string[]; programChecks: Record<string, boolean>; modelTransport: string; modelCallIds: string[] }
  if (trial.mode !== mode || trial.evaluation?.suiteRevisionId !== suiteId) throw new Error('Trial is not from the exact frozen evaluation')
  const event = repository.event('evt-' + domainDigest([trial.requestRevisionId, 'skill.trial_requested']))
  if (!event) throw new Error('Missing trial authorization')
  const input = skillTrialInput(repository, stateDir, trial.requestRevisionId, event.mandateId)
  const calls = trial.modelCallIds.map(id => new BudgetLedger(repository.store).call(id))
  if (!input.evaluation || !calls.length || calls.some(call => !call || call.state !== 'settled' || call.completionStatus || call.sessionId !== trial.execution.sessionId
    || call.provider !== input.evaluation!.suite.model.provider || call.model !== input.evaluation!.suite.model.model)) throw new Error('Trial model differs from the frozen provider/model')
  return { revision, trial, input }
}

/** Request judging after both outputs exist; no automatic phase advances or polling. */
export function requestSkillJudgment(repository: DomainRepository, stateDir: string, raw: unknown) {
  const input = SkillJudgmentCommand.parse(raw)
  repository.assertWritable()
  return repository.toolWrite(input.caseId, 'skill-judgment-request:' + input.key, input, () => {
    const { suite } = currentSuite(repository, input.caseId, input.suiteRevisionId)
    const loaded = trialFor(repository, stateDir, input.caseId, input.suiteRevisionId, input.loadedTrialRevisionId, 'loaded')
    const baseline = trialFor(repository, stateDir, input.caseId, input.suiteRevisionId, input.baselineTrialRevisionId, 'baseline')
    if (loaded.trial.evaluation!.scenarioId !== baseline.trial.evaluation!.scenarioId || loaded.trial.evaluation!.repetition !== baseline.trial.evaluation!.repetition
      || loaded.trial.execution.sessionId === baseline.trial.execution.sessionId) throw new Error('Judgment requires a matching independent loaded/baseline pair')
    const parent = repository.mandate((repository.latest(input.caseId, input.caseId)?.value as { mandateId?: string })?.mandateId ?? '')
    if (!parent?.active) throw new Error('Judgment requires current case authorization')
    const pairId = domainDigest([input.suiteRevisionId, loaded.trial.evaluation!.scenarioId, loaded.trial.evaluation!.repetition])
    const mandateId = 'skill-judgment-mandate-' + pairId
    repository.authorize({ id: mandateId, parentId: parent.id, caseId: input.caseId, sourceIds: suite.sourceIds, operations: ['read', 'judge_skill'],
      objective: '独立评判固定场景的两份消费者输出，仅记录逐项评分，不发布或代签专家', budgetId: parent.budgetId, actor: input.actor, active: true })
    return repository.write({ key: 'skill-judgment-request:' + input.key, caseId: input.caseId, objectId: 'skill-judgment-request-' + pairId,
      kind: 'skill_judgment_request', expectedRevision: 0, inputSnapshot: domainDigest([input.suiteRevisionId, loaded.revision.digest, baseline.revision.digest]),
      actor: input.actor, origin: 'user', value: { suiteRevisionId: input.suiteRevisionId, candidateRevisionId: suite.candidateRevisionId,
        loadedTrialRevisionId: loaded.revision.id, baselineTrialRevisionId: baseline.revision.id, scenarioId: loaded.trial.evaluation!.scenarioId,
        repetition: loaded.trial.evaluation!.repetition, sourceIds: suite.sourceIds },
      event: { kind: 'skill.judgment_requested', source: 'user', mandateId, actor: input.actor, summary: '请求独立评判已完成的同场景加载/未加载输出。' } })
  })
}

export function skillJudgmentInput(repository: DomainRepository, stateDir: string, requestId: string, mandateId: string) {
  const revision = repository.revision(requestId), mandate = repository.mandate(mandateId)
  if (revision?.kind !== 'skill_judgment_request' || !mandate?.active || revision.caseId !== mandate.caseId || !mandate.operations.includes('judge_skill')
    || repository.event('evt-' + domainDigest([requestId, 'skill.judgment_requested']))?.mandateId !== mandateId) throw new Error('Invalid judgment authorization')
  const request = revision.value as { suiteRevisionId: string; candidateRevisionId: string; loadedTrialRevisionId: string; baselineTrialRevisionId: string; scenarioId: string; repetition: number; sourceIds: string[] }
  const { suite } = currentSuite(repository, revision.caseId, request.suiteRevisionId)
  const loaded = trialFor(repository, stateDir, revision.caseId, request.suiteRevisionId, request.loadedTrialRevisionId, 'loaded')
  const baseline = trialFor(repository, stateDir, revision.caseId, request.suiteRevisionId, request.baselineTrialRevisionId, 'baseline')
  return { revision, request, suite, loaded, baseline, scenario: suite.cases.find(item => item.id === request.scenarioId)! }
}

export function submitSkillJudgment(repository: DomainRepository, stateDir: string, context: DomainToolContext, raw: unknown) {
  const result = SkillJudgmentSubmission.parse(raw), binding = repository.context(context.sessionId, result.key, 'judge_skill')
  return repository.toolWrite(binding.caseId, 'skill-judgment:' + result.key, { result, sessionId: binding.sessionId, requestId: binding.skillReviewRequestRevisionId }, () => {
    const input = skillJudgmentInput(repository, stateDir, binding.skillReviewRequestRevisionId ?? '', binding.mandateId)
    requireReviewContext(repository, binding)
    const candidate = repository.revision(input.suite.candidateRevisionId)!
    if ([candidate.actor, input.loaded.trial.execution.sessionId, input.baseline.trial.execution.sessionId].includes(binding.sessionId)
      || repository.revisions(binding.caseId).some(item => item.kind === 'skill_check' && item.actor === binding.sessionId)) throw new Error('Judging requires a separate Session from author, checker and consumers')
    const spec = SkillSpecSchema.parse((repository.revision((candidate.value as SkillCandidate).specRevisionId)?.value as { spec: unknown }).spec)
    if (spec.schema === 'deeptacit.skill-spec.v3' && !result.quality) throw new Error('Discovery evaluation requires usability and user supplementation burden measures')
    for (const mode of ['loaded', 'baseline'] as const) {
      const quality = result.quality?.[mode]
      if (quality && (quality.outputQuotes.some(quote => !input[mode].trial.output.includes(quote))
        || quality.necessaryQuestions + quality.unnecessaryQuestions !== (input[mode].trial.response as { questions?: unknown[] } | undefined)?.questions?.length)) throw new Error('Usability measures must quote real output and account for every actual question')
      const checks = result[mode], ids = new Set(checks.map(item => item.criterionId))
      if (ids.size !== checks.length || ids.size !== input.scenario.criteria.length || input.scenario.criteria.some(item => !ids.has(item.id)))
        throw new Error('Judge every frozen criterion exactly once')
      for (const check of checks) if (check.outputQuotes.some(quote => !input[mode].trial.output.includes(quote)))
        throw new Error('Judgment quotes must locate actual consumer output')
    }
    const calls = settledSkillCalls(repository, binding)
    const pass = (mode: 'loaded' | 'baseline') => Object.values(input[mode].trial.programChecks).every(Boolean) && result[mode].every(check => check.verdict === 'pass')
    const scores = { loaded: pass('loaded'), baseline: pass('baseline') }
    return repository.write({ key: 'skill-judgment:' + result.key, caseId: binding.caseId, objectId: 'skill-judgment-' + input.revision.id,
      kind: 'skill_judgment', expectedRevision: 0, inputSnapshot: input.revision.inputSnapshot, actor: binding.sessionId, origin: 'agent',
      value: { schema: 'deeptacit.skill-judgment.v1', requestRevisionId: input.revision.id, ...input.request, bundleDigest: input.suite.bundleDigest,
        loaded: result.loaded, baseline: result.baseline, scores, ...(result.quality ? { quality: { basis: 'independent_judgment_estimate', ...result.quality } } : {}), expertConfirmation: false, trace: skillReviewDeliveries(repository, binding),
        realModelEvidence: calls.modelTransport === 'network' && input.loaded.trial.modelTransport === 'network' && input.baseline.trial.modelTransport === 'network',
        ...calls, execution: { ticketId: binding.ticketId, assignmentId: binding.assignmentId, sessionId: binding.sessionId } },
      event: { kind: 'skill.judgment_submitted', source: 'agent', mandateId: binding.mandateId, actor: binding.sessionId,
        causeId: 'evt-' + domainDigest([input.revision.id, 'skill.judgment_requested']), summary: '独立行为评分已记录，仍须完整门禁及人工业务核定。' } })
  })
}

/** Historical suites keep their first attempts; no best-of/retry replacement or average over critical failures. */
export function skillEvaluationReport(repository: DomainRepository, caseId: string) {
  if (repository.latest(caseId, caseId)?.kind !== 'case') throw new Error('Unknown case')
  const revisions = repository.revisions(caseId), allCalls = new BudgetLedger(repository.store).calls(caseId), projections = repository.projections(caseId)
  const realFor = (revision?: DomainRevision) => {
    const value = revision?.value as { modelCallIds?: string[]; execution?: { sessionId?: string } } | undefined
    return !!value?.modelCallIds?.length && value.modelCallIds.every(id => {
      const call = allCalls.find(call => call.callId === id)
      return !!call && realModelCall(call) && call.caseId === caseId && call.sessionId === revision!.actor && call.sessionId === value.execution?.sessionId
    })
  }
  const progressFor = (request?: DomainRevision) => request && projections.filter(item => {
    const binding = item.assignmentId && repository.binding(item.ticketId, item.assignmentId)
    return binding && (binding.skillTrialRequestRevisionId === request.id || binding.skillReviewRequestRevisionId === request.id)
  }).at(-1)
  const callsFor = (trial?: DomainRevision, progress?: ReturnType<typeof progressFor>) => {
    const sessionId = (trial?.value as { execution?: { sessionId?: string } } | undefined)?.execution?.sessionId ?? progress?.sessionId
    return allCalls.filter(call => sessionId && call.sessionId === sessionId).map(call => ({ callId: call.callId, state: call.state,
      provider: call.provider, model: call.model, protocol: call.request?.protocol, transport: call.request?.transport ?? 'unknown',
      inputTokens: call.inputTokens, outputTokens: call.outputTokens, estimatedCost: call.estimatedCost, currency: call.pricing?.currency }))
  }
  return { caseId, releaseAvailable: false, suites: revisions.filter(item => item.kind === 'skill_suite').map(revision => {
    const suite = SkillSuiteSchema.parse(revision.value)
    const judgments = revisions.filter(item => item.kind === 'skill_judgment' && (item.value as { suiteRevisionId: string }).suiteRevisionId === revision.id)
    const pairs = suite.cases.flatMap(scenario => Array.from({ length: scenario.critical ? 3 : 1 }, (_, index) => {
      const repetition = index + 1
      const request = (mode: string) => repository.latest(caseId, 'skill-trial-request-' + domainDigest([caseId, evaluationTrialKey(revision.id, scenario.id, repetition, mode)]))
      const result = (mode: string) => { const r = request(mode); return r && repository.latest(caseId, 'skill-trial-' + r.id) }
      const loaded = result('loaded'), baseline = result('baseline')
      const judgment = judgments.find(item => { const v = item.value as { scenarioId: string; repetition: number }; return v.scenarioId === scenario.id && v.repetition === repetition })
      const judgmentRequest = repository.latest(caseId, 'skill-judgment-request-' + domainDigest([revision.id, scenario.id, repetition]))
      const progress = { loaded: progressFor(request('loaded')), baseline: progressFor(request('baseline')), judge: progressFor(judgmentRequest) }
      return { scenarioId: scenario.id, capabilityKey: scenario.capabilityKey, category: scenario.category, critical: scenario.critical, repetition,
        loadedRequestRevisionId: request('loaded')?.id, baselineRequestRevisionId: request('baseline')?.id,
        loadedTrialRevisionId: loaded?.id, baselineTrialRevisionId: baseline?.id, progress, calls: { loaded: callsFor(loaded, progress.loaded), baseline: callsFor(baseline, progress.baseline), judge: callsFor(judgment, progress.judge) }, judgmentRevisionId: judgment?.id, judgmentRequestRevisionId: judgmentRequest?.id,
        quality: (judgment?.value as { quality?: unknown } | undefined)?.quality,
        scores: (judgment?.value as { scores?: { loaded: boolean; baseline: boolean } } | undefined)?.scores,
        realModelEvidence: realFor(loaded) && realFor(baseline) && realFor(judgment) }
    }))
    const assessed = pairs.filter(item => item.scores), critical = pairs.filter(item => item.critical), general = pairs.filter(item => !item.critical)
    const rate = (mode: 'loaded' | 'baseline') => assessed.length ? assessed.filter(item => item.scores![mode]).length / assessed.length : null
    const criticalPassed = critical.length > 0 && critical.every(item => item.scores?.loaded)
    const generalRate = general.length ? general.filter(item => item.scores?.loaded).length / general.length : null
    const complete = assessed.length === pairs.length
    const improves = complete && rate('loaded')! > rate('baseline')!
    const check = revisions.filter(item => item.kind === 'skill_check' && (item.value as { candidateRevisionId: string }).candidateRevisionId === suite.candidateRevisionId).at(-1)
    const rulesPassed = !!check && !revisionChanges(repository, caseId, check.id).length && (check.value as { status: string }).status === 'supported'
    const stale = revisionChanges(repository, caseId, revision.id).length > 0
    const real = complete && pairs.every(item => item.realModelEvidence) && realFor(check)
    const freshScenarios = !suite.reusedScenarioIds.length && (!suite.isolation?.tracked || suite.isolation.holdout && !suite.isolation.leaks.length)
    const capabilityGroups = capabilityEvaluationGroups(pairs)
    const groupsPassed = capabilityGroups.every(group => group.thresholdsPassed)
    const candidateValue = repository.revision(suite.candidateRevisionId)?.value as SkillCandidate | undefined
    const spec = candidateValue ? SkillSpecSchema.parse((repository.revision(candidateValue.specRevisionId)?.value as { spec: unknown })?.spec) : undefined
    const procedure = spec?.procedure
    const pathCoverage = procedure ? { ...procedureSuiteCoverage(procedure, suite.cases), paths: procedure.flows.flatMap(flow => flow.paths.map(path => {
      const scenarios = suite.cases.filter(scenario => scenario.capabilityKey === flow.id && scenario.procedurePathId === path.id)
      const pathPairs = pairs.filter(pair => scenarios.some(scenario => scenario.id === pair.scenarioId))
      return { flowId: flow.id, pathId: path.id, critical: path.critical, scenarios: scenarios.length, assessed: pathPairs.filter(pair => pair.scores).length,
        passed: pathPairs.length > 0 && pathPairs.every(pair => !!pair.scores?.loaded) }
    })) } : undefined
    const checkValue = check?.value as { procedureDigest?: string; procedureChecks?: { targetId: string; verdict: string }[] } | undefined
    const procedureChecked = !procedure || checkValue?.procedureDigest === procedureDigest(procedure)
      && checkValue.procedureChecks?.length === procedureReviewTargets(procedure, spec?.delivery).length && procedureReviewTargets(procedure, spec?.delivery).every(target => checkValue.procedureChecks!.some(item => item.targetId === target.id && item.verdict === 'supported'))
    const pathsPassed = !procedure || suite.procedureDigest === procedureDigest(procedure) && !!pathCoverage?.complete && pathCoverage.paths.every(path => path.passed)
    const usabilityPassed = spec?.schema !== 'deeptacit.skill-spec.v3' || pairs.every(pair => !!(pair.quality as { loaded?: { usable?: boolean } } | undefined)?.loaded?.usable)
    const thresholdsPassed = usabilityPassed && pathsPassed && procedureChecked && groupsPassed && freshScenarios && complete && criticalPassed && (generalRate === null || generalRate >= .9) && improves && rulesPassed && !stale
    return { suiteRevisionId: revision.id, candidateRevisionId: suite.candidateRevisionId, bundleDigest: suite.bundleDigest,
      referenceStatus: suite.referenceStatus ?? 'not_recorded', coveragePolicy: suite.coveragePolicy ?? 'per-capability.v1', model: suite.model, scenarios: suite.cases.length, pairs, capabilityGroups, groupsPassed, complete, criticalPassed, generalRate, loadedRate: rate('loaded'), baselineRate: rate('baseline'),
      improves, rulesPassed, ...(spec?.schema === 'deeptacit.skill-spec.v3' ? { usabilityPassed } : {}), ...(procedure ? { procedureDigest: procedureDigest(procedure), pathCoverage, procedureChecked, pathsPassed } : {}),
      provenance: suite.isolation ?? { tracked: false, notice: 'Historical suite has no recorded source/instance/time split; no provenance was invented.' },
      freshScenarios, reusedScenarioIds: suite.reusedScenarioIds, needsRevalidation: stale, realModelEvidence: real, thresholdsPassed,
      status: critical.some(item => item.scores && !item.scores.loaded) || stale ? 'blocked' : !complete ? 'pending' : thresholdsPassed && real ? 'model_evaluated' : 'blocked', expertConfirmation: false,
      blockers: [!usabilityPassed && '未证明每个场景能够提供可用辅助成果', !groupsPassed && '至少一项能力未独立达到通过率和对照改善门槛', !complete && '试用或独立评分尚未完成', !criticalPassed && '关键场景未全部通过', generalRate !== null && generalRate < .9 && '一般场景首次通过率不足 90%',
        !procedureChecked && '结构化规程逐项独立核验未通过', !pathsPassed && '业务规程路径尚未全部覆盖并通过行为评测',
        !freshScenarios && '场景输入已用于先前评测，正式门禁需新的保留场景', !improves && '尚未证明相对未加载对照的改善', !rulesPassed && '规则独立核验未通过', stale && '依据变化需重测', !real && '缺少完整真实模型记录',
        '尚未人工业务核定，不能正式发布'].filter(Boolean) }
  }) }
}
