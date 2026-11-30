import { observationCapability, type observations } from './observations.ts'
import type { feishuHistoryImports } from './feishu-history.ts'
import { randomUUID } from 'node:crypto'
import type { WorkCase } from '../model.ts'
import type { Runtime } from '../../app/runtime.ts'
import { KV } from '../../kv.ts'
import { escape as e } from '../page.ts'
import { workbenchDocument } from '../workbench-style.ts'
import { feishuConnectionStatus, connectionReadinessIssue, connectionTestText, ownedConnectionTest, connectionSource, verifiedConnections } from './feishu-connection.ts'

export const FEISHU_CONNECTION = '/tacit/connections/feishu'
const hidden = (name: string, value: unknown) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'
/** Case cards and the connection guide edit the same installation-level group rules. */
export function groupReception(runtime: Runtime, token: string, caseId: string, step?: string) {
  const source = runtime.store.settings().sources.feishu
  const config = source?.config as { otherChats?: string; chats?: { chatId: string; listen: string }[] } | undefined
  const groups = runtime.store.get(KV.sources.labels('feishu')) ?? {}
  const revision = runtime.store.blockRevision('source:feishu')
  return (chatId: string, name: string) => {
    const existing = config?.chats?.find(chat => chat.chatId === chatId)
    if (!groups[chatId] && !existing) return ''
    const choices = { default: config?.otherChats === 'mentions' ? '默认（仅 @）' : '不接收', mentions: '仅 @', all: '全部消息' }
    const current = existing?.listen ?? 'default'
    const disabled = !token || !source?.enabled
    return '<form class="fc-reception" data-group-reception method="post" action="' + FEISHU_CONNECTION + '/reception" aria-label="' + e(name) + '的群接收方式">' +
      hidden('case', caseId) + hidden('chat', chatId) + hidden('revision', revision) + hidden('token', token) + (step ? hidden('step', step) : '') +
      '<span>群消息</span><div role="group" aria-label="接收方式">' + Object.entries(choices).map(([value, label]) =>
        '<button type="submit" name="listen" value="' + value + '" aria-pressed="' + (current === value) + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>').join('') +
      '</div>' + (!source?.enabled ? '<small>飞书来源已关闭</small>' : '') + '</form>'
  }
}
export function feishuConnectionPage(runtime: Runtime, token: string, owner: string, params: URLSearchParams, error = '', notice = '', current?: WorkCase,
  canManageGroups = true, watches: ReturnType<typeof observations> = [], history?: ReturnType<ReturnType<typeof feishuHistoryImports>['publicStatus']>) {
  const state = feishuConnectionStatus(runtime), step = ['1', '2', '3'].includes(params.get('step') ?? '') ? params.get('step')! : '1'
  const caseId = params.get('case') ?? '', mode = params.get('mode') === 'group' ? 'group' : 'private', chatId = params.get('chat') ?? ''
  const path = (next: string, extra: Record<string, string> = {}) => FEISHU_CONNECTION + '?' + new URLSearchParams({ ...(caseId ? { case: caseId } : {}), step: next, mode, ...(chatId ? { chat: chatId } : {}), ...extra })
  const form = (action: string, body: string) => '<form method="post" action="' + FEISHU_CONNECTION + '/' + action + '">' + hidden('token', token) + hidden('case', caseId) + hidden('step', step) + body + '</form>'
  const bindForm = (testId: string) => {
    const test = ownedConnectionTest(runtime, testId, owner), capability = observationCapability(runtime, test.received!.chatId)
    const watch = watches.find(item => item.value.chatId === test.received!.chatId)?.value
    const receiving = watch?.state === 'active'
    const fixed = !!(watch && watch.state !== 'pending')
    return '<form method="post" action="' + FEISHU_CONNECTION + '/bind" data-tacit-feishu-bind>'
    + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', current!.id) + hidden('expectedRevision', current!.revision) + hidden('testId', testId)
    + '<label class="fc-choice" data-feishu-observe="' + e(test.received!.chatId) + '"><input type="checkbox" name="observe" value="true"'
    + (receiving || watch?.state === 'pending' ? ' checked' : '') + (fixed || !capability.ready ? ' disabled' : '')
    + '><span>' + (receiving ? '持续收件已开启' : '持续接收此会话的新消息') + '</span></label>'
    + (watch?.state === 'paused' ? '<p>持续收件已暂停，可在事项的持续收件设置中恢复。</p>'
      : watch?.state === 'disconnected' ? '<p>持续收件已断开，可在事项的持续收件设置中重新开启。</p>'
      : capability.ready ? '' : '<p>' + e(capability.reason) + ' 本次仍可读取官方可访问的历史。</p>')
    + '<p>历史材料在后台读取，范围以飞书实际返回为准。</p><button type="submit">' + (watch ? '重新读取历史材料' : '添加到当前事项并读取') + '</button></form>'
  }
  const badge = (ok: boolean, yes: string, no: string) => '<span class="fc-badge ' + (ok ? 'ready' : '') + '">' + (ok ? yes : no) + '</span>'
  const checks = '<ul class="fc-checks"><li>应用身份' + badge(state.configured, state.name, '尚未配置') + '</li><li>消息接收连接' + badge(state.enabled && state.eventReady, '连接就绪', '尚未就绪') + '</li><li>服务端材料读取' + badge(state.reader === 'matching', '与接收应用一致', ({ missing: '未配置读取凭据', invalid: '配置无效，请管理员核对', different: '应用身份不一致', matching: '' })[state.reader]) + '</li></ul>'
  let body = ''
  if (step === '1') {
    const configure = form('application', hidden('revision', state.revision) +
      '<label>App ID<input name="appId" autocomplete="off" required pattern="cli_[A-Za-z0-9]{4,180}" placeholder="cli_…" value="' + e(params.get('appId') ?? state.appId) + '"></label>' +
      '<label>App Secret<input name="appSecret" type="password" autocomplete="new-password" required minlength="8" maxlength="2048" placeholder="粘贴应用密钥"></label>' +
      '<p class="fc-field-help">在飞书开放平台 → 你的应用 → 凭证与基础信息中获取。密钥仅保存到服务端私有凭据文件，不进入对话或材料。</p>' +
      '<details><summary>高级：服务端程序路径</summary><label>官方 lark-cli 绝对路径（通常留空）<input name="cli" autocomplete="off" placeholder="自动查找已安装程序" value="' + e(params.get('cli') ?? '') + '"></label><p>未安装时，由管理员按 <a href="https://github.com/larksuite/cli" target="_blank" rel="noreferrer">官方安装说明</a> 安装；不需要手动创建脚本或修改 .env。</p></details>' +
      (state.configured ? '<label class="fc-choice"><input type="checkbox" name="replace" value="true" required> 我确认更新当前应用连接</label><p>当前服务共用一个飞书应用。切换应用后需重新选择接收范围、完成收件测试；已有材料和历史记录保留。正在运行任务时不会切换。</p>' : '') +
      '<button type="submit">检查并保存应用 →</button>')
    body = '<h2>' + (state.configured ? '飞书应用已配置' : '连接你的飞书应用') + '</h2>' +
      (state.configured ? '<div class="fc-application"><b>' + e(state.name) + '</b><span>' + e(state.appId) + '</span></div>' + checks +
        '<div class="fc-actions fc-connection-actions"><a class="button" href="' + e(path('2')) + '">设置接收范围 →</a><a class="button secondary" href="' + e(path('3')) + '">测试收件</a>' +
        form('check', '<button type="submit" class="secondary">检查官方认证</button>') + '</div><details' + (error && params.has('appId') ? ' open' : '') + '><summary>更换应用或更新密钥</summary>' + configure + '</details>' :
        '<p>准备好企业自建应用的两项凭据，即可在这里连接。还没有应用？<a class="button secondary" href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">前往飞书开放平台创建 →</a></p>' + configure) +
      '<details' + (!state.configured ? ' open' : '') + '><summary>在飞书开放平台完成这 3 项设置</summary><ol><li><b>启用机器人</b>：在应用能力中添加机器人，并设置可见范围，让使用者能在飞书找到应用。</li><li><b>申请消息权限并发布</b>：私聊需接收单聊消息（<code>im:message.p2p_msg:readonly</code>）；消息补读和附件还需相应的消息读取及资源权限（<code>im:message:readonly</code>、<code>im:resource</code>）。读取群历史需申请 <code>im:message.group_msg</code>；仅有 @ 消息权限不能读取群历史。群消息按实际用途申请 @ 或全群权限。以开放平台当前权限说明及企业审批为准。</li><li><b>订阅消息事件</b>：在“事件与回调”选择长连接，添加 <code>im.message.receive_v1</code>，发布版本并完成审批。若平台要求先建立连接，可先在此保存凭据，再返回平台完成订阅。</li></ol><p>官方认证只验证应用身份；实际可接收的消息，以及图片、附件读取能力，分别以收件和资源读取测试为准。</p></details>' +
      '<p><a class="button secondary" data-tacit-source-settings href="' + e(path('2')) + '">机器人与其他接收设置 →</a></p>'
  } else if (step === '2') {
    const labels = runtime.store.get(KV.sources.labels('feishu')) ?? {}
    body = '<h2>选择从哪里接收消息</h2><p>私聊不需要消息 ID。业务群只列出应用实际可见的群，选择后仍须通过收件测试。</p>' +
      form('scope', hidden('revision', state.revision) + '<label class="fc-choice"><input type="radio" name="mode" value="private"' + (mode === 'private' ? ' checked' : '') + '> 接收发给应用的私聊</label><p>在飞书搜索“' + e(state.name) + '”，打开应用，直接发送或转发业务知识。</p>' +
        '<label class="fc-choice"><input type="radio" name="mode" value="group"' + (mode === 'group' ? ' checked' : '') + '> 连接业务群</label><label>机器人已加入的群<select name="chat"><option value="">请选择业务群</option>' + Object.entries(labels).map(([id, name]) => '<option value="' + e(id) + '"' + (id === chatId ? ' selected' : '') + '>' + e(name) + '</option>').join('') + '</select></label>' +
        '<p>如果列表为空，先把机器人加入群，再刷新。此处新增群默认只接收 @ 机器人的消息；要接收普通群消息，请在上方选择“全部消息”，并确认机器人拥有全群消息权限。</p><button type="submit">保存范围，开始收件测试 →</button>') +
      form('refresh', '<button type="submit" class="secondary">刷新可见群</button>') + '<p><a class="button secondary" href="' + e(path('1')) + '">← 上一步</a></p>'
  } else {
    let test
    try { if (params.get('test')) test = ownedConnectionTest(runtime, params.get('test')!, owner) } catch { /* No receipt from another operator. */ }
    body = '<h2>确认消息确实收到</h2><p>测试仅验证消息接收，不发起调查。只有本次测试之后收到的专用文本才计为成功。</p>'
    if (!test) body += connectionReadinessIssue(state)
      ? '<p role="status" class="notice">' + e(connectionReadinessIssue(state)) + '</p><a class="button secondary" href="' + e(path('3')) + '">刷新连接状态</a><p><a class="button secondary" href="' + e(path('1')) + '">查看应用连接与设置指引 →</a></p>'
      : form('test', hidden('mode', mode) + hidden('chat', chatId) + '<button type="submit">生成测试文本</button>')
    else if (!test.received) body += '<p>请在飞书' + (test.mode === 'private' ? '私聊“' + e(state.name) + '”' : '所选业务群中 @ 机器人') + '，发送下面完整文本：</p><pre class="fc-test-text">' + e(connectionTestText(test)) + '</pre><p>10 分钟内有效。发送后点击“检查是否收到”。请勿发送密码或密钥。</p><div class="fc-actions"><a class="button" href="' + e(path('3', { test: test.id })) + '">检查是否收到</a>' + (Date.now() > Date.parse(test.expiresAt) ? form('test', hidden('mode', mode) + hidden('chat', chatId) + '<button type="submit" class="secondary">重新生成测试</button>') : '') + '</div>'
    else {
      let usable = false, reason = ''
      try { connectionSource(runtime, test.id, owner); usable = true } catch (error) { reason = error instanceof Error ? error.message : '连接条件变化，请重新检查' }
      body += '<div class="fc-success"><b>已收到本次测试消息</b><p>' + e(new Date(test.received.receivedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })) + '</p></div><ul class="fc-checks"><li>文字收件' + badge(true, '已验证', '') + '</li><li>图片与附件读取<span class="fc-badge">尚未测试</span></li><li>业务内容理解<span class="fc-badge">尚未调查</span></li></ul><p>当前只确认应用实际收到的消息。机器人入群或收到私聊，不代表能回溯全部历史；图片和附件还需实际取得原件后核读。</p>' +
        (usable && current ? bindForm(test.id) : usable ? '<p><a class="button" data-tacit-feishu-use="' + e(test.id) + '" href="/tacit/workbench?' + e(new URLSearchParams({ ...(caseId ? { case: caseId } : {}), connection: test.id })) + '">用作这次委托的信息源 →</a></p><p>返回后写下业务目标，将读取这个会话中官方接口实际可访问的业务消息及转发内容，连接测试不会作为业务材料。你还可以选择持续接收新消息。接入不会替你恢复暂停的工作。</p>' : '<p role="status" class="notice">收件已验证，但暂不能作为持续调查来源：' + e(reason) + '</p><a class="button secondary" href="' + e(path('1')) + '">返回检查读取配置 →</a>')
    }
    body += '<p><a class="button secondary" href="' + e(path('2')) + '">← 调整接收范围</a></p>'
  }
  const labels = runtime.store.get(KV.sources.labels('feishu')) ?? {}
  const renderReception = groupReception(runtime, canManageGroups ? token : '', caseId, step)
  const groupNames = new Map(state.chats.map(chat => [chat.chatId, chat.name || chat.chatId]))
  for (const [id, name] of Object.entries(labels)) groupNames.set(id, name)
  const reception = state.configured && step !== '3' && groupNames.size ? '<section class="fc-groups"><h2>群消息接收方式</h2><p>群消息仅作资料收集，@ 机器人也不会触发回复或工单。接收方式对使用该机器人的所有事项生效。</p>' +
    [...groupNames].map(([id, name]) => '<div class="fc-group"><strong>' + e(name) + '</strong>' + renderReception(id, name) + '</div>').join('') + '</section>' : ''
  const ready = current && !params.get('test') ? verifiedConnections(runtime, owner) : []
  const existing = ready.length ? '<section class="fc-success"><h2>添加已验证的飞书会话</h2><p>加入事项：' + e(current!.title) + '</p>'
    + ready.map(test => '<section><h3>' + e(test.mode === 'group' ? labels[test.received!.chatId] ?? '已验证业务群' : '已验证飞书私聊') + '</h3>' + bindForm(test.id) + '</section>').join('') + '</section>' : ''
  const progress = history ? '<div class="fc-success" data-feishu-history="' + e(FEISHU_CONNECTION + '/history-status?' + new URLSearchParams({ case: caseId }))
    + '" data-phase="' + e(history.phase) + '"><b>' + e(groupNames.get(history.chatId) ?? '飞书会话') + '</b><p role="status" data-feishu-history-text>'
    + e(history.text) + '</p><p data-feishu-history-receiving' + (history.receiving ? '' : ' hidden') + '>持续收件已开启。</p></div>' : ''
  return workbenchDocument('DeepTacit · 连接飞书', '<section class="fc-page"><header><a class="button secondary" data-tacit-connection-close href="/tacit/workbench' + (caseId ? '?' + e(new URLSearchParams({ case: caseId, view: 'materials' })) : '') + '">← 返回工作台</a><span>信息来源 / 飞书</span></header><h1>连接飞书</h1><nav aria-label="飞书接入步骤">' + ['应用连接', '接收范围', '收件测试'].map((name, index) => '<a class="button secondary" href="' + e(path(String(index + 1))) + '"' + (step === String(index + 1) ? ' aria-current="step"' : '') + '><span>' + (index + 1) + '</span>' + name + '</a>').join('') + '</nav>' + progress + (notice ? '<div class="fc-success" role="status">' + e(notice) + '<p><a class="button secondary" href="' + e(path('1')) + '">刷新连接状态</a></p></div>' : '') + (error ? '<p role="alert" class="notice">' + e(error) + '</p>' : '') + reception + existing + '<article>' + body + '</article></section>')
    .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-tacit-surface>')
}
