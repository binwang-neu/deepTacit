import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ACTIVE_MARKER, DATA_SENTINEL, LEGACY_PLUGIN_ID, PLUGIN_ID, defaultStateDir } from '../src/plugin-identity.ts'
import { beginDataLifecycle, dataStatus, exportData, purgeData } from '../src/tacit/data-lifecycle.ts'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'deeptacit-identity-')); vi.stubEnv('DSH_HOME', home) })
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })
const state = (plugin = PLUGIN_ID) => join(home, 'plugins', plugin)
function own(plugin = PLUGIN_ID, identity: string = plugin): string {
  const path = state(plugin)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, DATA_SENTINEL), JSON.stringify({ plugin: identity, retention: 'disable-and-uninstall-retain' }) + '\n')
  return path
}
function database(path: string): void {
  mkdirSync(path, { recursive: true })
  const db = new DatabaseSync(join(path, 'orchestrator.sqlite'))
  db.exec("CREATE TABLE kv(key TEXT PRIMARY KEY,value TEXT); INSERT INTO kv VALUES('schema','1'); CREATE TABLE tacit_revision(id TEXT); INSERT INTO tacit_revision VALUES('retained')")
  db.close()
}

describe('default plugin data identity', () => {
  test('fresh install selects the new path without creating anything', () => {
    expect(PLUGIN_ID).toBe('deeptacit')
    expect(LEGACY_PLUGIN_ID).toBe('dsh-superagent')
    expect(defaultStateDir()).toBe(state())
    expect(existsSync(join(home, 'plugins'))).toBe(false)
  })

  test('uses retained legacy ownership in place without copying or rewriting', () => {
    const old = own(LEGACY_PLUGIN_ID), sentinel = readFileSync(join(old, DATA_SENTINEL), 'utf8')
    expect(defaultStateDir()).toBe(old)
    expect(existsSync(state())).toBe(false)
    expect(readFileSync(join(old, DATA_SENTINEL), 'utf8')).toBe(sentinel)
  })

  test('uses existing new ownership even when the unused old directory exists', () => {
    const current = own()
    mkdirSync(state(LEGACY_PLUGIN_ID), { recursive: true })
    expect(defaultStateDir()).toBe(current)
  })

  test('rejects two independent owned stores instead of silently choosing either', () => {
    own(); own(LEGACY_PLUGIN_ID)
    expect(() => defaultStateDir()).toThrow(/both.*deeptacit.*dsh-superagent.*ambiguous/)
  })

  test('recognizes aliases of the same store rather than treating them as independent data', () => {
    const old = own(LEGACY_PLUGIN_ID)
    symlinkSync(old, state(), 'dir')
    expect(defaultStateDir()).toBe(state())
  })

  test('unclaimed legacy database remains a candidate without opening it during default resolution', () => {
    const old = state(LEGACY_PLUGIN_ID)
    mkdirSync(old, { recursive: true })
    writeFileSync(join(old, 'orchestrator.sqlite'), 'not a sqlite file')
    expect(defaultStateDir()).toBe(old)
    expect(() => beginDataLifecycle(old)).toThrow(/non-empty.*ownership sentinel/)
    expect(existsSync(join(old, DATA_SENTINEL))).toBe(false)
    expect(existsSync(state())).toBe(false)
  })

  test('keeps iteration-1 database adoption through structural lifecycle validation', () => {
    const old = state(LEGACY_PLUGIN_ID)
    database(old)
    expect(defaultStateDir()).toBe(old)
    const end = beginDataLifecycle(old)
    expect(dataStatus(old)).toMatchObject({ plugin: PLUGIN_ID, ownership: 'valid', active: true })
    expect(JSON.parse(readFileSync(join(old, DATA_SENTINEL), 'utf8')).plugin).toBe(PLUGIN_ID)
    end()
    const db = new DatabaseSync(join(old, 'orchestrator.sqlite'), { readOnly: true })
    expect(db.prepare('SELECT id FROM tacit_revision').get()!.id).toBe('retained')
    db.close()
  })

  test('refuses new owned data plus an unclaimed legacy database', () => {
    own(); database(state(LEGACY_PLUGIN_ID))
    expect(() => defaultStateDir()).toThrow(/ambiguous/)
  })

  test('invalid ownership fails closed without reading unrelated secret files', () => {
    const old = own(LEGACY_PLUGIN_ID, 'unrelated-plugin')
    writeFileSync(join(old, 'secrets.json'), 'sensitive-do-not-read')
    expect(() => defaultStateDir()).toThrow(/ownership sentinel.*invalid/)
    expect(existsSync(state())).toBe(false)
    writeFileSync(join(old, DATA_SENTINEL), '{')
    expect(() => defaultStateDir()).toThrow(/ownership sentinel.*invalid/)
  })
})

describe('compatible retained-data lifecycle', () => {
  test('preserves an old ownership sentinel byte-for-byte and writes only new active identity', () => {
    const old = own(LEGACY_PLUGIN_ID)
    database(old)
    const original = readFileSync(join(old, DATA_SENTINEL), 'utf8')
    const end = beginDataLifecycle(old)
    expect(readFileSync(join(old, DATA_SENTINEL), 'utf8')).toBe(original)
    expect(JSON.parse(readFileSync(join(old, ACTIVE_MARKER), 'utf8')).plugin).toBe(PLUGIN_ID)
    expect(dataStatus(old)).toMatchObject({ plugin: PLUGIN_ID, ownership: 'valid', active: true, retainedByDefault: true })
    expect(() => purgeData(old, old)).toThrow(/active/)
    end()
    expect(existsSync(join(old, 'orchestrator.sqlite'))).toBe(true)
    expect(readFileSync(join(old, DATA_SENTINEL), 'utf8')).toBe(original)
    expect(dataStatus(old).active).toBe(false)
    const exported = join(home, 'retained-export.sqlite')
    expect(exportData(old, exported)).toBe(exported)
    expect(existsSync(exported)).toBe(true)
  })

  test('legacy active markers block activation and purge before any marker rewrite', () => {
    const old = own(LEGACY_PLUGIN_ID)
    const active = JSON.stringify({ plugin: LEGACY_PLUGIN_ID, pid: process.pid, nonce: 'old-runtime', startedAt: new Date().toISOString() }) + '\n'
    writeFileSync(join(old, ACTIVE_MARKER), active)
    expect(dataStatus(old)).toMatchObject({ plugin: PLUGIN_ID, ownership: 'valid', active: true })
    expect(() => beginDataLifecycle(old)).toThrow(/already active/)
    expect(() => purgeData(old, old)).toThrow(/active/)
    expect(readFileSync(join(old, ACTIVE_MARKER), 'utf8')).toBe(active)
    expect(JSON.parse(readFileSync(join(old, DATA_SENTINEL), 'utf8')).plugin).toBe(LEGACY_PLUGIN_ID)
  })

  test('new data uses new identity; cleanup cannot remove a replacement active marker', () => {
    const current = state(), end = beginDataLifecycle(current)
    expect(JSON.parse(readFileSync(join(current, DATA_SENTINEL), 'utf8')).plugin).toBe(PLUGIN_ID)
    const replacement = { plugin: LEGACY_PLUGIN_ID, pid: process.pid, nonce: 'replacement', startedAt: new Date().toISOString() }
    writeFileSync(join(current, ACTIVE_MARKER), JSON.stringify(replacement))
    end()
    expect(JSON.parse(readFileSync(join(current, ACTIVE_MARKER), 'utf8'))).toEqual(replacement)
    expect(() => purgeData(current, current)).toThrow(/active/)
  })

  test('allows explicitly confirmed inactive legacy-owned data purge', () => {
    const old = own(LEGACY_PLUGIN_ID)
    expect(() => purgeData(old, old + '-wrong')).toThrow(/confirmation/)
    purgeData(old, old)
    expect(existsSync(old)).toBe(false)
  })

  test('unknown active identity and invalid process ids fail closed', () => {
    const old = own(LEGACY_PLUGIN_ID)
    for (const marker of [{ plugin: 'unrelated', pid: process.pid }, { plugin: LEGACY_PLUGIN_ID, pid: -1 }]) {
      writeFileSync(join(old, ACTIVE_MARKER), JSON.stringify({ ...marker, nonce: 'x', startedAt: 'now' }))
      expect(() => beginDataLifecycle(old)).toThrow(/marker is invalid/)
      expect(() => purgeData(old, old)).toThrow(/marker is invalid/)
    }
  })
})

test('CLI uses shared defaults, new usage and an explicit override for ambiguous stores', () => {
  const cli = (args: string[]) => spawnSync(process.execPath, [resolve('src/data-cli.ts'), ...args], {
    cwd: resolve('.'), env: { ...process.env, DSH_HOME: home }, encoding: 'utf8',
  })
  const old = own(LEGACY_PLUGIN_ID)
  const status = cli(['status'])
  expect(status.status).toBe(0)
  expect(JSON.parse(status.stdout)).toMatchObject({ plugin: PLUGIN_ID, stateDir: old })
  const usage = cli([])
  expect(usage.status).toBe(1)
  expect(usage.stderr).toContain('Usage: deeptacit-data')
  own()
  const ambiguous = cli(['status'])
  expect(ambiguous.status).toBe(1)
  expect(ambiguous.stderr).toContain('ambiguous')
  expect(ambiguous.stdout).toBe('')
  const explicit = cli(['status', '--state-dir', old])
  expect(explicit.status).toBe(0)
  expect(JSON.parse(explicit.stdout).stateDir).toBe(old)
})
