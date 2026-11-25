/** Authenticated local-operator authorization and signature claims for raw DeepTacit web routes. */
import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'

export const OperatorRoleSchema = z.enum(['viewer', 'operator', 'approver', 'admin'])
export type OperatorRole = z.infer<typeof OperatorRoleSchema>
export const HostSignatureSchema = z.object({
  principalId: z.string().min(1).max(160),
  principalLabel: z.string().min(1).max(200),
  peerId: z.string().min(1).max(200),
  authenticator: z.literal('harness-browser-session'),
  assurance: z.literal('authenticated_local_operator'),
  signedAt: z.string().datetime(),
}).strict()
export type HostSignature = z.infer<typeof HostSignatureSchema>
/** Durable signature projection; volatile peer and request time remain only in tacit_signature_audit. */
export type StoredHostSignature = Omit<HostSignature, 'peerId' | 'signedAt'>
export function storedSignature(signature: HostSignature): StoredHostSignature {
  return { principalId: signature.principalId, principalLabel: signature.principalLabel,
    authenticator: signature.authenticator, assurance: signature.assurance }
}

export interface AccessPolicy {
  principalId: string
  principalLabel: string
  roles: readonly OperatorRole[]
}
export interface AdmittedOperator {
  peer: PeerScope
  signature: HostSignature
}
const implied: Record<OperatorRole, readonly OperatorRole[]> = {
  viewer: ['viewer'],
  operator: ['operator', 'viewer'],
  approver: ['approver', 'operator', 'viewer'],
  admin: ['admin', 'approver', 'operator', 'viewer'],
}
export function hasRole(policy: AccessPolicy, required: OperatorRole): boolean {
  return policy.roles.some(role => implied[role].includes(required))
}
export function requireRole(policy: AccessPolicy, required: OperatorRole): void {
  if (!hasRole(policy, required)) throw new Error(`DeepTacit local operator lacks required role: ${required}`)
}
/**
 * Admit a request through Harness browser authentication. The durable principal is the configured
 * single local-profile operator; `peerId` is retained only as volatile request-session evidence.
 */
export function admitOperator(ctx: Context, request: IncomingMessage, policy: AccessPolicy): AdmittedOperator | 401 | 403 {
  const admission = ctx.connection.admit(request)
  if ('rejection' in admission) return admission.rejection
  return { peer: admission.peer, signature: {
    principalId: policy.principalId,
    principalLabel: policy.principalLabel,
    peerId: String(admission.peer.id),
    authenticator: 'harness-browser-session',
    assurance: 'authenticated_local_operator',
    signedAt: new Date().toISOString(),
  } }
}
/**
 * Additional write-source fence, ONLY after admitOperator succeeds. Desktop's trusted
 * dsh-app carrier verifies its source, strips Origin/Fetch-Metadata, and forwards the
 * authenticated request. Missing Origin is not proof of trust by itself: forms must
 * still validate their CSRF token and JSON commands their custom request header.
 * Never accept an explicit opaque ("null"), custom-scheme, or foreign Origin here.
 */
export function admittedWriteSource(request: IncomingMessage, expectedOrigin: string): boolean {
  return request.headers['sec-fetch-site'] !== 'cross-site'
    && (request.headers.origin === undefined || request.headers.origin === expectedOrigin)
}
/** Caller-provided names are display input only; authenticated actions always use this server-owned actor. */
export function signedCommand(raw: unknown, signature: HostSignature): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Command body must be an object')
  return { ...(raw as Record<string, unknown>), actor: signature.principalLabel, signature }
}
