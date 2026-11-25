# Skill 输出改造实施记录

2026-11-12 更新：新增 [结构化业务规程与四层 Skill 产物](tacit-operating-procedure.md)。新请求使用 compiler.v3 / skill-spec.v2，明确条件、分支、等待、升级与完成标准，并绑定证据版本、逐项独立核验和路径行为评测。历史 compiler.v1/v2 产物保留可读，不自动补造业务事实或继承新门禁的通过状态。真实业务的新规程验收仍需实际模型和专家审阅记录。

日期：2026-11-06。对应 [实施计划](tacit-skill-implementation-plan.md)。第一批交付共享宿主上的技能草案编制链路，不代表 S01—S10 或正式业务发布已完成。

## 运行链路

```text
工作台选择当前知识 + 明确目标
 → human-only requestSkill
 → 领域事务（独立授权 + skill_request + skill.requested + 原 source_ingest Effect）
 → 原 Source / Engine / 主 Agent 的 tacit_route
 → 原 DshExecutor / Sessions / Harness skill_author Session
 → tacit_skill_context + 原材料读取工具
 → tacit_skill_propose（结构化 Spec，服务端固定案件、任务、知识与授权）
 → 确定性文本编译器 / 不可变包快照
 → 同事务 skill_spec + skill_candidate + skill.candidate_submitted + 原 Effect
 → 工作台查看缺口 / 下载 draft.tar.gz
```

没有新增队列、Skill Run、独立模型循环或直接供应商调用。编制者不能使用知识提案、核验、发布、Shell 或任意文件写入工具。草案事件不能借普通调查/核验路由进入发布。

## 基线和工作包状态

- 一致性备份：`.artifacts/tacit-skill-baseline-20261106/manifest.json`。
- 隔离恢复：`.artifacts/tacit-skill-baseline-restored-20261106`；137 个文件验证通过，未启动恢复目录服务。
- 继续使用共享 SQLite 的修订、授权、事件、收据和原 Effects。主版本保持 1，第一批增量登记 `skills_schema=1`（第二批升级至 2，第三批升级至 3，本轮增量升级至 6），拒绝未知技能版本。
- 第一批对象为 `skill_request`、`skill_spec`、`skill_candidate`，事件为 `skill.requested`、`skill.candidate_submitted`。其余契约未用空表或类名表示完成。
- 旧知识、证据、审阅、历史访问和导出保留。

| 工作包 | 已交付 | 尚未完成 |
|---|---|---|
| S01 | 备份/恢复；首项工程目标“集成电路生产参与人条件核查”；固定 Harness 0.2.1-alpha.2；合成样例与原生注册接口测试 | 业务规则核定、真实消费者装载确认、实际工作量估计 |
| S02 | 请求/Spec/规则/候选、事件、增量元数据、父子授权撤销、CAS、幂等、原事务/Effect | Usage、停用/反馈事件；Registry 发布修订与激活已实现（Trial、Check 及行为评分已实现） |
| S03 | 编制角色、选定知识读取、逐规则原件映射、范围/推断检查；缺资料可报告等待 | 补证追问自动回接原调查链路；真实材料语义提炼验收 |
| S04 | 五份固定文本资源、manifest、依赖摘要、不可变快照、确定性 tar/gzip、下载 | 真实业务输入端到端验收；M1 暂不关闭 |
| S05 | 原生发现/加载工具、隔离消费者、确切版本绑定、读取与投递轨迹、重新打开 Store 后重建装载 | 真实模型使用及持久化 Harness 会话中断恢复验收 |
| S06 | 独立规则核验与原件投递证明；冻结隐藏用例、成对消费者、独立逐项语义评分、程序门槛及首次报告 | 真实模型、业务核定用例和参考答案、集成电路真实评分及 M2 验收 |
| S07—S08 | 草案入口、修订、缺口、下载；原 impact 图传播依赖变更 | 停用、反馈和真实业务批准验收；发布门禁、带签名业务批准与编译器变更重测已实现 |
| S09—S10 | 保留真实验收门禁 | 首项真实业务闭环及另外两项技能 |

可评审样例见 [专项测试](../tests/tacit-skills.spec.ts) 的 `fixture().spec`：包含适用/不适用范围、动态输入、输出、条件/指令/例外、规则引用、步骤和限制。样例明确是合成流程，不预填真实集成电路业务规则。

## 一致性与交付边界

请求只接受当前且无未决反证的知识修订；主要证据必须可定位。输入摘要固定选定知识及原件/派生材料依赖闭包、材料范围、编译器和目标运行时。候选摘要再包含完整 Spec。历史反证保留出处，不被扁平化成对新结论的有效支持。相关原件、派生正文、知识或请求变化，旧稿需复核；无关材料新增不会重建技能。

引用真实不等于规则正确。程序检查结构、引用、范围和实际读取记录，不代替语义核定。知识中的 inference 不能被编制者改成 evidence_based。关键推断、关键追问和未完成的独立核验/行为评测/业务审阅进入 blockers；所有包固定 draft、advisory、expertConfirmation=false。

包使用内容摘要和固定文本清单，不包含脚本。数据库失败时 Spec、候选、事件和 Effect 一起回滚；可能留下无领域引用的孤立包，下载入口不能将其识别为成果。编译器不打包整份聊天、原件路径或隐藏答案；provenance 只保留修订及片段 ID，不复制 citation.quote。业务规则正文来自校验后的 Spec，继续应用原有凭据检查。业务人员仍须审阅业务文本是否适合交付。

授权由明确人类请求创建，继承父案件的材料和预算；父授权撤销后子任务不能继续读写，原 Engine 停止相关任务。模型、预算、429 等待和恢复继续由原 Harness/账本处理；本批未释放供应商等待或发起付费模型调用。

## 验证与入口

`pnpm check`：类型检查、70 个 Vitest 文件/1,339 项测试、126 项 Node 测试和构建通过。测试使用合成业务及原 Engine/SQLite/Harness SkillRegistry，不代表真实模型或业务验收通过。

工作台表单最后调整后，再次通过类型检查、技能/工作台/文档共 35 项相关测试和构建。共享宿主 4322 已重启，只读 HTTP 检查通过：试点仍为 136 份材料、137 条修订、0 个任务和 1 次原有 rejected 调用。技能请求/草案/知识均为 0，页面正确显示空态；重启未发起新模型调用。前后摘要记录在 `.artifacts/tacit-skill-host-before.json` 与 `.artifacts/tacit-skill-host-after.json`。旧 4321 服务未改动。

[共享工作台](http://127.0.0.1:4322/?tacit=%2Ftacit%2Fworkbench%3Fcase%3Dic-production-shared-runtime-validation) 的“业务技能”区块：有当前知识时选择依据并提交目标，生成后下载草案；更新在对应请求下操作，页面自动携带版本。没有可用知识则提示先完成业务调查，不制造技能结果。

## 第二批：原生隔离消费者（2026-11-06）

沿用原 Engine、DshExecutor、Sessions、Harness 与预算账本，新增 skill_consumer 角色。人类明确请求后，原任务链路创建独立 Session；不建立技能队列、Run 或调度循环。固定 `@deepseek-ai/dsh-tool-skill@0.2.1-alpha.2`，通过原生 SkillRegistry/NativeSkill 装载指定草案。宿主其他技能、编制会话、原始聊天、评分答案及通用文件/业务写工具均不可访问。

候选摘要、包摘要、输入快照及授权由服务端绑定；新材料影响依赖或授权撤销后，继续读取、调用与提交会被拒绝。所有必需参考页的最终工具正文必须进入实际序列化模型请求并关联成功调用，才允许提交 loaded 输出。返回、投递尝试与 settled 调用分开记录；未知/拒绝调用不充当成功装载消费。baseline 无技能目录和资源工具。试用只能记录 unassessed、expertConfirmation=false，不能代替质量评分或业务核定。

共享 SQLite 增量 `skills_schema=1→2`，增加装载和投递关联索引表；旧修订不改写。Store 重开后重建原生加载器与版本/读取绑定的测试通过，但尚不能据此宣布真实模型持久化轮次的中断续接验收完成。

工作台当前草案新增试用场景和模式选择，输出显示“未评分”并可查看轨迹。加载/不加载是两次显式独立请求，尚未实现冻结评测集的自动配对、独立规则核验或行为评分。

本批 `pnpm check` 通过：71 个 Vitest 文件 / 1,347 项测试、126 项 Node 测试，共 **1,473 项**，以及类型检查和构建。新增测试使用原生 Harness 工具和合成场景；模型输出来自注入替身，记录为 injected_or_unknown，不代表真实 Responses 或业务验收。

详细接口与兼容处理见 [原生消费者说明](tacit-skill-consumption.md)。下一步实施 S06 独立规则核验与冻结行为评测，随后落实审阅发布；真实模型成功前不关闭验收项。


第二批服务验证：4322 共享宿主已更新并重启，状态、技能列表、试用轨迹与工作台 GET 均通过。增量元数据为 domain schema=1、skills_schema=2；前后仍为 136 份材料、137 条修订、0 个任务、1 次原有 rejected 调用，试用请求/结果均为空，没有产生新模型调用。只读检查摘要保存在 `.artifacts/tacit-skill-consumer-before.json` 和 `.artifacts/tacit-skill-consumer-after.json`；文档调整后 6 项文档检查再次通过。旧 4321 服务未改动。


## 第三批：独立规则核验与冻结行为评测（2026-11-06）

已实现 skill_checker、skill_judge 独立角色，继续由原 Engine/DshExecutor/Sessions/Harness 执行；没有新的调度、队列、阶段控制器或模型循环。规则核验逐条记录支持/反证/不足、范围、例外和缺口；要求本 Session 实际核读并将原件页、确切上下文送入成功模型请求，不能复用编制者阅读或把 unknown 调用视为成功。历史反证按固定版本读取，新核验引用纳入原影响图。

显式冻结至少 10 个不同场景，覆盖六类边界；关键场景三组，每组创建加载/未加载两个独立请求。模型和业务工具范围固定，私有参考答案不进入消费者或编制者上下文。配对输出齐备后申请独立评判，逐项理由和引用必须对应实际输出。程序检查失败不能由语义 pass 覆盖，首次失败不可覆盖；复用已消费场景不能通过新的保留场景门槛。

报告分别检查关键场景全部通过、一般场景首次通过率至少 90%、固定目标的对照改善、独立规则核验、输入新鲜度和真实调用记录，并展示调用归属、协议、传输来源及计量。即使离线门槛全部满足，也不能因此关闭真实模型验收。所有结果 expertConfirmation=false，正式发布仍禁用。

工作台当前草案新增规则核验和冻结评测入口，完成配对输出后可申请该组独立评分；历史单次试用继续保留。共享领域 skills_schema=2→3 增量增加投递关联表，旧修订不改写。升级前一致性备份保存在 `.artifacts/tacit-skill-evaluation-baseline-20261106/manifest.json`。

接口和边界见 [独立核验与行为评测](tacit-skill-evaluation.md)。本批不提交真实试点任务、不解除供应商等待、不发起付费模型请求；真实 Responses、集成电路业务核定和完整会话中断恢复仍待验收。


第三批验证：`pnpm check` 全量通过，72 个 Vitest 文件 / 1,358 项测试、126 项 Node 测试，共 **1,484 项**，类型检查及构建通过。评测报告补充原任务等待/失败投影后，相关专项再次验证。合成全矩阵覆盖 10 个场景、22 组配对、44 个消费者及独立评判，离线门槛可通过而真实验收仍被阻断。

137 个一致性备份文件已验证并恢复至 `.artifacts/tacit-skill-evaluation-baseline-restored-20261106`，未启动恢复目录服务。4322 共享宿主已升级至 skills_schema=3，状态、工作台、技能、试用和评测报告 GET 检查通过。试点仍为 136 份材料、137 条修订、0 个任务及原有 1 次 rejected 调用；核验、试用和评分记录均为空，无新模型调用。前后摘要及只读检查见 `.artifacts/tacit-skill-evaluation-before.json`、`.artifacts/tacit-skill-evaluation-after.json`、`.artifacts/tacit-skill-evaluation-smoke.json`。旧 4321 服务未改动。

## 第四批：Capability 编译、双输出与原生 Registry（2026-11-09）

已按固定顺序交付三个阶段：

- skills_schema 增量升级为 6；历史 request/candidate/package v1 以及早期 v2 继续可读，未知未来版本仍拒绝。
- 新增确定性的 Capability Bundle、稳定 `capability_id`、四类内容分流和业务任务覆盖审计；Bundle 是编译真相，不覆盖证据和知识修订。
- 新增独立 Skill 晋级门、能力唯一交付去向、single/pack 双输出和标准 change_set；pack 的独立 Skill 与 router 都由同一 Bundle 编译，包内仍只有文本资源。
- v2 包新增确定性 `BUILD_INFO.json`。正式发布生成带 `RELEASE_INFO.json` 的 release 派生物，不把候选的 draft 标注原样冒充已发布状态。
- 发布先进入状态目录下的隔离 `.staging`，校验精确清单、大小与摘要后原子移动到不可变 `versions/<release_id>`。数据库失败最多留下不可达版本目录，不能改变活动指针；发布前会检查当前活动版本没有本地修改，并拒绝旧/同候选修订回滚。
- `skill_registry_entry` 保存候选、Bundle、评测套件、人工批准签名和文件清单。启动恢复及发布后刷新都使用宿主 `ctx.skills.register`，没有新增目录服务、WebServer、认证、Session、模型循环或任务队列。
- 工作台只在当前候选同时达到结构门禁、独立规则核验、完整真实模型行为评测及未过期要求时显示发布表单；API 与表单均要求 `approver`。发布命令再次服务端校验，并要求明确业务批准理由。

隔离测试覆盖确定性 BUILD_INFO、single/pack、staging 校验、活动版本恢复、宿主 list/get、本地篡改失败关闭和回滚拒绝。测试中的评测数据仍是合成/注入数据，不满足正式发布所要求的真实模型记录和真实业务批准；未向真实 GUI/Profile、4322 试点或任何共享状态写入合成发布记录。
