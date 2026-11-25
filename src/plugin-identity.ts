/** Public plugin identity and non-destructive resolution of retained host-managed data. */
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const PLUGIN_ID = 'deeptacit'
export const LEGACY_PLUGIN_ID = 'dsh-superagent'
export const DATA_SENTINEL = '.deeptacit-data.json'
export const ACTIVE_MARKER = '.deeptacit-active.json'
export type DataPluginId = typeof PLUGIN_ID | typeof LEGACY_PLUGIN_ID

export function isDataPluginId(value: unknown): value is DataPluginId {
  return value === PLUGIN_ID || value === LEGACY_PLUGIN_ID
}

/** Inspect ownership metadata only; database recognition remains the lifecycle's responsibility. */
function hasRetainedData(stateDir: string): boolean {
  if (!existsSync(stateDir)) return false
  if (!statSync(stateDir).isDirectory()) throw new Error('DeepTacit state path is not a directory; configure stateDir explicitly')
  const sentinel = join(stateDir, DATA_SENTINEL)
  if (existsSync(sentinel)) {
    let value: unknown
    try { value = JSON.parse(readFileSync(sentinel, 'utf8')) } catch {
      throw new Error('DeepTacit ownership sentinel is invalid; configure stateDir explicitly')
    }
    if (!value || typeof value !== 'object' || !isDataPluginId((value as { plugin?: unknown }).plugin))
      throw new Error('DeepTacit ownership sentinel is invalid; configure stateDir explicitly')
    return true
  }
  // Iteration-1 installations predate ownership sentinels. Never silently start a
  // second database: select this candidate and let beginDataLifecycle validate its
  // read-only SQLite structure before adoption. No database or secret is read here.
  return existsSync(join(stateDir, 'orchestrator.sqlite'))
}

/** Reuse retained legacy data in place; ambiguous independent stores always fail closed. */
export function defaultStateDir(): string {
  const current = dshHomePath('plugins', PLUGIN_ID), legacy = dshHomePath('plugins', LEGACY_PLUGIN_ID)
  const currentData = hasRetainedData(current), legacyData = hasRetainedData(legacy)
  if (currentData && legacyData && realpathSync(current) !== realpathSync(legacy))
    throw new Error('DeepTacit data exists in both plugins/deeptacit and plugins/dsh-superagent; refusing ambiguous state selection. Configure stateDir explicitly after reviewing both stores.')
  return currentData ? current : legacyData ? legacy : current
}
