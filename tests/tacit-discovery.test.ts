import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { discoverLinks, PARSER_VERSION } from '../src/tacit/ingest/discovery.ts'
import { inventory, parseMaterial } from '../src/tacit/ingest/index.ts'
import { remoteMaterial, readLink } from '../src/tacit/execution/links.ts'

const root = mkdtempSync(join(tmpdir(), 'tacit-discovery-'))
after(() => rmSync(root, { recursive: true, force: true }))
const a = 'https://synthetic.feishu.cn/sheets/Alpha', b = 'https://synthetic.feishu.cn/wiki/Beta'
const extract = (text: string) => discoverLinks([{ text, locator: 'P2' }]).links.map(l => l.url)
test('chat link discovery separates adjacent URLs, prose, mentions and Chinese punctuation', () => {
  assert.deepEqual(extract(a + '?sheet=One' + b + '请查收'), [a + '?sheet=One', b])
  assert.deepEqual(extract('表格：' + a + '?sheet=One&from=navigation@业务老师；文档' + b + '。'), [a + '?sheet=One&from=navigation', b])
  assert.deepEqual(extract('(' + b + ').'), [b])
  assert.deepEqual(extract('[' + b + ']'), [b])
})
test('link normalization preserves encoded values, fragments, balanced delimiters and nested URL parameters', () => {
  assert.deepEqual(extract(a + '?name=%E6%8A%A5%E5%91%8A&sheet=One#A1'), [a + '?name=%E6%8A%A5%E5%91%8A&sheet=One#A1'])
  assert.deepEqual(extract('https://example.org/notes_(final)'), ['https://example.org/notes_(final)'])
  assert.deepEqual(extract(a + '?next=' + b), [a + '?next=' + b])
  assert.deepEqual(extract('https://example.org/@user#name@email'), ['https://example.org/@user#name@email'])
})
test('relationship links retain Unicode, provenance and distinct locations while duplicate text links merge', () => {
  const result = discoverLinks([{ text: b, locator: 'P1' }, { text: b, locator: 'P2' }], [
    { url: b, locator: 'P1', relationshipId: 'rId1' },
    { url: 'https://example.org/业务?名称=报告', locator: 'P3', relationshipId: 'rId2' },
    { url: a + '安老师', locator: 'P4', relationshipId: 'rId3' },
    { url: 'javascript:alert(1)', locator: 'P5', relationshipId: 'rId4' }
  ])
  assert.equal(result.links.length, 4)
  assert.equal(result.links.find(l => l.locator === 'P1')!.relationshipId, 'rId1')
  assert.ok(result.links.some(l => l.url === 'https://example.org/业务?名称=报告'))
  assert.equal(result.links.find(l => l.locator === 'P4')!.url, a)
  assert.ok(result.warnings.length)
})
test('masked link boundaries never turn a rejected secret URL into an accessible base URL', async () => {
  const masked = a + '?[敏感信息已遮蔽]'
  assert.deepEqual(extract(masked), [masked])
  const result = discoverLinks([{ text: a + '?token=synthetic-private-value', locator: 'P1' }])
  assert.ok(!JSON.stringify(result).includes('synthetic-private-value'))
  assert.match(result.links[0]!.url, /redacted/)
  for (const url of [masked, result.links[0]!.url]) {
    const blocked = await readLink(url, { profile: join(root, 'unused') }, new AbortController().signal)
    assert.equal(blocked.method, 'read-rejected-or-failed')
  }
})
test('DOCX, text and remote bodies share extraction rules and preserve local evidence locations', async () => {
  const input = join(root, 'input'), blobs = join(root, 'blobs'); mkdirSync(input); mkdirSync(blobs)
  writeFileSync(join(input, 'chat.txt'), a + '请查收' + b)
  execFileSync('python3', ['-c', [
    'import zipfile,sys',
    'from xml.sax.saxutils import escape',
    'with zipfile.ZipFile(sys.argv[1],"w") as z:',
    ' z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>\'+escape(sys.argv[2])+\'</w:t></w:r></w:p></w:body></w:document>\')'
  ].join('\n'), join(input, 'chat.docx'), a + '请查收' + b])
  for (const source of inventory(input, blobs)) {
    const parsed = await parseMaterial(source, blobs, new AbortController().signal)
    assert.deepEqual(parsed.source.links.map(l => l.url), [a, b])
    assert.equal(parsed.source.parserVersion, PARSER_VERSION)
    assert.ok(parsed.source.links.every(l => parsed.source.regions.some(r => r.locator === l.locator)))
  }
  const remote = remoteMaterial(b, { coverage: 'partial', method: 'synthetic', warnings: [],
    regions: [{ id: 'B1', locator: 'block:B1', text: a + '安老师' + b }] }, blobs, { sourceId: 'root', locator: 'P1' })
  assert.deepEqual(remote.links.map(l => l.url), [a, b]); assert.equal(remote.links[0]!.locator, 'block:B1')
})
