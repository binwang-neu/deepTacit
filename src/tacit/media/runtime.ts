/** Bounded local media computation exposed through the existing authorized domain tools. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { bytesHash, command } from '../ingest/index.ts'
import { isVideo } from '../ingest/video.ts'
import type { Material } from '../execution/types.ts'

export const AudioNotesSchema = z.object({ schema: z.literal('deeptacit.audio-notes.v1'), videoHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), audioHash: z.string().regex(/^[a-f0-9]{64}$/),
  durationSeconds: z.number().positive(), method: z.string(), methodVersion: z.string(), modelHash: z.string().regex(/^[a-f0-9]{64}$/),
  tempoCandidateBpm: z.number().nonnegative(), beatCandidatesSeconds: z.array(z.number().nonnegative()).max(10000),
  events: z.array(z.object({ index: z.number().int().nonnegative(), start: z.number().nonnegative(), end: z.number().positive(),
    midi: z.number().int().min(0).max(127), name: z.string(), activation: z.number().min(0).max(1), pitchBendCandidates: z.array(z.number()).max(20000) })).max(20000),
  limitations: z.array(z.string()) }).strict()
export type AudioNotes = z.infer<typeof AudioNotesSchema>
export type MediaRun = typeof command
const demuxers: Record<string, string> = { mp4: 'mov', mov: 'mov', m4v: 'mov', mkv: 'matroska', webm: 'matroska', avi: 'avi' }
export function videoInput(source: Material) {
  if (!isVideo(source.kind) || bytesHash(readFileSync(source.blob)) !== source.hash) throw new Error('Video source or immutable digest is invalid')
  return ['-protocol_whitelist', 'file', '-f', demuxers[source.kind]!]
}
export async function mediaInfo(source: Material, signal: AbortSignal, run: MediaRun = command) {
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', ...videoInput(source), '-show_entries', 'format=duration:stream=codec_type,width,height,sample_rate,channels', '-of', 'json', source.blob], signal, 15000))
  const duration = Number(info.format?.duration)
  if (!Number.isFinite(duration) || duration <= 0 || duration > 1800) throw new Error('媒体工具首版支持不超过30分钟的已知时长视频。')
  return { durationSeconds: duration, streams: info.streams as { codec_type: string; width?: number; height?: number; sample_rate?: string; channels?: number }[] }
}
export function mediaBlob(blobs: string, bytes: Buffer, suffix: string) {
  mkdirSync(blobs, { recursive: true, mode: 0o700 }); const hash = bytesHash(bytes), blob = join(blobs, hash + suffix)
  if (!existsSync(blob)) writeFileSync(blob, bytes, { flag: 'wx', mode: 0o600 })
  if (bytesHash(readFileSync(blob)) !== hash) throw new Error('Derived media snapshot digest mismatch')
  return { hash, blob }
}
export async function videoFrames(source: Material, seconds: number[], blobs: string, signal: AbortSignal, run: MediaRun = command) {
  const info = await mediaInfo(source, signal, run)
  if (!seconds.length || seconds.length > 8 || new Set(seconds).size !== seconds.length || seconds.some(t => !Number.isFinite(t) || t < 0 || t >= info.durationSeconds)) throw new Error('每次选择1至8个互不重复且位于片内的时间点。')
  mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const temporary = mkdtempSync(join(blobs, '.media-frames-'))
  try {
    const frames: Material[] = []
    for (const time of seconds) {
      signal.throwIfAborted()
      const path = join(temporary, 'frame.jpg')
      await run('ffmpeg', ['-nostdin', '-v', 'error', ...videoInput(source), '-ss', time.toFixed(3), '-i', source.blob,
        '-map', '0:v:0', '-frames:v', '1', '-an', '-sn', '-dn', '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease', '-threads', '1', '-q:v', '2', '-y', path], signal, 20000)
      const bytes = readFileSync(path)
      if (bytes.length > 4_000_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Invalid sampled frame')
      const fixed = mediaBlob(blobs, bytes, '.jpg'), locator = 'video-frame:seconds=' + time.toFixed(3)
      frames.push({ ...fixed, id: 'material-' + bytesHash(Buffer.from(JSON.stringify([source.hash, time.toFixed(3), fixed.hash]))) + '-frame', kind: 'jpg', title: source.title + ' · ' + time.toFixed(3) + 's',
        paths: [], importedAt: new Date().toISOString(), derived: true, parents: [{ sourceId: source.id, locator }],
        coverage: 'partial', regions: [{ id: 'frame-time', locator, text: JSON.stringify({ sourceHash: source.hash, seconds: time, meaning: '帧位置；不是指法观察' }) }],
        images: [], attachments: [], links: [], warnings: ['按时间采样的原视频帧；不是连续动作、音轨或指法结论。'] })
    }
    return frames
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}
export async function audioNotes(source: Material, blobs: string, signal: AbortSignal, run: MediaRun = command) {
  const info = await mediaInfo(source, signal, run)
  if (!info.streams.some(stream => stream.codec_type === 'audio')) throw new Error('视频没有可解析音轨；不能据此生成音高谱。')
  mkdirSync(blobs, { recursive: true, mode: 0o700 })
  const temporary = mkdtempSync(join(blobs, '.media-audio-'))
  try {
    const wav = join(temporary, 'audio.wav'), output = join(temporary, 'notes.json')
    await run('ffmpeg', ['-nostdin', '-v', 'error', ...videoInput(source), '-i', source.blob, '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', '-y', wav], signal, 120000)
    const python = process.env.TACIT_MEDIA_PYTHON ?? resolve('.artifacts/guitar-media-runtime/bin/python')
    if (!existsSync(python)) throw new Error('本地音高分析依赖尚未安装，请运行 scripts/tacit-media-setup.sh。')
    const script = fileURLToPath(new URL(existsSync(new URL('./audio.py', import.meta.url)) ? './audio.py' : './tacit-media/audio.py', import.meta.url))
    try { await run(python, [script, wav, output], signal, 900000) }
    catch { signal.throwIfAborted(); throw new Error('本地音高分析未完成；请检查媒体依赖及运行日志，不得将失败当作已听验。') }
    const result = AudioNotesSchema.parse(JSON.parse(readFileSync(output, 'utf8')))
    if (result.audioHash !== bytesHash(readFileSync(wav)) || Math.abs(result.durationSeconds - info.durationSeconds) > 1) throw new Error('Audio analysis does not match extracted source')
    const audio = mediaBlob(blobs, readFileSync(wav), '.wav'), data = Buffer.from(JSON.stringify({ ...result, videoHash: source.hash }))
    const fixed = mediaBlob(blobs, data, '.audio-notes.json')
    const material: Material = { ...fixed, id: 'material-' + fixed.hash + '-audio-notes', kind: 'audio_analysis', title: source.title + ' · 音高与节拍候选',
      paths: [], importedAt: new Date().toISOString(), derived: true, parents: [{ sourceId: source.id, locator: 'audio-track:0' }], coverage: 'partial', images: [], links: [], attachments: [],
      warnings: result.limitations, regions: [{ id: 'analysis-summary', locator: 'audio:metadata', text: JSON.stringify({ ...result, events: undefined, videoHash: source.hash, audio, eventCount: result.events.length }) },
        ...Array.from({ length: Math.ceil(result.events.length / 20) }, (_, i) => ({ id: 'notes-' + i, locator: 'audio-note-indices:' + i * 20 + '-' + Math.min(result.events.length - 1, i * 20 + 19), text: JSON.stringify(result.events.slice(i * 20, i * 20 + 20)) }))] }
    return { material, result }
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}
