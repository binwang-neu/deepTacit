/** Inherits the Harness palette; no external fonts, graph library or material scripts. */
export const workGraphStyles = `
main:has(#work-context),main:has(#skill-graph){max-width:1600px}
#work-context{padding:20px;scroll-margin-top:70px}
.wg-explorer{border:1px solid var(--tacit-border);border-radius:12px;overflow:hidden;background:var(--tacit-bg);margin-top:16px;scroll-margin-top:70px}
.wg-explorer [hidden]{display:none!important}
.wg-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px;border-bottom:1px solid var(--tacit-border);flex-wrap:wrap}
.wg-modes,.wg-controls{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.wg-toolbar .button,.wg-toolbar button,.wg-search button{min-height:30px;padding:3px 10px;font-size:12px;border-radius:7px}
.wg-modes [aria-pressed=true],.wg-modes [aria-pressed=true]:hover{background:var(--tacit-primary);color:var(--tacit-on-primary);border-color:transparent}
.wg-controls>a{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;color:var(--tacit-text);font-size:18px;border-radius:6px}
.wg-controls>a:hover{background:var(--tacit-hover);text-decoration:none}
.wg-controls output{min-width:42px;text-align:center;font-size:11px;font-variant-numeric:tabular-nums;color:var(--tacit-secondary)}
.wg-search{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:0 12px}
.wg-search label{display:flex;align-items:center;gap:10px;margin:10px 0;font-size:12px}
.wg-search input{width:180px;margin:0;min-height:30px;padding:4px 8px;font-size:12px}
.wg-search [aria-pressed=true]{border-color:var(--tacit-link);color:var(--tacit-link)}
.wg-help{padding:0 12px 10px;margin:0;font-size:11px;color:var(--tacit-muted);border-bottom:1px solid var(--tacit-border)}
.wg-explorer>.notice{margin:10px 12px}
.wg-body{display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:560px}
.wg-surface{min-width:0;background-color:var(--tacit-layer);background-image:radial-gradient(var(--tacit-border) 1px,transparent 1px);background-size:18px 18px}
.wg-viewport{height:580px;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;touch-action:pan-x pan-y;cursor:grab}
.wg-viewport.is-panning{cursor:grabbing;user-select:none}
.wg-viewport svg{display:block;max-width:none;overflow:visible;color:var(--tacit-text)}
.wg-lane{font-size:13px;fill:var(--tacit-muted);font-weight:500}
.wg-skill-group>rect{fill:color-mix(in srgb,var(--tacit-link) 4%,var(--tacit-bg));stroke:color-mix(in srgb,var(--tacit-link) 65%,var(--tacit-border));stroke-width:1.5}.wg-skill-group>text{fill:var(--tacit-text);font-size:12px;font-weight:600}.wg-skill-group>.wg-group-meta{fill:var(--tacit-muted);font-size:9px;font-weight:400}.wg-group-summary{font-size:12px;color:var(--tacit-link)}.wg-group-list{border:1px solid var(--tacit-border);border-radius:10px;padding:12px!important;margin-bottom:12px}.wg-group-list>p{padding-left:12px;font-size:12px}
.wg-node,.wg-edge{cursor:pointer;transition:opacity .15s}
.wg-node rect{fill:var(--tacit-bg);stroke:var(--tacit-border);stroke-width:1.2}
.wg-node.trace rect{stroke:color-mix(in srgb,var(--tacit-link) 55%,var(--tacit-border));fill:color-mix(in srgb,var(--tacit-link) 5%,var(--tacit-bg))}
.wg-node.knowledge rect,.wg-node.decision rect{stroke:color-mix(in srgb,var(--tacit-warn) 50%,var(--tacit-border))}
.wg-node.material rect{stroke-dasharray:4 3}
.wg-node.is-selected rect,.wg-node:hover rect,.wg-node:focus-visible rect{stroke:var(--tacit-link);stroke-width:2.3}
.wg-node.is-selected rect{fill:color-mix(in srgb,var(--tacit-link) 10%,var(--tacit-bg))}
.wg-node text{pointer-events:none}
.wg-node-kind{fill:var(--tacit-muted);font-size:10px}
.wg-node-title{fill:var(--tacit-text);font-size:13px;font-weight:500}
.wg-node-meta{fill:var(--tacit-muted);font-size:9px}
.wg-edge-line{fill:none;stroke:var(--tacit-muted);stroke-width:1.3;stroke-dasharray:5 4;opacity:.55}
.wg-edge.business .wg-edge-line{stroke:var(--tacit-link);stroke-dasharray:none;stroke-width:1.7;opacity:.8}
.wg-edge-hit{fill:none;stroke:transparent;stroke-width:9;pointer-events:stroke}
.wg-edge text{display:none;pointer-events:none;font-size:10px;fill:var(--tacit-link);paint-order:stroke;stroke:var(--tacit-layer);stroke-width:4px;text-anchor:middle}
.wg-edge.business text,.wg-edge:hover text,.wg-edge:focus-visible text,.wg-edge.is-selected text{display:block}
.wg-edge:hover .wg-edge-line,.wg-edge:focus-visible .wg-edge-line,.wg-edge.is-selected .wg-edge-line{stroke:var(--tacit-link);stroke-width:2.8;opacity:1}
.wg-node.is-muted,.wg-edge.is-muted{opacity:.12}
.wg-node.is-match rect{stroke:var(--tacit-link);stroke-width:2}
.wg-inspector{min-width:0;border-left:1px solid var(--tacit-border);height:580px;overflow:auto;padding:16px;overscroll-behavior:contain;scrollbar-gutter:stable;font-size:12px}
.wg-inspector-label{display:flex;justify-content:space-between;gap:10px;margin:0 0 20px;font-weight:600}
.wg-inspector-label span{font-weight:400;color:var(--tacit-muted);font-size:10px}
.wg-inspector-actions{position:sticky;top:-16px;z-index:2;background:var(--tacit-bg);padding:12px 0;margin:0 0 16px;border-bottom:1px solid var(--tacit-border)}
.wg-inspector-actions .button{display:flex;width:100%;justify-content:center;white-space:normal;text-align:center;line-height:1.5;font-size:12px;padding:9px 12px}
.wg-inspector h3{font-size:16px;margin:6px 0 12px}
.wg-inspector h4{font-size:12px;margin:22px 0 8px;font-weight:600}
.wg-inspector dl{font-size:11px;grid-template-columns:76px minmax(0,1fr)}
.wg-inspector dd{word-break:break-word}
.wg-inspector pre{font-size:10px;max-height:300px;overflow:auto}
.wg-inspector blockquote{padding:4px 10px;font-size:12px}
.wg-inspector .meta{font-size:10px;word-break:break-all}
.wg-inspector .notice{font-size:11px}
.wg-badges{display:flex;flex-wrap:wrap;gap:5px;margin:12px 0}
.wg-badges span{padding:3px 6px;border:1px solid var(--tacit-border);border-radius:5px;font-size:10px;color:var(--tacit-secondary)}
.wg-freshness{font-size:11px;color:var(--tacit-warn)}
.wg-original{max-width:100%;max-height:280px;object-fit:contain;border:1px solid var(--tacit-border);border-radius:6px}
.wg-inspector figure{margin:12px 0}.wg-inspector figcaption{font-size:10px;color:var(--tacit-muted)}
.wg-list{height:580px;overflow:auto;padding:12px 20px;background:var(--tacit-bg);overscroll-behavior:contain}
.wg-list>details{border-bottom:1px solid var(--tacit-border);padding:0 0 12px}
.wg-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.wg-explorer.is-expanded{position:fixed;inset:16px;z-index:20;display:flex;flex-direction:column;box-shadow:0 12px 80px #0005;margin:0}
.wg-explorer.is-expanded .wg-body{flex:1;min-height:0}.wg-explorer.is-expanded .wg-surface{min-height:0}
.wg-explorer.is-expanded .wg-viewport,.wg-explorer.is-expanded .wg-list,.wg-explorer.is-expanded .wg-inspector{height:100%}
@media(max-width:1100px){main:has(#work-context),main:has(#skill-graph){padding-left:20px;padding-right:20px}.wb-layout:has(#work-context),.wb-layout:has(#skill-graph){grid-template-columns:150px minmax(0,1fr);gap:16px}#work-context{padding:16px}.wg-body{grid-template-columns:minmax(0,1fr) 260px}}
@media(max-width:800px){.wg-body{grid-template-columns:1fr}.wg-inspector{height:380px;border-left:0;border-top:1px solid var(--tacit-border)}.wg-viewport,.wg-list{height:440px}.wg-explorer.is-expanded .wg-body{overflow:auto;display:block}.wg-explorer.is-expanded .wg-viewport,.wg-explorer.is-expanded .wg-list{height:55vh}.wg-explorer.is-expanded .wg-inspector{height:40vh}.wg-toolbar{align-items:flex-start}.wg-search input{width:150px}}
@media(max-width:640px){.wb-layout:has(#work-context),.wb-layout:has(#skill-graph){grid-template-columns:1fr}.wg-explorer.is-expanded{inset:6px}.wg-controls{gap:3px}}
`
