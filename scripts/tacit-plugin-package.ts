/** Build-audit a DeepTacit plugin tarball without publishing it. */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

interface PackageManifest {
  name: string
  version: string
  main: string
  types: string
  exports: Record<string, unknown>
  bin?: Record<string, string>
  dsh?: { bundle?: { patch?: string }; client?: { platform?: string }; manifestVersion?: number }
}

const run = (command: string, args: string[]): string => {
  // Built server bundles can exceed Node's default 1 MiB pipe limit; retain an explicit finite audit bound.
  const result = spawnSync(command, args, { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.error ? (result.error as NodeJS.ErrnoException).code ?? 'spawn_error' : result.status}): ${result.stderr.trim().slice(-4000)}`)
  return result.stdout.trim()
}

export function auditPluginPackage(tarball: string, workspace = process.cwd()) {
  const absolute = resolve(tarball)
  const entries = run('tar', ['-tzf', absolute]).split('\n').filter(Boolean)
  const verboseEntries = run('tar', ['-tvzf', absolute]).split('\n')
  const dataCliEntry = verboseEntries.find(entry => entry.endsWith(' package/lib/data-cli.js'))
  if (!dataCliEntry || !/^-rwx/.test(dataCliEntry)) throw new Error('Plugin retained-data CLI is not executable')
  const forbidden = entries.filter(entry => /(^|\/)(?:\.env(?:\.|$)|\.artifacts(?:\/|$)|src(?:\/|$)|tests?(?:\/|$)|scripts?(?:\/|$)|design(?:\/|$)|docs?(?:\/|$)|业务数据(?:\/|$))|\.(?:sqlite(?:3)?|db|log)$/i.test(entry))
  if (forbidden.length) throw new Error(`Plugin package contains forbidden development or state files: ${forbidden.join(', ')}`)
  const allowed = entries.filter(entry => entry !== 'package/' && !/^package\/(?:lib(?:\/|$)|locale(?:\/|$)|prompts(?:\/|$)|skills(?:\/|$)|package\.json$|cordis\.patch\.yml$|README(?:\.[^/]*)?$|LICENSE(?:\.[^/]*)?$)/.test(entry))
  if (allowed.length) throw new Error(`Plugin package contains files outside its release allowlist: ${allowed.join(', ')}`)
  for (const required of ['package/package.json', 'package/cordis.patch.yml', 'package/lib/index.js', 'package/lib/index.d.ts', 'package/lib/client.js', 'package/lib/data-cli.js']) {
    if (!entries.includes(required)) throw new Error(`Plugin package is missing ${required}`)
  }
  const packageJson = run('tar', ['-xOf', absolute, 'package/package.json'])
  const manifest = JSON.parse(packageJson) as PackageManifest
  if (manifest.name !== 'deeptacit' || !manifest.version) throw new Error('Unexpected plugin package identity')
  if (manifest.main !== 'lib/index.js' || manifest.types !== 'lib/index.d.ts') throw new Error('Plugin entry points are not the built files')
  if (manifest.bin?.['deeptacit-data'] !== './lib/data-cli.js') throw new Error('Plugin retained-data CLI is not declared')
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml' || manifest.dsh.client?.platform !== 'web' || manifest.dsh.manifestVersion !== 1)
    throw new Error('Plugin package does not declare the expected DSH bundle and web client')
  const client = run('tar', ['-xOf', absolute, 'package/lib/client.js'])
  if (!/load\(\{\s*id:\s*["']deeptacit["']/.test(client)) throw new Error('Browser module id does not match deeptacit')
  for (const language of ['zh', 'en']) {
    const locale = JSON.parse(run('tar', ['-xOf', absolute, `package/locale/${language}.json`])) as { meta?: { title?: string } }
    if (locale.meta?.title !== 'DeepTacit') throw new Error('Plugin display metadata does not use DeepTacit')
  }
  const inspectable = entries.filter(entry => /\.(?:js|json|ya?ml|md|txt|d\.ts)$/i.test(entry))
  const absoluteWorkspace = resolve(workspace)
  for (const entry of inspectable) {
    const text = run('tar', ['-xOf', absolute, entry])
    if (text.includes(absoluteWorkspace) || /(?:^|["'\s])link:\/[^\s"']+/m.test(text)) throw new Error(`Plugin package leaks a development path in ${entry}`)
    if (/\bsk-[A-Za-z0-9_-]{20,}\b/.test(text)) throw new Error(`Plugin package appears to contain an API credential in ${entry}`)
  }
  const bytes = readFileSync(absolute)
  return {
    schema: 'deeptacit.plugin-package.v1',
    generatedAt: new Date().toISOString(),
    package: { name: manifest.name, version: manifest.version },
    tarball: basename(absolute),
    bytes: statSync(absolute).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    entries: entries.length,
    checks: {
      releaseAllowlist: true,
      requiredEntrypoints: true,
      dataCliExecutable: true,
      dshBundleMetadata: true,
      developmentPathLeak: false,
      obviousCredentialLeak: false,
    },
  }
}

export async function packageMain(args: string[]) {
  const { values } = parseArgs({ args, options: { output: { type: 'string' }, help: { type: 'boolean' } } })
  if (values.help) {
    process.stdout.write('Build and audit the installable DeepTacit plugin: --output <artifact-directory>\n')
    return
  }
  const output = resolve(values.output ?? '.artifacts/deeptacit-plugin-package')
  mkdirSync(output, { recursive: true, mode: 0o700 })
  run('pnpm', ['build'])
  const packed = run('pnpm', ['pack', '--pack-destination', output]).split('\n').at(-1)
  if (!packed) throw new Error('pnpm pack did not report a tarball')
  const tarball = resolve(output, basename(packed))
  const report = auditPluginPackage(tarball)
  const reportPath = join(output, 'package-report.json')
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  process.stdout.write(JSON.stringify({ tarball, report: reportPath, sha256: report.sha256 }) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await packageMain(process.argv.slice(2))
