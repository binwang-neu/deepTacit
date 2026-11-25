/** Persistent, one-at-a-time analysis jobs with explicit fixed-demo and direct-model modes. */
import { parseInput, type AnalysisJob } from './model.ts'
import { sampleAnalysis } from './analysis.ts'
import { analyzeDeepSeek, modelEndpoint, apiProtocol, type DeepSeekConfig } from './deepseek.ts'
import type { TacitStore } from './store.ts'

/** Own only the calls launched by this server; database reservations prevent duplicate provider requests. */
export class AnalysisJobs {
  private readonly active = new Map<string, { controller: AbortController; promise: Promise<void> }>()
  private closed = false
  private readonly store: TacitStore
  private readonly project: string
  private readonly configuration: () => DeepSeekConfig
  private readonly transport: typeof fetch
  constructor(store: TacitStore, project: string, configuration: () => DeepSeekConfig, transport: typeof fetch = fetch) {
    this.store = store; this.project = project; this.configuration = configuration; this.transport = transport
  }

  start(raw: unknown): AnalysisJob {
    if (this.closed) throw new Error('服务正在停止，请稍后重试。')
    const input = parseInput(raw)
    if (input.action !== 'analyze') throw new Error('分析参数无效。')
    // Existing submissions return their durable status even after configuration changes.
    const prior = this.store.jobs(this.project, input.caseId).some(j => j.input.key === input.key)
    const config = input.mode === 'deepseek' && !prior ? this.configuration() : undefined
    const { job, reused } = this.store.beginAnalysis(this.project, input)
    if (reused) return job
    const controller = new AbortController()
    const promise = Promise.resolve().then(async () => {
      try {
        const analysis = input.mode === 'demo' ? sampleAnalysis(job.workCase, job.sources)
          : await analyzeDeepSeek(job, config!, this.transport, controller.signal)
        if (controller.signal.aborted) throw new Error('服务停止，分析未完成；输入已保留。')
        this.store.finishAnalysis(this.project, job.id, analysis, config?.model,
          config ? { provider: config.provider, endpoint: modelEndpoint(config), protocol: apiProtocol(config) } : undefined)
      } catch (error) {
        // Transport and validation errors are sanitized at their boundary; never persist raw provider output.
        const message = error instanceof Error ? error.message : ''
        this.store.failAnalysis(this.project, job.id, /^(分析|无法连接模型服务|模型请求|模型输出|无法连接 DeepSeek|DeepSeek |事项版本已变化|固定演示|服务停止|事项历史)/.test(message)
          ? message : '分析未完成，输入已保留，请刷新后重试。')
      } finally { this.active.delete(job.id) }
    })
    this.active.set(job.id, { controller, promise })
    return job
  }
  async close(): Promise<void> {
    this.closed = true
    const active = [...this.active.values()]
    active.forEach(({ controller }) => controller.abort())
    await Promise.all(active.map(({ promise }) => promise))
  }
}
