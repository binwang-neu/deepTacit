import { randomUUID } from 'node:crypto'
import { escape as e } from '../page.ts'
import type { HumanAnswer, QuestionView } from './questions.ts'

const statuses = { awaiting_answer: '待补充', answer_supplied: '已收到补充', answer_needs_update: '问题已变化，请核对原回答' }
const hidden = (name: string, value: unknown) => '<input type="hidden" name="' + name + '" value="' + e(value) + '">'

export function workbenchQuestion(item: QuestionView, options: { caseId: string; expectedRevision: number; token?: string; knowledgeRevisionId?: string }): string {
  const { caseId, expectedRevision, token, knowledgeRevisionId } = options
  return '<details' + (item.status !== 'answer_supplied' ? ' open' : '') + '><summary>' + e(statuses[item.status] + ' · ' + item.value.question) + '</summary>' +
    '<p>' + e(item.value.reason) + '</p>' + item.value.citations.map(citation => '<p class="muted">依据：' + e(citation.sourceId) + ' / ' + e(citation.regionId) + '：' + e(citation.quote) + '</p>').join('') +
    item.history.map(answer => '<blockquote><p>' + e((answer.value as HumanAnswer).text) + '</p><small>' + e(answer.actor) + ' · ' + e(answer.at) + ' · 补充修订 ' + answer.revision + '</small></blockquote>').join('') +
    (token ? '<form method="post" action="/tacit/questions/answer">' + hidden('token', token) + hidden('key', randomUUID()) + hidden('caseId', caseId) +
      hidden('questionRevisionId', item.question.id) + hidden('expectedDigest', item.question.digest) + hidden('expectedRevision', expectedRevision) + hidden('expectedAnswerRevision', item.answer?.revision ?? 0) +
      (knowledgeRevisionId ? hidden('knowledgeRevisionId', knowledgeRevisionId) : '<p class="muted">回答由当前 Harness 本地操作员签署；姓名不是可编辑的认证凭据。</p>') +
      '<label>' + (item.answer ? '更正或补充回答' : '你的回答') + '<textarea name="text" required maxlength="8000" placeholder="描述实际业务做法、例外和适用条件；可以附上材料链接。"></textarea></label><button type="submit">保存补充并复核（调用 AI）</button></form>' : '') + '</details>'
}
