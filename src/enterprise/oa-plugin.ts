import type { Context } from '@deepseek-ai/cordis'
import { applyConnector } from './plugin.ts'
export const name = 'deeptacit-enterprise-oa'
export const inject = ['orchestrator']
export function apply(ctx: Context) { applyConnector(ctx, 'enterprise-oa') }
