/** Synthetic protocol fixture only. Never a business ground truth or held-out pilot answer. */
import type { Discovery, ReasoningAssessment } from '../../../src/tacit/domain/discovery.ts'
import type { skillFixture } from './skill-runtime.ts'
import type { Finding, Material } from '../../../src/tacit/execution/types.ts'
import { bindDiscovery } from '../../../src/tacit/domain/discovery.ts'
import { domainDigest } from '../../../src/tacit/domain/repository.ts'

export const discoveryRefs = [
  { sourceId: 'source', regionId: 'r', quote: '首轮说全部岗位都要记录' },
  { sourceId: 'source', regionId: 'r', quote: '后续更正：只检查本次实际选定的人员' },
]
export const argumentFixture = (): Discovery => ({ schema: 'deeptacit.knowledge-discovery.v1', method: 'cross_material_derivation',
  rationale: '后续更正收窄首轮表述；检查集合依赖本轮实际选择，而非固定岗位全集。',
  premises: [{ id: 'selection', statement: '存在本轮实际选择的人员集合', citations: [discoveryRefs[1]!] }],
  alternatives: [{ id: 'all-roles', explanation: '始终等待全部岗位', distinction: '与后续更正不符', citations: [discoveryRefs[0]!] }],
  counterexamples: [{ id: 'not-selected', observation: '未选定岗位没有记录不能视为本轮缺项', effect: 'limits', citations: [discoveryRefs[1]!] }],
  search: [{ query: '查找更正与未选岗位反例', outcome: '后续更正限制全集解释', citations: discoveryRefs }],
  boundaries: ['仅限本次核查输入，不证明正式验收完成'], openQuestions: ['本次实际选择的人员作为运行时输入'] })
export const assessmentFixture = (): ReasoningAssessment => ({ schema: 'deeptacit.reasoning-assessment.v1',
  premiseChecks: [{ id: 'selection', verdict: 'supported', rationale: '后续更正支持本轮选择', citations: [discoveryRefs[1]!] }],
  alternativeChecks: [{ id: 'all-roles', verdict: 'bounded', rationale: '后续更正排除固定全集解释', citations: discoveryRefs }],
  counterexampleChecks: [{ id: 'not-selected', verdict: 'bounded', rationale: '未选岗位排除于本轮范围', citations: [discoveryRefs[1]!] }],
  caseComparisons: [{ description: '比较初始要求与后续收窄', outcome: 'limits', citations: discoveryRefs }],
  counterexampleSearch: [{ query: '固定岗位全集与后续更正是否矛盾', result: '全集解释不能覆盖后续更正', citations: discoveryRefs }],
  scopeRationale: '规则仅辅助核对本轮实际输入', evidenceBasis: 'business_material' })

export function prepareDiscovery(f: ReturnType<typeof skillFixture>) {
  const text = discoveryRefs.map(ref => ref.quote).join('；')
  const material = f.write('source', 'material', { ...f.source.value as Material, hash: domainDigest(text), regions: [{ id: 'r', locator: 'line:1', text }] })
  const finding: Finding = { ...f.knowledge.value as Finding, kind: 'inference', statement: '核对范围随本轮实际选人确定',
    citations: discoveryRefs, discovery: argumentFixture() }
  const knowledge = f.write('knowledge', 'knowledge', bindDiscovery(f.repository, 'case', finding))
  f.input.knowledgeRevisionIds = [knowledge.id]
  f.spec.schema = 'deeptacit.skill-spec.v3'
  f.spec.rules[0] = { ...f.spec.rules[0]!, nature: 'inference', knowledgeRevisionIds: [knowledge.id],
    citations: discoveryRefs.map(ref => ({ materialRevisionId: material.id, regionId: ref.regionId, quote: ref.quote })) }
  return { material, knowledge }
}
