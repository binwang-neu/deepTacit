import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import type { Runtime } from '../app/runtime.ts'
import { Config, mcpTools, type ConnectorId } from './contracts.ts'

export function activeConnector(runtime: Runtime, id: ConnectorId) {
  const descriptor = runtime.sources.kind(id)?.enterprise
  const instance = runtime.sources.instance(id)
  if (descriptor?.contract !== 1 || descriptor.lifetime.aborted || !instance?.enabled) return
  return { descriptor, scenario: Config.parse(instance.config).scenario, generation: runtime.store.blockRevision(`source:${id}`) }
}

const active = new WeakMap<Runtime, Map<ConnectorId, number>>()
export async function callEnterprise(runtime: Runtime, id: ConnectorId, tool: typeof mcpTools[number] | 'probe', args: Record<string, unknown>, signal: AbortSignal) {
  const connector = activeConnector(runtime, id)
  if (!connector) throw new Error('来源尚未安装、未启用或版本不兼容')
  let connections = active.get(runtime)
  if (!connections) { connections = new Map(); active.set(runtime, connections) }
  const count = connections.get(id) ?? 0
  if (count >= 2) return { state: 'rate_limited' } as const
  const request = AbortSignal.any([signal, runtime.lifetime, connector.descriptor.lifetime, AbortSignal.timeout(15_000)])
  const client = new Client({ name: 'deeptacit-enterprise', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath, args: [connector.descriptor.entry, id, connector.scenario],
    stderr: 'ignore', env: {}, maxBufferSize: 512_000,
  })
  const close = () => { void client.close().catch(() => {}) }
  connections.set(id, count + 1)
  request.addEventListener('abort', close, { once: true })
  try {
    request.throwIfAborted()
    await client.connect(transport)
    request.throwIfAborted()
    const catalog = await client.listTools(undefined, { signal: request })
    if (mcpTools.some(name => catalog.tools.filter(item => item.name === name).length !== 1)) throw new Error('Invalid MCP tool catalog')
    const result = tool === 'probe' ? undefined : await client.callTool({ name: tool, arguments: args }, { signal: request })
    const current = activeConnector(runtime, id)
    if (current?.descriptor !== connector.descriptor || current.generation !== connector.generation) throw new Error('Connector changed')
    request.throwIfAborted()
    if (!result) return { state: 'ok' } as const
    if (result.isError || !result.structuredContent) throw new Error('Invalid MCP response')
    return result.structuredContent
  } catch {
    if (signal.aborted || runtime.lifetime.aborted || connector.descriptor.lifetime.aborted) throw new Error('本次企业来源读取已停止')
    return { state: 'unavailable' } as const
  } finally {
    request.removeEventListener('abort', close)
    try { await client.close() } catch { /* The request outcome was already determined. */ } finally {
      const remaining = (connections.get(id) ?? 1) - 1
      if (remaining) connections.set(id, remaining)
      else connections.delete(id)
    }
  }
}
