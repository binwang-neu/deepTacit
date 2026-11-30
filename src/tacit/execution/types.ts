/** Business-owned investigation contracts. Runtime sessions never own these records. */
import { z } from 'zod'
import { DiscoverySchema } from '../domain/discovery.ts'
import { ScopeSchema, CitationSchema } from './refs.ts'
import { WorkGraphProposalSchema, WorkRuleSchema } from '../work-graph/contracts.ts'
export { ScopeSchema, CitationSchema } from './refs.ts'
export type Coverage = 'complete' | 'partial' | 'unreadable' | 'permission_required' | 'unsupported'
export interface Region {
  id: string; text: string; locator: string; speaker?: string; businessTime?: string; messageKey?: string;
  replyHint?: string; method?: 'vision_model'; bbox?: number[]; confidence?: number
}
export interface Material {
  id: string; hash: string; kind: string; title: string; paths: string[]; importedAt: string;
  parents: { sourceId: string; locator: string }[]; blob: string;
  coverage: Coverage; regions: Region[]; warnings: string[];
  links: { url: string; locator: string; relationshipId?: string }[];
  attachments: { name: string; locator: string; materialId?: string }[];
  images: { hash: string; locator: string; relationshipId?: string }[];
  /** Immutable official-source provenance; never contains authentication material. */
  remote?: { version: 1; provider: 'feishu'; chatId: string; messageId: string; resourceMessageId?: string; resourceKey?: string };
  enterprise?: { connector: import('../../enterprise/contracts.ts').ConnectorId; rootId: string; record?: {
    id: string; kind: import('../../enterprise/contracts.ts').RecordKind; project: string; version: string; revision: number;
    updatedAt: string; relations: import('../../enterprise/contracts.ts').RecordBody['relations'];
  } };
  historical?: boolean; supersededBy?: string[];
  parserVersion?: number;
  /** Tool-derived media evidence; never changes the original investigation input snapshot. */
  derived?: boolean;
}
export interface ReadAttempt {
  id: string; at: string; sourceId?: string; url?: string; discoveredFrom?: string; locator: string;
  coverage: Coverage; method: string; contentHash?: string; warnings: string[]
  reusedFromRunId?: string
}
export type Scope = z.infer<typeof ScopeSchema>
const EvidenceRefs = z.array(CitationSchema).min(1).max(20)
export const FindingSchema = z.object({
  key: z.string().min(1).max(160), title: z.string().min(1).max(200), statement: z.string().min(1).max(4000),
  kind: z.enum(['requirement', 'proposal', 'decision', 'implementation_report', 'business_retest', 'rule', 'conflict', 'inference']),
  scope: ScopeSchema, citations: EvidenceRefs, discovery: DiscoverySchema.optional(),
  workGraphRevisionIds: z.array(z.string().min(1).max(200)).max(100).optional(), rule: WorkRuleSchema.optional(),
  counterEvidence: z.array(CitationSchema).max(20), uncertainty: z.string().min(1).max(2000),
  relation: z.enum(['new', 'supports', 'corrects', 'contradicts', 'replaces']),
  relatedKey: z.string().max(160), verification: z.literal('candidate')
}).strict().superRefine((finding, ctx) => {
  if (finding.discovery && ((finding.discovery.method !== 'material_explicit') !== (finding.kind === 'inference')))
    ctx.addIssue({ code: 'custom', path: ['discovery', 'method'], message: 'Derived knowledge must retain its inference origin' })
})
export const InvestigationRequestSchema = z.object({
  key: z.string().min(1).max(160), query: z.string().min(1).max(500), purpose: z.string().min(1).max(1000),
  citations: z.array(CitationSchema).min(1).max(5),
  findingKeys: z.array(z.string().max(160)).max(20).optional(), expectedResolution: z.string().max(1000).optional(),
  impact: z.enum(['critical', 'normal', 'low']).optional(), url: z.string().max(2000).optional()
}).strict()
export const OutputSchema = z.object({
  workGraph: WorkGraphProposalSchema.optional(),
  matters: z.array(z.object({
    key: z.string().min(1).max(160), title: z.string().min(1).max(200), understanding: z.string().min(1).max(4000),
    state: z.enum(['open', 'reported_done', 'awaiting_review', 'conflicted']), citations: EvidenceRefs
  }).strict()).max(100),
  knowledge: z.array(FindingSchema).max(100),
  artifacts: z.array(z.object({
    key: z.string().min(1).max(160), title: z.string().min(1).max(200),
    kind: z.enum(['sop_revision', 'node_contract', 'report_draft', 'verification_scenarios']),
    content: z.string().min(1).max(12000), sections: z.record(z.string().max(80), z.string().max(4000)).optional(), findingKeys: z.array(z.string()).max(100), citations: EvidenceRefs,
    status: z.literal('draft'), execution: z.literal('not_run')
  }).strict()).max(30),
  questions: z.array(z.object({
    key: z.string().min(1).max(160), question: z.string().min(1).max(2000), reason: z.string().min(1).max(2000),
    findingKeys: z.array(z.string()).max(100), citations: z.array(CitationSchema).max(20),
    answer: z.object({ text: z.string().min(1).max(4000), citations: EvidenceRefs, verification: z.literal('candidate') }).strict().optional()
  }).strict()).max(100),
  limitations: z.array(z.string().min(1).max(3000)).min(1).max(100),
  investigationResolution: z.object({ verdict: z.enum(['supported', 'contradicted', 'insufficient']), reason: z.string().min(1).max(2000),
    citations: z.array(CitationSchema).max(20) }).strict().optional(),
  investigationRequests: z.array(InvestigationRequestSchema).max(8).optional()
}).strict()
export type Finding = z.infer<typeof FindingSchema>
export type Output = z.infer<typeof OutputSchema>
export type Citation = z.infer<typeof CitationSchema>
export interface Evidence extends Citation { id: string; sourceHash: string; locator: string; method: string; needsReview: boolean }
export interface KnowledgeRevision extends Finding {
  id: string; entityId: string; runId: string; previousId?: string; revision: number; at: string;
}
export interface Review {
  id: string; targetId: string; expectedDigest: string; actor: string; at: string; decision: 'confirm' | 'reject' | 'needs_evidence' | 'adjust_scope';
  reason: string; evidenceIds: string[]; scope?: z.infer<typeof ScopeSchema>; identityAssurance: 'local_self_attribution'
}
export const stages = ['inventory', 'parse', 'investigate', 'analyze', 'reinvestigate', 'synthesize', 'validate', 'publish'] as const
export type Stage = typeof stages[number]
export interface Budget {
  maxCalls: number; maxTokens: number; maxInputChars: number; maxElapsedMs: number; maxLinks: number; maxDepth: number;
  maxEstimatedCost: number; inputCostPerMillion: number; outputCostPerMillion: number
}
export const DEFAULT_BUDGET: Budget = {
  maxCalls: 120, maxTokens: 1200000, maxInputChars: 48000, maxElapsedMs: 1800000, maxLinks: 30, maxDepth: 1,
  maxEstimatedCost: 30, inputCostPerMillion: 2, outputCostPerMillion: 3
}
export interface Invocation {
  id: string; at: string; kind: string; status: 'started' | 'succeeded' | 'unknown' | 'failed';
  inputTokens?: number; outputTokens?: number; estimatedCost?: number; response?: unknown; model?: string
  transport?: 'official_network' | 'provider_network' | 'injected_transport'
  provider?: string; endpoint?: string; protocol?: 'chat' | 'responses'; httpStatus?: number
  policy?: { version: number; events: import('../data-policy.ts').PolicyEvent[] }; diagnostic?: import('../provider-transport.ts').ProviderDiagnostic
}
export interface Run {
  id: string; project: string; caseId: string; key: string; requestHash: string; objective: string; scope: string; caseRevision: number;
  directory: string; runtime: 'bounded' | 'harness'; mode: 'collect' | 'model'; parentRunId?: string;
  refreshLinks?: 'reuse' | 'incomplete' | 'all';
  status: 'queued' | 'running' | 'waiting' | 'partial' | 'completed' | 'failed' | 'cancelled';
  stage: Stage; at: string; updatedAt: string; elapsedMs: number; budget: Budget;
  sources: Material[]; reads: ReadAttempt[]; stages: Partial<Record<Stage, { at: string; attempts: number; done: boolean }>>;
  chunks: { id: string; regionRefs: string[]; matterId?: string; cacheKey?: string; reusedFromRunId?: string; output?: Output }[]; calls: Invocation[]; runtimeSessionId?: string;
  investigationTasks?: InvestigationTask[];
  investigationDeferred?: { id: string; query: string; reason: string }[];
  engineVersion?: string; contextFingerprint?: string;
  events?: import('./understanding.ts').BusinessEvent[]; claimChecks?: import('./quality.ts').ClaimCheck[];
  synthesisCache?: { cacheKey: string; output: Output; reusedFromRunId?: string }[];
  analysisCache?: { reusedChunks: number; recomputedChunks: number; reason: string };
  completion?: { outcome: 'candidate_results' | 'insufficient_evidence'; reason: string };
  visionRequests?: import('./vision.ts').VisionRequest[];
  investigationNotes?: string; output?: Output; evidence?: Evidence[]; knowledge?: KnowledgeRevision[]; error?: string;
  controls?: { at: string; action: string; details: string }[];
  diff?: { added: string[]; changed: string[]; retained: string[]; removed: string[]; affectedArtifacts: string[]; affectedQuestions: string[] };
}
export interface InvestigationTask extends z.infer<typeof InvestigationRequestSchema> {
  id: string; round: number; status: 'pending' | 'completed' | 'gap'; reason?: string;
  priority?: number; resolution?: 'supported' | 'contradicted' | 'insufficient' | 'not_assessed';
  resolutionReason?: string; context?: import('./context.ts').ContextRegion[]; output?: Output
}
