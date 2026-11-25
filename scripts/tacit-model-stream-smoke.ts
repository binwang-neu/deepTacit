/** Same-gateway synthetic acceptance through the production adapter. Default is offline compilation; no automatic retries. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Store } from '../src/app/store.ts'

const ELECTRON = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const SDK_ROOT = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'
const SOURCE_FILES = ['src/tacit/domain/provider.ts', 'src/tacit/domain/budget.ts', 'src/tacit/provider-transport.ts',
  'src/tacit/responses-stream.ts', 'src/tacit/llm-protocol.ts', 'src/tacit/data-policy.ts', 'src/tacit/deepseek.ts']
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const sourceHashes = (workspace: string) => Object.fromEntries(SOURCE_FILES.map(file => [file, hash(readFileSync(join(workspace, file)))]))
const invariant: (condition: unknown, description: string) => asserts condition = (condition, description) => { if (!condition) throw new Error('Acceptance failed: ' + description) }
const { values } = parseArgs({ options: {
  output: { type: 'string' }, workspace: { type: 'string' }, runtime: { type: 'boolean' }, offline: { type: 'boolean' },
  live: { type: 'boolean' }, release: { type: 'string' }, manifest: { type: 'string' }, 'compile-only': { type: 'boolean' },
  'resume-run': { type: 'string' }, 'authorize-unknown-retry': { type: 'boolean' }, 'unknown-call-id': { type: 'string' },
  'retry-reason': { type: 'string' }, 'approval-reference': { type: 'string' }, 'headerless-fixture': { type: 'boolean' },
} })
const workspace = resolve(values.workspace ?? process.cwd())
const authorizationPath = join(workspace, '.artifacts/deeptacit-model-stream-authorization.json')
interface Halt { at: string; reason: string; unknownBilling: boolean }
interface RetryAudit { at: string; release: string; actor: string; userApprovalReference: string; reason: string; priorRun: string; priorCallId: string; sessionId: string; run: string }
interface Authorization {
  scope: string; maxCalls: number; attemptsUsed: number; halted?: Halt; haltHistory?: Halt[]
  attempts: { at: string; run: string; ordinal: number; release: string }[]
  reauthorizations?: RetryAudit[]
  binding?: { fixtureDatabase: string; sessionId: string; caseId: string; budgetId: string }
}
const scope = 'DeepTacit streaming repair: at most six synthetic requests across all runs; never real business data'
const output = resolve(values.output ?? join(workspace, '.artifacts/deeptacit-model-stream-' + new Date().toISOString().replace(/[:.]/g, '-')))
invariant(!existsSync(output), 'output must be a new directory')
mkdirSync(output, { recursive: true, mode: 0o700 })

if (!values.runtime) {
  invariant(!values.live, 'source entry is compile-only; use the generated Electron bootstrap after an explicit parent release')
  const { build } = await import('tsdown')
  const hashes = sourceHashes(workspace)
  await build({ config: false, entry: { runtime: fileURLToPath(import.meta.url) }, outDir: output, platform: 'node', target: 'node24',
    format: 'esm', dts: false, clean: false, deps: { neverBundle: [/^@deepseek-ai\//, 'tsdown'] },
    outputOptions: { entryFileNames: 'runtime.mjs', inlineDynamicImports: true } })
  invariant(JSON.stringify(sourceHashes(workspace)) === JSON.stringify(hashes), 'production source changed during build; recompile before using this artifact')
  const manifest = { createdAt: new Date().toISOString(), workspace, sourceHashes: hashes, authorizationPath, sdkRoot: SDK_ROOT,
    networkRequestsDuringCompilation: 0, boundary: 'Production TacitProviderAdapter + postModel + Responses SSE parser + BudgetLedger, not a complete GUI/Engine or real-business acceptance.' }
  writeFileSync(join(output, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  if (!existsSync(authorizationPath)) writeFileSync(authorizationPath, JSON.stringify({ scope, maxCalls: 6, attemptsUsed: 0, attempts: [] } satisfies Authorization, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const bootstrap = `// Local SDK resolution only. No network is performed here.\nconst {registerHooks,createRequire}=require('node:module');\nconst {pathToFileURL}=require('node:url');\nconst req=createRequire(${JSON.stringify(join(SDK_ROOT, 'package.json'))});\nif(typeof registerHooks!=='function')throw new Error('Desktop Node must support registerHooks');\nlet resolvingSdk=false;\nregisterHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')&&!resolvingSdk){resolvingSdk=true;try{return {url:pathToFileURL(req.resolve(specifier)).href,shortCircuit:true}}finally{resolvingSdk=false}}return next(specifier,context)}});\nprocess.argv=[process.argv[0],${JSON.stringify(join(output, 'runtime.mjs'))},'--runtime','--workspace',${JSON.stringify(workspace)},'--manifest',${JSON.stringify(join(output, 'build-manifest.json'))},...process.argv.slice(2)];\nimport(pathToFileURL(${JSON.stringify(join(output, 'runtime.mjs'))}).href).catch(error=>{console.error('Acceptance bootstrap failed: '+String(error.code??'setup')+' '+String(error.message).slice(0,600));process.exitCode=1});\n`
  writeFileSync(join(output, 'bootstrap.cjs'), bootstrap)
  console.log(JSON.stringify({ compiled: true, output, authorizationPath, realRequests: 0,
    offlineCommand: `ELECTRON_RUN_AS_NODE=1 '${ELECTRON}' '${join(output, 'bootstrap.cjs')}' --offline --output '<new-output-directory>'`,
    liveCommandAfterReleaseOnly: `ELECTRON_RUN_AS_NODE=1 '${ELECTRON}' '${join(output, 'bootstrap.cjs')}' --live --release '<parent-release-id>' --output '<new-output-directory>'` }, null, 2))
} else {
  invariant(Boolean(values.offline) !== Boolean(values.live), 'choose exactly one of --offline or --live')
  invariant(values.manifest, 'compiled build manifest is required')
  const manifest = JSON.parse(readFileSync(values.manifest, 'utf8')) as { sourceHashes: Record<string, string> }
  invariant(JSON.stringify(sourceHashes(workspace)) === JSON.stringify(manifest.sourceHashes), 'source changed since compilation; stop and recompile')
  const live = values.live === true
  if (live) invariant(values.release && /^[A-Za-z0-9_.:-]{1,100}$/.test(values.release), 'an explicit parent release identifier is required')
  const sdk = await import('@deepseek-ai/dsh-llm')
  const { SessionId } = await import('@deepseek-ai/dsh-session')
  const { DatabaseSync } = await import('node:sqlite')
  const { BudgetLedger } = await import('../src/tacit/domain/budget.ts')
  const { TacitProviderAdapter } = await import('../src/tacit/domain/provider.ts')
  const report: Record<string, any> = { schema: 'deeptacit.model-stream-smoke.v1', startedAt: new Date().toISOString(), mode: live ? 'live-synthetic' : 'offline-fixture',
    output, boundary: 'Actual production adapter and SDK message constructors; not a complete Harness loop, GUI, real materials or business outcome.',
    syntheticOnly: true, realBusinessDataRead: false, realBusinessEnabled: false, maximumGlobalRealRequests: 6,
    authorizationPath, sourceHashes: manifest.sourceHashes, requests: [], phases: [] }
  let secret = 'offline-fixture-placeholder', requests = 0
  const clean = (text: string) => text.replaceAll(secret, '[REDACTED]').replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]').slice(0, 800)
  const resumeRun = values['resume-run'] ? resolve(values['resume-run']) : undefined
  invariant(!resumeRun || live, 'offline fixtures must never mutate the previous live fixture')
  let fixtureDatabase = join(output, 'fixture.sqlite')
  if (resumeRun) {
    fixtureDatabase = realpathSync(join(resumeRun, 'fixture.sqlite'))
    invariant(fixtureDatabase.startsWith(realpathSync(join(workspace, '.artifacts')) + sep), 'resume database must stay in isolated artifacts')
    const priorReport = JSON.parse(readFileSync(join(resumeRun, 'stream-smoke-report.json'), 'utf8'))
    invariant(priorReport.syntheticOnly === true && priorReport.realBusinessDataRead === false && priorReport.output === resumeRun, 'resume is limited to the original synthetic fixture')
  }
  const db = new DatabaseSync(fixtureDatabase)
  const store = { db, atomic<T>(fn: () => T): T { db.exec('BEGIN IMMEDIATE'); try { const value = fn(); db.exec('COMMIT'); return value } catch (error) { db.exec('ROLLBACK'); throw error } } } as unknown as Store
  const ledger = new BudgetLedger(store)
  const caseId = 'synthetic-addition-case', budgetId = 'synthetic-addition-budget'
  let sessionId = SessionId('synthetic-model-stream-' + Date.now())
  const priorCallIds = new Set(ledger.calls(caseId).map(call => call.callId))
  report.fixtureDatabase = fixtureDatabase
  report.priorLedgerRowsRetained = priorCallIds.size
  const rawBodies: any[] = [] // In-memory assertions only. Never persist raw requests, SSE or opaque replay state.
  let authorization: Authorization | undefined
  const readAuthorization = (allowHalted = false) => {
    const value = JSON.parse(readFileSync(authorizationPath, 'utf8')) as Authorization
    invariant(value.scope === scope && value.maxCalls === 6, 'global authorization scope/budget differs')
    invariant(Number.isSafeInteger(value.attemptsUsed) && value.attemptsUsed >= 0 && value.attemptsUsed <= 6, 'invalid cumulative request count')
    invariant(allowHalted || !value.halted, 'global authorization is halted; parent review is required and unknown billing must never be bypassed')
    return value
  }
  const persistAuthorization = (value: Authorization) => writeFileSync(authorizationPath, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  try {
    if (live) {
      authorization = readAuthorization(values['authorize-unknown-retry'] === true)
      invariant(authorization.attemptsUsed + 3 <= authorization.maxCalls, 'fewer than three authorized attempts remain; do not start a partial planned acceptance')
      if (authorization.binding) {
        invariant(resumeRun && fixtureDatabase === authorization.binding.fixtureDatabase, 'authorization remains bound to the prior fixture; fresh sessions are forbidden')
        invariant(authorization.binding.caseId === caseId && authorization.binding.budgetId === budgetId, 'bound case/budget mismatch')
        sessionId = SessionId(authorization.binding.sessionId)
      }
      if (values['authorize-unknown-retry']) {
        invariant(resumeRun && authorization.halted?.unknownBilling, 'explicit retry must name the halted original synthetic run')
        invariant(authorization.attempts.at(-1)?.run === resumeRun, 'resume must refer to the halted attempt, not an unrelated fixture')
        invariant(values['retry-reason'] && values['retry-reason'].trim().length >= 10 && values['retry-reason'].length <= 1000, 'explicit user-authorized retry reason is required')
        invariant(values['approval-reference'] && values['approval-reference'].length <= 300, 'reference to the new explicit user approval is required')
        const unknown = ledger.calls(caseId).find(call => call.callId === values['unknown-call-id'])
        invariant(unknown?.state === 'unknown' && !unknown.retryAuthorization && unknown.budgetId === budgetId, 'original unknown call must be retained and not already reauthorized')
        sessionId = SessionId(unknown.sessionId)
        report.pendingUnknownAuthorization = { callId: unknown.callId, sessionId, actor: 'Harness synthetic acceptance operator',
          reason: values['retry-reason'].trim(), userApprovalReference: values['approval-reference'] }
      } else invariant(!authorization.halted, 'unknown billing cannot be cleared without the explicit audited retry branch')
      const credentialsPath = '/Users/wangbin/.dsh/.credentials.yaml'
      const { statSync } = await import('node:fs')
      invariant((statSync(credentialsPath).mode & 0o077) === 0, 'credential store must be owner-only')
      const credentialsModule = await import(/* @vite-ignore */ join(SDK_ROOT, 'node_modules/@deepseek-ai/dsh-credentials-local/lib/index.js'))
      const credentialStore = credentialsModule.parseCredentialsDocument(readFileSync(credentialsPath, 'utf8'), credentialsPath)
      secret = credentialStore.refs.get('TRUSTEDTUNNEL_API_KEY')
      invariant(typeof secret === 'string' && secret.length > 0, 'configured credential is absent; no network request permitted')
      if (report.pendingUnknownAuthorization) {
        const pending = report.pendingUnknownAuthorization
        ledger.authorizeUnknownRetry(pending.callId, pending.actor, pending.reason)
        invariant(ledger.call(pending.callId)?.state === 'unknown', 'the original uncertain charge must never be falsely settled')
        const audit: RetryAudit = { at: new Date().toISOString(), release: values.release!, actor: pending.actor,
          userApprovalReference: pending.userApprovalReference, reason: pending.reason, priorRun: resumeRun!, priorCallId: pending.callId, sessionId, run: output }
        authorization.reauthorizations ??= []; authorization.reauthorizations.push(audit)
        authorization.haltHistory ??= []; authorization.haltHistory.push(authorization.halted!)
        delete authorization.halted
        authorization.binding = { fixtureDatabase, sessionId, caseId, budgetId }
        persistAuthorization(authorization)
        report.unknownRetryAuthorization = audit
        report.originalUnknownChargeRetained = true
        delete report.pendingUnknownAuthorization
      }
    }
    report.hostVersion = JSON.parse(readFileSync(join(SDK_ROOT, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8')).version
    report.nodeVersion = process.version
    ledger.configure({ id: budgetId, caseId, maxCalls: 6, maxInputTokens: 120000, maxOutputTokens: 6144, maxTotalTokens: 126144 })
    const config = { provider: 'compatible' as const, apiKey: secret, model: 'gpt-6.1-sol', apiBase: 'https://api.trustedtunnel.app/v1', protocol: 'responses' as const,
      timeoutMs: 60000, supportsImages: false }
    const observeFraming = (response: Response, item: Record<string, any>): Response => {
      const prefixLimit = 8192, prefix: Uint8Array[] = []
      let prefixBytes = 0
      const framing = { classification: 'unknown', observedPrefixBytes: 0, prefixLimit, bodyBytesSeen: 0, ended: false }
      item.responseFraming = framing
      const classify = () => {
        const bytes = Buffer.concat(prefix)
        const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').trimStart()
        framing.classification = /(?:^|\r?\n)(?:data|event):/.test(text) ? 'sse' : /^[\[{\"]/.test(text) ? 'json' : 'unknown'
        if (!response.ok) {
          let body: any; try { body = JSON.parse(text) } catch { return }
          const safe: Record<string, string> = {}
          const pick = (record: any, prefix = '') => {
            if (!record || typeof record !== 'object') return
            for (const field of ['detail', 'message', 'code', 'type', 'param']) if (typeof record[field] === 'string')
              safe[prefix + field] = clean(record[field]).replace(/(?:sk-|Bearer\s+)[A-Za-z0-9_.-]{8,}/gi, '[REDACTED]')
          }
          pick(body); pick(body?.error, 'error.')
          item.safeFailureDetail = safe // Never record arbitrary error objects, stack traces, input echoes, or the raw prefix.
        }
      }
      if (!response.body) { framing.ended = true; return response }
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          framing.bodyBytesSeen += chunk.byteLength
          if (prefixBytes < prefixLimit) {
            const part = chunk.slice(0, prefixLimit - prefixBytes)
            prefix.push(part); prefixBytes += part.byteLength; framing.observedPrefixBytes = prefixBytes; classify()
          }
          controller.enqueue(chunk) // Exact original bytes, no clone, tee, cancellation, replay or network retry.
        },
        flush() { framing.ended = true; classify() },
      }))
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
    }
    const transport: typeof fetch = async (url, init) => {
      const endpoint = String(url)
      invariant(endpoint === 'https://api.trustedtunnel.app/v1/responses', 'unexpected endpoint')
      invariant(requests < 3, 'this run may perform only the planned three requests')
      const body = JSON.parse(String(init?.body))
      invariant(body.model === config.model && body.stream === true && body.store === false, 'request must use the production streamed Responses protocol')
      rawBodies.push(body)
      const outputs = (body.input ?? []).filter((item: any) => item.type === 'function_call_output')
      const reasoning = (body.input ?? []).filter((item: any) => item.type === 'reasoning')
      const item: Record<string, any> = { ordinal: requests + 1, endpoint, model: body.model, bodyKeys: Object.keys(body), stream: body.stream,
        toolCount: body.tools?.length ?? 0, inputKinds: (body.input ?? []).map((input: any) => input.type ?? 'role:' + input.role),
        reasoningCount: reasoning.length, encryptedReasoningCount: reasoning.filter((input: any) => typeof input.encrypted_content === 'string').length,
        toolOutputs: outputs.map((input: any) => ({ callId: input.call_id, output: input.output })) }
      if (live) {
        authorization = readAuthorization()
        if (authorization.binding) invariant(authorization.binding.fixtureDatabase === fixtureDatabase && authorization.binding.sessionId === sessionId,
          'new dispatch must keep the audited original fixture and session binding')
        invariant(authorization.attemptsUsed < authorization.maxCalls, 'global six-attempt budget exhausted')
        authorization.attemptsUsed++
        authorization.attempts.push({ at: new Date().toISOString(), run: output, ordinal: requests + 1, release: values.release! })
        persistAuthorization(authorization) // Durable consumption precedes dispatch. No retry can hide an uncertain attempt.
      }
      requests++; report.requests.push(item)
      const start = Date.now()
      let response: Response
      if (live) response = await fetch(url, init)
      else {
        const outputItems = requests === 2 ? [
          { type: 'reasoning', id: 'synthetic-reasoning', encrypted_content: 'offline-synthetic-opaque-replay-only' },
          { type: 'function_call', id: 'synthetic-tool-item', call_id: 'synthetic-call-id', name: 'synthetic_add', arguments: '{"a":2,"b":3}', status: 'completed' },
        ] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: requests === 1 ? 'STREAM_OK_2718' : '5' }] }]
        const eventText = 'event: response.created\ndata: ' + JSON.stringify({ type: 'response.created', response: { id: 'offline-' + requests, status: 'in_progress' } }) + '\n\n'
          + 'event: response.completed\ndata: ' + JSON.stringify({ type: 'response.completed', response: { id: 'offline-' + requests, status: 'completed', output: outputItems, usage: { input_tokens: 20 + requests, output_tokens: 10 + requests } } }) + '\n\n'
        response = values['headerless-fixture'] ? new Response(new TextEncoder().encode(eventText))
          : new Response(eventText, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
      }
      item.httpStatus = response.status; item.contentType = response.headers.get('content-type'); item.headersElapsedMs = Date.now() - start
      return observeFraming(response, item)
    }
    const host = { configuration: () => config, ledger, transport,
      attribution: (id: string) => ({ caseId, budgetId, sessionId: id }), attachments: { readImage: async () => { throw new Error('Images are forbidden in synthetic streaming acceptance') } } }
    const collect = async (options: GenerateOptions) => {
      const chunks: StreamChunk[] = []
      for await (const chunk of new TacitProviderAdapter(host).stream(options)) chunks.push(chunk)
      const finish = chunks.findLast(chunk => chunk.type === 'finish')
      invariant(finish?.type === 'finish' && finish.replayState, 'stream must return terminal replay metadata')
      invariant(chunks.some(chunk => chunk.type === 'usage'), 'stream must report authoritative usage')
      const last = ledger.calls(caseId).at(-1)
      invariant(last?.state === 'settled' && Number.isSafeInteger(last.inputTokens) && Number.isSafeInteger(last.outputTokens), 'billing must settle with authoritative token usage; stop on unknown')
      const request = report.requests.at(-1)
      invariant(request.httpStatus === 200 && request.responseFraming?.classification === 'sse', 'actual gateway must return HTTP 200 with observed SSE framing; a missing media header is recorded, not invented')
      const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
      const blocks = chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block)
      const replay = JSON.parse(JSON.stringify(finish.replayState))
      return { text, blocks, replay, finish, call: last }
    }
    const base = { provider: 'compatible', model: config.model, sessionId, maxTokens: 1024 }
    const text = await collect({ ...base, messages: [sdk.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Reply exactly STREAM_OK_2718 and nothing else.' }] })] })
    invariant(text.text.trim() === 'STREAM_OK_2718', 'pure synthetic text response must match the expected marker')
    report.phases.push({ name: 'short-text', output: text.text, state: text.call.state, responseId: text.call.result?.responseId })
    const user = sdk.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Call synthetic_add exactly once with a=2 and b=3. Do not calculate or answer until its tool result is provided. After the tool result, reply only with the decimal integer, no other text.' }] })
    const tools = [{ name: 'synthetic_add', description: 'Add the two supplied integers; this tool is executed only by the synthetic test harness.',
      parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'], additionalProperties: false } }]
    const tool = await collect({ ...base, tools, messages: [user] })
    const calls = tool.blocks.filter(block => block.type === 'tool-call')
    invariant(calls.length === 1 && calls[0]?.type === 'tool-call' && calls[0].name === 'synthetic_add', 'tool stage must return only synthetic_add')
    const call = calls[0], args = JSON.parse(call.arguments)
    invariant(args.a === 2 && args.b === 3 && Object.keys(args).length === 2, 'tool arguments must be exactly the synthetic 2+3 task')
    const sum = args.a + args.b
    const priorOutput = tool.replay.response?.envelope?.responses_output ?? []
    const priorReasoning = priorOutput.filter((item: any) => item.type === 'reasoning')
    report.replayCoverage = { providerReasoningItems: priorReasoning.length, providerEncryptedReasoningItems: priorReasoning.filter((item: any) => typeof item.encrypted_content === 'string').length,
      opaqueValuesPersisted: false, serializedThroughFinishReplayState: true }
    report.phases.push({ name: 'function-call', tool: call.name, callId: call.id, arguments: { a: args.a, b: args.b }, state: tool.call.state, responseId: tool.call.result?.responseId })
    const assistant = sdk.createAssistantMessage({ content: tool.blocks, source: { provider: base.provider, model: base.model, replayState: tool.replay } })
    const result = sdk.createToolResultMessage({ callId: sdk.ToolCallId(call.id), isError: false, content: [{ type: 'text', text: String(sum) }] })
    const final = await collect({ ...base, tools, messages: [user, assistant, result] })
    invariant(final.text.trim() === '5', 'tool continuation final answer must be exactly 5')
    const continued = rawBodies[2]?.input ?? []
    invariant(continued.some((item: any) => item.type === 'function_call_output' && item.call_id === call.id && item.output === '5'), 'exact tool call id and synthetic output must be replayed')
    for (const item of priorOutput) invariant(continued.some((candidate: any) => JSON.stringify(candidate) === JSON.stringify(item)), 'all provider replay output items must survive unchanged')
    report.replayCoverage.returnedProviderItemsPreserved = true
    report.phases.push({ name: 'tool-result', output: final.text, state: final.call.state, responseId: final.call.result?.responseId })
    const callsInLedger = ledger.calls(caseId), newCalls = callsInLedger.filter(item => !priorCallIds.has(item.callId))
    invariant(newCalls.length === 3 && newCalls.every(item => item.state === 'settled'), 'all three new actual adapter calls must settle')
    invariant(callsInLedger.length === priorCallIds.size + 3, 'prior unknown/history rows must not be deleted')
    report.ledger = callsInLedger.map(item => ({ callId: item.callId, sessionId: item.sessionId, priorAttempt: priorCallIds.has(item.callId), state: item.state, provider: item.provider, model: item.model, inputTokens: item.inputTokens, outputTokens: item.outputTokens,
      retryAuthorization: item.retryAuthorization, responseId: item.result?.responseId, toolResultCount: item.request?.toolResultCount, responseDigest: item.result?.digest }))
    report.passed = true
  } catch (error) {
    report.passed = false
    const failed = error as Error & { failure?: { code?: string; status?: number } }
    report.failure = { name: failed.name, message: clean(failed.message), code: failed.failure?.code, status: failed.failure?.status }
    report.ledger = ledger.calls(caseId).map(item => ({ callId: item.callId, sessionId: item.sessionId, priorAttempt: priorCallIds.has(item.callId), state: item.state,
      inputTokens: item.inputTokens, outputTokens: item.outputTokens, retryAuthorization: item.retryAuthorization, diagnostic: item.diagnostic }))
    if (live && requests > 0) {
      authorization = JSON.parse(readFileSync(authorizationPath, 'utf8')) as Authorization
      authorization.halted = { at: new Date().toISOString(), reason: 'Acceptance failed; stop for explicit parent review. No automatic retry.', unknownBilling: ledger.calls(caseId).some(item => item.state === 'unknown' || item.state === 'dispatched') }
      persistAuthorization(authorization)
    }
    process.exitCode = 1
  } finally {
    report.actualRequestsThisRun = live ? requests : 0
    report.offlineFixtureRequests = live ? 0 : requests
    report.completedAt = new Date().toISOString()
    db.close()
    writeFileSync(join(output, 'stream-smoke-report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
    console.log(JSON.stringify({ output, report: join(output, 'stream-smoke-report.json'), passed: report.passed, actualRequestsThisRun: report.actualRequestsThisRun, failure: report.failure }, null, 2))
  }
}
