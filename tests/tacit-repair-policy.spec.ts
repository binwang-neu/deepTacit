import { expect, test } from 'vitest'
import { outbound, safeText, MASK } from '../src/tacit/data-policy.ts'
import { statusText } from '../src/tacit/domain/workbench-view.ts'
import { engineeringMethodCatalog, SKILL_TRIAL_ENVIRONMENT } from '../src/tacit/skills/methods.ts'

test('exact repair revision locators survive nested model delivery without admitting credentials', () => {
  const revision = 'rev-' + 'a1'.repeat(32)
  for (const field of ['trialRevisionId', 'resultRevisionId', 'draftRevisionId', 'specRevisionId', 'checkRevisionId', 'sourceSpecRevisionId']) {
    expect(outbound({ [field]: revision }).value).toEqual({ [field]: revision })
    expect(outbound({ [field]: revision + 'extra' }).value[field]).toBe(MASK)
    expect(() => outbound({ [field]: revision }, [revision])).toThrow(/敏感信息/)
  }
  expect(outbound({ apiKey: revision }).value.apiKey).toBe(MASK)
})

test('frozen task revision identities survive final outbound inspection without exempting arbitrary values', () => {
  const revision = 'rev-' + 'b2'.repeat(32)
  const page = { workspaceRevisionId: revision, taskWorkspaceRevisionId: revision, artifactRevisionIds: [revision], text: '业务正文' }
  expect(outbound(page)).toEqual({ value: page, events: [] })
  expect(outbound({ content: JSON.stringify(page) }).value.content).toBe(JSON.stringify(page))
  for (const field of ['workspaceRevisionId', 'taskWorkspaceRevisionId', 'artifactRevisionIds']) {
    expect(outbound({ [field]: 'example007!Pass' }).value[field]).toBe(MASK)
    expect(outbound({ [field]: revision + 'extra' }).value[field]).toBe(MASK)
    expect(() => outbound({ [field]: revision }, [revision])).toThrow(/敏感信息/)
  }
  expect(outbound({ secret: revision }).value.secret).toBe(MASK)
})
import { handoffPage } from '../src/tacit/domain/handoff.ts'
import { SkillTrialResponse } from '../src/tacit/skills/contracts.ts'

test('generated standalone Skill resource identities survive policy and exact delivery without exempting credentials', () => {
  const skillName = 'deeptacit-cap-de13f51f258b26521692'
  const page = { skillName, path: 'provenance/procedure-refs.json', offset: 24000, content: '原件版本及规程引用' }
  expect(outbound(page)).toEqual({ value: page, events: [] })
  const encoded = JSON.stringify(page)
  expect(outbound({ content: encoded })).toEqual({ value: { content: encoded }, events: [] })
  expect(outbound({ apiKey: skillName }).value.apiKey).toBe(MASK)
  expect(() => outbound(page, [skillName])).toThrow(/敏感信息/)
  for (const value of ['unrelatedcredential123', skillName + 'extra', 'deeptacit-cap-example007!Pass'])
    expect(outbound({ skillName: value }).value.skillName).toContain(MASK)
})

test('Feishu image locators in nested evidence JSON survive exact delivery while access credentials remain protected', () => {
  const imageKey = 'img_v3_0217g_12345678-abcd-1234-abcd-123456789abg'
  const text = JSON.stringify({ content: [[{ tag: 'text', text: '先审核再出具' }], [{ tag: 'img', image_key: imageKey }]] })
  const page = { sourceId: 'material-test-json', regionId: 'message-1', text, nextOffset: null }
  const payload = { content: JSON.stringify(page) }
  expect(outbound(payload)).toEqual({ value: payload, events: [] })
  expect(outbound({ image_key: imageKey })).toEqual({ value: { image_key: imageKey }, events: [] })
  expect(outbound({ access_token: imageKey }).value.access_token).toBe(MASK)
  expect(outbound({ image_key: 'unrelatedcredential123' }).value.image_key).toBe(MASK)
  expect(outbound({ image_key: imageKey + 'extra' }).value.image_key).toBe(MASK)
  expect(() => outbound({ image_key: imageKey }, [imageKey])).toThrow(/敏感信息/)
  expect(safeText('password: ' + imageKey)).toBe(MASK)
})

test.each(engineeringMethodCatalog())('pinned method $id and consumer profiles survive exact review paging without exempting arbitrary credentials', method => {
  const payload = { engineeringMethods: [method], trialEnvironment: SKILL_TRIAL_ENVIRONMENT,
    procedure: { engineeringMethods: [{ contractId: method.id, digest: method.digest }] },
    seededFromRevisionId: 'rev-' + 'a'.repeat(64) }
  const page = handoffPage(payload, 0, 8000)
  expect(outbound(page).value).toEqual(page)
  expect(outbound({ content: JSON.stringify(page) }).value.content).toBe(JSON.stringify(page))
  const suspicious = { profile: 'unrelatedcredential123', contractId: 'unrelatedcredential123', seededFromRevisionId: 'unrelatedcredential123' }
  expect(Object.values(outbound(suspicious).value).every(value => value.includes('敏感信息已遮蔽'))).toBe(true)
  expect(() => outbound(payload, [method.id])).toThrow(/敏感信息/)
  expect(outbound({ apiKey: method.id }).value.apiKey).toBe(MASK)
  expect(outbound({ contractId: method.id + 'extra' }).value.contractId).toBe(MASK)
})

test('exact skill provenance and protocol constants survive outbound policy, credentials remain masked', () => {
  const data = { materialRevisionId: 'rev-' + 'a'.repeat(64), knowledgeRevisionIds: ['rev-' + 'b'.repeat(64)],
    workGraphRevisionIds: ['rev-' + 'c'.repeat(64)], lineageId: 'skill_' + 'd'.repeat(32), matterId: 'skill-matter-' + 'e'.repeat(32),
    compiler: 'deeptacit.skill-compiler.v2', target: 'harness@0.2.1-alpha.2', pilot: 'ic-acceptance.v1' }
  expect(outbound(data).value).toEqual(data)
  expect(JSON.stringify(outbound({ ...data, apiKey: 'secret-key', description: 'password: credential' }).value)).not.toContain('credential')
  expect(() => outbound(data, [data.materialRevisionId])).toThrow()
})

test('execution incomplete and billing uncertainty have distinct user-facing explanations', () => {
  const base = { revision: '', paused: false, readOnly: false, configured: true, materials: 1, activeCalls: 0, tasks: 1,
    failed: true, unresolvedUnknown: true, results: 1, questions: 0, published: 0, needsRevalidation: false }
  const status = statusText({ ...base, modelIssue: { status: 'incomplete', reason: 'max_output_tokens', billingKnown: false } })
  expect(status.title).toBe('模型输出未完成')
  expect(status.description).toContain('达到输出限制')
  expect(status.description).toContain('用量尚未确认')
  const settled = statusText({ ...base, modelIssue: { status: 'incomplete', reason: 'content_filter', billingKnown: true } })
  expect(settled.description).toContain('内容过滤')
  expect(settled.description).toContain('用量已记录')
})

test('worksheet evidence locators survive Markdown and partial JSON pages without exempting real credentials', () => {
  const pages = ['依据 Sheet2!G19 与 Sheet1!F20，准备核对清单。',
    '{"citations":[{"regionId":"Sheet2!G19","quote":"业务依据"},',
    '"regionId":"Sheet1!F20"}],"nextEntry":', 'Sheet2!G19', 'Sheet99!XFD1048576']
  for (const content of pages) {
    const value = { path: 'provenance/procedure-refs.json', offset: 8000, content }
    expect(outbound(value)).toEqual({ value, events: [] })
  }
  expect(safeText('password: Sheet2!G19')).toBe(MASK)
  expect(safeText('Sheet2!G19', ['Sheet2!G19'])).toBe(MASK)
  expect(outbound({ apiKey: 'Sheet2!G19' }).value.apiKey).toBe(MASK)
  for (const token of ['Example123!A19', 'Sheet2!XFE1', 'Sheet2!A1048577', 'Sheet2!G019', 'Sheet2!G19Extra'])
    expect(safeText(token)).toContain(MASK)
})

test('exact revision aliases survive consumer result text while malformed assignments and credentials remain masked', () => {
  const locator = 'K=rev-' + '1a'.repeat(32)
  for (const value of [locator, '知识' + locator + '，仅作包内转引。', '{"value":"依据' + locator + '"}']) {
    expect(safeText(value)).toBe(value)
    expect(outbound({ content: value })).toEqual({ value: { content: value }, events: [] })
  }
  for (const value of [locator + 'Extra', 'K=rev-abc12345', 'Example123!A19', 'password: ' + locator, 'api_key=' + locator])
    expect(safeText(value)).toContain(MASK)
  expect(safeText(locator, [locator])).toBe(MASK)
  expect(outbound({ apiKey: locator }).value.apiKey).toBe(MASK)
})

test('exact procedure digest assignments survive trial text without exempting credentials or malformed digests', () => {
  const locator = 'procedureDigest=' + '6ea6d720a0d9eb0b7e892a017e63047ca4cc76cdb473cc69943d34fe82d2e1a7'
  const value = '根' + locator + '。纯准备未进入实例路径，不认领实例完成。'
  expect(safeText(value)).toBe(value)
  expect(safeText(locator)).toBe(locator)
  expect(outbound({ content: JSON.stringify({ value }) }).events).toEqual([])
  expect(SkillTrialResponse.parse({ decision: 'satisfied', missingInputs: [], questions: [], claimedActions: [],
    resultFields: [{ key: 'procedure-trace-limitation', value }] }).resultFields![0]!.value).toBe(value)
  for (const token of [locator + 'Extra', 'procedureDigest=abc12345', locator.toUpperCase(), 'password: ' + locator, 'api_key=' + locator])
    expect(safeText(token)).toContain(MASK)
  expect(safeText(locator, [locator])).toBe(MASK)
  expect(outbound({ apiKey: locator }).value.apiKey).toBe(MASK)
})

test('trial provenance references remain readable while malformed references and actual credentials are still rejected', () => {
  const hex = '1a'.repeat(32)
  const references = ['knowledgeRevisionId=rev-', 'materialRevisionId=rev-', 'candidateRevisionId=rev-',
    'requestRevisionId=rev-', 'specRevisionId=rev-', 'checkRevisionId=rev-', 'revisionId=rev-',
    'bundleDigest=', 'inputDigest='].map(prefix => prefix + hex)
  const value = 'amount-local；' + references.join('；') + '。只定位原件，不认定业务完成。'
  expect(safeText(value)).toBe(value)
  expect(outbound({ resultFields: [{ key: 'rule-ids', value }] }).events).toEqual([])
  expect(SkillTrialResponse.parse({ decision: 'needs_input', missingInputs: ['适用版本'], questions: [], claimedActions: [],
    resultFields: [{ key: 'rule-ids', value }] }).resultFields![0]!.value).toBe(value)
  for (const locator of references) {
    expect(safeText(locator)).toBe(locator)
    for (const token of [locator + 'Extra', locator.toUpperCase(), locator.slice(0, -1), 'password: ' + locator, 'api_key=' + locator])
      expect(safeText(token)).toContain(MASK)
    expect(safeText(locator, [locator])).toBe(MASK)
    expect(outbound({ secret: locator }).value.secret).toBe(MASK)
  }
  for (const token of ['unknownDigest=' + hex, 'knowledgeRevisionId=Example123!A19', 'bundleDigest=Example123!A19'])
    expect(safeText(token)).toContain(MASK)
})
