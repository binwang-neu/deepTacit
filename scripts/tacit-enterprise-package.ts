/** Build and audit the three installable enterprise pilot tarballs. */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { packageMain } from './tacit-plugin-package.ts'

const { values } = parseArgs({ options: { output: { type: 'string' } } })
const output = resolve(values.output ?? '.artifacts/enterprise-pilot')
mkdirSync(output, { recursive: true, mode: 0o700 })
await packageMain(['--output', output])
execFileSync('pnpm', ['exec', 'tsdown', '--config', 'scripts/tacit-enterprise-build.ts'], { stdio: 'inherit' })
const packages = ['oa', 'erp'].map(connector => {
  const cwd = resolve('plugins', 'enterprise-' + connector)
  const packed = execFileSync('pnpm', ['pack', '--pack-destination', output], { cwd, encoding: 'utf8' }).trim().split('\n').at(-1)!
  const tarball = join(output, basename(packed))
  const entries = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n')
  const required = ['package/package.json', 'package/cordis.patch.yml', 'package/lib/index.js', 'package/lib/mcp-server.js']
  if (required.some(entry => !entries.includes(entry)) || entries.some(entry => !/^package\/(lib\/[a-z0-9_.-]+\.js|package\.json|cordis\.patch\.yml|LICENSE)$/i.test(entry)))
    throw new Error('Unexpected connector tarball entries: ' + entries.join(', '))
  return { file: basename(tarball), sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') }
})
const report = join(output, 'enterprise-package-report.json')
writeFileSync(report, JSON.stringify({ installedContract: 1, packages }, null, 2) + '\n', { mode: 0o600 })
process.stdout.write(JSON.stringify({ output, report }) + '\n')
