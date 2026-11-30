import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { ChangesInput, ChangesResult, ConnectorId, inScope, IndexEntry, ReadInput, ReadResult, Scenario, SearchInput, SearchResult } from './contracts.ts'
import { fixtureChanges, fixtureRecords } from './fixtures.ts'

const connector = ConnectorId.parse(process.argv[2])
const advanced = Scenario.parse(process.argv[3]) === 'quality_arrived'
const server = new McpServer({ name: connector, version: '1.0.0' })
const records = fixtureRecords(connector, advanced)
const index = (value: (typeof records)[number]) => {
  const { id, kind, project, version, title, businessAt } = value
  return IndexEntry.parse({ id, kind, project, version, title, businessAt })
}
server.registerTool('records_search', { inputSchema: SearchInput, outputSchema: SearchResult, annotations: { readOnlyHint: true } }, ({ scope, kind, query, cursor }) => {
  const q = query?.toLowerCase() ?? ''
  const matches = records.filter(item => item.kind === kind && inScope(scope, item)
    && [item.id, item.title, item.version].some(text => text.toLowerCase().includes(q)))
  return { content: [], structuredContent: { state: 'ok', items: matches.slice(cursor, cursor + 25).map(index), nextCursor: cursor + 25 < matches.length ? cursor + 25 : null } }
})
server.registerTool('records_read', { inputSchema: ReadInput, outputSchema: ReadResult, annotations: { readOnlyHint: true } }, ({ scope, kind, id }) => {
  const item = records.find(record => record.kind === kind && record.id === id)
  return { content: [], structuredContent: item ? inScope(scope, item) ? { state: 'ok', record: item } : { state: 'permission_required' } : { state: 'not_found' } }
})
server.registerTool('records_changes', { inputSchema: ChangesInput, outputSchema: ChangesResult, annotations: { readOnlyHint: true } }, ({ scope, cursor }) => {
  const changes = fixtureChanges(connector, advanced).map((item, offset) => ({ item, position: offset + 1 }))
  const items = changes.filter(change => change.position > cursor && inScope(scope, change.item)).slice(0, 25)
  return { content: [], structuredContent: { state: 'ok', items: items.map(({ item, position }) => ({ ...index(item), position,
    eventId: [item.kind, item.id, item.revision].join('.') })), nextCursor: items.length === 25 ? items.at(-1)!.position : Math.max(cursor, changes.length) } }
})
await server.connect(new StdioServerTransport())
