/** Link acquisition policy, configuration and attempt history. No scheduler or model calls. */
import { existsSync, readFileSync, lstatSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { KV } from '../../kv.ts'
import { readFeishuCredential, readFeishuNetwork } from '../../infra/feishu-credentials.ts'
import { createHash } from 'node:crypto'
import { systemLinkProxy } from '../execution/link-network.ts'
import type { LinkDiagnostic, LinkOptions } from '../execution/links.ts'

export function linkBrowserProfile(state: string) {
  const current = join(state, 'browser-profile'), legacy = join(state, 'execution', 'browser-profile')
  return existsSync(current) || !existsSync(legacy) ? current : legacy
}
export function serverLinkOptions(state: string, env: NodeJS.ProcessEnv = process.env, envPath = '.env', mode: 'full' | 'network-only' = 'full'): { options: LinkOptions; generation: string } {
  const file: Record<string, string> = {}
  if (existsSync(envPath)) {
    if (statSync(envPath).size > 64000) throw new Error('Link configuration file too large')
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?(FEISHU_APP_ID|FEISHU_APP_SECRET|TACIT_FEISHU_TOKEN_FILE|TACIT_LINK_PROXY|TACIT_LINK_ACCESS_GENERATION)\s*=\s*(.*?)\s*$/.exec(line)
      if (match) file[match[1]!] = match[2]!.replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  const get = (key: string) => env[key] ?? file[key]
  let managed
  const database = join(state, 'orchestrator.sqlite')
  if (mode === 'full' && existsSync(database)) {
    const db = new DatabaseSync(database, { readOnly: true })
    try {
      const revision = db.prepare('SELECT value FROM kv WHERE key=?').get(KV.settings.revision)
      const row = revision && db.prepare('SELECT value FROM kv WHERE key=?').get(KV.settings.version(JSON.parse(String(revision.value))))
      const ref = row && JSON.parse(String(row.value)).settings.sources.feishu?.config.credentialRef
      if (ref) managed = readFeishuCredential(state, ref)
    } finally { db.close() }
  }
  const appId = mode === 'full' ? managed?.id ?? get('FEISHU_APP_ID')?.trim() : undefined, appSecret = mode === 'full' ? managed?.secret ?? get('FEISHU_APP_SECRET')?.trim() : undefined
  if (mode === 'full' && !managed && (file.FEISHU_APP_ID || file.FEISHU_APP_SECRET) && (lstatSync(envPath).mode & 0o077)) throw new Error('Feishu application credentials require a private configuration file (0600)')
  if (!!appId !== !!appSecret || appId && (appId.length > 200 || /\s/.test(appId)) || appSecret && (appSecret.length > 2048 || /\s/.test(appSecret)))
    throw new Error('Invalid server Feishu application configuration')
  let token = mode === 'full' ? env.TACIT_FEISHU_TOKEN?.trim() : undefined
  const ref = get('TACIT_FEISHU_TOKEN_FILE')
  if (ref && !managed && mode === 'full') {
    const info = lstatSync(ref)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096 || (info.mode & 0o077)) throw new Error('Feishu credential reference must be a private regular file (0600)')
    token = readFileSync(ref, 'utf8').trim()
  }
  if (managed) token = undefined // Keep event and resource-reading identities identical.
  if (token && (token.length > 2048 || /\s/.test(token))) throw new Error('Invalid server Feishu credential configuration')
  const profile = linkBrowserProfile(state), proxy = get('TACIT_LINK_PROXY') ?? systemLinkProxy()
  const options: LinkOptions = { profile, browser: true, ...(token ? { token } : {}), ...(appId && appSecret ? { app: { id: appId, secret: appSecret } } : {}), proxy: proxy === 'direct' ? false : proxy }
  // Never return credential/proxy values as a tool result; only the opaque generation is durable.
  const generation = createHash('sha256').update(JSON.stringify(['public-pinned-link-v1', token ?? null, appId ?? null, appSecret ?? null, proxy,
    get('TACIT_LINK_ACCESS_GENERATION') ?? '', (() => { try { return readFileSync(join(profile, '.auth-generation'), 'utf8').slice(0, 100) } catch { return '' } })()])).digest('hex')
  return { options, generation }
}
/** Source-specific routing; changing the bot route does not reroute unrelated websites. */
export function serverFeishuOptions(state: string) {
  const configuration = serverLinkOptions(state)
  const database = join(state, 'orchestrator.sqlite')
  if (!existsSync(database)) return configuration
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const revision = db.prepare('SELECT value FROM kv WHERE key=?').get(KV.settings.revision)
    const row = revision && db.prepare('SELECT value FROM kv WHERE key=?').get(KV.settings.version(JSON.parse(String(revision.value))))
    const ref = row && JSON.parse(String(row.value)).settings.sources.feishu?.config.credentialRef
    if (!ref) return configuration
    const route = readFeishuNetwork(state, ref)
    return { options: { ...configuration.options, ...(route.proxy !== undefined ? { proxy: route.proxy } : {}) },
      generation: createHash('sha256').update(configuration.generation + route.digest).digest('hex') }
  } finally { db.close() }
}
export interface LinkAccess {
  sourceId: string; url: string; state: 'unknown' | 'recorded'; at?: string; coverage?: string; materialId?: string; revisionId?: string;
  diagnostics?: LinkDiagnostic[]; generation?: string; attemptId?: string; attemptNumber?: number;
}
export function linkRetry(access: LinkAccess | undefined, generation: string, now = Date.now()) {
  if (!access) return { attempt: true, reason: 'first_attempt' }
  if (access.state === 'unknown') return { attempt: false, reason: 'result_unknown_requires_explicit_recovery' }
  if (access.coverage === 'complete') return { attempt: false, reason: 'successful_snapshot_reused' }
  const changed = access.generation !== generation
  const count = access.attemptNumber ?? 1
  if (count >= 5) return { attempt: false, reason: 'attempt_limit_requires_explicit_recovery' }
  if (changed) return { attempt: true, reason: 'access_conditions_changed' }
  // A usable immutable partial snapshot is not a failed acquisition. Optional
  // subresource diagnostics must not refresh it during an independent review:
  // a new visible-DOM snapshot can otherwise invalidate the candidate being read.
  if (access.coverage === 'partial') return { attempt: false, reason: 'partial_snapshot_reused' }
  const transient = access.diagnostics?.some(item => item.retryable && item.requiresChange !== 'authorization')
  return transient && count < 3 && Number.isFinite(Date.parse(access.at ?? '')) && now - Date.parse(access.at!) >= 60000
    ? { attempt: true, reason: 'bounded_transient_retry' }
    : { attempt: false, reason: 'unchanged_failure_or_partial_snapshot' }
}
