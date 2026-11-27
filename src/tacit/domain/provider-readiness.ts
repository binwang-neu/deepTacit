/** Read-only provider admission diagnosis. Never probes, releases waits, or resumes a Session. */
import { modelEndpoint, type ModelConfig } from '../deepseek.ts'
import { domainDigest } from './repository.ts'
import type { BudgetLedger } from './budget.ts'

export interface ProviderReadiness {
  schema: 'deeptacit.provider-readiness.v1'
  state: 'unconfigured' | 'unchecked' | 'waiting'
  reason?: 'ACCOUNT_QUOTA' | 'AUTH' | 'QUOTA_UNKNOWN' | 'RATE_LIMIT' | 'TRANSPORT_COOLDOWN' | 'OTHER'
  until?: number
  retryAfterCapped?: boolean
  supportsImages: boolean
  networkChecked: false
  automaticModelRestart: false
}

/** Must use the same identity as dispatch; a changed credential/model/endpoint has its own wait. */
export function providerGeneration(config: ModelConfig): string {
  return domainDigest([modelEndpoint(config), config.apiKey, config.model])
}

export async function providerReadiness(ledger: BudgetLedger, configuration: () => ModelConfig | Promise<ModelConfig>): Promise<ProviderReadiness> {
  let config: ModelConfig
  try { config = await configuration(); modelEndpoint(config); if (!config.apiKey) throw new Error('Missing credential') }
  catch { return { schema: 'deeptacit.provider-readiness.v1', state: 'unconfigured', supportsImages: false, networkChecked: false, automaticModelRestart: false } }
  const wait = ledger.providerWait(providerGeneration(config))
  const base = { schema: 'deeptacit.provider-readiness.v1' as const, supportsImages: config.supportsImages === true, networkChecked: false as const, automaticModelRestart: false as const }
  if (!wait) return { ...base, state: 'unchecked' }
  const reason = (['ACCOUNT_QUOTA', 'AUTH', 'QUOTA_UNKNOWN', 'RATE_LIMIT', 'TRANSPORT_COOLDOWN'] as const).find(reason => reason === wait.reason) ?? 'OTHER'
  return { ...base, state: 'waiting', reason, ...(wait.retryAfterCapped ? { retryAfterCapped: true } : {}), ...wait.until !== undefined ? { until: wait.until } : {} }
}

export function providerReadinessText(status: ProviderReadiness): string {
  if (status.state === 'unconfigured') return '模型配置或凭据不可用。材料与历史结果仍可读取。'
  if (status.state === 'unchecked') return '未发现当前配置的供应商等待记录；尚未验证服务现在可用。此查询不发送模型请求。'
  if (status.reason === 'TRANSPORT_COOLDOWN') return '模型线路连续连接失败，正在等待下一次尝试。收件与进度查询可继续，已有检查点保留。'
  const reason = status.reason === 'ACCOUNT_QUOTA' ? '提供商报告额度不足'
    : status.reason === 'AUTH' ? '提供商认证失败'
      : status.reason === 'RATE_LIMIT' ? '提供商限流'
        : status.reason === 'QUOTA_UNKNOWN' ? '提供商返回 HTTP 429，原因未明，不能认定为额度不足' : '提供商等待原因待核对'
  return reason + '。' + (status.retryAfterCapped ? '提供商返回的等待时长超过24小时诊断上限，不能将24小时当作实际恢复时间。' : '') + (status.until !== undefined ? '等待时限：' + new Date(status.until).toISOString() + '。' : '需管理员核对账户或配置后显式解除等待。') +
    '检查点与材料已保留；刷新页面不会重试或恢复任务。'
}
