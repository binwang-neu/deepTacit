/** Server-owned public HTTPS transport. DNS is checked and pinned even through CONNECT. */
import { lookup, Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest, Agent } from 'node:https'
import { connect as tlsConnect } from 'node:tls'
import { execFileSync } from 'node:child_process'
import { Readable } from 'node:stream'

export type LinkStage = 'policy' | 'dns' | 'proxy' | 'connect' | 'authorization' | 'parse' | 'browser'
/** Sanitized acquisition failure; raw network messages and credentials never leave the server. */
export class LinkFailure extends Error {
  readonly stage: LinkStage
  readonly category: string
  readonly retryable: boolean
  readonly requiresChange: 'none' | 'authorization' | 'configuration'
  constructor(stage: LinkStage, category: string, retryable = false,
    requiresChange: 'none' | 'authorization' | 'configuration' = 'none') {
    super(category); this.stage = stage; this.category = category; this.retryable = retryable; this.requiresChange = requiresChange
  }
}
export function publicAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const canonical = new URL('http://[' + ip + ']/').hostname.slice(1, -1)
    // Canonicalize expanded spellings before excluding documentation/transition ranges.
    return /^(?:2|3)[0-9a-f]{0,3}:/i.test(canonical) && !/^(?:2001:(?:db8|[0-9a-f]{1,2}|1[0-9a-f]{2}):|2002:|3fff:)/i.test(canonical)
  }
  if (isIP(ip) !== 4) return false
  const p = ip.split('.').map(Number)
  return ![0, 10, 127].includes(p[0]!) && p[0]! < 224
    && !(p[0] === 169 && p[1] === 254) && !(p[0] === 172 && p[1]! >= 16 && p[1]! <= 31)
    && !(p[0] === 192 && [0, 168].includes(p[1]!)) && !(p[0] === 100 && p[1]! >= 64 && p[1]! <= 127)
    && !(p[0] === 198 && [18, 19, 51].includes(p[1]!)) && !(p[0] === 203 && p[1] === 0)
}
export interface LinkNetwork {
  addresses?: (host: string) => Promise<string[]>
  transport?: typeof fetch
  /** Trusted host configuration only. Never accepted in a model tool argument. */
  proxy?: string | false
  redirects?: 'follow' | 'manual'
}
export const syntheticAddress = (ip: string) => /^(?:198\.(?:18|19)\.|::ffff:(?:0:)?c6(?:12|13):|::ffff:198\.(?:18|19)\.)/i.test(ip)
export async function publicAddresses(host: string): Promise<string[]> {
  let addresses: string[]
  try {
    addresses = (await lookup(host, { all: true })).map(item => item.address)
    // Only a wholly synthetic TUN answer admits independent public DNS resolution.
    // Mixed/private results are rejected, never rewritten or whitelisted.
    if (addresses.length && addresses.every(syntheticAddress)) {
      const resolver = new Resolver({ timeout: 4000, tries: 1 })
      resolver.setServers(['1.1.1.1', '8.8.8.8'])
      addresses = await resolver.resolve4(host)
    }
  } catch { throw new LinkFailure('dns', 'dns_resolution_failed', true, 'configuration') }
  if (!addresses.length || addresses.some(ip => !publicAddress(ip))) throw new LinkFailure('dns', 'dns_non_public', false, 'configuration')
  return addresses
}
/** Match the host's configured route without importing any browser cookies. */
export function systemLinkProxy(): string | false {
  const configured = process.env.TACIT_LINK_PROXY ?? process.env.HTTPS_PROXY ?? process.env.https_proxy
  if (configured) return configured === 'direct' ? false : configured
  if (process.platform !== 'darwin') return false
  try {
    const text = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 })
    const value = (key: string) => new RegExp('\\b' + key + '\\s*:\\s*(\\S+)').exec(text)?.[1]
    if (value('HTTPSEnable') === '1' && value('HTTPSProxy') && /^\d+$/.test(value('HTTPSPort') ?? ''))
      return 'http://' + value('HTTPSProxy') + ':' + value('HTTPSPort')
  } catch { /* No system proxy configured/available. */ }
  return false
}
function pinnedAgent(url: URL, addresses: string[], signal: AbortSignal, proxy: string | false): Agent {
  const agent = new Agent({ keepAlive: false })
  let tunnel: ReturnType<typeof httpRequest> | undefined
    if (proxy) {
      let target: URL
      try { target = new URL(proxy) } catch { throw new LinkFailure('proxy', 'proxy_configuration', false, 'configuration') }
      if (!['http:', 'https:'].includes(target.protocol) || target.pathname !== '/' || target.search || target.hash) {
        throw new LinkFailure('proxy', 'proxy_configuration', false, 'configuration')
      }
      agent.createConnection = (_options, callback) => {
        const address = addresses[0]!, authority = (address.includes(':') ? '[' + address + ']' : address) + ':443'
        const auth = target.username ? 'Basic ' + Buffer.from(decodeURIComponent(target.username) + ':' + decodeURIComponent(target.password)).toString('base64') : undefined
        tunnel = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
          method: 'CONNECT', path: authority, signal, headers: { Host: authority, ...(auth ? { 'Proxy-Authorization': auth } : {}) } })
        tunnel.once('connect', (response, socket, head) => {
          if (response.statusCode !== 200 || head.length) { socket.destroy(); callback?.(new LinkFailure('proxy', response.statusCode === 407 ? 'proxy_authentication' : 'proxy_connect_failed', true, 'configuration'), null as never); return }
          const tls = tlsConnect({ socket, servername: url.hostname, rejectUnauthorized: true })
          callback?.(null, tls)
        })
        tunnel.once('error', () => callback?.(new LinkFailure('proxy', 'proxy_connection_failed', true, 'configuration'), null as never))
        tunnel.end()
        return undefined
      }
    }
  signal.addEventListener('abort', () => { tunnel?.destroy(); agent.destroy() }, { once: true })
  return agent
}
/** Official event endpoint only; the ticket is memory-only and TLS targets remain public/pinned. */
export async function feishuSocketAgent(raw: string, signal: AbortSignal, network: LinkNetwork): Promise<Agent> {
  const url = new URL(raw)
  if (url.protocol !== 'wss:' || !['msg-frontier.feishu.cn', 'msg-frontier.larksuite.com'].includes(url.hostname)
    || url.pathname !== '/ws/v2' || url.username || url.password || url.port && url.port !== '443')
    throw new LinkFailure('policy', 'event_destination_not_allowed')
  const addresses = await (network.addresses?.(url.hostname) ?? publicAddresses(url.hostname))
  if (!addresses.length || addresses.some(ip => !publicAddress(ip))) throw new LinkFailure('dns', 'dns_non_public', false, 'configuration')
  const agent = pinnedAgent(url, addresses, signal, network.proxy === undefined ? systemLinkProxy() : network.proxy)
  // ws uses this agent for its HTTPS upgrade, including the non-proxy path.
  if (!(network.proxy === undefined ? systemLinkProxy() : network.proxy)) agent.options.lookup = (_host: string, options: any, callback: any) => {
    const address = addresses[0]!, family = address.includes(':') ? 6 : 4
    if (options.all) callback(null, [{ address, family }]); else callback(null, address, family)
  }
  return agent
}
/** Retry only validated addresses of the same DNS result, retaining proxy and TLS identity.
 * The deadline covers connection/headers, not a successfully opened response body. */
export async function pinnedAddressFallback<T>(addresses: string[], signal: AbortSignal, attempt: (address: string, signal: AbortSignal) => Promise<T>, timeoutMs = 7500): Promise<T> {
  if (!addresses.length || addresses.some(address => !publicAddress(address))) throw new LinkFailure('dns', 'dns_non_public', false, 'configuration')
  let last: unknown
  for (const address of [...new Set(addresses)].slice(0, 4)) {
    signal.throwIfAborted()
    const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(), timeoutMs)
    try { return await attempt(address, AbortSignal.any([signal, deadline.signal])) }
    catch (error) {
      signal.throwIfAborted()
      if (error instanceof LinkFailure && (!error.retryable || error.category === 'proxy_authentication')) throw error
      last = error
    } finally { clearTimeout(timer) }
  }
  throw last
}
function pinnedResponse(url: URL, addresses: string[], signal: AbortSignal, headers: Record<string, string>, proxy: string | false,
  body?: string): Promise<Response> {
  return pinnedAddressFallback(addresses, signal, (address, attemptSignal) => pinnedResponseOnce(url, [address], attemptSignal, headers, proxy, body))
}
function pinnedResponseOnce(url: URL, addresses: string[], signal: AbortSignal, headers: Record<string, string>, proxy: string | false,
  body?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const agent = pinnedAgent(url, addresses, signal, proxy)
    const request = httpsRequest(url, { agent, signal, method: body === undefined ? 'GET' : 'POST', headers,
      lookup: (_host, options, callback) => {
        const address = addresses[0]!, family = address.includes(':') ? 6 : 4
        if (options.all) callback(null, [{ address, family }]); else callback(null, address, family)
      } }, response => {
      const out = new Headers()
      for (const [key, value] of Object.entries(response.headers)) if (value !== undefined) out.set(key, Array.isArray(value) ? value.join(', ') : value)
      resolve(new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status: response.statusCode, headers: out }))
    })
    request.once('error', error => {
      agent.destroy()
      reject(error instanceof LinkFailure ? error : new LinkFailure('connect', 'https_connection_failed', true, 'configuration'))
    })
    request.end(body)
  })
}
/** Credential exchange only; no arbitrary POST destination, path or redirect is admitted. */
export async function feishuAuthPost(host: 'open.feishu.cn' | 'open.larksuite.com', body: string, signal: AbortSignal, network: LinkNetwork): Promise<Response> {
  return feishuServerPost(host, '/open-apis/auth/v3/tenant_access_token/internal', body, signal, network)
}
/** Two fixed server authentication endpoints only; never an Agent-selected POST. */
export async function feishuServerPost(host: 'open.feishu.cn' | 'open.larksuite.com', path: '/open-apis/auth/v3/tenant_access_token/internal' | '/callback/ws/endpoint', body: string, signal: AbortSignal, network: LinkNetwork): Promise<Response> {
  if (!['open.feishu.cn', 'open.larksuite.com'].includes(host)) throw new LinkFailure('policy', 'auth_destination_not_allowed')
  if (!['/open-apis/auth/v3/tenant_access_token/internal', '/callback/ws/endpoint'].includes(path)) throw new LinkFailure('policy', 'auth_destination_not_allowed')
  const url = new URL('https://' + host + path)
  const addresses = await (network.addresses?.(host) ?? publicAddresses(host))
  if (!addresses.length || addresses.some(ip => !publicAddress(ip))) throw new LinkFailure('dns', 'dns_non_public', false, 'configuration')
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  const headers = { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) }
  let response: Response
  try {
    response = network.transport ? await network.transport(url, { method: 'POST', body, headers, signal: requestSignal, redirect: 'manual' })
      : await pinnedResponse(url, addresses, requestSignal, headers, network.proxy === undefined ? systemLinkProxy() : network.proxy, body)
  } catch (error) { signal.throwIfAborted(); throw error instanceof LinkFailure ? error : new LinkFailure('connect', 'official_auth_connection_failed', true, 'configuration') }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel(); throw new LinkFailure('policy', 'auth_redirect_rejected')
  }
  return response
}
/** All destinations, including redirects and browser resource requests, use this path. */
export async function publicGet(raw: string, signal: AbortSignal, network: LinkNetwork,
  allowed: (url: URL) => boolean, headers: Record<string, string> = {}): Promise<Response> {
  let url: URL
  try { url = new URL(raw) } catch { throw new LinkFailure('policy', 'invalid_url') }
  for (let hop = 0; hop <= 4; hop++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443' || isIP(url.hostname) || !allowed(url))
      throw new LinkFailure('policy', 'destination_not_allowed')
    const addresses = await (network.addresses?.(url.hostname) ?? publicAddresses(url.hostname))
    if (!addresses.length || addresses.some(ip => !publicAddress(ip))) throw new LinkFailure('dns', 'dns_non_public', false, 'configuration')
    signal.throwIfAborted()
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    let response: Response
    try {
      response = network.transport ? await network.transport(url, { method: 'GET', redirect: 'manual', signal: requestSignal, headers })
        : await pinnedResponse(url, addresses, requestSignal, headers, network.proxy === undefined ? systemLinkProxy() : network.proxy)
    } catch (error) { signal.throwIfAborted(); throw error instanceof LinkFailure ? error : new LinkFailure('connect', 'https_connection_failed', true, 'configuration') }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    if (network.redirects === 'manual') return response // the browser re-enters the checked route for the next URL
    const location = response.headers.get('location'); await response.body?.cancel()
    if (!location || hop === 4) throw new LinkFailure('policy', 'redirect_limit')
    const next = new URL(location, url)
    // Never forward a bearer credential to a different origin.
    if (next.origin !== url.origin && Object.keys(headers).some(key => key.toLowerCase() === 'authorization')) throw new LinkFailure('policy', 'credential_redirect_rejected')
    if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== 'cookie'))
    url = next
  }
  throw new LinkFailure('policy', 'redirect_limit')
}
