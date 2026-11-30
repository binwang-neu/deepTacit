import { expect, test } from 'vitest'
import { JSDOM } from 'jsdom'
import { skillFixture } from './fixtures/tacit/skill-runtime.ts'
import { manageKnowledge, knowledgeLifecycle } from '../src/tacit/domain/knowledge-lifecycle.ts'
import { workbenchKnowledge, workbenchKnowledgeDetail } from '../src/tacit/domain/workbench-results.ts'
import { caseSkills, skillInputs } from '../src/tacit/skills/service.ts'

test('archive, soft delete and restore retain exact evidence, current object identity and prior Skill inputs', () => {
  const f = skillFixture()
  try {
    const original = f.repository.revision(f.knowledge.id), events = f.repository.store.db.prepare('select count(*) n from tacit_domain_event').get()!.n
    const command = { key:'archive', caseId:'case', knowledgeRevisionId:f.knowledge.id, expectedRevision:0, action:'archive', actor:'human' }
    const first = manageKnowledge(f.repository,command)
    expect(manageKnowledge(f.repository,command)).toEqual(first)
    expect(knowledgeLifecycle(f.repository,'case',f.knowledge.objectId)).toMatchObject({state:'archived',revision:1})
    expect(workbenchKnowledge(f.repository,'case').count).toBe(0)
    expect(caseSkills(f.repository,'case').knowledge).toHaveLength(0)
    expect(() => f.commands.requestSkill(f.input)).toThrow(/恢复已归档或已删除/)
    // Existing immutable requests and in-flight authoring keep their evidence contract.
    expect(skillInputs(f.repository,'case',[f.knowledge.id],'parent',['source']).knowledge[0]!.id).toBe(f.knowledge.id)
    const doc = new JSDOM(workbenchKnowledgeDetail(f.repository,'case',f.knowledge.id,undefined,'csrf')).window.document
    expect(doc.querySelector('#knowledge-detail')).not.toBeNull()
    expect(doc.querySelector('.dt-knowledge-detail-heading h2 + button')?.getAttribute('popovertarget')).toBe('knowledge-management')
    expect(doc.querySelector('#knowledge-management[popover][role=dialog] [popovertargetaction=hide]')).not.toBeNull()
    expect(doc.querySelector('form [name=action][value=restore]')).not.toBeNull()
    expect(doc.querySelector('a[href^="/tacit/api/material?"]')).not.toBeNull()
    manageKnowledge(f.repository,{...command,key:'delete',expectedRevision:1,action:'delete'})
    const cards = new JSDOM(workbenchKnowledge(f.repository,'case').html).window.document
    expect(cards.querySelector('[data-knowledge-lifecycle=deleted]')?.hasAttribute('hidden')).toBe(true)
    expect(cards.querySelector('[data-tacit-use-knowledge]')).toBeNull()
    expect(cards.querySelector('[data-tacit-drawer="知识管理"]')).toBeNull()
    expect(() => manageKnowledge(f.repository,{...command,key:'stale',expectedRevision:0,action:'restore'})).toThrow(/conflict/)
    manageKnowledge(f.repository,{...command,key:'restore',expectedRevision:2,action:'restore'})
    expect(workbenchKnowledge(f.repository,'case').count).toBe(1)
    const activeCards = new JSDOM(workbenchKnowledge(f.repository,'case').html).window.document
    expect(activeCards.querySelector('[data-tacit-use-knowledge]')).not.toBeNull()
    expect(activeCards.querySelector('[data-tacit-drawer="快速验证"]')).not.toBeNull()
    expect(activeCards.querySelector('[data-tacit-drawer="知识管理"]')).toBeNull()
    expect(caseSkills(f.repository,'case').knowledge).toHaveLength(1)
    expect(f.repository.revision(f.knowledge.id)).toEqual(original)
    expect(f.repository.store.db.prepare('select count(*) n from tacit_domain_event').get()!.n).toBe(events) // organization never runs an agent
  } finally { f.close() }
})

test('lifecycle persists across knowledge revisions; cross-case, wrong-kind, stale and model writes are rejected', () => {
  const f=skillFixture()
  try {
    const command={key:'delete',caseId:'case',knowledgeRevisionId:f.knowledge.id,expectedRevision:0,action:'delete',actor:'human'}
    expect(()=>manageKnowledge(f.repository,{...command,caseId:'other'})).toThrow(/当前事项/)
    expect(()=>manageKnowledge(f.repository,{...command,knowledgeRevisionId:f.source.id})).toThrow(/当前事项/)
    manageKnowledge(f.repository,command)
    const newer=f.repository.write({key:'newer',caseId:'case',objectId:f.knowledge.objectId,kind:'knowledge',expectedRevision:1,inputSnapshot:f.knowledge.inputSnapshot,actor:'author',origin:'agent',value:{...f.knowledge.value as object,title:'新修订'}})
    expect(workbenchKnowledge(f.repository,'case').count).toBe(0)
    expect(()=>manageKnowledge(f.repository,{...command,key:'old',expectedRevision:1,action:'restore'})).toThrow(/新版本/)
    expect(new JSDOM(workbenchKnowledgeDetail(f.repository,'case',f.knowledge.id,undefined,'csrf')).window.document.querySelector('[data-tacit-knowledge-manage]')).toBeNull()
    expect(new JSDOM(workbenchKnowledgeDetail(f.repository,'case',newer.id)).window.document.querySelector('[popovertarget=knowledge-management]')).toBeNull()
    manageKnowledge(f.repository,{...command,key:'restore-new',knowledgeRevisionId:newer.id,expectedRevision:1,action:'restore'})
    expect(workbenchKnowledge(f.repository,'case').count).toBe(1)
    expect(()=>f.repository.write({key:'model-delete',caseId:'case',objectId:'knowledge-lifecycle-forged',kind:'knowledge_lifecycle',expectedRevision:0,inputSnapshot:'test',actor:'model',origin:'agent',value:{state:'deleted'}})).toThrow(/用户操作/)
    f.repository.store.db.prepare("INSERT INTO tacit_domain_meta VALUES('read_only','1')").run()
    expect(()=>manageKnowledge(f.repository,{...command,key:'readonly',knowledgeRevisionId:newer.id,expectedRevision:2})).toThrow(/read-only/)
  } finally {f.close()}
})
