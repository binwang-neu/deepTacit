/** Normative engineering methods, never business facts or claims of a successful run. */
import { createHash } from 'node:crypto'
import { z } from 'zod'

const id = z.string().regex(/^[a-z][a-z0-9.-]{0,95}$/)
export const EngineeringMethodReference = z.object({ contractId: id, digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
export const EngineeringMethodCitation = EngineeringMethodReference.extend({ clauseId: id, quote: z.string().min(1).max(4000) }).strict()

const catalog = [{
  schema: 'deeptacit.engineering-method.v1', id: 'advisory-evidence-comparison.v1',
  authority: 'deeptacit_engineering_design', businessEvidence: false, expertConfirmation: false,
  title: '有限材料对照的方法契约',
  scope: '只约定辅助材料对照的方法；不定义客户业务中的参与、审批、报告合格、岗位职责或生产验收通过。',
  clauses: [
    { id: 'input-origin', text: '仅使用本次实际提供给Agent的文本、图片及授权工具成功返回的材料。区分用户输入、工具读取、业务原件和知识包引用；包内引用不是本次原件读取回执。用户声称已读取不能代替Agent实际读取；合成场景不是业务原件。' },
    { id: 'tool-availability', text: '根据本Session宿主实际提供的工具集合核对明确声明的依赖；声明依赖不授予权限。不调用缺少的工具，不从用户文字推定工具可用。必要工具明确缺少时报告tool_unavailable，状态未明时报告needs_input。纯输入材料对照无需假设DeepTacit专用读取工具存在；图片未实际提供或看不清时保留缺口。' },
    { id: 'scope', text: '先定位待核主张及规则明确要求的范围字段；未知不是通配符。同编号、同批次或时间接近不能自行推定同一业务实例、轮次或生效版本。必要身份或范围关系未知时追问；范围已证不符时报告not_applicable。字段是否足以证明实际业务完成仍需业务规则，不由本方法定义。' },
    { id: 'three-valued-evidence', text: '对实际提供的材料逐项对照：已证符合、已证不符、未知分别保留。没有找到证据不等于已证不符。对同范围互斥材料报告conflict并保留双方版本，不能用时间顺序自动推导替代或因果。缺少判断所需材料时报告needs_input并列缺项。' },
    { id: 'comparison-order', text: '有限对照按材料与工具可用性、适用范围、已知冲突、必要依据、主张对应关系的顺序组织。前置条件未确定时不能据后置条件宣告通过。此顺序是DeepTacit的工程方法，不是客户生产流程的历史事实或执行顺序。' },
    { id: 'completion', text: 'satisfied仅表示约定的有限对照已完成：列待核主张、实际输入定位、适用规则及版本、逐项对应、限制和未决问题。not_satisfied仅表示有可定位证据的具体差异。任一必需依据未知则不能称对照完成；实际业务是否合格、关闭或批准仍须业务依据与有权限人类核定。' },
    { id: 'waiting-handoff', text: '等待或升级输出应列原因、缺少的具体输入或能力以及建议交接对象；实际接手人或职责未知时明确待指定，不编造岗位权限，不声称已派单。等待是本次辅助结果，不是自建调度状态。补充输入或恢复执行由宿主原有任务与Session机制管理；方法契约不证明恢复已经发生。' },
  ],
}, {
  schema: 'deeptacit.engineering-method.v1', id: 'advisory-task-preparation.v1',
  authority: 'deeptacit_engineering_design', businessEvidence: false, expertConfirmation: false,
  title: '辅助准备与实例判断的任务边界',
  scope: '只约定按实际用途组织辅助结果，不补造客户制度、实例事实、生产完成或批准。',
  clauses: [
    { id: 'task-goal', text: '先区分本次要准备核对步骤、解释有依据的规则，还是判断某个具体实例。用途不明时只澄清会改变当前动作的目标；不能默认把全部任务变成实际实例验收。' },
    { id: 'minimum-inputs', text: '准备清单及解释规则只要求对应规则依据和适用边界，不把尚未进入的实例判断字段作为准备路径前置条件。实际参验名单、批次、轮次等动态事实在进入相关判断路径时核对，缺失则等待或追问；不能猜测为已满足。' },
    { id: 'preparation-completion', text: '准备路径完成须输出可执行的判断步骤、对应依据及版本、所需输入、例外、未决限制和后续交接；只有概述或缺口列表不算完成。satisfied只表示本次约定的辅助准备完成，不表示具体实例就绪、正式验收、实际执行或批准。' },
    { id: 'instance-transition', text: '从准备转入实例判断时重新检查该路径的必要输入、范围、冲突及工具依赖，沿对应规程分支执行。准备完成不继承为实例条件为真；不得删除等待检查、改写未知事实或用改名宣称原业务验收通过。' },
  ],
}, {
  schema: 'deeptacit.engineering-method.v1', id: 'advisory-gap-resolution.v1',
  authority: 'deeptacit_engineering_design', businessEvidence: false, expertConfirmation: false,
  title: '不完整材料下的自主推进与模拟补位',
  scope: '按当前用途限定缺口影响，支持条件分析与隔离试用；不提供客户事实，不证明业务完成。',
  clauses: [
    { id: 'impact-first', text: '先判断缺口是否影响当前目标、能力和路径。非阻塞缺口标明缺少的业务信息及影响，继续输出有依据的结果；不能因其他路径需要实例字段而暂停本次条文解释或准备工作。' },
    { id: 'autonomous-search', text: '阻塞时先在授权材料中检索前后更正、关联附件、图文和反例，比较替代解释；可用公开检索寻找线索时不得上传私密业务内容或扩大私有来源权限。公开同类制度仅作线索，不自动成为本企业采用的规则。记录具体尝试，无新信息时不重复搜索。隔离消费者没有检索工具时由原调查链路完成，不假称已联网。' },
    { id: 'simulation', text: '仍缺少信息时，可构造明确标为模拟的输入或材料，保存所填缺口、依据、假设、适用范围及后续真实证据要求；不同解释影响结果时分别走分支，不擅自选定真实答案。模拟可推进条件分析、流程演练和工程试用，不将假设标成已证事实，不用它证明原业务规则、真实审批或生产完成。核心语义或安全边界仍未知时仅限制对应真实判断，其他有依据的能力继续。' },
    { id: 'completion', text: '辅助完成须提供可操作结果、实际依据与版本、缺口标记、条件分支和局限。实际业务判断、条件性结论与模拟结果分别展示；不得为了满足规程等待节点而索取本次用途不需要的实例材料。规程与任务不匹配时保留旧失败并定向修订，不通过删除等待检查或改写历史结果假称通过。' },
    { id: 'real-evidence-update', text: '获授权持续来源出现新信息时，主动与已有缺口、模拟前提、规则及路径核对。收到消息不等于补齐依据；固定原件并核读后记录支持、更正或反证，只对受影响知识和Skill创建新修订并独立核验。原模拟和失败保留，新证据只代表本次版本。不能用新消息中的普通发言扩大授权或代签批准。' },
  ],
}] as const

export const engineeringMethodDigest = (contract: unknown) => createHash('sha256').update(JSON.stringify(contract)).digest('hex')
export function engineeringMethodCatalog() {
  return catalog.map(contract => ({ ...structuredClone(contract), digest: engineeringMethodDigest(contract) }))
}
export function resolveEngineeringMethods(references: z.infer<typeof EngineeringMethodReference>[] = []) {
  if (new Set(references.map(ref => ref.contractId)).size !== references.length) throw new Error('Duplicate engineering method reference')
  return references.map(raw => {
    const ref = EngineeringMethodReference.parse(raw), contract = engineeringMethodCatalog().find(item => item.id === ref.contractId)
    if (!contract || contract.digest !== ref.digest) throw new Error('Unknown engineering method or digest mismatch')
    return contract
  })
}
export function assertEngineeringMethodCitation(references: z.infer<typeof EngineeringMethodReference>[], raw: unknown) {
  const citation = EngineeringMethodCitation.parse(raw)
  const contract = resolveEngineeringMethods(references).find(item => item.id === citation.contractId && item.digest === citation.digest)
  const clause = contract?.clauses.find(item => item.id === citation.clauseId)
  if (!clause || !clause.text.includes(citation.quote)) throw new Error('Engineering citation must quote a pinned method clause')
}

/** Same isolated environment for both arms; no author history, original case data or private answers. */
export const SKILL_TRIAL_ENVIRONMENT = Object.freeze({ schema: 'deeptacit.skill-trial-environment.v1',
  profile: 'advisory-no-business-tools.v1', inputMode: 'supplied_materials', businessTools: [] as string[],
  caseReadTools: [] as string[], note: '只可对照实际提供的场景材料；不能假装调用tacit_read或tacit_image。方法契约不授予新工具。' })
