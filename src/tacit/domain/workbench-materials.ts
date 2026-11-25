/** Browser-only reading of saved material. Never records model receipts or fetches external links. */
import { escape as e } from '../page.ts'
import { safeText } from '../data-policy.ts'
import type { DomainRepository } from './repository.ts'
import type { Material } from '../execution/types.ts'
import { viewUrl } from './workbench-view.ts'
export function savedMaterials(repository: DomainRepository, caseId: string, params: URLSearchParams): string {
  const latest = new Map(repository.revisions(caseId).map(revision => [revision.objectId, revision]))
  const materials = [...latest.values()].filter(revision => revision.kind === 'material')
  const query = (params.get('q') ?? '').trim().slice(0, 500), page = Math.max(0, Number(params.get('page') ?? 0) || 0)
  const matches = materials.filter(revision => !query || (revision.value as Material).title.toLowerCase().includes(query.toLowerCase()))
  const chosen = params.get('source') ? materials.find(revision => revision.objectId === params.get('source')) : undefined
  const links = (p: number) => viewUrl(caseId, 'materials', { q: query, page: String(p) })
  let preview = ''
  if (params.has('source') && !chosen) preview = '<p role="alert" class="notice">当前事项中没有这个材料。请从下方列表选择，不能借链接读取其他事项。</p>'
  if (chosen) {
    const material = chosen.value as Material, index = Math.max(0, material.regions.findIndex(region => region.id === params.get('region')))
    const regions = material.regions.slice(Math.max(0, index - 1), Math.max(0, index - 1) + 8)
    const image = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(material.kind.toLowerCase())
      ? '<figure><img class="wb-original-image" alt="' + e(material.title) + '的固定原图" src="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: chosen.id, display: 'image' })) + '"><figcaption class="muted">固定原图，仅供人工核对。打开图片不会调用模型或新增AI读取凭据，文字识读也不证明连线和全部细节已核验。</figcaption></figure>' : ''
    preview = '<article id="material-preview"><h2>' + e(material.title) + '</h2><p class="muted">以下是已保存的文字或候选识读片段。你浏览本页不会调用 AI，也不会计作 AI 已核读。</p>' + image +
      (material.warnings?.length ? '<details><summary>解析限制与警告 · ' + material.warnings.length + '</summary>' + material.warnings.map(warning => '<p class="notice">' + e(warning) + '</p>').join('') + '</details>' : '') +
      (regions.map(region => '<section class="wb-source-region"><h3>' + e(region.locator ?? region.id) + ' <small>' + e(region.id) + '</small></h3><p>' + e(safeText(region.text.slice(0, 8000))) + '</p>' + (region.text.length > 8000 ? '<p class="muted">此片段仅显示前8000字符；请下载固定原件查看完整内容。</p>' : '') + '</section>').join('') || '<p>没有可显示的文字。图片、图形或无法解析内容请下载原件核对，不能据此当作已理解。</p>') +
      '<p class="muted">显示选定位置附近最多8个片段，不代表全文已覆盖。</p><a class="button secondary" href="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: chosen.id })) + '">下载固定原件</a></article>'
  }
  return preview + '<article id="saved-materials"><h2>已保存材料 <span class="count">' + materials.length + '</span></h2>' +
    '<p class="muted">解析保存不等于模型已阅读。核对读取缺口请展开下方“AI读取范围”。重新打开或搜索不会开始调查。</p>' +
    '<form method="get" action="/tacit/workbench" class="wb-search"><input type="hidden" name="case" value="' + e(caseId) + '"><input type="hidden" name="view" value="materials"><label>按材料名称查找<input name="q" value="' + e(query) + '" maxlength="500" placeholder="例如：聊天、生产、图片"></label><button class="secondary" type="submit">查找材料</button></form>' +
    (matches.slice(page * 20, (page + 1) * 20).map(revision => {
      const material = revision.value as Material
      return '<div class="wb-material-row"><div><strong>' + e(material.title) + '</strong><p class="meta">' + e(material.kind) + ' · ' + material.regions.length + ' 个文字片段 · ' +
        (material.coverage === 'complete' ? '解析范围完整，不代表已核读' : material.coverage === 'partial' ? '部分可解析，仍有缺口' : '解析范围需核对') + ((material as { historical?: boolean }).historical ? ' · 历史材料' : '') + '</p></div><a href="' + e(viewUrl(caseId, 'materials', { source: material.id })) + '#material-preview">查看文字与原件 →</a></div>'
    }).join('') || '<p class="wb-empty">' + (query ? '没有名称匹配的材料。请换个关键词，或清空搜索查看全部。' : '尚未保存材料。请在上方选择资料文件夹并提交。') + '</p>') +
    '<div class="wb-actions">' + (page > 0 ? '<a href="' + e(links(page - 1)) + '#saved-materials">上一页</a>' : '') + '<span class="muted">第 ' + (page + 1) + ' 页 · 匹配 ' + matches.length + ' 份，每页最多20份</span>' + (matches.length > (page + 1) * 20 ? '<a href="' + e(links(page + 1)) + '#saved-materials">下一页</a>' : '') + '</div></article>'
}
