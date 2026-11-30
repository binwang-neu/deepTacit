/** Input, analysis progress and evidence-backed result panels for the independent workspace. */
import { randomUUID } from 'node:crypto'
import type { AnalysisJob, WorkCase, WorkResult, WorkSource, WorkCitation } from './model.ts'

const e = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
export interface PageOptions {
  base?: string; demo?: boolean; hosted?: boolean; ready?: boolean; model?: string; provider?: string; endpoint?: string; protocol?: string; jobs?: AnalysisJob[];
  draft?: { title: string; text: string; actor: string; note: string }
}
export function inputPanel(current: WorkCase, sources: WorkSource[], token: string, options: PageOptions): string {
  const base = options.base ?? '', hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const common = (action: string) => hidden('token', token) + hidden('key', randomUUID()) + hidden('action', action)
    + hidden('caseId', current.id) + hidden('expectedRevision', current.revision)
  const draft = options.draft, running = options.jobs?.find(j => j.status === 'running')
  return `<article id="input"><h2>粘贴要分析的文字</h2><p class="muted">粘贴群聊、会议转写或工作笔记。保留说话人、时间、前后往返和修正；每行保留一个记录片段。每份最多 3 万字符。</p>
    ${!options.demo ? `<form method="post" action="${base}/sources/save">${common('source')}<label>记录名称<input name="title" required maxlength="160" value="${e(draft?.title ?? '')}" placeholder="例如：询价 A 的工作群往返"></label>
    <label>原始工作记录<textarea name="text" required rows="7" maxlength="30000" placeholder="09:00 销售助理：……&#10;09:03 业务负责人：……">${e(draft?.text ?? '')}</textarea></label>
    <div class="fields"><label>你的姓名或称呼<input name="actor" required maxlength="100" value="${e(draft?.actor ?? '本地用户')}"></label><label>说明<input name="note" required maxlength="3000" value="${e(draft?.note ?? '保存工作原文，待分析')}"></label></div><button>保存工作记录</button></form>` : '<p class="notice">以下为内置合成记录，演示结果与这组固定输入对应。可查看原文并体验分析、反馈及导出。</p>'}
    <h3>已保存记录 · ${sources.length}</h3>${sources.map(s => `<details id="${e(s.id)}"><summary>${e(s.title)} · ${s.lines.length} 行</summary><p class="meta">SHA256 ${e(s.hash)}</p>${s.lines.map(l => `<p id="${e(s.id)}-${e(l.id)}"><small>${e(l.id)}</small> ${e(l.text)}</p>`).join('')}</details>`).join('') || '<p class="muted">尚无输入，保存后即可选择记录生成分析。</p>'}</article>
    <article id="analysis"><h2>分析已保存的文字</h2><p class="muted">从已保存的文字中整理处理过程、业务规则、行动建议和待确认问题。保存文字后，还需要点击下方按钮生成分析。</p>
    <p>${options.demo ? '<strong>免密钥演示 · 固定样例输出，不调用模型</strong>' : options.ready ? `模型 API 已配置 · ${e(options.provider ?? 'deepseek')} / ${e(options.model)}` : options.hosted ? '模型服务尚未配置。请管理员在 Harness 的运行管理中配置模型引用；仍可以保存资料和浏览已有结果。' : '模型服务尚未配置。可先保存自己的工作记录，或进入 <a class="button secondary" href="/demo">免密钥演示</a>。在本机 .env 中配置模型 API Key 后刷新即可分析自己的文本。'}</p>
    ${options.ready && !options.demo ? `<details><summary>模型连接信息（技术人员查看）</summary><p class="meta">协议：${e(options.protocol ?? 'chat')} · 请求地址：${e(options.endpoint ?? '')}</p></details>` : ''}
    ${sources.length ? `<form method="post" action="${base}/analysis/start">${common('analyze')}${hidden('mode', options.demo ? 'demo' : 'deepseek')}
    <fieldset><legend>本次分析范围</legend>${sources.map(s => `<label><input type="checkbox" name="sourceIds" value="${e(s.id)}" checked> ${e(s.title)} · ${s.lines.length} 行</label>`).join('')}</fieldset>
    <div class="fields"><label>你的姓名或称呼<input name="actor" required maxlength="100" value="${options.demo ? '演示用户' : '本地用户'}"></label><label>说明<input name="note" required maxlength="3000" value="${options.demo ? '体验固定合成样例' : '分析所选工作记录，判断仍待核验'}"></label></div>
    ${!options.demo ? '<p class="muted">点击后将事项目标、范围及勾选的记录发送至已配置的模型服务；其余事项和反馈不参与本次分析。</p>' : ''}
    <button${running || !options.demo && !options.ready ? ' disabled' : ''}>${running ? '分析正在运行' : options.demo ? '运行样例分析' : '分析所选文字（调用 AI）'}</button></form>` : ''}
    ${running ? `<p class="notice" data-analysis-job="${e(running.id)}" data-base="${base}">正在分析，输入已保存。<a class="button secondary" href="${base}/?case=${encodeURIComponent(current.id)}">刷新查看进度</a></p>` : ''}
    <div id="analysis-status" role="status"></div>
    ${(options.jobs ?? []).slice(0, 5).map(j => `<p class="meta">${e(j.at)} · ${j.input.mode === 'demo' ? '固定样例' : '模型分析'} · ${j.status === 'running' ? '运行中' : j.status === 'succeeded' ? '分析完成' : '未完成'}
    ${j.resultId ? `<a class="button secondary" href="${base}/?case=${encodeURIComponent(j.caseId)}&amp;result=${encodeURIComponent(j.resultId)}#output">查看分析结果</a>` : ''}${j.error ? `<br><span class="error">${e(j.error)}</span>` : ''}</p>`).join('')}</article>`
}

export function resultPanel(result: WorkResult): string {
  const analysis = result.analysis
  if (!analysis) return result.content.length > 1600
    ? `<h3>结果正文</h3><p>${e(result.content.slice(0, 500))}…</p><details><summary>展开完整登记结果 · ${result.content.length} 字</summary><p>${e(result.content)}</p></details>`
    : `<h3>结果正文</h3><p>${e(result.content)}</p>`
  const citations = (items: WorkCitation[]) => items.map(c => {
    const s = result.sources?.find(s => s.id === c.sourceId), line = s?.lines.find(l => l.id === c.lineId)
    return `<blockquote><strong>${e(s?.title ?? c.sourceId)} / ${e(c.lineId)}</strong><p>${e(c.quote)}</p><details><summary>核对定位原文</summary><p>${e(line?.text ?? '原文不可用')}</p><p class="meta">SHA256 ${e(s?.hash ?? '')}<br>${e(c.sourceId)}</p></details></blockquote>`
  }).join('')
  return `<p>${e(analysis.summary)}</p><details><summary>工作过程 · ${analysis.timeline.length}</summary>${analysis.timeline.map(t => `<p>${e(t.description)}</p>${citations(t.citations)}`).join('')}</details>
  <h3>情境化业务判断 · ${analysis.judgments.length}</h3>${analysis.judgments.map(j => `<section class="judgment"><h3>${e(j.title)} <span class="tag">候选 · 待验证</span></h3>
  <dl>${[['适用情境', j.situation], ['关键线索', j.cues], ['判断依据', j.reasoning], ['建议行动', j.action], ['边界与例外', j.boundaries], ['替代解释', j.alternatives]].map(([label, text]) => `<dt>${e(label)}</dt><dd>${e(text)}</dd>`).join('')}</dl><details><summary>引用依据 · ${j.citations.length}</summary>${citations(j.citations)}</details></section>`).join('') || '<p>本次记录不足以提炼判断，先补充信息。</p>'}
  <h3>待追问 · ${analysis.questions.length}</h3>${analysis.questions.map(q => `<p><strong>${e(q.question)}</strong><br>${e(q.reason)}</p><details><summary>相关记录</summary>${citations(q.citations) || '<p>这是输入范围的整体缺口，尚无对应原文。</p>'}</details>`).join('')}
  <details><summary>本次输入原文 · ${result.sources?.length ?? 0} 份</summary>${(result.sources ?? []).map(s => `<h3>${e(s.title)}</h3><p class="meta">SHA256 ${e(s.hash)}</p><p>${e(s.lines.map(l => `${l.id} ${l.text}`).join('\n'))}</p>`).join('')}</details>`
}

export const STATUS_SCRIPT = `
const openAnchor=()=>{let id;try{id=decodeURIComponent(location.hash.slice(1));}catch{return;}
const target=document.getElementById(id);if(!target)return;
for(let node=target;node;node=node.parentElement){if(node instanceof HTMLDetailsElement)node.open=true;}
target.scrollIntoView?.({block:'start'});};
window.addEventListener('hashchange',openAnchor);openAnchor();
const notice=document.querySelector('[data-analysis-job]');
if(notice){const base=notice.dataset.base,job=notice.dataset.analysisJob,box=document.getElementById('analysis-status');let attempts=0;
const tick=async()=>{try{const response=await fetch(base+'/analysis/status?job='+encodeURIComponent(job));if(!response.ok)throw Error();const state=await response.json();
if(state.status==='running'&&attempts++<45){setTimeout(tick,2000);return;}
if(state.resultId){const link=document.createElement('a');link.textContent='分析已完成，点击查看结果';link.href=base+'/?case='+encodeURIComponent(state.caseId)+'&result='+encodeURIComponent(state.resultId)+'#output';box.replaceChildren(link);}
else box.textContent=state.error||'请刷新页面查看进度。';}catch{box.textContent='状态读取失败，输入已保存，请手动刷新。';}};tick();}`
