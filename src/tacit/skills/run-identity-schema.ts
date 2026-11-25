import { z } from 'zod'
const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const TrialIdentity = z.object({
  schema: z.literal('deeptacit.trial-identity.v1'), candidateRevisionId: z.string(), compiler: z.string(),
  buildId: hash, bundleDigest: hash, archiveSha256: hash,
  consumer: z.object({ name: z.literal('DeepTacit Harness'), version: z.string(), node: z.string() }).strict(),
  workspaceRevisionId: z.string().optional(), workspaceDigest: hash.optional(), configurationDigest: hash,
}).strict()
