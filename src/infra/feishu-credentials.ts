/** Host-only application credentials. Settings retain an opaque reference, never a secret. */
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { packagePath } from './paths.ts'
import { join, resolve } from 'node:path'

export interface FeishuCredential { id: string; secret: string }
export function validateFeishuCredential(value: unknown): FeishuCredential {
  const app = value as FeishuCredential | undefined
  if (!app || !/^cli_[A-Za-z0-9]{4,180}$/.test(app.id) || typeof app.secret !== 'string' || !/^[^\s\x00-\x1f]{8,2048}$/.test(app.secret))
    throw new Error('请填写有效的 App ID 和 App Secret')
  return { id: app.id, secret: app.secret }
}
export function credentialDirectory(state: string, ref: string) {
  if (!/^[a-f0-9]{24}$/.test(ref)) throw new Error('飞书凭据引用无效')
  return join(resolve(state), 'credentials', 'feishu', ref)
}
function privateDirectory(path: string, create = false) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077) throw new Error('飞书凭据目录需要私有权限（0700）')
}
function checkParents(state: string, ref: string, create = false) {
  for (const path of [join(resolve(state), 'credentials'), join(resolve(state), 'credentials', 'feishu'), credentialDirectory(state, ref)]) privateDirectory(path, create)
}
export function readFeishuCredential(state: string, ref: string): FeishuCredential {
  checkParents(state, ref)
  const path = join(credentialDirectory(state, ref), 'application.json'), stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || stat.mode & 0o077) throw new Error('飞书凭据文件需要私有权限（0600）')
  return validateFeishuCredential(JSON.parse(readFileSync(path, 'utf8')))
}
export const managedFeishuCli = (state: string, ref: string) => join(credentialDirectory(state, ref), 'bot')
export function readFeishuNetwork(state: string, ref: string) {
  checkParents(state, ref)
  const path = join(credentialDirectory(state, ref), 'network.json'), info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink() || info.mode & 0o077 || info.size > 4096) throw new Error('Private network configuration required')
  const text = readFileSync(path, 'utf8'), value = JSON.parse(text) as { proxy?: string | false }
  return { proxy: value.proxy, digest: createHash('sha256').update(text).digest('hex') }
}
/** Explicit product repair; only a verified route to the same official application is saved. */
export function saveFeishuDirectRoute(state: string, ref: string, expectedDigest: string) {
  const previous = readFeishuNetwork(state, ref)
  if (previous.digest !== expectedDigest) throw new Error('连接网络配置已变化，请重试检查')
  const directory = credentialDirectory(state, ref), path = join(directory, 'network.json')
  const backup = join(directory, 'network-' + previous.digest + '.json')
  if (!existsSync(backup)) writeFileSync(backup, readFileSync(path), { mode: 0o600, flag: 'wx' })
  const temporary = join(directory, 'network-' + randomBytes(12).toString('hex') + '.tmp')
  writeFileSync(temporary, JSON.stringify({ proxy: false }), { mode: 0o600, flag: 'wx' })
  renameSync(temporary, path)
}
/** CLI external credentials avoid modifying the user's CLI profile or shared keychain. */
export function writeFeishuCredential(state: string, app: FeishuCredential, executable: string, host: { proxy?: string | false; entry?: string } = {}) {
  validateFeishuCredential(app)
  const ref = randomBytes(12).toString('hex'); checkParents(state, ref, true)
  const directory = credentialDirectory(state, ref)
  writeFileSync(join(directory, 'application.json'), JSON.stringify(app), { mode: 0o600, flag: 'wx' })
  writeFileSync(join(directory, 'installation.json'), JSON.stringify({ executable: resolve(executable) }), { mode: 0o600, flag: 'wx' })
  writeFileSync(join(directory, 'network.json'), JSON.stringify({ proxy: host.proxy }), { mode: 0o600, flag: 'wx' })
  // The compiled helper obtains a short-lived token through our pinned official transport.
  // Its argv contains only paths and an opaque reference; never a credential or token.
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  writeFileSync(managedFeishuCli(state, ref), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(host.entry ?? packagePath('lib', 'feishu-cli.js')) + ' ' + quote(resolve(state)) + ' ' + quote(ref) + ' "$@"\n', { mode: 0o700, flag: 'wx' })
  return ref
}
