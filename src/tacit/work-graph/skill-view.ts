/** Read-only compilation guidance from exact stored relationships; never infers relevance from keywords. */
import { randomUUID } from 'node:crypto'
import { canonical, type DomainRepository } from '../domain/repository.ts'
import type { DomainRevision } from '../domain/contracts.ts'
import { caseImpact } from '../domain/impact.ts'
import { ClaimCheckSchema } from '../domain/publication.ts'
import { FindingSchema, type Finding, type Material, type Output } from '../execution/types.ts'
import { escape as e } from '../page.ts'

export function workSkillKnowledge(repository: DomainRepository, caseId: string) {
  const all = repository.revisions(caseId), known = new Map(all.map(r => [r.id, r])), latest = new Map(all.map(r => [r.objectId, r]))
  const impact = caseImpact(repository, caseId), changed = new Set(impact.affected.map(r => r.revisionId))
  const dependencies = new Map<string, string[]>()
  for (const edge of impact.dependencies) if (edge.propagates !== false) dependencies.set(edge.revisionId, [...dependencies.get(edge.revisionId) ?? [], edge.dependsOn])
  return [...latest.values()].filter(r => r.kind === 'knowledge' && (r.value as Finding).workGraphRevisionIds?.length).map(revision => {
    const finding = revision.value as Finding, blockers: string[] = [], traces = new Map<string, DomainRevision>(), visited = new Set<string>()
    const visit = (id: string) => {
      if (visited.has(id)) return
      visited.add(id)
      const item = known.get(id)
      if (!item) { blockers.push('关联记录缺失，不能跨案件补取'); return }
      if (item.kind === 'work_trace') { traces.set(item.id, item); return }
      const value = item.value as { traceRevisionId?: string; eventRevisionIds?: string[]; fromRevisionId?: string; toRevisionId?: string }
      for (const next of [value.traceRevisionId, ...value.eventRevisionIds ?? [], value.fromRevisionId, value.toRevisionId]) if (next) visit(next)
    }
    for (const id of finding.workGraphRevisionIds ?? []) visit(id)
    const closure = new Set<string>()
    const depend = (id: string) => { if (closure.has(id)) return; closure.add(id); for (const next of dependencies.get(id) ?? []) depend(next) }
    depend(revision.id)
    if ([...closure].some(id => changed.has(id) || known.has(id) && latest.get(known.get(id)!.objectId)?.id !== id)) blockers.push('依据或关联轨迹已变化，需要先复核')
    if (!FindingSchema.safeParse(finding).success) blockers.push('知识结构不完整，需要先补齐或复核')
    if (!traces.size) blockers.push('缺少可解析的业务轨迹')
    const materials = (impact.dependencies.filter(edge => edge.revisionId === revision.id).map(edge => known.get(edge.dependsOn)))
    const evidence = [...(finding.citations ?? []).map(c => ({ ...c, role: '支持引用' })), ...(finding.counterEvidence ?? []).map(c => ({ ...c, role: '反证对照' }))].map(citation => {
      const source = materials.find(item => item?.kind === 'material' && item.objectId === citation.sourceId)
      const region = (source?.value as Material | undefined)?.regions?.find(r => r.id === citation.regionId && r.text.includes(citation.quote))
      if (!source || !region) blockers.push('原文引用缺少可定位的确切材料版本')
      return { ...citation, source: source && region ? source : undefined, locator: region?.locator }
    })
    if (!evidence.length) blockers.push('缺少原文证据')
    let verification = '待独立核验', verificationAt = ''
    for (const candidate of all.filter(r => r.kind === 'candidate' && (r.value as { componentRevisionIds?: string[] }).componentRevisionIds?.includes(revision.id))) {
      const check = latest.get('verification-' + candidate.id)
      if (!check || check.actor === candidate.actor || check.inputSnapshot !== candidate.inputSnapshot || changed.has(check.id) || changed.has(candidate.id)
        || latest.get(candidate.objectId)?.id !== candidate.id) continue
      const value = check.value as { candidateRevisionId?: string; checks?: unknown[] }
      const output = (candidate.value as { output?: Output }).output
      if (value.candidateRevisionId !== candidate.id || !output?.knowledge.some(k => k.key === finding.key && canonical(k.scope) === canonical(finding.scope))) continue
      const item = value.checks?.map(raw => ClaimCheckSchema.safeParse(raw)).find(result => result.success && result.data.group === 'knowledge' && result.data.key === finding.key)
      if (!item?.success || item.data.verdict !== 'insufficient' && !item.data.citations.length || check.at < verificationAt) continue
      verificationAt = check.at
      verification = { supported: '该条知识有独立核验支持记录', contradicted: '独立核验发现反证', insufficient: '独立核验：证据不足' }[item.data.verdict]
    }
    if (verification === '独立核验发现反证') blockers.push('存在独立核验反证，请先处理后再编制')
    if (blockers.some(b => b.includes('变化'))) verification = '依据变化，原核验不能作为当前结论'
    return { revision, finding, links: (finding.workGraphRevisionIds ?? []).flatMap(id => known.get(id) ? [known.get(id)!] : []), traces: [...traces.values()], evidence, verification, blockers: [...new Set(blockers)] }
  })
}

export function workSkillSection(repository: DomainRepository, caseId: string, token: string): string {
  const choices = workSkillKnowledge(repository, caseId)
  const traces = new Map(choices.flatMap(choice => choice.traces.map(trace => [trace.id, trace] as const)))
  const hidden = (name: string, value: string | number) => `<input type="hidden" name="${name}" value="${e(value)}">`
  const scopeNames: Record<string, string> = { process: '流程', product: '产品', stage: '阶段', batch: '批次', node: '节点', sopVersion: 'SOP版本', project: '项目', inspectionBatch: '检验批', acceptanceRound: '验收轮次' }
  const readonly = repository.readOnly()
  return '<article id="work-skills"><h2>按工作目标编制 Skill</h2><p>先说明技能要帮助谁完成什么工作，再核对每条依据能支持的行为。技能数量由工作边界与打包方式决定。</p>' +
    '<p>本次草案包含四层产物：Agent 可读的 SKILL.md、条件与分支规程、证据与版本记录、路径行为评测要求。等待、升级和完成标准会明确列出；路径要求仍需另拟保留场景做真实评测。</p>' +
    '<p class="muted">“验收辅助检查”和“需求实施核对”是此前试点的两个目标。已有试点候选及其验收要求继续保留，新目标可单独创建。</p>' +
    (readonly ? '<p>只读恢复模式：只能核读关联依据。</p>' : '<form method="post" action="/tacit/skills/request" data-work-skill-form>' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) + hidden('expectedRevision', 0) +
      '<h3>1. 确定本次目标</h3><label>技能标识<input name="name" required pattern="deeptacit-[a-z0-9]+(-[a-z0-9]+)*" maxlength="64" placeholder="例如 deeptacit-participant-record-check"></label>' +
      '<label>希望技能帮助完成什么工作？<textarea name="objective" required maxlength="4000" placeholder="例如：帮助验收负责人，按本次实际参验者检查本批记录缺项，输出缺项、必要追问与原文依据。"></textarea></label>' +
      '<label>打包方式<select name="outputMode"><option value="single">单个 Skill：集中完成本次目标</option><option value="pack">能力包：按独立工作能力拆分，并生成路由入口</option></select></label><p class="muted">能力包不预设两个技能；实际能力拆分与阻断项在草案中核对。</p>') +
    '<h3>2. 核对关联依据</h3><p>下方关联来自已保存的确切引用，不表示系统已判断它适合你填写的目标。重点核对“支持的行为”和“适用条件”。候选依据仍需独立核验。</p>' +
    '<label>按已关联业务轨迹筛选<select data-skill-trace-filter data-work-ui disabled><option value="">全部轨迹</option>' + [...traces.values()].map(trace => '<option value="' + e(trace.id) + '">' + e((trace.value as { title: string }).title) + ' · r' + trace.revision + '</option>').join('') + '</select></label>' +
    '<div class="ws-knowledge-list">' + (choices.map(choice => {
      const { finding, revision, blockers } = choice
      const label = '依据 · ' + finding.title
      return '<section class="ws-knowledge" data-skill-knowledge data-skill-traces="' + e(JSON.stringify(choice.traces.map(t => t.id))) + '">' +
        '<label class="wb-check"><input type="checkbox" name="knowledgeRevisionIds" value="' + e(revision.id) + '"' + (readonly || blockers.length ? ' disabled' : '') + '><strong>' + e(label) + '</strong></label>' +
        '<p class="meta">' + e(choice.verification) + ' · 知识 r' + revision.revision + ' · ' + (finding.kind === 'inference' ? '推断，不能提升为材料明示' : '结论性质：' + e(({ rule: '规则候选', requirement: '业务要求', proposal: '建议', decision: '决策记录', implementation_report: '实施自报', business_retest: '业务复测', conflict: '冲突记录' })[finding.kind])) + '</p>' +
        (blockers.length ? '<p class="notice">暂不可选：' + e(blockers.join('；')) + '</p>' : '') +
        '<p><b>编制用途：</b>' + (finding.rule ? '结构化规则候选' : '背景与边界参考，尚未结构化为规则') + '</p>' +
        '<p><b>支持的行为：</b>' + e(finding.rule?.guidance ?? '尚未记录操作规则；可为目标提供背景、限制或反证，不能直接作为执行步骤。') + '</p>' +
        '<p><b>适用条件：</b>' + e(finding.rule?.conditions.join('；') ?? '未结构化记录') + '</p>' +
        '<p class="meta">适用范围：' + e(Object.entries(finding.scope ?? {}).filter(([, v]) => v).map(([k, v]) => (scopeNames[k] ?? k) + '：' + v).join(' · ') || '未知') + '</p>' +
        '<p class="meta">已记录关联：本条知识引用 ' + e(choice.links.map(link => ({ work_trace: '轨迹', work_event: '事件', work_decision: '决策', work_relation: '关系' } as Record<string, string>)[link.kind] + '「' + ((link.value as { title?: string }).title ?? link.objectId) + '」r' + link.revision).join('；') || '缺失') + '</p>' +
        '<p><b>关联轨迹：</b>' + (choice.traces.map(trace => '<a href="/tacit/workbench?' + e(new URLSearchParams({ case: caseId, view: 'work', selected: trace.id })) + '#work-record">' + e((trace.value as { title: string }).title) + ' · r' + trace.revision + '</a>').join('；') || '缺失') + '</p>' +
        '<details><summary>核读原文、输入与限制（' + choice.evidence.length + ' 处引用）</summary><p>' + e(finding.statement) + '</p><p>必要输入：' + e(finding.rule?.requiredInputs.join('；') ?? '未记录') + '</p><p>例外：' + e(finding.rule?.exceptions.join('；') || '未记录') + '</p><p>限制：' + e(finding.uncertainty) + '</p>' +
        choice.evidence.map(citation => '<blockquote><p class="meta">' + e(citation.role) + '</p><p>' + e(citation.quote) + '</p><p class="meta">' + e(citation.source ? (citation.source.value as Material).title + ' · 材料 r' + citation.source.revision : citation.sourceId + '（版本缺失）') + ' · ' + e(citation.locator ?? citation.regionId) + '</p>' +
          (citation.source ? '<a class="button secondary" target="_blank" rel="noopener" href="/tacit/api/material?' + e(new URLSearchParams({ case: caseId, revision: citation.source.id })) + '">打开该版本原件</a>' : '') + '</blockquote>').join('') + '</details></section>'
    }).join('') || '<p>暂无带业务轨迹的知识。请先调查材料；这里不会自动编造编制依据。</p>') + '</div>' +
    (readonly ? '' : '<h3>3. 提交编制</h3><p data-skill-selection-summary role="status" aria-live="polite">请至少选择一条适用依据，并核对它与目标的关联。</p><p data-skill-scope-warning class="notice" hidden></p><p>提交会调用 AI 编制草案。之后仍需独立规则核验、行为评测和人工批准；编制不等于发布。</p><button type="submit"' + (!choices.some(c => !c.blockers.length) ? ' disabled' : '') + '>编制 Skill 草案（调用 AI）</button></form>') +
    '<p><a class="button secondary" href="/tacit/workbench?case=' + e(encodeURIComponent(caseId)) + '&amp;view=advanced#business-skills">查看已有技能、更新请求与评测记录 →</a></p></article>'
}
