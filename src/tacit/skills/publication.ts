import { requireWorkPilotApproval } from '../work-graph/pilot.ts'
import { revisionChanges } from '../domain/impact.ts'
/** Human-gated Skill publication: verified staging, immutable activation, local-edit detection, and Harness Registry projection. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { canonical, domainDigest, type DomainRepository } from '../domain/repository.ts'
import { HostSignatureSchema, storedSignature } from '../domain/access.ts'
import { CapabilityBundleSchema } from './capabilities.ts'
import { type SkillCandidateV2 } from './contracts.ts'
import { skillEvaluationReport } from './evaluation.ts'
import { readSkillOutput } from './service.ts'
import { skillOutputDigest, type SkillOutput } from './delivery.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/), id = z.string().trim().min(1).max(200)
export const PublishSkillCommand = z.object({ key: id, caseId: id, candidateRevisionId: id, expectedOutputDigest: digest,
  expectedRegistryRevision: z.number().int().min(0), businessApproval: z.literal(true), reason: z.string().trim().min(1).max(3000),
  actor: id, signature: HostSignatureSchema }).strict()
const PublishedFileSchema = z.object({ path: z.string().min(1).max(240), digest, bytes: z.number().int().min(0) }).strict()
const PublishedPackageSchema = z.object({ name: z.string().regex(/^deeptacit-[a-z0-9]+(?:-[a-z0-9]+)*$/), root: z.string().min(1),
  description: z.string().min(1).max(1000), files: z.array(PublishedFileSchema).min(3) }).strict()
export const SkillRegistryEntrySchema = z.object({ schema: z.literal('deeptacit.skill-registry-entry.v1'), pilotReviewRevisionId: z.string().min(1).max(200).optional(), releaseId: z.string().regex(/^release_[a-f0-9]{32}$/),
  candidateRevisionId: id, candidateRevision: z.number().int().positive(), outputDigest: digest, capabilityBundleDigest: digest,
  mode: z.enum(['single', 'pack']), previousRegistryRevisionId: id.optional(), evaluationSuiteRevisionId: id,
  businessApproval: z.literal(true), approval: z.object({ reason: z.string().min(1), signature: z.object({ principalId: id,
    principalLabel: id, authenticator: z.literal('harness-browser-session'), assurance: z.literal('authenticated_local_operator') }).strict() }).strict(),
  packages: z.array(PublishedPackageSchema).min(1).max(21) }).strict()
export type SkillRegistryEntry = z.infer<typeof SkillRegistryEntrySchema>

function safeChild(root: string, relative: string): string {
  if (!/^(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9_.-]+$/.test(relative) || relative.split('/').includes('..')) throw new Error('Unsafe Skill publication path')
  const target = resolve(root, relative), base = resolve(root) + sep
  if (!target.startsWith(base)) throw new Error('Skill publication escaped staging root')
  return target
}
function diskFiles(root: string, prefix = ''): string[] {
  const result: string[] = []
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isSymbolicLink()) throw new Error('Published Skill must not contain symlinks')
    if (entry.isDirectory()) result.push(...diskFiles(root, relative))
    else if (entry.isFile()) result.push(relative)
    else throw new Error('Published Skill contains unsupported filesystem entry')
  }
  return result.sort()
}
export function verifyPublishedPackage(pkg: z.infer<typeof PublishedPackageSchema>): void {
  const value = PublishedPackageSchema.parse(pkg), rootStat = lstatSync(value.root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`Local modifications detected for ${value.name}: package root changed`)
  const actual = diskFiles(value.root)
  if (canonical(actual) !== canonical(value.files.map(file => file.path).sort())) throw new Error(`Local modifications detected for ${value.name}: file inventory changed`)
  for (const file of value.files) {
    const path = safeChild(value.root, file.path), stat = lstatSync(path)
    if (!stat.isFile() || stat.size !== file.bytes || domainDigest(readFileSync(path, 'utf8')) !== file.digest)
      throw new Error(`Local modifications detected for ${value.name}: ${file.path}`)
  }
}
export function verifyRegistryEntry(raw: unknown): SkillRegistryEntry {
  const entry = SkillRegistryEntrySchema.parse(raw)
  entry.packages.forEach(verifyPublishedPackage)
  return entry
}

function releasedFiles(output: SkillOutput, releaseId: string, candidateRevisionId: string, suiteRevisionId: string, reason: string) {
  return [output.router, ...output.standalones].map(bundle => {
    const approved = bundle.files.map(file => file.path === 'SKILL.md' ? { ...file, content: file.content
      .replace('技能草案：仅用于隔离试用，未发布，未获得专家确认。', '已发布业务 Skill：通过固定候选的独立规则核验、真实模型行为评测与人工业务批准。') } : file)
    const releaseInfo = { schema: 'deeptacit.skill-release-info.v1', releaseId, candidateRevisionId, evaluationSuiteRevisionId: suiteRevisionId,
      sourceBundleDigest: domainDigest(bundle), outputDigest: skillOutputDigest(output), businessApproval: true, reason }
    const manifest = { schema: 'deeptacit.skill-release-package.v1', status: 'released', releaseId, source: bundle.manifest,
      contentDigest: domainDigest(approved), files: approved.map(file => file.path) }
    return { bundle, files: [...approved, { path: 'RELEASE_INFO.json', content: canonical(releaseInfo) },
      { path: 'manifest.json', content: canonical(manifest) }].sort((a, b) => a.path.localeCompare(b.path)) }
  })
}
export function stageSkillRelease(stateDir: string, output: SkillOutput, releaseId: string, candidateRevisionId: string, suiteRevisionId: string, reason: string) {
  if (output.standaloneDrafts?.length) throw new Error('Unpromoted standalone drafts cannot be staged for publication')
  const registryRoot = join(stateDir, 'tacit-skill-registry'), stagingRoot = join(registryRoot, '.staging'), versionsRoot = join(registryRoot, 'versions')
  mkdirSync(stagingRoot, { recursive: true, mode: 0o700 }); mkdirSync(versionsRoot, { recursive: true, mode: 0o700 })
  const finalRoot = join(versionsRoot, releaseId), staged = mkdtempSync(join(stagingRoot, releaseId + '-'))
  const built = releasedFiles(output, releaseId, candidateRevisionId, suiteRevisionId, reason)
  try {
    for (const item of built) {
      const packageRoot = safeChild(staged, item.bundle.manifest.name); mkdirSync(packageRoot, { recursive: true, mode: 0o700 })
      for (const file of item.files) {
        const path = safeChild(packageRoot, file.path); mkdirSync(resolve(path, '..'), { recursive: true, mode: 0o700 }); writeFileSync(path, file.content, { mode: 0o600 })
      }
    }
    const projected = built.map(item => ({ name: item.bundle.manifest.name, root: join(finalRoot, item.bundle.manifest.name),
      description: `DeepTacit 已发布业务 Skill：${item.bundle.manifest.title}`.slice(0, 1000),
      files: item.files.map(file => ({ path: file.path, digest: domainDigest(file.content), bytes: Buffer.byteLength(file.content) })) }))
    projected.forEach(pkg => verifyPublishedPackage({ ...pkg, root: join(staged, pkg.name) }))
    if (existsSync(finalRoot)) projected.forEach(verifyPublishedPackage)
    else renameSync(staged, finalRoot)
    return projected
  } finally {
    const absolute = resolve(staged), stagingBase = resolve(stagingRoot) + sep
    if (existsSync(absolute) && absolute.startsWith(stagingBase)) rmSync(absolute, { recursive: true, force: true })
  }
}

export function requireReleaseEvaluation(report: ReturnType<typeof skillEvaluationReport>, candidateRevisionId: string) {
  const evaluation = report.suites.filter(item => item.candidateRevisionId === candidateRevisionId && item.thresholdsPassed
    && item.realModelEvidence && item.status === 'model_evaluated').at(-1)
  if (!evaluation) throw new Error('Independent rule checks and complete real-model behavior evaluation must pass before publication')
  return evaluation
}

export function assertForwardSkillCandidate(activeRaw: unknown, nextCandidateRevision: number): SkillRegistryEntry {
  const active = verifyRegistryEntry(activeRaw)
  if (!Number.isSafeInteger(nextCandidateRevision) || nextCandidateRevision <= active.candidateRevision)
    throw new Error('Rollback protection rejected an older or equal Skill candidate')
  return active
}

/** Only a current v2 candidate with complete real-model gates and an authenticated business approval can become active. */
export function publishSkill(repository: DomainRepository, stateDir: string, raw: unknown) {
  const input = PublishSkillCommand.parse(raw)
  return repository.toolWrite(input.caseId, 'skill-publish:' + input.key, input, () => {
    const candidate = repository.revision(input.candidateRevisionId), value = candidate?.value as SkillCandidateV2 | undefined
    if (!candidate || candidate.caseId !== input.caseId || candidate.kind !== 'skill_candidate' || value?.schema !== 'deeptacit.skill-candidate.v2'
      || repository.latest(input.caseId, candidate.objectId)?.id !== candidate.id || !value.outputDigest) throw new Error('Only the current v2 Skill candidate can be published')
    if (value.outputDigest !== input.expectedOutputDigest || repository.revision(value.capabilityBundleRevisionId)?.kind !== 'skill_capability_bundle'
      || repository.revision(value.capabilityBundleRevisionId)?.caseId !== input.caseId) throw new Error('Skill publication digest chain changed')
    const capability = CapabilityBundleSchema.parse(repository.revision(value.capabilityBundleRevisionId)!.value)
    if (!capability.spec.procedure) throw new Error('Recompile legacy Skills with a structured procedure before a new publication; historical releases remain readable')
    const capabilityRulesVerified = capability.capabilities.every(item => { const rules = capability.content.filter(content => content.kind === 'rule' && content.capabilityIds.includes(item.capabilityId)); return rules.length > 0 && rules.every(rule => rule.disposition === 'verified' || capability.spec.schema === 'deeptacit.skill-spec.v3' && rule.disposition === 'reference') })
    if (!capability.coverage.complete || !capabilityRulesVerified || capability.content.some(item => item.disposition === 'needs_review')
      || capability.capabilities.some(item => !item.inputKeys.length || !item.outputKeys.length)) throw new Error('Structural promotion gate is not complete')
    if (capability.spec.schema === 'deeptacit.skill-spec.v3' && capability.spec.questions.some(question => question.impact!.resolution === 'release'))
      throw new Error('Formal release gaps remain unresolved; restricted trial does not satisfy publication')
    const pilotReview = requireWorkPilotApproval(repository, candidate)
    const evaluation = requireReleaseEvaluation(skillEvaluationReport(repository, input.caseId), candidate.id)
    if (pilotReview && (pilotReview.value as { evaluationSuiteRevisionId?: string }).evaluationSuiteRevisionId !== evaluation.suiteRevisionId)
      throw new Error('Business review and release must use the same frozen evaluation suite')
    const output = readSkillOutput(repository, stateDir, input.caseId, candidate.id)
    if (skillOutputDigest(output) !== input.expectedOutputDigest) throw new Error('Stored Skill output does not match publication request')
    const objectId = 'skill-registry-' + output.router.manifest.name, active = repository.latest(input.caseId, objectId)
    if ((active?.revision ?? 0) !== input.expectedRegistryRevision) throw new Error('Registry revision conflict; refresh before publication')
    if (active) {
      const current = verifyRegistryEntry(active.value)
      if (current.candidateRevisionId === candidate.id) return active
      assertForwardSkillCandidate(current, candidate.revision)
    }
    const releaseId = 'release_' + domainDigest([candidate.id, value.outputDigest, evaluation.suiteRevisionId, input.signature.principalId]).slice(0, 32)
    const packages = stageSkillRelease(stateDir, output, releaseId, candidate.id, evaluation.suiteRevisionId, input.reason)
    const entry: SkillRegistryEntry = SkillRegistryEntrySchema.parse({ schema: 'deeptacit.skill-registry-entry.v1', releaseId,
      candidateRevisionId: candidate.id, candidateRevision: candidate.revision, outputDigest: value.outputDigest,
      capabilityBundleDigest: value.capabilityBundleDigest, mode: value.outputMode, ...(active ? { previousRegistryRevisionId: active.id } : {}),
      evaluationSuiteRevisionId: evaluation.suiteRevisionId, ...(pilotReview ? { pilotReviewRevisionId: pilotReview.id } : {}), businessApproval: true,
      approval: { reason: input.reason, signature: storedSignature(input.signature) }, packages })
    return repository.write({ key: 'skill-registry:' + input.key, caseId: input.caseId, objectId, kind: 'skill_registry_entry',
      expectedRevision: active?.revision ?? 0, inputSnapshot: value.outputDigest, actor: input.actor, origin: 'expert', value: entry })
  })
}

/** Project persisted active releases into the host-native Skill Registry; tampered packages fail closed. */
export function mountPublishedSkillRegistry(ctx: Context, repository: DomainRepository, stateDir: string) {
  let disposers: (() => void)[] = []
  const versionsRoot = resolve(stateDir, 'tacit-skill-registry', 'versions') + sep
  const sync = () => {
    for (const dispose of disposers.reverse()) dispose()
    disposers = []
    const rows = repository.store.db.prepare("SELECT value FROM tacit_revision WHERE json_extract(value,'$.kind')='skill_registry_entry' ORDER BY rowid").all()
      .map(row => JSON.parse(String(row.value)) as { id: string; caseId: string; objectId: string; revision: number; value: unknown })
    const latest = new Map<string, (typeof rows)[number]>(); for (const row of rows) latest.set(JSON.stringify([row.caseId, row.objectId]), row)
    for (const revision of latest.values()) {
      try {
        if (revisionChanges(repository, revision.caseId, revision.id).length) continue
        const entry = verifyRegistryEntry(revision.value)
        if (entry.packages.some(pkg => !resolve(pkg.root).startsWith(versionsRoot))) throw new Error('Published Skill root is outside the managed immutable versions directory')
        for (const pkg of entry.packages) disposers.push(ctx.skills.register({ name: pkg.name, description: pkg.description,
          content: readFileSync(join(pkg.root, 'SKILL.md'), 'utf8').replace(/^---[\s\S]*?---\s*/, ''), source: 'custom',
          provider: 'deeptacit-registry', resourceBase: { kind: 'directory', path: pkg.root }, invocation: { modelInvocable: true, userInvocable: true },
          metadata: { releaseId: entry.releaseId, candidateRevisionId: entry.candidateRevisionId, outputDigest: entry.outputDigest } }))
      } catch (error) { ctx.logger.error('DeepTacit Skill Registry rejected an active release: %s', String(error)) }
    }
  }
  sync()
  const unsubscribe = repository.subscribe(sync)
  return { sync, dispose: () => { unsubscribe(); for (const dispose of disposers.reverse()) dispose(); disposers = [] } }
}
