/** Pinned trial inputs, not a second knowledge state or a substitute for evidence. */
import { z } from 'zod'
import { safeText } from '../data-policy.ts'

const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const text = z.string().trim().min(1).max(4000).refine(value => safeText(value) === value, 'Sensitive gap text')
export const TrialGapHandling = z.object({ schema: z.literal('deeptacit.trial-gap-handling.v1'),
  gaps: z.array(z.object({ id: key, missing: text, impact: text, blocking: z.boolean(),
    capabilityKeys: z.array(key).min(1).max(100), inputKeys: z.array(key).max(30),
    resolution: z.enum(['marked_missing', 'simulated', 'capability_limited']),
    simulation: z.object({ material: text, basis: text, assumptions: z.array(text).min(1).max(20) }).strict().optional(),
    realEvidenceNeeded: text,
  }).strict()).min(1).max(30),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.gaps.map(gap => gap.id)).size !== value.gaps.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate gap identity' })
  for (const [index, gap] of value.gaps.entries()) {
    if (gap.resolution === 'simulated' ? !gap.blocking || !gap.simulation : !!gap.simulation)
      ctx.addIssue({ code: 'custom', path: ['gaps', index], message: 'Simulation requires a blocking gap, constructed material and explicit assumptions' })
    if (gap.resolution === 'marked_missing' && gap.blocking || gap.resolution === 'capability_limited' && !gap.blocking)
      ctx.addIssue({ code: 'custom', path: ['gaps', index], message: 'Nonblocking gaps are marked; unresolved blocking gaps limit only the affected capability' })
  }
})
export type TrialGapHandling = z.infer<typeof TrialGapHandling>
export const hasSimulatedGaps = (value?: TrialGapHandling) => !!value?.gaps.some(gap => gap.resolution === 'simulated')
export function renderTrialGaps(value: TrialGapHandling): string {
  return ['缺口处理标记（不是业务原件；模拟内容仅用于条件分析与隔离试用）', ...value.gaps.map(gap =>
    JSON.stringify({ ...gap, label: gap.resolution === 'simulated' ? '模拟补位，待真实材料核验' : gap.resolution === 'marked_missing' ? '缺少业务信息，当前主流程可继续' : '仅限制对应能力，其他路径继续' })),
  '模拟跑通不证明真实业务完成、原规则正确或正式批准。后续真实材料应经原调查、不可变修订和独立核验替换假设，不修改本次历史输入。'].join('\n')
}
