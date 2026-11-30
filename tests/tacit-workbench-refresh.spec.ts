// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { preserveWorkbenchScroll, syncWorkbenchContent } from '../src/client/workbench-refresh.ts'
import { attachConversationWorkspace } from '../src/client/conversation-workspace.ts'
import approvedLogo from '../src/client/assets/deeptacit-logo.svg?raw'

const path = '/tacit/workbench?case=production&view=overview'
const message = (text: string) => '<article class="wb-message"><p>' + text + '</p><small>17:00</small></article>'
const log = (text: string) => '<div class="wb-conversation" role="log">' + text + '</div>'
const results = (text: string) => '<aside class="dt-results">' + text + '</aside>'
const snapshot = (inside: string, caseId = 'production') => '<main data-tacit-poll-url="/tacit/workbench/status?case=' + caseId + '" data-tacit-revision="after">' + inside + '</main>'
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html' } })
const sync = (canApply = () => true, signal = new AbortController().signal) => syncWorkbenchContent(document, path, signal, canApply)
beforeEach(() => { window.history.replaceState(null, '', path); vi.stubGlobal('fetch', vi.fn()) })
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.getSelection()?.removeAllRanges() })

test.each([false, true])('new messages follow only a log already at its bottom (%s)', async atBottom => {
  document.body.innerHTML = log(message('已有'))
  const current = document.querySelector('.wb-conversation')!
  let height = 600
  Object.defineProperties(current, { scrollHeight: { get: () => height }, clientHeight: { value: 200 } })
  current.scrollTop = atBottom ? 400 : 120
  const append = current.append.bind(current)
  vi.spyOn(current, 'append').mockImplementation((...nodes) => { height = 900; append(...nodes) })
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(log(message('已有') + message('新增')))))
  expect(await sync()).toBe('after')
  expect(current.scrollTop).toBe(atBottom ? 900 : 120)
  expect(current.children).toHaveLength(2)
})

test('selected old text, expanded messages, source choices, unsent inputs and the drawer survive updates', async () => {
  const old = '<article class="wb-message"><p>旧消息</p><details><summary>完整消息</summary><p>详情</p></details></article>'
  document.body.innerHTML = log(old) + results('<article id="result">准备中</article>') + '<form><textarea>原输入</textarea><input type="checkbox" checked><input type="file"></form><dialog open><textarea>抽屉草稿</textarea></dialog>'
  const current = document.querySelector('.wb-conversation')!, oldMessage = current.firstElementChild!
  current.querySelector('details')!.open = true; current.scrollTop = 100
  const range = document.createRange(); range.selectNodeContents(current.querySelector('p')!); window.getSelection()!.addRange(range)
  const input = document.querySelector('textarea')!; input.value = '未发送的新内容'
  const file = document.querySelector('input[type=file]')!, drawer = document.querySelector('dialog')!
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(log(old + message('新消息')) + results('<article id="result">Skill 已生成</article>'))))
  await sync()
  expect(current.firstElementChild).toBe(oldMessage); expect(current.querySelector('details')!.open).toBe(true)
  expect(window.getSelection()!.toString()).toBe('旧消息'); expect(current.scrollTop).toBe(100)
  expect(document.querySelector('textarea')).toBe(input); expect(input.value).toBe('未发送的新内容')
  expect(document.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true)
  expect(document.querySelector('input[type=file]')).toBe(file); expect(document.querySelector('dialog')).toBe(drawer)
  expect(document.querySelector('.dt-results')!.textContent).toContain('Skill 已生成')
})

test('a moving latest-message window preserves read history and deduplicates messages', async () => {
  document.body.innerHTML = log(message('最早消息') + message('窗口内消息'))
  vi.mocked(fetch).mockImplementation(async () => reply(snapshot(log(message('窗口内消息') + message('最新消息')))))
  await sync(); await sync()
  expect(document.querySelectorAll('.wb-message')).toHaveLength(3)
  expect(document.querySelector('.wb-conversation')!.textContent).toContain('最早消息')
})

test('live assistant messages keep the approved logo and do not duplicate hydrated history', async () => {
  const assistant = (text: string) => '<article class="wb-message assistant"><div class="dt-message-sender"><span class="dt-logo" data-tacit-logo aria-hidden="true">DT</span><b>DeepTacit</b></div><p>' + text + '</p><small>17:00</small></article>'
  document.documentElement.setAttribute('data-tacit-surface', '')
  document.body.innerHTML = log(assistant('已有消息')) + '<textarea>草稿</textarea>'
  const workspace = attachConversationWorkspace(document)
  try {
    const current = document.querySelector('.wb-conversation')!, original = current.firstElementChild!
    const originalSvg = original.querySelector('svg')!, draft = document.querySelector('textarea')!
    draft.value = '未发送的纠正'
    expect(originalSvg).not.toBeNull()
    vi.mocked(fetch).mockImplementation(async () => reply(snapshot(log(assistant('已有消息') + assistant('新消息')))))
    await sync(); await sync()
    expect(current.children).toHaveLength(2)
    expect(current.firstElementChild).toBe(original)
    expect(original.querySelector('svg')).toBe(originalSvg)
    const parsed = new DOMParser().parseFromString(approvedLogo, 'text/html')
    const expected = parsed.querySelector('path')!.getAttribute('d')
    for (const node of current.querySelectorAll('[data-tacit-logo]')) {
      expect(node.querySelector('path')?.getAttribute('d')).toBe(expected)
      expect(node.textContent).not.toBe('DT')
    }
    expect(document.querySelector('textarea')).toBe(draft)
    expect(draft.value).toBe('未发送的纠正')
  } finally {
    workspace.cleanup()
    document.documentElement.removeAttribute('data-tacit-surface')
    document.documentElement.removeAttribute('data-tacit-embedded')
  }
})

test('result updates preserve expanded historical Skills and unsaved matter edits', async () => {
  const details = '<details class="dt-historical-skills"><summary>此前目标的 Skill · 1</summary><article id="old-skill">旧技能</article></details>'
  const editing = '<details class="dt-matter-details"><summary>事项信息</summary><form><input name="title" value="旧标题"></form></details>'
  document.body.innerHTML = results(details + editing)
  document.querySelector<HTMLDetailsElement>('.dt-historical-skills')!.open = true
  document.querySelector<HTMLDetailsElement>('.dt-matter-details')!.open = true
  const form = document.querySelector('form')!, input = document.querySelector('input')!; input.value = '未提交标题'; input.focus()
  expect(document.activeElement).toBe(input)
  const next = details.replace('· 1', '· 2').replace('</details>', '<article id="another">另一个 Skill</article></details>')
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(results(next + editing))))
  expect(await sync()).toBe('after')
  expect(document.querySelector<HTMLDetailsElement>('.dt-historical-skills')!.open).toBe(true)
  expect(document.querySelectorAll('.dt-historical-skills article')).toHaveLength(2)
  expect(document.querySelector('form')).toBe(form); expect(document.activeElement).toBe(input); expect(input.value).toBe('未提交标题')
})

test('one live snapshot updates both material counts without replacing either link', async () => {
  const page = (count: number) => '<header class="dt-topbar"><a class="dt-sources-link" href="?view=materials" aria-label="信息源，' + count +
    ' 份材料"><span data-tacit-material-count>' + count + '</span></a></header>' + results('<footer class="dt-output-foot">' +
      '<a href="?view=materials"><span>已关联 <span data-tacit-material-count>' + count + '</span> 份材料</span></a></footer>')
  document.body.innerHTML = page(179)
  const header = document.querySelector('.dt-sources-link')
  const footer = document.querySelector<HTMLAnchorElement>('.dt-output-foot a')!
  footer.focus()
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(page(181))))
  expect(await sync()).toBe('after')
  expect(document.querySelector('.dt-sources-link')).toBe(header)
  expect(header?.textContent).toBe('181')
  expect(header?.getAttribute('aria-label')).toBe('信息源，181 份材料')
  expect(document.querySelector('.dt-output-foot a')).toBe(footer)
  expect(footer.textContent).toBe('已关联 181 份材料')
  expect(document.activeElement).toBe(footer)
})

test('a focused card waits until focus leaves, while unrelated results update immediately', async () => {
  document.body.innerHTML = results('<article id="reading"><a href="#same">旧状态</a></article><article id="other">旧成果</article>')
  const link = document.querySelector('a')!; link.focus()
  vi.mocked(fetch).mockImplementation(async () => reply(snapshot(results('<article id="reading"><a href="#same">核验已通过</a></article><article id="other">新成果</article>'))))
  expect(await sync()).toBeUndefined()
  expect(document.activeElement).toBe(link); expect(document.querySelector('#reading')!.textContent).toBe('旧状态')
  expect(document.querySelector('#other')!.textContent).toBe('新成果')
  link.blur(); expect(await sync()).toBe('after')
  expect(document.querySelectorAll('#reading')).toHaveLength(1)
  expect(document.querySelector('#reading')!.textContent).toBe('核验已通过')
})

test.each(['<script>throw Error()</script>', '<img src="x" onerror="alert(1)">', '<a href="javascript:alert(1)">x</a>', '<iframe src="/private"></iframe>'])('embedded material cannot become active DOM: %s', async unsafe => {
  document.body.innerHTML = log(message('保留')) + results('<article>旧成果</article>')
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(log(message('新消息')) + results(unsafe))))
  await expect(sync()).rejects.toThrow('Invalid live content')
  expect(document.querySelector('.wb-conversation')!.textContent).toContain('保留')
  expect(document.querySelector('.dt-results')!.textContent).toBe('旧成果')
})

test.each(['https://other.invalid/tacit/workbench?case=production', '/tacit/workbench?case=another', '/tacit/delegation/submit?case=production'])('foreign, cross-case or mutating target %s is never requested', async target => {
  document.body.innerHTML = log(message('保留'))
  await expect(syncWorkbenchContent(document, target, new AbortController().signal, () => true)).rejects.toThrow('Invalid content sync target')
  expect(fetch).not.toHaveBeenCalled()
})

test('a snapshot from another case is rejected; requests cannot follow authorization redirects', async () => {
  document.body.innerHTML = log(message('保留'))
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(log(message('其他事项')), 'another')))
  await expect(sync()).rejects.toThrow('Invalid content snapshot')
  expect(document.querySelector('.wb-conversation')!.textContent).toContain('保留')
  expect(vi.mocked(fetch).mock.calls[0]![1]).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/html' } })
})

test.each([false, true])('a late snapshot after navigation or submission is not applied (%s)', async aborted => {
  document.body.innerHTML = log(message('保留'))
  const controller = new AbortController()
  vi.mocked(fetch).mockImplementation(async () => { if (aborted) controller.abort(); return reply(snapshot(log(message('迟到')))) })
  expect(await sync(() => aborted, controller.signal)).toBeUndefined()
  expect(document.querySelector('.wb-conversation')!.textContent).toContain('保留')
})

test('status layout updates preserve page and nested scroll positions', () => {
  document.body.innerHTML = '<main class="dt-main"><aside class="dt-results"></aside><div class="wb-conversation"></div></main>'
  const nodes = Array.from(document.querySelectorAll('.dt-main,.dt-results,.wb-conversation'))
  nodes.forEach((node, i) => { node.scrollTop = 20 + i; node.scrollLeft = 5 + i })
  preserveWorkbenchScroll(document, () => nodes.forEach(node => { node.scrollTop = 0; node.scrollLeft = 0 }))
  nodes.forEach((node, i) => { expect(node.scrollTop).toBe(20 + i); expect(node.scrollLeft).toBe(5 + i) })
})

test('a newly prepended Skill keeps the previously visible card at its reading position', async () => {
  document.body.innerHTML = results('<article id="old" class="dt-result-card">正在阅读的技能</article>')
  const sidebar = document.querySelector('.dt-results')!, old = document.querySelector('#old')!
  vi.spyOn(sidebar, 'getBoundingClientRect').mockImplementation(() => ({ top: 0, bottom: 400, height: 400 }) as DOMRect)
  vi.spyOn(old, 'getBoundingClientRect').mockImplementation(() => {
    const top = (document.querySelector('#new') ? 120 : 40) - sidebar.scrollTop
    return { top, bottom: top + 100, height: 100 } as DOMRect
  })
  const before = old.getBoundingClientRect().top
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(results('<article id="new" class="dt-result-card">新技能</article><article id="old" class="dt-result-card">正在阅读的技能</article>'))))
  await sync()
  expect(document.querySelector('#old')).toBe(old)
  expect(old.getBoundingClientRect().top).toBe(before)
})

test('live outcome refresh keeps active tab, search and unsent conversation while updating cards and counts', async () => {
  const { attachOutputWorkspace } = await import('../src/client/conversation-workspace.ts')
  const dashboard = (version: string) => results('<div class="dt-output-tabs"><button data-tacit-output-tab="knowledge">知识 ' + version + '</button><button data-tacit-output-tab="skills">技能</button></div><div class="dt-output-tools" data-tacit-output-ui><input data-tacit-knowledge-search></div><div id="dt-output-knowledge" data-tacit-output-panel="knowledge"><article data-knowledge-state="pending" data-knowledge-search="版本">' + version + '</article></div><div id="dt-output-skills" data-tacit-output-panel="skills">Skill ' + version + '</div>')
  document.body.innerHTML = '<div class="dt-workspace">' + dashboard('r1') + '<div id="dt-conversation-panel"><textarea name="message"></textarea>' + log(message('已有')) + '</div></div>'
  const cleanup = attachOutputWorkspace(document)
  try {
    const search = document.querySelector<HTMLInputElement>('[data-tacit-knowledge-search]')!, draft = document.querySelector('textarea')!
    search.value = '版本'; search.dispatchEvent(new Event('input', { bubbles: true })); draft.value = '未发送'
    document.querySelector<HTMLButtonElement>('[data-tacit-output-tab="skills"]')!.click()
    vi.mocked(fetch).mockResolvedValue(reply(snapshot(dashboard('r2') + log(message('已有') + message('新增')))))
    expect(await sync()).toBe('after'); await Promise.resolve(); await Promise.resolve()
    expect(document.querySelector('[data-tacit-knowledge-search]')).toBe(search); expect(search.value).toBe('版本')
    expect(document.querySelector('[data-tacit-output-tab="skills"]')!.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector<HTMLElement>('#dt-output-knowledge')!.hidden).toBe(true)
    expect(document.querySelector('#dt-output-skills')!.textContent).toBe('Skill r2')
    expect(draft.value).toBe('未发送'); expect(document.querySelectorAll('.wb-message')).toHaveLength(2)
  } finally { cleanup() }
})


test('reference fixed header and nested scrolling body update cards while preserving search controls', async () => {
  const dashboard = (text: string) => results('<div class="dt-result-head">计数 ' + text + '</div><div class="dt-result-scroll" data-tacit-live-container><section id="dt-output-knowledge" data-tacit-live-container><div class="dt-output-tools" data-tacit-output-ui><input type="search" value=""></div><div class="dt-knowledge-grid"><article>' + text + '</article></div></section></div><footer>来源</footer>')
  document.body.innerHTML = dashboard('旧')
  const field = document.querySelector('input')!; field.value = '未清空'; field.focus()
  const scroll = document.querySelector('.dt-result-scroll')!; scroll.scrollTop = 38
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(dashboard('新'))))
  expect(await sync()).toBe('after')
  expect(document.querySelector('.dt-knowledge-grid')!.textContent).toBe('新')
  expect(document.querySelector('.dt-result-head')!.textContent).toBe('计数 新')
  expect(document.querySelector('input')).toBe(field); expect(field.value).toBe('未清空'); expect(document.activeElement).toBe(field)
  expect(document.querySelector('.dt-result-scroll')).toBe(scroll); expect(scroll.scrollTop).toBe(38)
})

test.each(['search', 'card'] as const)('new first-card links never create a second result window while %s has focus', async focus => {
  const card = (id: string, revision: string, text: string) => '<article class="dt-knowledge-card" data-knowledge-object="' + id + '"><a href="?selected=' + revision + '">' + text + '</a></article>'
  const dashboard = (cards: string) => results('<div class="dt-result-head">成果</div><div class="dt-result-scroll" data-tacit-live-container><section id="dt-output-knowledge" data-tacit-live-container><div data-tacit-output-ui><input type="search"></div><div data-output-list="knowledge">' + cards + '</div></section></div><footer class="dt-output-foot">已关联材料</footer>')
  document.body.innerHTML = dashboard(card('known', 'rev-1', '正在阅读'))
  const panel = document.querySelector('.dt-results')!, scroll = panel.querySelector('.dt-result-scroll')!
  const list = scroll.querySelector('[data-output-list]')!, original = list.querySelector('article')!
  const field = scroll.querySelector('input')!, link = original.querySelector('a')!
  field.value = '未清空的搜索'
  const active = focus === 'search' ? field : link
  const footer = panel.querySelector('footer')!
  active.focus(); scroll.scrollTop = 38
  const before = 80
  vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 400, height: 400 } as DOMRect)
  vi.spyOn(original, 'getBoundingClientRect').mockImplementation(() => {
    const top = before + 38 + (list.querySelector('[data-knowledge-object="new"]') ? 150 : 0) - scroll.scrollTop
    return { top, bottom: top + 100, height: 100 } as DOMRect
  })
  vi.mocked(fetch).mockImplementation(async () => reply(snapshot(dashboard(card('new', 'rev-new', '新增知识') + card('known', 'rev-2', '已修订的知识')))))
  await sync()
  expect(panel.querySelectorAll('.dt-result-scroll')).toHaveLength(1)
  expect(panel.querySelector('[data-output-list]')).toBe(list)
  expect(panel.children).toHaveLength(3); expect(panel.lastElementChild).toBe(footer)
  expect(scroll.querySelector('input')).toBe(field); expect(field.value).toBe('未清空的搜索')
  expect(document.activeElement).toBe(active)
  if (focus === 'card') {
    expect(original.querySelector('a')).toBe(link)
    expect(original.getBoundingClientRect().top).toBe(before)
  }
  active.blur(); expect(await sync()).toBe('after')
  expect(panel.querySelectorAll('[data-knowledge-object]')).toHaveLength(2)
  expect(list.querySelector('[data-knowledge-object="known"]')?.textContent).toBe('已修订的知识')
})

test('live naming updates the header and sidebar without losing a manually edited title', async () => {
  const title = (name: string, revision: number) => '<h1 data-case-display-title>' + name + '</h1>' +
    '<a class="dt-matter" data-matter-id="production"><span class="name">' + name + '</span></a>' +
    '<dialog class="dt-settings-dialog"><input name="title" value="' + name + '">' +
    '<input name="expectedTitleRevision" value="' + revision + '">' +
    '<details data-case-name-history><summary>命名记录</summary><p>' + name + '</p></details></dialog>'
  document.body.innerHTML = title('临时名称', 1) + log('')
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(title('半导体芯片设计', 2) + log(''))))
  await sync()
  const field = document.querySelector<HTMLInputElement>('input[name="title"]')!
  const version = document.querySelector<HTMLInputElement>('input[name="expectedTitleRevision"]')!
  expect(document.querySelector('h1')?.textContent).toBe('半导体芯片设计')
  expect(document.querySelector('.dt-matter .name')?.textContent).toBe('半导体芯片设计')
  expect(field.value).toBe('半导体芯片设计')
  expect(version.value).toBe('2')
  field.value = '用户正在改名'
  vi.mocked(fetch).mockResolvedValue(reply(snapshot(title('AI设计芯片', 3) + log(''))))
  await sync()
  expect(document.querySelector('h1')?.textContent).toBe('AI设计芯片')
  expect(document.querySelector('[data-case-name-history] p')?.textContent).toBe('AI设计芯片')
  expect(field.value).toBe('用户正在改名')
  expect(version.value).toBe('2')
})
