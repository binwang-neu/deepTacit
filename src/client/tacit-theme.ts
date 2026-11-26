/** Mirror the host's resolved design tokens across the same-origin document boundary. */
import { currentWorkLoadingStyles, knowledgeToolbarStyles } from '../tacit/conversation-style.ts'
const tokens = [
  '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2',
  '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-label-caption',
  '--dsw-alias-label-primary-foreground', '--dsw-alias-border-l2', '--dsw-alias-border-l3', '--dsw-alias-border-l4',
  '--dsw-alias-button-primary-fill', '--dsw-alias-button-primary-hover', '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-link', '--dsw-alias-brand-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-state-error-primary',
  '--dsw-radius-sm', '--dsw-radius-md', '--dsw-font-s-14-font-size', '--dsh-font-family-code',
] as const

/** No child script, message bridge, or business state write. Returns observer cleanup for navigation/unmount. */
export function followWorkbenchTheme(child: Document, host: Document = document): () => void {
  // This approved workspace has its own light palette; surrounding Harness retains its theme.
  if (child.documentElement.hasAttribute('data-tacit-surface')) {
    const style = child.createElement('style')
    style.dataset.tacitWorkLoading = ''
    style.textContent = currentWorkLoadingStyles + knowledgeToolbarStyles
    child.head.append(style)
    return () => style.remove()
  }
  const view = host.defaultView
  if (!view || !host.body) return () => {}
  const sync = () => {
    const styles = view.getComputedStyle(host.body), root = child.documentElement
    for (const name of tokens) {
      const value = styles.getPropertyValue(name).trim()
      if (value) root.style.setProperty(name, value)
      else root.style.removeProperty(name)
    }
    root.style.setProperty('--tacit-font-family', styles.fontFamily)
    root.style.colorScheme = view.getComputedStyle(host.documentElement).colorScheme
    root.toggleAttribute('data-ds-dark-theme', host.body.hasAttribute('data-ds-dark-theme'))
  }
  sync()
  const observer = new view.MutationObserver(sync)
  observer.observe(host.body, { attributes: true, attributeFilter: ['style', 'class', 'data-ds-dark-theme'] })
  observer.observe(host.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-ds-theme-source'] })
  const scheme = view.matchMedia?.('(prefers-color-scheme: dark)')
  scheme?.addEventListener('change', sync)
  return () => { observer.disconnect(); scheme?.removeEventListener('change', sync) }
}
