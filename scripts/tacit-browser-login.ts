/** User-operated login for deepTacit's own isolated read browser. No chat-derived credentials. */
import { parseArgs } from 'node:util'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { linkBrowserProfile } from '../src/tacit/domain/link-access.ts'
import { chromium } from 'playwright-core'
import { browserExecutable, validateLink } from '../src/tacit/execution/links.ts'
const { values } = parseArgs({ options: { state: { type: 'string' }, url: { type: 'string' } } })
if (!values.state || !values.url) throw new Error('Usage: node scripts/tacit-browser-login.ts --state <same server state directory> --url <material URL>')
const url = await validateLink(values.url)
const profile = linkBrowserProfile(resolve(values.state))
mkdirSync(profile, { recursive: true, mode: 0o700 })
const context = await chromium.launchPersistentContext(profile, { executablePath: browserExecutable(), headless: false, acceptDownloads: false })
try {
  const page = context.pages()[0] ?? await context.newPage()
  await page.goto(url.href)
  process.stdout.write('请在独立浏览器中自行登录；完成后关闭该窗口。不会从聊天记录读取账号密码。\n')
  await new Promise<void>(resolve => context.once('close', () => resolve()))
} finally { await context.close(); writeFileSync(join(profile, '.auth-generation'), randomUUID(), { mode: 0o600 }) }
