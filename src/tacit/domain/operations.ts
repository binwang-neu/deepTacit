/** Builds the non-secret Plugin Manager operations view from live Harness and DeepTacit state. */
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { OperationsView } from '../../app/operations.ts'
import type { Runtime } from '../../app/runtime.ts'
import { dataStatus } from '../data-lifecycle.ts'
import type { ModelSettings } from '../deepseek.ts'
import { hasRole, type AccessPolicy, type OperatorRole } from './access.ts'
import { TACIT_SCHEMA_VERSION, TACIT_SKILLS_SCHEMA_VERSION } from './schema.ts'

export interface MigrationStatus { from: number; to: number; backup?: string }
const ROLES: readonly OperatorRole[] = ['viewer', 'operator', 'approver', 'admin']

function schema(runtime: Runtime, key: string): number {
  const row = runtime.store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key=?").get(key)
  const value = row ? Number(row.value) : 0
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}
function backups(stateDir: string): string[] {
  const directory = join(stateDir, 'backups')
  if (!existsSync(directory)) return []
  try { return readdirSync(directory).filter(name => /^orchestrator\.before-tacit-v\d+-to-v\d+\..+\.sqlite$/.test(name)).sort() }
  catch { return [] }
}

export async function operationsView(runtime: Runtime, settings: ModelSettings, credentialRef: string,
  configured: () => boolean | Promise<boolean>, access: AccessPolicy, migration: MigrationStatus): Promise<OperationsView> {
  let credential: OperationsView['model']['credential']['state'] = 'unavailable'
  try { credential = await configured() ? 'configured' : 'missing' } catch { /* Status must not expose provider or secret errors. */ }
  const retained = dataStatus(runtime.machine.stateDir), files = backups(runtime.machine.stateDir)
  const provider = settings.provider === 'xai' || settings.provider === 'compatible' || settings.provider === 'trustedtunnel' ? settings.provider : 'deepseek'
  return {
    model: { provider, model: settings.model, apiBase: settings.apiBase ?? '', protocol: settings.protocol ?? 'chat',
      supportsImages: settings.supportsImages ?? false,
      ...(settings.contextWindow ? { contextWindow: settings.contextWindow } : {}),
      ...(settings.maxOutputTokens ? { maxOutputTokens: settings.maxOutputTokens } : {}),
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      ...(settings.supportsVideo ? { videoInput: 'sampled_frames' as const } : {}), timeoutMs: settings.timeoutMs, credential: { reference: credentialRef, state: credential } },
    access: { principalId: access.principalId, principalLabel: access.principalLabel, configuredRoles: access.roles,
      effectiveRoles: ROLES.filter(role => hasRole(access, role)), authenticator: 'harness-browser-session',
      assurance: 'authenticated_local_operator', identityBoundary: 'single-local-profile-operator' },
    data: { stateDir: runtime.machine.stateDir, source: runtime.machine.stateDirSource, ownership: retained.ownership,
      databaseExists: existsSync(retained.database), active: retained.active,
      schemas: { domain: { current: schema(runtime, 'schema'), expected: TACIT_SCHEMA_VERSION },
        skills: { current: schema(runtime, 'skills_schema'), expected: TACIT_SKILLS_SCHEMA_VERSION } },
      migration: { from: migration.from, to: migration.to, backupCreated: !!migration.backup,
        ...(migration.backup ? { backupFile: basename(migration.backup) } : {}) },
      backups: { count: files.length, ...(files.length ? { latest: files.at(-1) } : {}) },
      retention: 'disable-and-uninstall-retain', purgeRequiresInactive: true, purgeRequiresExactPath: true },
  }
}
