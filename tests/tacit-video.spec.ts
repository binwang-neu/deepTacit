import { expect, test } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bytesHash, parseMaterial } from '../src/tacit/ingest/index.ts'
import { sampleVideo } from '../src/tacit/ingest/video.ts'
import type { Material } from '../src/tacit/execution/types.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-video-')), blob = join(root, 'video.mp4'), data = Buffer.from('synthetic-video')
  writeFileSync(blob, data)
  const source: Material = { id: 'video', kind: 'mp4', hash: bytesHash(data), blob, title: '演示视频', paths: [], parents: [],
    importedAt: '2026-11-11T00:00:00Z', coverage: 'unreadable', regions: [], warnings: [], images: [], links: [], attachments: [] }
  return { root, source, close: () => rmSync(root, { recursive: true, force: true }) }
}
test('video sampling is bounded and retains exact parent hashes, timestamps and coverage gaps', async () => {
  const f = fixture(), calls: { file: string; args: string[] }[] = []
  try {
    const result = await sampleVideo(f.source, f.root, new AbortController().signal, async (file, args) => {
      calls.push({ file, args })
      if (file === 'ffprobe') return JSON.stringify({ format: { duration: '200' } })
      writeFileSync(args.at(-1)!, Buffer.from([0xff, 0xd8, 0xff, calls.length])); return ''
    })
    expect(result.assets).toHaveLength(12); expect(result.source.coverage).toBe('partial')
    expect(JSON.parse(result.source.regions[0]!.text)).toMatchObject({ durationSeconds: 200, audioRead: false, completeVideoRead: false })
    for (const asset of result.assets) {
      expect(asset.parents).toMatchObject([{ sourceId: 'video', locator: expect.stringMatching(/^video-frame:seconds=/) }])
      expect(bytesHash(readFileSync(asset.blob))).toBe(asset.hash)
    }
    for (const call of calls) {
      expect(call.args).toContain('file'); expect(call.args).toContain('-protocol_whitelist'); expect(call.args).toContain('mov')
    }
    expect(readdirSync(f.root).some(name => name.startsWith('.video-'))).toBe(false)
  } finally { f.close() }
})

test('tampered originals and unreasonable durations cannot be silently sampled', async () => {
  const f = fixture()
  try {
    await expect(sampleVideo({ ...f.source, hash: 'wrong' }, f.root, new AbortController().signal, async () => '')).rejects.toThrow('digest mismatch')
    await expect(sampleVideo(f.source, f.root, new AbortController().signal,
      async () => JSON.stringify({ format: { duration: '999999' } }))).rejects.toThrow('four hours')
  } finally { f.close() }
})

test('unreadable videos remain explicit material gaps and cancelled sampling leaves no temporary files', async () => {
  const f = fixture()
  try {
    const parsed = await parseMaterial(f.source, f.root, new AbortController().signal)
    expect(parsed.source.coverage).toBe('unreadable'); expect(parsed.assets).toHaveLength(0)
    const controller = new AbortController()
    await expect(sampleVideo(f.source, f.root, controller.signal, async file => {
      if (file === 'ffprobe') { controller.abort(); return JSON.stringify({ format: { duration: 20 } }) }
      throw new Error('Cannot decode after cancellation')
    })).rejects.toBeDefined()
    expect(readdirSync(f.root).some(name => name.startsWith('.video-'))).toBe(false)
  } finally { f.close() }
})
