import { expect, test } from 'vitest'
import { TrialGapHandling, renderTrialGaps, hasSimulatedGaps } from '../src/tacit/skills/gap-handling.ts'
import { outbound } from '../src/tacit/data-policy.ts'

const gap = { id: 'currency', missing: '没有币种', impact: '当前只解释条文，不做实例判断', blocking: false,
  capabilityKeys: ['explain'], inputKeys: [], resolution: 'marked_missing', realEvidenceNeeded: '后续实例及采用版本' }
test('nonblocking gaps stay marked; simulation cannot be smuggled in as real material or frozen inputs', () => {
  const handling = TrialGapHandling.parse({ schema: 'deeptacit.trial-gap-handling.v1', gaps: [gap] })
  expect(hasSimulatedGaps(handling)).toBe(false)
  expect(renderTrialGaps(handling)).toContain('缺少业务信息，当前主流程可继续')
  expect(outbound({ gapHandling: handling }).value).toEqual({ gapHandling: handling })
  expect(() => TrialGapHandling.parse({ ...handling, gaps: [{ ...gap, blocking: true }] })).toThrow()
  expect(() => TrialGapHandling.parse({ ...handling, gaps: [{ ...gap, blocking: true, resolution: 'simulated' }] })).toThrow()
  expect(() => TrialGapHandling.parse({ ...handling, gaps: [gap, gap] })).toThrow()
  expect(() => TrialGapHandling.parse({ ...handling, gaps: [{ ...gap, simulation: { material: '伪原件', basis: '猜测', assumptions: ['未知'] } }] })).toThrow()
  expect(() => TrialGapHandling.parse({ ...handling, gaps: [{ ...gap, missing: 'password: secret123456' }] })).toThrow()
  const limited = TrialGapHandling.parse({ ...handling, gaps: [{ ...gap, blocking: true, resolution: 'capability_limited' }] })
  expect(renderTrialGaps(limited)).toContain('仅限制对应能力')
})
