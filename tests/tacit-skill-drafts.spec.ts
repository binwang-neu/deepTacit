import { expect, test } from 'vitest'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { DomainRepository } from '../src/tacit/domain/repository.ts'
import { commitSkillDraft, saveSkillDraft, saveSkillDraftBatch, skillDraft } from '../src/tacit/skills/drafts.ts'
import { SkillSpecSchema } from '../src/tacit/skills/contracts.ts'
import { readSkillOutput } from '../src/tacit/skills/service.ts'

test('incremental draft survives repository reopen; CAS, idempotency and final evidence gates remain enforced', async () => {
  const f = skillFixture()
  try {
    const w = await f.start(), { inputs, outputs, rules, steps, questions, ...header } = f.spec
    let revision = 0
    const save = async (section: string, value: unknown, key = 'part-' + revision) => {
      const args = { key, expectedRevision: revision, part: { section, value } }
      const first = await w.run('tacit_skill_draft_save', args) as { revision: number }
      expect(await w.run('tacit_skill_draft_save', args)).toEqual(first)
      revision = first.revision
    }
    await save('header', header)
    for (const section of ['inputs', 'outputs', 'rules', 'steps', 'questions'] as const)
      for (const value of f.spec[section]) await save(section, value)
    const reopened = new DomainRepository(f.store, { enqueue() {} } as never)
    expect(skillDraft(reopened, { ...w.binding, idempotencyKey: 'read' })?.revision).toBe(revision)
    await expect(w.run('tacit_skill_draft_save', { key: 'stale', expectedRevision: 0, part: { section: 'header', value: header } })).rejects.toThrow(/conflict/)
    const commit = { key: 'commit', expectedDraftRevision: revision, expectedRevision: 0 }
    await expect(w.run('tacit_skill_draft_commit', commit)).rejects.toThrow(/Read every cited source/)
    await w.read()
    const candidate = await w.run('tacit_skill_draft_commit', commit) as { id: string; kind: string; value: { specRevisionId: string } }
    expect(candidate.kind).toBe('skill_candidate')
    expect(await w.run('tacit_skill_draft_commit', commit)).toEqual(candidate)
    const spec = (f.repository.revision(candidate.value.specRevisionId)!.value as { spec: unknown }).spec
    expect(SkillSpecSchema.parse(spec).rules[0]!.id).toBe(rules[0]!.id)
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_candidate')).toHaveLength(1)
  } finally { f.close() }
})

test('batch draft saves retain per-part immutable CAS, replay receipts and final evidence checks', async () => {
  const f = skillFixture()
  try {
    const w = await f.start(), { inputs, outputs, rules, steps, questions, ...header } = f.spec
    const parts = [{ section: 'header', value: header }, ...Object.entries({ inputs, outputs, rules, steps, questions })
      .flatMap(([section, values]) => values.map(value => ({ section, value })))]
    const args = { key: 'batch', expectedRevision: 0, parts }
    const saved = await w.run('tacit_skill_draft_save_batch', args) as { revision: number; revisionId: string }
    expect(saved.revision).toBe(parts.length)
    expect(f.repository.revisions('case').filter(r => r.kind === 'skill_draft').map(r => r.revision)).toEqual(parts.map((_, i) => i + 1))
    const count = f.repository.revisions('case').length
    expect(await w.run('tacit_skill_draft_save_batch', args)).toEqual(saved)
    expect(f.repository.revisions('case')).toHaveLength(count)
    await expect(w.run('tacit_skill_draft_save_batch', { ...args, parts: parts.slice(1) })).rejects.toThrow(/idempotency/i)
    await expect(w.run('tacit_skill_draft_save_batch', { ...args, key: 'stale' })).rejects.toThrow(/revision conflict/)
    const commit = { key: 'batch-commit', expectedDraftRevision: saved.revision, expectedRevision: 0 }
    await expect(w.run('tacit_skill_draft_commit', commit)).rejects.toThrow(/Read every cited source/)
    await w.read()
    expect(await w.run('tacit_skill_draft_commit', commit)).toMatchObject({ kind: 'skill_candidate' })
  } finally { f.close() }
})

test('a later invalid batch item rolls back earlier parts and their receipts; scope and size gates remain', async () => {
  const f = skillFixture()
  try {
    const w = await f.start()
    const bad = { key: 'atomic', expectedRevision: 0, parts: [
      { section: 'inputs', value: f.spec.inputs[0] },
      { section: 'procedure-node', flowId: 'missing-flow', value: { id: 'done', kind: 'finish', instruction: '合成完成', decision: 'satisfied', completionIds: ['done'], ruleIds: ['check-condition'] } },
    ] }
    const revisions = f.repository.revisions('case').length
    const receipts = () => Number(f.store.db.prepare('SELECT count(*) AS n FROM tacit_tool_receipt').get()!.n)
    const before = receipts()
    await expect(w.run('tacit_skill_draft_save_batch', bad)).rejects.toThrow(/Save procedure-flow/)
    expect(f.repository.revisions('case')).toHaveLength(revisions)
    expect(receipts()).toBe(before)
    expect(skillDraft(f.repository, { ...w.binding, idempotencyKey: 'check' })).toBeUndefined()
    await expect(w.run('tacit_skill_draft_save_batch', { ...bad, parts: [] })).rejects.toThrow()
    await expect(w.run('tacit_skill_draft_save_batch', { ...bad, parts: Array(13).fill(bad.parts[0]) })).rejects.toThrow()
    const { inputs: _i, outputs: _o, rules: _r, steps: _s, questions: _q, ...header } = f.spec
    const largeHeader = { section: 'header', value: { ...header, limitations: Array(8).fill('长'.repeat(1000)) } }
    await expect(w.run('tacit_skill_draft_save_batch', { ...bad, parts: [largeHeader] })).rejects.toThrow(/24000/)
    const mediumHeader = { section: 'header', value: { ...header, limitations: Array(3).fill('长'.repeat(1000)) } }
    await expect(w.run('tacit_skill_draft_save_batch', { ...bad, parts: Array(8).fill(mediumHeader) })).rejects.toThrow(/64000/)
    expect(() => saveSkillDraftBatch(f.repository, { ...w.binding, sessionId: 'foreign', idempotencyKey: 'foreign' }, 'foreign', 0, [bad.parts[0]])).toThrow()
    const corrected = { ...bad, parts: [bad.parts[0]] }
    expect(await w.run('tacit_skill_draft_save_batch', corrected)).toMatchObject({ revision: 1 })
    f.repository.revoke(w.binding.mandateId)
    await expect(w.run('tacit_skill_draft_save_batch', { ...corrected, key: 'revoked', expectedRevision: 1 })).rejects.toThrow()
  } finally { f.close() }
})

test('failed assembly preserves partial draft, stale requests and foreign Sessions cannot use it', async () => {
  const f = skillFixture()
  try {
    const w = await f.start(), context = { ...w.binding, idempotencyKey: 'partial' }
    const first = saveSkillDraft(f.repository, context, 'one', 0, { section: 'inputs', value: f.spec.inputs[0] })
    expect(() => commitSkillDraft(f.repository, f.root, context, 'incomplete', first.revision, 0)).toThrow(/header/)
    expect(skillDraft(f.repository, context)?.id).toBe(first.id)
    expect(() => saveSkillDraft(f.repository, { ...context, sessionId: 'foreign' }, 'escape', 1, { section: 'inputs', value: f.spec.inputs[0] })).toThrow()
    f.repository.revoke(w.binding.mandateId)
    expect(() => skillDraft(f.repository, context)).toThrow()
  } finally { f.close() }
})

test('pack candidate commits both unpromoted capability drafts while retaining every blocking question', async () => {
  const f = skillFixture()
  try {
    Object.assign(f.input, { outputMode: 'pack' })
    const w = await f.start()
    const spec = SkillSpecSchema.parse({ ...f.spec,
      steps: ['acceptance-precheck', 'implementation-audit'].map(id => ({ ...f.spec.steps[0]!, id, outputKeys: ['result'] })),
      questions: [{ id: 'missing-condition', question: '条件是什么？', reason: '关键条件不明时先追问', blocking: true, ruleIds: ['check-condition'] }] })
    const { inputs, outputs, rules, steps, questions, ...header } = spec
    let revision = 0
    for (const part of [{ section: 'header', value: header }, ...Object.entries({ inputs, outputs, rules, steps, questions })
      .flatMap(([section, values]) => values.map(value => ({ section, value })))]) {
      const saved = await w.run('tacit_skill_draft_save', { key: 'pack-part-' + revision, expectedRevision: revision, part }) as { revision: number }
      revision = saved.revision
    }
    await w.read()
    const candidate = await w.run('tacit_skill_draft_commit', { key: 'pack-commit', expectedDraftRevision: revision, expectedRevision: 0 }) as { id: string }
    const output = readSkillOutput(f.repository, f.root, 'case', candidate.id)
    expect(output.standalones).toHaveLength(0)
    expect(output.standaloneDrafts).toHaveLength(2)
    expect(output.plan.gates.every(gate => !gate.eligible)).toBe(true)
    expect(output.router.manifest.blockers).toContain('关键追问尚未解决：missing-condition')
    expect(f.repository.revision(candidate.id)!.value).toMatchObject({ status: 'draft', expertConfirmation: false })
  } finally { f.close() }
})
