import type { Runtime } from '../../app/runtime.ts'
import type { ReceiveResult, Trigger } from '../../core/index.ts'
import { feishuKind } from '../../sources/feishu.ts'
import { receiveConnectionTest } from './feishu-connection.ts'
import { recordObservedTrigger } from './observations.ts'
import type { DomainRepository } from './repository.ts'

export function isFeishuGroup(trigger: Pick<Trigger, 'source' | 'meta'>): boolean {
  return trigger.source === 'feishu' && trigger.meta.direct !== true
}

/** Called inside the Engine intake transaction for both live and recovered messages. */
export function collectFeishuGroup(runtime: Runtime, repository: DomainRepository, trigger: Trigger): ReceiveResult {
  const scope = runtime.sources.scope(trigger)
  if (!scope.listened || (!scope.observed && trigger.meta.mentioned !== true)) return 'filtered'
  repository.assertWritable()
  if (receiveConnectionTest(runtime, trigger)) return 'stored'
  const existing = runtime.store.triggers.get(trigger.id)
  // Re-delivery may carry an edit or reach an observation that was added since the original message.
  runtime.store.triggers.save(trigger)
  recordObservedTrigger(runtime, repository, trigger)
  return existing ? 'duplicate' : 'stored'
}

const groupHelp = { zh: '群消息仅作资料收集。“仅 @”收集提及机器人的消息，“全部消息”收集机器人有权读取的群消息。', en: 'Group messages are collected as material. Choose bot mentions or all accessible messages.' }
const channel = feishuKind.channel!
export const tacitFeishuKind: typeof feishuKind = {
  ...feishuKind,
  description: { zh: '按群收集飞书消息。私聊接收可单独设置。', en: 'Collect Feishu group messages. Direct messages are configured separately.' },
  fields: feishuKind.fields.map(field => ['chats', 'otherChats'].includes(field.key) ? { ...field, hint: groupHelp } : field),
  policy: { ...feishuKind.policy!,
    fields: feishuKind.policy!.fields.filter(field => field.key !== 'bots'),
    explicit: { zh: '允许名单内的用户可以在已启用的私聊中发起请求。群消息仅作资料收集。', en: 'Listed users can make requests in enabled direct chats. Group messages are collected as material.' },
    rows: config => feishuKind.policy!.rows!(config).filter(row => row.id === 'direct') },
  channel: {
    ...channel,
    allowed: (address, config) => address.direct === 'true' && config.directMessages,
    send: (host, message) => message.channel.address.direct === 'true' ? channel.send(host, message) : Promise.resolve('gone'),
  },
}
