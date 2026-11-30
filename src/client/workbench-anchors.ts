/** Reveal the version-history destination inside the script-free workbench iframe. */
export function attachWorkbenchAnchors(document: Document, navigated: (target: string) => void): () => void {
  const child = document.defaultView
  if (!child) return () => {}
  let highlighted: HTMLElement | undefined, timer: ReturnType<typeof setTimeout> | undefined
  const destination = (hash: string) => hash === '#skill-draft-history' ? document.getElementById('skill-draft-history')
    : hash === '#business-skills' ? document.getElementById('skill-draft-history') ?? document.getElementById('business-skills') : null
  const clear = () => {
    if (timer) clearTimeout(timer)
    highlighted?.classList.remove('wb-anchor-highlight')
    highlighted = undefined
  }
  const reveal = () => {
    const target = destination(child.location.hash)
    if (!target) return
    clear()
    for (let parent = target.parentElement; parent; parent = parent.parentElement)
      if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true
    // Restart the five-second cue even when the same link is clicked twice.
    void target.offsetWidth
    target.classList.add('wb-anchor-highlight'); highlighted = target
    target.scrollIntoView?.({ block: 'start', behavior: 'instant' })
    timer = setTimeout(clear, 5000)
    navigated(child.location.pathname + child.location.search + child.location.hash)
  }
  const clicked = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element | null)?.closest?.('a')
    if (!link || link.closest('.dt-drawer') || link.hasAttribute('download') || link.target && link.target !== '_self') return
    const next = new URL(link.href, child.location.href)
    if (next.origin !== child.location.origin || next.pathname !== child.location.pathname || next.search !== child.location.search
      || !destination(next.hash)) return
    event.preventDefault()
    if (child.location.hash !== next.hash) child.history.pushState(child.history.state, '', next.href)
    reveal()
  }
  document.addEventListener('click', clicked)
  child.addEventListener('hashchange', reveal)
  reveal()
  return () => { clear(); document.removeEventListener('click', clicked); child.removeEventListener('hashchange', reveal) }
}
