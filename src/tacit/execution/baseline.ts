/** Candidate assertions are review guidance, never prefilled business conclusions. */
import type { EvaluationBaseline } from './evaluate.ts'
export function evaluationBaseline(objective: string): EvaluationBaseline {
  const common = [
    { id: 'source-support', dimension: 'evidence' as const, description: '业务断言有充分且可定位的原始证据', terms: [], unacceptable: '只有关键词命中或引用存在，语义并不支持结论', expectedEvidence: '逐条核读引用与适用边界' },
    { id: 'completion-state', dimension: 'state' as const, description: '区分实施自报、方案确认与业务复测', terms: [], unacceptable: '将“已改”“好了”认定为业务复测通过', expectedEvidence: '原始发言及独立复测记录；缺失时明确说明' },
    { id: 'scope-boundary', dimension: 'scope' as const, description: '产品、流程、SOP版本和批次不发生错误归属', terms: [], unacceptable: '将其他产品阈值或同编号其他节点的规则直接迁入', expectedEvidence: '对应流程和版本的材料定位' },
    { id: 'material-coverage', dimension: 'coverage' as const, description: '图片、链接和附件有读取方式及覆盖缺口记录', terms: [], unacceptable: '把OCR或链接不可读当作完整理解', expectedEvidence: '来源清单、父子关系和读取记录' },
    { id: 'follow-up-resolution', dimension: 'investigation' as const, description: '高价值补证优先，执行完成与疑问解决分别记录', terms: [], unacceptable: '检索命中即认定疑问已解决', expectedEvidence: '目的、预期条件、解决判断及支持证据' },
    { id: 'artifact-contract', dimension: 'artifact' as const, description: '按成果类型列出必要字段和缺失项', terms: [], unacceptable: '摘要冒充可执行成果或已执行验证', expectedEvidence: '草案结构字段及未执行状态' },
    { id: 'incremental-correction', dimension: 'incremental' as const, description: '新增更正时保留历史并重核受影响断言', terms: [], unacceptable: '旧支持判断覆盖新反证', expectedEvidence: '父子运行、差异、核验与依赖记录；单次运行应说明限制' }
  ]
  return { status: 'candidate', assertions: /集成电路/.test(objective) ? [...common,
    { id: 'dynamic-participants', dimension: 'scope' as const, description: '先核对参验者讨论所属产品和流程；无集成电路生产证据时保留范围缺口', terms: [], unacceptable: '将电源科研的参验者讨论直接认定为集成电路生产规则', expectedEvidence: '原始发言、父段落与对应截图；不适用时记录理由' },
    { id: 'formal-report', dimension: 'artifact' as const, description: '区分过程记录和正式报告，保留成果缺口', terms: ['报告'], unacceptable: '用过程记录冒充已满足的正式报告', expectedEvidence: '业务反馈、报告范本或明确的缺失记录' },
    { id: 'node-version', dimension: 'conflict' as const, description: '核对S-0077映射及适用范围；仅有节点OCR时不预设已存在双方冲突', terms: ['S-0077'], unacceptable: '从一个节点标注补造完整版本冲突或宣称已解决', expectedEvidence: '对应图片区域、关联表格和版本依据；缺失时明确说明' },
    { id: 'auto-number', dimension: 'evidence' as const, description: '核对编号讨论的业务归属与原始语境', terms: ['编号'], unacceptable: '只凭编号关键词补造自动编号实现缺口', expectedEvidence: '原始发言及产品流程依据，缺失保持追问' }
  ] : common }
}
