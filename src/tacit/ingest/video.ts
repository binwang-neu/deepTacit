/** Local, bounded video sampling. Frames are ordinary immutable image materials, never a full-video verification. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Material } from '../execution/types.ts'

const demuxers: Record<string, string> = { mp4: 'mov', mov: 'mov', m4v: 'mov', mkv: 'matroska', webm: 'matroska', avi: 'avi' }
export const isVideo = (kind: string) => Object.hasOwn(demuxers, kind)
type Run = (file: string, args: string[], signal: AbortSignal, timeout?: number) => Promise<string>
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

export async function sampleVideo(source: Material, blobs: string, signal: AbortSignal, run: Run) {
  const demuxer = demuxers[source.kind]
  if (!demuxer) throw new Error('Unsupported video container')
  if (digest(readFileSync(source.blob)) !== source.hash) throw new Error('Video snapshot digest mismatch')
  const input = ['-protocol_whitelist', 'file', '-f', demuxer]
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', ...input, '-show_entries', 'format=duration', '-of', 'json', source.blob], signal, 15000))
  const duration = Number(info.format?.duration)
  if (!Number.isFinite(duration) || duration <= 0 || duration > 14400) throw new Error('Video duration must be known and at most four hours')
  mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const temporary = mkdtempSync(join(blobs, '.video-'))
  const assets: Material[] = [], frames: { hash: string; locator: string }[] = []
  const count = Math.min(12, Math.max(1, Math.ceil(duration / 10)))
  try {
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted()
      const seconds = Math.floor(duration * (index + 0.5) / count * 1000) / 1000
      const locator = 'video-frame:seconds=' + seconds.toFixed(3)
      const path = join(temporary, 'frame.jpg')
      await run('ffmpeg', ['-nostdin', '-v', 'error', ...input, '-ss', seconds.toFixed(3), '-i', source.blob,
        '-map', '0:v:0', '-frames:v', '1', '-an', '-sn', '-dn', '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease',
        '-threads', '1', '-q:v', '3', '-y', path], signal, 15000)
      const data = readFileSync(path)
      if (data.byteLength > 4000000 || data[0] !== 0xff || data[1] !== 0xd8) throw new Error('Invalid or oversized video frame')
      const hash = digest(data), blob = join(blobs, hash + '.jpg')
      if (!existsSync(blob)) writeFileSync(blob, data, { flag: 'wx', mode: 0o600 })
      if (digest(readFileSync(blob)) !== hash) throw new Error('Video frame digest mismatch')
      frames.push({ hash, locator })
      assets.push({ id: 'material-' + digest(Buffer.from(JSON.stringify([source.hash, seconds.toFixed(3), hash]))) + '-frame', hash, kind: 'jpg', title: source.title + ' · ' + seconds.toFixed(3) + 's',
        paths: [], importedAt: source.importedAt, parents: [{ sourceId: source.id, locator }], blob, coverage: 'unreadable',
        regions: [], warnings: ['视频采样帧；尚未核读原图'], links: [], images: [], attachments: [] })
    }
    return { source: { ...source, parserVersion: 3, coverage: 'partial' as const, images: frames,
      regions: [{ id: 'video-sampling', locator: 'video:metadata', text: JSON.stringify({ schema: 'deeptacit.video-sampling.v1',
        durationSeconds: duration, frames, method: 'ffmpeg-timestamped-samples', audioRead: false, completeVideoRead: false }) }],
      warnings: ['仅采样最多12帧；未采样画面、动作连续性和音轨未核读。不能据此宣称全片覆盖。'] }, assets,
      method: 'ffmpeg-timestamped-samples' }
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}
