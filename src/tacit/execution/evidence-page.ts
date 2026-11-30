/** Human-readable local evidence browser shared by collect-only and model investigations. */
import { searchEvidence, collectionReadiness, sourceLabel } from './evidence-workspace.ts'
import type { Run } from './types.ts'
const e = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const kinds: Record<string, string> = { all: '所有材料', docx: '聊天与Word', image: '图片（识别文字）', remote: '关联网页', pdf: 'PDF', xlsx: '电子表格', text: '文本' }
const covers: Record<string, string> = { all: '所有读取状态', complete: '结构读取完成', partial: '局部读取', unreadable: '不可读', permission_required: '需要权限', unsupported: '暂不支持' }
export function evidenceWorkspace(run: Run, params: URLSearchParams): string {
  const raw = { browse: '1' as const, ...Object.fromEntries(['q', 'kind', 'coverage', 'history', 'offset', 'material', 'browse'].filter(k => params.has(k)).map(k => [k, params.get(k)!])) }
  const result = searchEvidence(run, raw), ready = collectionReadiness(run), q = result.query
  const link = (updates: Record<string, string>, anchor = 'materials') => {
    const fields = new URLSearchParams({ run: run.id, ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])), ...updates })
    return '/investigation?' + e(fields.toString()) + '#' + anchor
  }
  const select = (name: string, items: Record<string, string>, selected: string) => '<select name="' + name + '">' + Object.entries(items).map(([value, title]) => '<option value="' + e(value) + '"' + (value === selected ? ' selected' : '') + '>' + e(title) + '</option>').join('') + '</select>'
  const filtered = Boolean(q.q || q.kind !== 'all' || q.coverage !== 'all' || q.material || q.history !== 'current' || q.browse === '1')
  const filters: { label: string; clear: Record<string, string> }[] = []
  if (q.q) filters.push({ label: '关键词：' + q.q, clear: { q: '', offset: '0' } })
  if (q.kind !== 'all') filters.push({ label: kinds[q.kind]!, clear: { kind: 'all', offset: '0' } })
  if (q.coverage !== 'all') filters.push({ label: covers[q.coverage]!, clear: { coverage: 'all', offset: '0' } })
  if (q.material) filters.push({ label: '指定来源', clear: { material: '', offset: '0' } })
  if (q.history === 'all') filters.push({ label: '包含历史', clear: { history: 'current', offset: '0' } })
  return '<section id="materials"><h2>查看聊天、图片和附件原文</h2><p class="muted">点击文件名打开原文；输入聊天中的关键词可以查找相关片段。这里展示材料，不代表已经生成业务分析。</p><p>' + ready.originals + ' 份当前原件 · ' + ready.readableRegions + ' 个可读区域 · ' + ready.images + ' 张图片 · ' + ready.links + ' 个关联链接</p>'
    + '<p>' + (ready.hasAnalysis ? '本轮已生成候选分析，可继续核读原始依据。' : '本轮尚未生成业务分析。可以先检索原文、检查截图上下文和补齐材料；检索不会调用模型。') + '</p>'
    + '<p class="muted">不可读材料 ' + ready.unreadable + ' 份；缺少附件本体 ' + ready.missingAttachments + ' 项；链接未尝试 ' + ready.linksUnattempted + ' 个，读取不完整 ' + ready.linksIncomplete + ' 个。'
    + '本轮新增外链读取 ' + ready.newLinkReads + ' 次，沿用既有读取记录 ' + ready.reusedLinks + ' 次。</p>'
    + '<div class="actions quick-filters"><a class="button secondary" href="' + link({ q: '', kind: 'all', coverage: 'all', material: '', history: 'current', offset: '0', browse: '1' }) + '">全部材料</a><a class="button secondary" href="' + link({ q: '', kind: 'image', coverage: 'all', material: '', history: 'current', offset: '0', browse: '1' }) + '">查看图片 · ' + ready.images + '</a><a class="button secondary" href="' + link({ q: '', kind: 'all', coverage: 'permission_required', material: '', history: 'current', offset: '0', browse: '1' }) + '">需要授权的材料</a></div>'
    + '<form method="get" action="/investigation#materials"><input type="hidden" name="run" value="' + e(run.id) + '"><input type="hidden" name="browse" value="1"><label>在材料中找内容<input name="q" maxlength="300" value="' + e(q.q) + '" placeholder="输入关键词或节点编号，例如报告、S-0077"></label>'
    + '<div class="fields"><label>材料类型' + select('kind', kinds, q.kind) + '</label><label>读取状态' + select('coverage', covers, q.coverage) + '</label></div>'
    + '<details' + (q.material || q.history !== 'current' ? ' open' : '') + '><summary>更多筛选：指定来源与历史版本</summary><div class="fields"><label>来源范围<select name="material"><option value="">所有来源</option>' + run.sources.filter(s => q.history === 'all' || !s.historical).map(s => '<option value="' + e(s.id) + '"' + (s.id === q.material ? ' selected' : '') + '>' + e(sourceLabel(run, s)) + '</option>').join('') + '</select></label>'
    + '<label>版本范围' + select('history', { current: '当前材料', all: '包含历史快照' }, q.history) + '</label></div></details><button>查找</button> <a class="button secondary" href="/investigation?run=' + e(run.id) + '#materials">清除筛选</a></form>'
    + (filters.length ? '<nav class="filter-chips" aria-label="已选筛选">' + filters.map(f => '<a href="' + link(f.clear) + '" aria-label="移除' + e(f.label) + '">' + e(f.label) + ' ×</a>').join('') + '</nav>' : '')
    + (filtered ? '<p>匹配 ' + result.total + (result.mode === 'sources' ? ' 份材料。输入关键词可检索正文。' : ' 个区域，筛选范围内有 ' + result.sourceCount + ' 份来源。同等相关度下交替展示不同来源；编号匹配仅用于定位，不证明属于同一业务事项。') + '</p>'
      + (!result.total ? '<div class="empty-state"><h3>' + (q.q.trim() ? '没有找到匹配材料' : '当前筛选下没有材料') + '</h3><p>'
        + (q.q.trim() ? '可以缩短关键词、使用原文中的说法，或移除上方筛选。OCR可能未识别图片中的文字，仍可直接查看图片。' : '这不代表其他材料已经读取完成，可以移除筛选或查看全部材料。') + '</p><a class="button secondary" href="'
        + (q.q.trim() ? link({ q: '', offset: '0' }) : link({ q: '', kind: 'all', coverage: 'all', material: '', history: 'current', offset: '0', browse: '1' })) + '">' + (q.q.trim() ? '清除关键词，保留其他筛选' : '查看全部材料') + '</a></div>' : '')
      + (result.total && !result.hits.length && !result.materials.length ? '<p>当前页已超出结果范围。<a class="button secondary" href="' + link({ offset: '0' }) + '">返回第一页</a></p>' : '')
      + result.materials.map(source => '<div class="finding"><a href="' + link({ source: source.sourceId, region: '' }, 'source') + '">' + e(source.title) + '</a><p class="meta">' + e(kinds[source.kind] ?? source.kind) + ' · ' + e(covers[source.coverage]) + ' · ' + source.regionCount + ' 个文字区域' + (source.historical ? ' · 历史快照' : '') + '<br>' + e(source.label) + '</p>'
        + (!source.regionCount ? '<p>尚无可读正文，打开材料查看读取说明与缺口。</p>' : '') + '</div>').join('')
      + result.hits.map(hit => '<div class="finding"><a href="' + link({ source: hit.sourceId, region: hit.region.id }, 'source') + '">' + e(hit.title) + ' · ' + e(hit.region.locator) + '</a>'
        + '<p class="meta">' + e(kinds[hit.kind] ?? hit.kind) + ' · ' + e(covers[hit.coverage]) + (hit.historical ? ' · 历史快照' : '') + ' · ' + e(hit.region.speaker ?? '说话人未知') + ' · ' + e(hit.region.businessTime ?? '业务时间未知') + '</p>'
        + hit.origins.slice(0, 3).map(origin => '<p class="meta">' + (origin.depth === 1 ? '来自：' : '上游：') + '<a href="' + link({ source: origin.sourceId, region: origin.region?.id ?? origin.locator }, 'source') + '">' + e(origin.title) + ' · ' + e(origin.locator) + '</a>'
          + (origin.historical ? ' · 历史快照' : '') + (origin.region ? '<br>聊天上下文：' + e(origin.region.speaker ?? '说话人未知') + ' · ' + e(origin.region.businessTime ?? '业务时间未知') + '<br>' + e(origin.region.text) : '') + '</p>'
          + (!origin.region && origin.context.length ? '<details><summary>查看图片所在位置的前后聊天</summary>' + origin.context.map(r => '<p>' + e(r.locator) + ' · ' + e(r.speaker ?? '说话人未知') + ' · ' + e(r.businessTime ?? '业务时间未知') + '<br>' + e(r.text) + '</p>').join('') + '</details>' : '')).join('')
        + (hit.origins.length > 3 ? '<p class="meta">共 ' + hit.origins.length + ' 处上游位置，打开结果查看来源链。</p>' : '')
        + '<blockquote>' + e(hit.region.text) + '</blockquote><details><summary>查看相邻上下文</summary>' + hit.context.map(r => '<p>' + e(r.locator) + ' · ' + e(r.text) + '</p>').join('') + '</details></div>').join('')
      + '<nav class="actions" aria-label="检索分页">' + (result.previousOffset !== undefined ? '<a class="button secondary" href="' + link({ offset: String(result.previousOffset) }) + '">上一页</a>' : '')
      + '<span>显示 ' + (result.total ? Math.min(result.offset + 1, result.total) : 0) + '–' + Math.min(result.offset + result.limit, result.total) + ' / ' + result.total + '</span>'
      + (result.nextOffset !== undefined ? '<a class="button secondary" href="' + link({ offset: String(result.nextOffset) }) + '">下一页</a>' : '') + '</nav>' : '<p class="muted">输入关键词或选择材料类型与读取状态，查看原始依据。图片结果来自OCR，图形关系仍需查看原图。</p>') + '</section>'
}
