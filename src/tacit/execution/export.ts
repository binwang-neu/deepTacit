/** Fixed-input, revision-pinned exports, including coverage and complete source representations. */
import { currentKnowledge } from './knowledge.ts'
import { qualitySummary } from './quality.ts'
import { digest } from '../model.ts'
import type { Run, Review } from './types.ts'
import type { SemanticReview } from './evaluate.ts'
export function executionPack(run: Run, reviews: Review[], evaluations: SemanticReview[] = []) {
  const { sources, ...rest } = run
  const value = { schema: 'deepTacit.investigation.v1', run: { ...rest, sources: sources.map(({ blob: _blob, ...source }) => source) },
    currentView: currentKnowledge(run, reviews), quality: qualitySummary(run), reviews, evaluations, identityAssurance: 'local_self_attribution', originals: '原件哈希及固定派生内容均包含；二进制原件仅在用户勾选的ZIP导出中包含。' }
  return { id: digest(value), ...value }
}
export function executionMarkdown(pack: ReturnType<typeof executionPack>): string {
  const run = pack.run, output = run.output
  const lines = ['# deepTacit · 业务调查成果', '目标：' + run.objective, '范围：' + run.scope,
    '运行：' + run.id + ' · 状态：' + run.status, '全部知识为候选；审阅为本地自报；验证场景均未实际执行。']
  if (output) {
    lines.push('## 事项理解', ...output.matters.map(m => '### ' + m.title + '\n' + m.understanding + '\n状态：' + m.state),
      '## 工作知识', ...output.knowledge.map(k => '### ' + k.title + '\n' + k.statement + '\n适用范围：' + JSON.stringify(k.scope) + '\n不确定性：' + k.uncertainty),
      '## 具体成果', ...output.artifacts.map(a => '### ' + a.title + '（草案 / 未执行）\n' + a.content),
      '## 必要追问', ...output.questions.map(q => '- ' + q.question + '\n原因：' + q.reason + (q.answer ? '\n候选回答：' + q.answer.text : '')),
      '## 限制', ...output.limitations)
  } else lines.push('尚未生成业务分析；当前仅包含材料采集和读取记录。')
  lines.push('## 引擎质量检查（非业务验收）', JSON.stringify(pack.quality, null, 2), '## 事件观察', JSON.stringify(run.events ?? [], null, 2),
    '## 断言证据核验（模型候选）', JSON.stringify(run.claimChecks ?? [], null, 2), '## 证据记录', ...(run.evidence ?? []).map(e => e.id + ' · ' + e.sourceId + '/' + e.regionId + ' · ' + e.locator + '\nSHA256：' + e.sourceHash + '\n> ' + e.quote),
    '## 材料读取清单', ...run.reads.map(r => JSON.stringify(r)),
    '## 固定输入与派生内容', ...run.sources.map(s => '### ' + s.title + '\nSHA256：' + s.hash + '\n覆盖：' + s.coverage + '\n' + s.warnings.join('\n') + '\n'
      + s.regions.map(r => r.id + ' · ' + r.locator + ' · ' + (r.businessTime ?? '时间未知') + ' · ' + r.text).join('\n')),
    '## 知识修订与差异', JSON.stringify(run.diff ?? {}, null, 2),
    '## 当前知识与依赖', JSON.stringify(pack.currentView, null, 2), '## 审阅记录', ...pack.reviews.map(r => JSON.stringify(r)),
    '## 语义评测记录', ...pack.evaluations.map(r => JSON.stringify(r)), '导出摘要：' + pack.id)
  return lines.join('\n\n') + '\n'
}
