import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { TacitStore } from '../src/tacit/store.ts'
import { Investigations } from '../src/tacit/execution/service.ts'
import { investigationPage, INVESTIGATION_SCRIPT } from '../src/tacit/execution/page.ts'
import { page } from '../src/tacit/page.ts'
import { searchEvidence } from '../src/tacit/execution/evidence-workspace.ts'
import { STATUS_SCRIPT } from '../src/tacit/panels.ts'
import { startServer } from '../src/tacit/server.ts'

const root = mkdtempSync(join(tmpdir(), 'tacit-usability-'))
after(() => rmSync(root, { recursive: true, force: true }))
function fixture(name: string) {
  const state = join(root, name), input = join(state, 'input'); mkdirSync(input, { recursive: true })
  writeFileSync(join(input, 'chat.txt'), '报告应由本次参验人员确认。\n实施方：已修改，待业务复测。')
  const store = new TacitStore(join(state, 'tacit.sqlite')), project = 'synthetic'
  const workCase = store.save(project, { action: 'save', key: 'case', caseId: '', expectedRevision: 0, title: '生产业务',
    objective: '恢复生产规则', scope: '合成生产范围', actor: '测试', note: '合成材料' }).workCase!
  const configuration = () => { throw new Error('尚未配置模型') }
  const service = new Investigations(store, project, { state: join(state, 'execution'), inputRoot: input, configuration })
  const render = (query: Record<string, string> = {}) => new JSDOM(investigationPage(service, store, 'test-token', new URLSearchParams(query)), { url: 'http://localhost' }).window.document
  return { state, input, store, project, workCase, service, configuration, render,
    run: async (key: string, parentRunId?: string) => {
      const started = service.start({ key, caseId: workCase.id, expectedRevision: 1, directory: input, mode: 'collect', runtime: 'bounded', parentRunId, budget: { maxLinks: 0 } })
      await service.idle(); return service.repository.get(project, started.id)!
    }, close: async () => { await service.close(); store.close() } }
}
test('home preserves the current case when entering directory investigation and keeps demo case IDs out of the real workspace', async () => {
  const f = fixture('home')
  try {
    const document = new JSDOM(page(f.store, f.project, 'token', new URLSearchParams({ case: f.workCase.id }))).window.document
    const link = [...document.querySelectorAll('a')].find(a => a.classList.contains('button') && a.textContent!.includes('分析文件和附件'))!
    assert.equal(new URL(link.getAttribute('href')!, 'http://localhost').searchParams.get('case'), f.workCase.id)
    assert.ok(document.querySelector('a[href="#input"]'))
    const demo = new JSDOM(page(f.store, f.project, 'token', new URLSearchParams({ case: f.workCase.id }), '', { demo: true, base: '/demo' })).window.document
    assert.equal([...demo.querySelectorAll('a')].find(a => a.textContent === '分析文件和附件')!.getAttribute('href'), '/investigation')
  } finally { await f.close() }
})
test('case entry opens its latest run while explicit history remains fixed and links back to the latest', async () => {
  const f = fixture('continuity')
  try {
    const first = await f.run('first'), latest = await f.run('latest', first.id)
    const document = f.render({ case: f.workCase.id })
    assert.equal(document.querySelector('input[name="runId"]')!.getAttribute('value'), latest.id)
    assert.match(document.querySelector('#overview')!.textContent!, /材料已就绪，待生成分析/)
    assert.ok(!document.querySelector('#overview')!.textContent!.includes('部分完成'))
    const historical = f.render({ run: first.id })
    assert.equal(historical.querySelector('input[name="runId"]')!.getAttribute('value'), first.id)
    assert.match(historical.querySelector('#overview')!.textContent!, /正在查看历史调查/)
    assert.equal(f.render().querySelector('input[name="runId"]')!.getAttribute('value'), latest.id)
    assert.throws(() => f.render({ case: 'foreign' }), /未找到/)
    assert.equal(latest.calls.length, 0)
  } finally { await f.close() }
})
test('collect and failure states expose useful next actions without selecting unavailable models or auto-authorizing unknown retries', async () => {
  const f = fixture('next-action')
  try {
    const run = await f.run('collect'), document = f.render({ run: run.id })
    const form = document.querySelector<HTMLFormElement>('form[action="/investigation/resume"]')!
    assert.equal(form.querySelector<HTMLSelectElement>('select[name="mode"]')!.value, 'collect')
    assert.equal(form.querySelector('input[name="retryUnknown"]'), null)
    assert.match(document.querySelector('#exports')!.textContent!, /不包含尚未生成的业务分析/)
    run.status = 'waiting'; run.mode = 'model'; run.error = '模型服务请求失败：429'
    run.calls.push({ id: 'unknown', kind: 'synthetic', at: run.at, status: 'unknown' }); f.service.repository.save(run)
    const failed = f.render({ run: run.id })
    assert.match(failed.querySelector('#progress > [role="status"]')!.textContent!, /429/)
    assert.equal(failed.querySelector<HTMLInputElement>('input[name="retryUnknown"]')!.checked, false)
    assert.ok(failed.querySelector('a[href="#progress"]'))
    assert.equal(failed.querySelector('form[action="/investigation/start"] select[name="runtime"]')!.closest('details')!.hasAttribute('open'), false)
  } finally { await f.close() }
})
test('browsing permission gaps lists sources with no readable regions rather than hiding them behind empty text results', async () => {
  const f = fixture('permission-browse')
  try {
    const run = await f.run('collect'), original = run.sources[0]!
    run.sources.push({ ...structuredClone(original), id: 'denied', kind: 'remote', title: '待授权文档', paths: ['https://synthetic.feishu.cn/wiki/Doc'],
      parents: [{ sourceId: original.id, locator: original.regions[0]!.locator }], regions: [], coverage: 'permission_required', warnings: ['缺少读取权限'] })
    f.service.repository.save(run)
    const result = searchEvidence(run, { coverage: 'permission_required', browse: '1' })
    assert.equal(result.mode, 'sources'); assert.equal(result.total, 1); assert.equal(result.materials[0]!.sourceId, 'denied')
    const document = f.render({ run: run.id, coverage: 'permission_required', browse: '1' })
    assert.match(document.querySelector('#materials')!.textContent!, /待授权文档/)
    assert.ok(!document.querySelector('#materials')!.textContent!.includes('没有找到匹配材料'))
    const selected = f.render({ run: run.id, source: 'denied' })
    assert.match(selected.querySelector('#source')!.textContent!, /缺少读取权限/)
    const empty = f.render({ run: run.id, coverage: 'unsupported', browse: '1' })
    const recover = new URL(empty.querySelector('.empty-state a')!.getAttribute('href')!, 'http://localhost')
    assert.equal(recover.searchParams.get('coverage'), 'all'); assert.equal(recover.searchParams.get('browse'), '1')
    assert.equal(searchEvidence(run, { q: '待授权文档' }).mode, 'regions')
  } finally { await f.close() }
})
test('search recovery and original-source navigation preserve keyword, page and type filters', async () => {
  const f = fixture('search-navigation')
  try {
    const run = await f.run('collect'), source = run.sources[0]!
    const document = f.render({ run: run.id, q: '不存在的词', kind: 'docx', offset: '20', source: source.id, region: source.regions[0]!.id })
    assert.match(document.querySelector('.empty-state')!.textContent!, /缩短关键词/)
    const back = [...document.querySelectorAll('#source > a')].find(a => a.textContent!.includes('返回材料检索'))!
    const url = new URL(back.getAttribute('href')!, 'http://localhost')
    assert.equal(url.searchParams.get('q'), '不存在的词'); assert.equal(url.searchParams.get('kind'), 'docx'); assert.equal(url.searchParams.get('offset'), '20')
    assert.equal(url.searchParams.has('source'), false); assert.equal(url.hash, '#materials')
    const remove = document.querySelector('a[aria-label="移除关键词：不存在的词"]')!
    const recovery = new URL(remove.getAttribute('href')!, 'http://localhost')
    assert.equal(recovery.searchParams.get('q'), ''); assert.equal(recovery.searchParams.get('kind'), 'docx'); assert.equal(recovery.searchParams.get('offset'), '0')
  } finally { await f.close() }
})
test('failed start submissions retain the case, directory and advanced choices without inserting submitted HTML', async () => {
  const f = fixture('draft')
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    await f.service.close()
    server = await startServer(join(f.state, 'tacit.sqlite'), f.project, 0, { configuration: f.configuration,
      execution: { state: join(f.state, 'execution'), inputRoot: f.input } })
    const first = new JSDOM(await (await fetch(server.url + '/investigation?case=' + f.workCase.id)).text()).window.document
    const token = first.querySelector<HTMLInputElement>('input[name="token"]')!.value
    const directory = f.input + '/<script>unsafe</script>'
    const response = await fetch(server.url + '/investigation/start', { method: 'POST', headers: { Origin: server.url }, body: new URLSearchParams({
      token, key: 'failed', caseId: f.workCase.id, expectedRevision: '9', directory, mode: 'collect', runtime: 'harness', refreshLinks: 'incomplete'
    }) })
    assert.equal(response.status, 409)
    const document = new JSDOM(await response.text()).window.document
    assert.equal(document.querySelector<HTMLInputElement>('input[name="directory"]')!.value, directory)
    assert.equal(document.querySelector<HTMLInputElement>('input[name="caseId"]')!.value, f.workCase.id)
    assert.equal(document.querySelector<HTMLSelectElement>('select[name="runtime"]')!.value, 'harness')
    assert.equal(document.querySelector<HTMLSelectElement>('select[name="refreshLinks"]')!.value, 'incomplete')
    assert.equal(document.querySelectorAll('script:not([src])').length, 0)
    assert.equal(document.querySelector('#new-investigation')!.hasAttribute('open'), true)
  } finally { if (server) await server.close(); await f.close() }
})
test('submission feedback prevents double posts, restores on browser back and does not lock file downloads', () => {
  const dom = new JSDOM('<form method="post" action="/investigation/start"><input value="保留输入"><button data-busy-label="正在建立调查…">开始调查</button></form><form method="post" action="/investigation/export.zip"><button>下载</button></form>', { url: 'http://localhost', runScripts: 'outside-only' })
  try {
    dom.window.eval(INVESTIGATION_SCRIPT)
    const form = dom.window.document.forms[0]!, button = form.querySelector('button')!
    assert.equal(form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })), true)
    assert.equal(button.disabled, true); assert.equal(button.textContent, '正在建立调查…')
    assert.equal(form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })), false)
    dom.window.dispatchEvent(new dom.window.Event('pageshow'))
    assert.equal(button.disabled, false); assert.equal(button.textContent, '开始调查'); assert.equal(form.querySelector('input')!.value, '保留输入')
    const download = dom.window.document.forms[1]!
    download.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    assert.equal(download.querySelector('button')!.disabled, false)
  } finally { dom.window.close() }
})
test('background completion preserves unsent inputs and offers a refresh link', async () => {
  const dom = new JSDOM('<input><p data-investigation-run="synthetic"></p>', { url: 'http://localhost/investigation?run=synthetic', runScripts: 'outside-only' })
  let finish!: (value: Response) => void
  try {
    dom.window.fetch = (() => new Promise(resolve => { finish = resolve })) as typeof fetch
    dom.window.eval(INVESTIGATION_SCRIPT)
    const input = dom.window.document.querySelector('input')!; input.value = '尚未提交的关键词'
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    finish(new Response(JSON.stringify({ stage: 'publish', status: 'completed', sources: 1, calls: 1 })))
    await new Promise(resolve => setImmediate(resolve))
    assert.match(dom.window.document.querySelector('p')!.textContent!, /未提交的输入/)
    assert.equal(input.value, '尚未提交的关键词')
    assert.equal(dom.window.document.querySelector('a')!.href, dom.window.location.href)
  } finally { dom.window.close() }
})

test('beginner entry separates file analysis from optional pasted text and labels manual results accurately', async () => {
  const f = fixture('beginner-home')
  try {
    const empty = new JSDOM(page(f.store, f.project, 'token')).window.document
    assert.equal(empty.querySelector('.task-options .button')!.getAttribute('href'), '#case-setup')
    assert.equal(empty.querySelector('form[action="/cases/save"] input[name="actor"]')!.getAttribute('value'), '本地用户')
    const result = f.store.save(f.project, { action: 'result', key: 'manual', caseId: f.workCase.id, expectedRevision: 1,
      content: '合成的人工结论', limitations: '尚未核验', actor: '测试', note: '测试来源说明' })
    const document = new JSDOM(page(f.store, f.project, 'token', new URLSearchParams({ case: f.workCase.id, result: result.resultId! }))).window.document
    assert.equal(document.querySelector('.text-workflow')!.hasAttribute('open'), false)
    assert.match(document.querySelector('#output .result-origin')!.textContent!, /人工录入/)
    assert.equal(document.querySelector('nav[aria-label="主导航"]')!.textContent!.includes('多文件业务调查'), false)
    assert.equal(document.querySelectorAll('.start-steps li').length, 4)
  } finally { await f.close() }
})

test('beginner workflow points at available actions and does not offer missing AI results as existing output', async () => {
  const f = fixture('beginner-flow')
  try {
    const before = f.render({ case: f.workCase.id })
    assert.equal(before.querySelector('.workflow [aria-current="step"]')!.getAttribute('href'), '#new-investigation')
    assert.equal(before.querySelector('.workflow a[href="#knowledge"]'), null)
    assert.match(before.querySelector('#new-investigation')!.textContent!, /本机文件夹/)
    const run = await f.run('collect'), document = f.render({ run: run.id })
    assert.equal(document.querySelector('.workflow [aria-current="step"]')!.getAttribute('href'), '#progress')
    assert.equal(document.querySelector('.section-nav a[href="#knowledge"]'), null)
    assert.equal(document.querySelector('#materials .finding a')!.textContent, 'chat.txt')
    assert.match(document.querySelector('.usage-help')!.textContent!, /不生成业务结论/)
    for (const link of document.querySelectorAll<HTMLAnchorElement>('.section-nav a, .workflow a[href^="#"]')) {
      assert.ok(document.querySelector(link.getAttribute('href')!), 'Every step opens an existing section')
    }
  } finally { await f.close() }
})

test('pasted-text and add-material links reveal their collapsed panels on entry and same-page navigation', () => {
  for (const script of [STATUS_SCRIPT, INVESTIGATION_SCRIPT]) {
    const dom = new JSDOM('<details id="new-investigation"><summary>添加</summary></details><details><summary>文字分析</summary><article id="input"></article><article id="analysis"></article></details>',
      { url: 'http://localhost/#input', runScripts: 'outside-only' })
    try {
      dom.window.eval(script)
      assert.equal(dom.window.document.querySelector('#input')!.parentElement!.hasAttribute('open'), true)
      dom.window.history.replaceState(null, '', '#new-investigation')
      dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'))
      assert.equal(dom.window.document.querySelector('#new-investigation')!.hasAttribute('open'), true)
    } finally { dom.window.close() }
  }
})

test('file analysis button describes the selected action before submitting', () => {
  const dom = new JSDOM('<form method="post" action="/investigation/start"><select name="mode"><option value="collect">整理</option><option value="model">分析</option></select><button data-busy-label="处理中">开始</button></form>',
    { url: 'http://localhost/', runScripts: 'outside-only' })
  try {
    dom.window.eval(INVESTIGATION_SCRIPT)
    const mode = dom.window.document.querySelector('select')!, button = dom.window.document.querySelector('button')!
    assert.equal(button.textContent, '读取并整理材料')
    mode.value = 'model'; mode.dispatchEvent(new dom.window.Event('change'))
    assert.equal(button.textContent, '生成业务分析（调用 AI）')
    assert.equal(dom.window.document.forms[0]!.dataset.submitting, undefined)
  } finally { dom.window.close() }
})
