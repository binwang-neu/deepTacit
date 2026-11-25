import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Runtime } from '../../../src/app/runtime.ts'
import { Store } from '../../../src/app/store.ts'
import { Engine, type Policy } from '../../../src/core/index.ts'
import { DomainRepository, domainDigest, canonical } from '../../../src/tacit/domain/repository.ts'
import { DomainCommands } from '../../../src/tacit/domain/commands.ts'
import { BudgetLedger } from '../../../src/tacit/domain/budget.ts'
import { domainTrigger } from '../../../src/tacit/domain/source.ts'
import { domainTools } from '../../../src/tacit/domain/tools.ts'
import { workerSessionId } from '../../../src/executor/dsh.ts'
import type { SkillSpec } from '../../../src/tacit/skills/contracts.ts'
import type { DomainRevision, TaskBinding } from '../../../src/tacit/domain/contracts.ts'
import type { Finding, Material } from '../../../src/tacit/execution/types.ts'
import { skillInputs } from '../../../src/tacit/skills/service.ts'
import { CAPABILITY_SKILL_COMPILER, SkillRequestCommand } from '../../../src/tacit/skills/contracts.ts'
import { procedureSpec } from './procedure.ts'
// Synthetic fixture only. These conditions are not claims about the IC production pilot.
export function skillFixture(options: { modern?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tacit-skills-')), store = new Store(join(root, 'orchestrator.sqlite'))
  store.db.exec('CREATE TABLE test_source_effect(id TEXT PRIMARY KEY,value TEXT)')
  let failEffect = false
  const repository = new DomainRepository(store, { enqueue(_kind: string, id: string, value: unknown) {
    if (failEffect) throw new Error('injected effect failure')
    store.db.prepare('INSERT OR IGNORE INTO test_source_effect VALUES(?,?)').run(id, canonical(value))
  } } as never)
  const policy: Policy = { version: 'skill-test', paused: false, evalTimeoutMs: 1000, admitsInferred: () => true, revalidate: () => true,
    gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }) }
  const engine = new Engine({ repo: store, policy: () => policy, scope: { scope: () => ({ listened: true, observed: true }) },
    assessor: { request() {} }, executor: { start() {}, stop() {}, deliver() {} }, outbox: { send() {}, status: () => undefined, withdraw() {} } })
  const runtime = { store, engine, machine: { stateDir: root }, lifetime: new AbortController().signal } as Runtime
  const ledger = new BudgetLedger(store), commands = new DomainCommands(runtime, repository, ledger, root)
  repository.authorize({ id: 'parent', caseId: 'case', objective: '测试流程', sourceIds: ['source'], operations: ['read', 'propose', 'verify'], budgetId: 'budget', actor: 'user', active: true })
  const write = (objectId: string, kind: DomainRevision['kind'], value: unknown) => repository.write({ key: objectId + '-' + repository.revisions('case').length,
    caseId: 'case', objectId, kind, expectedRevision: repository.latest('case', objectId)?.revision ?? 0, inputSnapshot: 'fixture', actor: 'user', origin: 'user', value })
  write('case', 'case', { title: '合成业务', objective: '合成业务调查', scope: '', mandateId: 'parent' })
  const source = write('source', 'material', { id: 'source', title: '合成规则', hash: domainDigest('测试流程需核对条件'), paths: [], blob: join(root, 'private-original'),
    parents: [], kind: 'txt', importedAt: new Date().toISOString(), coverage: 'complete', regions: [{ id: 'r', locator: 'line:1', text: '测试流程需核对条件' }],
    warnings: [], links: [], images: [], attachments: [] } satisfies Material)
  const scope = { process: '合成测试流程', product: '', stage: '', batch: '', sopVersion: '', node: '' }
  const knowledge = write('knowledge', 'knowledge', { key: 'condition', title: '测试规则', statement: '需核对条件', kind: 'rule', scope,
    citations: [{ sourceId: 'source', regionId: 'r', quote: '测试流程需核对条件' }], counterEvidence: [], uncertainty: '尚未业务核定', relation: 'new', relatedKey: '', verification: 'candidate' } satisfies Finding)
  const spec: SkillSpec = { schema: 'deeptacit.skill-spec.v1', name: 'deeptacit-synthetic-check', title: '合成条件核查', description: '在合成测试流程核对条件时使用',
    purpose: '验证编制链路', scope, level: 'advisory', appliesTo: ['合成测试流程'], notApplicableTo: ['其他流程'],
    inputs: [{ key: 'condition', description: '待核对条件', required: true }], outputs: [{ key: 'result', description: '核对结果及缺口', required: true }],
    rules: [{ id: 'check-condition', condition: '进入合成测试流程', instruction: '核对输入条件', exceptions: ['缺少输入时先追问'], nature: 'evidence_based', critical: true,
      knowledgeRevisionIds: [knowledge.id], citations: [{ materialRevisionId: source.id, regionId: 'r', quote: '测试流程需核对条件' }] }],
    steps: [{ id: 'check', instruction: '按规则核查条件', ruleIds: ['check-condition'], inputKeys: ['condition'] }],
    questions: [], limitations: ['仅为合成测试，未通过业务核定，不执行生产操作'], toolDependencies: [] }
  const input = { key: 'request', caseId: 'case', name: spec.name, objective: '生成合成辅助核查技能', expectedRevision: 0, knowledgeRevisionIds: [knowledge.id], actor: 'human' }
  if (options.modern) Object.assign(spec, procedureSpec(spec))
  const mainTools = domainTools(runtime, repository, {} as never, { id: 'main' } as never)
  const main = async (name: string, args: unknown) => { const tool = mainTools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(args), runtime.lifetime) }
  const start = async () => {
    // Existing regression cases deliberately replay a historical compiler.v2 request.
    // Modern tests use the public command and must supply an explicit v2 procedure.
    const legacyRequest = () => {
      const command = SkillRequestCommand.parse(input), sourceIds = command.sourceIds ?? repository.mandate('parent')!.sourceIds
      const snapshot = skillInputs(repository, 'case', command.knowledgeRevisionIds, 'parent', sourceIds, CAPABILITY_SKILL_COMPILER)
      const mandateId = 'skill-mandate-' + domainDigest(['case', input.key])
      repository.authorize({ id: mandateId, parentId: 'parent', caseId: 'case', objective: input.objective, sourceIds, operations: ['read', 'author_skill'], budgetId: 'budget', actor: input.actor, active: true })
      return repository.write({ key: 'legacy-skill-request:' + input.key, caseId: 'case', objectId: 'skill-request-' + input.name,
        kind: 'skill_request', expectedRevision: input.expectedRevision, inputSnapshot: snapshot.inputDigest, actor: input.actor, origin: 'user',
        value: { schema: 'deeptacit.skill-request.v2', compiler: CAPABILITY_SKILL_COMPILER, target: 'harness@0.2.1-alpha.2', name: input.name,
          objective: input.objective, knowledgeRevisionIds: snapshot.knowledge.map(item => item.id), sourceIds, inputDigest: snapshot.inputDigest,
          matterId: 'skill-matter-fixture', lineageId: 'skill_' + domainDigest(['case', 'skill-request-' + input.name, 'skill-lineage']).slice(0, 32),
          outputMode: command.outputMode, status: 'requested', ...(command.pilot ? { pilot: command.pilot } : {}) },
        event: { kind: 'skill.requested', mandateId, source: 'user', actor: input.actor, summary: input.objective } })
    }
    const request = options.modern ? commands.requestSkill(input) : legacyRequest(), event = repository.event('evt-' + domainDigest([request.id, 'skill.requested']))!
    engine.receive(domainTrigger(event))
    const route = { triggerId: event.id, decision: 'accept', role: 'skill_author', title: '编制测试技能', reason: '合成验收' }
    const result = await main('tacit_route', route) as { ticketId: string }, ticket = store.tickets.get(result.ticketId)!, assignment = ticket.assignments.at(-1)!
    const sessionId = workerSessionId(ticket.id), intent = store.db.prepare('SELECT scope,input_snapshot FROM tacit_task_intent WHERE event_id=?').get(event.id)!
    const binding: TaskBinding = { ...JSON.parse(String(intent.scope)), ticketId: ticket.id, assignmentId: assignment.id, sessionId,
      caseId: 'case', mandateId: event.mandateId, role: 'skill_author', inputSnapshot: String(intent.input_snapshot) }
    engine.assignmentStarted(ticket.id, assignment.id); repository.bind(binding)
    const tools = domainTools(runtime, repository, {} as never, { id: sessionId } as never, ticket)
    const run = async (name: string, args: unknown) => { const tool = tools.find(item => item.name === name)!; return tool.execute(tool.schema.parse(args), runtime.lifetime) }
    return { request, event, route, ticket, binding, tools, run, read: () => run('tacit_read', { sourceId: 'source', regionId: 'r' }),
      propose: (overrides: object = {}) => run('tacit_skill_propose', { key: 'compile', expectedRevision: 0, spec, ...overrides }) as Promise<DomainRevision> }
  }
  return { root, store, repository, runtime, policy, ledger, commands, source, knowledge, spec, input, write, main, start,
    fail: () => { failEffect = true }, close: () => { store.close(); rmSync(root, { recursive: true, force: true }) } }
}

