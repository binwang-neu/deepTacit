/** Extract a static public document without loading scripts, subresources or a browser profile. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { isIP } from 'node:net'
import { safeText } from '../data-policy.ts'
import { LinkFailure, publicGet, type LinkNetwork } from './link-network.ts'
import type { LinkResult } from './links.ts'

export function publicDocumentUrl(url: URL): boolean {
  const host = url.hostname
  if (/(^|\.)(?:feishu\.cn|larksuite\.com|kdocs\.cn|wps\.cn)$/.test(host)) return false
  if (!host.includes('.') || isIP(host) || !/^[a-z\d.-]+$/i.test(host) || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) return false
  let path: string
  try { path = decodeURIComponent(url.pathname) } catch { return false }
  if (/^(?:admin|api|mail|accounts?|passport|login|auth|vc|meet)\./i.test(host)
    || /(?:^|\/)(?:admin|private|api|oauth|login|logout|account|meeting|checkout|settings|unsubscribe|action)(?:\/|$)/i.test(path)
    || [...url.searchParams.keys()].some(key => /token|secret|passw|signature|redirect|callback|action|session|auth|api.?key/i.test(key))) return false
  if (host === 'mp.weixin.qq.com') return /^\/s(?:\/[-\w]+)?\/?$/.test(path)
  if (host === 'github.com') return /^\/[\w.-]+\/[\w.-]+(?:\/(?:blob|tree)\/.+)?\/?$/.test(path)
  if (host === 'arxiv.org') return /^\/abs\/[\w./-]+$/.test(path)
  return /\.(?:s?html?|jspx|txt|md)\/?$/i.test(path) || /\/(?:articles?|news(?:[-_]detail[s]?)?|blog|docs|posts?|publications?|research|archives|products|document|patent|poster|webinars|coo|job|leaderboard|bid-info|a)\//i.test(path)
    || /^\/(?:[a-z][a-z0-9-]{1,63}\/?)?$/.test(path)
}

function extractHtml(html: string): string {
  type Node = DefaultTreeAdapterTypes.Node
  const skipped = new Set(['head', 'script', 'style', 'template', 'nav', 'footer', 'form', 'noscript', 'svg', 'iframe', 'button'])
  const blocks = new Set(['p', 'section', 'div', 'li', 'tr', 'article', 'br', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'h4'])
  const parts: string[][] = [[], [], [], []]
  function visit(node: Node, priority: number, depth: number) {
    if (depth > 256) throw new LinkFailure('parse', 'document_nesting_limit')
    if ('value' in node) { parts[priority]!.push(node.value); return }
    if (!('childNodes' in node)) return
    const tag = 'tagName' in node ? node.tagName : ''
    if (skipped.has(tag)) return
    if ('attrs' in node) {
      if (node.attrs.some(attr => attr.name === 'hidden' || attr.name === 'aria-hidden' && attr.value === 'true')) return
      const identity = node.attrs.find(attr => attr.name === 'id')?.value
      if (tag === 'main') priority = Math.max(priority, 1)
      if (tag === 'article') priority = Math.max(priority, 2)
      if (identity === 'js_content') priority = 3
    }
    if (blocks.has(tag)) parts[priority]!.push('\n')
    for (const child of node.childNodes) visit(child, priority, depth + 1)
    if (blocks.has(tag)) parts[priority]!.push('\n')
  }
  visit(parse(html), 0, 0)
  return parts.reverse().map(part => part.join('').trim()).find(Boolean) ?? ''
}

export async function readPublicDocument(url: URL, options: LinkNetwork, signal: AbortSignal): Promise<LinkResult> {
  const response = await publicGet(url.href, signal, options, next => {
    if (next.hostname === 'mp.weixin.qq.com' && next.pathname === '/mp/wappoc_appmsgcaptcha')
      throw new LinkFailure('authorization', 'document_verification_required', false, 'authorization')
    return publicDocumentUrl(next) && safeText(next.href) === next.href && !/redacted|已遮蔽/i.test(decodeURI(next.href)) &&
      next.hostname.replace(/^www\./, '') === url.hostname.replace(/^www\./, '')
  },
    { Accept: 'text/html, text/plain;q=0.9', 'Accept-Encoding': 'identity', 'User-Agent': 'DeepTacit/1.0 (public document reader)' })
  const mime = response.headers.get('content-type') ?? ''
  if (!response.ok || !/^(?:text\/(?:html|plain|markdown)|application\/xhtml\+xml)\b/i.test(mime)) {
    await response.body?.cancel()
    if ([401, 403].includes(response.status)) throw new LinkFailure('authorization', 'document_access_denied', false, 'authorization')
    if (!response.ok) throw new LinkFailure('connect', 'document_http_' + response.status, response.status === 429 || response.status >= 500)
    throw new LinkFailure('parse', 'unsupported_document_type')
  }
  const reader = response.body?.getReader(), chunks: Uint8Array[] = []
  if (!reader) throw new LinkFailure('parse', 'empty_document')
  let size = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 3_000_000) { await reader.cancel(); throw new LinkFailure('parse', 'document_size_limit') }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = Buffer.concat(chunks)
  const charset = /charset=["']?([\w-]+)/i.exec(mime)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 4096).toString('latin1'))?.[1] ?? 'utf-8'
  const raw = new TextDecoder(charset).decode(bytes)
  const text = /html/i.test(mime) ? extractHtml(raw) : raw
  const lines = text.split(/\r?\n/).map(line => safeText(line.replace(/\s+/g, ' ').trim())).filter(Boolean)
  if (!lines.length || lines.join(' ').length < 48) throw new LinkFailure('parse', 'document_body_unavailable')
  if (/环境异常|完成验证后即可继续访问|访问过于频繁|verify you are human|checking your browser|enable javascript and cookies|access denied|sign in to continue/i.test(lines.slice(0, 6).join(' ').slice(0, 600)))
    throw new LinkFailure('authorization', 'document_verification_required', false, 'authorization')
  const regions = lines.slice(0, 2000).map((text, i) => ({ id: 'P' + (i + 1), locator: 'public-text:' + (i + 1), text: text.slice(0, 32000) }))
  return { method: 'public-document', coverage: 'partial', regions, warnings: ['已保存公开页面可提取的正文；论文摘要、项目说明和网页摘录仅覆盖该页面。'] }
}
