import { expect, test } from 'vitest'
import { JSDOM } from 'jsdom'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { prepareDiscovery, assessmentFixture } from './fixtures/tacit/discovery.ts'
import { skillPreview } from '../src/tacit/skills/preview.ts'
import { skillResultCards } from '../src/tacit/skills/download-view.ts'
import { workspaceTarget } from '../src/tacit/platform-navigation.ts'
import { skillSection } from '../src/tacit/skills/view.ts'
import { skillTrialFormCommand } from '../src/tacit/skills/qualification-view.ts'
import { procedureDigest, procedureReviewTargets } from '../src/tacit/skills/procedure.ts'
import type { SkillCandidate } from '../src/tacit/skills/contracts.ts'

test('v3 presents unresolved abilities as diagnostic and submits only explicitly selected capabilities', async () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    f.spec.steps[0]!.instruction = '核对本轮参验记录：' + '仅使用已有材料作有限对照，保留局部未知。'.repeat(8)
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'another' })
    f.spec.procedure!.flows.push({ ...structuredClone(f.spec.procedure!.flows[0]!), id: 'another' })
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const cards = new JSDOM(skillResultCards(f.repository, 'case')).window.document
    const trialLink = cards.querySelector('[data-tacit-drawer="技能试用"]')!.getAttribute('href')!
    const readerLink = cards.querySelector('a[href$="#skill-reader"]:not([data-tacit-drawer="技能试用"])')!.getAttribute('href')
    expect(trialLink).not.toBe(readerLink)
    expect(workspaceTarget(trialLink)).toBe(trialLink)
    expect(workspaceTarget(trialLink.replace('view=skills', 'view=work'))).toBeUndefined()
    const trialParams = new URL(trialLink, 'http://localhost').searchParams
    trialParams.set('panel', '1')
    const direct = new JSDOM(skillPreview(f.repository, f.root, 'case', trialParams, 'csrf')).window
    const directForm = direct.document.querySelector<HTMLFormElement>('form[aria-label="诊断试用"]')!
    expect(Boolean(directForm.closest('details:not([open])'))).toBe(false)
    expect(Boolean(directForm.querySelector('[name=input]')!.closest('details'))).toBe(false)
    expect(directForm.querySelector('button[type=submit]')!.textContent).toBe('开始试用（调用 AI）')
    expect(directForm.querySelector('[name=capabilityKeys]')!.closest('details')!.open).toBe(false)
    expect(new direct.FormData(directForm).getAll('capabilityKeys')).toEqual(['check', 'another'])
    const page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }), 'csrf')).window.document
    expect(page.querySelector('[aria-label="逐能力试用资格"]')!.textContent).toContain('0/2 项具备受限试用资格')
    expect(page.querySelector('[aria-label="受限试用"]')).toBeNull()
    const form = page.querySelector('[aria-label="诊断试用"]')!
    const fields = new URLSearchParams([...form.querySelectorAll<HTMLInputElement>('input[type=hidden]')].map(input => [input.name, input.value]))
    fields.delete('token'); fields.set('capabilityKeys', 'check'); fields.set('mode', 'loaded'); fields.set('input', '合成测试输入'); fields.set('actor', 'human')
    expect(form.querySelectorAll('input[name=capabilityKeys]')).toHaveLength(2)
    expect(form.querySelector('label')!.textContent!.length).toBeLessThanOrEqual(57)
    expect(page.querySelector('[aria-label="逐能力试用资格"]')!.textContent).toContain(f.spec.steps[0]!.instruction)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    const trial = f.commands.requestSkillTrial(skillTrialFormCommand(fields))
    expect(trial.value).toMatchObject({ eligibility: { purpose: 'diagnostic', capabilityKeys: ['check'] }, status: 'requested' })
    expect(() => f.commands.requestSkillTrial({ ...skillTrialFormCommand(fields), key: 'duplicate', capabilityKeys: ['check', 'check'] })).toThrow('Duplicate trial capability')
    expect(() => f.commands.requestSkillTrial({ ...skillTrialFormCommand(fields), key: 'unknown', capabilityKeys: ['foreign'] })).toThrow('Unknown trial capability')
    fields.delete('capabilityKeys')
    expect(() => skillTrialFormCommand(fields)).toThrow('请选择至少一项')
    expect(f.ledger.calls('case')).toHaveLength(0)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }), 'csrf')).window.document.querySelector('form')).toBeNull()
    expect(skillPreview(f.repository, f.root, 'case', trialParams, 'csrf')).toContain('当前工作台为只读')
    expect(skillSection(f.repository, 'case', 'csrf')).not.toContain('<form')
    expect(candidate.id).toBeDefined()
  } finally { f.close() }
})

test('Skill summary includes independent gap-scope findings instead of presenting zero gaps when a capability is blocked', async () => {
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    f.spec.questions = [{ id: 'release-evidence', question: '正式发布所需的实例是否足够？', reason: '不以规则支持代替真实验收', blocking: true,
      ruleIds: ['check-condition'], impact: { schema: 'deeptacit.gap-impact.v1', resolution: 'release', capabilityKeys: ['check'], pathIds: [], conditionIds: [],
        rationale: '仅正式发布前处理', attempts: [{ query: '核对已提供材料', outcome: '未恢复实际验收实例' }] } }]
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    f.write('gap-check-request', 'skill_check_request', { candidateRevisionId: candidate.id })
    f.write('gap-check', 'skill_check', { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      status: 'needs_evidence', checks: [], gapChecks: [{ questionId: 'release-evidence', verdict: 'insufficient', rationale: '仍缺真实验收实例',
        meaningEstablished: true, boundarySafe: true, localitySupported: true, citations: [] }] })
    const page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).window.document
    expect(page.querySelector('[aria-label="该版本的核验与发布记录"]')!.textContent).toContain('1 项存在缺口或反证')
    expect(page.body.textContent).toContain('缺口范围 / release-evidence')
    expect(page.body.textContent).toContain('仍缺真实验收实例')
    expect(skillSection(f.repository, 'case', 'csrf')).toContain('缺口范围 / release-evidence')
  } finally { f.close() }
})

test('supported inference remains an inference; injected checks cannot enable restricted forms, and local failure does not hide an eligible sibling', async () => {
  // Protocol fixture only. The network marker tests admission presentation, never business acceptance.
  const f = skillFixture({ modern: true })
  try {
    prepareDiscovery(f)
    f.spec.steps.push({ ...f.spec.steps[0]!, id: 'another' })
    f.spec.procedure!.flows.push({ ...structuredClone(f.spec.procedure!.flows[0]!), id: 'another' })
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const check = { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      modelTransport: 'injected', status: 'needs_evidence', checks: [{ ruleId: f.spec.rules[0]!.id, verdict: 'supported', scopeSupported: true,
        exceptionsSupported: true, gaps: [], citations: [], rationale: '合成协议核验', reasoningAssessments: [{ knowledgeRevisionId: f.input.knowledgeRevisionIds[0], assessment: assessmentFixture() }] }],
      procedureDigest: procedureDigest(f.spec.procedure!), procedureChecks: procedureReviewTargets(f.spec.procedure!).map(target => ({ targetId: target.id,
        verdict: target.flowId === 'check' ? 'supported' : 'insufficient', rationale: '合成路径核验', gaps: [], citations: [] })) }
    f.write('check', 'skill_check', check)
    let page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }), 'csrf')).window.document
    expect(page.querySelector('[aria-label="受限试用"]')).toBeNull()
    check.modelTransport = 'network'; f.write('check', 'skill_check', check)
    page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }), 'csrf')).window.document
    expect(page.querySelector('[aria-label="逐能力试用资格"]')!.textContent).toContain('1/2 项具备受限试用资格')
    expect(page.querySelector('[aria-label="逐能力试用资格"]')!.textContent).toContain('推导规则 · 独立核验支持')
    const restricted = page.querySelector('[aria-label="受限试用"]')!
    expect([...restricted.querySelectorAll<HTMLInputElement>('[name=capabilityKeys]')].map(input => input.value)).toEqual(['check'])
    const trialParams = new URLSearchParams({ candidate: candidate.id, skillAction: 'trial', panel: '1' })
    const direct = new JSDOM(skillPreview(f.repository, f.root, 'case', trialParams, 'csrf')).window.document
    expect(Boolean(direct.querySelector('form[aria-label="受限试用"]'))).toBe(true)
    expect(Boolean(direct.querySelector('form[aria-label="受限试用"]')?.closest('details'))).toBe(false)
    expect(direct.querySelector('form[aria-label="诊断试用"]')?.closest('details')?.open).toBe(false)
    const command = { key: 'subset', caseId: 'case', candidateRevisionId: candidate.id, expectedDigest: candidate.digest, purpose: 'restricted',
      capabilityKeys: ['check'], input: '合成场景', mode: 'loaded', actor: 'human' }
    expect(f.commands.requestSkillTrial(command).value).toMatchObject({ eligibility: { purpose: 'restricted', capabilityKeys: ['check'] } })
    expect(() => f.commands.requestSkillTrial({ ...command, key: 'bypass', capabilityKeys: ['another'] })).toThrow(/real independent/)
    const before = f.ledger.calls('case').length
    f.write('source', 'material', { ...f.source.value as object, hash: 'changed' })
    page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }), 'csrf')).window.document
    expect(page.querySelector('form')).toBeNull()
    const stale = new JSDOM(skillPreview(f.repository, f.root, 'case', trialParams, 'csrf')).window.document
    expect(stale.querySelector('form')).toBeNull()
    expect(stale.body.textContent).toContain('依据已变化，请先复核')
    expect(f.ledger.calls('case')).toHaveLength(before)
  } finally { f.close() }
})

test('HTML trial parsing preserves multiple selections and historical unscoped forms', () => {
  const fields = new URLSearchParams({ purpose: 'diagnostic', workTraceRevisionId: '' })
  fields.append('capabilityKeys', 'check'); fields.append('capabilityKeys', 'another')
  expect(skillTrialFormCommand(fields)).toEqual({ purpose: 'diagnostic', capabilityKeys: ['check', 'another'] })
  expect(skillTrialFormCommand(new URLSearchParams({ mode: 'baseline', workTraceRevisionId: '' }))).toEqual({ mode: 'baseline' })
})
