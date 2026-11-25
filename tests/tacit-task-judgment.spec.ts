/** Synthetic engineering data only, never a real consumer trial or business judgment. */
import { test, expect } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MessageId, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { bytesHash } from '../src/tacit/ingest/index.ts'
import { requestTaskJudgment, taskJudgmentInput, taskJudgmentPayload, submitTaskJudgment } from '../src/tacit/skills/task-judgment.ts'
import { readTaskResource } from '../src/tacit/skills/task-workspace.ts'
import { observeSkillReviewInput } from '../src/tacit/skills/review-delivery.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import type { DomainToolContext, TaskBinding } from '../src/tacit/domain/contracts.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'

async function fixture(large = false) {
  const f = skillFixture(), files: any[] = [], requestIds: string[] = [], trials: string[] = [], arms: any[] = []
  f.ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 100, maxInputTokens: 1000000, maxOutputTokens: 1000000, maxTotalTokens: 1000000 })
  const oldRequest = f.write('old-author-request', 'skill_request', { lineageId: 'same' }), newRequest = f.write('new-author-request', 'skill_request', { lineageId: 'same' })
  const old = f.write('old-candidate', 'skill_candidate', { requestRevisionId: oldRequest.id }), next = f.write('new-candidate', 'skill_candidate', { requestRevisionId: newRequest.id })
  for (const [index, label] of ['A', 'B', 'C'].entries()) {
    const sessionId = 'consumer-' + label, request = f.write('consumer-request-' + label, 'skill_trial_request', { mode: index ? 'loaded' : 'baseline',
      input: 'same synthetic task', taskWorkspaceRevisionId: 'fixed-consumer-workspace', snapshotPolicy: 'pinned-package-comparison.v1', candidateRevisionId: index === 2 ? next.id : old.id })
    requestIds.push(request.id)
    const content = '# 合成成果 ' + label, blob = join(f.root, label + '.md'); writeFileSync(blob, content)
    const hash = bytesHash(Buffer.from(content)), path = 'arms/' + label + '/result.md'
    const artifact = f.repository.write({ key: 'output-' + label, caseId: 'case', objectId: 'output-' + label, kind: 'artifact', expectedRevision: 0,
      actor: sessionId, origin: 'agent', inputSnapshot: 'fixed', value: { schema: 'deeptacit.consumer-task-output.v1', requestRevisionId: request.id, path: 'result.md', digest: hash, blob } })
    files.push({ path, material: { hash, blob, kind: 'md', warnings: large ? ['合成解析覆盖说明'.repeat(1800)] : [], regions: [{ locator: 'line:1', text: content }] } })
    f.ledger.reserve({ callId: 'consumer-model-' + label, caseId: 'case', budgetId: 'budget', sessionId }, 100, 100, 100)
    f.ledger.dispatch('consumer-model-' + label, 'fixture', 'fixture', { transport: 'network', protocol: 'responses', endpoint: 'https://fixture.example.com/v1/responses', digest: domainDigest(label), policyEvents: [] })
    f.ledger.settle('consumer-model-' + label, 10, 10, { digest: domainDigest(label), tools: [] })
    const trial = f.repository.write({ key: 'trial-' + label, caseId: 'case', objectId: 'trial-' + label, kind: 'skill_trial', expectedRevision: 0,
      actor: sessionId, origin: 'agent', inputSnapshot: 'fixed', value: { requestRevisionId: request.id, execution: { sessionId }, modelCallIds: ['consumer-model-' + label],
        programChecks: {}, output: content, taskExecution: { artifacts: [{ revisionId: artifact.id }] } } })
    trials.push(trial.id); arms.push({ label, trialRevisionId: trial.id, files: [{ path, artifactRevisionId: artifact.id }] })
  }
  const workspace = f.write('review-inputs', 'artifact', { schema: 'deeptacit.consumer-task-workspace.v1', model: { provider: 'fixture', model: 'fixture' },
    budget: { maxToolCalls: 100, maxElapsedMs: 60000 }, expectedOutputs: ['review.md'], files })
  const raw = { key: 'review', caseId: 'case', actor: 'human', workspaceRevisionId: workspace.id, arms,
    comparison: { schema: 'deeptacit.three-arm-comparison.v1', id: 'comparison', caseId: 'case', model: { provider: 'fixture', model: 'fixture' },
      baselineRequestRevisionId: requestIds[0], currentRequestRevisionId: requestIds[1], improvedRequestRevisionId: requestIds[2] } }
  const request = requestTaskJudgment(f.repository, raw), event = f.repository.event('evt-' + domainDigest([request.id, 'skill.judgment_requested']))!
  f.runtime.engine.receive(domainTrigger(event))
  const decision = await f.main('tacit_route', { triggerId: event.id, decision: 'accept', role: 'skill_judge', title: '不得带入的答案', reason: '合成路由测试' }) as { ticketId: string }
  const ticket = f.store.tickets.get(decision.ticketId)!, assignment = ticket.assignments.at(-1)!, intent = f.store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
  const binding: TaskBinding = { ...JSON.parse(String(intent.scope)), ticketId: ticket.id, assignmentId: assignment.id, sessionId: workerSessionId(ticket.id),
    caseId: 'case', mandateId: event.mandateId, role: 'skill_judge', inputSnapshot: String(intent.input_snapshot) }
  f.repository.bind(binding); f.runtime.engine.assignmentStarted(ticket.id, assignment.id)
  let serial = 0
  const deliver = (values: unknown[]) => {
    const callId = 'judge-model-' + ++serial
    f.ledger.reserve({ callId, caseId: 'case', budgetId: 'budget', sessionId: binding.sessionId, ticketId: ticket.id, assignmentId: assignment.id }, 100, 100, 100)
    f.ledger.dispatch(callId, 'fixture', 'fixture', { transport: 'network', protocol: 'responses', endpoint: 'https://fixture.example.com/v1/responses', digest: domainDigest(callId), policyEvents: [] })
    const outputs = values.map((value, index) => ({ toolCallId: 'tool-' + index, text: JSON.stringify(value) }))
    const options = { provider: 'fixture', model: 'fixture', sessionId: SessionId(binding.sessionId), messages: outputs.map(output => ({ id: MessageId(output.toolCallId), toolCallId: ToolCallId(output.toolCallId), role: 'tool',
      source: { kind: 'tool', callId: ToolCallId(output.toolCallId) }, content: [{ type: 'text', text: output.text }] })) } as GenerateOptions
    observeSkillReviewInput(f.repository, callId, options, outputs, context => taskJudgmentPayload(f.repository, context))
    f.ledger.settle(callId, 10, 10, { digest: domainDigest(callId), tools: [] })
  }
  const context = { ...binding, idempotencyKey: 'review' } as DomainToolContext
  const response = { key: 'review-result', summary: '合成诊断，非业务验收', arms: ['A', 'B', 'C'].map(label => ({ label, usable: false,
    checks: ['field_completeness', 'blank_attribution', 'video_row_link', 'time_types', 'deliverable_usability'].map(dimension => ({ dimension, verdict: 'unknown',
      rationale: '合成材料不足', quotes: [{ path: 'arms/' + label + '/result.md', quote: '# 合成成果 ' + label }], sourceLocators: ['line:1'], correction: '取得对应原始依据' })) })) }
  return { ...f, raw, request, context, event, workspace, files, deliver, response }
}

test('three-arm review requires exact files, independent role and successful full-page delivery; cannot create release scores', async () => {
  const f = await fixture()
  try {
    expect(() => requestTaskJudgment(f.repository, { ...f.raw, key: 'forged', arms: [{ ...f.raw.arms[0], files: f.raw.arms[1].files }, ...f.raw.arms.slice(1)] })).toThrow('exact frozen')
    const payload = taskJudgmentPayload(f.repository, f.context)
    expect(JSON.stringify(payload)).not.toContain('new-candidate')
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: f.context.sessionId } as never, f.store.tickets.get(f.context.ticketId)!)
    expect(tools.map(tool => tool.name)).toEqual(['tacit_skill_judgment_context', 'tacit_judgment_read', 'tacit_judgment_image', 'tacit_task_judgment_submit', 'tacit_report'])
    const contextTool = tools[0]!
    expect(await contextTool.execute(contextTool.schema.parse({}), f.runtime.lifetime)).toEqual(payload)
    f.deliver([payload])
    expect(() => submitTaskJudgment(f.repository, f.root, f.context, f.response)).toThrow('every exact business output page')
    f.deliver(f.files.map(file => readTaskResource(f.repository, 'case', f.workspace.id, file.path, 0)))
    const wrong = structuredClone(f.response); wrong.arms[0]!.checks[0]!.quotes[0]!.quote = '# 合成成果 B'
    expect(() => submitTaskJudgment(f.repository, f.root, f.context, wrong)).toThrow('that blind arm')
    const visual = structuredClone(f.response); visual.arms[0]!.checks[2]!.verdict = 'pass'
    expect(() => submitTaskJudgment(f.repository, f.root, f.context, visual)).toThrow('frame delivered')
    const result = submitTaskJudgment(f.repository, f.root, f.context, f.response)
    expect(result).toMatchObject({ kind: 'artifact', value: { releaseScore: false, humanMeasured: null, basis: 'independent_judgment_estimate' } })
    expect(f.repository.revisions('case').some(item => item.kind === 'skill_judgment')).toBe(false)
    f.repository.revoke('parent')
    expect(() => taskJudgmentInput(f.repository, 'case', f.request.id, f.event.mandateId)).toThrow('revoked')
  } finally { f.close() }
})

test('large reviewer handoffs resume exact missing pages instead of relying on truncated metadata', async () => {
  const f = await fixture(true)
  try {
    const tools = domainTools(f.runtime, f.repository, {} as never, { id: f.context.sessionId } as never, f.store.tickets.get(f.context.ticketId)!)
    const context = tools[0]!, read = (args: object) => context.execute(context.schema.parse(args), f.runtime.lifetime) as Promise<any>
    const summary = await read({}); expect(summary.valueOmitted).toBe(true); expect(summary.retrieval.arguments.offset).toBe(0)
    const pages = []; let offset: number | null = 0
    do { const page = await read({ view: 'payload', offset, limit: 6000 }); pages.push(page); offset = page.nextOffset } while (offset !== null)
    f.deliver(pages.slice(0, -1))
    const pending = await read({}); expect(pending.retrieval.arguments.offset).toBe(pages.at(-1)!.offset)
    f.deliver([pages.at(-1)!])
    expect((await read({})).retrieval).toBeNull()
    f.deliver(f.files.map(file => readTaskResource(f.repository, 'case', f.workspace.id, file.path, 0)))
    expect(submitTaskJudgment(f.repository, f.root, f.context, f.response).kind).toBe('artifact')
  } finally { f.close() }
})
