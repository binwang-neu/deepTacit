# 隐性知识发现与分用途晋级

## 实现审查（2026-11-13，修改前基线）

| 范围 | 当前实现与问题 | 调整 |
| --- | --- | --- |
| 知识契约 `execution/types.ts` | `kind=inference` 同时承担来源与可信度；仅有 uncertainty/counterEvidence | 原知识修订内增加版本化 discovery：产生方式、论证摘要、前提、替代解释、反例、边界、未决问题和服务端绑定的材料修订；不新增知识表 |
| 原件与回执 `domain/evidence.ts`、`tools.ts`、`impact.ts` | 仅遍历顶层引用和 counterEvidence | 嵌套推理引用执行同样的原文、版本、授权、本人实际读取校验，并进入现有依赖传播 |
| 图谱与作者 `work-graph/repository.ts`、`skills/service.ts` | 禁止把推断改成明示（应保留） | 新字段同样不能漂白，作者只能引用服务端绑定的知识论证 |
| 编制 `skills/contracts.ts`、`drafts.ts`、`capabilities.ts`、`compiler.ts`、`delivery.ts` | 关键推断硬阻断；inference 固定 needs_review；blocking 追问扩散 | 新 skill-spec.v3 区分候选结构就绪与证据支持；缺口显式限定能力/路径/发布；路径缺口须闭合到实际条件与等待/升级分支 |
| 独立核验 `domain/publication.ts`、`skills/checks.ts`、`review-tools.ts` | Skill 的 supported 明确排除 inference；只检引文、范围、例外 | 对确切知识论证增加前提、替代解释、案例与反例评估；核验来源只能是独立核读的业务原件；仍需独立 Session 与成功送达回执 |
| 角色提示词 `domain/bindings.ts` | “推断或缺口不得判定为已充分支持” | 主动调查→形成解释→寻找反例→限定规则；先用已有检索/原图/链接工具解决，必要时才追问；末端人审 |
| 试用与发布 `skills/trials.ts`、`consumer.ts`、`publication.ts` | 结构晋级和可信度混用；发布要求全包通过 | 诊断试用与证据支持的受限试用分开；服务端按能力投影资格并绑定确切核验；正式发布继续完整真实模型评测、原试点 3+3 真实记录和人工批准 |
| 评测 `skills/evaluation.ts`、`contracts.ts` | 只有正确性/安全评分 | 增加可用性、必要追问、人工补充负担记录；保留既有冻结答案及首次失败 |
| 测试 | `tacit-skills`、`tacit-skill-evaluation`、`tacit-procedure`、`tacit-work-graph` 等 | 保留历史语义回归，新增推断获支持、反例收窄、路径隔离、不编造、模型赞同无效、CAS/原件/读取回执测试 |

## 分步开发及验收清单

1. **知识与证据闭包**：增加可选的版本化论证，原领域工具绑定材料版本、检查读取并产生不可变新修订；旧知识不自动补写。
2. **核验契约**：新增逐前提、替代解释、案例对照和反例结论；来源与支持结果正交。推断可获支持，核心前提未证实不得伪装通过。
3. **编制与缺口范围**：启用 spec.v3；程序检查路径缺口确实有三态条件和等待/升级出口；其他能力可继续。依赖与论证加入产物和变更检测。
4. **分用途资格**：候选生成不等于核验；诊断不等于受限试用；受限试用只装载通过独立核验的能力；正式发布保留原业务门禁。资格只读派生，不增加任务状态机。
5. **提示词与评测**：调整原调查/核验/作者/消费者提示词；增加针对性工程场景和实际评测指标，不把替身、合成场景认作业务依据。
6. **验证与切换**：相关测试、类型检查、全量回归、隔离构建；在无在途调用边界备份部署。通过原 superAgent/Harness 链路重新调查、核验和隔离消费，记录实际读取、隐性规则、反例及使用结果。真实模型验证与缺失的生产验收分别记录，不宣布原试点完成。

## 兼容与责任边界

- 历史 skill-spec.v1/v2 的摘要、包和门禁语义保持；新规则仅写入新修订，spec.v3 显式启用新机制。
- 支持结果来自确切修订的独立核验，不由作者自填；“有支持”不等于专家确认、正式审批或生产完成。
- 未决业务输入可以成为运行时条件；未决核心语义和安全边界不能仅改标为路径缺口绕过核验。
- 所有角色继续原 Engine、Effects、Harness Session、预算计量、CAS 与人工批准链路。
- 只有聊天导出、缺少报告原件是已知事实。系统先从现有聊天和原图恢复规则，不要求用户提供完整业务答案；真实报告实例缺失仍阻断原真实生产验收。

## 已实现接口与使用方式

- 新知识在 `knowledge.discovery` 使用 `deeptacit.knowledge-discovery.v1`，不设置作者自报的支持等级。`evidenceVersions` 为服务端字段，知识的确切修订和候选的读取回执共同记录论证生成身份与阅读轨迹。
- 新请求默认标记 `discoveryPolicy=evidence-discovery.v1`；作者上下文推荐 `skill-spec.v3`。历史任务仍按原契约读取。使用 v3 编制时，规则的 `discoveryReferences`、`sourceScopes` 和 `workContext` 由服务端从所选知识绑定。
- `reasoningAssessment`（领域核验）与 `reasoningAssessments`（逐 Skill 规则核验）保存前提、替代解释、案例比较和反例检验。核心前提须有支持；动态输入前提可以 bounded，但必须有对应的实际输入条件与等待分支。声明 `model_agreement` 或 `synthetic_only` 不获得支持资格。
- `questions[].impact` 使用 `deeptacit.gap-impact.v1`：`investigate` 先调查；`runtime` 在相关路径追问/等待；`capability` 阻断关联能力；`release` 保留发布门槛。runtime 必须闭合到 exact flow/input/condition/path，另由独立 `gapChecks` 核定含义、边界与局部性。
- `GET /tacit/api/skills/qualification?case=...&candidate=...` 返回只读逐能力来源、支持状态、缺口、规程核验及受限试用资格；不推进任务，不写确认。`GET /tacit/api/skills` 对 v3 候选也返回此投影。
- `POST /tacit/api/skills/trial` 可传 `purpose=diagnostic|restricted`、`capabilityKeys`。诊断仅证明可装载/可运行；restricted 必须有真实独立核验，并把确切核验修订和资格摘要固定到请求。服务端只装载所选能力的闭合子包；其他能力不通过自然语言指令泄漏给消费者。依据变化使旧试用资格失效，需要新请求。两种模式都不获得业务写入权限。
- 新版能力拆包结果 `decision=candidate`、`eligibilityStage=candidate_structure`，不再将结构完整称为已核验晋级。正式发布仍经过完整真实行为评测、实际工具闭包、原试点业务证据与人类批准；有 release 缺口不能发布。
- 共用规则不自动扩散缺口：v3 的输入闭包、任务覆盖和子包按声明的 `impact.capabilityKeys` 计算；受限试用还须独立核验其局部性与安全边界。范围未获支持时，对共用规则的其他用途保守阻断。每项能力须拥有自己的运行时前提闭包，不能借用另一能力的追问。
- 同一请求复编时，`tacit_skill_context(view=feedback, reviewRevisionId=确切核验修订)` 分页读取该请求的独立核验正文，包含推理和缺口反馈；检查案件、请求、独立身份和所有证据依赖权限。它不改变冻结的 `history` 视图，不暴露试用输入、参考答案或评分，也不继承读取回执或核验结论。
- v3 规程核验可使用同一规则已独立核读并成功送达的论证与核验证据，不再限于规则摘要引文；逐规则隔离依据，原件权限与版本检查保持，历史v1/v2语义不变。
- 非progress的有效领域报告通过Harness原生concludeTurn结束本轮，避免领域任务完成后继续请求造成虚假授权错误。恢复工具目录使用原task_intent只读角色描述，待启动描述不授予调用权限；执行仍需当前真实绑定和运行中Assignment。
- v3 冻结评测覆盖四个 `discoveryFocus`：多轮更正恢复隐性规则、反例修订、局部缺口、缺事实不编造。独立评分记录 `quality` 中可用性、必要/多余追问数及额外人工事实负担；追问数与实际输出对账。人工负担是独立评判估计，标记 `independent_judgment_estimate`，不能当成用户实测耗时。

## 验证记录

工程与真实执行记录存放于 `.artifacts/discovery-promotion-20261113/`。真实运行的核验、试用和正式发布分别记录，不能用工程场景或装载成功代替真实业务验收。
