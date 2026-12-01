import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { checkSync, lockSync } from 'proper-lockfile'

const options = { realpath: false, stale: 30_000 }
const lockTarget = (state: string) => realpathSync(state) + '.supervisor'

/** Hold across child exits and backoff. The runtime separately locks the database directory. */
export const lockSupervisor = (state: string) => lockSync(lockTarget(state), options)

export function supervisorLocked(state: string): boolean {
  let target: string
  try { target = lockTarget(state) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  return checkSync(target, options)
}

/** Supervisors started before the lifetime lock was introduced only publish a private status file. */
export function legacySupervisorRunning(directory: string): boolean {
  try {
    const file = join(directory, 'supervisor.json'), stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 4096 || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) return false
    const { status, supervisorPid, at } = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof status !== 'string' || !Number.isSafeInteger(supervisorPid) || supervisorPid < 2) return false
    if (!['running', 'recovering', 'recovering_slow', 'waiting_for_state_lock', 'unresponsive'].includes(status)
      && !status.startsWith('restart_deferred_')) return false
    const age = Date.now() - Date.parse(at)
    if (!(age >= 0 && age < 6 * 60_000)) return false
    process.kill(supervisorPid, 0)
    return true
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}
