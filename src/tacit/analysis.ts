/** Pinned work records and strictly located, unverified contextual business judgments. */
import { digest, type WorkAnalysis, type WorkCase, type WorkSource, type WorkCitation } from './model.ts'
import { createHash } from 'node:crypto'
import { MASK } from './data-policy.ts'

export function workSource(project: string, caseId: string, title: string, text: string, at: string): WorkSource {
  const lines = text.split(/\r?\n/).map((text, index) => ({ id: 'L' + String(index + 1).padStart(4, '0'), number: index + 1, text })).filter(l => l.text.trim())
  if (!lines.length || lines.length > 500) throw new Error('每份工作记录须有正文，且最多 500 行非空记录。')
  return { id: 'source-' + digest([project, caseId, title, text]), project, caseId, title, text, hash: createHash('sha256').update(text).digest('hex'), at, lines }
}

export function parseAnalysis(raw: unknown, sources: WorkSource[]): WorkAnalysis {
  const object = (raw: unknown, keys: string[]) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== keys.length || Object.keys(raw).some(k => !keys.includes(k)))
      throw new Error('分析结果结构无效，请重试。')
    return raw as Record<string, unknown>
  }
  const text = (raw: unknown, max = 2000) => {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) throw new Error('分析结果文本无效。')
    return raw.trim()
  }
  const list = (raw: unknown, max: number, min = 0) => {
    if (!Array.isArray(raw) || raw.length < min || raw.length > max) throw new Error('分析结果条目数量无效。')
    return raw as unknown[]
  }
  const citations = (raw: unknown, min = 1): WorkCitation[] => list(raw, 10, min).map(raw => {
    const v = object(raw, ['sourceId', 'lineId', 'quote']), sourceId = text(v.sourceId, 100), lineId = text(v.lineId, 10), quote = text(v.quote, 2000)
    const line = sources.find(s => s.id === sourceId)?.lines.find(l => l.id === lineId)
    if (!line || !line.text.includes(quote) || quote.includes(MASK)) throw new Error('模型引用未匹配本次原文，未保存结果。')
    return { sourceId, lineId, quote }
  })
  const v = object(raw, ['summary', 'timeline', 'judgments', 'questions', 'limitations'])
  const result: WorkAnalysis = { summary: text(v.summary, 3000),
    timeline: list(v.timeline, 30, 1).map(raw => { const t = object(raw, ['description', 'citations']); return { description: text(t.description), citations: citations(t.citations) } }),
    judgments: list(v.judgments, 10).map(raw => {
      const j = object(raw, ['title', 'situation', 'cues', 'reasoning', 'action', 'boundaries', 'alternatives', 'verification', 'citations'])
      if (j.verification !== 'candidate') throw new Error('模型不得自行确认业务判断。')
      return { title: text(j.title, 160), situation: text(j.situation), cues: text(j.cues), reasoning: text(j.reasoning), action: text(j.action),
        boundaries: text(j.boundaries), alternatives: text(j.alternatives), verification: 'candidate', citations: citations(j.citations) }
    }),
    questions: list(v.questions, 15).map(raw => { const q = object(raw, ['question', 'reason', 'citations']); return { question: text(q.question), reason: text(q.reason), citations: citations(q.citations, 0) } }),
    limitations: list(v.limitations, 15, 1).map(l => text(l)) }
  if (JSON.stringify(result).length > 100_000) throw new Error('分析结果超过预算，请缩小范围。')
  return result
}

export function analysisText(analysis: WorkAnalysis): string {
  const citations = (items: WorkCitation[]) => items.map(c => `> ${c.sourceId} / ${c.lineId}：${c.quote}`).join('\n')
  return [analysis.summary, '## 工作过程（依据记录概括，仍需核对）', ...analysis.timeline.map(t => `${t.description}\n${citations(t.citations)}`),
    '## 情境化业务判断（候选，待验证）', ...analysis.judgments.map(j => `### ${j.title}\n适用情境：${j.situation}\n关键线索：${j.cues}\n判断依据：${j.reasoning}\n建议行动：${j.action}\n边界：${j.boundaries}\n替代解释：${j.alternatives}\n${citations(j.citations)}`),
    '## 待追问', ...analysis.questions.map(q => `${q.question}\n原因：${q.reason}\n${citations(q.citations)}`)].join('\n\n')
}

export const SAMPLE = {
  title: '合成演示 · 询价计时前置条件', objective: '从询价工作往返中恢复处理过程，识别可复用的判断和待确认条件。', scope: '仅限下列合成询价记录；不代表任何真实企业制度。',
  sourceTitle: '合成群聊 · 询价 A', text: [
    '09:00 销售助理：询价A已收到，要开始半天倒计时吗？',
    '09:03 业务负责人：先核对型号和数量，缺少资料先补齐，暂时不要开始计时。',
    '09:20 销售助理：型号已补充，数量仍未确认。',
    '09:25 业务负责人：补齐后再转项目组，并记录资料齐全的时间。',
    '10:10 销售助理：资料已齐并转项目组，记录10:10。',
    '10:30 同事：半天具体多少小时？午休和节假日如何计算？',
    '10:35 业务负责人：这次先人工跟进，日历口径还没定。',
  ].join('\n'),
}

/** Explicit fixed fixture, usable only for its exact synthetic input and goal; never a fallback for real text. */
export function sampleAnalysis(workCase: WorkCase, sources: WorkSource[]): WorkAnalysis {
  const source = sources[0]
  if (sources.length !== 1 || source?.title !== SAMPLE.sourceTitle || source.text !== SAMPLE.text || workCase.objective !== SAMPLE.objective || workCase.scope !== SAMPLE.scope)
    throw new Error('固定演示只适用于内置合成记录和目标。分析自己的文本请返回真实工作区并配置模型服务。')
  const cite = (number: number) => [{ sourceId: source.id, lineId: source.lines[number - 1]!.id, quote: source.lines[number - 1]!.text }]
  return parseAnalysis({ summary: '本次合成询价经历资料核对、补充、转交和人工跟进；计时日历仍未确定。',
    timeline: [ { description: '收到询价后先核对资料，负责人要求暂不计时。', citations: cite(2) },
      { description: '补齐资料后再转项目组，要求记录资料齐全时间。', citations: cite(4) },
      { description: '销售助理报告资料已齐并完成转交。该报告未经系统执行记录核验。', citations: cite(5) },
      { description: '日历口径未定，本次采用人工跟进。', citations: cite(7) } ],
    judgments: [ { title: '资料完整性可能构成计时的前置条件', situation: '处理与本次记录相似、仍缺型号或数量的询价。', cues: '存在缺失资料，尚不具备转交条件。',
      reasoning: '负责人要求先补资料、暂不计时，并要求补齐后转交。由此形成条件关系候选，不能确定正式起算事件。', action: '先核对并补充资料，保留齐全时间，再核实正式计时规则。',
      boundaries: '仅有一次工作往返，不能推广为所有询价的制度；收到时间、齐全时间和转交时间的优先关系待确认。', alternatives: '也可能是该询价的临时处置，而非稳定规则。', verification: 'candidate', citations: [...cite(2), ...cite(4)] },
      { title: '日历口径未定时，本次采用人工跟进', situation: '本次询价缺少半天、午休和节假日的明确口径。', cues: '参与人提出计算问题，负责人说明口径未定。', reasoning: '记录体现了一次应对缺口的动作，其实际效果尚无结果证据。',
        action: '列出待确认参数并保留人工跟进记录；是否可复用于其他事项需确认。', boundaries: '不能自动将半天设为4小时；人工跟进不代表业务已完成。', alternatives: '人工跟进可能还受其他未记录的条件影响。', verification: 'candidate', citations: [...cite(6), ...cite(7)] } ],
    questions: [ { question: '正式计时从收到询价、资料齐全，还是转交项目组开始？', reason: '记录要求保留齐全时间，但没有明确制度上的起算定义。', citations: cite(4) },
      { question: '半天长度、午休、节假日及暂停条件如何定义？', reason: '当前只有疑问和口径未定的答复。', citations: [...cite(6), ...cite(7)] } ],
    limitations: ['这是固定合成样例输出，没有调用模型，不能用于评估真实语义分析效果。', '单次行为及自报转交不能证明稳定经验或实际经营效果，所有业务判断均待验证。'] }, sources)
}
