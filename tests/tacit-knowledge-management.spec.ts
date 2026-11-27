// @vitest-environment jsdom
import { expect,test,vi } from 'vitest'
import { attachKnowledgeManagement } from '../src/client/knowledge-management.ts'
import { attachOutputWorkspace } from '../src/client/conversation-workspace.ts'
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve()}
const detail = (label: string, action: string) => `<article id="knowledge-detail" data-knowledge-object="k"><p class="eyebrow">${label}</p>
 <button type="button" popovertarget="knowledge-management">管理知识</button>
 <section id="knowledge-management" class="dt-knowledge-management" popover><button type="button" popovertarget="knowledge-management" popovertargetaction="hide">关闭</button>
 <div class="dt-knowledge-management-actions"><form method="post" action="/tacit/knowledge/manage" data-tacit-knowledge-manage>
 <input name="caseId" value="a"><input name="key" value="fixed"><button type="submit">${action}</button></form></div><p data-knowledge-action-status></p></section>
 <details open><summary>原文</summary><p>保留展开的原文</p></details><section id="knowledge-verify">快速验证</section></article>`
test('knowledge organization saves inline, preserves open drawer and message draft, and updates list filters',async()=>{
 window.history.replaceState(null,'','/tacit/workbench?case=a')
 document.body.innerHTML='<div class="dt-workspace"><div class="dt-results"><button data-tacit-output-tab="knowledge" id="dt-tab-knowledge"><span class="result-count">1</span></button><button data-knowledge-lifecycle-filter="active"></button><button data-knowledge-lifecycle-filter="archived"></button><div data-output-list="knowledge"><article data-knowledge-state="pending" data-knowledge-lifecycle="active"></article></div></div></div><textarea>未发送的消息</textarea><dialog open><div class="dt-drawer-content">'+detail('当前知识','归档')+'</div></dialog>'
 const release=attachKnowledgeManagement(document), outputs=attachOutputWorkspace(document)
 const popup=document.querySelector('#knowledge-management'), evidence=document.querySelector('details')
 const spy=vi.fn(async(_url: string, _options: RequestInit)=>new Response(JSON.stringify({caseId:'a',state:'archived',knowledgeObjectId:'k',detail:detail('已归档','恢复到当前'),knowledge:{count:0,html:'<article data-knowledge-state="pending" data-knowledge-lifecycle="archived"></article>'}}),{headers:{'Content-Type':'application/json'}}))
 vi.stubGlobal('fetch',spy)
 try{
  const drawer=document.querySelector<HTMLElement>('.dt-drawer-content')!
  drawer.scrollTop=40
  popup!.dispatchEvent(Object.assign(new Event('beforetoggle'),{newState:'open'}))
  drawer.scrollTop=0
  popup!.dispatchEvent(Object.assign(new Event('toggle'),{newState:'open'}))
  expect(drawer.scrollTop).toBe(40)
  drawer.scrollTop=0
  popup!.dispatchEvent(Object.assign(new Event('toggle'),{newState:'closed'}))
  expect(drawer.scrollTop).toBe(40)
  const event=new Event('submit',{bubbles:true,cancelable:true});document.querySelector('form')!.dispatchEvent(event);await flush()
  expect(event.defaultPrevented).toBe(true)
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy.mock.calls[0]![1]).toMatchObject({method:'POST',credentials:'same-origin',redirect:'error'})
  expect(document.querySelector('dialog')!.open).toBe(true)
  expect(document.querySelector('#knowledge-management')).toBe(popup)
  expect(document.querySelector('details')).toBe(evidence)
  expect(evidence?.open).toBe(true)
  expect(popup?.querySelector('button[type=submit]')?.textContent).toBe('恢复到当前')
  expect(document.querySelector('#knowledge-detail .eyebrow')?.textContent).toBe('已归档')
  expect(document.querySelector<HTMLElement>('#knowledge-verify')?.hidden).toBe(true)
  expect(document.querySelector('textarea')!.value).toBe('未发送的消息')
  expect(document.querySelector('[data-knowledge-action-status]')!.textContent).toContain('已归档')
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-knowledge-lifecycle-filter=archived]')!.click();await flush()
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(false)
  expect(document.querySelector('.result-count')!.textContent).toBe('0')
 }finally{release();outputs();vi.unstubAllGlobals();document.body.innerHTML=''}
})
