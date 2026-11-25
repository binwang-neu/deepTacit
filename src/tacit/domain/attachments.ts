/** Bounded local attachment discovery. A filename is a lead, never proof of identity. */
import { readdirSync, readFileSync, lstatSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, relative, sep, basename, extname, join, isAbsolute } from 'node:path'
import { bytesHash, parseMaterial } from '../ingest/index.ts'
import type { Material } from '../execution/types.ts'
import type { DomainRepository } from './repository.ts'
import { domainDigest } from './repository.ts'
import type { DomainToolContext } from './contracts.ts'

const referenceKey = (value: string) => normalized(value).replace(/[\\/]/g, '')
const normalized = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s_\-—()《》·]/g, '')
export function attachmentCandidates(root: string, name: string, referenceSearch = false) {
  const approved = realpathSync(root), candidates: { candidateId: string; name: string; relativePath: string; hash: string; bytes: number; modifiedAt: string; match: string; identity: 'unverified' }[] = []
  if (referenceSearch ? referenceKey(name).length < 4 : !/\.(?:docx?|xlsx?|pdf|zip|txt|csv|tsv|md|json|html?|pptx?|png|jpe?g)$/i.test(name)) return candidates
  const extension = extname(name).toLowerCase(), stem = normalized(basename(name, extname(name)))
  let count = 0
  const visit = (directory: string) => {
    const rel = relative(approved, realpathSync(directory))
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('Search outside approved directory')
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (candidates.length >= 30) return
      if (entry.name.startsWith('.') || ['node_modules', 'evaluator'].includes(entry.name)) continue
      if (++count > 2000) throw new Error('Attachment search exceeds the approved 2000-entry bound')
      if (entry.isSymbolicLink()) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) { visit(path); continue }
      if (!entry.isFile() || (referenceSearch ? !/\.(?:docx?|xlsx?|pdf|txt|csv|tsv|md|json|html?|pptx?)$/i.test(entry.name) : extname(entry.name).toLowerCase() !== extension)) continue
      const actual = normalized(basename(entry.name, extname(entry.name)))
      const exact = normalized(entry.name) === normalized(name)
      if (referenceSearch ? !referenceKey(entry.name).includes(referenceKey(name)) : !exact && !(stem.length >= 8 && (actual.includes(stem) || stem.includes(actual)) && actual.length >= 8)) continue
      const info = lstatSync(path); if (info.size > 40_000_000) continue
      const hash = bytesHash(readFileSync(path)), relativePath = relative(approved, path)
      candidates.push({ candidateId: domainDigest([approved, relativePath, hash]), name: entry.name, relativePath, hash, bytes: info.size,
        modifiedAt: info.mtime.toISOString(), match: referenceSearch ? 'source_reference_in_filename_only' : exact ? 'filename_equal_only' : 'filename_variant_only', identity: 'unverified' })
      if (candidates.length >= 30) return
    }
  }
  visit(approved)
  return candidates
}
export async function acquireAttachment(repository: DomainRepository, binding: DomainToolContext, root: string, blobs: string,
  parent: Material, reference: Material['attachments'][number], candidateId: string, signal: AbortSignal, referenceSearch = false, admit?: () => void) {
  admit?.()
  repository.context(binding.sessionId, 'attachment-acquire', 'read')
  if (!repository.sourceAllowed(binding.mandateId, parent.id, new Set(), binding.sourceIds)) throw new Error('Attachment parent is outside authorization')
  const candidate = attachmentCandidates(root, reference.name, referenceSearch).find(item => item.candidateId === candidateId)
  if (!candidate) throw new Error('Attachment candidate is missing, changed, or outside the approved directory')
  const path = realpathSync(resolve(root, candidate.relativePath)), approved = realpathSync(root), rel = relative(approved, path)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !lstatSync(path).isFile()) throw new Error('Attachment outside approved directory')
  const bytes = readFileSync(path)
  if (bytes.length > 40_000_000 || bytesHash(bytes) !== candidate.hash) throw new Error('Attachment candidate changed; locate again')
  mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const kind = extname(path).slice(1).toLowerCase(), blob = join(blobs, candidate.hash + '.' + kind)
  if (!exists(blob)) writeFileSync(blob, bytes, { flag: 'wx', mode: 0o600 })
  if (bytesHash(readFileSync(blob)) !== candidate.hash) throw new Error('Attachment immutable snapshot mismatch')
  const source: Material = { id: 'material-' + candidate.hash + '-' + kind, hash: candidate.hash, kind, title: candidate.name, paths: [path],
    importedAt: new Date().toISOString(), parents: [{ sourceId: parent.id, locator: reference.locator }], blob, coverage: 'unreadable', regions: [],
    warnings: ['按文件名定位的原件候选：已取得字节，身份与版本仍需结合内容/时间/来源核验。'], links: [], attachments: [], images: [], derived: true }
  const parsed = await parseMaterial(source, blobs, signal)
  signal.throwIfAborted()
  admit?.()
  repository.context(binding.sessionId, 'attachment-acquire', 'read')
  if (!repository.sourceAllowed(binding.mandateId, parent.id, new Set(), binding.sourceIds)) throw new Error('Attachment parent authorization changed')
  return repository.toolWrite(binding.caseId, 'attachment:' + domainDigest([parent.hash, reference.locator, candidateId]), { sourceId: parent.id, candidateId }, () => {
    const materials = [parsed.source, ...parsed.assets].map(item => ({ ...item, derived: true }))
    const saved = materials.map(item => {
      const old = repository.latest(binding.caseId, item.id), value = old?.value as Material | undefined
      const parents = [...new Map([...(value?.parents ?? []), ...item.parents].map(parent => [domainDigest(parent), parent])).values()]
      return repository.write({ key: 'attachment-material:' + domainDigest([item.id, parents, old?.revision ?? 0]), caseId: binding.caseId,
        objectId: item.id, kind: 'material', expectedRevision: old?.revision ?? 0, inputSnapshot: item.hash, actor: binding.sessionId, origin: 'agent',
        value: { ...(value ?? item), parents, derived: value?.derived ?? true } })
    })
    return saved[0]!
  })
}
function exists(path: string) { try { return lstatSync(path).isFile() } catch { return false } }
