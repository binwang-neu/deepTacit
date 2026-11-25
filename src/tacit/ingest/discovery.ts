/** Deterministic link discovery. Extracting a candidate never authorizes remote access. */
import { safeText } from '../data-policy.ts'
import type { Material, Region } from '../execution/types.ts'

export const PARSER_VERSION = 4
type Link = Material['links'][number]
const collaboration = /(^|\.)(?:feishu\.cn|larksuite\.com|kdocs\.cn|wps\.cn)$/i
const boundary = /[\s<>"'`\p{Script=Han}，。；：！？、（）【】「」『』《》]/u

function trimEnd(value: string): string {
  value = value.replace(/[.,;!?:]+$/g, '')
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    while (value.endsWith(close!) && value.split(close!).length > value.split(open!).length) value = value.slice(0, -1)
  }
  return value
}
function textCandidates(text: string): string[] {
  const result: string[] = []
  // A nested URL immediately following '=' is a parameter value, not a second material.
  for (const span of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const raw = span[0], starts = [0]
    for (const match of raw.matchAll(/https?:\/\//gi)) if (match.index && raw[match.index - 1] !== '=') starts.push(match.index)
    for (const [index, start] of starts.entries()) {
      const piece = raw.slice(start, starts[index + 1]), end = piece.search(boundary)
      if (/redacted|已遮蔽/.test(piece)) { result.push(piece); continue }
      const value = trimEnd(end < 0 ? piece : piece.slice(0, end))
      // Chat mentions often follow resource tokens without whitespace.
      let candidate = value
      try {
        const url = new URL(value)
        if (collaboration.test(url.hostname) && !url.username && !url.password && !url.hash
          && /^\/(?:wiki|docx|sheets?|board|whiteboard)\/[A-Za-z0-9_-]+/.test(url.pathname)
          && !/[?&][^=]+=https?:/i.test(value)) candidate = value.replace(/(@[^/?#]*)$/, '')
      } catch { /* Invalid candidates are reported by discoverLinks. */ }
      result.push(candidate)
    }
  }
  return result
}
export function discoverLinks(regions: Pick<Region, 'text' | 'locator'>[], explicit: Link[] = []): { links: Link[]; warnings: string[] } {
  const links = new Map<string, Link>(), warnings = new Set<string>()
  const add = (raw: string, metadata: Omit<Link, 'url'>) => {
    try {
      const value = new URL(raw)
      if (!['https:', 'http:'].includes(value.protocol)) return
      // Preserve the original spelling for provenance and cache identity. Secrets stay masked.
      const url = safeText(raw), key = metadata.locator + '\0' + url
      if (!links.has(key)) links.set(key, { ...metadata, url })
      if (url !== raw || /redacted|已遮蔽/.test(url)) warnings.add('敏感链接已遮蔽，不能自动访问。')
    } catch { warnings.add('发现无法解析的链接候选，需回到原文核对。') }
  }
  for (const item of explicit) {
    // Structured hyperlinks preserve Unicode paths/parameters on general sites. Known collaboration
    // exports sometimes auto-link the following Chinese prose; apply the same chat boundaries there.
    let known = false
    try { known = collaboration.test(new URL(item.url).hostname) } catch { /* reported by add */ }
    const candidates = known ? textCandidates(item.url) : [item.url.trim()]
    if (candidates.length !== 1 || candidates[0] !== item.url) warnings.add('已拆分相邻链接或移除聊天尾随文字；地址边界仍可回原文核对。')
    for (const url of candidates) add(url, { locator: item.locator, relationshipId: item.relationshipId })
  }
  for (const region of regions) for (const url of textCandidates(region.text)) add(url, { locator: region.locator })
  return { links: [...links.values()], warnings: [...warnings] }
}
