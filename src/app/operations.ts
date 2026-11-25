/** Non-secret DeepTacit configuration and retained-data status exposed to the authenticated host management page. */
import type { ProviderReadiness } from '../tacit/domain/provider-readiness.ts'
import type { OperatorRole } from '../tacit/domain/access.ts'

export type CredentialState = 'configured' | 'missing' | 'unavailable'
export type OwnershipState = 'valid' | 'missing' | 'invalid'

export interface OperationsView {
  model: {
    provider: 'deepseek' | 'xai' | 'compatible' | 'trustedtunnel'
    model: string
    apiBase: string
    protocol: 'chat' | 'responses'
    supportsImages: boolean
    contextWindow?: number
    maxOutputTokens?: number
    reasoningEffort?: 'low' | 'medium' | 'high'
    videoInput?: 'sampled_frames'
    readiness?: ProviderReadiness
    /** Optional for older management fixtures; the hosted runtime always returns the configured deadline. */
    timeoutMs?: number
    credential: { reference: string; state: CredentialState }
  }
  access: {
    principalId: string
    principalLabel: string
    configuredRoles: readonly OperatorRole[]
    effectiveRoles: readonly OperatorRole[]
    authenticator: 'harness-browser-session'
    assurance: 'authenticated_local_operator'
    identityBoundary: 'single-local-profile-operator'
  }
  data: {
    stateDir: string
    source: 'host-default' | 'override'
    ownership: OwnershipState
    databaseExists: boolean
    active: boolean
    schemas: {
      domain: { current: number; expected: number }
      skills: { current: number; expected: number }
    }
    migration: { from: number; to: number; backupCreated: boolean; backupFile?: string }
    backups: { count: number; latest?: string }
    retention: 'disable-and-uninstall-retain'
    purgeRequiresInactive: true
    purgeRequiresExactPath: true
  }
}
