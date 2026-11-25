/** Host-only official CLI bridge. No scheduler, model invocation or persistent token store. */
import { readFileSync, lstatSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { credentialDirectory, readFeishuCredential } from './feishu-credentials.ts'
import { applicationToken } from '../tacit/execution/links.ts'
import type { LinkNetwork } from '../tacit/execution/link-network.ts'

/** The official CLI places bus.sock inside its profile. macOS Unix socket paths are limited to 104 bytes. */
export function feishuRuntimeProfile(state: string, ref: string, appId: string, base = process.platform === 'win32' ? tmpdir() : '/tmp') {
  credentialDirectory(state, ref) // Validate the opaque credential reference before using it.
  const root = join(base, 'dt-fs-' + (process.getuid?.() ?? 'user'))
  const profile = join(root, createHash('sha256').update(resolve(state) + '\0' + ref).digest('hex').slice(0, 20))
  if (process.platform !== 'win32' && Buffer.byteLength(join(profile, 'events', appId, 'bus.sock')) >= 104)
    throw new Error('Feishu event runtime socket path is too long')
  for (const directory of [root, profile]) {
    try { mkdirSync(directory, { mode: 0o700 }) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    const info = lstatSync(directory)
    if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077 || process.getuid && info.uid !== process.getuid())
      throw new Error('Private Feishu event runtime directory required')
  }
  return profile
}
export async function managedFeishuEnvironment(state: string, ref: string, signal: AbortSignal, network?: LinkNetwork) {
  const app = readFeishuCredential(state, ref), directory = credentialDirectory(state, ref)
  const path = join(directory, 'network.json'), info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || info.mode & 0o077 || info.size > 4096) throw new Error('Private network configuration required')
  const options = JSON.parse(readFileSync(path, 'utf8'))
  const token = await applicationToken('open.feishu.cn', { profile: '', app, proxy: options.proxy, ...network }, signal)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('LARKSUITE_CLI_')) delete env[key]
  Object.assign(env, { LARKSUITE_CLI_APP_ID: app.id, LARKSUITE_CLI_APP_SECRET: app.secret, LARKSUITE_CLI_TENANT_ACCESS_TOKEN: token,
    LARKSUITE_CLI_STRICT_MODE: 'bot', LARKSUITE_CLI_DEFAULT_AS: 'bot', LARKSUITE_CLI_BRAND: 'feishu', LARKSUITE_CLI_CONFIG_DIR: feishuRuntimeProfile(state, ref, app.id),
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' })
  if (options.proxy !== undefined) {
    const proxy = typeof options.proxy === 'string' ? options.proxy : ''
    env.LARKSUITE_CLI_PROXY_ENABLE = proxy ? 'true' : 'false'
    env.LARKSUITE_CLI_PROXY_ADDRESS = proxy
    for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) env[key] = proxy
    env.NO_PROXY = ''; env.no_proxy = ''
  }
  return env // Only to the spawned CLI, never to a model, HTTP response, log, snapshot or export.
}
export async function runManagedFeishuCli(state: string, ref: string, args: string[]) {
  const stopped = new AbortController()
  let child: ReturnType<typeof spawn> | undefined
  const stop = () => { stopped.abort(); child?.kill('SIGTERM') }
  process.once('SIGTERM', stop); process.once('SIGINT', stop); process.once('SIGHUP', stop)
  try {
    const env = await managedFeishuEnvironment(state, ref, AbortSignal.any([stopped.signal, AbortSignal.timeout(45000)]))
    stopped.signal.throwIfAborted()
    const file = join(credentialDirectory(state, ref), 'installation.json'), info = lstatSync(file)
    if (!info.isFile() || info.isSymbolicLink() || info.mode & 0o077 || info.size > 8192) throw new Error('Private installation configuration required')
    const { executable } = JSON.parse(readFileSync(file, 'utf8'))
    child = spawn(executable, args, { env, stdio: 'inherit' })
    return await new Promise<number>((resolve, reject) => { child!.once('error', reject); child!.once('exit', code => resolve(code ?? 1)) })
  } finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); process.removeListener('SIGHUP', stop) }
}
