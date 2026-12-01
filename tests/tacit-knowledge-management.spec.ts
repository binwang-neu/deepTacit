// @vitest-environment jsdom
import { expect,test,vi } from 'vitest'
import { attachKnowledgeManagement } from '../src/client/knowledge-management.ts'
import { attachOutputWorkspace } from '../src/client/conversation-workspace.ts'
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve()}
const detail = (label: string, action: string, supplement?: string) => `<article id="knowledge-detail" data-knowledge-object="k"><p class="eyebrow">${label}</p>
 <div class="dt-knowledge-detail-heading"><button type="button" popovertarget="knowledge-management">管理知识</button></div>
 <p role="status" data-knowledge-save-result></p>
 <section id="knowledge-management" class="dt-knowledge-management" popover><button type="button" popovertarget="knowledge-management" popovertargetaction="hide">关闭</button>
 <div class="dt-knowledge-management-actions"><form method="post" action="/tacit/knowledge/manage" data-tacit-knowledge-manage>
 <input name="caseId" value="a"><input name="key" value="fixed"><input type="hidden" name="action" value="${action === '归档' ? 'archive' : 'restore'}"><button type="submit">${action}</button></form></div><p data-knowledge-action-status></p></section>
 ${supplement ? '<section id="knowledge-supplement"><button type="button">' + supplement + '</button></section>' : ''}
 <details open><summary>原文</summary><p>保留展开的原文</p></details><section id="knowledge-verify">快速验证</section></article>`
test('knowledge organization closes the popup only after saving in place and keeps the detail, draft and list filters',async()=>{
 window.history.replaceState(null,'','/tacit/workbench?case=a')
 const otherCard = '<article data-knowledge-object="other" data-knowledge-state="pending" data-knowledge-lifecycle="active">其他知识</article>'
 const card = (lifecycle: string) => '<article data-knowledge-object="k" data-knowledge-state="pending" data-knowledge-lifecycle="' + lifecycle + '"></article>'
 document.body.innerHTML='<div class="dt-workspace"><div class="dt-results"><button data-tacit-output-tab="knowledge" id="dt-tab-knowledge"><span class="result-count">2</span></button><button data-knowledge-lifecycle-filter="active"></button><button data-knowledge-lifecycle-filter="archived"></button><div class="dt-result-scroll"><div data-output-list="knowledge">'+card('active')+otherCard+'</div></div></div></div><textarea>未发送的消息</textarea><dialog class="dt-drawer" open><div class="dt-drawer-content">'+detail('当前知识','归档')+'</div></dialog>'
 const release=attachKnowledgeManagement(document), outputs=attachOutputWorkspace(document)
 const popup=document.querySelector<HTMLElement>('#knowledge-management')!, evidence=document.querySelector('details')
 const spy=vi.fn(async(_url: string, _options: RequestInit)=>new Response(JSON.stringify({caseId:'a',state:'archived',knowledgeObjectId:'k',detail:detail('已归档','恢复到当前'),knowledge:{count:1,html:card('archived')+otherCard}}),{headers:{'Content-Type':'application/json'}}))
 spy.mockResolvedValueOnce(Response.json({error:'保存失败，请重试'},{status:409}))
 vi.stubGlobal('fetch',spy)
 try{
  const drawer=document.querySelector<HTMLElement>('.dt-drawer-content')!
  const scroll=document.querySelector<HTMLElement>('.dt-result-scroll')!, unaffected=scroll.querySelector('[data-knowledge-object="other"]')
  scroll.scrollTop=32
  drawer.addEventListener('submit', event => event.stopPropagation())
  vi.spyOn(document.querySelector('dialog')!, 'getBoundingClientRect').mockReturnValue({
    left: 380, top: 32, right: window.innerWidth - 10, bottom: window.innerHeight - 20,
  } as DOMRect)
  drawer.scrollTop=40
  popup!.dispatchEvent(Object.assign(new Event('beforetoggle'),{newState:'open'}))
  expect(popup.style.getPropertyValue('--dt-knowledge-inset-left')).toBe('380px')
  expect(popup.style.getPropertyValue('--dt-knowledge-inset-top')).toBe('32px')
  expect(popup.style.getPropertyValue('--dt-knowledge-inset-right')).toBe('10px')
  expect(popup.style.getPropertyValue('--dt-knowledge-inset-bottom')).toBe('20px')
  drawer.scrollTop=0
  popup!.dispatchEvent(Object.assign(new Event('toggle'),{newState:'open'}))
  expect(drawer.scrollTop).toBe(40)
  drawer.scrollTop=0
  popup!.dispatchEvent(Object.assign(new Event('toggle'),{newState:'closed'}))
  expect(drawer.scrollTop).toBe(40)
  const form = document.querySelector('form')!
  let popupOpen = true
  const matches = popup.matches.bind(popup)
  vi.spyOn(popup,'matches').mockImplementation(selector => selector === ':popover-open' ? popupOpen : matches(selector))
  const hidePopover = vi.fn(() => { popupOpen = false })
  Object.defineProperty(popup,'hidePopover',{value:hidePopover})
  // Chromium exposes the named action input as form.action. JSDOM does not.
  Object.defineProperty(form, 'action', { value: form.elements.namedItem('action') })
  form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))
  await flush()
  expect(hidePopover).not.toHaveBeenCalled()
  expect(popup.querySelector('[data-knowledge-action-status]')?.textContent).toBe('保存失败，请重试')
  const event = new Event('submit', { bubbles: true, cancelable: true })
  form.dispatchEvent(event)
  await flush()
  expect(event.defaultPrevented).toBe(true)
  expect(spy).toHaveBeenCalledTimes(2)
  expect(new URL(spy.mock.calls[0]![0]).pathname).toBe('/tacit/knowledge/manage')
  expect((spy.mock.calls[0]![1].body as URLSearchParams).get('action')).toBe('archive')
  expect(spy.mock.calls[0]![1]).toMatchObject({method:'POST',credentials:'same-origin',redirect:'error'})
  expect(document.querySelector('dialog')!.open).toBe(true)
  expect(document.querySelector('#knowledge-management')).toBe(popup)
  expect(hidePopover).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(document.querySelector('.dt-knowledge-detail-heading button'))
  expect(drawer.scrollTop).toBe(40)
  expect(scroll.scrollTop).toBe(32)
  expect(scroll.querySelector('[data-knowledge-object="other"]')).toBe(unaffected)
  expect(document.querySelector('details')).toBe(evidence)
  expect(evidence?.open).toBe(true)
  expect(popup?.querySelector('button[type=submit]')?.textContent).toBe('恢复到当前')
  expect(document.querySelector('#knowledge-detail .eyebrow')?.textContent).toBe('已归档')
  expect(document.querySelector<HTMLElement>('#knowledge-verify')?.hidden).toBe(true)
  expect(document.querySelector('textarea')!.value).toBe('未发送的消息')
  expect(document.querySelector('[data-knowledge-action-status]')!.textContent).toBe('')
  expect(document.querySelector('[data-knowledge-save-result]')!.textContent).toContain('已归档')
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-knowledge-lifecycle-filter=archived]')!.click();await flush()
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(false)
  expect(document.querySelector('.result-count')!.textContent).toBe('1')
 }finally{release();outputs();vi.unstubAllGlobals();document.body.innerHTML=''}
})

test('archiving removes the old supplement action and restoring uses the latest section from the server', async () => {
  window.history.replaceState(null, '', '/tacit/workbench?case=a')
  document.body.innerHTML = '<dialog class="dt-drawer" open><div class="dt-drawer-content">'
    + detail('当前知识', '归档', '旧补充入口') + '</div></dialog>'
  const release = attachKnowledgeManagement(document)
  const response = (state: string, markup: string) => Response.json({
    caseId: 'a', state, knowledgeObjectId: 'k', detail: markup, knowledge: { count: state === 'active' ? 1 : 0, html: '' },
  })
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(response('archived', detail('已归档', '恢复到当前')))
    .mockResolvedValueOnce(response('active', detail('当前知识', '归档', '新的补充入口'))))
  const submit = async () => {
    document.querySelector('#knowledge-management form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flush()
  }
  try {
    const evidence = document.querySelector('details')
    await submit()
    expect(document.querySelector('#knowledge-detail .eyebrow')?.textContent).toBe('已归档')
    expect(document.querySelector('#knowledge-supplement')).toBeNull()
    await submit()
    expect(document.querySelector('#knowledge-detail .eyebrow')?.textContent).toBe('当前知识')
    expect(document.querySelector('#knowledge-supplement button')?.textContent).toBe('新的补充入口')
    expect(document.querySelector('details')).toBe(evidence)
    expect(evidence?.open).toBe(true)
  } finally { release(); vi.unstubAllGlobals(); document.body.innerHTML = '' }
})
