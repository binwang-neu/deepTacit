/** Trusted UI symbols only; business content never supplies SVG or HTML. */
const paths: Record<string, string> = {
  edit: '<path d="m15 5 4 4M4 20l4-1L20 7l-4-4L4 15Zm0 0v-5"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  play: '<path d="m8 5 11 7-11 7Z"/>',
  knowledge: '<circle cx="12" cy="4" r="2"/><circle cx="4" cy="19" r="2"/><circle cx="20" cy="19" r="2"/><path d="M11 6 5 17M13 6l6 11M6 19h12"/>',
  skill: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5M12 12v10M7 4.8l9 5"/>',
  link: '<path d="m10 14 4-4M8 16l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(1 0) scale(.92)"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  settings: '<path d="M9.8 4.83 10 2h4l.2 2.83 2.91 1.68 2.55-1.24 2 3.46-2.35 1.59v3.36l2.35 1.59-2 3.46-2.55-1.24-2.91 1.68L14 22h-4l-.2-2.83-2.91-1.68-2.55 1.24-2-3.46 2.35-1.59v-3.36L2.34 8.73l2-3.46 2.55 1.24Z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  up: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  file: '<path d="M14 3H5v18h14V8Zm0 0v5h5M8 12h8m-8 4h6"/>',
  chat: '<path d="M6 4h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H8l-5 4V7a3 3 0 0 1 3-3Z"/><path d="M19.5 8.5a3 3 0 0 1 1.5 2.6V21l-4-3h-5a3 3 0 0 1-2.6-1.5"/><path d="M7 9h.01M10 9h.01M13 9h.01" stroke-width="2.3"/>',
  source: '<path d="M3 17V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v2"/><path d="M3 17a2 2 0 0 0 2 2h13a2 2 0 0 0 1.9-1.4l1.8-5.3a1 1 0 0 0-.9-1.3H8a2 2 0 0 0-1.8 1.1L3 17Z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  spark: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z"/>',
  history: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v6l4 2"/>',
  inbox: '<path d="m5 4-3 10v6h20v-6L19 4ZM2 14h6l2 3h4l2-3h6"/>',
  archive: '<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v13h14V8M9 12h6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
}
export const uiIcon = (name: keyof typeof paths) => '<svg class="dt-icon icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + paths[name] + '</svg>'
export const uiLogo = '<span class="dt-logo" data-tacit-logo aria-hidden="true">DT</span>'
