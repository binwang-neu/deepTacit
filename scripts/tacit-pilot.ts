/** Real pilot commands enter a running shared host. No independent controller or model client. */
import { parseArgs } from 'node:util'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
const { values } = parseArgs({ options: { url: { type: 'string', default: 'http://127.0.0.1:4322' },
  input: { type: 'string' }, case: { type: 'string', default: 'ic-production' }, key: { type: 'string' },
  revision: { type: 'string', default: '0' }, output: { type: 'string' }, help: { type: 'boolean' } } })
if (values.help) {
  process.stdout.write('Shared pilot: --input <directory within approved input root> --key <stable command key> [--case ic-production] [--revision 0] [--url http://127.0.0.1:4322] [--output directory]. Set TACIT_HOST_TOKEN locally.\n')
} else {
  if (!values.input || !values.key || !process.env.TACIT_HOST_TOKEN) throw new Error('--input, --key and local TACIT_HOST_TOKEN are required')
  const url = new URL(values.url!)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash || url.pathname !== '/')
    throw new Error('The pilot requires the local shared host origin')
  const bootstrap = await fetch(new URL('/?token=' + encodeURIComponent(process.env.TACIT_HOST_TOKEN), url), { redirect: 'manual' })
  const cookie = bootstrap.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  await bootstrap.body?.cancel()
  if (!cookie) throw new Error('Harness browser authentication failed; obtain the current local launch token')
  const response = await fetch(new URL('/tacit/api/investigate', url), { method: 'POST', headers: {
    Cookie: cookie, Origin: url.origin, 'x-tacit-request': '1', 'Content-Type': 'application/json',
  }, body: JSON.stringify({ key: values.key, caseId: values.case, expectedRevision: Number(values.revision), directory: values.input,
    title: '集成电路—生产', objective: '根据一线聊天记录及关联材料恢复集成电路—生产业务上下文，形成事项理解、工作知识、具体成果、必要追问和证据记录。核读关联链接，记录无法读取项及其影响。',
    scope: '集成电路—生产；区分不同流程中的同编号事项、时间与更正', actor: '本地试点操作员' }) })
  const result = await response.json()
  if (!response.ok) throw new Error('Shared pilot command failed: ' + JSON.stringify(result))
  if (values.output) {
    const output = resolve(values.output); mkdirSync(output, { recursive: true, mode: 0o700 })
    writeFileSync(join(output, 'submission.json'), JSON.stringify({ runtime: 'superagent+harness', ...result, acceptance: 'pending' }, null, 2), { mode: 0o600 })
  }
  process.stdout.write(JSON.stringify({ ...result, progress: url.origin + '/?tacit=' + encodeURIComponent('/tacit/workbench?case=' + values.case!), acceptance: 'pending' }) + '\n')
}
