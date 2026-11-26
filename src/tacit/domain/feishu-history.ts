import type { Runtime } from '../../app/runtime.ts'
import { KV } from '../../kv.ts'
import { LinkFailure } from '../execution/link-network.ts'
import type { DomainCommands } from './commands.ts'
import { caseIsStopped } from './case-control-state.ts'
import { currentDelegation } from './delegation.ts'
import { connectionSource } from './feishu-connection.ts'
import { connectReadObservation, observations } from './observations.ts'
import { domainDigest, type DomainRepository } from './repository.ts'

export interface FeishuHistoryReceipt {
  chatId: string
  phase: 'verifying' | 'loading' | 'parsing' | 'complete' | 'failed'
  processed?: number
  total?: number
  materialCount?: number
  detail?: string
}

export function feishuHistoryRunning(receipt?: FeishuHistoryReceipt) {
  return receipt?.phase === 'verifying' || receipt?.phase === 'loading' || receipt?.phase === 'parsing'
}

export function feishuHistoryText(receipt: FeishuHistoryReceipt) {
  if (receipt.phase === 'verifying') return '正在核对飞书原消息。'
  if (receipt.phase === 'loading') return receipt.total === undefined ? '正在获取可访问的历史消息目录。'
    : '正在读取历史消息和附件，已处理 ' + receipt.processed + ' / ' + receipt.total + ' 条。'
  if (receipt.phase === 'parsing') return '历史消息已取回，正在解析并保存材料。'
  if (receipt.phase === 'complete') return '历史读取完成，本次处理 ' + receipt.materialCount + ' 份材料。' + (receipt.detail ?? '')
  return '历史读取未完成。' + (receipt.detail ?? '')
}

const historyAuthorizationChanged = '事项或飞书来源授权已变化，请重新检查接收设置。'

/** Tracks the explicit operator import while the existing material command runs. */
export function feishuHistoryImports(runtime: Runtime, repository: DomainRepository, commands: DomainCommands) {
  const running = new Set<string>()
  const keyFor = (caseId: string, key: string) => domainDigest([caseId, key])
  const status = (caseId: string) => {
    const id = runtime.store.get(KV.feishu.latestHistoryImport(caseId))
    const receipt = id ? runtime.store.get(KV.feishu.historyImport(id)) : undefined
    if (receipt && feishuHistoryRunning(receipt) && !running.has(caseId))
      return { ...receipt, phase: 'failed' as const, detail: '服务中断了上次读取。可重新提交，已保存的原件会复用。' }
    return receipt
  }
  return {
    status,
    submitted: (caseId: string, key: string) => !!runtime.store.get(KV.feishu.historyImport(keyFor(caseId, key))),
    start(input: { caseId: string; key: string; source: string; actor: string; owner: string; testId: string; observe: boolean }) {
      const { caseId, key, source, testId, owner } = input
      const id = keyFor(caseId, key), chatId = source.split(':')[1]!
      if (running.has(caseId) || runtime.store.get(KV.feishu.historyImport(id))) return
      const appId = runtime.deployment?.feishu?.appId
      const admit = () => {
        const delegation = currentDelegation(repository, caseId), current = repository.latest(caseId, caseId)
        const mandateId = (current?.value as { mandateId?: string } | undefined)?.mandateId
        if (caseIsStopped(repository, caseId) || delegation?.value.state !== 'active' || !delegation.value.sourceInputs.includes(source)
          || !repository.mandate(delegation.value.mandateId)?.active || !repository.mandate(mandateId ?? '')?.active
          || runtime.deployment?.feishu?.appId !== appId || connectionSource(runtime, testId, owner) !== source)
          throw new Error(historyAuthorizationChanged)
      }
      const save = (phase: FeishuHistoryReceipt['phase'], values: Partial<FeishuHistoryReceipt> = {}) =>
        runtime.store.set(KV.feishu.historyImport(id), { chatId, phase, ...values })
      running.add(caseId)
      try {
        runtime.store.atomic(() => { save('verifying'); runtime.store.set(KV.feishu.latestHistoryImport(caseId), id) })
      } catch (error) { running.delete(caseId); throw error }
      const signal = AbortSignal.any([runtime.lifetime ?? new AbortController().signal, AbortSignal.timeout(30 * 60_000)])
      void (async () => {
        let detail = ''
        try {
          admit()
          const result = await commands.updateMaterials({ key: 'feishu-bind-read-' + key, caseId, directory: source, actor: input.actor,
            expectedRevision: repository.latest(caseId, caseId)!.revision }, signal, {
            admit,
            feishuHistory: {
              verified: () => {
                admit()
                if (input.observe) connectReadObservation(runtime, repository, caseId, source, testId)
                save('loading')
              },
              messages: (processed, total) => save('loading', { processed, total }),
              coverage: result => {
                if (result.permissionRequired) detail = '飞书应用缺少群历史读取权限（im:message.group_msg）。'
                else if (result.failedMessages) detail = result.failedMessages + ' 条消息未取得，原因见信息源记录。'
                if (result.partial && !result.permissionRequired) detail += '历史覆盖以本次实际取得的范围为准。'
              },
              parsing: () => save('parsing'),
            },
          })
          save('complete', { materialCount: result.materialCount, detail })
        } catch (error) {
          const message = error instanceof Error ? error.message : ''
          const reason = signal.aborted ? '读取超时或服务已停止，可重新提交。'
            : message === historyAuthorizationChanged || message.startsWith('该会话的飞书历史') ? message
            : error instanceof LinkFailure && error.stage === 'authorization' ? '飞书未允许读取这条原消息，请核对应用权限和机器人是否仍在会话中。'
            : error instanceof LinkFailure && ['connect', 'dns', 'proxy'].includes(error.stage) ? '连接飞书官方接口失败，请检查网络后重试。'
            : '材料准备失败，请检查飞书连接或稍后重试。'
          if (!runtime.lifetime?.aborted) save('failed', { detail: reason })
        } finally { running.delete(caseId) }
      })().catch(() => { /* Store shutdown interrupts the receipt; the next host exposes it as failed. */ })
    },
    publicStatus(caseId: string) {
      const receipt = status(caseId)
      if (!receipt) return null
      const watch = observations(repository, caseId).find(item => item.value.chatId === receipt.chatId)
      return { phase: receipt.phase, text: feishuHistoryText(receipt), chatId: receipt.chatId, receiving: watch?.value.state === 'active' }
    },
  }
}
