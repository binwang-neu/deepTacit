/** Harness credential-backed model configuration for the installed plugin runtime. */
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { Machine } from '../../deployment.ts'
import { modelEndpoint, type ModelConfig, type ModelSettings } from '../deepseek.ts'
import { modelTimeoutMs } from '../model-timeout.ts'

export interface ModelConfigurationSource {
  settings(): ModelSettings
  configured(): Promise<boolean>
  /** Resolve exactly once for each provider operation; callers must not cache the result. */
  resolve(): Promise<ModelConfig>
}

export function harnessModelConfiguration(credentials: CredentialProvider, machine: Machine): ModelConfigurationSource {
  const settings = (): ModelSettings => {
    const value: ModelSettings = { provider: machine.model.provider, model: machine.model.model, apiBase: machine.model.apiBase,
      protocol: machine.model.protocol, supportsImages: machine.model.supportsImages,
      ...(machine.model.supportsVideo ? { supportsVideo: true } : {}),
      ...(machine.model.contextWindow !== undefined ? { contextWindow: machine.model.contextWindow } : {}),
      ...(machine.model.maxOutputTokens !== undefined ? { maxOutputTokens: machine.model.maxOutputTokens } : {}),
      ...(machine.model.reasoningEffort !== undefined ? { reasoningEffort: machine.model.reasoningEffort } : {}), timeoutMs: modelTimeoutMs(machine.model.timeoutMs) }
    modelEndpoint(value)
    return value
  }
  const ref = credentialRef(machine.model.credentialRef)
  return {
    settings,
    async configured() { settings(); return !!(await credentials.resolve(ref))?.value },
    async resolve() {
      const value = settings()
      const resolved = await credentials.resolve(ref)
      const apiKey = resolved?.value.trim() ?? ''
      if (!apiKey || apiKey.length > 512 || /\s/.test(apiKey)) throw new Error(`模型凭据 ${machine.model.credentialRef} 尚未由 Harness 凭据服务配置。`)
      return { ...value, apiKey }
    },
  }
}
