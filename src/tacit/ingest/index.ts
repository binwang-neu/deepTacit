/** Deterministic ingestion and replaceable local parser/OCR adapters. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeRegions } from '../data-policy.ts'
import type { Material, Region } from '../execution/types.ts'
import { isVideo, sampleVideo } from './video.ts'
import { discoverLinks, PARSER_VERSION } from './discovery.ts'

const helpers = fileURLToPath(new URL(existsSync(fileURLToPath(new URL('parse.py', import.meta.url))) ? '.' : './tacit-ingest/', import.meta.url))
export const bytesHash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export { safeText as redact } from '../data-policy.ts'
export async function command(file: string, args: string[], signal: AbortSignal, timeout = 90000): Promise<string> {
  signal.throwIfAborted()
  return new Promise((ok, fail) => execFile(file, args, { signal, timeout, maxBuffer: 32_000_000, encoding: 'utf8' },
    (error, stdout) => error ? fail(new Error(signal.aborted ? '调查已停止。' :
      `本地解析失败（${basename(file)}；${error.killed ? 'timeout_or_limit' : String(error.code ?? 'unknown')}）。`)) : ok(stdout)))
}
export function containedDirectory(root: string, requested: string): string {
  let approved: string, target: string
  try { approved = realpathSync(root) }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Error('允许的资料根目录不存在，请联系管理员检查资料范围配置。')
    throw error
  }
  try { target = realpathSync(resolve(requested)) }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error('找不到这个本机资料文件夹。请点击“选择本机文件夹”，或核对文件夹是否存在、路径是否完整。')
    if (code === 'EACCES' || code === 'EPERM') throw new Error('无法读取这个资料文件夹，请检查运行服务的账户是否有访问权限。')
    throw error
  }
  const rel = relative(approved, target)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('目录超出本次允许的资料范围。')
  if (!statSync(target).isDirectory()) throw new Error('这里需要资料文件夹，当前选择的是文件。请改选包含该文件的文件夹。')
  return target
}
/** Classify the submitted value before path.resolve can turn a URL into a local-looking path. */
export function materialPath(root: string, input: string): string {
  const value = input.trim(), approved = resolve(root), prefix = basename(approved)
  // Normalize the visible root prefix; this does not grant access to the target.
  const relativeValue = value.replace(/^\.\//, '')
  return !isAbsolute(value) && (relativeValue === prefix || relativeValue.startsWith(prefix + sep))
    ? resolve(dirname(approved), relativeValue) : resolve(approved, value)
}
export function materialDirectory(root: string, input: string): string {
  const value = input.trim()
  if (!value) throw new Error('请选择本机资料文件夹，或填写完整的文件夹路径。')
  if ((/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) || value.startsWith('//'))
    throw new Error('这里需要本机资料文件夹路径，当前填写的是网址或链接。请点击“选择本机文件夹”；网页链接可先保存到该文件夹中的 TXT 文档。B站等视频请另提供本地视频文件或字幕，网页链接本身不代表已读取视频和音轨。')
  return containedDirectory(root, materialPath(root, input))
}
export function inventory(directory: string, blobs: string, prior: Material[] = [], onlyFile?: string): Material[] {
  mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const result = new Map(prior.map(s => [s.id, structuredClone(s)]))
  let count = 0, bytes = 0
  const walk = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (onlyFile && entry.name !== onlyFile) continue
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      if (++count > 2000) throw new Error('资料目录超过2000项，请缩小范围。')
      if (entry.isSymbolicLink()) throw new Error('资料目录包含符号链接，请改用原件目录。')
      const full = join(path, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.isFile()) continue
      const stats = statSync(full)
      bytes += stats.size
      if (stats.size > 40_000_000 || bytes > 500_000_000) throw new Error('资料大小超过单件40MB或总计500MB限制。')
      const content = readFileSync(full), hash = bytesHash(content), suffix = extname(full).toLowerCase()
      const kind = suffix.slice(1) || 'unknown', id = 'material-' + hash + '-' + kind.replace(/[^a-z0-9]/g, '').slice(0, 10)
      const old = result.get(id)
      if (old) { if (!old.paths.includes(full)) old.paths.push(full); continue }
      const blob = join(blobs, hash + (/^\.[a-z0-9]{1,10}$/.test(suffix) ? suffix : '.bin'))
      if (!existsSync(blob)) writeFileSync(blob, content, { flag: 'wx', mode: 0o600 })
      // Existing snapshots must still match; never silently reuse a corrupted blob.
      if (bytesHash(readFileSync(blob)) !== hash) throw new Error('材料快照哈希不一致。')
      result.set(id, { id, hash, kind, title: basename(full), paths: [full], importedAt: new Date().toISOString(),
        parents: [], blob, coverage: 'unreadable', regions: [], warnings: ['尚未解析'], links: [], attachments: [], images: [] })
    }
  }
  walk(directory)
  return [...result.values()]
}
type Parsed = Pick<Material, 'coverage' | 'regions' | 'warnings' | 'links' | 'attachments' | 'images'> & {
  assets: { hash: string; blob: string; kind: string; title: string; locator?: string }[]
}
let compiler: Promise<string> | undefined
async function imageRegions(path: string, toolsDir: string, signal: AbortSignal): Promise<{ regions: Region[]; method: string }> {
  if (process.platform === 'darwin') {
    mkdirSync(toolsDir, { recursive: true, mode: 0o700 })
    const source = join(helpers, 'vision.swift'), target = join(toolsDir, 'vision-' + bytesHash(readFileSync(source)).slice(0, 16))
    compiler ??= (async () => {
      if (!existsSync(target)) await command('/usr/bin/swiftc', [source, '-o', target], signal, 120000)
      return target
    })().catch(error => { compiler = undefined; throw error })
    const binary = await compiler
    return { regions: JSON.parse(await command(binary, [path], signal)), method: 'apple-vision-ocr' }
  }
  const tsv = await command('tesseract', [path, 'stdout', '-l', 'chi_sim+eng', 'tsv'], signal)
  const words = tsv.trim().split('\n').slice(1).map(line => line.split('\t')).filter(c => c[0] === '5' && c[11]?.trim())
  const grouped = new Map<string, string[][]>()
  for (const word of words) {
    const key = word.slice(1, 6).join('-')
    const group = grouped.get(key) ?? []; group.push(word); grouped.set(key, group)
  }
  const regions = [...grouped.entries()].map(([id, group]) => ({
    id: 'OCR-' + id, locator: 'pixel-region:' + id, text: group.map(w => w[11]).join(' '),
    bbox: [Math.min(...group.map(w => Number(w[6]))), Math.min(...group.map(w => Number(w[7]))),
      Math.max(...group.map(w => Number(w[6]) + Number(w[8]))) - Math.min(...group.map(w => Number(w[6]))),
      Math.max(...group.map(w => Number(w[7]) + Number(w[9]))) - Math.min(...group.map(w => Number(w[7])))],
    confidence: Math.min(...group.map(w => Number(w[10]))) / 100
  }))
  return { regions, method: 'tesseract-ocr-pixel-bbox' }
}
export async function parseMaterial(source: Material, blobs: string, signal: AbortSignal): Promise<{ source: Material; assets: Material[]; method: string }> {
  signal.throwIfAborted()
  if (bytesHash(readFileSync(source.blob)) !== source.hash) throw new Error('材料快照哈希不一致。')
  if (isVideo(source.kind)) {
    try { return await sampleVideo(source, blobs, signal, command) }
    catch {
      signal.throwIfAborted()
      return { source: { ...source, coverage: 'unreadable', warnings: ['视频采样未完成：检查 ffmpeg/ffprobe、时长（最多4小时）与文件完整性；音轨未核读。'] }, assets: [], method: 'video-sampling-unavailable' }
    }
  }
  let parsed: Parsed, method = 'stdlib-ooxml'
  if (['png', 'jpg', 'jpeg', 'tiff', 'tif', 'bmp', 'webp', 'gif'].includes(source.kind)) {
    try {
      const result = await imageRegions(source.blob, join(blobs, 'tools'), signal); method = result.method
      parsed = { regions: result.regions, coverage: result.regions.length ? 'partial' : 'unreadable',
        warnings: ['OCR文本与区域为候选识读；未证明图形连线、批注关系和全部细小文字已覆盖。'], links: [], images: [], attachments: [], assets: [] }
    } catch (error) {
      signal.throwIfAborted()
      parsed = { regions: [], coverage: 'unreadable', warnings: ['OCR未完成：识读依赖不可用、图像无文字或超时。'], links: [], images: [], attachments: [], assets: [] }
    }
  } else parsed = JSON.parse(await command(process.env.TACIT_PYTHON ?? 'python3', [join(helpers, 'parse.py'), source.blob, blobs], signal)) as Parsed
  const discovered = discoverLinks(parsed.regions, parsed.links.filter(l => l.relationshipId))
  parsed.links = discovered.links
  parsed.warnings.push(...discovered.warnings)
  parsed.regions = safeRegions(parsed.regions)
  const masked = parsed.regions.filter(r => r.text.includes('敏感信息已遮蔽')).length
  if (masked) parsed.warnings.push('敏感信息候选已遮蔽，涉及' + masked + '个区域；原件仅保留在本地快照。')
  if (parsed.links.some(l => l.url.includes('[redacted]') || l.url.includes('已遮蔽')))
    parsed.warnings.push('敏感链接参数已遮蔽；保留链接关系，但不自动访问。')
  if (source.kind === 'zip') method = 'bounded-zip'
  else if (source.kind === 'svg') method = 'static-svg-text'
  else if (source.kind === 'html' || source.kind === 'htm') method = 'static-html-text'
  const assets: Material[] = parsed.assets.map(({ locator, ...asset }) => ({
    ...asset, id: 'material-' + asset.hash + '-' + asset.kind, paths: [], importedAt: source.importedAt,
    parents: locator ? [{ sourceId: source.id, locator }] : parsed.images.filter(i => i.hash === asset.hash).map(i => ({ sourceId: source.id, locator: i.locator })),
    coverage: 'unreadable', regions: [], warnings: ['尚未识读'], links: [], images: [], attachments: []
  }))
  const { assets: _assets, ...fields } = parsed
  return { source: { ...source, ...fields, parserVersion: PARSER_VERSION }, assets, method }
}
