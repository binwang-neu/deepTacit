import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Runtime } from '../../app/runtime.ts'
import { tool } from '../../app/tools/tool.ts'
import { domainDigest, type DomainRepository } from '../domain/repository.ts'
import { handoffPage, handoffPaging } from '../domain/handoff.ts'
import { GuitarScoreSchema } from './score.ts'
import { imageAttachmentLocator } from '../domain/image-delivery.ts'
import { bytesHash } from '../ingest/index.ts'
import type { Material } from '../execution/types.ts'
import { mediaInfo, videoFrames, audioNotes, AudioNotesSchema } from './runtime.ts'
import { draftScore, PerformanceAnnotation, SourceNotation, scoreMarkdown } from './score.ts'
import { guitarDownload } from './delivery.ts'

export function mediaTools(runtime: Runtime, repository: DomainRepository, ctx: Context, agent: Agent, scoped: () => Material[], nativeImages: boolean) {
  const source = (id: string) => { const found = scoped().find(item => item.id === id); if (!found) throw new Error('Media outside authorized case/task'); return found }
  const save = (material: Material) => {
    const binding = repository.context(agent.id, 'media:' + material.hash, 'read'), old = repository.latest(binding.caseId, material.id)
    return old ?? repository.write({ key: 'media:' + material.id, caseId: binding.caseId, objectId: material.id, kind: 'material', expectedRevision: 0,
      inputSnapshot: binding.inputSnapshot, actor: agent.id, origin: 'agent', value: material })
  }
  return [tool({ name: 'tacit_guitar_score_read', description: 'Read an exact authorized guitar-score revision in bounded pages. view=exports inspects the actual export generator used by authenticated downloads: omit format for byte counts, hashes and signatures, or choose md/json/mid/musicxml for paged file content (MIDI is hex). This does not perform HTTP delivery, listening or musical verification. Read original evidence separately.',
    schema: z.object({ revisionId: z.string().min(1).max(200).optional(), view: z.enum(['revision', 'exports']).optional(),
      format: z.enum(['md', 'json', 'mid', 'musicxml']).optional(), ...handoffPaging }).strict(),
    execute: async ({ revisionId, view = 'revision', format, offset, limit }) => {
      const binding = repository.context(agent.id, 'guitar-read', 'read')
      const revision = revisionId ? repository.revision(revisionId) : repository.latest(binding.caseId, 'guitar-score-' + domainDigest([scoped().find(s => ['mp4','mov','m4v','webm','mkv','avi'].includes(s.kind))?.id, binding.matterId]))
      if (!revision || revision.caseId !== binding.caseId || revision.kind !== 'artifact' || (revision.value as { kind?: string }).kind !== 'guitar_score') throw new Error('Unknown authorized guitar score')
      const score = GuitarScoreSchema.parse((revision.value as { guitar: unknown }).guitar)
      source(score.sourceId); source(score.analysisSourceId)
      if (view === 'exports') {
        const formats = format ? [format] : ['md', 'json', 'mid', 'musicxml']
        const files = formats.map(kind => {
          const file = guitarDownload(repository, binding.caseId, revision.id, kind)
          return { format: kind, filename: file.filename + '.' + file.extension, bytes: file.bytes.length,
            hash: bytesHash(file.bytes), contentType: file.type,
            signature: file.bytes.subarray(0, 16).toString(kind === 'mid' ? 'hex' : 'utf8'),
            ...(format ? { encoding: kind === 'mid' ? 'hex' : 'utf8', content: file.bytes.toString(kind === 'mid' ? 'hex' : 'utf8') } : {}) }
        })
        return handoffPage({ revisionId: revision.id, basis: 'authenticated_download_export_generator', files,
          warning: 'These bytes come from the same generator as the download API. This is not an HTTP request, auditory verification or proof that all source notation was accurately transcribed.' }, offset, limit)
      }
      if (format) throw new Error('Choose view=exports to read an exported file')
      return handoffPage(revision, offset, limit)
    } }), tool({ name: 'tacit_media', description: 'Inspect an authorized video, compute local audio-note candidates, or read 1–8 exact timestamped frames as native images. No URL or shell. Algorithm candidates are not auditory verification or unique guitar fingering.',
    schema: z.object({ sourceId: z.string().min(1).max(200), action: z.enum(['inspect', 'audio_notes', 'frames']), seconds: z.array(z.number().nonnegative()).min(1).max(8).optional() }).strict(),
    execute: async ({ sourceId, action, seconds }, signal) => {
      const original = source(sourceId), binding = repository.context(agent.id, 'media:' + sourceId, 'read'), blobs = join(runtime.machine.stateDir, 'blobs')
      if (action === 'inspect') return { sourceId, ...await mediaInfo(original, signal), instructions: 'Read audio_notes, then frames around actual note times. Distinguish algorithm pitch estimates from image observations and recommended fingering.' }
      if (action === 'audio_notes') {
        const cached = scoped().find(item => item.kind === 'audio_analysis' && item.parents.some(parent => parent.sourceId === sourceId))
        const material = cached ?? (await audioNotes(original, blobs, signal)).material
        if (source(sourceId).hash !== original.hash) throw new Error('Video changed during audio analysis'); const revision = save(material)
        return { sourceId: material.id, revisionId: revision.id, sourceHash: original.hash, regions: material.regions.map(r => ({ id: r.id, locator: r.locator, characters: r.text.length })),
          warning: 'Use tacit_read to read the summary and all required note regions. These are algorithm candidates, not audio heard by this language model.' }
      }
      if (!nativeImages) throw new Error('读取视频画面需要启用模型原生图片输入。')
      const frames = await videoFrames(original, seconds ?? [], blobs, signal), images = []
      for (const frame of frames) {
        if (source(sourceId).hash !== original.hash) throw new Error('Video changed during frame extraction'); save(frame)
        const image = await ctx.attachments.saveImage({ data: readFileSync(frame.blob), mediaType: 'image/jpeg', name: frame.title })
        const current = repository.context(agent.id, binding.idempotencyKey, 'read'), hash = /^sha256:([a-f0-9]{64})$/.exec(String(image.attachmentId))?.[1]
        repository.recordRead(current, frame.id, 'image', frame.hash)
        if (hash) repository.recordRead(current, frame.id, imageAttachmentLocator(frame.hash), hash)
        images.push(image)
      }
      return { frames: frames.map(f => ({ sourceId: f.id, hash: f.hash, locator: f.parents[0]!.locator })), images,
        warning: 'Frames match image order. Register visual observations with tacit_observation and read their regions before citing. Unseen motions, pick directions and tuning remain unknown.' }
    } }),
  tool({ name: 'tacit_guitar_score', description: 'Save a timed TAB/JSON/MIDI/MusicXML draft from actually read audio candidates. Frets are standard-tuning suggestions. If video contains printed TAB, prefer notation with read visual citations, capo and tempo as printed; timings remain estimated. Timestamped observed hand actions require source-video image observations; recommended and unknown actions stay labeled.',
    schema: z.object({ key: z.string().min(1).max(120), sourceId: z.string().min(1).max(200), analysisSourceId: z.string().min(1).max(200),
      expectedRevision: z.number().int().nonnegative(), title: z.string().min(1).max(200), indices: z.array(z.number().int().nonnegative()).min(1).max(5000).optional(), notation: SourceNotation.optional(),
      annotations: z.array(PerformanceAnnotation).max(100).default([]) }).strict(),
    execute: async ({ key, sourceId, analysisSourceId, expectedRevision, title, indices, notation, annotations }) => {
      const binding = repository.context(agent.id, key, 'propose'), original = source(sourceId), analysis = source(analysisSourceId)
      if (analysis.kind !== 'audio_analysis' || !analysis.parents.some(p => p.sourceId === sourceId) || bytesHash(readFileSync(original.blob)) !== original.hash
        || bytesHash(readFileSync(analysis.blob)) !== analysis.hash) throw new Error('Wrong or changed media evidence')
      // Visual transcription uses duration/tempo metadata, not every pitch event.
      // Algorithm transcription still requires reading the complete candidate set.
      const requiredAudio = notation ? analysis.regions.filter(r => r.id === 'analysis-summary' || analysis.regions.length === 1) : analysis.regions
      if (!requiredAudio.length) throw new Error('Read audio metadata before compiling source notation')
      for (const r of requiredAudio) for (let offset = 0; offset < r.text.length; offset += 8000)
        if (!repository.hasRead(binding, analysis.id, r.text.length <= 8000 ? r.locator : r.locator + ':' + offset, domainDigest(r.text.slice(offset, offset + 8000)))) throw new Error('Read audio-note regions before compiling the score')
      if (notation) {
        for (const c of notation.citations) {
          const evidence = source(c.sourceId), r = evidence.regions.find(r => r.id === c.regionId)
          if (!r || !r.text.includes(c.quote) || !repository.hasRead(binding, evidence.id, r.locator, domainDigest(r.text))
            || evidence.kind !== 'vision' || !evidence.parents.some(p => {
              const frame = source(p.sourceId)
              return frame.parents.some(p => p.sourceId === sourceId) && repository.hasRead(binding, frame.id, 'image', frame.hash)
            })) throw new Error('Source TAB/capo/tempo require actually read video-image observations')
        }
      }
      for (const annotation of annotations) {
        if (annotation.basis === 'observed' && !annotation.citations.length) throw new Error('Observed fingering requires visual evidence')
        for (const c of annotation.citations) {
          const evidence = source(c.sourceId), r = evidence.regions.find(r => r.id === c.regionId)
          if (!r || !r.text.includes(c.quote) || !repository.hasRead(binding, evidence.id, r.locator, domainDigest(r.text))) throw new Error('Read exact annotation evidence first')
          if (annotation.basis === 'observed' && (evidence.kind !== 'vision' || !evidence.parents.some(p => {
            const frame = source(p.sourceId)
            return frame.parents.some(p => p.sourceId === sourceId && /^video-frame:seconds=/.test(p.locator)
              && Number(p.locator.split('=')[1]) >= annotation.start - .5 && Number(p.locator.split('=')[1]) <= annotation.end + .5) && repository.hasRead(binding, frame.id, 'image', frame.hash)
          }))) throw new Error('Observed hand actions require source-video images, not metadata or audio guesses')
        }
      }
      const audio = AudioNotesSchema.parse(JSON.parse(readFileSync(analysis.blob, 'utf8')))
      if (audio.videoHash !== original.hash) throw new Error('Audio candidates refer to another video version')
      const score = draftScore({ title, sourceId, sourceHash: original.hash, analysisSourceId, analysisHash: analysis.hash,
        audio, indices, notation, annotations })
      const objectId = 'guitar-score-' + domainDigest([sourceId, binding.matterId])
      const revision = repository.toolWrite(binding.caseId, 'guitar:' + key, { sourceId, analysisSourceId, expectedRevision, title, indices, notation, annotations }, () => {
        if ((repository.latest(binding.caseId, objectId)?.revision ?? 0) !== expectedRevision) throw new Error('Guitar score revision conflict')
        return repository.write({ key, caseId: binding.caseId, objectId, kind: 'artifact', expectedRevision, inputSnapshot: binding.inputSnapshot,
          actor: agent.id, origin: 'agent', value: { key: objectId, kind: 'guitar_score', title, content: scoreMarkdown(score), status: 'draft', execution: 'not_run',
            guitar: score, citations: annotations.flatMap(a => a.citations).concat(notation?.citations ?? []) } })
      })
      return { id: revision.id, objectId: revision.objectId, kind: revision.kind, revision: revision.revision,
        notes: score.notes.length, annotations: score.annotations.length, status: 'draft',
        read: { tool: 'tacit_guitar_score_read', revisionId: revision.id },
        resultPage: '/tacit/workbench?' + new URLSearchParams({ case: binding.caseId, view: 'results' }),
        next: 'Submit the normal investigation candidate with evidence, score revision ID and limitations. This saved score is not independently verified.' }
    } })]
}

