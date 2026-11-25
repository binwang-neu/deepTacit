/** Public Bilibili import. No browser credentials, private URLs or arbitrary downloader commands. */
import { lookup, Resolver } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { publicAddress } from '../execution/links.ts'

export function bilibiliVideo(raw: string) {
  let url: URL
  try { url = new URL(raw.trim()) } catch { throw new Error('请提供有效的B站公开视频链接或本机资料文件夹。') }
  if (url.protocol !== 'https:' || !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)
    || url.username || url.password || url.port) throw new Error('请提供 https://www.bilibili.com/video/BV… 格式的公开视频链接。')
  const bvid = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(url.pathname)?.[1]
  const page = Number(url.searchParams.get('p') ?? 1)
  if (!bvid || !Number.isSafeInteger(page) || page < 1 || page > 1000 || url.searchParams.getAll('p').length > 1)
    throw new Error('B站视频编号或分P参数无效。')
  return { bvid, page, url: `https://www.bilibili.com/video/${bvid}` + (page === 1 ? '' : `?p=${page}`) }
}
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
export interface MediaNetwork {
  transport?: typeof fetch
  addresses?: (host: string) => Promise<string[]>
}
/** A local TUN may synthesize 198.18/15 addresses. Resolve those via public DNS,
 * then pin the validated address to the TLS connection; never whitelist fake/private IPs. */
async function mediaAddresses(host: string) {
  const system = await lookup(host, { all: true })
  if (system.length && system.every(item => /^(198\.(18|19)\.|::ffff:0:c6(12|13):)/i.test(item.address))) {
    const resolver = new Resolver({ timeout: 5000, tries: 2 })
    resolver.setServers(['1.1.1.1', '8.8.8.8'])
    return resolver.resolve4(host)
  }
  return system.map(item => item.address)
}
function pinnedFetch(url: URL, addresses: string[], signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { method: 'GET', signal,
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.bilibili.com/' },
      lookup: (_host, options, callback) => {
        const address = addresses[0]!, family = address.includes(':') ? 6 : 4
        if (options.all) callback(null, [{ address, family }]); else callback(null, address, family)
      } }, response => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(response.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value)
      resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status: response.statusCode, headers }))
    })
    request.on('error', reject); request.end()
  })
}
/** Every redirect is checked; signed CDN query strings never become model inputs. */
export async function mediaFetch(raw: string, signal: AbortSignal, limit: number, network: MediaNetwork = {}): Promise<Buffer> {
  let url = new URL(raw)
  for (let redirects = 0; redirects <= 3; redirects++) {
    const host = url.hostname
    if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443'
      || !(host === 'api.bilibili.com' || /(^|\.)bilivideo\.(com|cn)$/.test(host))) throw new Error('视频来源不在允许的公开B站接口及媒体域名范围。')
    const addresses = await (network.addresses?.(host) ?? mediaAddresses(host))
    if (!addresses.length || addresses.some(ip => !publicAddress(ip))) throw new Error('视频来源解析到了非公网地址。')
    signal.throwIfAborted()
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)])
    const response = network.transport
      ? await network.transport(url, { redirect: 'manual', signal: requestSignal, headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.bilibili.com/' } })
      : await pinnedFetch(url, addresses, requestSignal)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location'); await response.body?.cancel()
      if (!location || redirects === 3) throw new Error('视频来源重定向过多或缺少地址。')
      url = new URL(location, url); continue
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`B站视频读取失败（HTTP ${response.status}）。登录、地区或风控限制需要另行处理，未绕过访问限制。`) }
    if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('视频材料超过本次允许大小。') }
    if (!response.body) throw new Error('视频来源返回空内容。')
    const reader = response.body.getReader(), parts: Uint8Array[] = []; let size = 0
    const abort = () => { void reader.cancel().catch(() => {}) }
    requestSignal.addEventListener('abort', abort, { once: true })
    try {
      requestSignal.throwIfAborted()
      for (;;) {
        const next = await reader.read(); requestSignal.throwIfAborted(); if (next.done) break
        size += next.value.byteLength
        if (size > limit) { await reader.cancel(); throw new Error('视频材料超过本次允许大小。') }
        parts.push(next.value)
      }
    } catch (error) {
      // Abort may precede listener registration (e.g. while awaiting headers).
      // Release the body in that window as well as after a failed read.
      await reader.cancel().catch(() => {})
      throw error
    } finally { requestSignal.removeEventListener('abort', abort); reader.releaseLock() }
    return Buffer.concat(parts)
  }
  throw new Error('视频重定向失败。')
}
interface MediaImportResult { directory: string; bvid: string; page: number; url: string; reused: boolean }
// Acquisition deduplication only; no task state, timer or scheduler. A cancelled owner makes all
// coalesced preparations fail without a domain commit; their original commands remain retryable.
const acquisitions = new Map<string, Promise<MediaImportResult>>()
export async function importBilibiliVideo(raw: string, stateDir: string, signal: AbortSignal, network: MediaNetwork = {}): Promise<MediaImportResult> {
  signal.throwIfAborted()
  const key = JSON.stringify([stateDir, bilibiliVideo(raw).url])
  const pending = acquisitions.get(key) ?? acquireBilibiliVideo(raw, stateDir, signal, network)
  acquisitions.set(key, pending)
  try { const result = await pending; signal.throwIfAborted(); return result }
  finally { if (acquisitions.get(key) === pending) acquisitions.delete(key) }
}
async function acquireBilibiliVideo(raw: string, stateDir: string, signal: AbortSignal, network: MediaNetwork): Promise<MediaImportResult> {
  const video = bilibiliVideo(raw), directory = join(stateDir, 'media-imports', sha(video.url)), receiptPath = join(directory, '.receipt.json')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (existsSync(receiptPath)) {
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { url: string; files: { name: string; hash: string }[] }
    if (receipt.url !== video.url || !receipt.files.length || receipt.files.some(file => !/^[^/\\\0]+$/.test(file.name) || ['.', '..'].includes(file.name)
      || !existsSync(join(directory, file.name)) || sha(readFileSync(join(directory, file.name))) !== file.hash)) throw new Error('视频缓存摘要不一致，请保留原记录并检查缓存。')
    return { directory, ...video, reused: true }
  }
  const json = async (url: string) => {
    const result = JSON.parse((await mediaFetch(url, signal, 2_000_000, network)).toString('utf8'))
    if (result.code !== 0 || !result.data) throw new Error(`B站未返回可用公开视频（代码 ${Number(result.code)}）；未取得视频，不会开始模型分析。`)
    return result.data
  }
  const info = await json('https://api.bilibili.com/x/web-interface/view?bvid=' + video.bvid)
  const part = info.pages?.find((item: { page: number }) => item.page === video.page)
  if (!part || !Number.isSafeInteger(part.cid) || part.cid < 1 || !Number.isFinite(part.duration) || part.duration <= 0 || part.duration > 1800)
    throw new Error('未找到该分P，或视频超过首版30分钟导入范围。')
  const play = await json(`https://api.bilibili.com/x/player/playurl?bvid=${video.bvid}&cid=${part.cid}&qn=80&fnval=1`)
  if (!Array.isArray(play.durl) || !play.durl.length || play.durl.length > 10) throw new Error('公开播放接口未提供可导入媒体；不会以网页读取冒充视频分析。')
  const files: { name: string; hash: string }[] = []; let total = 0
  try {
    for (const [index, segment] of play.durl.entries()) {
      signal.throwIfAborted()
      const bytes = await mediaFetch(segment.url, signal, 40_000_000, network)
      if ((total += bytes.length) > 200_000_000) throw new Error('视频总大小超过200MB。')
      if (bytes.length < 12 || bytes.subarray(4, 8).toString() !== 'ftyp') throw new Error('公开接口返回的内容不是可用MP4；未将错误页面当作视频。')
      const name = `video-${index + 1}.mp4`
      writeFileSync(join(directory, name + '.part'), bytes, { mode: 0o600 }); renameSync(join(directory, name + '.part'), join(directory, name))
      files.push({ name, hash: sha(bytes) })
    }
    const metadata = { schema: 'deeptacit.media-import.v1', sourceUrl: video.url, bvid: video.bvid, page: video.page, cid: part.cid,
      title: String(info.title).slice(0, 300), durationSeconds: part.duration, dimensions: part.dimension, publicQuality: play.quality,
      parts: files, importedAt: new Date().toISOString(), limitations: ['公开流可能低于原始分辨率；获取文件不代表已分析。',
        ...(files.length > 1 ? ['多段媒体分别保留原时间轴；不得默认为单一连续时间轴。'] : [])] }
    const text = JSON.stringify(metadata, null, 2)
    writeFileSync(join(directory, '来源与版本.txt'), text, { mode: 0o600 }); files.push({ name: '来源与版本.txt', hash: sha(text) })
    writeFileSync(receiptPath + '.part', JSON.stringify({ url: video.url, files, at: metadata.importedAt }), { mode: 0o600 }); renameSync(receiptPath + '.part', receiptPath)
    return { directory, ...video, reused: false }
  } catch (error) {
    // Incomplete imports have no success receipt. Retry never reuses partial bytes as an original.
    for (const file of files) rmSync(join(directory, file.name), { force: true })
    for (let i = 1; i <= 10; i++) rmSync(join(directory, `video-${i}.mp4.part`), { force: true })
    rmSync(receiptPath + '.part', { force: true })
    throw error
  }
}
