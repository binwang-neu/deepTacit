/** Reproducible material inventory; parsing is never semantic or business validation. */
import { domainDigest } from '../domain/repository.ts'
import type { Material } from '../execution/types.ts'

export function workGraphBaseline(materials: Material[]) {
  // These are reproducible search leads only. A matching chat/OCR phrase never
  // proves that an actual acceptance instance or a verified rule exists.
  const index = (pattern: RegExp) => materials.flatMap(source => source.regions.filter(region => pattern.test(region.text)).map(region => ({
    sourceId: source.id, sourceHash: source.hash, regionId: region.id, locator: region.locator, excerpt: region.text.slice(0, 500),
    coverage: source.coverage, status: 'search_hint_not_fact', expertConfirmation: false,
  })))
  const records = [...materials].sort((a, b) => a.id.localeCompare(b.id)).map(source => ({
    id: source.id, hash: source.hash, title: source.title, kind: source.kind, paths: source.paths, parents: source.parents,
    parserVersion: source.parserVersion ?? null, coverage: source.coverage, regionCount: source.regions.length,
    contentDigest: domainDigest(source.regions), warnings: source.warnings,
    images: source.images.map(image => ({ ...image, materialIds: materials.filter(item => item.hash === image.hash).map(item => item.id),
      originalVisualRead: 'not_verified' })),
    attachments: source.attachments.map(attachment => ({ ...attachment,
      availability: attachment.materialId && materials.some(item => item.id === attachment.materialId) ? 'snapshotted' : 'unresolved' })),
    links: source.links.map(link => ({ ...link, access: 'not_attempted', snapshotMaterialId: null,
      impact: '关联原件尚未核读，不得据此关闭相关结论' })),
  }))
  return { schema: 'deeptacit.work-graph-baseline.v1', inputDigest: domainDigest(records), records,
    traceMaterialIndex: { status: 'unverified_material_index',
      requirementEvolution: index(/需求|修改|更正|复测|实现|调整/),
      acceptanceInstanceLeads: index(/参验|验收|汇合|返工|批次|轮次/),
      warning: '词语命中仅帮助定位原件，不判断轨迹类型、同一业务身份、规则成立或真实实例数量。' },
    summary: { originalFiles: materials.filter(item => !item.parents.length).length, materials: materials.length,
      regions: materials.reduce((sum, item) => sum + item.regions.length, 0),
      links: materials.reduce((sum, item) => sum + item.links.length, 0),
      images: materials.filter(item => /^(png|jpe?g|webp|gif|tiff?|bmp)$/.test(item.kind)).length,
      incomplete: materials.filter(item => item.coverage !== 'complete').length },
    businessReadiness: { acceptanceInstances: { verifiedCount: 0, requiredCount: 3, status: 'pending_evidence' },
      implementationMatters: { verifiedCount: 0, requiredCount: 3, status: 'pending_evidence' },
      explanation: '材料清单不能证明存在完整实际验收实例。须经共享调查链路核读、独立核验并由专家最终审阅。',
      expertConfirmation: false, modelValidation: 'not_run' },
  }
}
