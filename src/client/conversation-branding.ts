import logo from './assets/deeptacit-logo.svg?raw'

/** Use the approved asset on initial load, detail loads and read-only live snapshots. */
export function restoreConversationLogos(document: Document) {
  const template = document.createElement('template'); template.innerHTML = logo
  const markup = template.innerHTML
  for (const node of document.querySelectorAll('[data-tacit-logo]')) if (node.innerHTML !== markup) node.innerHTML = markup
}

