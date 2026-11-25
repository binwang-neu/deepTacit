/** Bounded immutable tool transport; not a workflow or evidence reader. */
import { z } from 'zod'
import { domainDigest } from './repository.ts'

/** Serialized pages stay valid JSON below the native tool renderer's text limit. Offsets are UTF-16 code units. */
export function handoffPage(value: unknown, offset: number, limit: number) {
  const text = JSON.stringify(value), digest = domainDigest(value)
  if (offset > text.length) throw new Error('Handoff offset exceeds immutable payload')
  let end = Math.min(text.length, offset + limit)
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end += end === offset + 1 ? 1 : -1
  const result = () => ({ schema: 'deeptacit.handoff-page.v1', digest, offset, total: text.length,
    nextOffset: end < text.length ? end : null, text: text.slice(offset, end), notice: 'Exact serialized data, not source evidence. Read every page before judging.' })
  while (JSON.stringify(result()).length > 12000 && end > offset + 1) {
    end = offset + Math.floor((end - offset) / 2)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end += end === offset + 1 ? 1 : -1
  }
  return result()
}
export const handoffPaging = { offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(8000).default(6000) }
