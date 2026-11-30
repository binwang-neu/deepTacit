import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import { Config, connectorLabels, type ConnectorId } from './contracts.ts'

export function applyConnector(ctx: Context, id: ConnectorId) {
  const title = connectorLabels[id]
  ctx.effect(() => {
    const controller = new AbortController()
    const release = ctx.orchestrator.sources.register({
      kind: id, title: { zh: title, en: id }, description: { zh: '只读企业信息源试点', en: 'Read-only enterprise pilot source' },
      schema: Config, fields: id === 'enterprise-erp' ? [{ key: 'scenario', label: { zh: '模拟数据阶段', en: 'Sample data stage' },
        type: 'select', options: [{ value: 'baseline', label: { zh: '等待 V2 质检', en: 'Awaiting V2 inspection' } },
          { value: 'quality_arrived', label: { zh: 'V2 质检已到', en: 'V2 inspection arrived' } }] }] : [],
      health: [id], enterprise: { contract: 1, lifetime: controller.signal, entry: fileURLToPath(new URL('./mcp-server.js', import.meta.url)) },
    })
    return () => { controller.abort(); release() }
  }, title)
}
