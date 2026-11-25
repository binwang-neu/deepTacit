import { test, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publicGet, publicAddress, syntheticAddress, feishuAuthPost } from '../src/tacit/execution/link-network.ts'
import { readLink, browserContentState } from '../src/tacit/execution/links.ts'
import { serverLinkOptions, linkRetry } from '../src/tacit/domain/link-access.ts'
import { attachmentCandidates } from '../src/tacit/domain/attachments.ts'
const signal = () => new AbortController().signal
const allowed = (url: URL) => url.hostname.endsWith('.feishu.cn')
const addresses = async () => ['8.8.8.8']

test('login redirects and editor loading controls never count as business body', () => {
  expect(browserContentState('https://account.wps.cn/passport/singlesso?cb=x', '')).toBe('authorization')
  expect(browserContentState('https://a.feishu.cn/sheets/abc', '菜单\n筛选\nA1')).toBe('shell')
  expect(browserContentState('https://a.feishu.cn/docx/abc', '申请权限')).toBe('authorization')
  expect(browserContentState('https://a.feishu.cn/docx/abc', '范围：本轮实际参验者\n记录按批汇合')).toBe('content')
  expect(browserContentState('https://open.feishu.cn/document/read', '本文介绍权限不足的错误处理与申请权限步骤。'.repeat(100))).toBe('content')
})

test('synthetic IPv4 and mapped IPv6 never become public destinations', () => {
  for (const ip of ['198.18.0.1', '198.19.1.2', '::ffff:0:c612:c3', '::ffff:c613:42', '::ffff:198.18.0.1']) {
    expect(syntheticAddress(ip)).toBe(true); expect(publicAddress(ip)).toBe(false)
  }
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.1.1', '2002:a00:1::', '2001:db8::1']) expect(publicAddress(ip)).toBe(false)
})

test('private DNS is rejected before transport, including redirect targets and mixed answers', async () => {
  const transport = vi.fn(async () => new Response('body'))
  for (const ips of [['198.18.0.5'], ['8.8.8.8', '127.0.0.1']])
    await expect(publicGet('https://a.feishu.cn/docx/a', signal(), { transport, addresses: async () => ips }, allowed)).rejects.toMatchObject({ stage: 'dns', category: 'dns_non_public' })
  expect(transport).not.toHaveBeenCalled()
  const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://127.0.0.1/private' } }))
  await expect(publicGet('https://a.feishu.cn/docx/a', signal(), { transport: redirect, addresses }, allowed)).rejects.toMatchObject({ stage: 'policy' })
  expect(redirect).toHaveBeenCalledTimes(1)
})

test('redirects are bounded and bearer credentials cannot cross origins', async () => {
  const transport = vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://b.feishu.cn/docx/b' } }))
  await expect(publicGet('https://a.feishu.cn/docx/a', signal(), { transport, addresses }, allowed, { Authorization: 'Bearer private-synthetic' }))
    .rejects.toMatchObject({ category: 'credential_redirect_rejected' })
  expect(transport).toHaveBeenCalledTimes(1)
  transport.mockClear()
  await expect(publicGet('https://a.feishu.cn/docx/a', signal(), { transport, addresses }, allowed)).rejects.toMatchObject({ category: 'redirect_limit' })
  expect(transport).toHaveBeenCalledTimes(5)
})

test('official API uses only the server token and preserves partial parsing and permission diagnostics', async () => {
  const token = 'syntheticPrivateFeishuCredential'
  const transport = vi.fn(async (_url, init) => {
    expect(init.headers.Authorization).toBe('Bearer ' + token)
    return Response.json({ code: 0, data: { items: [{ block_id: 'p1', block_type: 2, text: { elements: [{ text_run: { content: '业务依据 ' + token } }] } }, { block_id: 'image', block_type: 27 }] } })
  })
  const result = await readLink('https://a.feishu.cn/docx/abc', { profile: '/unused', token, transport, addresses }, signal())
  expect(transport).toHaveBeenCalledTimes(1)
  expect(String(transport.mock.calls[0]![0])).toMatch(/^https:\/\/open.feishu.cn\/open-apis\/docx/)
  expect(result).toMatchObject({ coverage: 'partial', method: 'feishu-official-read-api' })
  expect(JSON.stringify(result)).not.toContain(token)
  const denied = await readLink('https://a.feishu.cn/docx/abc', { profile: '/unused', token, addresses,
    transport: async () => new Response(null, { status: 403 }) }, signal())
  expect(denied.coverage).toBe('permission_required')
  expect(denied.diagnostics).toContainEqual(expect.objectContaining({ stage: 'authorization', requiresChange: 'authorization' }))
})

test('application credentials exchange only at the pinned official endpoint and never enter source results', async () => {
  const app = { id: 'synthetic-app-test', secret: 'synthetic-secret-test' }, token = 'synthetic-tenant-token-test'
  const transport = vi.fn(async (url, init) => {
    if (init.method === 'POST') {
      expect(String(url)).toBe('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal')
      expect(JSON.parse(String(init.body))).toEqual({ app_id: app.id, app_secret: app.secret })
      return Response.json({ code: 0, tenant_access_token: token, expire: 7200 })
    }
    expect(init.headers.Authorization).toBe('Bearer ' + token)
    return Response.json({ code: 0, data: { items: [{ block_id: 'p', block_type: 2, text: { elements: [{ text_run: { content: '正文 ' + token + app.secret + app.id } }] } }] } })
  })
  for (let i = 0; i < 2; i++) {
    const result = await readLink('https://a.feishu.cn/docx/app-test', { profile: '/unused', app, transport, addresses }, signal())
    expect(result.coverage).toBe('complete')
    for (const secret of [token, app.id, app.secret]) expect(JSON.stringify(result)).not.toContain(secret)
  }
  expect(transport.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1)
  const redirect = vi.fn(async () => new Response(null, { status: 307, headers: { Location: 'https://evil.feishu.cn/' } }))
  await expect(feishuAuthPost('open.feishu.cn', '{}', signal(), { addresses, transport: redirect })).rejects.toMatchObject({ category: 'auth_redirect_rejected' })
  expect(redirect).toHaveBeenCalledTimes(1)
  await expect(feishuAuthPost('open.feishu.cn', '{}', signal(), { addresses: async () => ['198.18.0.1'], transport: redirect })).rejects.toMatchObject({ category: 'dns_non_public' })
  expect(redirect).toHaveBeenCalledTimes(1)
})

test('private application config changes acquisition generation without exposing credentials in metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'feishu-app-config-')), path = join(root, '.env')
  try {
    writeFileSync(path, 'FEISHU_APP_ID=synthetic-app\nFEISHU_APP_SECRET=synthetic-secret\n', { mode: 0o600 })
    const first = serverLinkOptions(root, { TACIT_LINK_PROXY: 'direct' }, path)
    expect(first.options.app).toEqual({ id: 'synthetic-app', secret: 'synthetic-secret' })
    writeFileSync(path, 'FEISHU_APP_ID=synthetic-app\nFEISHU_APP_SECRET=changed-secret\n')
    expect(serverLinkOptions(root, { TACIT_LINK_PROXY: 'direct' }, path).generation).not.toBe(first.generation)
    chmodSync(path, 0o644)
    expect(() => serverLinkOptions(root, {}, path)).toThrow(/private configuration/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('meeting/account/production links and embedded credentials do not gain acquisition permission', async () => {
  for (const url of ['https://vc.feishu.cn/j/123', 'https://applink.feishu.cn/client/message/link/open?token=abc', 'https://47.97.226.178:8443/', 'https://example.com/private']) {
    const transport = vi.fn()
    const result = await readLink(url, { profile: '/unused', browser: false, transport, addresses }, signal())
    expect(result.regions).toEqual([]); expect(result.diagnostics?.[0]?.stage).toBe('policy'); expect(transport).not.toHaveBeenCalled()
  }
})

test('known failures recover only on changed conditions or bounded delay; unknown is never auto-retried', () => {
  const failed = { sourceId: 's', url: 'https://a.feishu.cn/docx/a', state: 'recorded' as const, coverage: 'unreadable', generation: 'g1', attemptNumber: 1, at: new Date(0).toISOString(),
    diagnostics: [{ stage: 'connect' as const, category: 'https_connection_failed', retryable: true, requiresChange: 'configuration' as const, impact: 'local' }] }
  expect(linkRetry(failed, 'g1', 1000).attempt).toBe(false)
  expect(linkRetry(failed, 'g1', 61000).attempt).toBe(true)
  expect(linkRetry({ ...failed, attemptNumber: 3 }, 'g1', 61000).attempt).toBe(false)
  expect(linkRetry(failed, 'g2', 1000).attempt).toBe(true)
  expect(linkRetry({ ...failed, attemptNumber: 5 }, 'g2', 61000).attempt).toBe(false)
  expect(linkRetry({ ...failed, state: 'unknown' }, 'g2', 61000).attempt).toBe(false)
  expect(linkRetry({ ...failed, coverage: 'complete' }, 'g2', 61000).attempt).toBe(false)
  expect(linkRetry({ ...failed, coverage: 'partial', diagnostics: [] }, 'g1', 61000).attempt).toBe(false)
})

test('partial business snapshots remain stable during independent review despite transient subresource errors', () => {
  const partial = { sourceId: 's', url: 'https://a.feishu.cn/docx/a', state: 'recorded' as const, coverage: 'partial',
    generation: 'g1', attemptNumber: 1, at: new Date(0).toISOString(), materialId: 'fixed-original',
    diagnostics: [{ stage: 'dns' as const, category: 'dns_resolution_failed', retryable: true, requiresChange: 'configuration' as const, impact: 'optional resource unavailable' }] }
  expect(linkRetry(partial, 'g1', 3600000)).toEqual({ attempt: false, reason: 'partial_snapshot_reused' })
  expect(linkRetry(partial, 'g2', 3600000)).toEqual({ attempt: true, reason: 'access_conditions_changed' })
  expect(linkRetry({ ...partial, state: 'unknown' }, 'g2', 3600000).attempt).toBe(false)
})

test('credential references are private and not exposed in durable generation metadata', () => {
  const root = mkdtempSync(join(tmpdir(), 'tacit-link-secret-'))
  try {
    const path = join(root, 'credential'); writeFileSync(path, 'synthetic-private-credential', { mode: 0o600 })
    const config = serverLinkOptions(root, { TACIT_FEISHU_TOKEN_FILE: path, TACIT_LINK_PROXY: 'direct' }, join(root, 'missing.env'))
    expect(config.options.token).toBe('synthetic-private-credential'); expect(config.generation).toMatch(/^[a-f0-9]{64}$/)
    writeFileSync(path, 'new-synthetic-private-credential')
    expect(serverLinkOptions(root, { TACIT_FEISHU_TOKEN_FILE: path, TACIT_LINK_PROXY: 'direct' }, join(root, 'missing.env')).generation).not.toBe(config.generation)
    chmodSync(path, 0o644)
    expect(() => serverLinkOptions(root, { TACIT_FEISHU_TOKEN_FILE: path }, join(root, 'missing.env'))).toThrow(/private regular file/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('same attachment filename preserves separate version candidates and never follows symlinks', () => {
  const root = mkdtempSync(join(tmpdir(), 'tacit-attachment-'))
  try {
    for (const [folder, text] of [['a', '版本1'], ['b', '版本2']]) { mkdirSync(join(root, folder!)); writeFileSync(join(root, folder!, '验收报告样例.docx'), text!) }
    symlinkSync(join(root, 'a'), join(root, 'linked'))
    const result = attachmentCandidates(root, '验收报告样例.docx')
    expect(result).toHaveLength(2); expect(new Set(result.map(item => item.hash)).size).toBe(2)
    expect(result.every(item => item.identity === 'unverified')).toBe(true)
    expect(attachmentCandidates(root, '未取得原报告.pdf')).toEqual([])
    expect(attachmentCandidates(root, '质量一致性检验')).toEqual([])
    writeFileSync(join(root, '集成电路生产全流程图-v44.html'), '<html>原件候选，获取不执行网页脚本</html>')
    expect(attachmentCandidates(root, '集成电路生产全流程图-v44.html')).toHaveLength(1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('configured proxy failures are diagnosed without exposing its credentials or connecting to an unchecked target', async () => {
  const { createServer } = await import('node:http')
  const server = createServer(), authorities: string[] = []
  server.on('connect', (request, socket) => { authorities.push(request.url ?? ''); socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n') })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = (server.address() as import('node:net').AddressInfo).port
    const result = await readLink('https://a.feishu.cn/docx/abc', { profile: '/unused', token: 'synthetic-token', addresses,
      proxy: 'http://synthetic-user:synthetic-password@127.0.0.1:' + port }, signal())
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ stage: 'proxy', category: 'proxy_authentication', requiresChange: 'configuration' }))
    expect(authorities).toEqual(['8.8.8.8:443'])
    expect(JSON.stringify(result)).not.toMatch(/synthetic-password|synthetic-token/)
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

test('pinned transport switches a failing public address while retaining destination validation and caller cancellation', async () => {
  const { pinnedAddressFallback, LinkFailure } = await import('../src/tacit/execution/link-network.ts')
  const tried:string[]=[]
  expect(await pinnedAddressFallback(['8.8.8.8','1.1.1.1'],new AbortController().signal,async address=>{
    tried.push(address);if(tried.length===1)throw new LinkFailure('connect','synthetic_unreachable',true);return 'connected'
  })).toBe('connected')
  expect(tried).toEqual(['8.8.8.8','1.1.1.1'])
  const denied=vi.fn(async()=> 'invalid')
  await expect(pinnedAddressFallback(['8.8.8.8','127.0.0.1'],new AbortController().signal,denied)).rejects.toThrow('dns_non_public')
  expect(denied).not.toHaveBeenCalled()
  const controller=new AbortController(), cancelled=vi.fn(async()=>{controller.abort();throw new Error('stopped')})
  await expect(pinnedAddressFallback(['8.8.8.8','1.1.1.1'],controller.signal,cancelled)).rejects.toThrow()
  expect(cancelled).toHaveBeenCalledTimes(1)
  const auth=vi.fn(async()=>{throw new LinkFailure('proxy','proxy_authentication',true,'configuration')})
  await expect(pinnedAddressFallback(['8.8.8.8','1.1.1.1'],new AbortController().signal,auth)).rejects.toThrow('proxy_authentication')
  expect(auth).toHaveBeenCalledTimes(1)
})

test('connection-header deadline advances to another pinned address without aborting an established response', async () => {
  const { pinnedAddressFallback, LinkFailure } = await import('../src/tacit/execution/link-network.ts')
  let connectedSignal: AbortSignal | undefined
  const result=await pinnedAddressFallback(['8.8.8.8','1.1.1.1'],new AbortController().signal,(address,signal)=>{
    if(address==='8.8.8.8')return new Promise<string>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new LinkFailure('connect','synthetic_timeout',true)),{once:true}))
    connectedSignal=signal;return Promise.resolve('response-headers')
  },10)
  expect(result).toBe('response-headers')
  await new Promise(resolve=>setTimeout(resolve,20))
  expect(connectedSignal!.aborted).toBe(false)
})

test('public article acquisition extracts body text without collaboration credentials or navigation chrome', async () => {
  const body = 'Evidence preserved in a public research abstract. '.repeat(5)
  const transport = vi.fn(async () => new Response('<nav>Menu only</nav><article><p>' + body + '</p><script>hidden script</script></article>', { headers: { 'content-type': 'text/html' } }))
  const result = await readLink('https://arxiv.org/abs/1234.5678', { profile: '/unused', token: 'fixture', addresses, transport }, signal())
  expect(result).toMatchObject({ method: 'public-document', coverage: 'partial', regions: [{ text: body.trim() }] })
  expect(JSON.stringify(transport.mock.calls)).not.toMatch(/fixture|authorization|cookie/i)
  const challenge = await readLink('https://mp.weixin.qq.com/s/test', { profile: '/unused', addresses,
    transport: async () => new Response('<p>环境异常。' + '验证后继续访问。'.repeat(20) + '</p>', { headers: { 'content-type': 'text/html' } }) }, signal())
  expect(challenge).toMatchObject({ coverage: 'permission_required', regions: [] })
})
