/** Shared, backwards compatible source and business scope contracts. */
import { z } from 'zod'
export const ScopeSchema = z.object({
  process: z.string().min(1).max(200), product: z.string().max(200), stage: z.string().max(200),
  batch: z.string().max(200), sopVersion: z.string().max(200), node: z.string().max(200),
  project: z.string().max(200).optional(), inspectionBatch: z.string().max(200).optional(),
  acceptanceRound: z.string().max(200).optional(),
}).strict()
export const CitationSchema = z.object({ sourceId: z.string().min(1), regionId: z.string().min(1), quote: z.string().min(1).max(2000) }).strict()
