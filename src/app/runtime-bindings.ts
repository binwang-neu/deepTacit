/** Domain composition ports. Runtime lifecycle, Engine and execution stay shared. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type { Assignment, AssessmentOutcome, Candidate, EngineOptions, Execution, Policy, Ticket } from '../core/index.ts'
import type { Deployment, Machine } from '../deployment.ts'
import type { Settings } from '../policy.ts'
import type { Tool } from './tools/tool.ts'
import type { OperationsView } from './operations.ts'
import type { Runtime } from './runtime.ts'
export interface RuntimeBindings {
  deployment(machine: Machine, settings: Settings): Promise<Deployment>
  policy(settings: Settings): Policy
  initialize(runtime: Runtime, context: Context): Promise<(() => void) | void>
  recoverInterruptedWork?(runtime: Runtime, context: Context): Promise<void>
  /** Non-secret live status for the host Plugin Manager and Deployment settings page. */
  operations?(runtime: Runtime): Promise<OperationsView>
  tools(runtime: Runtime, agent: Agent, ticket?: Ticket): Tool[]
  /** Keep the shared orchestrator routing/reply tools beside domain-specific main-Session tools. */
  coreMainTools?: boolean
  collection?: EngineOptions['collection']
  /** Suppress a domain relay whose durable authorization was stopped before delivery. */
  admitRelay?(text: string, eventId?: string): boolean
  coordinatorId?(caseId: string): string
  coordinatorCase?(sessionId: string): string | undefined
  coordinatorRelay?(text: string, eventId?: string): { sessionId: string; title: string } | undefined
  decorateSession?(agent: Agent, ticket?: Ticket): Promise<() => void>
  prompt(runtime: Runtime, agent: Agent, ticket?: Ticket): string
  execution(ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>, machine: Machine): Execution
  prepareWorkspace(directory: string, signal: AbortSignal): Promise<void>
  beforeLaunch(ticket: Ticket, assignment: Assignment): void
  inheritedTools: readonly string[]
  candidate(candidate: Candidate): Promise<Record<string, unknown>>
  recoveryText(kind: 'retried' | 'resumed'): string
  policyVersion(settings: Settings): string
}
