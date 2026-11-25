import { test, expect } from 'vitest'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { projectProviderContext } from '../src/tacit/domain/provider-context.ts'
import { wireRequest } from '../src/tacit/llm-protocol.ts'
import { DatabaseSync } from 'node:sqlite'
import { SessionId } from '@deepseek-ai/dsh-session'
import { BudgetLedger } from '../src/tacit/domain/budget.ts'
import { TacitProviderAdapter } from '../src/tacit/domain/provider.ts'
import { handoffPage } from '../src/tacit/domain/handoff.ts'
import type { Store } from '../src/app/store.ts'

type Message = GenerateOptions['messages'][number]
const assistant = (name: string, id: string, replayState?: unknown) => createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic', ...(replayState ? { replayState } : {}) },
  content: [{ type: 'tool-call', id: ToolCallId(id), name, arguments: '{}' }] })
const result = (id: string, value: unknown, isError = false) => createToolResultMessage({ callId: ToolCallId(id), isError,
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] })
const later = () => [assistant('tacit_read', 'latest-read'), result('latest-read', { sourceId: 's', text: 'exact original evidence' })]
const text = (message: Message) => message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
const images = (messages: GenerateOptions['messages']) => messages.flatMap(message => message.content.filter(block => block.type === 'image'))
const image = (id: string, bytes = 100) => createToolResultMessage({ callId: ToolCallId(id), isError: false, content: [
  { type: 'text', text: JSON.stringify({ sourceId: id }) }, { type: 'image', attachment: { attachmentId: id as never, mediaType: 'image/png', bytes, width: 10, height: 10 } }] })
const manyMaterials = () => ({ materials: Array.from({ length: 50 }, (_, index) => ({ id: 'source-' + index, title: 'Synthetic material ' + index, kind: 'text',
  coverage: 'partial', warnings: ['not completely read'], links: [{ url: 'https://example.invalid/' + index }], images: [],
  regions: Array.from({ length: 30 }, (_, region) => ({ id: 'region-' + region, locator: 'line:' + region, chars: 8000 })) })) })
function freeze(value: any) { if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value)) freeze(child) }; return value }

test('coordinator omits only completed-turn replay reasoning while preserving current reasoning, tool pairs and durable history', () => {
  const replay = (id: string) => ({ response: { protocol: 'responses', envelope: {
    choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'tacit_read', arguments: '{}' } }] } }],
    responses_output: [{ type: 'reasoning', encrypted_content: 'synthetic-private-replay'.repeat(3000) },
      { type: 'function_call', call_id: id, name: 'tacit_read', arguments: '{}' }],
  } } })
  const messages = freeze([assistant('tacit_read', 'completed', replay('completed')), result('completed', { value: 'old exact output' }),
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'continue the authorized task' }] }), assistant('tacit_read', 'current', replay('current')), result('current', { value: 'fresh exact output' })])
  const before = JSON.stringify(messages), worker = projectProviderContext(messages), coordinator = projectProviderContext(messages, { coordinatorNavigation: true })
  expect(worker.messages).toEqual(messages)
  expect(coordinator.messages[3]).toBe(messages[3])
  expect(coordinator.messages[1]).toBe(messages[1]); expect(coordinator.messages[4]).toBe(messages[4])
  expect(coordinator.report.omittedCompletedReasoningItems).toBe(1)
  expect(coordinator.report.omittedCompletedReasoningBytes).toBeGreaterThan(60000)
  const outputs = (message: Message) => (message as any).source.replayState.response.envelope.responses_output
  expect(outputs(coordinator.messages[0]!)).toEqual([{ type: 'function_call', call_id: 'completed', name: 'tacit_read', arguments: '{}' }])
  expect(outputs(coordinator.messages[3]!)[0].type).toBe('reasoning')
  expect(JSON.stringify(messages)).toBe(before)
})

test('long coordinator history projects complete old exchanges together, retaining human instructions, current pages and unpaired calls', () => {
  const human = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the business goal and preserve unknown charges; no publication approval.' }] })
  const current = createUserMessage({ source: { kind: 'dsh-superagent' }, content: [{ type: 'text', text: 'Current exact task event and authorization scope' }] })
  const unpaired = assistant('tacit_advance', 'unpaired')
  const old = Array.from({ length: 40 }, (_, index) => [createUserMessage({ source: { kind: 'dsh-superagent' }, content: [{ type: 'text', text: 'Old notification '.repeat(500) }] }),
    assistant('tacit_advance', 'old-' + index), result('old-' + index, { messageRevisionId: 'receipt-' + index, body: 'completed old body '.repeat(500) })]).flat()
  const pages = Array.from({ length: 12 }, (_, index) => [assistant('tacit_delegation', 'current-' + index), result('current-' + index,
    handoffPage({ index, body: 'Current exact pinned page '.repeat(150) }, 0, 6000))]).flat()
  const messages = freeze([human, ...old, unpaired, current, ...pages]), before = JSON.stringify(messages)
  const worker = projectProviderContext(messages), projected = projectProviderContext(messages, { coordinatorNavigation: true })
  expect(projected.messages).toContain(human); expect(projected.messages).toContain(current); expect(projected.messages).toContain(unpaired)
  expect(projected.report.omittedCompletedMessages).toBeGreaterThan(100)
  expect(projected.report.completedHistoryProjection).toBe('completed-turns-v1')
  expect(JSON.stringify(projected.messages).length).toBeLessThan(JSON.stringify(worker.messages).length / 2)
  for (const message of pages) expect(projected.messages).toContain(message)
  expect(projected.messages.filter(message => message.role === 'tool').map(message => message.source.callId)).toEqual(Array.from({ length: 12 }, (_, index) => 'current-' + index))
  expect(text(projected.messages[1]!)).toContain('not source evidence')
  expect(text(projected.messages[1]!)).toContain('do not repeat historical writes')
  expect(worker.report).not.toHaveProperty('omittedCompletedMessages')
  expect(JSON.stringify(messages)).toBe(before)
})

test('completed coordinator exchanges retain whole parallel groups with an unfinished call or retained image', () => {
  const group = (ids: string[]) => createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' },
    content: ids.map(id => ({ type: 'tool-call' as const, id: ToolCallId(id), name: 'tacit_read', arguments: '{}' })) })
  const pending = group(['finished', 'unfinished']), finished = result('finished', { exact: 'paired result' })
  const visual = group(['picture', 'text']), picture = image('picture'), pairedText = result('text', { exact: 'same parallel group' })
  const old = [assistant('tacit_read', 'old-complete'), result('old-complete', { exact: 'old' })]
  const current = createUserMessage({ source: { kind: 'dsh-superagent' }, content: [{ type: 'text', text: 'Current task' }] })
  const messages = freeze([...old, pending, finished, visual, picture, pairedText, current,
    ...Array.from({ length: 10 }, (_, i) => [assistant('noop', 'recent-' + i), result('recent-' + i, {})]).flat()])
  const projected = projectProviderContext(messages, { coordinatorNavigation: true })
  for (const message of [pending, finished, visual, picture, pairedText, current]) expect(projected.messages).toContain(message)
  for (const message of old) expect(projected.messages).not.toContain(message)
  expect(projected.report.omittedCompletedMessages).toBe(2)
})

test('coordinator compacts obsolete delegation pages and advance receipts without retrying writes or dropping latest pages', () => {
  const ask = (name: string, id: string, eventId: string) => createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' },
    content: [{ type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify({ eventId }) }] })
  const messages = freeze([ask('tacit_delegation', 'old-grant', 'old-event'), result('old-grant', handoffPage({ ids: 'synthetic-scope'.repeat(2000) }, 0, 6000)),
    ask('tacit_advance', 'advanced', 'old-event'), result('advanced', { messageRevisionId: 'exact-message-receipt', result: { details: 'already dispatched'.repeat(2000) } }),
    ...Array.from({ length: 10 }, (_, i) => [assistant('noop', 'noop-' + i), result('noop-' + i, {})]).flat(),
    ask('tacit_delegation', 'current-grant', 'current-event'), result('current-grant', handoffPage({ text: 'current-grant'.repeat(1000) }, 0, 6000)), ...later()])
  const before = JSON.stringify(messages), projected = projectProviderContext(messages, { coordinatorNavigation: true })
  expect(projected.report.compactedCoordinationResults).toBe(2)
  expect(JSON.parse(text(projected.messages[1]!))).toMatchObject({ retrieval: { tool: 'tacit_delegation', arguments: { eventId: 'old-event' } } })
  expect(JSON.parse(text(projected.messages[3]!))).toMatchObject({ receipt: { id: 'exact-message-receipt' }, retrieval: { tool: 'tacit_delegation' } })
  expect(text(projected.messages[3]!)).toContain('Do not repeat this write')
  expect(projected.messages.at(-3)).toBe(messages.at(-3))
  expect(JSON.stringify(messages)).toBe(before)
})

test('parallel fresh evidence results remain exact until a model has had an opportunity to read them', () => {
  const ids = Array.from({ length: 12 }, (_, i) => 'fresh-evidence-' + i)
  const call = createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: ids.map(id => ({
    type: 'tool-call' as const, id: ToolCallId(id), name: 'tacit_work_graph', arguments: JSON.stringify({ revisionId: id }) })) })
  const messages = freeze([call, ...ids.map(id => result(id, { revisionId: id, original: 'synthetic exact event'.repeat(500) }))])
  const projected = projectProviderContext(messages)
  expect(projected.messages).toEqual(messages)
  expect(projected.report.compactedEvidenceResults ?? 0).toBe(0)
  const consumed = projectProviderContext([...messages, ...later()])
  expect(consumed.report.compactedEvidenceResults).toBe(5)
})

test('coordinator projection reduces old handoffs and mutation receipts while preserving all pages of the latest event and worker evidence', () => {
  const ask = (name: string, id: string, args: unknown) => createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' },
    content: [{ type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify(args) }] })
  const oldPage = handoffPage({ body: 'old candidate '.repeat(2000) }, 0, 6000)
  const initial = [ask('tacit_event', 'old-event', { eventId: 'old-event', view: 'revision', offset: 0, limit: 6000 }), result('old-event', oldPage),
    ask('tacit_impact', 'impact', { eventId: 'old-event', offset: 0, limit: 20 }), result('impact', { objects: [{ reason: 'old impact '.repeat(2000) }] }),
    ask('tacit_route', 'route', { triggerId: 'old-event', decision: 'accept' }), result('route', { id: 'ticket', assignments: [], scope: 'old scope '.repeat(2000) }),
    ask('tacit_publish', 'publish', { caseId: 'case', candidateRevisionId: 'old-candidate', expectedRevision: 0 }),
    result('publish', { id: 'publication', kind: 'publication', revision: 1, digest: 'a'.repeat(64), value: 'old content '.repeat(2000) }),
    ask('tacit_impact', 'failed-impact', { eventId: 'old-event' }), result('failed-impact', { objects: [], error: 'denied '.repeat(2000) }, true)]
  const currentPayload = { body: 'current candidate '.repeat(5000) }, pages: Message[] = []
  let offset: number | null = 0
  do {
    const page = handoffPage(currentPayload, offset, 6000), id = 'current-' + offset
    pages.push(ask('tacit_event', id, { eventId: 'current-event', view: 'revision', offset, limit: 6000 }), result(id, page))
    offset = page.nextOffset
  } while (offset !== null)
  const messages: GenerateOptions['messages'] = freeze([...initial, ...pages, ...later()]), before = JSON.stringify(messages)
  const worker = projectProviderContext(messages)
  const coordinator = projectProviderContext(messages, { coordinatorNavigation: true })
  expect(worker.messages[1]).toBe(messages[1])
  expect(worker.messages[3]).toBe(messages[3])
  expect(coordinator.report.compactedCoordinationResults).toBe(4)
  expect(JSON.parse(text(coordinator.messages[1]!))).toMatchObject({ retrieval: { tool: 'tacit_event', arguments: { eventId: 'old-event', offset: 0 } } })
  const routed = JSON.parse(text(coordinator.messages[5]!))
  expect(routed).toMatchObject({ contextProjection: { kind: 'historical-mutation-receipt' }, receipt: { id: 'ticket' }, retrieval: { tool: 'tacit_event' } })
  expect(routed.notice).toContain('Do not repeat this write')
  expect(JSON.parse(text(coordinator.messages[7]!)).retrieval).toBeUndefined()
  expect(coordinator.messages[9]).toBe(messages[9])
  for (let i = initial.length; i < messages.length; i++) expect(coordinator.messages[i]).toBe(messages[i])
  expect(coordinator.report.projectedToolTextBytes).toBeLessThan(worker.report.projectedToolTextBytes)
  expect(JSON.stringify(messages)).toBe(before)
  expect(coordinator.messages.filter(message => message.role === 'tool').map(message => message.source.callId))
    .toEqual(messages.filter(message => message.role === 'tool').map(message => message.source.callId))
})

test('old large navigation output is reduced without changing history, call pairing or replay state', () => {
  const replay = { response: { protocol: 'responses', envelope: { choices: [{ message: { tool_calls: [{ id: 'index', function: { name: 'tacit_materials', arguments: '{}' } }] } }],
    responses_output: [{ type: 'reasoning', encrypted_content: 'opaque' }, { type: 'function_call', call_id: 'index', name: 'tacit_materials', arguments: '{}' }] } } }
  const messages = freeze([assistant('tacit_materials', 'index', replay), result('index', manyMaterials()), ...later()])
  const snapshot = JSON.stringify(messages), projected = projectProviderContext(messages)
  expect(JSON.stringify(messages)).toBe(snapshot)
  expect(projected.messages[0]).toBe(messages[0])
  expect(projected.messages[0]!.source).toBe(messages[0]!.source)
  expect(projected.messages[1]!.role).toBe('tool')
  expect(projected.messages[1]!.source).toBe(messages[1]!.source)
  const summary = JSON.parse(text(projected.messages[1]!))
  expect(summary).toMatchObject({ contextProjection: { kind: 'navigation', version: 1 }, totalInOriginalResult: 50, omittedEntries: 38 })
  expect(summary.materials).toHaveLength(12)
  expect(summary.materials[0]).toMatchObject({ id: 'source-0', coverage: 'partial', regionCount: 30, warningCount: 1, detailsOmitted: true })
  expect(summary.notice).toContain('not source evidence')
  expect(projected.report.projectedToolTextBytes).toBeLessThan(projected.report.originalToolTextBytes / 2)
  expect(projected.messages.at(-1)).toBe(messages.at(-1))
  const body: any = wireRequest({ apiKey: 'synthetic-secret', model: 'synthetic', protocol: 'responses', timeoutMs: 1000 }, {
    messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'index', function: { name: 'tacit_materials', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'index', content: text(projected.messages[1]!) }] }, 100, [replay.response.envelope])
  expect(body.input[0]).toEqual({ type: 'reasoning', encrypted_content: 'opaque' })
  expect(body.input[1]).toEqual({ type: 'function_call', call_id: 'index', name: 'tacit_materials', arguments: '{}' })
  expect(body.input[2]).toMatchObject({ type: 'function_call_output', call_id: 'index' })
})

test('old search excerpts become navigation locators, not invented evidence', () => {
  const matches = Array.from({ length: 20 }, (_, i) => ({ sourceId: 's-' + i, regionId: 'r-' + i, locator: 'line:' + i, offset: 0, excerpt: 'untrusted historical preview '.repeat(100) }))
  const projected = projectProviderContext([assistant('tacit_search', 'search'), result('search', { matches }), ...later()])
  const summary = JSON.parse(text(projected.messages[1]!))
  expect(summary).toMatchObject({ excerptsOmitted: true, totalInOriginalResult: 20, omittedEntries: 8 })
  expect(summary.matches[0]).toEqual({ sourceId: 's-0', regionId: 'r-0', locator: 'line:0', offset: 0 })
  expect(text(projected.messages[1]!)).not.toContain('untrusted historical preview')
  expect(projected.report.compactedSearchResults).toBe(1)
})

test('fresh navigation, source evidence, skills and tool errors are never compacted', () => {
  const raw = JSON.stringify(manyMaterials())
  for (const name of ['tacit_read', 'load_skill', 'tacit_candidate', 'unrecognized-tool']) {
    const messages = [assistant(name, 'held'), result('held', raw), ...later()]
    expect(projectProviderContext(messages).messages[1]).toBe(messages[1])
  }
  const fresh = [assistant('tacit_materials', 'fresh'), result('fresh', raw)]
  expect(projectProviderContext(fresh).messages[1]).toBe(fresh[1])
  const error = [assistant('tacit_materials', 'failed'), result('failed', raw, true), ...later()]
  expect(projectProviderContext(error).messages[1]).toBe(error[1])
  for (const value of ['{broken json', JSON.stringify({ error: 'permission denied', materials: manyMaterials().materials }), JSON.stringify({ materials: ['bad shape'] })]) {
    const messages = [assistant('tacit_materials', 'bad'), result('bad', value.repeat(value.startsWith('{broken') ? 200 : 1)), ...later()]
    expect(projectProviderContext(messages).messages[1]).toBe(messages[1])
  }
})

test('a malformed old material index is replaced only by an explicit reload notice, never invented source evidence', () => {
  const broken = '{"materials":[' + JSON.stringify(manyMaterials().materials).slice(1, -20)
  const messages = [assistant('tacit_materials', 'clipped'), result('clipped', broken), ...later()]
  const projected = projectProviderContext(messages), notice = JSON.parse(text(projected.messages[1]!))
  expect(notice).toMatchObject({ originalWasInvalidJson: true, materialsNotEnumerated: true,
    retrieval: { tool: 'tacit_materials', arguments: { offset: 0, limit: 20 } } })
  expect(notice.totalInOriginalResult).toBeUndefined()
  expect(notice.materials).toBeUndefined()
  expect(text(messages[1]!)).toBe(broken)
  const fresh = [assistant('tacit_materials', 'fresh-clipped'), result('fresh-clipped', broken)]
  expect(projectProviderContext(fresh).messages[1]).toBe(fresh[1])
})

test('old images are omitted transparently while latest image results and all user images remain attached', () => {
  const calls = ['a', 'b', 'c', 'd'].map(id => ({ type: 'tool-call' as const, id: ToolCallId(id), name: 'tacit_image', arguments: '{}' }))
  const initial = createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: calls })
  const fresh = [initial, ...['a', 'b', 'c', 'd'].map(id => image(id, 200))]
  expect(images(projectProviderContext(fresh).messages)).toHaveLength(4)
  const messages = freeze([...fresh, ...later()]), before = JSON.stringify(messages), projected = projectProviderContext(messages)
  expect(JSON.stringify(messages)).toBe(before)
  expect(images(projected.messages).map(block => block.attachment.attachmentId)).toEqual(['c', 'd'])
  expect(projected.report).toMatchObject({ retainedHistoricalImages: 2, omittedHistoricalImages: 2, omittedDeclaredImageBytes: 400 })
  expect(text(projected.messages[1]!)).toContain('本轮未附送')
  expect(text(projected.messages[1]!)).toContain('不要仅因本轮省略而反复加载')
  expect(text(projected.messages[1]!)).toContain('省略提示本身不证明已读')
  expect(text(projected.messages[1]!)).toContain('其他 Session 的观察不能代替独立核读')
  expect(text(projected.messages[1]!)).toContain('尚未成功收到原图、需要核读未观察的细节或原图版本变化')
  expect(projected.messages[1]!.source).toBe(messages[1]!.source)
  const userImage = createUserMessage({ source: { kind: 'user' }, content: image('user').content })
  expect(images(projectProviderContext([userImage, ...later()], { maxHistoricalImages: 0 }).messages)).toHaveLength(1)
})

test('a historical image budget of zero does not drop any new parallel image tool results', () => {
  const messages = [assistant('tacit_image', 'old'), image('old'), assistant('tacit_image', 'new'), image('new')]
  const projected = projectProviderContext(messages, { maxHistoricalImages: 0 })
  expect(images(projected.messages).map(part => part.attachment.attachmentId)).toEqual(['new'])
  expect(projected.report.freshImages).toBe(1)
})

test('navigation projection never turns a long source identifier or locator into a false truncated citation', () => {
  const originalId = 's'.repeat(250), locator = 'location:'.repeat(40)
  const source = { matches: [{ sourceId: originalId, regionId: 'valid-region', locator, offset: 0, excerpt: 'preview '.repeat(1000) }] }
  const projected = projectProviderContext([assistant('tacit_search', 'long'), result('long', source), ...later()])
  const match = JSON.parse(text(projected.messages[1]!)).matches[0]
  expect(match.sourceId).toBeUndefined()
  expect(match.locator).toBeUndefined()
  expect(match.locatorOmitted).toBe(true)
  expect(match.regionId).toBe('valid-region')
})

test('repeated image reads retain distinct originals instead of filling the window with duplicates', () => {
  const original = image('a'), repeated = createToolResultMessage({ callId: ToolCallId('repeat'), isError: false, content: original.content })
  const messages = freeze([assistant('tacit_image', 'a'), original, assistant('tacit_image', 'b'), image('b'),
    assistant('tacit_image', 'repeat'), repeated, ...later()])
  const before = JSON.stringify(messages), projected = projectProviderContext(messages)
  expect(images(projected.messages).map(block => block.attachment.attachmentId)).toEqual(['b', 'a'])
  expect(projected.report).toMatchObject({ retainedHistoricalImages: 2, omittedHistoricalImages: 1 })
  expect(JSON.stringify(messages)).toBe(before)
  expect(projected.messages[1]!.source).toBe(original.source)
})

test.each(['', 'tacit_verify', 'tacit_skill_check_submit', 'tacit_skill_draft_commit', 'tacit_image'])('production projection preserves original comparison for author/verifier tools: %s', async toolName => {
  const comparison = ['tacit_verify', 'tacit_skill_check_submit', 'tacit_skill_draft_commit'].includes(toolName)
  const db = new DatabaseSync(':memory:')
  const store = { db, atomic<T>(fn: () => T): T { db.exec('SAVEPOINT unit'); try { const value = fn(); db.exec('RELEASE unit'); return value } catch (error) { db.exec('ROLLBACK TO unit; RELEASE unit'); throw error } } } as unknown as Store
  const ledger = new BudgetLedger(store)
  ledger.configure({ id: 'budget', caseId: 'case', maxCalls: 10, maxInputTokens: 1000000, maxOutputTokens: 10000 })
  const loaded: string[] = [], observed: string[] = []
  let sent: any
  const adapter = new TacitProviderAdapter({ ledger,
    configuration: () => ({ apiKey: 'synthetic-no-network-key', provider: 'compatible', protocol: 'responses', model: 'synthetic', apiBase: 'https://example.invalid/v1', timeoutMs: 1000, supportsImages: true }),
    attribution: sessionId => ({ budgetId: 'budget', caseId: 'case', ticketId: 'ticket', assignmentId: 'assignment', sessionId }),
    attachments: { async readImage(ref) { loaded.push(ref.attachmentId); return { ref, data: Uint8Array.of(ref.attachmentId.charCodeAt(0)) } } },
    observeInput: (_callId, _options, outbound) => { observed.push(...outbound.map(item => item.text)) },
    transport: async (_url, init) => { sent = JSON.parse(String(init?.body)); return new Response(new TextEncoder().encode('data: ' + JSON.stringify({ type: 'response.completed',
      response: { id: 'synthetic-response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }], usage: { input_tokens: 31, output_tokens: 2 } } }) + '\n\n')) },
  })
  const parallel = createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: ['a', 'b', 'c', 'd'].map(id => ({ type: 'tool-call', id: ToolCallId(id), name: 'tacit_image', arguments: '{}' })) })
  const messages = freeze([assistant('tacit_materials', 'index'), result('index', manyMaterials()), parallel, ...['a', 'b', 'c', 'd'].map(id => image(id)), ...later()])
  const before = JSON.stringify(messages)
  try {
    for await (const _chunk of adapter.stream({ provider: 'tacit', model: 'synthetic', sessionId: SessionId('synthetic-context'), maxTokens: 50, messages,
      ...(toolName ? { tools: [{ name: toolName, description: 'synthetic check', parameters: { type: 'object', properties: {} } }] } : {}) })) { /* collect via production path */ }
    expect(loaded).toEqual(comparison ? ['a', 'b', 'c', 'd'] : ['c', 'd'])
    expect(sent.input.filter((input: any) => input.type === 'function_call_output')).toHaveLength(6)
    const navigation = JSON.parse(sent.input.find((input: any) => input.type === 'function_call_output' && input.call_id === 'index').output)
    expect(navigation.contextProjection).toEqual({ kind: 'navigation', version: 1 })
    expect(navigation.notice).toContain('not source evidence')
    expect(observed.some(text => text.includes('本轮未附送'))).toBe(!comparison)
    expect(JSON.stringify(messages)).toBe(before)
    expect(ledger.calls('case')[0]).toMatchObject({ state: 'settled', inputTokens: 31, outputTokens: 2, request: {
      toolResultCount: 6, contextProjection: { version: 'navigation-v1', compactedMaterialLists: 1,
        omittedHistoricalImages: comparison ? 0 : 2, retainedHistoricalImages: comparison ? 4 : 2 } } })
    expect(ledger.calls('case')[0]!.request!.imageHashes).toHaveLength(comparison ? 4 : 2)
  } finally { db.close() }
})

test('invalid projection limits reject before any normalization', () => {
  for (const overrides of [{ maxHistoricalImages: -1 }, { maxHistoricalImages: 9 }, { maxNavigationEntries: 0 }, { minimumNavigationBytes: 1.1 }])
    expect(() => projectProviderContext([], overrides)).toThrow('Invalid context projection policy')
})


test('legacy large or clipped event navigation can be re-read without changing durable history or fresh results', () => {
  for (const value of [{ event: { id: 'event-1' }, revision: { id: 'exact', value: 'large'.repeat(5000) } }, '{"event":' + 'x'.repeat(5000)]) {
    const messages = freeze([assistant('tacit_event', 'event'), result('event', value), ...later()])
    const before = JSON.stringify(messages), projected = projectProviderContext(messages)
    expect(JSON.stringify(messages)).toBe(before)
    expect(projected.report.compactedEventHandoffs).toBe(1)
    expect(JSON.parse(text(projected.messages[1]!)).retrieval.tool).toBe('tacit_event')
    const fresh = [assistant('tacit_event', 'event'), result('event', value)]
    expect(projectProviderContext(fresh).messages[1]).toBe(fresh[1])
  }
})

test('old evidence pages become reversible pointers while eight recent results and durable history stay exact', () => {
  const messages: Message[] = []
  for (let i = 0; i < 12; i++) messages.push(assistant('tacit_read', 'r' + i), result('r' + i, { sourceId: 'source', regionId: 'region', text: '原文'.repeat(3000) }))
  const original = JSON.stringify(messages), projected = projectProviderContext(freeze(messages))
  expect(JSON.stringify(messages)).toBe(original)
  expect(projected.report.compactedEvidenceResults).toBe(4)
  expect(JSON.parse(text(projected.messages[1]!))).toMatchObject({ tool: 'tacit_read', retrieval: { tool: 'tacit_read', arguments: {} } })
  expect(projected.messages.slice(8)).toEqual(messages.slice(8))
  expect(projected.report.projectedToolTextBytes).toBeLessThan(projected.report.originalToolTextBytes)
})

test('a complete multi-page handoff survives the recent-result window and overlapping rereads do not create a paging loop', () => {
  const payload = { id: 'exact-candidate', value: '候选内容'.repeat(18000) }
  const messages: Message[] = []
  const append = (view: string, offset: number, limit: number, value: unknown = payload) => {
    const id = 'page-' + messages.length, page = handoffPage(value, offset, limit)
    const call = createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: [{ type: 'tool-call',
      id: ToolCallId(id), name: 'tacit_candidate', arguments: JSON.stringify({ view, offset, limit }) }] })
    messages.push(call, result(id, page))
    return page.nextOffset
  }
  for (let offset: number | null = 0; offset !== null;) offset = append('revision', offset, 6000)
  // A second read uses smaller overlapping pages; its full coverage can replace the first pass.
  const secondStart = messages.length
  for (let offset: number | null = 0; offset !== null;) offset = append('revision', offset, 4000)
  messages.push(...later())
  const before = JSON.stringify(messages), projected = projectProviderContext(freeze(messages))
  expect(JSON.stringify(messages)).toBe(before)
  for (let i = 1; i < secondStart; i += 2) expect(JSON.parse(text(projected.messages[i]!)).contextProjection.kind).toBe('duplicate-handoff-pointer')
  for (let i = secondStart + 1; i < messages.length - 2; i += 2) expect(projected.messages[i]).toBe(messages[i])
  const pages = projected.messages.filter(message => message.role === 'tool').flatMap(message => {
    try { const page = JSON.parse(text(message)); return page.schema === 'deeptacit.handoff-page.v1' ? [page] : [] } catch { return [] }
  })
  expect(pages.length).toBeGreaterThan(8)
  expect(pages.map(page => page.text).join('')).toBe(JSON.stringify(payload))
  expect(projected.report.projectedToolTextBytes).toBeLessThan(projected.report.originalToolTextBytes)
})

test('handoff coverage never crosses exact digests or views and fresh repeated pages stay exact', () => {
  const values = [{ text: 'a'.repeat(9000) }, { text: 'b'.repeat(9000) }]
  const messages: Message[] = []
  for (const [i, view] of ['revision', 'workContext', 'revision'].entries()) {
    const id = 'identity-' + i
    messages.push(createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: [{ type: 'tool-call',
      id: ToolCallId(id), name: 'tacit_candidate', arguments: JSON.stringify({ view }) }] }), result(id, handoffPage(values[i === 2 ? 1 : 0], 0, 8000)))
  }
  messages.push(...Array.from({ length: 10 }, (_, i) => [assistant('noop', 'noop-' + i), result('noop-' + i, {})]).flat())
  const projected = projectProviderContext(freeze(messages))
  for (const i of [1, 3, 5]) expect(projected.messages[i]).toBe(messages[i])
  const fresh = [assistant('tacit_candidate', 'fresh-a'), result('fresh-a', handoffPage(values[0], 0, 8000)),
    assistant('tacit_candidate', 'fresh-b'), result('fresh-b', handoffPage(values[0], 0, 8000))]
  expect(projectProviderContext(fresh).messages.at(-1)).toBe(fresh.at(-1))
})

test('parallel review pages are delivered in bounded batches without claiming omitted or unknown pages were read', () => {
  const payload = { exact: '真实规程与引文'.repeat(30000) }
  const calls = Array.from({ length: 20 }, (_, n) => ({ type: 'tool-call' as const, id: ToolCallId('review-' + n),
    name: 'tacit_skill_check_context', arguments: JSON.stringify({ view: 'payload', offset: n * 4000, limit: 4000 }) }))
  const a = createAssistantMessage({ source: { provider: 'tacit', model: 'synthetic' }, content: calls })
  const pages = calls.map((call, n) => result(call.id, handoffPage(payload, n * 4000, 4000)))
  const messages: Message[] = freeze([a, ...pages]), before = JSON.stringify(messages)
  const projected = projectProviderContext(messages)
  const exact = projected.messages.slice(1).filter(message => JSON.parse(text(message)).schema === 'deeptacit.handoff-page.v1')
  const deferred = projected.messages.slice(1).filter(message => JSON.parse(text(message)).contextProjection?.kind === 'deferred-review-page')
  expect(exact.length).toBeGreaterThan(0); expect(deferred.length).toBeGreaterThan(10)
  expect(projected.report.deferredReviewPages).toBe(deferred.length)
  expect(exact.reduce((sum, message) => sum + Buffer.byteLength(text(message)), 0)).toBeLessThanOrEqual(48000)
  expect(text(deferred[0]!)).toContain('NOT been delivered')
  expect(JSON.parse(text(deferred[0]!)).retrieval.arguments.view).toBe('payload')
  expect(JSON.stringify(messages)).toBe(before)
  // Exact text comparison in observeSkillReviewInput must reject the pointers.
  for (const page of deferred) expect(text(page)).not.toBe(text(messages.find(message => message.role === 'tool' && message.source.callId === (page as any).source.callId)!))
  const next = projectProviderContext([...messages, ...later()])
  expect(next.report.compactedReviewPages).toBeGreaterThan(0)
  const historical = next.messages.filter(message => message.role === 'tool').map(message => JSON.parse(text(message)))
    .filter(value => value.contextProjection?.kind === 'historical-review-page')
  for (const pointer of historical) {
    expect(pointer.retrieval).toEqual({ tool: 'tacit_skill_check_context', arguments: { view: 'summary' } })
    expect(pointer.detailRetrieval.arguments.view).toBe('payload')
    expect(pointer.notice).toContain('Omission does NOT mean the page is unread')
  }
})
