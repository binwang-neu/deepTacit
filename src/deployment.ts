/** Plugin configuration and startup verification for repository access and agent CLI identities. */
import { LIMITS } from './limits.ts'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import type { Volatile } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { defaultStateDir } from './plugin-identity.ts'
import { runAsWorker, sameDirectory, withoutDirectory, workerBin } from './infra/environment.ts'
import type { OperatorRole } from './tacit/domain/access.ts'
import { SetupError } from './setup.ts'
import { managedFeishuCli, readFeishuCredential } from './infra/feishu-credentials.ts'
import { MODEL_TIMEOUT_SECONDS, modelTimeoutSeconds } from './tacit/model-timeout.ts'

const reason = (error: unknown): string => error instanceof Error ? error.message : String(error)
const absolute = (description: string) => s.string().pattern(/^\//).description(`${description} Absolute path.`)
/** Plugin configuration. Secret values never belong here: `modelCredentialRef` names a Harness credential. */
export const Config = s.object({
  stateDir: absolute('Optional development override for plugin data. Empty uses retained DeepTacit data in place, otherwise $DSH_HOME/plugins/deeptacit. Ambiguous new and legacy data is refused. Disable and uninstall never delete it.'),
  inputRoot: absolute('Approved read-only business material directory.').default(resolve('业务数据')),
  modelProvider: s.union(['deepseek', 'xai', 'compatible', 'trustedtunnel'] as const).default('deepseek').description('Configured model provider.'),
  modelCredentialRef: s.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/).default('DEEPSEEK_API_KEY').description('Harness credential reference; never an API key value.'),
  model: s.string().pattern(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/).default('deepseek-chat').description('Provider model id.'),
  modelApiBase: s.string().default('https://api.deepseek.com').description('HTTPS provider base URL; loopback HTTP is allowed for isolated tests.'),
  modelProtocol: s.union(['chat', 'responses'] as const).default('chat').description('Provider wire protocol.'),
  modelSupportsImages: s.boolean().default(false).description('Whether the configured model accepts image input.'),
  modelSupportsVideo: s.boolean().default(false).description('Accept videos as bounded timestamped image samples; audio and unsampled intervals remain gaps.'),
  modelContextWindow: s.number().min(1).max(10000000).step(1).description('Configured combined input/output context capacity in tokens.'),
  modelMaxOutputTokens: s.number().min(1).max(1000000).step(1).description('Maximum output tokens for one request; case budget remains separate.'),
  modelReasoningEffort: s.union(['low', 'medium', 'high'] as const).description('Responses reasoning effort.'),
  modelTimeoutSeconds: s.union([s.const(0), s.number().min(MODEL_TIMEOUT_SECONDS.min).max(MODEL_TIMEOUT_SECONDS.max).step(1)]).default(MODEL_TIMEOUT_SECONDS.default)
    .description('Total deadline of one model request in seconds; 0 disables it (default). Positive values include preparation and streaming; applies to the next operation, never changes an in-flight call.').volatile(),
  operatorPrincipalId: s.string().pattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/).default('local-profile-operator')
    .description('Stable id for this profile\'s one authenticated Harness operator; not a personal or enterprise identity.'),
  operatorPrincipalLabel: s.string().min(1).max(200).default('Harness 本地操作员').description('Server-owned display label written to authenticated signatures.'),
  operatorRoles: s.array(s.union(['viewer', 'operator', 'approver', 'admin'] as const)).default(['admin'])
    .description('Roles granted to the one authenticated local-profile operator.'),
  promptMaxChars: s.number().min(LIMITS.promptMaxChars.min).max(LIMITS.promptMaxChars.max).step(1).default(100000)
    .description('Largest saved prompt configuration, in characters.').volatile(),
  admissionContextMaxPages: s.number().min(LIMITS.admissionContextMaxPages.min).max(LIMITS.admissionContextMaxPages.max).step(1).default(10)
    .description('Pages of thread context one assessment may read.').volatile(),
  admissionContextTimeoutMs: s.number().min(LIMITS.admissionContextTimeoutMs.min).max(LIMITS.admissionContextTimeoutMs.max).step(1)
    .default(15000).description('Time limit of one context read during an assessment, in milliseconds.').volatile(),
})
export type DeploymentConfig = ReturnType<typeof Config>
export interface Machine {
  stateDir: string
  stateDirSource: 'host-default' | 'override'
  inputRoot?: string
  model: { provider: 'deepseek' | 'xai' | 'compatible' | 'trustedtunnel'; credentialRef: string; model: string; apiBase: string; protocol: 'chat' | 'responses'; supportsImages: boolean; supportsVideo?: boolean; contextWindow?: number; maxOutputTokens?: number; reasoningEffort?: 'low' | 'medium' | 'high'; readonly timeoutMs?: number }
  access: { principalId: string; principalLabel: string; roles: readonly OperatorRole[] }
  promptMaxChars: Volatile<number>
  admissionContextMaxPages: Volatile<number>
  admissionContextTimeoutMs: Volatile<number>
}
const MOVED: Record<string, string> = {
  repository: 'on the GitHub Source', branchPrefix: 'in the prepare command of the Execution settings', github: 'on the GitHub Source',
  feishu: 'on the Feishu Source', author: 'prompt text', repositoryPath: 'in the prepare command of the Execution settings',
  worktreeRoot: 'the ticket directory of the Execution settings', blockedCommands: 'in the Execution settings',
}

/** Read machine settings and reject unknown configuration keys (naming where deprecated keys moved). */
export function machineOf(config: DeploymentConfig): Machine {
  const unknown = Object.keys(config).filter(key => !(key in (Config.dict ?? {})))
  if (unknown.length) throw new Error(`deeptacit configuration has keys it does not use: ${unknown.map(key => MOVED[key] ? `${key} (now ${MOVED[key]})` : key).join(', ')}; docs/006-deployment.md lists the keys`)
  const { stateDir, inputRoot, modelProvider, modelCredentialRef, model, modelApiBase, modelProtocol, modelSupportsImages, modelSupportsVideo, modelContextWindow, modelMaxOutputTokens, modelReasoningEffort, modelTimeoutSeconds: timeoutSeconds,
    operatorPrincipalId, operatorPrincipalLabel, operatorRoles, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs } = config
  const requestTimeoutMs = () => modelTimeoutSeconds(timeoutSeconds?.get()) * 1000
  if (modelSupportsVideo && !modelSupportsImages) throw new Error('Video frame input requires image support')
  if (modelContextWindow && modelMaxOutputTokens && modelMaxOutputTokens >= modelContextWindow) throw new Error('Model output must be smaller than context window')
  if (modelProvider === 'trustedtunnel' && modelProtocol !== 'responses') throw new Error('trustedtunnel requires Responses')
  requestTimeoutMs() // Refuse invalid startup values before exposing the dynamic reader.
  return { stateDir: stateDir || defaultStateDir(), stateDirSource: stateDir ? 'override' : 'host-default', inputRoot,
    model: { provider: modelProvider, credentialRef: modelCredentialRef, model, apiBase: modelApiBase, protocol: modelProtocol,
      supportsImages: modelSupportsImages, ...(modelSupportsVideo ? { supportsVideo: true } : {}),
      ...(modelContextWindow !== undefined ? { contextWindow: modelContextWindow } : {}),
      ...(modelMaxOutputTokens !== undefined ? { maxOutputTokens: modelMaxOutputTokens } : {}),
      ...(modelReasoningEffort !== undefined ? { reasoningEffort: modelReasoningEffort } : {}), get timeoutMs() { return requestTimeoutMs() } },
    access: { principalId: operatorPrincipalId, principalLabel: operatorPrincipalLabel, roles: operatorRoles },
    promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs }
}

export const GithubAccountsSchema = z.object({
  repository: z.string().trim().regex(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)?$/, 'owner/name').default(''),
  cli: z.string().trim().default(''),
})
export const FeishuBotSchema = z.object({ cli: z.string().trim().default(''), credentialRef: z.string().regex(/^[a-f0-9]{24}$/).optional() })
/** Source configuration keys that affect deployment setup and trigger a restart when changed. */
export const SETUP_FIELDS: Readonly<Record<string, readonly string[]>> = { github: Object.keys(GithubAccountsSchema.shape), feishu: Object.keys(FeishuBotSchema.shape) }

export interface Deployment extends Machine {
  repository?: string
  github?: { cli: string; login: string; noreply: string }
  feishu?: FeishuBot
}
/** Legacy connector capability: local investigation hosts have no GitHub identity. */
export type RepositoryDeployment = Deployment & { repository: string; github: NonNullable<Deployment['github']> }
export function requireRepository<T extends Pick<Deployment, 'repository' | 'github'>>(deployment: T): T & { repository: string; github: NonNullable<Deployment['github']> } {
  if (!deployment.repository || !deployment.github) throw new Error('GitHub connector is not configured in this DeepTacit host')
  return deployment as T & { repository: string; github: NonNullable<Deployment['github']> }
}
export interface FeishuBot { cli: string; appId: string; brand: 'feishu' | 'lark'; botId: string; name: string }

/** Resolve a command name or absolute path to an executable file, ignoring the worker shim directory. */
export function executable(name: string, path: string, exclude?: string): string {
  if (name.includes('/') && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`)
  const candidates = isAbsolute(name) ? [name] : path.split(delimiter).filter(dir => isAbsolute(dir) && !(exclude && sameDirectory(dir, exclude))).map(dir => join(dir, name))
  for (const candidate of candidates) {
    try { if (statSync(candidate).isFile()) { accessSync(candidate, constants.X_OK); return candidate } }
    catch { /* Not an executable file here; try the next PATH directory. */ }
  }
  throw new Error(`${name} is not an executable file${isAbsolute(name) ? '' : ' on PATH'}`)
}

export type Probe = (argv: string[]) => Promise<string>
/** Run startup checks through DSH's worker subprocess service with worker shims removed from PATH so a `gh` wrapper script reaches the real binary. */
export function workerProbe(subprocess: SubprocessRuntime, stateDir: string, cwd: string, signal: AbortSignal): Probe {
  const path = withoutDirectory(process.env.PATH ?? '', workerBin(stateDir))
  return argv => runAsWorker(subprocess, ['env', `PATH=${path}`, ...argv], cwd, AbortSignal.any([signal, AbortSignal.timeout(60_000)]))
}

const GithubUser = z.object({ login: z.string().regex(/^[A-Za-z0-9-]+$/), id: z.number().int().positive() })
const RepositoryAccess = z.object({ name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/), push: z.boolean().nullable() })
function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return undefined /* Non-JSON output; the caller surfaces the setup failure. */ }
  const result = schema.safeParse(value)
  return result.success ? result.data : undefined
}
/** Verify the agent's GitHub CLI identity and push access to the configured repository. */
export async function resolveDeployment(machine: Machine, github: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<RepositoryDeployment> {
  const { stateDir } = machine
  const accounts = GithubAccountsSchema.parse(github ?? {})
  const remote = accounts.repository
  if (!remote) throw new SetupError('repositoryUnset')
  if (!accounts.cli) throw new SetupError('agentCliUnset')
  let cli: string
  try { cli = executable(accounts.cli, path, workerBin(stateDir)) } catch (error) { throw new SetupError('agentCliMissing', { output: reason(error) }) }
  const text = await probe([cli, 'api', 'user']).catch((error: unknown) => { throw new SetupError('agentCliSignedOut', { output: reason(error) }) })
  const agent = parsed(GithubUser, text)
  if (!agent) throw new SetupError('agentCliNoAccount')
  // Use the canonical repository name returned by GitHub so renamed repositories match incoming notifications.
  const access = parsed(RepositoryAccess, await probe([cli, 'api', `repos/${remote}`, '--jq', '{name: .full_name, push: .permissions.push}']).catch((error: unknown) => {
    throw new SetupError('repositoryUnreadable', { account: agent.login, repository: remote, output: reason(error) })
  }))
  if (!access) throw new SetupError('repositoryUnreported', { repository: remote })
  const repository = access.name
  if (access.push !== true) throw new SetupError('repositoryReadOnly', { account: agent.login, repository })
  return { ...machine, repository, github: { cli, login: agent.login, noreply: `${agent.id}+${agent.login}@users.noreply.github.com` } }
}

const AuthStatus = z.object({ appId: z.string().regex(/^cli_[A-Za-z0-9]+$/), brand: z.enum(['feishu', 'lark']).default('feishu'), identities: z.object({ bot: z.object({ status: z.string() }) }) })
const BotInfo = z.object({ bot: z.object({ open_id: z.string().regex(/^ou_[A-Za-z0-9]+$/), app_name: z.string().default('') }) })
/**
 * Verify that the configured Feishu CLI is authenticated as a bot and restricted to strict mode `bot`.
 * Workers invoke this CLI as `lark-cli`, so a CLI that also permits a user identity would let workers act as that user.
 */
export async function resolveFeishuBot(machine: Machine, feishu: unknown, probe: Probe, path = process.env.PATH ?? ''): Promise<FeishuBot | undefined> {
  const { cli: name, credentialRef } = FeishuBotSchema.parse(feishu ?? {})
  if (!name) return undefined
  const fail = (error: unknown): never => { throw error instanceof SetupError ? error : new SetupError('feishuCliFailed', { output: reason(error) }) }
  let cli = ''
  try { cli = executable(name, path, workerBin(machine.stateDir)) } catch (error) { fail(error) }
  const run = (...args: string[]): Promise<string> => probe(['env', 'LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1', 'LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1', cli, ...args]).catch(fail)
  // External CLI credentials disable auth/config management; the host runner enforces bot identity.
  const app = credentialRef ? readFeishuCredential(machine.stateDir, credentialRef) : undefined
  if (credentialRef && cli !== managedFeishuCli(machine.stateDir, credentialRef)) return fail(new Error('Managed Feishu CLI mismatch'))
  const text = app ? '' : await run('auth', 'status')
  const status = app ? { appId: app.id, brand: 'feishu' as const, identities: { bot: { status: 'ready' } } } : parsed(AuthStatus, text.slice(text.indexOf('{')))
  if (!status) return fail(new SetupError('feishuNoApp'))
  if (status.identities.bot.status !== 'ready') fail(new SetupError('feishuBotNotReady', { app: status.appId, status: status.identities.bot.status }))
  const mode = app ? 'bot' : /strict-mode:\s*(\w+)/.exec(await run('config', 'strict-mode'))?.[1]
  if (mode !== 'bot') fail(new SetupError('feishuUserIdentity', { mode: mode ?? 'unknown' }))
  // `--format json` unwraps only `data`, whereas this endpoint returns the payload under `bot`.
  const info = parsed(BotInfo, (await run('api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'ndjson')).split('\n')[0] ?? '')
  if (!info) return fail(new SetupError('feishuNoBot'))
  return { cli, appId: status.appId, brand: status.brand, botId: info.bot.open_id, name: info.bot.app_name }
}
