/** The bundle's patch, read with the entry-list dialect DSH reads bundle patches with, and the agent preset it defines. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ROUTER_PRESET, WORKER_PRESET } from '../src/app/sessions.ts'

interface Row { id?: string; name: string; disabled?: unknown; config?: Record<string, unknown> & { plugins?: Row[] } | Row[] }
/** The patch as DSH reads it: Cordis's include plugin parses `!!js` scalars, and applies the inserts to an entry list. */
async function patched(): Promise<Row[]> {
  const cordis = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/cordis/package.json'))
  const include = cordis.resolve('@deepseek-ai/cordis-plugin-include')
  const { entryListSchema, applyEntryPatches } = await import(include) as {
    entryListSchema: unknown; applyEntryPatches(data: Row[], patches: unknown[], warn: (message: string) => void): Row[] }
  const yaml = await import(createRequire(include).resolve('js-yaml')) as { load(text: string, options: { schema: unknown }): unknown }
  const patches = yaml.load(readFileSync(join(import.meta.dirname, '..', 'cordis.patch.yml'), 'utf8'), { schema: entryListSchema }) as unknown[]
  const warnings: string[] = []
  const rows = applyEntryPatches([{ id: 'ui-brand-official', name: '@deepseek-ai/dsh-client-ui-brand-official' }], patches, message => { warnings.push(message) })
  expect(warnings).toEqual([])
  return rows
}
/** Every plugin row of a preset, those inside groups too. */
const flat = (rows: readonly Row[]): Row[] => rows.flatMap(row => [row, ...Array.isArray(row.config) ? flat(row.config) : []])

/** A preset the patch defines, by its id. */
const presetOf = (rows: readonly Row[], id: string) => rows.map(row => row.config as { id?: string; order?: number; plugins: Row[] })
  .find(config => config?.id === id)!

it('defines exactly one DeepTacit entry and the two shared Session presets', async () => {
  const rows = await patched()
  expect(rows.map(row => row.id)).toEqual(['ui-brand-official', 'deeptacit', 'deeptacit-worker-preset', 'deeptacit-router-preset',
    'deeptacit-legacy-worker-preset', 'deeptacit-legacy-router-preset'])
  expect(rows.filter(row => row.name === 'deeptacit')).toHaveLength(1)
  expect(rows.some(row => row.name === 'dsh-superagent')).toBe(false)
  for (const id of ['dsh-superagent-worker', 'dsh-superagent-router']) expect(presetOf(rows, id)).toBeDefined()
  expect(rows[0]!.disabled).not.toBe(true)
  for (const id of [WORKER_PRESET, ROUTER_PRESET, 'dsh-superagent-worker', 'dsh-superagent-router']) {
    const preset = presetOf(rows, id)
    expect(preset.id).toBe(id)
    const names = flat(preset.plugins).map(row => row.name)
    expect(names).toContain('@deepseek-ai/dsh-time-context')
    expect(names).toContain('@deepseek-ai/dsh-llm-retry')
    expect(names.some(name => /tool-|sandbox|agent-instructions|workflow|schedule|goal|persona/.test(name))).toBe(false)
  }
  expect(presetOf(rows, ROUTER_PRESET).order).toBe(91)
  expect(presetOf(rows, WORKER_PRESET).order).toBe(90)
})
