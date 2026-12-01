import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('../src/tacit/deepseek.ts', () => ({ localConfig: () => { throw new Error('尚未配置模型 API Key') } }))
import { hostMain } from '../scripts/tacit-host.ts'
import { restartProtection } from '../scripts/tacit-host-health.ts'

const directories: string[] = []
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); mocks.spawn.mockReset()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-watchdog-')); directories.push(root)
  const state = join(root, 'state'), profile = join(state + '.host', 'harness', 'profiles', 'deeptacit')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { deeptacit: 'link:' + resolve('.') } }))
  const children: (EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn>; killed: boolean; pid: number | undefined; exitCode: number | null; signalCode: string | null })[] = []
  mocks.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(),
      pid: 9000 + children.length, exitCode: null as number | null, signalCode: null as string | null,
      kill: vi.fn(), killed: false })
    child.kill.mockImplementation(() => { child.exitCode = 0; child.emit('exit', 0); return true })
    children.push(child); return child
  })
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.useFakeTimers()
  return { state, children }
}

test('a busy but responsive host survives a six-second liveness response; operator stop never restarts it', async () => {
  const f = fixture(), signals: AbortSignal[] = []
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), ms)
    return controller.signal
  })
  vi.stubGlobal('fetch', vi.fn((_url, init) => new Promise((resolve, reject) => {
    signals.push(init.signal)
    init.signal.addEventListener('abort', () => reject(new Error('probe timed out')), { once: true })
    setTimeout(() => resolve(new Response('{}', { status: 503 })), 6000)
  })))
  const running = hostMain(['--state', f.state, '--watchdog'])
  f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
  await vi.advanceTimersByTimeAsync(26000)
  expect(signals).toHaveLength(2)
  expect(signals[1]!.aborted).toBe(false)
  expect(AbortSignal.timeout).toHaveBeenCalledWith(15000)
  expect(f.children[0]!.kill).not.toHaveBeenCalled()
  process.emit('SIGTERM')
  await running
  expect(f.children).toHaveLength(1)
  expect(f.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
})

test('three failed probes recover a hung host even if graceful termination returns exit code zero', async () => {
  const f = fixture()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('local probe failed')))
  const running = hostMain(['--state', f.state, '--watchdog'])
  f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
  await vi.advanceTimersByTimeAsync(20000)
  expect(f.children[0]!.kill).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(11000)
  expect(f.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
  expect(f.children).toHaveLength(2)
  process.emit('SIGTERM')
  await running
  expect(f.children).toHaveLength(2)
})

test('monitoring ignores missing startup output and a temporary failure to write supervisor status', async () => {
  const f = fixture(), status = join(f.state + '.host', 'supervisor.json')
  mkdirSync(status)
  const fetch = vi.fn(async () => new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', fetch)
  const running = hostMain(['--state', f.state, '--watchdog'])
  await vi.advanceTimersByTimeAsync(10000)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(f.children[0]!.kill).not.toHaveBeenCalled()
  rmSync(status, { recursive: true })
  await vi.advanceTimersByTimeAsync(10000)
  expect(fetch).toHaveBeenCalledTimes(2)
  process.emit('SIGTERM'); await running
})

test('a temporary child spawn failure uses the existing restart backoff', async () => {
  const f = fixture(), running = hostMain(['--state', f.state, '--watchdog'])
  const child = f.children[0]!
  child.pid = undefined
  child.emit('error', Object.assign(new Error('temporary process limit'), { code: 'EAGAIN' }))
  await vi.advanceTimersByTimeAsync(999)
  expect(f.children).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(f.children).toHaveLength(2)
  process.emit('SIGTERM'); await running
})

test('one supervisor owns the same state until shutdown, even without a diagnostic status file', async () => {
  const f = fixture(), status = join(f.state + '.host', 'supervisor.json')
  mkdirSync(status)
  const args = ['--state', f.state, '--watchdog'], running = hostMain(args)
  const duplicate = hostMain(args).catch((error: unknown) => error)
  try {
    expect(f.children).toHaveLength(1)
    expect(await duplicate).toMatchObject({ message: expect.stringContaining('监护进程') })
  } finally {
    process.emit('SIGTERM')
    await Promise.all([running, duplicate])
  }
  const reopened = hostMain(args)
  try { expect(f.children).toHaveLength(2) }
  finally { process.emit('SIGTERM'); await reopened }
})

test('repeated crashes switch to slow recovery and operator stop cancels a pending restart', async () => {
  const f = fixture(), running = hostMain(['--state', f.state, '--watchdog'])
  for (const wait of [1000, 5000, 15000, 60000]) {
    const count = f.children.length, child = f.children.at(-1)!
    child.exitCode = 1; child.emit('exit', 1)
    await vi.advanceTimersByTimeAsync(wait - 1)
    expect(f.children).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.children).toHaveLength(count + 1)
  }
  const child = f.children.at(-1)!
  child.exitCode = 1; child.emit('exit', 1)
  await vi.advanceTimersByTimeAsync(1000)
  process.emit('SIGTERM'); await running
  await vi.advanceTimersByTimeAsync(120000)
  expect(f.children).toHaveLength(5)
})

test('a responsive confirmation probe cancels a restart after three liveness timeouts', async () => {
  const f = fixture(), fetch = vi.fn().mockRejectedValue(new Error('probe timed out'))
  fetch.mockRejectedValueOnce(new Error('probe timed out')).mockRejectedValueOnce(new Error('probe timed out'))
    .mockRejectedValueOnce(new Error('probe timed out')).mockResolvedValueOnce(new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const running = hostMain(['--state', f.state, '--watchdog'])
  f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
  await vi.advanceTimersByTimeAsync(31000)
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(f.children[0]!.kill).not.toHaveBeenCalled()
  process.emit('SIGTERM')
  await running
})

function executionStore(state: string) {
  mkdirSync(state, { recursive: true })
  const db = new DatabaseSync(join(state, 'orchestrator.sqlite'))
  db.exec(`CREATE TABLE tacit_model_call (id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE ticket (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE tacit_task_binding (ticket_id TEXT, session_id TEXT);`)
  return db
}

test.each([false, true])('the forced-stop grace period protects unsettled work with operator stop = %s', async operatorStop => {
  const f = fixture(), db = executionStore(f.state)
  try {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unreachable')))
    const running = hostMain(['--state', f.state, '--watchdog'])
    const child = f.children[0]!
    child.kill.mockImplementation((signal: string) => {
      child.killed = true
      if (signal === 'SIGKILL') { child.signalCode = signal; child.emit('exit', null) }
      return true
    })
    await vi.advanceTimersByTimeAsync(30000)
    expect(child.kill.mock.calls).toEqual([['SIGTERM']])
    db.prepare('INSERT INTO tacit_model_call VALUES (?,?)').run('new-call', 'dispatched')
    if (operatorStop) process.emit('SIGTERM')
    await vi.advanceTimersByTimeAsync(5000)
    expect(child.kill.mock.calls).toEqual([['SIGTERM']])
    db.prepare('UPDATE tacit_model_call SET state=?').run('settled')
    await vi.advanceTimersByTimeAsync(6000)
    const finalSignal = child.kill.mock.lastCall?.[0]
    if (child.signalCode === null) { child.exitCode = 0; child.emit('exit', 0) }
    if (!operatorStop) process.emit('SIGTERM')
    await running
    expect(finalSignal).toBe('SIGKILL')
    expect(f.children).toHaveLength(operatorStop ? 1 : 2)
  } finally { db.close() }
})

test('work claimed while the final watchdog probe is pending prevents a restart', async () => {
  const f = fixture(), db = executionStore(f.state)
  try {
    let failConfirmation!: (error: Error) => void
    const fetch = vi.fn().mockRejectedValue(new Error('probe timed out'))
    for (let i = 0; i < 3; i++) fetch.mockRejectedValueOnce(new Error('probe timed out'))
    fetch.mockImplementationOnce(() => new Promise((_resolve, reject) => { failConfirmation = reject }))
    vi.stubGlobal('fetch', fetch)
    const running = hostMain(['--state', f.state, '--watchdog'])
    f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
    await vi.advanceTimersByTimeAsync(31000)
    db.prepare('INSERT INTO tacit_model_call VALUES (?,?)').run('new-call', 'dispatched')
    failConfirmation(new Error('confirmation timed out'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.children[0]!.kill).not.toHaveBeenCalled()
    process.emit('SIGTERM')
    await running
  } finally { db.close() }
})

test('three failed probes never kill a host with an unsettled call; recovery resumes after settlement', async () => {
  const f = fixture(), db = executionStore(f.state)
  try {
    db.prepare('INSERT INTO tacit_model_call VALUES (?,?)').run('original-call', 'dispatched')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('event loop occupied')))
    const running = hostMain(['--state', f.state, '--watchdog'])
    f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
    await vi.advanceTimersByTimeAsync(60000)
    expect(f.children[0]!.kill).not.toHaveBeenCalled()
    expect(restartProtection(f.state)).toBe('model_call_unsettled')
    db.prepare('UPDATE tacit_model_call SET state=?').run('settled')
    await vi.advanceTimersByTimeAsync(11000)
    expect(f.children[0]!.kill).toHaveBeenCalledWith('SIGTERM')
    process.emit('SIGTERM'); await running
  } finally { db.close() }
})

test('unsettled Harness tools protect the gap between paid calls; idle waiting ownership does not', () => {
  const f = fixture(), db = executionStore(f.state)
  try {
    db.prepare('INSERT INTO kv VALUES (?,?)').run('master-id', JSON.stringify('orchestrator-test'))
    db.prepare('INSERT INTO ticket VALUES (?,?)').run('test', JSON.stringify({ ended: null }))
    db.prepare('INSERT INTO tacit_task_binding VALUES (?,?)').run('test', 'worker-test')
    const directory = join(f.state + '.host', 'harness', 'storages', 'session_projcache', 'sessions')
    mkdirSync(directory, { recursive: true })
    const save = (session: string, stats: object, outline: object = {}, boundary: object = {}) => writeFileSync(join(directory, session + '.json'),
      JSON.stringify({ record: { rows: { sessionStats: { val: stats }, turnOutline: { val: outline }, turnBoundary: { val: boundary } } } }))
    save('orchestrator-test', { openStep: null, pendingCalls: {} }, { draft: '' })
    save('worker-test', { openStep: null, pendingCalls: { call: 'tool is running' } })
    expect(restartProtection(f.state)).toBe('harness_step_unsettled')
    save('worker-test', { openStep: { step: 1 }, pendingCalls: {} })
    expect(restartProtection(f.state)).toBe('harness_step_unsettled')
    save('worker-test', { openStep: null, pendingCalls: {} }, { draft: { turn: 1 } })
    expect(restartProtection(f.state)).toBe('harness_step_unsettled')
    save('worker-test', { openStep: null, pendingCalls: {} }, { draft: '' })
    expect(restartProtection(f.state)).toBe('idle')
    save('orchestrator-test', { openStep: null, pendingCalls: {} }, { draft: '' }, { openTurnStartSeq: 0 })
    expect(restartProtection(f.state)).toBe('harness_step_unsettled')
    save('orchestrator-test', { openStep: null, pendingCalls: {} }, { draft: '' }, { openTurnStartSeq: null })
    expect(restartProtection(f.state)).toBe('idle')
    db.exec('CREATE TABLE tacit_domain_meta(key TEXT PRIMARY KEY,value TEXT)')
    db.prepare('INSERT INTO tacit_domain_meta VALUES (?,?)').run('case-coordinator:dt-coordinator-test', 'case')
    save('dt-coordinator-test', { openStep: null, pendingCalls: {} }, {}, { openTurnStartSeq: 1 })
    expect(restartProtection(f.state)).toBe('harness_step_unsettled')
    save('dt-coordinator-test', { openStep: null, pendingCalls: {} }, {}, { openTurnStartSeq: null })
    expect(restartProtection(f.state)).toBe('idle')
    writeFileSync(join(directory, 'worker-test.json'), '{partial')
    expect(restartProtection(f.state)).toBe('execution_state_unreadable')
  } finally { db.close() }
})

test('failed probes with unreadable execution state defer restart and still allow operator shutdown', async () => {
  const f = fixture()
  mkdirSync(f.state, { recursive: true })
  writeFileSync(join(f.state, 'orchestrator.sqlite'), 'unreadable fixture')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unreachable')))
  const running = hostMain(['--state', f.state, '--watchdog'])
  f.children[0]!.stdout.emit('data', 'http://127.0.0.1:4322/?token=test-private-token\n')
  await vi.advanceTimersByTimeAsync(60000)
  expect(f.children[0]!.kill).not.toHaveBeenCalled()
  process.emit('SIGTERM'); await running
  expect(f.children).toHaveLength(1)
})
