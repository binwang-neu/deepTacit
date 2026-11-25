/** Mechanical gates plus business-reviewed assertions; never equates keyword hits with semantic acceptance. */
import type { Run } from './types.ts'
import { qualitySummary } from './quality.ts'
import { digest } from '../model.ts'
import { z } from 'zod'
export const EvaluationBaselineSchema = z.object({
  status: z.enum(['candidate', 'business_reviewed']), reviewedBy: z.string().trim().min(1).max(100).optional(),
  assertions: z.array(z.object({ id: z.string().min(1).max(160), description: z.string().min(1).max(2000),
    dimension: z.enum(['evidence', 'state', 'scope', 'coverage', 'conflict', 'artifact', 'investigation', 'incremental']).optional(),
    terms: z.array(z.string().min(1).max(200)).max(40), unacceptable: z.string().max(2000).optional(), expectedEvidence: z.string().max(2000).optional() }).strict()).max(100)
}).strict().refine(b => b.status !== 'business_reviewed' || Boolean(b.reviewedBy), '业务基准需记录核定者。')
export interface EvaluationBaseline {
  status: 'candidate' | 'business_reviewed'; reviewedBy?: string;
  assertions: { id: string; description: string; terms: string[]; dimension?: 'evidence' | 'state' | 'scope' | 'coverage' | 'conflict' | 'artifact' | 'investigation' | 'incremental'; unacceptable?: string; expectedEvidence?: string }[]
}
export interface SemanticReview {
  runId: string; outputDigest: string; baselineDigest: string; assertionId: string;
  verdict: 'pass' | 'fail' | 'not_applicable'; actor: string; reason: string; evidenceIds: string[]; at: string
}
export function evaluateRun(run: Run, baseline: EvaluationBaseline, reviews: SemanticReview[] = []) {
  EvaluationBaselineSchema.parse(baseline)
  const body = JSON.stringify(run.output ?? {})
  const outputDigest = digest(run.output ?? {}), baselineDigest = digest(baseline)
  if (new Set(baseline.assertions.map(a => a.id)).size !== baseline.assertions.length) throw new Error('评测断言ID重复。')
  for (const review of reviews) if (review.runId !== run.id || review.outputDigest !== outputDigest || review.baselineDigest !== baselineDigest
    || !baseline.assertions.some(a => a.id === review.assertionId) || !['pass', 'fail', 'not_applicable'].includes(review.verdict)
    || !review.actor?.trim() || review.actor.length > 100 || !review.reason?.trim() || review.reason.length > 3000 || !Number.isFinite(Date.parse(review.at))
    || !Array.isArray(review.evidenceIds) || (review.verdict === 'pass' && !review.evidenceIds.length)
    || review.evidenceIds.some(id => !run.evidence?.some(e => e.id === id))) throw new Error('评测记录未绑定当前运行、成果、基准或有效证据。')
  const assertions = baseline.assertions.map(a => {
    const review = reviews.filter(r => r.assertionId === a.id).at(-1)
    return { ...a, lexicalCoverage: a.terms.length ? a.terms.every(term => body.includes(term)) : null, semanticReview: review?.verdict ?? 'required', review }
  })
  const structuredCalls = run.calls.filter(c => c.status === 'succeeded' && ['structured-deepseek', 'structured-llm'].includes(c.kind)
    && ['official_network', 'provider_network'].includes(c.transport ?? ''))
  return {
    runId: run.id, outputDigest, baselineDigest, identityAssurance: 'local_self_attribution', input: { originals: run.sources.filter(s => s.paths.some(p => !p.startsWith('https:')) && !s.parents.length).length,
      images: run.sources.filter(s => ['png', 'jpg', 'jpeg', 'bmp', 'webp', 'tiff', 'gif'].includes(s.kind)).length,
      hyperlinkRelationships: run.sources.reduce((n, s) => n + s.links.filter(l => l.relationshipId).length, 0) },
    model: { successfulCalls: structuredCalls.length, totalCalls: run.calls.length,
      tokens: run.calls.reduce((n, c) => n + (c.inputTokens ?? 0) + (c.outputTokens ?? 0), 0),
      estimatedCost: run.calls.reduce((n, c) => n + (c.estimatedCost ?? 0), 0), elapsedMs: run.elapsedMs },
    coverage: { complete: run.sources.filter(s => s.coverage === 'complete').length,
      partial: run.sources.filter(s => s.coverage === 'partial').length,
      unreadable: run.sources.filter(s => !['complete', 'partial'].includes(s.coverage)).length },
    fiveOutputsPresent: Boolean(run.output?.matters.length && run.output.knowledge.length && run.output.artifacts.length
      && Array.isArray(run.output.questions) && run.evidence?.length),
    businessBaseline: baseline.status, assertions,
    reviewedMetrics: { applicable: assertions.filter(a => a.semanticReview !== 'not_applicable').length,
      passed: assertions.filter(a => a.semanticReview === 'pass').length, failed: assertions.filter(a => a.semanticReview === 'fail').length,
      awaitingReview: assertions.filter(a => a.semanticReview === 'required').length },
    dimensions: [...new Set(assertions.map(a => a.dimension ?? 'unspecified'))].map(dimension => {
      const items = assertions.filter(a => (a.dimension ?? 'unspecified') === dimension)
      return { dimension, total: items.length, passed: items.filter(a => a.semanticReview === 'pass').length,
        failed: items.filter(a => a.semanticReview === 'fail').length, awaitingReview: items.filter(a => a.semanticReview === 'required').length,
        notApplicable: items.filter(a => a.semanticReview === 'not_applicable').length }
    }),
    quality: qualitySummary(run),
    verdict: !structuredCalls.length ? 'not_run_with_real_model'
      : baseline.status !== 'business_reviewed' || !baseline.reviewedBy ? 'awaiting_business_baseline'
        : assertions.some(a => a.semanticReview === 'fail') ? 'semantic_review_failed'
          : !run.output || !assertions.length || assertions.some(a => a.semanticReview === 'required') ? 'awaiting_semantic_review'
            : assertions.every(a => a.semanticReview === 'not_applicable') ? 'no_applicable_assertions' : 'business_review_passed',
    note: '自动指标不证明语义正确；本评估不代表线上生产回归场景已执行。真实API验收不能用测试替身替代。'
  }
}
