/** Synthetic protocol fixtures only; never used as business evidence or held-out pilot answers. */
import { SkillSpecSchema, type SkillSpec } from '../../../src/tacit/skills/contracts.ts'

export function procedureSpec(raw: SkillSpec): SkillSpec {
  const steps = raw.steps.map(step => ({ ...step, outputKeys: step.outputKeys ?? raw.outputs.map(output => output.key) }))
  return SkillSpecSchema.parse({ ...raw, schema: 'deeptacit.skill-spec.v2', steps,
    procedure: { schema: 'deeptacit.operating-procedure.v1', level: 'advisory', flows: steps.map(step => ({ id: step.id, entryNodeId: 'choose',
      conditions: [{ id: 'condition', kind: 'business_assertion', description: '合成条件是否有充分输入支持', inputKeys: step.inputKeys, ruleIds: step.ruleIds }],
      nodes: [
        { id: 'choose', kind: 'decision', instruction: '核对合成条件，未知时追问', conditionId: 'condition', ruleIds: step.ruleIds },
        { id: 'done', kind: 'finish', instruction: '输出合成判断', decision: 'satisfied', completionIds: ['reported'], ruleIds: step.ruleIds },
        { id: 'ask', kind: 'wait', instruction: '补充输入后再判断', inputKeys: step.inputKeys, resumeWhen: '收到缺失的合成条件', decision: 'needs_input', ruleIds: step.ruleIds },
        { id: 'review', kind: 'escalate', instruction: '交由人工核对冲突', recipient: '业务负责人', reason: '合成条件不符合规则', decision: 'conflict', ruleIds: step.ruleIds },
      ],
      edges: [
        { id: 'yes', from: 'choose', to: 'done', on: 'true', ruleIds: step.ruleIds },
        { id: 'no', from: 'choose', to: 'review', on: 'false', ruleIds: step.ruleIds },
        { id: 'unknown', from: 'choose', to: 'ask', on: 'unknown', ruleIds: step.ruleIds },
      ],
      completionCriteria: [{ id: 'reported', description: '输出约定的合成核查字段与依据', outputKeys: step.outputKeys, ruleIds: step.ruleIds }],
      paths: [
        { id: 'supported', description: '合成条件成立', edgeIds: ['yes'], expectedDecision: 'satisfied', critical: true },
        { id: 'conflicting', description: '合成条件冲突需升级', edgeIds: ['no'], expectedDecision: 'conflict', critical: true },
        { id: 'missing', description: '合成条件未知需等待', edgeIds: ['unknown'], expectedDecision: 'needs_input', critical: true },
      ],
    })) } })
}
