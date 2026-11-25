/** Compatibility command name; the standalone production runtime has been retired. */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostMain } from '../../scripts/tacit-host.ts'

export async function main(args: string[]): Promise<void> {
  if (args.includes('--project') || args.includes('--baseline') || args.includes('--read-browser'))
    throw new Error('独立执行器已退役。请使用 pnpm tacit:host --state <新的隔离目录>；旧数据须先显式迁移和对账，不能直接启动旧状态目录。')
  await hostMain(args)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n'); process.exitCode = 1 })
}
