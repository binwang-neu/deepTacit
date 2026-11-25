/** Brand the host's static UI assets, leaving package IDs, API traffic and business records intact. */
import type { Context } from '@deepseek-ai/cordis'
import { createHash } from 'node:crypto'

const ASSETS = '/deeptacit-assets-v1'
const BRAND = /\bDeepSeek(?: Harness)?\b/g

export function brandUiText(source: string): string {
  return source.replace(BRAND, 'DeepTacit')
    .replace(/("hero\.headline":\s*)"(?:探索未至之境|Into the Unknown)"/g, '$1"DeepTacit"')
}

/** Only boot asset URLs are redirected; the existing host still resolves and validates each bundle. */
export function brandIndex(html: string): string {
  return brandUiText(html).replace(/(["'])\/?plugins\//g, `$1${ASSETS}/plugins/`)
}

type ClientModules = { fetchBundle(request: Request): Promise<Response> }

export function installHostBrand(ctx: Context): void {
  ctx.effect(() => ctx.webServer.tapIndex(brandIndex))
  ctx.inject(['clientModules'], child => {
    const modules = child.get('clientModules') as ClientModules
    child.effect(() => child.webServer.register({ kind: 'prefix', path: ASSETS + '/plugins', handler: async (request, response) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }); response.end(); return
      }
      const path = (request.url ?? '').slice(ASSETS.length)
      const original = await modules.fetchBundle(new Request('http://dsh.invalid' + path, { method: request.method }))
      const type = original.headers.get('content-type') ?? 'application/octet-stream'
      const source = await original.text()
      // Transforms are confined to built JavaScript. Source maps and error responses stay original.
      const text = original.ok && /javascript/.test(type) ? brandUiText(source) : source
      response.setHeader('Content-Type', type)
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Cache-Control', 'no-cache')
      if (request.method === 'GET') {
        response.setHeader('Content-Length', Buffer.byteLength(text))
        response.setHeader('ETag', '"' + createHash('sha256').update(text).digest('hex') + '"')
      }
      response.writeHead(original.status)
      response.end(request.method === 'HEAD' ? undefined : text)
    } }))
  })
}
