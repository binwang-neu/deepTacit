import { expect, test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { auditCaseCorpus, CaseCorpus } from '../src/tacit/evaluation/corpus.ts'

const entry = { id: 'fixture-task', scenario: 'sales_backoffice', origin: 'synthetic_boundary',
  task: { user: '工程测试', objective: '验证只读关联', success: '保留真实请求绑定', selectedBy: 'engineering_scope' },
  caseId: 'case', requestRevisionId: 'filled-later', materialBoundary: '合成工程夹具', limitations: ['不能计真实案例'] }
const catalogue = (request: string) => ({ schema: 'deeptacit.case-corpus.v1', targets: { realTasks: 12, frozenScenarios: 48 }, cases: [{ ...entry, requestRevisionId: request }] })
test('case audit links exact requests and sessions without inventing user measurements or accepting synthetic cases as real', async () => {
  const f = skillFixture()
  try {
    const author = await f.start()
    await author.read()
    const readonly = new DatabaseSync(f.store.path, { readOnly: true })
    try {
      readonly.exec('BEGIN')
      const before = readonly.prepare('SELECT count(*) AS n FROM tacit_revision').get()
      const report = auditCaseCorpus(readonly, catalogue(author.request.id))
      expect(report.registeredRealTasks).toBe(0)
      expect(report.tasksWithOutput).toBe(0)
      expect(report.cases[0]).toMatchObject({ completion: 'pending_or_waiting', humanMeasured: null, independentJudgment: null })
      expect(report.cases[0]!.execution).toHaveLength(1)
      expect(report.cases[0]!.programMeasured.calls).toBe(0)
      expect(readonly.prepare('SELECT count(*) AS n FROM tacit_revision').get()).toEqual(before)
      readonly.exec('COMMIT')
    } finally { readonly.close() }
  } finally { f.close() }
})
test('catalogue cannot inflate task count with aliases or cross-case request references', async () => {
  const f = skillFixture()
  try {
    const author = await f.start(), input = catalogue(author.request.id)
    expect(CaseCorpus.safeParse({ ...input, cases: [...input.cases, { ...input.cases[0], id: 'alias' }] }).success).toBe(false)
    expect(() => auditCaseCorpus(f.store.db, { ...input, cases: [{ ...input.cases[0], caseId: 'foreign' }] })).toThrow(/authorized request/)
    expect(() => auditCaseCorpus(f.store.db, catalogue(f.knowledge.id))).toThrow(/authorized request/)
  } finally { f.close() }
})
