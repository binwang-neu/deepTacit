/** Domain workers use the same durable, waking result relay as ordinary executor tools. */
import type { Runtime } from '../../app/runtime.ts'
import { reportRelay } from '../../app/notices.ts'
import type { WorkerReport } from '../../core/index.ts'

export function reportDomainTask(runtime: Runtime, ticketId: string, report: WorkerReport) {
  return runtime.store.atomic(() => {
    const updated = runtime.engine.report(ticketId, report)
    const relay = reportRelay(updated, report)
    if (relay) runtime.sessions?.relay(relay.id, relay.text)
    return updated
  })
}
