/** Independent deepTacit contracts: work cases, pinned records, judgment candidates and application feedback. */
import { createHash } from 'node:crypto'

export interface WorkCase {
  id: string; project: string; revision: number; title: string; objective: string; scope: string; createdAt: string; updatedAt: string
  titleRevision?: number
}
export interface WorkResult {
  id: string; project: string; caseId: string; at: string; workCase: WorkCase; actor: string;
  content: string; limitations: string; origin: 'manual_entry' | 'deepseek_api' | 'llm_api' | 'demo_sample' | 'legacy_import';
  businessOutput?: boolean;
  readCoverage?: { digest: string; summary: { sources: number; textRead: number; imagesSent: number; links: number; linksRead: number; gaps: number };
    gaps: { id: string; sourceId: string; title: string; kind: 'material' | 'link'; state: string; reason: string; nextAction: string }[] };
  freshness?: { status: 'needs_revalidation' | 'no_known_change'; reasons: { causeId: string; rootRevisionId: string; reason: string; path: string[]; pathLabels?: string[] }[] };
  analysis?: WorkAnalysis; sources?: WorkSource[]; model?: string; provider?: string; endpoint?: string; protocol?: 'chat' | 'responses'
}
export interface WorkSource {
  id: string; project: string; caseId: string; title: string; text: string; hash: string; at: string;
  lines: { id: string; number: number; text: string }[]
}
export interface WorkCitation { sourceId: string; lineId: string; quote: string }
export interface WorkAnalysis {
  summary: string;
  timeline: { description: string; citations: WorkCitation[] }[];
  judgments: { title: string; situation: string; cues: string; reasoning: string; action: string; boundaries: string;
    alternatives: string; verification: 'candidate'; citations: WorkCitation[] }[];
  questions: { question: string; reason: string; citations: WorkCitation[] }[];
  limitations: string[]
}
export type WorkInput = { key: string; actor: string; note: string } & (
  { action: 'save'; caseId: string; expectedRevision: number; expectedTitleRevision?: number; title: string; objective: string; scope: string }
  | { action: 'result'; caseId: string; expectedRevision: number; content: string; limitations: string }
  | { action: 'feedback'; resultId: string; outcome: keyof typeof outcomeLabels; reference: string }
  | { action: 'source'; caseId: string; expectedRevision: number; title: string; text: string }
  | { action: 'analyze'; caseId: string; expectedRevision: number; sourceIds: string[]; mode: 'deepseek' | 'demo' }
)
export interface WorkEvent {
  id: string; project: string; caseId: string; at: string; input: WorkInput; workCase?: WorkCase; resultId?: string; sourceId?: string;
  identityAssurance: 'local_self_attribution'
}
export const outcomeLabels = { reported_used: '报告已试用', supports: '观察到支持现象', contradicts: '观察到反驳现象', inconclusive: '无法判断' }
export interface AnalysisJob {
  id: string; project: string; caseId: string; input: Extract<WorkInput, { action: 'analyze' }>;
  workCase: WorkCase; sources: WorkSource[]; status: 'running' | 'succeeded' | 'failed'; at: string; expiresAt: string;
  finishedAt?: string; resultId?: string; error?: string
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}'
  return JSON.stringify(value) ?? 'null'
}
export function digest(value: unknown): string { return createHash('sha256').update(canonical(value)).digest('hex') }

export function parseInput(raw: unknown, sourceAllowed: (id: string) => boolean = id => /^source-[a-f0-9]{64}$/.test(id)): WorkInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('工作事项参数无效。')
  const v = structuredClone(raw) as Record<string, unknown>
  const fields = v.action === 'save' ? ['caseId', 'expectedRevision', 'expectedTitleRevision', 'title', 'objective', 'scope']
    : v.action === 'result' ? ['caseId', 'expectedRevision', 'content', 'limitations']
      : v.action === 'feedback' ? ['resultId', 'outcome', 'reference']
        : v.action === 'source' ? ['caseId', 'expectedRevision', 'title', 'text']
          : v.action === 'analyze' ? ['caseId', 'expectedRevision', 'sourceIds', 'mode'] : undefined
  if (!fields || Object.keys(v).some(k => !['key', 'actor', 'note', 'action', ...fields].includes(k))) throw new Error('字段或动作无效。')
  const text = (key: string, max: number, empty = false) => {
    const value = v[key]
    if (typeof value !== 'string' || !empty && !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error('字段无效：' + key)
    v[key] = value.trim()
  }
  text('key', 100); text('actor', 100); text('note', 3000)
  if (v.action === 'feedback') {
    text('resultId', 100); text('reference', 5000, true)
    if (!Object.hasOwn(outcomeLabels, String(v.outcome))) throw new Error('反馈类型无效。')
    if (['supports', 'contradicts'].includes(String(v.outcome)) && !v.reference) throw new Error('支持或反驳的观察须填写依据说明。')
  } else {
    text('caseId', 100, v.action === 'save')
    if (!Number.isSafeInteger(v.expectedRevision) || Number(v.expectedRevision) < 0) throw new Error('事项版本无效。')
    if (v.action === 'save') {
      text('title', 160); text('objective', 3000); text('scope', 3000)
      if (v.expectedTitleRevision !== undefined && (!Number.isSafeInteger(v.expectedTitleRevision) || Number(v.expectedTitleRevision) < 1))
        throw new Error('名称版本无效')
    }
    else if (v.action === 'result') { text('content', 20_000); text('limitations', 5000) }
    else if (v.action === 'source') { text('title', 160); text('text', 30_000) }
    else {
      if (!['deepseek', 'demo'].includes(String(v.mode)) || !Array.isArray(v.sourceIds) || !v.sourceIds.length || v.sourceIds.length > 20
        || v.sourceIds.some(id => typeof id !== 'string' || !sourceAllowed(id)) || new Set(v.sourceIds).size !== v.sourceIds.length)
        throw new Error('请选择 1–20 份有效的工作记录及分析模式。')
    }
  }
  return v as WorkInput
}

export function resultPack(result: WorkResult, history: WorkEvent[]) {
  const feedback = history.filter(e => e.input.action === 'feedback' && e.resultId === result.id)
  return { id: digest([result, feedback]), result, feedback, identityAssurance: 'local_self_attribution' as const }
}
export function markdown(pack: ReturnType<typeof resultPack>): string {
  const r = pack.result
  return [`# deepTacit · ${r.workCase.title}`, `目标：${r.workCase.objective}`, `范围：${r.workCase.scope}`,
    `事项版本：${r.workCase.revision} · 结果：${r.id} · 时间：${r.at}`, `登记人：${r.actor} · 来源：${r.origin === 'manual_entry' ? '人工登记' : r.origin === 'legacy_import' ? '旧版导入，执行归属详见历史记录' : r.origin === 'demo_sample' ? '固定合成样例，未调用模型' : (r.provider ?? 'deepseek') + ' API / ' + r.model}`,
    ...(r.freshness ? ['## 当前复核状态', r.freshness.status === 'needs_revalidation' ? '需要重新核验，历史原文与成果仍保留。' : '未发现已记录的依赖变更；不表示核验通过或专家确认。',
      ...r.freshness.reasons.map(item => `${item.reason}\n变更来源：${item.causeId}\n修订依赖路径：${(item.pathLabels ?? item.path).join(' → ')}\n确切修订：${item.path.join(' → ')}`)] : []),
    ...(r.readCoverage ? ['## 提交时的材料读取范围', '读取记录不代表语义正确、核验通过或专家确认；后续读取不会改写本快照。',
      `材料：${r.readCoverage.summary.sources} · 正文已读完：${r.readCoverage.summary.textRead} · 原图已送入模型：${r.readCoverage.summary.imagesSent} · 链接正文已读完：${r.readCoverage.summary.linksRead}/${r.readCoverage.summary.links}`,
      ...r.readCoverage.gaps.map(gap => `${gap.title}（${gap.sourceId}）：${gap.reason}`), `读取快照摘要：${r.readCoverage.digest}`] : []),
    '## 工作结果', r.content, '## 限制与待核实内容', r.limitations,
    ...(r.sources?.length ? ['## 本次输入原文（固定版本）', ...r.sources.map(s => `### ${s.title}\nSHA256：${s.hash}\n${s.lines.map(l => `${l.id} · ${l.text}`).join('\n')}`)] : []),
    '## 应用反馈（本地自报，依据说明未自动核验）', ...pack.feedback.map(e => e.input.action === 'feedback'
      ? `${outcomeLabels[e.input.outcome]} · ${e.input.actor} · ${e.at}\n${e.input.note}\n依据说明：${e.input.reference || '未提供'}` : ''),
    `导出摘要：${pack.id}`, '' ].join('\n\n')
}
