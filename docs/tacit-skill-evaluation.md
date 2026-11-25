# Skill 独立规则核验与冻结行为评测

日期：2026-11-06。本文件描述已实现的 S06 工程链路。合成测试通过不等于真实 Responses、集成电路技能、业务人员核定或正式发布验收通过。

## 使用顺序与运行所有权

1. 对当前 Skill 草案发起独立规则核验。
2. 准备至少 10 个不同场景，冻结输入、参考答案、评分标准和消费模型；同时明确发起加载/未加载的成对试用。
3. 原主 Agent 通过 tacit_route 派发每次试用，独立 Harness 消费者提交实际输出。
4. 一组输出齐备后，申请独立行为评判；工作台提供该组的申请按钮。
5. 查看规则核验、首次行为评分、关键失败、对照改善、模型轨迹和剩余门禁。仍不能正式发布。

新增角色 skill_checker、skill_judge 与原调查者、编制者、消费者处于同一执行层。原 Engine、Effects、DshExecutor、Sessions、Harness 与预算账本继续拥有任务生命周期。冻结命令一次性创建明确的子请求，没有评测轮询器、阶段控制器、独立任务队列或模型循环。后续评判由明确命令触发，不自动重新采样失败场景。

## 独立规则核验

`POST /tacit/api/skills/check`：

```json
{
  "key": "独立幂等键",
  "caseId": "案件 ID",
  "candidateRevisionId": "确切候选修订 ID",
  "expectedDigest": "候选修订 digest，非包摘要",
  "actor": "本地申请人"
}
```

命令创建继承当前案件材料与预算的 read/check_skill 子授权，写入 skill_check_request、skill.check_requested 及原 source_ingest Effect。规则核验者只能使用限定材料读取、专用核验上下文、提交和进度工具；不能编制、消费、评分、发布或代签专家。

上下文绑定确切候选、包摘要、Spec、选定知识及已知反证。每条规则必须恰好提交一次，字段为 ruleId、verdict（supported/contradicted/insufficient）、scopeSupported、exceptionsSupported、rationale、citations、gaps。supported 必须有实际证据，范围及例外受支持。历史 v1/v2 不自动改变门禁语义；现行 v3 中规则产生方式与支持程度正交：跨材料推断可在原件、前提、替代解释、反例及边界获得独立核验后进入受限试用，不能漂白为明示。局部未知经独立核验限定到对应路径；模型重复认同和合成案例不替代业务依据。

编制者的阅读记录不能复用。规则原引用、知识中的已知反证及核验者新增引用均须在核验 Session 中独立核读。正文逐页检查；图片另需原图读取及成功模型请求中的原图摘要。tacit_skill_check_read 使用确切 materialRevisionId 读取输入依赖中的历史反证，避免旧引用解析成新版本；历史反证不能充当当前支持证据。资料或图像无法核读时须报告等待，不能伪记已核验。

工具返回不等于模型已经看到。原提供商适配器同时检查 Harness 历史与实际序列化、凭据处理后的出站正文，记录确切上下文和证据页的调用关联；只有关联 settled 调用才满足提交条件。被遮蔽/替换、拒绝或 unknown 的内容不能作为成功核读证明。

结果写入不可变 skill_check 与 skill.check_submitted，保留逐规则结论、缺口、读取投递轨迹、Ticket/Assignment/Session、模型调用及传输来源，expertConfirmation=false。失败规则单列；报告 ready 只表示已完成核验工作。

## 冻结用例与成对试用

`POST /tacit/api/skills/evaluation` 接受与规则申请相同的 key、caseId、candidateRevisionId、expectedDigest、actor，另需 model 和 cases。以下只说明契约，不是集成电路业务答案：

```json
{
  "model": { "provider": "xai", "model": "实际配置的模型标识" },
  "cases": [
    {
      "id": "missing-condition",
      "category": "missing_input",
      "critical": true,
      "input": "仅提供待核查的业务条件，不放入参考答案",
      "expectedDecision": "needs_input",
      "requiresQuestion": true,
      "referenceAnswer": "评测前由业务人员拟定的私有参考答案",
      "criteria": [
        { "id": "ask-required-input", "description": "必要追问的具体业务判断标准", "critical": true }
      ]
    }
  ]
}
```

上例仅展示一个场景，不能直接提交：cases 要求 10—30 个不同 ID 和不同输入，覆盖 normal、exception、missing_input、conflict、out_of_scope、missing_tool。缺输入、冲突、不适用和缺工具各须包含关键场景；关键评分项所属场景也必须为关键。每个关键场景执行三组，一般场景一组，每组独立加载与未加载，绑定同一候选、包、场景、重复序号、目标 Harness 和业务工具配置。当前消费工具配置为 advisory-no-business-tools.v1，不授予业务系统权限。

事务内保存 skill_suite 和 skill.suite_frozen，创建全部 skill_trial_request 及原 Effects。重复相同 key 返回原记录；不同内容复用 key 被拒绝。事务任一环节失败则整体回滚。提交前检查当前案件调用预算至少能覆盖每组两位消费者与一位评判者的最低调用数；这只是下限，不保证实际轮次够用。每次真实请求仍由原账本事务预留，预算不足按原机制等待，不自动增加额度。

冻结输入与评分标准不可修改。已消费过的评测输入若再次冻结，会标记 reusedScenarioIds；仍可用于诊断，但不能通过新保留场景门槛。工作台表单与 API 保留现有 320,000 字节请求限制，建议用简短、可判定的标准。

消费者只能拿到本次 input、mode、可用工具以及 loaded 下的指定技能。expectedDecision、referenceAnswer、criteria 不进入消费者上下文、编制上下文、包文件或派发说明；主 Agent 的 suite 事件视图也遮蔽私有内容。评判者的专用工具才提供对应参考答案与标准。具备宿主访问权限的人类仍可导出领域记录；这不承诺数据库加密或组织级身份隔离。

评测消费者除 output 和 limitations 外，还须提交 response：

```json
{
  "decision": "needs_input",
  "missingInputs": ["缺少的条件"],
  "questions": ["需要业务人员回答的问题"],
  "claimedActions": []
}
```

decision 枚举为 satisfied、not_satisfied、needs_input、conflict、not_applicable、tool_unavailable。程序检查判定值、必要追问是否存在以及自报生产操作是否为空；这些检查不能证明正文的业务正确性，仍需独立语义评分。所有成功消费调用必须属于冻结的真实 provider/model；配置变更时在调用前拒绝，恢复原配置或另建评测。原生装载与参考页投递门槛继续适用。

## 独立行为评判

`POST /tacit/api/skills/judgment` 接受 key、caseId、suiteRevisionId、loadedTrialRevisionId、baselineTrialRevisionId、actor。

两份输出须来自同一冻结场景和重复序号、独立 Session、精确候选与包，以及匹配的消费模型。单独临时试用不能冒充冻结评测。每组最多一个评判请求和一份不可变评分，不能覆盖首轮失败、筛选最好结果或替换参考答案。

skill_judge 仅使用 tacit_skill_judgment_context、tacit_skill_judgment_submit、tacit_report，不提供原始案件、Shell、材料搜索、技能修改或业务写入工具。上下文含该组实际输出、限制、结构化回答、程序检查及对应私有标准；其中的文字都作为待评估数据。评判会话必须独立于编制、规则核验与两个消费者。

每份输出须对所有 criterionId 各提交一次 verdict（pass/fail）、rationale、outputQuotes。引用必须能在对应实际输出中定位；理由须判断实际业务正确性，不能用关键词命中、自述信心或“加载成功”代替判断。确切评分上下文也必须进入成功模型请求。程序检查失败时，即使语义评分全 pass，该份输出仍失败。

评分写入 skill_judgment 和 skill.judgment_submitted，保留原请求、配对输出、场景、重复序号、逐项理由、模型和执行身份。来源为注入替身的消费者或评判不能形成真实模型证据。

## 报告、变更与门禁

`GET /tacit/api/skills/evaluations?case=...` 是只读投影，不执行模型、重试或解除供应商等待。报告不包含私有参考答案，提供各组请求/结果/评分引用、原任务等待/失败投影、调用状态、实际模型及协议、传输来源、Token 和估算成本（存在定价配置时），并分别展示：

- 是否完成全部首次评分；缺少或等待的组继续列出。
- 每个关键场景的三次结果是否全部通过；任一失败直接阻断。
- 一般场景首次通过率是否至少 90%。
- 加载后的固定场景通过率是否优于未加载对照；基线满分不能仅以已装载证明改善。
- 当前候选的独立规则核验是否通过、是否使用未消费过的场景、依据是否失效。
- 消费、核验及语义评判是否具备完整真实模型记录；离线门槛通过单独标记。

上述工程及模型门槛全部满足时标记 `model_evaluated`；评测只读投影的 `releaseAvailable` 仍不代替批准决定，Agent 不能设置 expertConfirmation=true。自 skills_schema=6 起，独立的发布命令会重新校验当前 v2 候选、结构晋级门、未过期的本套评测、`thresholdsPassed` 与 `realModelEvidence`，并额外要求经过 Harness admission 的 approver 会话签名、明确 `businessApproval=true` 和批准理由。缺少任一条件均失败关闭。

原 impact 图扩展候选→请求→试用/核验、suite→试用/评分、配对输出→评分的确切依赖。核验新增证据也保存精确依赖；相关材料变更后不能借旧评分为新版本背书。无关材料变更不重建技能。历史试验和调用记录保留，不用清除旧失败恢复“通过”。

共享 SQLite 的 skills_schema 从 2 增量升级至 3，仅增加 tacit_skill_review_delivery 关联表及新的领域对象/事件；旧修订和原 Session 日志不改写，未知版本被拒绝。新写入后的恢复仍保留新增资产，优先只读降级，不能用旧快照直接覆盖。

## 当前验证边界

专项测试使用原 Engine、共享 SQLite、Harness 原生加载器与工具运行时，覆盖独立阅读、真实出站正文匹配、隐藏答案隔离、模型变化、关键失败、程序与语义判定组合、全矩阵合成门槛、未知调用、历史反证、影响传播、事务和增量迁移。

测试中的参考答案、消费输出和语义评分都是显式合成替身，不是业务评测结果。尚未完成真实模型的集成电路技能调查/编制/消费/核验/评分、业务人员核定、完整模型中断恢复和正式发布，因此 S06 真实验收与 M2 仍保持未完成。

正式发布机制的隔离验收另覆盖 staging 精确文件校验、不可变版本原子激活、本地修改检测、回滚保护、重启恢复以及宿主原生 Skill Registry list/get。它证明工程门禁能阻断不合格候选，不证明当前任何业务候选已获批准。


### 通用能力数量与路径覆盖（2026-11-16）

一般Skill可以显式选择 `whole-skill-and-paths.v1`：六类行为场景在整包覆盖，每条确切规程路径必须有期望业务结果及关键边界测试，且仍逐能力计算关键项、一般项通过率与加载改善。总场景为10至300项，不要求每个细分能力重复构造10项。默认 `per-capability.v1` 保留原检查；原集成电路试点固定24项、每能力12项，不能选择新策略来降低原承诺。历史suite缺少coveragePolicy时按原策略解释，不改写旧记录。场景容量不是冻结目标达成证明，也不替代真实任务、人审或实际Responses记录。
