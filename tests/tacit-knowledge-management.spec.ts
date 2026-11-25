// @vitest-environment jsdom
import { expect,test,vi } from 'vitest'
import { attachKnowledgeManagement } from '../src/client/knowledge-management.ts'
import { attachOutputWorkspace } from '../src/client/conversation-workspace.ts'
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve()}
test('knowledge organization saves inline, preserves open drawer and message draft, and updates list filters',async()=>{
 window.history.replaceState(null,'','/tacit/workbench?case=a')
 document.body.innerHTML='<div class="dt-workspace"><div class="dt-results"><button data-tacit-output-tab="knowledge" id="dt-tab-knowledge"><span class="result-count">1</span></button><button data-knowledge-lifecycle-filter="active"></button><button data-knowledge-lifecycle-filter="archived"></button><div data-output-list="knowledge"><article data-knowledge-state="pending" data-knowledge-lifecycle="active"></article></div></div></div><textarea>未发送的消息</textarea><dialog open><article id="knowledge-detail"><section class="dt-knowledge-management"><form method="post" action="/tacit/knowledge/manage" data-tacit-knowledge-manage><input name="caseId" value="a"><input name="key" value="fixed"><button>归档</button></form><p data-knowledge-action-status></p></section></article></dialog>'
 const release=attachKnowledgeManagement(document), outputs=attachOutputWorkspace(document)
 const spy=vi.fn(async(_url: string, _options: RequestInit)=>new Response(JSON.stringify({caseId:'a',state:'archived',knowledgeObjectId:'k',detail:'<article id="knowledge-detail" data-knowledge-object="k"><p data-knowledge-action-status></p></article>',knowledge:{count:0,html:'<article data-knowledge-state="pending" data-knowledge-lifecycle="archived"></article>'}}),{headers:{'Content-Type':'application/json'}}))
 vi.stubGlobal('fetch',spy)
 try{
  const event=new Event('submit',{bubbles:true,cancelable:true});document.querySelector('form')!.dispatchEvent(event);await flush()
  expect(event.defaultPrevented).toBe(true)
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy.mock.calls[0]![1]).toMatchObject({method:'POST',credentials:'same-origin',redirect:'error'})
  expect(document.querySelector('dialog')!.open).toBe(true)
  expect(document.querySelector('textarea')!.value).toBe('未发送的消息')
  expect(document.querySelector('[data-knowledge-action-status]')!.textContent).toContain('已归档')
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(true)
  document.querySelector<HTMLButtonElement>('[data-knowledge-lifecycle-filter=archived]')!.click();await flush()
  expect(document.querySelector<HTMLElement>('[data-knowledge-lifecycle=archived]')!.hidden).toBe(false)
  expect(document.querySelector('.result-count')!.textContent).toBe('0')
 }finally{release();outputs();vi.unstubAllGlobals();document.body.innerHTML=''}
})
