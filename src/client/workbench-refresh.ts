import { workspaceTarget } from '../tacit/platform-navigation.ts'
import { restoreConversationLogos } from './conversation-branding.ts'

const liveRegions = '.wb-conversation, .dt-results'
const materialCount = '[data-tacit-material-count]'
const headerMaterialCount = '.dt-topbar .dt-sources-link ' + materialCount
const markup = (element: Element) => {
  const copy = element.cloneNode(true) as Element
  for (const details of [copy, ...copy.querySelectorAll('details')]) if (details.tagName === 'DETAILS') details.removeAttribute('open')
  return copy.outerHTML
}
function reading(document: Document, element: Element): boolean {
  const selection = document.getSelection()
  return element.contains(document.activeElement) || !!selection && !selection.isCollapsed &&
    (element.contains(selection.anchorNode) || element.contains(selection.focusNode))
}
function validRegion(region: Element) {
  return !region.querySelector('script,iframe,object,embed,base,meta,link,style') && [region, ...region.querySelectorAll('*')].every(node =>
    Array.from(node.attributes).every(attr => !/^on/i.test(attr.name) && attr.name !== 'srcdoc' &&
      (!['href', 'src', 'action', 'formaction', 'xlink:href'].includes(attr.name) || !/^\s*(?:javascript|data|vbscript):/i.test(attr.value))))
}
/** Capture existing reading surfaces; live updates never navigate, focus a control, or replace a draft. */
export function preserveWorkbenchScroll(document: Document, change: () => void) {
  const surfaces = [document.scrollingElement, ...document.querySelectorAll('.dt-main,.dt-center,.dt-results,.dt-result-scroll,.wb-conversation,.dt-drawer-content')]
    .filter((node): node is Element => !!node)
  const positions = surfaces.map(node => {
    const bounds = node.getBoundingClientRect(), top = Math.max(0, bounds.top), bottom = Math.min(document.defaultView!.innerHeight, bounds.bottom)
    const visible = (item: Element) => { const rect = item.getBoundingClientRect(); return rect.height > 0 && rect.bottom > top && rect.top < bottom }
    const active = document.activeElement
    const anchor = active && node.contains(active) && visible(active) ? active
      : [...node.querySelectorAll('.wb-message,.dt-result-card,.dt-knowledge-card,.dt-conversation,form.dt-composer'), ...node.children]
        .find(item => !item.closest('[data-tacit-live-status]') && visible(item))
    return { node, top: node.scrollTop, left: node.scrollLeft, anchor, anchorTop: anchor?.getBoundingClientRect().top }
  })
  change()
  for (const { node, top, left, anchor, anchorTop } of positions) if (node.isConnected) {
    node.scrollTop = top; node.scrollLeft = left
    if (anchor?.isConnected && anchorTop !== undefined) node.scrollTop += anchor.getBoundingClientRect().top - anchorTop
  }
}
/** Merge immutable messages. Keep already-read history when the server's latest-30 window moves. */
function syncConversation(document: Document, current: Element, next: Element) {
  const messages = Array.from(next.children).filter(node => node.matches('article.wb-message'))
  if (!messages.length) return
  const existing = new Map<string, number>()
  for (const node of current.children) { const key = markup(node); existing.set(key, (existing.get(key) ?? 0) + 1) }
  const follow = current.scrollHeight - current.clientHeight - current.scrollTop <= 24 && !reading(document, current)
  const top = current.scrollTop
  for (const message of messages) {
    const key = markup(message), count = existing.get(key) ?? 0
    if (count) { existing.set(key, count - 1); continue }
    current.querySelector('.dt-conversation-empty')?.remove()
    current.append(document.importNode(message, true))
  }
  current.scrollTop = follow ? current.scrollHeight : top
}
function resultKey(node: Element): string {
  if (node.id) return node.id
  // These regions and cards keep their identity when their first link changes.
  for (const attribute of ['data-output-list', 'data-output-graph', 'data-knowledge-object']) {
    const value = node.getAttribute(attribute)
    if (value !== null) return attribute + ':' + value
  }
  if (node.matches('[data-tacit-live-container],[data-tacit-output-ui]')) return node.tagName + ':' + node.className
  return node.tagName === 'DETAILS' ? node.className : node.className + ':' + (node.querySelector('a[href]')?.getAttribute('href') ?? node.tagName)
}
/** Reconcile read-only cards; preserve expanded history and never touch the matter editing form. */
function syncResults(document: Document, current: Element, next: Element): boolean {
  const old = Array.from(current.children), used = new Set<Element>(), retained = new Set<Element>()
  let cursor = current.firstElementChild, complete = true
  for (const node of next.children) {
    const prior = old.find(item => !used.has(item) && resultKey(item) === resultKey(node))
    let target: Element
    if (prior) {
      used.add(prior)
      if (prior.matches('[data-tacit-live-container],[data-output-list="knowledge"]')) { if (!syncResults(document, prior, node)) complete = false; target = prior }
      else if (prior.matches('.dt-matter-details,[data-tacit-output-ui]') || markup(prior) === markup(node)) target = prior
      else if (reading(document, prior) || !prior.matches('[data-output-graph][hidden]') && prior.querySelector('form,input,textarea,select,[contenteditable="true"]')) { target = prior; complete = false }
      else {
        target = document.importNode(node, true)
        const opened = [prior, ...prior.querySelectorAll('details')].filter(item => item.tagName === 'DETAILS' && item.hasAttribute('open'))
          .map(item => item.querySelector(':scope > summary')?.textContent?.replace(/\s*·\s*\d+$/, ''))
        for (const details of [target, ...target.querySelectorAll('details')]) if (details.tagName === 'DETAILS' &&
          opened.includes(details.querySelector(':scope > summary')?.textContent?.replace(/\s*·\s*\d+$/, ''))) details.setAttribute('open', '')
      }
    } else target = document.importNode(node, true)
    retained.add(target)
    if (prior && target !== prior) { if (cursor === prior) cursor = target; prior.replaceWith(target) }
    if (target !== cursor) current.insertBefore(target, cursor)
    cursor = target.nextElementSibling
  }
  for (const node of old) if (!retained.has(node)) {
    if (reading(document, node) || node.matches('.dt-matter-details')) complete = false
    else node.remove()
  }
  return complete
}
/** Same-case canonical GET only. Parsed snapshots cannot execute embedded material or submit forms. */
export async function syncWorkbenchContent(document: Document, target: string, signal: AbortSignal, canApply: () => boolean): Promise<string | undefined> {
  if (!document.querySelector(liveRegions)) return
  const location = document.defaultView!.location, here = new URL(location.href), url = new URL(target, here)
  const caseId = here.searchParams.get('case')
  if (url.origin !== here.origin || url.username || url.password || url.pathname !== '/tacit/workbench' ||
    !caseId || url.searchParams.get('case') !== caseId || !workspaceTarget(url.pathname + url.search + url.hash)) throw new Error('Invalid content sync target')
  url.hash = ''
  const response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'text/html' }, signal })
  if (!response.ok || !(response.headers.get('content-type') ?? '').includes('text/html')) throw new Error('Content sync unavailable')
  const parsed = new document.defaultView!.DOMParser().parseFromString(await response.text(), 'text/html')
  const main = parsed.querySelector('main[data-tacit-poll-url][data-tacit-revision]')
  const marker = main && new URL(main.getAttribute('data-tacit-poll-url')!, here)
  const revision = main?.getAttribute('data-tacit-revision')
  if (!main || !marker || marker.origin !== here.origin || marker.pathname !== '/tacit/workbench/status' || marker.searchParams.get('case') !== caseId ||
    !revision || revision.length > 256) throw new Error('Invalid content snapshot')
  const regions = Array.from(document.querySelectorAll(liveRegions)).filter(region => !region.closest('.dt-drawer'))
    .map(current => ({ current, next: main.querySelector(current.matches('.wb-conversation') ? '.wb-conversation' : '.dt-results') }))
  if (regions.some(({ next }) => !next || !validRegion(next))) throw new Error('Invalid live content')
  if (signal.aborted || !canApply()) return
  // Compare the same decorated markup. Otherwise an existing SVG differs from
  // its server-side DT placeholder and every live update duplicates the message.
  restoreConversationLogos(document)
  restoreConversationLogos(parsed)
  const log = document.querySelector('.wb-conversation'), follow = !!log && log.scrollHeight - log.clientHeight - log.scrollTop <= 24 && !reading(document, log)
  const nextCount = main.querySelector(headerMaterialCount)?.textContent
  let complete = true
  preserveWorkbenchScroll(document, () => {
    if (nextCount && /^\d+$/.test(nextCount) && Number.isSafeInteger(Number(nextCount))) {
      // Update both labels in place, including when the footer link has focus.
      for (const count of document.querySelectorAll(headerMaterialCount + ', .dt-output-foot ' + materialCount))
        if (count.textContent !== nextCount) count.textContent = nextCount
      const link = document.querySelector('.dt-topbar .dt-sources-link'), label = '信息源，' + nextCount + ' 份材料'
      if (link && link.getAttribute('aria-label') !== label) link.setAttribute('aria-label', label)
    }
    const title = document.querySelector('[data-case-display-title]'), nextTitle = main.querySelector('[data-case-display-title]')?.textContent
    if (title && nextTitle && title.textContent !== nextTitle) {
      title.textContent = nextTitle
      document.title = 'DeepTacit · ' + nextTitle
    }
    const labels = new Map(Array.from(main.querySelectorAll<HTMLElement>('.dt-matter[data-matter-id]')).map(link => [link.dataset.matterId, link.querySelector('.name')?.textContent]))
    for (const link of document.querySelectorAll<HTMLElement>('.dt-matter[data-matter-id]')) {
      const name = link.querySelector('.name'), next = labels.get(link.dataset.matterId)
      if (name && next && name.textContent !== next) name.textContent = next
    }
    const settings = document.querySelector<HTMLDialogElement>('.dt-settings-dialog')
    const field = settings?.querySelector<HTMLInputElement>('input[name="title"]')
    const version = settings?.querySelector<HTMLInputElement>('input[name="expectedTitleRevision"]')
    const nextVersion = main.querySelector<HTMLInputElement>('.dt-settings-dialog input[name="expectedTitleRevision"]')?.value
    if (field && version && nextVersion && version.value !== nextVersion && nextTitle &&
      field.value === field.defaultValue && document.activeElement !== field) {
      field.defaultValue = nextTitle
      field.value = nextTitle
      version.value = nextVersion
    }
    const namingHistory = settings?.querySelector<HTMLDetailsElement>('[data-case-name-history]')
    const newHistory = main.querySelector<HTMLDetailsElement>('[data-case-name-history]')
    if (namingHistory && newHistory && validRegion(newHistory) && markup(namingHistory) !== markup(newHistory)) {
      const replacement = document.importNode(newHistory, true)
      replacement.open = namingHistory.open
      namingHistory.replaceWith(replacement)
    }
    for (const { current, next } of regions) {
      if (current.matches('.wb-conversation')) syncConversation(document, current, next!)
      else if (!syncResults(document, current, next!)) complete = false
    }
  })
  if (follow && log) log.scrollTop = log.scrollHeight
  return complete ? revision : undefined
}

