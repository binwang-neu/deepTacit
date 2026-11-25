import { expect, test } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { skillPreview } from '../src/tacit/skills/preview.ts'
import { readSkillBundle, readSkillOutput } from '../src/tacit/skills/service.ts'
import type { SkillCandidate } from '../src/tacit/skills/contracts.ts'
import { withReadProjection } from '../src/tacit/domain/read-projection.ts'

test('Skill preview exposes the exact archived instructions and file list without model calls or writes', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const bundle = readSkillBundle(f.repository, f.root, 'case', candidate.id)
    const before = f.store.db.prepare('SELECT total_changes() n').get()!.n
    const page = new JSDOM(withReadProjection(f.repository, () => skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' })))).window.document
    expect(page.querySelector('.wb-skill-file')!.textContent).toBe(bundle.files.find(item => item.path === 'SKILL.md')!.content)
    expect(page.querySelectorAll('[aria-label="包内文件"] a')).toHaveLength(bundle.files.length)
    expect(page.body.textContent).toContain('尚无该版本的冻结行为评测')
    expect(page.body.textContent).toContain('尚无该版本的核验结果')
    expect(page.querySelector('form')).toBeNull()
    expect(f.ledger.calls('case')).toHaveLength(0)
    expect(f.store.db.prepare('SELECT total_changes() n').get()!.n).toBe(before)
    f.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).toContain('下载该版本完整 Skill 包')
  } finally { f.close() }
})

test('resource browsing is limited to this case, exact package and declared files; markup stays text', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const output = readSkillOutput(f.repository, f.root, 'case', candidate.id)
    const params = new URLSearchParams({ candidate: candidate.id, package: output.router.manifest.name, file: 'procedure/procedure.json' })
    const page = new JSDOM(skillPreview(f.repository, f.root, 'case', params)).window.document
    expect(page.querySelector('.wb-skill-file')!.textContent).toBe(output.router.files.find(file => file.path === params.get('file'))!.content)
    for (const patch of [{ candidate: f.source.id }, { candidate: 'foreign-candidate' }, { package: 'other-package' }, { file: '../../.env' }]) {
      const invalid = new URLSearchParams(params)
      for (const [key, value] of Object.entries(patch)) invalid.set(key, value)
      expect(() => skillPreview(f.repository, f.root, 'case', invalid)).toThrow()
    }
    f.write('check', 'skill_check', { candidateRevisionId: candidate.id, bundleDigest: (candidate.value as SkillCandidate).bundleDigest,
      status: 'needs_evidence', checks: [{ ruleId: 'check-condition', verdict: 'insufficient', rationale: '<img src=x onerror=alert(1)>', gaps: ['缺少原文'], citations: [] }] })
    const checked = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).window.document
    expect(checked.querySelector('img')).toBeNull(); expect(checked.querySelector('script')).toBeNull()
    expect(checked.body.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(checked.body.textContent).toContain('1 项存在缺口或反证')
  } finally { f.close() }
})

test('unrelated historical checks cannot certify the selected version; corrupt package bytes are rejected', async () => {
  const f = skillFixture({ modern: true })
  try {
    const author = await f.start(); await author.read(); const candidate = await author.propose()
    const value = candidate.value as SkillCandidate
    f.write('old-check', 'skill_check', { candidateRevisionId: 'other-version', bundleDigest: value.bundleDigest,
      status: 'supported', checks: [{ ruleId: 'check-condition', verdict: 'supported', rationale: 'other-version-only', gaps: [], citations: [] }] })
    const html = skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))
    expect(html).toContain('尚无该版本的核验结果'); expect(html).not.toContain('other-version-only')
    const file = join(f.root, 'blobs', value.bundleDigest + '.skill.json'), bundle = JSON.parse(readFileSync(file, 'utf8'))
    bundle.files.find((file: { path: string }) => file.path === 'SKILL.md').content += '\nUntrusted modification'
    writeFileSync(file, JSON.stringify(bundle))
    expect(() => skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).toThrow()
  } finally { f.close() }
})

test('empty Skill view provides a next action without inventing a package', () => {
  const f = skillFixture()
  try {
    const page = new JSDOM(skillPreview(f.repository, f.root, 'case', new URLSearchParams({ skillScope: 'single' }))).window.document
    expect(page.body.textContent).toContain('尚未生成 Skill')
    expect(page.querySelector('a[download]')).toBeNull()
    expect(page.querySelector('a')!.getAttribute('href')).toContain('view=work')
  } finally { f.close() }
})
