import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const text = (length: number) => z.string().trim().min(1).max(length)
const Table = z.object({
  revisionId: z.string().regex(/^rev-[a-f0-9]{64}$/),
  title: text(80), summary: text(240), scope: text(200),
  rows: z.array(z.object({ when: text(180), judgment: text(140), next: text(220) }).strict()).min(2).max(8),
}).strict()
const Pilot = z.object({ caseId: text(200), tables: z.array(Table).max(64) }).strict()

export type KnowledgeDecisionTable = z.infer<typeof Table>
export type KnowledgeDecisionTables = ReadonlyMap<string, KnowledgeDecisionTable>

/** Editorial reading aids belong to a single case and exact knowledge revision. */
export function readKnowledgeDecisionTables(stateDir: string, caseId: string): KnowledgeDecisionTables {
  try {
    const contents = readFileSync(join(stateDir, 'knowledge-decision-tables.json'), 'utf8')
    if (contents.length > 96_000) return new Map()
    const parsed = Pilot.safeParse(JSON.parse(contents))
    if (!parsed.success || parsed.data.caseId !== caseId) return new Map()
    const tables = new Map(parsed.data.tables.map(table => [table.revisionId, table]))
    return tables.size === parsed.data.tables.length ? tables : new Map()
  } catch {
    return new Map()
  }
}
