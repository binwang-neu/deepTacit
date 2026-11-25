import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Store } from '../src/app/store.ts'
import { testMachine } from './fixtures/deployment.ts'
import { harnessModelConfiguration } from '../src/tacit/domain/model-configuration.ts'
import { migrateTacitSchema, TACIT_SCHEMA_VERSION, TACIT_SKILLS_SCHEMA_VERSION } from '../src/tacit/domain/schema.ts'
import { beginDataLifecycle, dataStatus, exportData, purgeData } from '../src/tacit/data-lifecycle.ts'
import { hasRole, signedCommand, type HostSignature } from '../src/tacit/domain/access.ts'
import { operationsView } from '../src/tacit/domain/operations.ts'
import type { Runtime } from '../src/app/runtime.ts'

const roots: string[] = []
const root = (prefix: string) => { const value = mkdtempSync(join(tmpdir(), prefix)); roots.push(value); return value }
afterEach(() => { for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true }) })

const signature: HostSignature = { principalId: 'local-profile-operator', principalLabel: 'Harness 本地操作员', peerId: 'volatile-peer',
  authenticator: 'harness-browser-session', assurance: 'authenticated_local_operator', signedAt: '2026-11-06T12:00:00.000Z' }

describe('Harness credentials and local operator policy', () => {
  test('persists only a credential reference and resolves rotation once per operation without leaking a missing secret', async () => {
    let value: string | undefined = 'first-secret', calls = 0
    const credentials = { async resolve() { calls++; return value === undefined ? undefined : { value, source: 'test' } } }
    const machine = testMachine({ model: { ...testMachine().model, credentialRef: 'ROTATING_KEY' } })
    const source = harnessModelConfiguration(credentials as never, machine)
    expect(JSON.stringify(machine)).toContain('ROTATING_KEY')
    expect(JSON.stringify(machine)).not.toContain('first-secret')
    expect((await source.resolve()).apiKey).toBe('first-secret'); expect(calls).toBe(1)
    value = 'second-secret'
    expect((await source.resolve()).apiKey).toBe('second-secret'); expect(calls).toBe(2)
    value = undefined
    const missing = await source.resolve().catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(Error)
    expect(String(missing)).toContain('ROTATING_KEY')
    expect(String(missing)).not.toMatch(/first-secret|second-secret/)
  })
  test('roles imply lower privileges and authenticated signing overwrites caller identity', () => {
    expect(hasRole({ principalId: 'p', principalLabel: 'P', roles: ['approver'] }, 'operator')).toBe(true)
    expect(hasRole({ principalId: 'p', principalLabel: 'P', roles: ['operator'] }, 'approver')).toBe(false)
    expect(signedCommand({ actor: 'forged', value: 1 }, signature)).toMatchObject({ actor: 'Harness 本地操作员', signature })
  })
})

test('operations view exposes live non-secret credential, RBAC, schema, backup, and retention status', async () => {
  const state = root('tacit-operations-'), end = beginDataLifecycle(state), store = new Store(join(state, 'orchestrator.sqlite'))
  const installed = migrateTacitSchema(store, state), backupName = 'orchestrator.before-tacit-v1-to-v2.2026-11-07.sqlite'
  mkdirSync(join(state, 'backups')); writeFileSync(join(state, 'backups', backupName), '')
  const migration = { ...installed, from: 1, backup: join(state, 'backups', backupName) }
  const machine = testMachine({ stateDir: state, stateDirSource: 'host-default',
    model: { ...testMachine().model, credentialRef: 'ROTATING_KEY' } })
  let checks = 0
  const view = await operationsView({ store, machine } as Runtime,
    { provider: 'deepseek', model: 'deepseek-chat', apiBase: 'https://api.deepseek.com', protocol: 'chat', supportsImages: false,
      timeoutMs: 45_000 }, 'ROTATING_KEY', async () => { checks++; return true }, machine.access, migration)
  expect(checks).toBe(1)
  expect(view).toMatchObject({
    model: { timeoutMs: 45_000, credential: { reference: 'ROTATING_KEY', state: 'configured' } },
    access: { effectiveRoles: ['viewer', 'operator', 'approver', 'admin'], assurance: 'authenticated_local_operator' },
    data: { source: 'host-default', ownership: 'valid', active: true, schemas: { domain: { current: 2, expected: 2 },
      skills: { current: 7, expected: 7 } }, migration: { from: 1, to: 2, backupCreated: true, backupFile: backupName },
      backups: { count: 1, latest: backupName }, retention: 'disable-and-uninstall-retain', purgeRequiresInactive: true },
  })
  expect(JSON.stringify(view)).not.toContain('secret')
  const unavailable = await operationsView({ store, machine } as Runtime,
    { provider: 'deepseek', model: 'deepseek-chat', apiBase: 'https://api.deepseek.com', protocol: 'chat', supportsImages: false,
      timeoutMs: 45_000 }, 'ROTATING_KEY', () => { throw new Error('provider leaked-secret diagnostic') }, machine.access, migration)
  expect(unavailable.model.credential.state).toBe('unavailable')
  expect(JSON.stringify(unavailable)).not.toContain('leaked-secret')
  expect((await operationsView({ store, machine } as Runtime, { ...view.model, timeoutMs: 45_000 }, 'ROTATING_KEY', () => false, machine.access, migration))
    .model.credential.state).toBe('missing')
  store.close(); end()
})

describe('versioned schema lifecycle', () => {
  test('fresh install records independent domain and skill versions', () => {
    const state = root('tacit-schema-fresh-'), store = new Store(join(state, 'orchestrator.sqlite'))
    expect(migrateTacitSchema(store, state)).toMatchObject({ from: 0, to: TACIT_SCHEMA_VERSION })
    expect(store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='schema'").get()!.value).toBe(String(TACIT_SCHEMA_VERSION))
    expect(store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='skills_schema'").get()!.value).toBe(String(TACIT_SKILLS_SCHEMA_VERSION))
    store.close()
  })
  test('v1 upgrade makes a pre-change backup, adds scope transactionally, and survives restart', () => {
    const state = root('tacit-schema-upgrade-'), path = join(state, 'orchestrator.sqlite'), store = new Store(path)
    store.db.exec("CREATE TABLE tacit_domain_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO tacit_domain_meta VALUES('schema','1'); INSERT INTO tacit_domain_meta VALUES('skills_schema','3'); CREATE TABLE tacit_task_intent(event_id TEXT PRIMARY KEY,role TEXT,input_snapshot TEXT); INSERT INTO tacit_task_intent VALUES('e','candidate','snap')")
    const result = migrateTacitSchema(store, state)
    expect(result.from).toBe(1); expect(result.backup).toContain('before-tacit-v1-to-v2')
    expect(readdirSync(join(state, 'backups')).some(name => name.includes('before-tacit-v1-to-v2'))).toBe(true)
    expect(store.db.prepare("SELECT scope FROM tacit_task_intent WHERE event_id='e'").get()!.scope).toBe('{}')
    store.close()
    const reopened = new Store(path); expect(migrateTacitSchema(reopened, state)).toEqual({ from: 2, to: 2 }); reopened.close()
  })
  test('recognizes an iteration-1 database without metadata and backs it up before upgrade', () => {
    const state = root('tacit-schema-legacy-'), store = new Store(join(state, 'orchestrator.sqlite'))
    store.db.exec("CREATE TABLE tacit_task_intent(event_id TEXT PRIMARY KEY,role TEXT,input_snapshot TEXT)")
    const result = migrateTacitSchema(store, state)
    expect(result.from).toBe(1)
    expect(result.backup).toContain('before-tacit-v1-to-v2')
    expect(store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='schema'").get()!.value).toBe('2')
    store.close()
  })
  test('refuses downgrade and rolls back a failed migration while retaining its backup', () => {
    const newer = root('tacit-schema-newer-'), future = new Store(join(newer, 'orchestrator.sqlite'))
    future.db.exec("CREATE TABLE tacit_domain_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO tacit_domain_meta VALUES('schema','99')")
    expect(() => migrateTacitSchema(future, newer)).toThrow(/Unsupported.*downgrade is refused/); future.close()

    const state = root('tacit-schema-rollback-'), store = new Store(join(state, 'orchestrator.sqlite'))
    store.db.exec("CREATE TABLE tacit_domain_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO tacit_domain_meta VALUES('schema','1'); INSERT INTO tacit_domain_meta VALUES('skills_schema','3'); CREATE TABLE tacit_task_intent(event_id TEXT PRIMARY KEY,role TEXT,input_snapshot TEXT); CREATE TRIGGER reject_schema BEFORE UPDATE ON tacit_domain_meta WHEN old.key='schema' BEGIN SELECT RAISE(ABORT,'injected migration failure'); END")
    expect(() => migrateTacitSchema(store, state)).toThrow('injected migration failure')
    expect(store.db.prepare("SELECT value FROM tacit_domain_meta WHERE key='schema'").get()!.value).toBe('1')
    expect(store.db.prepare("SELECT 1 FROM pragma_table_info('tacit_task_intent') WHERE name='scope'").get()).toBeUndefined()
    expect(readdirSync(join(state, 'backups'))).toHaveLength(1); store.close()
  })
})

test('ownership sentinel never makes an arbitrary non-empty directory purgeable and safely adopts recognized legacy data', () => {
  const unsafe = root('tacit-data-unsafe-')
  writeFileSync(join(unsafe, 'do-not-delete.txt'), 'unrelated')
  expect(() => beginDataLifecycle(unsafe)).toThrow(/non-empty.*ownership sentinel/)
  expect(existsSync(join(unsafe, '.deeptacit-data.json'))).toBe(false)
  expect(() => purgeData(unsafe, unsafe)).toThrow(/sentinel/)

  const legacy = root('tacit-data-legacy-'), store = new Store(join(legacy, 'orchestrator.sqlite'))
  migrateTacitSchema(store, legacy); store.close()
  const end = beginDataLifecycle(legacy)
  expect(dataStatus(legacy).active).toBe(true)
  end()
})

test('disable-style cleanup retains data; export works; purge requires inactivity and exact confirmation', () => {
  const base = root('tacit-data-lifecycle-'), state = join(base, 'state'), target = join(base, 'export.sqlite')
  mkdirSync(state)
  const end = beginDataLifecycle(state), store = new Store(join(state, 'orchestrator.sqlite'))
  migrateTacitSchema(store, state); store.close()
  expect(dataStatus(state)).toMatchObject({ retainedByDefault: true, active: true })
  expect(() => purgeData(state, state)).toThrow(/active/)
  expect(exportData(state, target)).toBe(target)
  end()
  expect(dataStatus(state)).toMatchObject({ retainedByDefault: true, active: false })
  expect(() => purgeData(state, state + '-wrong')).toThrow(/confirmation/)
  purgeData(state, state)
  expect(() => dataStatus(state)).not.toThrow()
})
