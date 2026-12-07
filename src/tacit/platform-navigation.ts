/** Browser/server shared links. Business content stays in the Harness main-panel seat. */
export const TACIT_PANEL = 'deeptacit'
export const WORKBENCH = '/tacit/workbench'
export const REVALIDATION_HANDOFF = '/tacit/delegation/revalidation'
export const workContinuationActions = new Set([
  '/tacit/tasks/continue', '/tacit/delegation/continue', '/tacit/skills/repair-and-continue',
  '/tacit/recovery/continue', '/tacit/recovery/continue-group', '/tacit/recovery/shared-coordinator',
])
const paths = new Set([WORKBENCH, WORKBENCH + '/', WORKBENCH + '/investigation', '/tacit/history', '/tacit/history/investigation', '/tacit/legacy', '/tacit/connections/feishu'])
export const sourceCategories = { local: '本地目录', links: '链接', feishu: '飞书', enterprise: '企业系统', other: '其他信息源' } as const
export type SourceCategory = keyof typeof sourceCategories
export function validSourceCategory(params: URLSearchParams): boolean {
  const category = params.get('sourceCategory')
  const chat = params.get('sourceChat')
  if (chat !== null && (category !== 'feishu' || !/^(?:oc_[a-zA-Z0-9_-]{1,197}|unassigned)$/.test(chat))) return false
  const connector = params.get('sourceConnection')
  if (connector !== null && (category !== 'enterprise' || !['enterprise-oa', 'enterprise-erp'].includes(connector))) return false
  const detail = params.get('sourceDetail')
  if (detail !== null && (params.get('view') !== 'materials' || !params.get('case')
    || !(detail === 'coverage' && category === null || detail === 'reception' && chat !== null && chat !== 'unassigned'))) return false
  return category === null || params.get('view') === 'materials' && Object.hasOwn(sourceCategories, category)
}
const queryKeys = new Set(['case', 'result', 'run', 'database', 'project', 'kind', 'status', 'task', 'q', 'view', 'source', 'region', 'page',
  'trace', 'asOf', 'graphView', 'graphRecord', 'selected', 'scale', 'recheck', 'candidate', 'package', 'file', 'skillScope', 'skillAction', 'panel', 'connection', 'sourceCategory', 'sourceChat', 'sourceConnection', 'sourceDetail', 'session', 'fromReview'])
export function validWorkbenchSkillAction(params: URLSearchParams): boolean {
  return !params.has('skillAction') || params.get('skillAction') === 'trial' && params.get('view') === 'skills'
    && !!params.get('case') && !!params.get('candidate') && !params.has('skillScope') && !params.has('package') && !params.has('file')
}
export function workbenchSkillTrialTarget(caseId: string, candidateId: string): string {
  return WORKBENCH + '?' + new URLSearchParams({ case: caseId, view: 'skills', candidate: candidateId, skillAction: 'trial' }) + '#skill-trial'
}
export function validWorkbenchGraphRecord(params: URLSearchParams): boolean {
  return !params.has('graphRecord') || params.get('graphRecord') === '1' && params.get('view') === 'work'
    && !!params.get('case') && !!params.get('selected') && !params.has('recheck') && !params.has('fromReview')
}
export function validWorkbenchReviewOrigin(params: URLSearchParams): boolean {
  if (!params.has('fromReview')) return true
  const view = params.get('view')
  return params.get('fromReview') === '1' && !!params.get('case') && (
    view === 'results' && !!params.get('result') || view === 'work' && !!params.get('selected') || view === 'skills' && !!params.get('candidate'))
}
export function validWorkbenchSession(params: URLSearchParams): boolean {
  const session = params.get('session')
  return session === null || params.get('view') === 'progress' && !!params.get('case') && session.length > 0 && session.length <= 200 && !/\p{Cc}/u.test(session)
}
export function workbenchSessionTarget(caseId: string, sessionId: string): string {
  return WORKBENCH + '?' + new URLSearchParams({ case: caseId, view: 'progress', session: sessionId })
}
export function workspaceTarget(value: string): string | undefined {
  try {
    const url = new URL(value, 'http://deeptacit.local')
    if (url.origin !== 'http://deeptacit.local' || !value.startsWith('/tacit/') || !paths.has(url.pathname)) return
    const allowed = url.pathname === '/tacit/connections/feishu' ? new Set(['case', 'step', 'mode', 'chat', 'test']) : queryKeys
    if ([...url.searchParams.keys()].some(key => !allowed.has(key) || url.searchParams.getAll(key).length !== 1)) return
    if (url.searchParams.has('connection') && (url.pathname !== WORKBENCH || !/^[a-f0-9]{24}$/.test(url.searchParams.get('connection')!))) return
    if (url.searchParams.has('panel') && (url.pathname !== WORKBENCH || url.searchParams.get('panel') !== '1' || !url.searchParams.get('case') || !['materials', 'progress', 'results', 'questions', 'work', 'skills', 'advanced'].includes(url.searchParams.get('view') ?? ''))) return
    if (!validSourceCategory(url.searchParams)) return
    if (!validWorkbenchSkillAction(url.searchParams) || url.searchParams.has('skillAction') && url.pathname !== WORKBENCH) return
    if (url.searchParams.has('graphRecord') && (url.pathname !== WORKBENCH || !validWorkbenchGraphRecord(url.searchParams))) return
    if (url.searchParams.has('session') && (url.pathname !== WORKBENCH || !validWorkbenchSession(url.searchParams))) return
    if (url.searchParams.has('fromReview') && (url.pathname !== WORKBENCH || !validWorkbenchReviewOrigin(url.searchParams))) return
    if (url.searchParams.has('skillScope') && (url.searchParams.get('view') !== 'skills' || !['all', 'single'].includes(url.searchParams.get('skillScope')!))) return
    return url.pathname + url.search + url.hash
  } catch { return }
}
export function platformLink(target = WORKBENCH): string {
  const safe = workspaceTarget(target)
  if (!safe) throw new Error('Invalid DeepTacit workspace link')
  return '/?' + new URLSearchParams({ tacit: safe })
}
/** Browser documents need the Harness client owner; iframe/fetch content stays script-free. */
export function workspaceDocumentEntry(method: string | undefined, destination: string | undefined, target: string): string | undefined {
  if (method !== 'GET' || destination !== 'document') return
  const safe = workspaceTarget(target)
  if (!safe) return
  const url = new URL(safe, 'http://deeptacit.local')
  // A drawer fragment opened in a new tab must become a full workbench page.
  url.searchParams.delete('panel')
  return platformLink(url.pathname + url.search + url.hash)
}
/** Bare historical root URLs now land on the Harness shell, whose plugin resolves the old identifier. */
export function initialWorkspaceTarget(search: string, hash = ''): string | undefined {
  const params = new URLSearchParams(search), explicit = params.get('tacit')
  if (explicit !== null) return workspaceTarget(explicit + (!explicit.includes('#') ? hash : ''))
  if (!['case', 'result', 'run'].some(key => params.has(key))) return
  const legacy = new URLSearchParams()
  for (const [key, value] of params) if (queryKeys.has(key)) legacy.append(key, value)
  return workspaceTarget('/tacit/legacy?' + legacy + hash)
}
