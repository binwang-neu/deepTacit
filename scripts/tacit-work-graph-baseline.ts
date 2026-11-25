/** Local-only baseline command. It does not start a host, create tasks, fetch links or call a model. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { inventory, parseMaterial, bytesHash } from '../src/tacit/ingest/index.ts'
import { workGraphBaseline } from '../src/tacit/work-graph/baseline.ts'
import type { Material } from '../src/tacit/execution/types.ts'

const input = resolve(process.argv[2] ?? '业务数据/聊天记录')
const output = resolve(process.argv[3] ?? '.artifacts/work-graph-pilot-baseline')
if (input === output || output.startsWith(input + '/')) throw new Error('Baseline output must be outside input materials')
if (existsSync(output) && readdirSync(output).length) throw new Error('Frozen baseline output already exists. Use a new directory; do not overwrite prior evidence.')
mkdirSync(output, { recursive: true, mode: 0o700 })
const blobs = join(output, 'blobs'), sources = new Map<string, Material>(), signal = AbortSignal.timeout(20 * 60 * 1000)
async function collect(material: Material) {
  const old = sources.get(material.id)
  if (old) { old.parents = [...new Map([...old.parents, ...material.parents].map(parent => [JSON.stringify(parent), parent])).values()]; return }
  const parsed = await parseMaterial(material, blobs, signal)
  sources.set(material.id, parsed.source)
  for (const asset of parsed.assets) await collect(asset)
}
for (const source of inventory(input, blobs)) await collect(source)
const materials = [...sources.values()]
for (const source of materials) if (bytesHash(readFileSync(source.blob)) !== source.hash) throw new Error('Baseline original hash mismatch')
const baseline = workGraphBaseline(materials)
writeFileSync(join(output, 'materials.json'), JSON.stringify(materials, null, 2), { mode: 0o600 })
writeFileSync(join(output, 'manifest.json'), JSON.stringify(baseline, null, 2), { mode: 0o600 })
console.log(JSON.stringify({ output, digest: baseline.inputDigest, summary: baseline.summary, businessReadiness: baseline.businessReadiness }, null, 2))
