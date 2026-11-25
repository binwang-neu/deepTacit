import { expect, test } from 'vitest'
import { JSDOM } from 'jsdom'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { workSkillKnowledge, workSkillSection } from '../src/tacit/work-graph/skill-view.ts'
import { attachSkillCompilation } from '../src/client/skill-compilation.ts'
import { withReadProjection } from '../src/tacit/domain/read-projection.ts'
import type { Finding } from '../src/tacit/execution/types.ts'
import { skillSection } from '../src/tacit/skills/view.ts'
import { domainDigest } from '../src/tacit/domain/repository.ts'
import { requestSkill } from '../src/tacit/skills/service.ts'

function fixture() {
  const f = skillFixture(), finding = f.knowledge.value as Finding
  const trace = f.write('trace', 'work_trace', { title: '动态选人讨论', traceType: 'requirement_evolution', relatedTraceRevisionIds: [] })
  const event = f.write('event', 'work_event', { title: '实际选择参验者', traceRevisionId: trace.id })
  const rule = { schema: 'deeptacit.work-rule.v1' as const, conditions: ['实际参验名单已提供'], requiredInputs: ['本次参验者'], exceptions: ['名单不明时追问'],
    guidance: '核对实际参验者的记录缺项', validFrom: null, validUntil: null }
  const knowledge = f.write('graph-rule', 'knowledge', { ...finding, title: '<script>图谱规则</script>', workGraphRevisionIds: [event.id], rule })
  return { ...f, trace, event, rule, graphKnowledge: knowledge }
}

test('guidance uses exact references and versions, exposes behavior and conditions, and has no fixed two-skill request', () => {
  const f = fixture()
  try {
    const before = f.repository.revisions('case').length
    const html = withReadProjection(f.repository, () => workSkillSection(f.repository, 'case', 'csrf'))
    const document = new JSDOM(html).window.document, form = document.querySelector('form')!
    expect(form.action).toContain('/tacit/skills/request')
    expect(form.querySelector('textarea[name="objective"]')).not.toBeNull()
    expect(form.querySelector('input[name="name"]')).not.toBeNull()
    expect([...form.querySelectorAll('select[name="outputMode"] option')].map(o => o.getAttribute('value'))).toEqual(['single', 'pack'])
    expect(form.querySelector('[name="pilot"]')).toBeNull()
    expect(document.querySelector('script')).toBeNull()
    expect(html).toContain('&lt;script&gt;图谱规则&lt;/script&gt;')
    expect(document.body.textContent).toContain('核对实际参验者的记录缺项')
    expect(document.body.textContent).toContain('实际参验名单已提供')
    expect(document.body.textContent).toContain('实际选择参验者')
    expect(document.body.textContent).toContain('动态选人讨论')
    expect(document.body.textContent).toContain('待独立核验')
    expect(document.querySelector('a[href*="api/material"]')!.getAttribute('href')).toContain(f.source.id)
    expect(document.querySelector<HTMLInputElement>('[name="knowledgeRevisionIds"]')!.disabled).toBe(false)
    expect(f.repository.revisions('case')).toHaveLength(before)
  } finally { f.close() }
})

test('changed evidence stays locatable at its old version but cannot be selected; missing foreign refs never leak', () => {
  const f = fixture()
  try {
    f.write('source', 'material', { ...(f.source.value as object), hash: 'new', regions: [{ id: 'r', locator: 'line:1', text: '新材料' }] })
    const choice = withReadProjection(f.repository, () => workSkillKnowledge(f.repository, 'case'))[0]!
    expect(choice.blockers.join('')).toContain('变化')
    expect(choice.evidence[0]!.source?.id).toBe(f.source.id)
    const doc = new JSDOM(workSkillSection(f.repository, 'case', 'csrf')).window.document
    expect(doc.querySelector<HTMLInputElement>('[name="knowledgeRevisionIds"]')!.disabled).toBe(true)
    f.write('graph-rule', 'knowledge', { ...(f.graphKnowledge.value as object), workGraphRevisionIds: ['foreign-record'] })
    expect(workSkillKnowledge(f.repository, 'case')[0]!.blockers.join('')).toContain('关联记录缺失')
  } finally { f.close() }
})

test('per-knowledge verification is distinct from the overall candidate verdict or its stored candidate flag', () => {
  const f = fixture()
  try {
    const candidate = f.write('candidate', 'candidate', { componentRevisionIds: [f.graphKnowledge.id],
      output: { matters: [], knowledge: [f.graphKnowledge.value], artifacts: [], questions: [] } })
    // The fixture author is user; a separate actor is essential, as is the exact snapshot.
    f.repository.write({ key: 'verify', caseId: 'case', objectId: 'verification-' + candidate.id, kind: 'verification', expectedRevision: 0,
      inputSnapshot: candidate.inputSnapshot, actor: 'independent-session', origin: 'agent', value: { candidateRevisionId: candidate.id, verdict: 'insufficient',
        checks: [{ group: 'knowledge', key: (f.graphKnowledge.value as Finding).key, verdict: 'supported', reasoning: '已逐项核读', citations: (f.graphKnowledge.value as Finding).citations }] } })
    expect(workSkillKnowledge(f.repository, 'case')[0]!.verification).toBe('该条知识有独立核验支持记录')
    expect((f.graphKnowledge.value as Finding).verification).toBe('candidate')
  } finally { f.close() }
})

test('selection guidance requires evidence, warns about multiple traces and clears hidden selections without submitting', () => {
  const f = fixture()
  try {
    const trace2 = f.write('trace-2', 'work_trace', { title: '另一验收轮次' })
    f.write('rule-2', 'knowledge', { ...(f.graphKnowledge.value as object), key: 'other-rule', workGraphRevisionIds: [trace2.id] })
    const doc = new JSDOM(workSkillSection(f.repository, 'case', 'csrf')).window.document
    const form = doc.querySelector<HTMLFormElement>('form')!, inputs = [...form.querySelectorAll<HTMLInputElement>('[name="knowledgeRevisionIds"]')]
    const release = attachSkillCompilation(doc), fire = (target: Element) => target.dispatchEvent(new doc.defaultView!.Event('change', { bubbles: true }))
    expect(inputs[0]!.validationMessage).toContain('至少选择')
    for (const input of inputs) { input.checked = true; fire(input) }
    expect(inputs[0]!.validationMessage).toBe('')
    expect(doc.querySelector('[data-skill-selection-summary]')!.textContent).toContain('已选 2 条依据')
    expect(doc.querySelector<HTMLElement>('[data-skill-scope-warning]')!.hidden).toBe(false)
    const filter = doc.querySelector<HTMLSelectElement>('[data-skill-trace-filter]')!
    filter.value = f.trace.id; fire(filter)
    expect(inputs.filter(input => input.checked)).toHaveLength(1)
    expect(doc.querySelector<HTMLElement>('[data-skill-scope-warning]')!.hidden).toBe(true)
    const mode = form.querySelector<HTMLSelectElement>('[name="outputMode"]')!
    mode.value = 'pack'; fire(mode)
    expect(doc.querySelector('[data-skill-selection-summary]')!.textContent).toContain('数量不预设')
    release(); expect(inputs[0]!.validationMessage).toBe(''); expect(filter.disabled).toBe(true)
  } finally { f.close() }
})

test('legacy pilot updates retain their gate; new custom requests use their actual goal and selected packing mode', () => {
  const f = fixture()
  try {
    const input = { ...f.input, key: 'pilot', name: 'deeptacit-legacy-pilot', knowledgeRevisionIds: [f.graphKnowledge.id], objective: '已有试点', pilot: 'ic-acceptance.v1', outputMode: 'pack' }
    requestSkill(f.repository, input)
    const doc = new JSDOM(withReadProjection(f.repository, () => skillSection(f.repository, 'case', 'csrf'))).window.document
    const legacy = [...doc.querySelectorAll('form')].find(form => form.querySelector<HTMLInputElement>('[name="name"]')?.value === input.name)!
    expect(legacy.querySelector<HTMLInputElement>('[name="pilot"]')!.value).toBe('ic-acceptance.v1')
    expect(legacy.querySelector<HTMLInputElement>('[name="outputMode"]')!.value).toBe('pack')
    expect(() => requestSkill(f.repository, { ...f.input, key: 'drop-gate', name: input.name, expectedRevision: 1, outputMode: 'single' })).toThrow(/cannot drop/)
    const goal = '帮助负责人检查参验者记录缺项'
    const custom = requestSkill(f.repository, { ...f.input, key: 'new-work', name: 'deeptacit-custom-work', objective: goal, outputMode: 'single', knowledgeRevisionIds: [f.graphKnowledge.id] })
    expect(custom.value).toMatchObject({ objective: goal, outputMode: 'single' })
    expect(custom.value).not.toHaveProperty('pilot')
    expect(f.repository.event('evt-' + domainDigest([custom.id, 'skill.requested']))?.kind).toBe('skill.requested')
  } finally { f.close() }
})

