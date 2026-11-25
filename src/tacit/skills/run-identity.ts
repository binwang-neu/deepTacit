/** Immutable run provenance. Never includes credentials, prompts or evaluator contents. */
import { createRequire } from 'node:module'
import { TrialIdentity } from './run-identity-schema.ts'
import { bytesHash } from '../ingest/index.ts'
import { domainDigest } from '../domain/repository.ts'
import { skillArchive, type SkillBundle } from './compiler.ts'
export function trialIdentity(bundle: SkillBundle, candidateRevisionId: string, bundleDigest: string,
  workspace?: { revisionId: string; digest: string; configuration: unknown }) {
  const build = JSON.parse(bundle.files.find(file => file.path === 'BUILD_INFO.json')!.content)
  const require = createRequire(import.meta.url)
  const version = (require('@deepseek-ai/dsh/package.json') as { version: string }).version
  return TrialIdentity.parse({ schema: 'deeptacit.trial-identity.v1', candidateRevisionId, compiler: bundle.manifest.compiler,
    buildId: build.buildId, bundleDigest, archiveSha256: bytesHash(skillArchive(bundle)),
    consumer: { name: 'DeepTacit Harness', version, node: process.versions.node },
    ...(workspace ? { workspaceRevisionId: workspace.revisionId, workspaceDigest: workspace.digest } : {}),
    configurationDigest: domainDigest(workspace?.configuration ?? { profile: 'advisory-no-business-tools.v1' }) })
}
