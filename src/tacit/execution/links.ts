/** Read-only, origin-limited remote acquisition. No Codex browser/tool dependency. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readPublicDocument, publicDocumentUrl } from './public-article.ts'
import { chromium } from 'playwright-core'
import { bytesHash, redact } from '../ingest/index.ts'
import type { Material, Coverage, Region } from './types.ts'
import { discoverLinks } from '../ingest/discovery.ts'
import { publicAddress, publicAddresses, publicGet, feishuAuthPost, LinkFailure, type LinkNetwork, type LinkStage } from './link-network.ts'
export { publicAddress } from './link-network.ts'

const allowedHost = (host: string) => /(^|\.)feishu\.cn$|(^|\.)larksuite\.com$|(^|\.)kdocs\.cn$|(^|\.)wps\.cn$/.test(host)
export function linkUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new LinkFailure('policy', 'invalid_url') }
  if (url.protocol === 'http:' && !url.port && publicDocumentUrl(url) && !allowedHost(url.hostname)) url.protocol = 'https:'
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443'
    || (!allowedHost(url.hostname) && !publicDocumentUrl(url)) || raw !== redact(raw) || /redacted|已遮蔽/.test(raw))
    throw new LinkFailure('policy', 'source_not_allowed')
  if (/^(?:applink|vc|accounts|passport)\./.test(url.hostname)) throw new LinkFailure('policy', 'non_document_entry')
  url.hash = ''
  return url
}
export async function validateLink(raw: string): Promise<URL> {
  const url = linkUrl(raw)
  if (!allowedHost(url.hostname)) throw new LinkFailure('policy', 'interactive_login_origin_not_allowed')
  await publicAddresses(url.hostname)
  return url
}
export interface LinkOptions extends LinkNetwork { token?: string; app?: { id: string; secret: string }; browser?: boolean; profile: string; executablePath?: string }
export interface LinkDiagnostic { stage: LinkStage; category: string; retryable: boolean; requiresChange: 'none' | 'authorization' | 'configuration'; impact: string }
export function linkDiagnostic(error: unknown): LinkDiagnostic {
  const failure = error instanceof LinkFailure ? error : new LinkFailure('parse', 'content_parse_failed')
  return { stage: failure.stage, category: failure.category, retryable: failure.retryable, requiresChange: failure.requiresChange,
    impact: '此读取路径未提供可用正文；其他路径是否成功以整体coverage与核读记录为准。该失败本身不能作为业务支持或反证，仅限制依赖缺失内容的判断。' }
}
export interface LinkResult {
  coverage: Coverage; method: string; regions: Region[]; warnings: string[]; diagnostics?: LinkDiagnostic[];
  images?: { bytes: Buffer; kind: string; title: string }[]
}
export async function boundedText(response: Response, signal: AbortSignal, limit = 8_000_000): Promise<string> {
  if (!response.body) throw new Error('empty response')
  const reader = response.body.getReader(), parts: Uint8Array[] = []
  let size = 0
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    while (true) {
      const item = await reader.read(); signal.throwIfAborted()
      if (item.done) break
      size += item.value.length
      if (size > limit) { await reader.cancel(); throw new Error('response limit') }
      parts.push(item.value)
    }
    return Buffer.concat(parts).toString('utf8')
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock() }
}
/** Missing authorization is a material gap, not a successful read. */
class AccessRequired extends LinkFailure { constructor(category = 'authorization_required') { super('authorization', category, false, 'authorization') } }
// Ephemeral server-only credentials. Neither tokens nor auth response bodies enter material snapshots.
const appTokens = new Map<string, { token: string; expires: number }>()
/** Server-only authentication; never return this value from a domain tool. */
export async function applicationToken(host: 'open.feishu.cn' | 'open.larksuite.com', options: LinkOptions, signal: AbortSignal) {
  if (options.token) return options.token
  if (!options.app) throw new AccessRequired('official_credential_not_configured')
  const key = bytesHash(JSON.stringify([host, options.app.id, options.app.secret]))
  const cached = appTokens.get(key)
  if (cached && cached.expires > Date.now() + 60000) return cached.token
  const response = await feishuAuthPost(host, JSON.stringify({ app_id: options.app.id, app_secret: options.app.secret }), signal, options)
  if (!response.ok) { await response.body?.cancel(); throw new AccessRequired('official_application_auth_http_' + response.status) }
  let data: Record<string, any>
  try { data = JSON.parse(await boundedText(response, signal, 16000)) } catch { throw new LinkFailure('parse', 'official_auth_response_invalid') }
  if (data.code !== 0 || typeof data.tenant_access_token !== 'string' || data.tenant_access_token.length > 4096 || /\s/.test(data.tenant_access_token)
    || !Number.isFinite(data.expire) || data.expire <= 60) throw new AccessRequired('official_application_auth_rejected')
  if (appTokens.size >= 20) appTokens.delete(appTokens.keys().next().value!)
  appTokens.set(key, { token: data.tenant_access_token, expires: Date.now() + Math.min(data.expire, 7200) * 1000 })
  return data.tenant_access_token as string
}
async function feishu(url: URL, options: LinkOptions, signal: AbortSignal): Promise<LinkResult> {
  const apiHost = url.hostname.endsWith('larksuite.com') ? 'open.larksuite.com' : 'open.feishu.cn'
  const accessToken = await applicationToken(apiHost, options, signal)
  const api = async (path: string): Promise<Record<string, any>> => {
    signal.throwIfAborted()
    const response = await publicGet('https://' + apiHost + '/open-apis/' + path, signal, options, target => target.hostname === apiHost, { Authorization: 'Bearer ' + accessToken })
    if ([401, 403].includes(response.status)) { await response.body?.cancel(); throw new AccessRequired() }
    if (!response.ok) { await response.body?.cancel(); throw new LinkFailure('connect', response.status === 429 ? 'provider_rate_limited' : 'official_http_failure', response.status >= 500 || response.status === 429) }
    const value = JSON.parse(await boundedText(response, signal))
    if (value.code !== 0) throw new AccessRequired(value.code === 99991672 ? 'application_scope_missing' : 'document_permission_or_identity_rejected')
    return value.data ?? {}
  }
  const parts = url.pathname.split('/').filter(Boolean)
  let kind = parts[0], token = parts[1]
  if (!token || !/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new Error('unknown material URL')
  if (kind === 'wiki') {
    const resolved = await api('wiki/v2/spaces/get_node?token=' + encodeURIComponent(token))
    kind = resolved.node?.obj_type; token = resolved.node?.obj_token
    if (!token || !/^[A-Za-z0-9_-]{1,200}$/.test(token)) throw new Error('invalid document token')
  }
  const regions: Region[] = [], warnings: string[] = []
  let coverage: Coverage = 'complete'
  if (kind === 'docx') {
    let pageToken = ''
    for (let page = 0; page < 20; page++) {
      const data = await api('docx/v1/documents/' + token + '/blocks?page_size=500' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : ''))
      for (const block of data.items ?? []) {
        const strings: string[] = []
        const visit = (v: any) => {
          if (!v || typeof v !== 'object') return
          if (v.text_run?.content) strings.push(v.text_run.content)
          for (const [key, value] of Object.entries(v)) if (key !== 'text_run') {
            if (Array.isArray(value)) value.forEach(visit)
            else if (value && typeof value === 'object') visit(value)
          }
        }
        visit(block)
        if (strings.length) regions.push({ id: String(block.block_id), locator: 'block:' + block.block_id, text: redact(strings.join('')) })
        if ([27, 31, 43].includes(block.block_type)) { coverage = 'partial'; warnings.push('文档含图片、表格或白板：需关联材料补读。') }
      }
      if (!data.has_more) break
      pageToken = data.page_token
      if (page === 19 || !pageToken) { coverage = 'partial'; warnings.push('超过文档分页上限或分页标识缺失。'); break }
    }
  } else if (kind === 'sheets' || kind === 'sheet') {
    const sheets = await api('sheets/v3/spreadsheets/' + token + '/sheets/query')
    for (const sheet of (sheets.sheets ?? []).slice(0, 30)) {
      const id = sheet.sheet_id, title = sheet.title ?? id
      if (!/^[A-Za-z0-9_-]+$/.test(id)) continue
      const range = id + '!A1:CV1000'
      const values = await api('sheets/v2/spreadsheets/' + token + '/values/' + encodeURIComponent(range))
      for (const [row, cells] of (values.valueRange?.values ?? []).entries()) {
        for (const [column, value] of cells.entries()) {
          if (value === null || value === '') continue
          let index = column + 1, col = ''
          while (index) { col = String.fromCharCode(65 + (index - 1) % 26) + col; index = Math.floor((index - 1) / 26) }
          const locator = title + '!' + col + (row + 1)
          regions.push({ id: locator, locator, text: redact(typeof value === 'string' ? value : JSON.stringify(value)) })
        }
      }
      if (!sheet.grid_properties || sheet.grid_properties.row_count > 1000 || sheet.grid_properties.column_count > 100) coverage = 'partial'
    }
    warnings.push('表格每页最多读取A1:CV1000；图形、批注和公式含义未自动核验。'); coverage = 'partial'
  } else if (kind === 'board' || kind === 'whiteboard') {
    let pageToken = ''
    for (let page = 0; page < 20; page++) {
      const data = await api('board/v1/whiteboards/' + token + '/nodes?page_size=500' + (pageToken ? '&page_token=' + encodeURIComponent(pageToken) : ''))
      for (const node of data.nodes ?? data.items ?? []) {
        const locator = 'node:' + (node.id ?? node.node_id ?? regions.length)
        regions.push({ id: locator, locator, text: redact(JSON.stringify(node)) })
      }
      if (!data.has_more) break
      pageToken = data.page_token
      if (!pageToken || page === 19) break
    }
    coverage = 'partial'; warnings.push('白板节点结构已读取；视觉连线、图像与版本关系仍需核读。')
  } else throw new LinkFailure('parse', 'unsupported_document_type')
  if (!regions.length) { coverage = 'unreadable'; warnings.push('接口未返回可读正文。') }
  for (const region of regions) for (const secret of [accessToken, options.app?.id, options.app?.secret].filter(Boolean) as string[])
    region.text = region.text.split(secret).join('[敏感信息已遮蔽]')
  return { coverage, regions, warnings, method: 'feishu-official-read-api' }
}
export function browserExecutable(configured?: string): string | undefined {
  return configured ?? process.env.TACIT_CHROME ?? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'
  ].find(existsSync)
}
/** A visible editor shell is not document content, even when navigation returned 200. */
export function browserContentState(url: string, text: string): 'authorization' | 'shell' | 'content' {
  const target = new URL(url)
  if (/^(?:accounts?|passport|login)\./i.test(target.hostname) || /\/(?:passport|login|singlesso)(?:\/|$)/i.test(target.pathname)
    || text.length < 1200 && /扫码登录|请先登录|请登录|登录后查看|无权访问|无访问权限|权限不足|申请权限|访问受限|登录即代表|手机号登录/.test(text)) return 'authorization'
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  if (!lines.length || lines.every(line => /^(?:菜单|筛选|Sheet\d*|A1|加载中[.…]*|Loading[.…]*|登录|注册|分享|文件|编辑|查看|帮助)$/.test(line))) return 'shell'
  return 'content'
}
async function browserRead(url: URL, options: LinkOptions, signal: AbortSignal): Promise<LinkResult> {
  mkdirSync(options.profile, { recursive: true, mode: 0o700 })
  const context = await chromium.launchPersistentContext(options.profile, {
    headless: true, executablePath: browserExecutable(options.executablePath),
    serviceWorkers: 'block', acceptDownloads: false, viewport: { width: 1440, height: 1000 }
  })
  const close = () => { void context.close().catch(() => {}) }
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    // The browser never connects to DNS-synthesized/private destinations itself.
    // Every document/resource response is fetched through the checked, pinned transport.
    const resourceFailures: LinkDiagnostic[] = []
    await context.route('**/*', async route => {
      try {
        if (route.request().method() !== 'GET') throw new LinkFailure('policy', 'browser_write_disabled')
        const allowed = (target: URL) => allowedHost(target.hostname) || /(^|\.)(?:feishucdn\.com|feishu\.net|kdocs\.net|wpscdn\.cn|wpscdn\.com)$/.test(target.hostname)
        const requestHeaders = await route.request().allHeaders()
        const headers: Record<string, string> = { 'User-Agent': requestHeaders['user-agent'] ?? 'Mozilla/5.0' }
        for (const key of ['accept', 'accept-language', 'cookie', 'referer']) if (requestHeaders[key]) headers[key] = requestHeaders[key]!
        // Request uncompressed bytes to preserve exact bounded body handling.
        const response = await publicGet(route.request().url(), signal, { ...options, redirects: 'manual' }, allowed, headers)
        const body = Buffer.from(await boundedTextBytes(response, signal, 12_000_000))
        const responseHeaders = Object.fromEntries(response.headers)
        delete responseHeaders['content-length']; delete responseHeaders['transfer-encoding']
        await route.fulfill({ status: response.status, headers: responseHeaders, body })
      } catch (error) {
        const diagnostic = linkDiagnostic(error)
        if (resourceFailures.length < 20 && !resourceFailures.some(item => item.stage === diagnostic.stage && item.category === diagnostic.category)) resourceFailures.push(diagnostic)
        await route.abort().catch(() => {})
      }
    })
    const page = await context.newPage()
    let navigationStatus = 0
    try { navigationStatus = (await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 }))?.status() ?? 0 }
    catch (error) { if (resourceFailures.length) throw new LinkFailure(resourceFailures[0]!.stage, resourceFailures[0]!.category, resourceFailures[0]!.retryable, resourceFailures[0]!.requiresChange); throw new LinkFailure('browser', 'browser_navigation_failed', true, 'configuration') }
    if ([401, 403].includes(navigationStatus)) throw new AccessRequired('browser_http_permission_required')
    if (navigationStatus >= 400) throw new LinkFailure('connect', navigationStatus === 429 ? 'provider_rate_limited' : 'document_http_failure', navigationStatus === 429 || navigationStatus >= 500)
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
    await page.locator('body').waitFor({ timeout: 10000 })
    const text = redact(await page.locator('body').innerText({ timeout: 10000 }))
    const state = browserContentState(page.url(), text)
    if (state === 'authorization') return { coverage: 'permission_required', regions: [], method: 'isolated-browser', warnings: ['页面需要用户在独立读取会话中登录或授权。'], diagnostics: [linkDiagnostic(new AccessRequired('browser_login_or_permission_required'))] }
    if (state === 'shell') return { coverage: 'unreadable', regions: [], method: 'isolated-browser-shell', warnings: ['仅取得空白/加载界面，未取得业务正文。不能把界面控件或HTTP成功当作正文核读。'],
      diagnostics: [linkDiagnostic(new LinkFailure('parse', 'browser_document_body_unavailable', false, 'configuration')), ...resourceFailures] }
    if (/加载失败|网络异常|页面不存在|文档不存在|404 Not Found|Access Denied/.test(text)) throw new LinkFailure('parse', 'document_unavailable')
    const regions = text.split('\n').filter(Boolean).slice(0, 5000).map((text, n) => ({ id: 'DOM-' + (n + 1), locator: 'visible-dom-line:' + (n + 1), text }))
    const screenshot = await page.screenshot({ fullPage: false, timeout: 10000 })
    return { coverage: regions.length ? 'partial' : 'unreadable', regions, method: 'isolated-browser-visible-snapshot',
      warnings: ['仅当前可见DOM与首屏截图；画布、虚拟滚动、折叠和延迟内容未保证覆盖。', ...resourceFailures.length ? ['部分页面资源被拒绝或未取得，详见诊断；不能声称完整正文。'] : []], diagnostics: resourceFailures,
      images: [{ bytes: screenshot, kind: 'png', title: '远端页面首屏截图（局部）' }] }
  } finally { signal.removeEventListener('abort', close); await context.close() }
}
export async function readLink(raw: string, options: LinkOptions, signal: AbortSignal): Promise<LinkResult> {
  const diagnostics: LinkDiagnostic[] = []
  try {
    const url = linkUrl(raw)
    if (!allowedHost(url.hostname)) return await readPublicDocument(url, options, signal)
    if (/(^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname)) {
      if (options.token || options.app) {
        try { return await feishu(url, options, signal) }
        catch (error) { signal.throwIfAborted(); diagnostics.push(linkDiagnostic(error)) }
      } else diagnostics.push(linkDiagnostic(new AccessRequired('official_credential_not_configured')))
    }
    if (options.browser) {
      const result = await browserRead(url, options, signal)
      return { ...result, diagnostics: [...diagnostics, ...result.diagnostics ?? []] }
    }
    return { coverage: 'permission_required', regions: [], method: 'not_requested', diagnostics,
      warnings: ['没有可用的官方读取身份，且未启用隔离浏览器；没有取得正文。'] }
  } catch (error) {
    signal.throwIfAborted(); diagnostics.push(linkDiagnostic(error))
    return { coverage: diagnostics.at(-1)?.stage === 'authorization' ? 'permission_required' : 'unreadable', regions: [],
      method: 'read-rejected-or-failed', diagnostics, warnings: ['没有取得可用正文；失败阶段与恢复条件见diagnostics，未声称已读。'] }
  }
}
/** Binary resources keep byte limits and abort semantics; their bytes never become tool diagnostics. */
async function boundedTextBytes(response: Response, signal: AbortSignal, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader(), parts: Uint8Array[] = []; let size = 0
  const abort = () => { void reader.cancel().catch(() => {}) }; signal.addEventListener('abort', abort, { once: true })
  try {
    for (;;) { signal.throwIfAborted(); const item = await reader.read(); if (item.done) break
      size += item.value.byteLength; if (size > limit) { await reader.cancel(); throw new LinkFailure('parse', 'resource_size_limit') }; parts.push(item.value) }
    return Buffer.concat(parts)
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock() }
}
export function remoteMaterial(url: string, result: LinkResult, blobs: string, parent: { sourceId: string; locator: string }): Material {
  const body = JSON.stringify({ url, method: result.method, regions: result.regions, coverage: result.coverage })
  const hash = bytesHash(body), blob = join(blobs, hash + '.remote.json')
  if (!existsSync(blob)) writeFileSync(blob, body, { flag: 'wx', mode: 0o600 })
  const discovered = discoverLinks(result.regions)
  return { id: 'material-' + hash + '-remote', hash, kind: 'remote', title: url, paths: [url], importedAt: new Date().toISOString(),
    parents: [parent], blob, coverage: result.coverage, regions: result.regions, warnings: [...result.warnings, ...discovered.warnings],
    links: discovered.links,
    attachments: [], images: [] }
}
