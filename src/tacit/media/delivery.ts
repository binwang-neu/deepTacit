/** Read-only exports of exact immutable score revisions. No execution or inferred approval. */
import { escape as e } from '../page.ts'
import type { DomainRepository } from '../domain/repository.ts'
import { GuitarScoreSchema, scoreMarkdown, scoreMidi, scoreMusicXml } from './score.ts'

export function guitarDownload(repository: DomainRepository, caseId: string, revisionId: string, format: string) {
  const revision = repository.revision(revisionId)
  if (repository.latest(caseId, caseId)?.kind !== 'case' || !revision || revision.caseId !== caseId || revision.kind !== 'artifact'
    || (revision.value as { kind?: string }).kind !== 'guitar_score') throw new Error('Unknown case guitar score revision')
  const score = GuitarScoreSchema.parse((revision.value as { guitar: unknown }).guitar)
  const formats = {
    md: { bytes: Buffer.from(scoreMarkdown(score)), type: 'text/markdown; charset=utf-8', extension: 'md' },
    json: { bytes: Buffer.from(JSON.stringify({ revisionId: revision.id, revision: revision.revision, status: 'draft', score }, null, 2) + '\n'), type: 'application/json; charset=utf-8', extension: 'json' },
    mid: { bytes: scoreMidi(score), type: 'audio/midi', extension: 'mid' },
    musicxml: { bytes: Buffer.from(scoreMusicXml(score)), type: 'application/vnd.recordare.musicxml+xml', extension: 'musicxml' },
  }
  if (!Object.hasOwn(formats, format)) throw new Error('Supported score formats: md, json, mid, musicxml')
  return { ...formats[format as keyof typeof formats], filename: 'deeptacit-guitar-r' + revision.revision }
}
export function guitarResults(repository: DomainRepository, caseId: string) {
  const latest = new Map(repository.revisions(caseId).filter(r => r.kind === 'artifact' && (r.value as { kind?: string }).kind === 'guitar_score').map(r => [r.objectId, r]))
  if (!latest.size) return ''
  return '<article id="guitar-scores" class="wb-result-card"><h2>吉他谱与左右手说明</h2><p>音轨算法候选与画面分析形成的草案。弦品建议、视频实见和未知项分别标记；保存不代表已听验或独立核验通过。</p>' + [...latest.values()].map(revision => {
    const score = GuitarScoreSchema.safeParse((revision.value as { guitar?: unknown }).guitar)
    if (!score.success) return '<p class="notice">该谱面版本不完整，请查看历史记录。</p>'
    const s = score.data
    return '<section><h3>' + e(s.title) + ' · 第 ' + revision.revision + ' 版草案</h3><p>' + s.notes.length + ' 个音符候选 · ' + s.durationSeconds.toFixed(2) + ' 秒 · ' + s.annotations.length + ' 段手部说明</p><div class="wb-actions">'
      + [['md', '下载六线谱与指法（MD）'], ['mid', '下载回放草案（MIDI）'], ['musicxml', '下载可编辑谱（MusicXML）'], ['json', '下载完整分析（JSON）']].map(([format, label]) => '<a class="button secondary" download href="/tacit/api/guitar-score?' + e(new URLSearchParams({ case: caseId, revision: revision.id, format: format! })) + '">' + label + '</a>').join('')
      + '</div><details><summary>查看谱面、演奏说明及限制</summary><pre class="report-text">' + e(scoreMarkdown(s)) + '</pre></details></section>'
  }).join('') + '</article>'
}
