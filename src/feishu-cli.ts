/** Compiled host credential bridge, invoked only by a managed Source wrapper. */
import { runManagedFeishuCli } from './infra/feishu-cli.ts'
import { LinkFailure } from './tacit/execution/link-network.ts'
const [state, ref, ...args] = process.argv.slice(2)
try {
  if (!state || !ref) throw new Error('Missing private reference')
  process.exitCode = await runManagedFeishuCli(state, ref, args)
} catch (error) {
  const stage = error instanceof LinkFailure ? error.stage : 'configuration'
  console.error('Feishu CLI connection failed [' + stage + ']; ' + (stage === 'authorization' ? 'check application authorization' : stage === 'connect' || stage === 'proxy' || stage === 'dns' ? 'network unavailable; retry connection' : 'check private server configuration'))
  process.exitCode = 1
}
