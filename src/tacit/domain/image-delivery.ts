/** Link verified source bytes to Harness-normalized attachment bytes without rewriting either digest. */
import type { DomainRepository } from './repository.ts'
import type { CallReservation } from './budget.ts'
import type { Material } from '../execution/types.ts'

export interface ImageRead {
  caseId: string; sessionId: string; inputSnapshot: string; sourceId: string; locator: string; contentHash: string; at: string
}
export const imageAttachmentLocator = (originalHash: string) => 'image-attachment:' + originalHash

export function caseImageReads(repository: DomainRepository, caseId: string): ImageRead[] {
  return repository.store.db.prepare("SELECT value FROM tacit_read_receipt WHERE case_id=? AND json_extract(value,'$.locator') LIKE 'image%'")
    .all(caseId).map(row => JSON.parse(String(row.value)) as ImageRead)
}

/** Delivery status/result ownership is checked by the caller. Receipts cannot be borrowed across Sessions or snapshots. */
export function imageCallMatches(call: CallReservation, source: Pick<Material, 'id' | 'hash'>, reads: readonly ImageRead[], inputSnapshot: string): boolean {
  const exact = reads.filter(read => read.caseId === call.caseId && read.sessionId === call.sessionId && read.inputSnapshot === inputSnapshot
    && read.sourceId === source.id && Date.parse(read.at) <= Date.parse(call.at))
  if (!exact.some(read => read.locator === 'image' && read.contentHash === source.hash)) return false
  if (call.request?.imageHashes?.includes(source.hash)) return true
  return exact.some(read => read.locator === imageAttachmentLocator(source.hash)
    && /^[a-f0-9]{64}$/.test(read.contentHash) && call.request?.imageHashes?.includes(read.contentHash))
}
