/** Real pinned Harness process + local Responses fixture. No external API or business originals. */
import { createServer } from 'node:http'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const root = mkdtempSync(join(tmpdir(), 'tacit-harness-')), state = join(root, 'state'), inputRoot = join(root, 'input')
mkdirSync(inputRoot); writeFileSync(join(inputRoot, 'production.txt'), '投料需按最新工艺单。\n异常批次需质量负责人确认。\n')
const workGraph = process.env.TACIT_SMOKE_WORK_GRAPH === '1'
const nativeImage = process.env.TACIT_SMOKE_IMAGE === '1'
if (nativeImage) writeFileSync(join(inputRoot, 'tiny.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64'))
let child: ChildProcess | undefined, log = '', sequence = 0, phase = 'start'
let interrupted = false, checkpoint = false
let restoredImage = false
const calls: { tool: string; arguments: unknown; resumed: boolean }[] = []
const errors: string[] = []
const observedOutputs = new Map<string, string>()
const toolCalls = new Map<string, string>()
const parsed = (value: unknown): any => {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return undefined }
}
const server = createServer(async (request, response) => {
  try {
    assert.equal(request.url, '/v1/responses'); assert.equal(request.method, 'POST')
    let text = ''; for await (const chunk of request) text += chunk
    const body = JSON.parse(text); assert.equal(body.store, false)
    if (nativeImage && phase === 'resumed' && body.input.some((item: any) => Array.isArray(item.content)
      && item.content.some((part: any) => part.type === 'input_image' && part.image_url?.startsWith('data:image/png;base64,')))) restoredImage = true
    assert(body.tools?.every((tool: any) => !/bash|shell|git|file_write/.test(tool.name)))
    const system = body.input.filter((item: any) => item.role === 'system').map((item: any) => item.content).join('\n')
    const results = body.input.filter((item: any) => item.type === 'function_call_output')
    for (const result of results) observedOutputs.set(result.call_id, JSON.stringify(result.output).slice(0, 1500))
    const last = (name: string) => parsed(results.filter((item: any) => toolCalls.get(item.call_id) === name).at(-1)?.output)
    const done = (name: string) => results.some((item: any) => toolCalls.get(item.call_id) === name)
    const worker = system.includes('当前任务：'), verifier = system.includes('"role":"verifier"')
    if (process.env.TACIT_SMOKE_INTERRUPT === '1' && !interrupted && worker && !verifier && done(nativeImage ? 'tacit_image' : 'tacit_read')) {
      interrupted = true; checkpoint = true
      // Hold the already-dispatched HTTP attempt until the host is terminated. Its result is unknown.
      await new Promise<void>(resolve => response.once('close', resolve)); return
    }
    let name: string | undefined, args: any
    if (!worker) {
      const candidates = body.input.filter((item: any) => item.role === 'user').flatMap((item: any) => {
        const contents = typeof item.content === 'string' ? [item.content] : (item.content ?? []).map((block: any) => block.text ?? '')
        return contents.flatMap((content: string) => { const match = content.match(/\{[\s\S]*"trigger_id"[\s\S]*\}/); const data = parsed(match?.[0]); return data?.trigger_id ? [data] : [] })
      })
      const candidate = candidates.at(-1)
      if (candidate) {
        const eventId = candidate.trigger_id
        const previously = body.input.some((item: any) => item.type === 'function_call' && item.name === 'tacit_route' && parsed(item.arguments)?.triggerId === eventId)
        if (!previously) {
          const eventRead = last('tacit_event')
          if (eventRead?.event?.id !== eventId) { name = 'tacit_event'; args = { eventId } }
          else if (process.env.TACIT_SMOKE_PUBLISH === '1' && eventRead.event.kind === 'verification.submitted' && !done('tacit_publish')) {
            name = 'tacit_publish'; args = { key: 'fixture-publish', caseId: eventRead.event.caseId,
              candidateRevisionId: eventRead.subject.candidateRevisionId, expectedRevision: 0 }
          } else { name = 'tacit_route'; const role = eventRead.event.kind === 'candidate.submitted' ? 'verifier' : 'investigator'
            args = { triggerId: eventId, decision: eventRead.event.kind === 'verification.submitted' ? 'ignore' : 'accept', role, title: '核读生产流程', reason: '固定协议评测' } }
        }
      }
    } else if (!done('tacit_materials')) { name = 'tacit_materials'; args = {} }
    else if (verifier && !done('tacit_candidate')) { name = 'tacit_candidate'; args = {} }
    else if (!done('tacit_read')) { const sources = last('tacit_materials').materials; name = 'tacit_read'; args = { sourceId: sources[0].id, regionId: sources[0].regions[0].id } }
    else if (nativeImage && !done('tacit_image')) { name = 'tacit_image'; args = { sourceId: last('tacit_materials').materials.find((source: any) => source.kind === 'png').id } }
    else if (workGraph && !done('tacit_work_graph')) { name = 'tacit_work_graph'; args = {} }
    else if (!verifier && !done('tacit_propose')) {
      const region = last('tacit_read'), citation = { sourceId: region.sourceId, regionId: region.regionId, quote: '投料需按最新工艺单。' }
      name = 'tacit_propose'; args = { key: 'fixture-proposal', objectId: 'production-output', expectedRevision: 0,
        output: { matters: [{ key: 'feeding', title: '投料依据', understanding: '投料以最新工艺单为依据', state: 'open', citations: [citation] }],
          knowledge: [{ key: 'feeding-rule', title: '投料工艺单依据', statement: '材料要求投料按最新工艺单', kind: 'rule',
            scope: { process: '集成电路—生产', product: '', stage: '投料', batch: '', sopVersion: '', node: '' },
            citations: [citation], counterEvidence: [], uncertainty: '版本确认机制仍待说明', relation: 'new', relatedKey: '', verification: 'candidate' }],
          artifacts: [{ key: 'feeding-check', title: '投料核对场景草案', kind: 'verification_scenarios', content: '核对投料依据是否为最新工艺单；本场景未实际执行。',
            findingKeys: ['feeding-rule'], citations: [citation], status: 'draft', execution: 'not_run' }],
          questions: [{ key: 'version', question: '如何确认最新工艺单版本？', reason: '材料未定义版本确认方法', findingKeys: ['feeding-rule'], citations: [] }], limitations: ['固定协议评测，不代表真实业务验收'] } }
    } else if (verifier && !done('tacit_verify')) {
      const region = last('tacit_read'), candidate = last('tacit_candidate'), citation = { sourceId: region.sourceId, regionId: region.regionId, quote: '投料需按最新工艺单。' }
      name = 'tacit_verify'; args = { key: 'fixture-verification', candidateRevisionId: candidate.id,
        verdict: process.env.TACIT_SMOKE_PUBLISH === '1' ? 'supported' : 'insufficient', reason: '投料依据有原文支持，场景为未执行草案，版本确认保留为追问', citations: [citation],
        ...(process.env.TACIT_SMOKE_PUBLISH === '1' ? { checks: candidate.checkTargets.map((target: any) => ({ ...target,
          verdict: 'supported', reasoning: '固定原文支持对应规则或场景草案；不表示业务已执行', citations: [citation] })) } : {}) }
    } else if (!done('tacit_report')) { name = 'tacit_report'; args = { state: 'ready', summary: '协议评测已提交；未替代真实业务验收' } }
    if (workGraph && name === 'tacit_propose') {
      const citation = args.output.knowledge[0].citations[0], scope = args.output.knowledge[0].scope
      const common = { title: '合成投料需求轨迹', scope, citations: [citation], basis: 'material_explicit', uncertainty: '合成协议场景，非真实业务验收', expectedRevision: 0 }
      args.output.workGraph = { schema: 'deeptacit.work-graph-proposal.v1', traces: [{ ...common, key: 'fixture-trace', schema: 'deeptacit.work-trace.v1', traceType: 'requirement_evolution',
        identity: { project: null, model: null, stage: '投料', batch: null, inspectionBatch: null, acceptanceRound: null, sopVersion: null }, identityGaps: ['合成材料无真实批次'], relatedTraceRevisionIds: [] }],
        events: [{ ...common, key: 'fixture-event', schema: 'deeptacit.work-event.v1', traceRevisionId: 'fixture-trace', eventType: 'requirement', description: citation.quote,
          participants: [], businessTime: null, inputs: ['工艺单'], outputs: ['投料要求'], outcome: 'unknown' }], decisions: [], relations: [] }
      args.output.knowledge[0].workGraphRevisionIds = ['fixture-event']
    }
    const callId = 'fixture-' + ++sequence
    if (name) { toolCalls.set(callId, name); calls.push({ tool: name, arguments: args, resumed: phase === 'resumed' }) }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ id: 'response-' + sequence, status: 'completed', output: name
      ? [{ type: 'reasoning', id: 'reasoning-' + sequence, summary: [] }, { type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args), status: 'completed' }]
      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '本轮评测完成。' }], status: 'completed' }], usage: { input_tokens: 100, output_tokens: 100 } }))
  } catch (error) { errors.push(String(error)); response.writeHead(500); response.end(JSON.stringify({ error: String(error) })) }
})
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let token = '', origin = '', cookie = ''
async function start() {
  log = ''; cookie = ''
  const address = server.address(); assert(address && typeof address !== 'string')
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/tacit-host.ts', '--state', state, '--port', '4323', '--input-root', inputRoot, '--watchdog'], {
    cwd: resolve('.'), env: { ...process.env, LLM_PROVIDER: 'xai', LLM_API_KEY: 'fixture-only', LLM_MODEL: 'fixture-harness',
      LLM_API_PROTOCOL: 'responses', LLM_API_BASE: `http://127.0.0.1:${address.port}/v1`, LLM_VISION_ENABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout!.on('data', chunk => { log += chunk }); child.stderr!.on('data', chunk => { log += chunk })
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const match = log.match(/http:\/\/127\.0\.0\.1:4323\/\?token=([^\s]+)/)
    if (match) {
      token = decodeURIComponent(match[1]!); origin = 'http://127.0.0.1:4323'
      try {
        if (!cookie) {
          const login = await fetch(origin + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
          cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
          await login.body?.cancel()
        }
        if ((await api('status')).runtime === 'superagent+harness') return
      } catch { /* The plugin can still be activating after webserver startup. */ }
    }
    if (child.exitCode !== null) throw new Error('Harness exited: ' + log.replace(/token=[^\s]+/g, 'token=[redacted]').slice(-3000))
    await sleep(250)
  }
  throw new Error('Harness startup timed out: ' + log.replace(/token=[^\s]+/g, 'token=[redacted]').slice(-5000))
}
async function api(path: string, payload?: unknown): Promise<any> {
  const response = await fetch(origin + '/tacit/api/' + path, { method: payload === undefined ? 'GET' : 'POST',
    headers: { Cookie: cookie, Origin: origin, 'x-tacit-request': '1', 'content-type': 'application/json' },
    ...payload === undefined ? {} : { body: JSON.stringify(payload) } })
  const data = await response.json(); if (!response.ok) throw new Error(JSON.stringify(data)); return data
}
async function stop() {
  const process = child; if (!process || process.exitCode !== null) return
  await new Promise<void>(resolve => { process.once('exit', () => resolve()); process.kill('SIGTERM') })
}
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  await start()
  const entryResponse = await fetch(origin + '/tacit', { headers: { Cookie: cookie }, redirect: 'manual' })
  assert.equal(entryResponse.status, 302); assert(entryResponse.headers.get('location')?.startsWith('/?tacit='))
  const login = await fetch(origin + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
  cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const shellResponse = await fetch(origin + '/', { headers: { Cookie: cookie }, redirect: 'manual' })
  assert.equal(shellResponse.status, 200); assert(!(await shellResponse.text()).includes('创建事项，下一步添加材料'))
  const workspaceResponse = await fetch(origin + '/tacit/workbench', { headers: { Cookie: cookie } })
  const workspaceHtml = await workspaceResponse.text()
  assert.equal(workspaceResponse.status, 200); assert(workspaceHtml.includes('创建事项，下一步添加材料'))
  assert(workspaceResponse.headers.get('content-security-policy')?.includes("frame-ancestors 'self'"))
  const csrf = workspaceHtml.match(/name="token" value="([^"]+)"/)?.[1]
  assert(csrf, 'Workbench form CSRF token is missing')
  const formResponse = await fetch(origin + '/tacit/cases/save', { method: 'POST', redirect: 'manual',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: csrf, action: 'save', key: 'fixture-form', caseId: '', expectedRevision: '0',
      title: '表单协议评测', objective: '检查平台内表单保存', scope: '合成数据', actor: 'fixture-human', note: '不调用模型' }) })
  assert.equal(formResponse.status, 303)
  assert(formResponse.headers.get('location')?.startsWith('/tacit/workbench?case='), 'Form submission escaped the embedded workbench')
  const savedForm = await fetch(origin + formResponse.headers.get('location'), { headers: { Cookie: cookie } })
  assert.equal(savedForm.status, 200); assert((await savedForm.text()).includes('表单协议评测'))
  await api('investigate', { key: 'smoke-command', caseId: 'fixture-production', title: '生产协议评测', objective: '核读投料依据并提出必要追问',
    scope: '集成电路生产', directory: inputRoot, actor: 'fixture-human', expectedRevision: 0, maxCalls: 50, maxTokens: 1200000 })
  if (process.env.TACIT_SMOKE_INTERRUPT === '1') {
    const checkpointDeadline = Date.now() + 15_000
    while (!checkpoint && Date.now() < checkpointDeadline) await sleep(100)
    assert(checkpoint, 'Harness never reached the interruption checkpoint')
    await stop(); phase = 'resumed'; await start()
    const interruptedCase = await api('cases?case=fixture-production')
    const unknown = interruptedCase.calls.find((call: any) => call.state === 'unknown')
    assert(unknown, 'Interrupted dispatch must keep an unknown billing record')
    await api('retry-unknown', { callId: unknown.callId, actor: 'fixture-human', reason: '恢复演练允许再次付费尝试，保留未知费用' })
    // The old runtime's failed attempt may already have reported a failed assignment. Retry through the original Engine only.
    const retryDeadline = Date.now() + 5000
    while (Date.now() < retryDeadline) {
      const task = (await api('cases?case=fixture-production')).tasks.findLast((task: any) => task.sessionId === unknown.sessionId)
      if (['waiting', 'failed', 'blocked'].includes(task?.status)) {
        await api('task', { caseId: 'fixture-production', ticketId: task.ticketId, action: 'retry', reason: '恢复中断调查' }); break
      }
      if ((await api('cases?case=fixture-production')).revisions.some((revision: any) => revision.kind === 'candidate')) break
      await sleep(100)
    }
  }
  let caseData: any
  const deadline = Date.now() + Number(process.env.TACIT_SMOKE_TIMEOUT_MS ?? 60_000)
  while (Date.now() < deadline) {
    caseData = await api('cases?case=fixture-production')
    if (caseData.revisions.some((revision: any) => revision.kind === (process.env.TACIT_SMOKE_PUBLISH === '1' ? 'publication' : 'verification'))) break
    await sleep(250)
  }
  assert(caseData.revisions.some((revision: any) => revision.kind === 'verification'), 'Missing verification; tools observed: ' + JSON.stringify(calls.slice(-8)) + '; fixture errors: ' + JSON.stringify(errors) + '; results: ' + JSON.stringify([...observedOutputs].slice(-8)))
  if (process.env.TACIT_SMOKE_PUBLISH === '1') {
    const published = caseData.revisions.find((revision: any) => revision.kind === 'publication')
    assert(published, 'Main Harness Session did not publish the independently verified candidate')
    assert.equal(published.value.expertConfirmation, false)
  }
  if (workGraph) {
    const graph = await api('work-graph?case=fixture-production')
    assert.equal(graph.total, 2); assert(graph.items.every((item: any) => item.machineVerified && !item.expertConfirmation))
    const workResponse = await fetch(origin + '/tacit/workbench?case=fixture-production&view=work', { headers: { Cookie: cookie } })
    assert.equal(workResponse.status, 200); const html = await workResponse.text(); assert(html.includes('构建业务轨迹与决策依据')); assert(html.includes('固定原件'))
  }
  assert.equal(new Set(caseData.tasks.map((task: any) => task.ticketId)).size, 2)
  const ids = [...new Set(caseData.tasks.map((task: any) => task.sessionId))], revisions = caseData.revisions.map((revision: any) => revision.id)
  assert.equal(ids.length, 2)
  const pageResponse = await fetch(origin + '/tacit/workbench?case=fixture-production', { headers: { Cookie: cookie } })
  assert.equal(pageResponse.status, 200); assert((await pageResponse.text()).includes('调查进度'))
  for (const ticketId of new Set(caseData.tasks.map((task: any) => task.ticketId))) await api('task', { caseId: 'fixture-production', ticketId, action: 'stop', reason: '人工停止恢复演练' })
  await stop(); phase = 'resumed'; await start()
  const reopened = await api('cases?case=fixture-production')
  assert.deepEqual([...new Set(reopened.tasks.map((task: any) => task.sessionId))], ids)
  assert.deepEqual(reopened.revisions.map((revision: any) => revision.id), revisions)
  assert(reopened.tasks.every((task: any) => task.status === 'ended'), 'Human-stopped tasks must not be revived')
  let watchdogRecovered = false
  if (process.env.TACIT_SMOKE_WATCHDOG === '1') {
    const supervisor = JSON.parse(readFileSync(join(state + '.host', 'supervisor.json'), 'utf8'))
    process.kill(supervisor.pid, 'SIGKILL')
    const recoveryDeadline = Date.now() + 60000
    while (Date.now() < recoveryDeadline) {
      const current = JSON.parse(readFileSync(join(state + '.host', 'supervisor.json'), 'utf8'))
      const lastToken = [...log.matchAll(/http:\/\/127\.0\.0\.1:4323\/\?token=([^\s]+)/g)].at(-1)?.[1]
      if (lastToken && decodeURIComponent(lastToken) !== token) { token = decodeURIComponent(lastToken); cookie = '' }
      if (current.pid !== supervisor.pid && current.status === 'running') {
        try {
          if (!cookie) {
            const login = await fetch(origin + '/?token=' + encodeURIComponent(token), { redirect: 'manual' })
            cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); await login.body?.cancel()
          }
          const recovered = await api('cases?case=fixture-production')
          assert(recovered.tasks.every((task: any) => task.status === 'ended'))
          assert.deepEqual(recovered.revisions.map((revision: any) => revision.id), revisions)
          watchdogRecovered = true; break
        } catch { /* Wait for the replacement Harness webserver and authentication. */ }
      }
      await sleep(250)
    }
    assert(watchdogRecovered, 'External watchdog failed to recover the crashed Harness child: ' + log.replace(/token=[^\s]+/g, 'token=[redacted]').slice(-3000))
  }
  if (nativeImage && interrupted) assert(restoredImage, 'Native tool attachment did not survive persisted Session recovery: ' +
    JSON.stringify([...observedOutputs].filter(([id]) => toolCalls.get(id) === 'tacit_image')))
  if (process.env.TACIT_SMOKE_PUBLISH === '1') {
    const checked = spawnSync(process.execPath, ['--experimental-transform-types', '--disable-warning=ExperimentalWarning',
      'scripts/tacit-release.ts', '--state', state, '--case', 'fixture-production'], { encoding: 'utf8', timeout: 30000, maxBuffer: 2000000 })
    assert.equal(checked.status, 2, 'Local Responses fixture must not pass real release acceptance: ' + checked.stderr)
    const gate = JSON.parse(checked.stdout)
    assert.equal(gate.lineages.length, 1, 'Published fixture has no auditable shared-runtime lineage')
    assert(gate.lineages[0].problems.length > 0 && gate.lineages[0].problems.every((problem: string) => problem.startsWith('No real ')),
      'Unexpected break in actual Harness publication lineage: ' + JSON.stringify(gate.lineages))
  }
  const report = { workGraph: workGraph ? 'passed' : 'not_exercised', runtime: 'real pinned Harness', protocol: 'local Responses fixture', externalApi: false, taskSessions: ids,
    revisions, tools: calls.map(call => call.tool), restart: 'passed', manualStop: 'passed', workbench: 'passed', platformEntry: 'passed', embeddedForm: 'passed',
    interruptedRecovery: interrupted ? 'passed' : 'not_exercised', nativeImageRecovery: nativeImage && interrupted ? 'passed' : 'not_exercised',
    watchdogRecovery: watchdogRecovered ? 'passed' : 'not_exercised', publication: process.env.TACIT_SMOKE_PUBLISH === '1' ? 'passed' : 'not_exercised',
    releaseLineage: process.env.TACIT_SMOKE_PUBLISH === '1' ? 'passed_fixture_rejected_as_real' : 'not_exercised', realBusinessAcceptance: 'pending' }
  mkdirSync('.artifacts/tacit-refactor-validation', { recursive: true })
  writeFileSync(workGraph ? '.artifacts/tacit-refactor-validation/work-graph-harness-smoke.json' : '.artifacts/tacit-refactor-validation/harness-smoke.json', JSON.stringify(report, null, 2))
  process.stdout.write(JSON.stringify(report) + '\n')
} finally { await stop(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }) }
