/** Read-only Skill subgraph. Edges come only from the selected immutable compilation and pinned references. */
import type { DomainRevision } from '../domain/contracts.ts'
import type { DomainRepository } from '../domain/repository.ts'
import { revisionChanges } from '../domain/impact.ts'
import { domainDigest } from '../domain/repository.ts'
import { escape as e } from '../page.ts'
import { relationCanvasView, type RelationCanvas, type RelationNode, type RelationGroup } from '../work-graph/relation-canvas-view.ts'
import { readSkillBundle, readSkillOutput } from './service.ts'
import type { SkillBundle } from './compiler.ts'
import type { SkillCandidate, SkillSpec } from './contracts.ts'
import type { CapabilityBundle } from './capabilities.ts'
import type { SkillOutput } from './delivery.ts'
import type { Material } from '../execution/types.ts'

const fields = (value: unknown) => '<pre>' + e(JSON.stringify(value, null, 2)) + '</pre>'
const paragraph = (label: string, value: string) => '<h4>' + e(label) + '</h4><p>' + e(value) + '</p>'

export function skillGraph(repository: DomainRepository, caseId: string, candidate: DomainRevision, selected: SkillBundle,
  output?: SkillOutput): RelationCanvas {
  const canvas: RelationCanvas = { nodes: [], edges: [], warnings: [] }
  const warnings = new Set<string>(), nodes = new Map<string, RelationNode>()
  const revisions = repository.revisions(caseId), byId = new Map(revisions.map(r => [r.id, r]))
  const latest = new Map(revisions.map(r => [r.objectId, r])), value = candidate.value as SkillCandidate
  if (candidate.caseId !== caseId || candidate.kind !== 'skill_candidate') throw new Error('技能图谱候选不属于当前事项')
  const exactSpec = byId.get(value.specRevisionId)
  const spec = exactSpec?.kind === 'skill_spec' ? (exactSpec.value as { spec?: SkillSpec }).spec : undefined
  const capRevision = value.schema === 'deeptacit.skill-candidate.v2' ? byId.get(value.capabilityBundleRevisionId) : undefined
  const capBundle = capRevision?.kind === 'skill_capability_bundle' ? capRevision.value as CapabilityBundle : undefined
  const add = (node: RelationNode) => {
    if (nodes.has(node.id)) return node.id
    if (nodes.size >= 160) { warnings.add('本页显示前160个节点；可切换独立 Skill 缩小范围，包内文件保留完整记录。'); return undefined }
    nodes.set(node.id, node); return node.id
  }
  const edge = (from: string | undefined, to: string | undefined, label: string, detail: string) => {
    if (!from || !to || !nodes.has(from) || !nodes.has(to)) return
    const id = 'sg-edge-' + domainDigest([from, to, label])
    if (!canvas.edges.some(edge => edge.id === id)) canvas.edges.push({ id, from, to, label, type: 'dependency',
      detail: '<p class="eyebrow">连线依据 · 保存的引用关系</p><h3>' + e(label) + '</h3>' + paragraph('起点', nodes.get(from)!.title) + paragraph('终点', nodes.get(to)!.title) + detail + '<p>引用关系不表示业务因果、核验通过或人工批准。</p>' })
  }
  const pkgId = (bundle: SkillBundle) => 'sg-package-' + domainDigest([candidate.id, bundle.manifest.name])
  const packageNode = (bundle: SkillBundle) => add({ id: pkgId(bundle), title: bundle.manifest.title, kind: 'trace', label: 'Skill · 第 ' + candidate.revision + ' 版', lane: 0,
    meta: '编制草案 · 发布状态另行核对', search: bundle.manifest.name,
    detail: '<p class="eyebrow">Skill 包</p><h3>' + e(bundle.manifest.title) + '</h3>' + paragraph('技能标识', bundle.manifest.name) + paragraph('确切候选修订', candidate.id) +
      paragraph('生成时间', candidate.at) + paragraph('用途边界', '编制草案；不表示独立核验通过或正式发布。') +
      '<h4>包内文件</h4>' + fields(bundle.files.map(file => file.path)) + '<h4>包清单与内容摘要</h4>' + fields(bundle.manifest) })
  const root = packageNode(selected)!
  const check = revisions.filter(r => r.kind === 'skill_check' && (r.value as { candidateRevisionId?: string }).candidateRevisionId === candidate.id).at(-1)
  const checkValue = check?.value as { bundleDigest?: string; checks?: { ruleId: string; verdict: string; rationale: string; gaps: string[] }[] } | undefined
  const checkStale = check ? revisionChanges(repository, caseId, check.id).length > 0 : false
  if (revisionChanges(repository, caseId, candidate.id).length) warnings.add('该候选依据已变化，图谱保留原始引用；已有核验不能作为当前有效结论。')
  const checks = checkValue?.bundleDigest === value.bundleDigest ? checkValue.checks ?? [] : []
  if (latest.get(candidate.objectId)?.id !== candidate.id) warnings.add('正在查看历史草案，图谱保留编制时引用，不自动替换为最新依据。')
  if (!spec) warnings.add('缺少本案件的确切技能规格，未根据其他版本补造关系。')
  if (capBundle && (capBundle.sourceSpecRevisionId !== value.specRevisionId || value.schema === 'deeptacit.skill-candidate.v2' && domainDigest(capBundle) !== value.capabilityBundleDigest)) warnings.add('能力包与规格修订不匹配，未生成能力关系。')
  const capabilities = spec && capBundle?.sourceSpecRevisionId === value.specRevisionId && value.schema === 'deeptacit.skill-candidate.v2' && domainDigest(capBundle) === value.capabilityBundleDigest ? capBundle.capabilities.filter(cap =>
    selected.manifest.schema !== 'deeptacit.skill-package.v1' && selected.manifest.capabilityIds.includes(cap.capabilityId)) :
    selected.manifest.schema === 'deeptacit.skill-package.v1' ? (spec?.steps ?? []).map(step => ({ capabilityId: step.id, title: step.instruction, ruleIds: step.ruleIds,
      stepIds: [step.id], inputKeys: step.inputKeys, outputKeys: step.outputKeys ?? [] })) : []
  if (spec && !capabilities.length) warnings.add('未找到该包的确切能力索引；请核读包内文件，未按标题推测能力关联。')
  const ruleIds = new Set(capabilities.flatMap(cap => cap.ruleIds))
  const selectedRules = spec?.rules.filter(rule => ruleIds.has(rule.id)) ?? []
  for (const cap of capabilities) {
    const id = add({ id: 'sg-cap-' + cap.capabilityId, title: cap.title, kind: 'event', label: '能力', lane: 1, meta: '输入 → 判断 → 输出', search: cap.capabilityId,
      detail: '<p class="eyebrow">能力</p><h3>' + e(cap.title) + '</h3><h4>输入与输出契约</h4>' + fields({ inputs: spec?.inputs.filter(input => cap.inputKeys.includes(input.key)),
        outputs: spec?.outputs.filter(item => cap.outputKeys.includes(item.key)), ruleIds: cap.ruleIds }) +
        '<h4>判断步骤</h4>' + fields(spec?.steps.filter(step => cap.stepIds.includes(step.id))) +
        '<h4>规程条件、分支与完成标准</h4>' + fields(spec?.procedure?.flows.filter(flow => cap.stepIds.includes(flow.id)) ?? []) })
    const destination = output?.router.manifest.name === selected.manifest.name ? output.plan.destinations.find(d => d.capabilityId === cap.capabilityId) : undefined
    const target = destination?.destination === 'standalone' ? output?.standalones.find(bundle => bundle.manifest.name === destination.skillName) : undefined
    const owner = target ? packageNode(target) : root
    if (target) edge(root, owner, '路由至独立 Skill', fields(destination))
    edge(owner, id, '交付能力', fields(destination ?? { source: 'capabilities/index.json', capabilityId: cap.capabilityId }))
    for (const ruleId of cap.ruleIds) if (!selectedRules.some(rule => rule.id === ruleId)) warnings.add('部分能力引用的规则缺失，未补造规则节点。')
  }
  for (const rule of selectedRules) {
    const status = checks.find(check => check.ruleId === rule.id)
    const verdict = status ? ({ supported: '独立核验：支持', contradicted: '独立核验：反证', insufficient: '独立核验：证据不足' }[status.verdict] ?? '核验记录待核读') + (checkStale ? '（依据变化，需复核）' : '') : '待独立核验'
    const id = add({ id: 'sg-rule-' + rule.id, title: rule.condition, kind: 'knowledge', label: '规则 · ' + rule.id, lane: 2,
      meta: (rule.nature === 'inference' ? '推断产生' : '有证据依据') + ' · ' + verdict, search: rule.id + ' ' + rule.instruction,
      detail: '<p class="eyebrow">规则 · ' + e(rule.id) + '</p><h3>' + e(rule.condition) + '</h3>' + paragraph('动作', rule.instruction) +
        paragraph('产生方式', rule.nature === 'inference' ? '推断；支持程度由独立核验另行判断。' : '有证据依据；不等于已核验或人工批准。') +
        paragraph('核验记录', verdict + (status ? '：' + status.rationale : '')) + '<h4>例外与适用范围</h4>' + fields({ exceptions: rule.exceptions, scope: rule.sourceScopes ?? spec?.scope }) +
        '<h4>推理论证与上下文依赖</h4>' + fields({ discoveryReferences: rule.discoveryReferences, workContext: rule.workContext, citations: rule.citations }) +
        '<h4>关联追问与缺口处理</h4>' + fields(spec?.questions.filter(q => q.ruleIds.includes(rule.id))) })
    for (const cap of capabilities.filter(cap => cap.ruleIds.includes(rule.id))) edge('sg-cap-' + cap.capabilityId, id, '使用规则', fields({ capabilityId: cap.capabilityId, ruleId: rule.id }))
    for (const revisionId of rule.knowledgeRevisionIds) {
      const knowledge = byId.get(revisionId)
      if (knowledge?.kind !== 'knowledge') { warnings.add('部分知识引用无法在本案件解析，未连接到其他案件或当前版本。'); continue }
      const finding = knowledge.value as { title?: string; statement?: string }
      const source = add({ id: knowledge.id, title: finding.title ?? knowledge.objectId, kind: 'knowledge', label: '知识 · r' + knowledge.revision, lane: 3,
        meta: latest.get(knowledge.objectId)?.id === knowledge.id ? '固定知识修订 · 核验另行记录' : '引用的历史知识 · 请核对变更', search: knowledge.id,
        detail: '<p class="eyebrow">知识依据</p><h3>' + e(finding.title ?? knowledge.objectId) + '</h3>' + paragraph('修订 ID', knowledge.id) + paragraph('记录时间', knowledge.at) +
          '<h4>知识、论证与未决问题</h4>' + fields(knowledge.value) })
      edge(id, source, '依据知识', fields({ specRevisionId: value.specRevisionId, ruleId: rule.id, knowledgeRevisionId: revisionId }))
    }
    for (const citation of rule.citations) {
      const revision = byId.get(citation.materialRevisionId), material = revision?.kind === 'material' ? revision.value as Material : undefined
      const region = material?.regions.find(item => item.id === citation.regionId)
      if (!revision || !material || !region || !region.text.includes(citation.quote)) { warnings.add('部分引文的确切材料版本或位置不可解析，未用当前原件替代。'); continue }
      const source = add({ id: revision.id, title: material.title, kind: 'material', label: '材料 · r' + revision.revision, lane: 3,
        meta: latest.get(revision.objectId)?.id === revision.id ? '固定原件 · 非业务结论' : '引用的历史原件 · 请核对变更', search: revision.id,
        detail: '<p class="eyebrow">证据材料</p><h3>' + e(material.title) + '</h3>' + paragraph('确切材料修订', revision.id) + paragraph('内容摘要', material.hash) +
          '<a class="button secondary" target="_blank" rel="noopener" href="' + e('/tacit/api/material?' + new URLSearchParams({ case: caseId, revision: revision.id })) + '">打开该修订固定原件</a>' +
          '<h4>本包引用的原文</h4>' + selectedRules.flatMap(rule => rule.citations.filter(c => c.materialRevisionId === revision.id).map(c =>
            '<blockquote><p class="meta">' + e(rule.id + ' · ' + c.regionId) + '</p><p>' + e(c.quote) + '</p></blockquote>')).join('') })
      edge(id, source, '引用原文', paragraph('原文位置', region.locator) + paragraph('引用', citation.quote) + paragraph('材料修订', revision.id))
    }
  }
  canvas.nodes = [...nodes.values()]; canvas.warnings = [...warnings]
  return canvas
}

export function skillGraphView(canvas: RelationCanvas, caseId: string, candidateId: string, packageName: string, params: URLSearchParams): string {
  return relationCanvasView(canvas, params, { id: 'skill-graph', label: '技能图谱 Skill Graph', context: { skillScope: 'single', candidate: candidateId, package: packageName }, lanes: ['Skill', '交付能力', '判断规则', '知识与材料依据'],
    help: '连线来自所选版本的路由、能力、规则和证据引用。点击节点或连线查看依据；推断产生方式与核验支持程度分别显示，引用不代表核验通过。可拖动、缩放、搜索或切换列表。',
    href: extra => '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills', skillScope: 'single', candidate: candidateId, package: packageName,
      ...(params.get('file') ? { file: params.get('file')! } : {}), ...extra }) + '#skill-graph' })
}

/** Same latest-per-object scope as the download list. Only exact shared revision IDs merge across Skills. */
export function allSkillGraphs(repository: DomainRepository, stateDir: string, caseId: string): { canvas: RelationCanvas; count: number } {
  const candidates = [...new Map(repository.revisions(caseId).map(r => [r.objectId, r])).values()].filter(r => r.kind === 'skill_candidate').reverse()
  const graphs: RelationCanvas[] = [], groups: RelationGroup[] = []
  const warnings = new Set<string>()
  for (const [groupIndex, candidate] of candidates.entries()) {
    const groupNumber = groupIndex + 1
    const value = candidate.value as SkillCandidate
    try {
      const bundle = readSkillBundle(repository, stateDir, caseId, candidate.id)
      const output = value.schema === 'deeptacit.skill-candidate.v2' && value.outputDigest ? readSkillOutput(repository, stateDir, caseId, candidate.id) : undefined
      const graph = skillGraph(repository, caseId, candidate, bundle, output)
      const remap = (id: string) => id.startsWith('sg-') ? candidate.id + ':' + id : id
      const inventory = [bundle, ...(output?.standalones ?? []), ...(output?.standaloneDrafts ?? []).map(d => d.bundle)]
      // Unpromoted subpackages are saved artifacts, never execution destinations.
      for (const draft of output?.standaloneDrafts ?? []) {
        const draftId = 'sg-package-' + domainDigest([candidate.id, draft.bundle.manifest.name])
        graph.nodes.push({ id: draftId, title: draft.bundle.manifest.title, kind: 'trace', label: '独立核验草案', lane: 0, meta: '未晋级 · 路由仍拥有执行能力',
          detail: '<h3>' + e(draft.bundle.manifest.title) + '</h3>' + paragraph('候选修订', candidate.id) + '<h4>阻断说明</h4>' + fields(draft.blockers) })
        const rootId = 'sg-package-' + domainDigest([candidate.id, bundle.manifest.name])
        graph.edges.push({ id: 'sg-draft-' + draft.capabilityId, from: rootId, to: draftId, label: '附带核验草案', type: 'dependency',
          detail: '<h3>附带核验草案</h3><p>来自该版本输出清单；仅为隔离核验产物，未授予执行或发布资格。</p>' + fields(draft.blockers) })
        const capabilityId = 'sg-cap-' + draft.capabilityId
        if (graph.nodes.some(node => node.id === capabilityId)) graph.edges.push({ id: 'sg-draft-capability-' + draft.capabilityId,
          from: draftId, to: capabilityId, label: '草案对应能力', type: 'dependency',
          detail: '<h3>草案对应能力</h3><p>来自固定输出清单的 capabilityId，仅表示草案编制范围；执行归属仍由主包路由决定。</p>' + fields({ capabilityId: draft.capabilityId, skillName: draft.bundle.manifest.name }) })
      }
      const packageIds = graph.nodes.filter(node => node.kind === 'trace').map(node => remap(node.id))
      const draftCount = output?.standaloneDrafts?.length ?? 0
      groups.push({ id: candidate.id, title: '第 ' + groupNumber + ' 组 · ' + (packageIds.length > 1 ? '组合技能包' : '单技能包'),
        meta: packageIds.length + ' 个 Skill 草案' + (draftCount ? ' · 含 ' + draftCount + ' 个未晋级子草案' : ''), nodeIds: packageIds })
      const nodeList = graph.nodes.map(node => {
        const pkg = node.kind === 'trace' ? inventory.find(pkg => node.id === 'sg-package-' + domainDigest([candidate.id, pkg.manifest.name])) : undefined
        const isRoot = pkg?.manifest.name === bundle.manifest.name
        const role = pkg ? isRoot ? '主 Skill · 第 ' + candidate.revision + ' 版' : output?.standaloneDrafts?.some(d => d.bundle.manifest.name === pkg.manifest.name) ? '子草案 · 未晋级' : '独立子 Skill' : node.label
        const detail = (pkg ? '<div class="wg-inspector-actions"><a class="button" href="' + e('/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills',
          skillScope: 'single', candidate: candidate.id, package: pkg.manifest.name })) + '#skill-reader">查看此技能的内部图谱与文件 →</a></div>' + paragraph('所属技能组', '第 ' + groupNumber + ' 组 · ' + bundle.manifest.title) : '') + node.detail
        return { ...node, label: role, id: remap(node.id), search: (node.search ?? '') + ' ' + bundle.manifest.name, detail }
      })
      graphs.push({ nodes: nodeList, edges: graph.edges.map(edge => ({ ...edge, id: remap(edge.id), from: remap(edge.from), to: remap(edge.to) })), warnings: graph.warnings })
    } catch {
      warnings.add('有技能包无法读取或摘要校验未通过，已保留节点提示；未用其他版本替代。')
      groups.push({ id: candidate.id, title: '第 ' + groupNumber + ' 组 · 包不可读', meta: '数量待核对', nodeIds: ['sg-unavailable-' + candidate.id] })
      graphs.push({ nodes: [{ id: 'sg-unavailable-' + candidate.id, title: candidate.objectId.replace(/^skill-candidate-/, ''), kind: 'trace', label: 'Skill · 第 ' + candidate.revision + ' 版',
        lane: 0, meta: '包不可读 · 需核对', detail: '<h3>该版本技能包暂不可读</h3>' + paragraph('候选修订', candidate.id) + '<p>没有补造能力或证据关系，请核对保存的原始包。</p>' }], edges: [], warnings: [] })
    }
  }
  const nodes = new Map<string, RelationNode>()
  const add = (node: RelationNode) => {
    const old = nodes.get(node.id)
    if (old) { if (!old.detail.includes(node.detail)) old.detail += '<hr><p class="meta">另一技能的固定引用记录</p>' + node.detail; return }
    if (nodes.size < 160) nodes.set(node.id, { ...node })
    else warnings.add('总览达到160个节点的显示上限；已优先保留技能节点，进入单技能查看完整依据。')
  }
  for (const graph of graphs) for (const node of graph.nodes.filter(n => n.kind === 'trace')) add(node)
  // Round robin prevents the first large Skill from consuming the entire evidence viewport.
  const rest = graphs.map(graph => graph.nodes.filter(n => n.kind !== 'trace'))
  for (let index = 0; index < Math.max(0, ...rest.map(nodes => nodes.length)); index++) for (const list of rest) if (list[index]) add(list[index]!)
  for (const graph of graphs) for (const warning of graph.warnings) warnings.add(warning)
  return { count: candidates.length, canvas: { nodes: [...nodes.values()], edges: graphs.flatMap(graph => graph.edges).filter(edge => nodes.has(edge.from) && nodes.has(edge.to)), warnings: [...warnings], groups: groups.map(group => ({ ...group, nodeIds: group.nodeIds.filter(id => nodes.has(id)) })) } }
}

export function allSkillGraphView(repository: DomainRepository, stateDir: string, caseId: string, params: URLSearchParams, compactControls = false): string {
  const { canvas, count } = allSkillGraphs(repository, stateDir, caseId)
  return '<article id="skill-reader"><h2>技能图谱 <span class="meta">Skill Graph</span></h2><p><b>当前范围：本事项全部技能 · ' + count + ' 组最新草案</b>，与上方技能下载栏一致；每组使用独立边框，主 Skill 和附带子草案置于组内。历史版本在单技能详情中查看。</p>' +
    '<p>点击技能节点，在侧栏进入该技能的内部图谱、文件与版本记录。技能仅在引用同一确切知识或材料修订时共用依据节点，不根据名称相似补造依赖。</p>' +
    relationCanvasView(canvas, params, { id: 'skill-graph', compactControls, label: '本事项全部技能图谱', context: { skillScope: 'all' }, lanes: ['技能组（主包与子草案）', '交付能力', '判断规则', '知识与材料依据'],
      help: '范围：本事项各技能的最新草案，与下载清单一致。连线来自实际路由、能力及证据引用；共享依据不代表技能互相调用，草案不表示发布通过。',
      href: extra => '/tacit/workbench?' + new URLSearchParams({ case: caseId, view: 'skills', skillScope: 'all', ...extra }) + '#skill-graph' }) + '</article>'
}
