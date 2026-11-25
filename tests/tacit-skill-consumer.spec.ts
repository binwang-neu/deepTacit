import { test, expect, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import Skills from '@deepseek-ai/dsh-skill'
import * as NativeSkill from '@deepseek-ai/dsh-tool-skill'
import { createScope } from '@deepseek-ai/dsh-scope'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { ToolCallId, MessageId, createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import { mountSkillConsumer } from '../src/tacit/skills/consumer.ts'
import { observeSkillInput, skillTrialTrace, skillTrialInput, skillTrialPackages, requiredSkillResources } from '../src/tacit/skills/trials.ts'
import { prepareDiscovery } from './fixtures/tacit/discovery.ts'
import type { DomainRevision, TaskBinding } from '../src/tacit/domain/contracts.ts'
import { invalidateDependents } from '../src/tacit/domain/impact.ts'
import { Store } from '../src/app/store.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { join } from 'node:path'
import { blockedTaskContinuations, continueBlockedTask, recoverDelegatedTask } from '../src/tacit/domain/skill-recovery.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { freezeTaskWorkspace } from '../src/tacit/skills/task-workspace.ts'
import { outbound } from '../src/tacit/data-policy.ts'
import { createHash } from 'node:crypto'

async function fixture(mode: 'loaded' | 'baseline' = 'loaded', scoped = false, delegated = false, task = false, nativeImages = false, portable = false, snapshot = false) {
  const f = skillFixture({ modern: scoped || portable })
  if (delegated) f.commands.delegate({ key: 'consumer-goal', caseId: 'case', expectedRevision: 1, message: '梳理合成条件并生成Skill', actor: 'human' })
  if (scoped) {
    prepareDiscovery(f)
    const others = Array.from({ length: 4 }, (_, index) => ({ ...f.spec.rules[0]!, id: 'other-rule-' + index,
      instruction: '无关能力的合成说明'.repeat(350) }))
    const flow = JSON.parse(JSON.stringify(f.spec.procedure!.flows[0]).replaceAll('["check-condition"]', JSON.stringify(others.map(rule => rule.id))))
    flow.id = 'other'
    f.spec.rules.push(...others)
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'other', ruleIds: others.map(rule => rule.id) })
    f.spec.procedure!.flows.push(flow)
  }
  if (portable) {
    Object.assign(f.input, { deliveryPolicy: 'deeptacit.skill-delivery-contract.v2' })
    f.spec.schema = 'deeptacit.skill-spec.v3'
    f.spec.delivery = { schema: 'deeptacit.skill-delivery-contract.v2', methods: [{ id: 'inspect-current', title: '核对当前输入',
      capabilityKeys: f.spec.steps.map(step => step.id), steps: [{ inspect: '合成条件输入', action: '逐项核对原值', record: '原值与未知影响' }] }],
      capabilities: f.spec.steps.map(step => ({ capabilityKey: step.id, use: 'interpretation', purpose: '解释合成输入', boundaries: ['仅合成测试'],
        inputs: step.inputKeys.map(inputKey => ({ inputKey, requiredWhen: '核对本条件', acquisition: 'supplied_materials', obtain: '读取合成输入', onMissing: 'limit_judgment', impact: '仅此条件' })),
        deliverables: step.outputKeys!.map(outputKey => ({ outputKey, title: '合成结果', format: 'table', filenameHint: 'result.md',
          fields: [{ key: 'result', label: '条件结果', fillFrom: '读取后填写', inputKeys: step.inputKeys, ruleIds: step.ruleIds, unknownState: '未知' }], acceptance: ['原值可核对'] })), completion: ['输出合成结果'] })) }
  }
  const author = await f.start(); await author.read(); const candidate = await author.propose()
  let taskWorkspaceRevisionId: string | undefined
  if (task) {
    const directory = join(f.root, 'agent-input'); mkdirSync(directory); writeFileSync(join(directory, 'task.md'), '合成任务：根据已给条文交付 result.md，局部未知不编造。')
    if (nativeImages) writeFileSync(join(directory, 'image.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=', 'base64'))
    const frozen = await freezeTaskWorkspace(f.repository, f.root, { key: 'task-fixture', caseId: 'case', directory, actor: 'human',
      model: { provider: 'injected', model: 'offline-model' }, budget: { maxToolCalls: 100, maxElapsedMs: 60000 }, expectedOutputs: ['result.md'] }, f.runtime.lifetime, [directory])
    taskWorkspaceRevisionId = frozen.id
  }
  const raw = { key: 'trial', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest, mode,
    ...(taskWorkspaceRevisionId ? { taskWorkspaceRevisionId } : {}),
    ...(snapshot ? { snapshotPolicy: 'pinned-package-comparison.v1' } : {}),
    ...(scoped ? { purpose: 'diagnostic', capabilityKeys: ['check'] } : {}), input: '合成流程，核对输入条件；缺少数据时追问。', actor: 'human' }
  const request = f.commands.requestSkillTrial(raw), event = f.repository.event('evt-' + domainDigest([request.id, 'skill.trial_requested']))!
  f.runtime.engine.receive(domainTrigger(event))
  const route = { triggerId: event.id, decision: 'accept', role: 'skill_consumer', title: '不应转入消费者的主 Agent 知识', reason: '不应转入消费者的推测答案' }
  const decision = await f.main('tacit_route', route) as { ticketId: string }, ticket = f.store.tickets.get(decision.ticketId)!, assignment = ticket.assignments.at(-1)!
  const intent = f.store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
  const binding: TaskBinding = { ...JSON.parse(String(intent.scope)), ticketId: ticket.id, assignmentId: assignment.id,
    sessionId: workerSessionId(ticket.id), caseId: 'case', mandateId: event.mandateId, role: 'skill_consumer', inputSnapshot: String(intent.input_snapshot) }
  f.repository.bind(binding)
  const ctx = new Context(); await ctx.plugin(SystemPrompt); await ctx.plugin(Tools); await ctx.plugin(Skills)
  ctx.reflect.provide('agents', {})
  ctx.reflect.provide('workingDirectory', { ensure: async () => f.root })
  ctx.skills.register({ name: 'host-private', description: '不得泄露的宿主技能', content: 'host secret instructions', source: 'runtime' })
  await ctx.plugin(NativeSkill)
  const attachmentSave = vi.fn(async (image: { data: Buffer; mediaType: string; name: string }) => ({
    attachmentId: 'sha256:' + createHash('sha256').update(image.data).digest('hex'), mediaType: image.mediaType,
  }))
  if (nativeImages) ctx.reflect.provide('attachments', { saveImage: attachmentSave } as never)
  const agent = { id: binding.sessionId, session: Session.create(SessionId(binding.sessionId)) } as Agent
  let scope!: ReturnType<typeof createScope>
  await ctx.inject(['tools', 'systemPrompt', 'skills'], injected => { scope = createScope(injected, agent) })
  // Production consumers isolate their Agent scope without injecting attachments.
  // Guard the fixture too: a parent Context's permissive provide must not hide
  // an accidental regression to agent.ctx.attachments in a host tool closure.
  const agentContext = nativeImages ? new Proxy(scope.ctx, { get(target, property, receiver) {
    if (property === 'attachments') throw new Error('cannot get property "attachments" without inject')
    return Reflect.get(target, property, receiver)
  } }) : scope.ctx
  Object.assign(agent, { ctx: agentContext })
  const dispose = await mountSkillConsumer(f.repository, f.root, agent, binding)
  const register = (configured: Context) => { for (const tool of domainTools(f.runtime, f.repository, configured, agent, ticket, nativeImages)) {
    agent.ctx.tools.register({ name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.schema),
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => JSON.parse(JSON.stringify(await tool.execute(tool.schema.parse(args), exec.signal, exec))) })
  }
  }
  if (nativeImages) await ctx.inject(['attachments'], register); else register(ctx)
  // Mirrors the shared Sessions allowlist. Local consumer tools remain visible; inherited host tools do not.
  agent.ctx.tools.restrict({ allow: [] })
  f.runtime.engine.assignmentStarted(ticket.id, assignment.id)
  let serial = 0
  const results: { callId: string; result: Awaited<ReturnType<typeof ctx.tools.execute>> }[] = []
  const run = async (name: string, args: unknown) => {
    const callId = 'tool-' + ++serial, result = await ctx.tools.execute({ agent, name, arguments: args, callId: ToolCallId(callId), signal: f.runtime.lifetime })
    results.push({ callId, result }); return result
  }
  f.ledger.configure({ id: 'budget', caseId: 'case', ...(f.ledger.get('budget')?.mode ? { mode: f.ledger.get('budget')!.mode } : {}), maxCalls: 100, maxInputTokens: 1000000, maxOutputTokens: 1000000, maxTotalTokens: 1000000 })
  const deliver = (state: 'settled' | 'unknown' = 'settled', messages?: GenerateOptions['messages'], imageHashes: string[] = []) => {
    const callId = 'test-model-' + ++serial
    f.ledger.reserve({ callId, caseId: 'case', budgetId: 'budget', sessionId: binding.sessionId, ticketId: ticket.id, assignmentId: assignment.id, eventId: event.id }, 1000, 1000, 1000)
    f.ledger.dispatch(callId, 'injected', 'offline-model', { transport: 'injected', protocol: 'responses', endpoint: 'https://offline.invalid', digest: domainDigest('fixture'), policyEvents: [], imageHashes })
    observeSkillInput(f.repository, callId, { sessionId: binding.sessionId, messages: messages ?? results.map(({ callId, result }) => ({ id: MessageId('message-' + callId), toolCallId: ToolCallId(callId), role: 'tool', source: { kind: 'tool-result', callId: ToolCallId(callId) }, content: result.content })) } as GenerateOptions, results.map(({ callId, result }) => ({ toolCallId: callId, text: outbound(result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')).value })))
    if (state === 'settled') f.ledger.settle(callId, 100, 100)
    else f.ledger.unknown(callId, { reason: 'injected timeout' })
    return callId
  }
  const load = async () => {
    expect((await run('skill', { name: f.spec.name })).isError).toBe(false)
    for (const path of ['references/business-rules.md', 'references/exceptions.md', 'templates/check-result.md']) expect((await run('tacit_skill_resource', { path })).isError).toBe(false)
  }
  const submit = () => run('tacit_skill_trial_submit', { key: 'result', output: '条件缺失，需追问；未执行生产操作', limitations: ['合成协议测试，不是业务评测'] })
  return { ...f, author, raw, request, event, route, ticket, binding, ctx, agent, run, deliver, load, submit, candidate, results, scope, attachmentSave,
    cleanup: async () => { dispose(); await scope.dispose(); await ctx.fiber.dispose(); f.close() } }
}

test('portable methods are actually readable through the native consumer tool and receive successful input receipts', async () => {
  const f = await fixture('loaded', false, false, false, false, true)
  try {
    await f.run('skill', { name: f.spec.name })
    const result = await f.run('tacit_skill_resource', { path: 'references/work-methods.md' })
    expect(result.isError).not.toBe(true)
    expect(JSON.stringify(result.value)).toContain('原值与未知影响')
    f.deliver()
    const trace = skillTrialTrace(f.repository, f.binding.sessionId)
    expect(trace.some(item => item.path === 'references/work-methods.md' && item.deliveries.some(call => call.state === 'settled'))).toBe(true)
  } finally { await f.cleanup() }
})

test('explicit historical comparison pins frozen task/package bytes but cannot qualify rules or survive authorization revocation', async () => {
  const f = await fixture('loaded', false, false, true, false, false, true)
  try {
    invalidateDependents(f.repository, 'case', [f.source.id], f.knowledge.id, '新的合成反证，历史包仅作对照')
    expect(skillTrialInput(f.repository, f.root, f.request.id, f.event.mandateId).bundle.manifest.name).toBe(f.spec.name)
    expect((await f.run('skill', { name: f.spec.name })).isError).toBe(false)
    expect(() => f.commands.requestSkillTrial({ ...f.raw, key: 'forged-qualification', purpose: 'restricted', capabilityKeys: ['check'] })).toThrow('without qualification')
    f.repository.revoke('parent')
    expect(() => skillTrialInput(f.repository, f.root, f.request.id, f.event.mandateId)).toThrow('revoked')
  } finally { await f.cleanup() }
})

test('frozen task visuals use the host injected attachment service, not the isolated Agent scope', async () => {
  const f = await fixture('baseline', false, false, true, true)
  try {
    expect(() => f.agent.ctx.attachments).toThrow(/without inject/)
    const result = await f.run('tacit_task_image', { path: 'image.png' })
    expect(result.isError, JSON.stringify(result)).toBe(false)
    const hash = createHash('sha256').update(f.attachmentSave.mock.calls[0]![0].data).digest('hex')
    expect(result.value).toMatchObject({ path: 'image.png', image: { attachmentId: 'sha256:' + hash } })
    expect(f.attachmentSave).toHaveBeenCalledTimes(1)
    // A fetched attachment or text-only model input is not visual consumption.
    f.deliver()
    expect(skillTrialTrace(f.repository, f.binding.sessionId).find(item => item.kind === 'task')!.deliveries).toEqual([])
    const successfulCall = f.deliver('settled', undefined, [hash])
    expect(skillTrialTrace(f.repository, f.binding.sessionId).find(item => item.kind === 'task')!.deliveries)
      .toEqual([expect.objectContaining({ callId: successfulCall, state: 'settled' })])
    expect(f.attachmentSave.mock.calls[0]).toMatchObject([{ name: 'image.png', mediaType: 'image/png', data: expect.any(Buffer) }])
    expect((await f.run('tacit_task_image', { path: '../outside.png' })).isError).toBe(true)
    expect((await f.run('tacit_task_image', { path: 'image.png', seconds: 1 })).isError).toBe(true)
    expect(f.attachmentSave).toHaveBeenCalledTimes(1)
  } finally { await f.cleanup() }
})

test('a frozen-task baseline reads only its inputs and submits actual local artifacts with independent execution receipts', async () => {
  const f = await fixture('baseline', false, false, true)
  try {
    const context = await f.run('tacit_skill_trial_context', {})
    expect(context.value).toMatchObject({ taskWorkspace: { expectedOutputs: ['result.md'] }, nativeImages: false })
    expect(JSON.stringify(context.value)).not.toContain('PRIVATE-REFERENCE')
    expect((await f.run('tacit_report', { state: 'progress', summary: '正在读取冻结任务' })).isError).toBe(false)
    expect(f.repository.latest('case', 'task-usage-' + f.request.id)!.value).toMatchObject({ toolCalls: ['tool-1', 'tool-2'], latestTool: 'tacit_report' })
    const read = await f.run('tacit_task_read', { path: 'task.md' }); expect(read.isError).toBe(false)
    expect((await f.run('tacit_task_read', { path: '../evaluator/answers.md' })).isError).toBe(true)
    expect((await f.run('tacit_task_image', { path: 'task.md' })).isError).toBe(true)
    const callId = f.deliver()
    expect(skillTrialTrace(f.repository, f.binding.sessionId).filter(item => item.kind === 'task')).toHaveLength(1)
    const file = await f.run('tacit_task_deliver', { key: 'file', path: 'result.md', content: '# 辅助交付\n\n制度认证未知；已有范围继续。' })
    expect(file.isError).toBe(false)
    const result = await f.run('tacit_skill_trial_submit', { key: 'result', output: 'result.md 已保存；不构成真实业务批准。', limitations: ['合成工程测试'], artifactRevisionIds: [(file.value as { revisionId: string }).revisionId] })
    expect(result.isError).toBe(false)
    const value = f.repository.latest('case', 'skill-trial-' + f.request.id)!.value as { taskExecution: { programChecks: unknown; reading: unknown[] } }
    expect(value.taskExecution.programChecks).toMatchObject({ requiredArtifactsSaved: true, fixedModel: true, realModelExecution: false })
    expect(value.taskExecution.reading).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'task.md', successfulCallIds: [callId] })]))
    expect(f.repository.revisions('case').some(item => item.kind === 'publication')).toBe(false)
  } finally { await f.cleanup() }
})

test('product consumer continuation validates the pinned trial request rather than comparing it to a material digest', async () => {
  const f = await fixture('loaded')
  try {
    f.runtime.engine.report(f.ticket.id, { state: 'blocked', summary: '试用输出提交校验受阻' })
    const plan = blockedTaskContinuations(f.runtime, f.repository, f.ledger, 'case').find(p => p.ticketId === f.ticket.id)!
    expect(plan).toBeDefined()
    expect(plan.blocked).toBeUndefined()
    const context = await f.run('tacit_skill_trial_context', {})
    expect(context.isError).toBe(false)
    expect(context.value).toMatchObject({ submissionRecorded: false, submissionPolicy: {
      schema: 'deeptacit.text-reference-policy.v2', revisionAssignmentKeys: expect.arrayContaining(['knowledgeRevisionId', 'materialRevisionId']),
      digestAssignmentKeys: expect.arrayContaining(['bundleDigest']) } })
    expect(JSON.stringify(context)).toContain('submit the saved output once')
    const input = { key: 'resume-consumer', caseId: 'case', ticketId: f.ticket.id, expectedDigest: plan.expectedDigest, actor: 'human' }
    const originalMandate = f.repository.mandate.bind(f.repository)
    const revoked = vi.spyOn(f.repository, 'mandate').mockImplementation(id => {
      const value = originalMandate(id)
      return value && id === f.binding.mandateId ? { ...value, active: false } : value
    })
    expect(() => continueBlockedTask(f.runtime, f.repository, f.ledger, input)).toThrow(/已变化/)
    revoked.mockRestore()
    continueBlockedTask(f.runtime, f.repository, f.ledger, input)
    expect(f.store.tickets.get(f.ticket.id)!.assignments).toHaveLength(2)
    expect(workerSessionId(f.ticket.id)).toBe(f.binding.sessionId)
    expect(f.repository.revision(f.request.id)).toEqual(f.request)
  } finally { await f.cleanup() }
})

test('a pending consumer retry restores its isolated catalog before binding, without granting execution authority', async () => {
  const f = await fixture('loaded')
  try {
    f.runtime.engine.report(f.ticket.id, { state: 'failed', summary: 'synthetic interruption before first context read' })
    const retried = f.runtime.engine.retryTicket(f.ticket.id), assignment = retried.assignments.at(-1)!
    expect(f.repository.binding(retried.id, assignment.id)).toBeUndefined()
    const before = f.store.db.prepare('SELECT count(*) n FROM tacit_task_binding').get()!.n
    const descriptor = f.repository.taskDescriptor(retried.id)!
    expect(descriptor).toMatchObject({ role: 'skill_consumer', skillTrialRequestRevisionId: f.request.id })
    const tools = domainTools(f.runtime, f.repository, f.ctx, f.agent, retried)
    expect(tools.map(tool => tool.name).sort()).toEqual(['tacit_report', 'tacit_skill_resource', 'tacit_skill_trial_context', 'tacit_skill_trial_submit'])
    expect(f.store.db.prepare('SELECT count(*) n FROM tacit_task_binding').get()!.n).toBe(before)
    const context = tools.find(tool => tool.name === 'tacit_skill_trial_context')!
    await expect(context.execute(context.schema.parse({}), f.runtime.lifetime)).rejects.toThrow(/No active authorized task/)
    // The original executor's beforeLaunch/start creates authority; catalog restoration alone does not.
    f.repository.bind({ ...f.binding, assignmentId: assignment.id })
    f.runtime.engine.assignmentStarted(retried.id, assignment.id)
    expect(await context.execute(context.schema.parse({}), f.runtime.lifetime)).toMatchObject({ mode: 'loaded', input: f.raw.input })
    f.repository.revoke(descriptor.mandateId)
    await expect(context.execute(context.schema.parse({}), f.runtime.lifetime)).rejects.toThrow(/No active authorized task/)
  } finally { await f.cleanup() }
})

test('a scoped native consumer closes reads over its actual subpackage, without requiring excluded capability pages', async () => {
  const f = await fixture('loaded', true)
  try {
    const input = skillTrialInput(f.repository, f.root, f.request.id, f.event.mandateId)
    const bundle = skillTrialPackages(f.repository, f.root, input)[0]!
    const context = await f.run('tacit_skill_trial_context', {})
    expect(input.request.consumerProtocol).toBe('deeptacit.consumer-output-contract.v1')
    expect(context.value).toMatchObject({ outputContract: { schema: input.request.consumerProtocol,
      completions: [{ flowId: 'check', completionId: 'reported', outputKeys: ['result'] }] } })
    expect(JSON.stringify(context.value)).not.toContain('PRIVATE-REFERENCE')
    const rules = bundle.files.find(file => file.path === 'references/business-rules.md')!.content
    expect(rules).not.toContain('无关能力的合成说明')
    expect(rules.length).toBeLessThan(8000)
    expect(input.bundle.files.find(file => file.path === 'references/business-rules.md')!.content.length).toBeGreaterThan(8000)
    expect((await f.run('skill', { name: f.spec.name })).isError).toBe(false)
    for (const path of requiredSkillResources(bundle)) {
      const content = bundle.files.find(file => file.path === path)!.content
      for (let offset = 0; offset < Math.max(1, content.length); offset += 8000)
        expect((await f.run('tacit_skill_resource', { path, offset })).isError).toBe(false)
    }
    f.deliver()
    const submitted = await f.submit()
    expect(submitted.isError, JSON.stringify(submitted)).toBe(false)
    expect((submitted.value as unknown as DomainRevision).value).toMatchObject({ eligibility: { purpose: 'diagnostic', capabilityKeys: ['check'] }, status: 'unassessed' })
  } finally { await f.cleanup() }
})

test('native Harness loader sees only the pinned skill, reads resources, and cannot reach host skills or original materials', async () => {
  const f = await fixture()
  try {
    expect(f.binding.sessionId).not.toBe(f.author.binding.sessionId)
    expect(f.ticket.title).toBe('技能隔离试用')
    const context = await f.run('tacit_skill_trial_context', {})
    expect(context.isError).toBe(false)
    const invalid = await f.run('tacit_report', { state: 'ready', summary: '尚未保存结果' })
    expect(invalid.isError).toBe(true)
    expect(invalid).not.toHaveProperty('concludesTurn')
    const progress = await f.run('tacit_report', { state: 'progress', summary: '继续核对' })
    expect(progress.isError).toBe(false)
    expect(progress).not.toHaveProperty('concludesTurn')
    expect(JSON.stringify(context)).not.toContain('knowledgeRevisionIds')
    expect((await f.run('skill', { name: 'host-private' })).isError).toBe(true)
    for (const name of ['tacit_materials', 'tacit_propose', 'tacit_verify', 'bash', 'read', 'tacit_skill_context']) expect(f.ctx.tools.get(name, f.agent)).toBeUndefined()
    await f.load()
    const trace = skillTrialTrace(f.repository, f.binding.sessionId)
    expect(trace).toHaveLength(4)
    expect(trace.every(item => item.deliveries.length === 0)).toBe(true)
    expect((await f.submit()).isError).toBe(true)
    f.deliver()
    const result = await f.submit()
    expect(result.isError).toBe(false)
    const value = (result.value as unknown as DomainRevision).value
    expect(value).toMatchObject({ status: 'unassessed', expertConfirmation: false, mode: 'loaded', bundleDigest: (f.candidate.value as { bundleDigest: string }).bundleDigest })
    const completed = await f.run('tacit_report', { state: 'ready', summary: '试用已记录，尚未评分' })
    expect(completed.isError).toBe(false)
    expect(completed).toHaveProperty('concludesTurn', true)
    expect(f.store.tickets.get(f.ticket.id)?.ended?.outcome).toBe('completed')
    expect(() => f.repository.context(f.binding.sessionId, 'after-completion', 'consume_skill')).toThrow(/No active authorized task/)
    expect((await f.ctx.skills.list()).map(item => item.name)).toContain('host-private')
  } finally { await f.cleanup() }
})

test('a reopened shared Store preserves the exact consumer version and tool/model trace without copying an author Session', async () => {
  const f = await fixture()
  try {
    await f.load(); f.deliver()
    const original = skillTrialTrace(f.repository, f.binding.sessionId)
    await f.scope.dispose()
    const store = new Store(join(f.root, 'orchestrator.sqlite')), repository = new DomainRepository(store, { enqueue() {} } as never)
    try {
      const binding = repository.binding(f.binding.ticketId, f.binding.assignmentId)!
      expect(binding).toEqual(f.binding)
      expect(skillTrialTrace(repository, binding.sessionId)).toEqual(original)
      const agent = { id: binding.sessionId, session: f.agent.session } as Agent
      let scope!: ReturnType<typeof createScope>
      await f.ctx.inject(['tools', 'systemPrompt', 'skills'], ctx => { scope = createScope(ctx, agent) })
      Object.assign(agent, { ctx: scope.ctx })
      const release = await mountSkillConsumer(repository, f.root, agent, binding)
      try {
        agent.ctx.tools.restrict({ allow: [] })
        const loaded = await f.ctx.tools.execute({ name: 'skill', arguments: { name: f.spec.name }, agent, callId: ToolCallId('recovered-load'), signal: f.runtime.lifetime })
        expect(loaded.isError).toBe(false)
        expect((loaded.value as { content: string }).content).toContain('合成条件核查')
        expect(repository.context(binding.sessionId, 'recovered', 'consume_skill').skillTrialRequestRevisionId).toBe(f.request.id)
      } finally { release(); await scope.dispose() }
    } finally { store.close() }
  } finally { await f.cleanup() }
})

test('exact loaded package and resource text must reach a successful model call; tampered messages and unknown billing do not pass', async () => {
  const f = await fixture()
  try {
    await f.load(); const unknown = f.deliver('unknown')
    expect((await f.submit()).isError).toBe(true)
    f.ledger.authorizeUnknownRetry(unknown, 'offline fixture user', 'Explicit charged retry within isolated protocol test')
    f.deliver('settled', f.results.map(({ callId }) => ({ id: MessageId('message-' + callId), toolCallId: ToolCallId(callId), role: 'tool', source: { kind: 'tool-result', callId: ToolCallId(callId) }, content: [{ type: 'text', text: 'replaced by policy' }] })) as unknown as GenerateOptions['messages'])
    expect((await f.submit()).isError).toBe(true)
    f.deliver(); expect((await f.submit()).isError).toBe(false)
  } finally { await f.cleanup() }
})

test('resource delivery failure identifies the exact page and separates unread from undelivered', async () => {
  const f = await fixture()
  try {
    await f.run('skill', { name: f.spec.name })
    f.deliver()
    const unread = await f.submit()
    expect(unread.isError).toBe(true)
    expect(JSON.stringify(unread.content)).toContain('references/business-rules.md')
    expect(JSON.stringify(unread.content)).toContain('state=not_read')
    await f.load()
    const undelivered = await f.submit()
    expect(undelivered.isError).toBe(true)
    expect(JSON.stringify(undelivered.content)).toContain('state=read_but_not_delivered')
    f.deliver()
    expect((await f.submit()).isError).toBe(false)
  } finally { await f.cleanup() }
})

test('baseline consumer gets no skill or resources and is recorded independently without a fabricated passing verdict', async () => {
  const f = await fixture('baseline')
  try {
    expect(f.ctx.tools.get('skill', f.agent)).toBeUndefined()
    expect(f.ctx.tools.get('tacit_skill_resource', f.agent)).toBeUndefined()
    const context = await f.run('tacit_skill_trial_context', {})
    expect(JSON.stringify(context)).not.toContain(f.spec.name)
    expect((await f.submit()).isError).toBe(true)
    f.deliver()
    const result = await f.submit()
    expect(result.isError).toBe(false)
    expect((result.value as unknown as DomainRevision).value).toMatchObject({ mode: 'baseline', trace: [], status: 'unassessed' })
    const requestCount = f.repository.revisions('case').length
    expect(f.commands.requestSkillTrial(f.raw)).toEqual(f.request)
    expect(f.repository.revisions('case')).toHaveLength(requestCount)
    expect((await f.submit()).isError).toBe(false)
  } finally { await f.cleanup() }
})

test('resource traversal, stale candidates, parent revocation and cross-role routes fail closed', async () => {
  const f = await fixture()
  try {
    await expect(f.main('tacit_route', { ...f.route, role: 'skill_author' })).rejects.toThrow(/dedicated request/)
    await expect(f.main('tacit_route', { ...f.route, decision: 'attach', ticketId: f.author.ticket.id })).rejects.toThrow(/independent Session/)
    expect((await f.run('tacit_skill_resource', { path: '../private-original' })).isError).toBe(true)
    expect((await f.run('tacit_skill_resource', { path: 'references/business-rules.md', offset: 1 })).isError).toBe(true)
    invalidateDependents(f.repository, 'case', [f.source.id], f.knowledge.id, '新的合成反证')
    expect(() => skillTrialInput(f.repository, f.root, f.request.id, f.event.mandateId)).toThrow(/current candidate/)
    expect((await f.run('skill', { name: f.spec.name })).isError).toBe(true)
    f.commands.revoke('case', 'parent')
    expect(f.repository.mandate(f.event.mandateId)?.active).toBe(false)
    expect((await f.run('tacit_skill_trial_context', {})).isError).toBe(true)
  } finally { await f.cleanup() }
})

test('native catalog contains only the pinned package and host human slash gestures cannot inject skill instructions', async () => {
  const f = await fixture()
  try {
    const decision = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', { messages: [], turn: 1, step: 1, signal: f.runtime.lifetime }, async () => ({ kind: 'enter', messages: [] }))
    expect(decision.kind).toBe('enter')
    if (decision.kind === 'enter') {
      const catalog = JSON.stringify(decision.messages)
      expect(catalog).toContain(f.spec.name)
      expect(catalog).not.toContain('host-private')
    }
    const user = createUserMessage({ content: [{ type: 'text', text: '/host-private' }], source: { kind: 'user' } })
    const gesture = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', { messages: [user], turn: 1, step: 2, signal: f.runtime.lifetime }, async () => ({ kind: 'enter', messages: [user] }))
    if (gesture.kind === 'enter') expect(gesture.messages.some(message => message.source.kind === 'skill-invocation')).toBe(false)
  } finally { await f.cleanup() }
})

test('baseline native catalog remains empty and native result policy replacements never create successful access receipts', async () => {
  const f = await fixture('baseline')
  try {
    const decision = await agentEvents(f.ctx, f.agent).waterfall('agent/pre-step', { messages: [], turn: 1, step: 1, signal: f.runtime.lifetime }, async () => ({ kind: 'enter', messages: [] }))
    expect(JSON.stringify(decision)).not.toContain('host-private')
    expect(JSON.stringify(decision)).not.toContain(f.spec.name)
  } finally { await f.cleanup() }
  const g = await fixture()
  try {
    const replace = g.agent.ctx.on('tools/post-execute', async (_exec, _result, _next) => ({ kind: 'accept', content: [{ type: 'text', text: 'replaced' }] }))
    await g.run('skill', { name: g.spec.name })
    expect(skillTrialTrace(g.repository, g.binding.sessionId)).toHaveLength(0)
    replace()
  } finally { await g.cleanup() }
})


test('main Agent repairs a recognized submission once inside DT and resumes the same Session, retaining unknown-call protection', async () => {
  const f = await fixture('loaded', false, true)
  try {
    await f.run('tacit_report', { state: 'blocked', summary: 'schema 提交校验失败，保存的输出尚未提交' })
    const original = f.store.tickets.get(f.ticket.id)!.assignments[0]!.report
    // The event belongs to the user message revision, not the delegation grant.
    const message = f.repository.revisions('case').find(item => item.kind === 'delegation_message' && item.origin === 'user')!
    const activeEvent = 'evt-' + domainDigest([message.id, 'delegation.submitted'])
    const inspect = { eventId: activeEvent, action: 'inspect' }
    const plans = recoverDelegatedTask(f.runtime, f.repository, f.ledger, inspect) as { plans: { repair: string; attempted: boolean }[] }
    expect(plans.plans).toMatchObject([{ repair: 'submission_policy', attempted: false }])
    expect(() => recoverDelegatedTask(f.runtime, f.repository, f.ledger, { ...inspect, eventId: 'foreign-event' })).toThrow()
    const command = { eventId: activeEvent, action: 'recover', ticketId: f.ticket.id, repair: 'submission_policy' }
    f.ledger.reserve({ callId: 'gap-unknown', caseId: 'case', budgetId: 'budget', sessionId: f.binding.sessionId }, 10, 5)
    f.ledger.dispatch('gap-unknown', 'fixture', 'fixture'); f.ledger.unknown('gap-unknown')
    expect(() => recoverDelegatedTask(f.runtime, f.repository, f.ledger, command)).toThrow(/未知调用/)
    expect(f.ledger.call('gap-unknown')!.retryAuthorization).toBeUndefined()
    f.ledger.authorizeUnknownRetry('gap-unknown', 'human', 'Test consent, never granted by the Agent')
    const result = recoverDelegatedTask(f.runtime, f.repository, f.ledger, command)
    expect(result).toMatchObject({ origin: 'agent', actor: 'delegation-coordinator' })
    const resumed = f.store.tickets.get(f.ticket.id)!
    expect(resumed.assignments).toHaveLength(2)
    expect(resumed.assignments[0]!.report).toEqual(original)
    expect(workerSessionId(resumed.id)).toBe(f.binding.sessionId)
    f.runtime.engine.assignmentStarted(resumed.id, resumed.assignments[1]!.id)
    f.repository.bind({ ...f.binding, assignmentId: resumed.assignments[1]!.id })
    await f.run('tacit_report', { state: 'blocked', summary: 'schema 提交校验仍失败，保留旧错误' })
    expect((recoverDelegatedTask(f.runtime, f.repository, f.ledger, inspect) as { plans: { attempted: boolean }[] }).plans[0]!.attempted).toBe(true)
    expect(() => recoverDelegatedTask(f.runtime, f.repository, f.ledger, command)).toThrow(/没有新的可执行修复/)
    expect(f.store.tickets.get(f.ticket.id)!.assignments).toHaveLength(2)
    const correction = f.commands.delegate({ key: 'changed-goal', caseId: 'case', expectedRevision: f.repository.latest('case', 'case')!.revision,
      message: '改为另一项业务', actor: 'human' })
    const corrected = 'evt-' + domainDigest([correction.id, 'delegation.submitted'])
    expect((recoverDelegatedTask(f.runtime, f.repository, f.ledger, { eventId: corrected, action: 'inspect' }) as { plans: unknown[] }).plans).toEqual([])
  } finally { await f.cleanup() }
})
