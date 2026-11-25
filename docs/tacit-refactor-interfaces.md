# DeepTacit 共享执行接口

## 技能草案接口（2026-11-06）

- `POST /tacit/api/skills/request`：显式人类命令，要求同源及 `X-Tacit-Request: 1`。字段为 key、caseId、name（deeptacit- 命名空间）、expectedRevision（该技能请求版本）、objective、knowledgeRevisionIds、可选 sourceIds、actor。返回不可变 skill_request 修订；领域事件和原 source_ingest Effect 同事务入队。
- `GET /tacit/api/skills?case=...`：知识选择、当前请求、历史/当前草案及需要复核标记。`releaseAvailable=false`，无副作用。
- `GET /tacit/api/skills/draft.tar.gz?case=...&candidate=...`：按确切候选核对包摘要后下载；历史草案保留，文件名明确 draft，所有包未经正式发布。
- `POST /tacit/skills/request`：工作台表单适配，使用现有同源及 CSRF 令牌检查；更新表单自动携带请求修订。
- `skill_author`：同一执行层的新角色，调用原 tacit_route/Engine 派发；TaskBinding 增加服务端 `skillRequestRevisionId`。授权操作为 `author_skill`，不允许调查提案、核验或发布操作。
- `tacit_skill_context`：读取服务端绑定的目标、选定知识、原件修订映射及候选 expectedRevision。`tacit_skill_propose(key, expectedRevision, spec)`：检查确切范围、引用、读取记录和依赖，再确定性编译并事务提交 Spec/候选。编制者无法指定其他案件、Session、预算或专家确认。
- 所有草案为 advisory/draft/expertConfirmation=false。S05 已接入原生隔离消费者及版本绑定，S06 已实现独立规则核验和冻结行为评测工程链路；真实装载使用、评测及业务验收尚未完成，不能通过旧 tacit_publish 发布技能。

- `POST /tacit/api/skills/trial`：显式人类命令，字段为 key、caseId、candidateRevisionId、expectedDigest（候选修订摘要）、mode（loaded/baseline）、input、actor。同源与 `X-Tacit-Request: 1` 检查不变；同事务创建子授权、skill_trial_request、skill.trial_requested 和原 Effect。
- `GET /tacit/api/skills/trials?case=...`：只读返回试用请求、结果、原任务投影及原生装载/资源/模型投递轨迹。结果固定 unassessed，不能设置专家确认或发布。
- `POST /tacit/skills/trial`：同源及 CSRF 工作台表单；每次独立试用都需明确请求，不自动成对执行或重试。
- `skill_consumer`：授权为 read/consume_skill，TaskBinding 固定 skillTrialRequestRevisionId；原 Sessions 的 decorateSession 端口安装原生技能插件。只暴露专用场景、限定包资源、试用提交与进度工具，loaded 模式额外提供 Harness 原生 skill；baseline 无技能目录/装载工具。

- `POST /tacit/api/skills/check`：人类请求确切候选的独立逐规则核验；skill_checker 通过原 Engine 派发，授权 read/check_skill。
- `POST /tacit/api/skills/evaluation`：冻结 10—30 个场景及私有标准、消费模型，并同事务创建加载/未加载试用请求；关键场景三组。请求、修订、授权及原 Effect 原子，不新建阶段控制器。
- `POST /tacit/api/skills/judgment`：匹配同一冻结场景/重复序号的两份输出，派发 read/judge_skill 的独立 skill_judge。
- `GET /tacit/api/skills/evaluations?case=...`：只读首次评测矩阵、关键/一般场景门槛、对照改善、调用归属和真实模型来源，不公开私有参考答案。正式发布仍禁用。
- TaskBinding 增加 skillReviewRequestRevisionId，原提供商观察器记录核验上下文及证据页的确切出站投递；skills_schema=3 增量增加 tacit_skill_review_delivery。

完整场景、评分及门禁契约见 [独立核验与评测说明](tacit-skill-evaluation.md)。隔离、投递与恢复契约见 [消费者接口说明](tacit-skill-consumption.md)。完整边界及未完成工作见 [技能实施记录](tacit-skill-implementation-status.md)。

## 所有权

`RuntimeBindings` 只提供组合端口：部署、策略、工具、提示词、工作目录与启动前绑定。原 Runtime、Engine、Effects、Passes、Sessions、AgentDelivery、DshExecutor 保持生命周期所有权。`src/index.ts` 固定装配 TacitBindings，无产品 Profile 选择。

Harness `0.2.1-alpha.2` 负责 Agent 循环、工具执行、Session 和持久化。领域模型适配器是 `LlmAdapter`，不创建 Agent 或循环。Responses 原始推理/函数回放元数据进入持久化 `replayState`；原生图片来自 Harness 附件存储。

## 契约与事务

| 契约 | 实现 | 关键约束 |
|---|---|---|
| InvestigationMandate | domain/contracts.ts | 案件、目标、材料范围、操作、预算、授权人；不完整业务信息不拒绝显式调查 |
| TacitDomainEvent | contracts.ts、repository.ts | 不可变 ID、对象修订、因果引用、来源和简短摘要；载荷经对象修订读取 |
| source_ingest | app/effects.ts、domain/source.ts | 同事务入原 Effect 表；重放通过 Engine Trigger ID 去重 |
| TaskBinding | repository.ts、bindings.ts | 关联真实 Ticket、Assignment、Session；无自己的任务状态 |
| DomainToolContext | repository.ts | 服务端注入当前身份、授权、事项、材料子集、输入快照及幂等键 |
| RunProjection | repository.ts | 只读审计投影；可含同一 Ticket 的多次 Assignment，无重试/租约/推进 |

`write` 在共享连接执行 CAS、请求幂等、不可变修订、领域事件和 Effect。相同领域值不生成新修订/事件。旧快照提案拒绝覆盖当前知识；新分配需重新核读。工具的逻辑命令收据避免恢复时重复提交。

## 工具

主 Session：`tacit_event`、`tacit_impact`、`tacit_route`、`tacit_publish`。主 Agent 根据事件与实际材料选择事项、材料子集和调查/核验角色。任务复用受相同案件和授权约束。`tacit_impact` 根据已授权事件分页读取受影响的当前对象和确切修订路径；默认 20、最多 50 个对象，每对象最多展示 10 条原因，完整记录通过案件 impact API 查询。

执行 Session：`tacit_materials`、`tacit_coverage`、`tacit_search`、`tacit_read`、`tacit_link`、`tacit_image`、`tacit_observation`、`tacit_propose`、`tacit_candidate`、`tacit_verify`、`tacit_report`。

主 Session 也提供 `tacit_coverage`，通过已存事件限定案件及授权材料；执行 Session 自动注入当前任务材料子树和本 Session 身份。参数 `kind` 为 `gaps`（默认）、`materials` 或 `links`，默认 20、最多 50 条，`offset` 分页。返回确定性摘要、统计、总数、下一页位置和条目。读取覆盖不是语义核验，也不改变发布验收门槛。

引用必须匹配实际源版本、原文位置和读取收据；长区域需逐页读取。核验者不能继承调查者的读取记录，图片观察还须独立读原图。`supported` 要覆盖所有可发布事项/知识/成果/回答，发布检查最新修订、输入时效和反证。专家确认只经认证的人类 HTTP 命令，不是 Agent 工具。人工身份为本地自报身份，不是组织身份认证。

调查输出分别写入 matter/knowledge/artifact/question 修订，并以 candidate 聚合保留组件、证据和读取关联。核验、发布、审阅单独记录。`ready` 要求提交过相应领域结果，但不等于发布或专家确认。

工具不暴露 Shell、Git、任意文件写入或下级协调 Agent。链接必须已出现在授权材料中，沿用出站检查及访问记录；读取失败不伪记成功。重复读取复用快照，显式刷新保留旧访问并继续累计链接预算。

## HTTP

全部 API 位于 Harness 认证宿主。POST 还要求本机 Host、同 Origin、`x-tacit-request: 1` 和 JSON。页面表单使用独立 CSRF 令牌。只读恢复模式拒绝所有领域 POST 和模型调用；GET 历史仍可用。

| 方法与路径（`/tacit/api` 下） | 用途 |
|---|---|
| GET /status | 共享运行时、健康、配置、历史库与只读状态 |
| GET /cases?case=ID | 修订、任务投影、调用审计、预算摘要、反证 |
| GET /cases?case=ID&digest=HASH | 固定业务修订摘要导出；摘要不涵盖持续变化的调用/任务状态 |
| GET /material?case=ID&revision=ID | 校验哈希后下载固定原件，不暴露任意文件路径 |
| POST /investigate | 显式调查目标、批准目录、预期案件修订、稳定 key |
| POST /materials | 在批准目录内更新材料；重复内容不产生调查事件 |
| POST /refresh-link | 人工指定旧链接重新读取；记录原因、原访问和新材料事件 |
| POST /review | 人工确认/驳回/补证/调范围，绑定候选 digest |
| GET /questions?case=ID | 当前候选关联的必要追问、人工回答修订和问题变化状态 |
| GET /impact?case=ID | 当前对象的复核状态、精确修订依赖边和变更原因路径；只读、不启动调查 |
| GET /coverage?case=ID | 当前固定材料、链接快照及读取缺口；区分原图附件打开与真实模型送入，不触发外部读取 |
| GET /outcomes?case=ID | 当前候选的逐项核验、确切发布及人工审阅状态；只读，不以任务完成代替确认 |
| POST /answer | 人工回答或更正，校验案件、问题摘要及回答版本；固定材料并触发相关事项复核 |
| POST /task | 管理员操作原 Engine：stop 终止；retry 重试失败或阻断任务；resume 显式恢复人工停止的同一任务并重新校验授权；continue 向开放任务投递补充事实，不扩大授权。不创建新控制器 |
| POST /budget | CAS 调整预算；key、actor、reason、expectedDigest；不自动重启 |
| POST /retry-unknown | 授权另一次可能收费尝试，保留原未知计费 |
| POST /recheck-provider | 配置代次、人工原因；解除账户等待，不自动重发 |
| POST /revoke | 撤销授权并停止相应共享任务 |
| GET /call?id=ID | 安全调用归属与失败记录 |
| GET /history | 旧库、案件、成果、来源、Run、审阅只读视图 |

### 人工回答与定向复核

`POST /answer` 的 JSON 字段为 `key`、`caseId`、`questionRevisionId`、`expectedDigest`（问题修订 digest）、`expectedRevision`（案件版本）、`expectedAnswerRevision`（首次为 0）、`actor`、`text`（最多 8000 字符）。工作台“需要你补充的信息”提供相同命令的同源表单入口 `/tacit/questions/answer`。身份仍为本地自报身份。

一次事务写入 `answer` 不可变修订、固定 `material`、更新后的案件及授权、`material.changed` 事件和原 `source_ingest` Effect。回答保留问题版本、关联候选、事项、材料与前一回答修订；原文按内容摘要保存在 blobs，模型可见正文沿用凭据遮蔽，链接沿用既有发现与出站检查。事务失败可留下无引用的内容摘要文件，但不会留下半条回答、授权或事件；此类文件不能通过材料 API 访问。

相同 key 的相同请求返回原收据；不同内容复用 key 被拒绝。相同问题版本、回答人和正文在新 key 下也不产生新事件。回答更正保留旧原件及修订，并将旧材料标为历史；仅问题的输入快照变化不会要求再次回答相同问题。问题被最新候选移除后仍可从案件修订导出查阅，不再显示在当前追问列表。

事件仅保存回答引用，不携带回答正文。`tacit_event.followUp` 提供原问题、关联候选和服务器限定的事项及材料子集；`tacit_route` 复用 Engine 派发调查者，不能扩大事项或材料，也不能直接派发核验者。相同事项的多份回答共同进入后续调查范围。新回答使相关历史候选及发布进入待复核；未包含相关最新回答的旧调查不能提交新候选，无关事项不受影响。重新提交的候选仍须经独立 Session 核读原件和逐项核验才能发布。

回答不是专家确认，也不是材料中所写操作的新授权。Agent 工具不提供人工回答命令；已撤销的案件授权不能由回答重新激活。该功能不解除提供商等待、不扩大预算，也不增加调度、租约或独立执行状态。

### 修订依赖与复核状态

`domain/impact.ts` 从不可变修订按保存顺序推导依赖，不新建任务表或第二套执行状态。引用固定到成果创建时的材料修订，派生材料追溯其当时的父材料；候选关联确切组件，草案和问题通过 `findingKeys` 关联同一候选知识，`supports/relatedKey` 在同一案件、事项和完整业务范围内关联此前知识。核验、发布和审阅保留确切候选依赖，核验也追溯自身引用原件。

文件更新、远程链接新快照、同范围知识反证和人工回答都沿该图写入原 `tacit_invalidation`，保留变更原因、根修订和最短依赖路径；调用位于原领域事务内，无变化不产生额外事件。历史数据库仅含上游失效记录时，查询、发布、专家确认和发布验收仍会推导下游影响，查询不补写旧记录。原件已被替代、候选已有新修订时也会只读识别旧结果依赖。

反证或更正不被视为对被挑战结论的支持依赖。引用在生成时已被替代的原件作为历史反证、或已回答问题的历史背景时，保留溯源边但不传播失效；当时仍为当前原件的反证引用，后续变更仍会触发复核。对当前结论的普通支持引用始终传播影响，不能用“历史背景”绕过。视觉观察绑定确切图像材料修订；同像素、同观察在业务上下文更新后可产生新观察修订，未变化的重复观察不新增修订。

`no_known_change` 只表示未发现已记录的依赖变更，不表示模型核验或专家确认。`needs_revalidation` 不修改历史正文、核验记录或专家确认记录；要恢复当前可发布结果，需要新的、依赖有效的候选与独立核验。工作台显示受影响对象；成果 JSON/Markdown 导出含当前复核状态和路径，状态变化会改变导出摘要，旧摘要链接要求刷新。

覆盖范围为已记录的引用、派生材料关系及显式知识关系；尚未被调查 Agent 提炼的隐含语义依赖，不能仅靠该程序图自动识别。

## 调查—核验交接与成果状态

`tacit_event.subject` 对 `candidate.submitted` 和 `verification.submitted` 返回确切候选修订、候选对象、原业务事项、原材料子集、是否仍为当前候选，以及 `outcome`。`outcome.publication` 给出领域发布校验结果、已有发布和发布对象的 `expectedRevision`；调用 `tacit_publish` 时仍校验当前授权及 CAS。旧事件可读用于追溯，已替代候选或核验事件只能忽略，不能重派。

`tacit_route` 从服务端保存的候选继承事项，不能将候选/核验存储编号当作新的业务事项。独立核验必须保留确切材料范围；定向补证默认继承原材料，可显式加入授权内的其他材料，但不能丢弃原范围。复用调查任务须事项和材料兼容，旧快照或改变范围需新的 Engine 任务。核验仍是执行层角色，不增加中间协调层。

`tacit_verify` 校验独立身份、原事项、原材料、相同快照及候选时效。`tacit_report.ready` 只能基于该事项的当前、未失效提交；过期源快照、已替代候选或失效依赖不能报告 ready，仍可报告 waiting/blocked。证据不足的核验可报告任务完成，但不因此成为 supported 或获得发布资格。无变化的失效提案不能通过语义去重返回旧候选伪装成新进展。

`domain/outcomes.ts` 从不可变修订及既有影响记录投影核验、发布、专家审阅三个独立维度。发布绑定确切核验修订，核验快照与候选快照必须一致；专家当前确认取最近一次人类审阅，保留历史确认，不接纳 Agent 写入的确认。新反证使当前状态待复核，不删除原发布或审阅。工作台的“成果核验与发布”和 outcomes API 共用此视图，不拥有执行状态或模型调用。

案件预算含调用数、输入/输出/总 token、累计模型耗时、链接数及深度。并发请求先在事务中预留。费用可配置 currency、inputPerMillion、outputPerMillion、maxEstimatedCost；未配置价格时不伪造费用为零。这里的费用是基于 token 的估算，不是提供商账单。

429 明确限流时遵守 Retry-After，并由 Harness 有界重试；额度、认证及原因未知的429阻止同配置代次继续请求。网络超时/中断保留未知计费，不能自动重复。重启将已派出但无持久化结果的请求恢复为 unknown。预留耗时是请求超时上限，已结算请求以实际耗时更新。

调用审计新增 request.transport（network/injected）、imageHashes（实际发送的原图二进制 SHA256）、toolResultCount，以及成功调用的 settledAt 和 result（返回内容摘要、responseId、工具名/callId）。只保留审计元数据，不保存认证凭据或另建会话历史；实际上下文仍由 Harness 持久化。缺少这些元数据的旧记录照常可查，不自动补造。network 表示宿主使用原生网络传输，不代表已认证该 URL 是提供商官方域名。

离线发布检查输出 `deeptacit.release-gate.v3`，包含选定 caseId、逐发布 lineages、材料/链接 coverage 与 requiredGapIds。它是只读计算，不拥有任务状态、推进或重试。`deeptacit.acceptance.v3` 清单将四类署名报告绑定到同一案件的当前发布修订和覆盖缺口，具体字段见运维手册。

## Harness 内嵌业务面板

客户端注册 `deeptacit` 主面板及侧栏入口，保留 `dsh-superagent` 运行管理面板。宿主不再注册 `/` 路由，根页面由 Harness SPA 提供。`/tacit` 跳转到 `/?tacit=...`；`/tacit/workbench`、其调查页和历史内容在同源 iframe 中复用现有页面，表单仍调用原领域命令。页面 CSP 保持 `script-src 'none'`，嵌入限制为 `frame-ancestors 'self'` 与 `X-Frame-Options: SAMEORIGIN`。

`platform-navigation.ts` 是服务端和浏览器共用的纯链接契约：只允许业务内容路径和明确查询字段，不允许任意 URL、API 页面或重复参数作为面板地址；不会复制登录 token。父面板使用同源 DOM 点击桥接 Session 链接，通过原 `openKnownSession` 与 Harness workspace 导航，不接受网页材料发送的消息指令。历史 URL 的解析仍使用旧库命名空间，不猜测冲突 ID。

## 离线语义评测

`domain/audit.ts` 在调用方只读事务中读取共享 Store；不初始化仓储或建表。`domain/evaluation.ts` 复用原 EvaluationBaseline 的纯断言契约，不实例化旧 Run 控制器。

- `deeptacit.business-suite.v1`：案件、evaluation_only 用途、基准断言和固定场景映射。必须覆盖多轮上下文、流程归属、图文/链接、更正、必要追问五类场景；每项断言对应唯一场景记录，锚点 ID 全局唯一。
- 原件锚点：文本使用 sourceHash、regionId、textDigest；图片使用原始二进制 sourceHash；链接使用父原件 sourceHash、locator、linkDigest。匹配位置不等于 Agent 已读取，读取与访问覆盖单独呈现。
- `deeptacit.business-packet.v1`：当前 Agent 发布及链路、固定原文、原件完整性、读取覆盖、失效记录，绑定 sourceDigest、stateDigest、suiteDigest。摘要排除生成时间，重复读取同一快照一致；原始 URL 不复制进访问摘要，原文使用安全文本投影。
- `deeptacit.business-review.v1`：案件与 packetDigest/suiteDigest、人工署名与时间、逐项 pending/pass/fail、语义理由、evidenceIds、outputRefs。通过必须核对全部固定证据并定位到当前发布的具体事项/知识/成果/问题。不存在总 passed 输入、跳过项或模型可写的专家确认。
- `deeptacit.business-assessment.v1`：由新读取的快照重新计算，状态为 blocked/failed/pending/passed。缺真实执行链路、缺基准核定、证据断裂或旧评判均阻断。

`pnpm tacit:evaluate` 仅离线 prepare/check；模型和 Agent 工具清单不暴露评测答案。发布清单 v3 必须附带 suite/review 文件摘要，门禁重新计算语义评测，并要求 business 验收人与语义评判人相同。保存的报告不能作为可绕过重算的权威状态。

### 有界交接与逐规则适用范围（2026-11-11）

`tacit_event` 默认返回 `deeptacit.event-handoff.v1` 摘要，包含确切修订元数据、候选事项/范围、核验计数、发布CAS以及读取入口。原事件内容使用 `view=revision`；`skill_suite` 私有答案仍禁止从此接口读取。大候选的 `tacit_candidate` 默认返回 `deeptacit.candidate-handoff.v1`，通过 `view=revision|workContext|checkTargets` 沿 `nextOffset` 读取；小候选保留完整返回兼容。`tacit_skill_context` 及两个独立评审 context 工具在内容较大时返回摘要，用 `view=payload` 分页。每页 `deeptacit.handoff-page.v1` 携带整个不可变载荷摘要、UTF-16 offset、total、nextOffset和精确JSON文本片段；单页有效JSON且不超过12000字符，不静默裁切对象。分页读取不登记原件阅读。

独立规则/行为评审的出站观察器对每页核对确切上下文摘要与文本范围，仅累计成功结算且未被脱敏替换的页面；完整覆盖才满足上下文送达门禁。原件读取与图像送达门禁继续单独检查。Responses 的函数声明使用 `strict:false` 保留optional/default语义，执行端仍 `schema.parse`，不以null、空来源列表或任意ID替代继承字段。

`SkillRule.sourceScopes?` 是兼容性可选的服务端绑定字段，保存 `knowledgeRevisionId` 与原 `ScopeSchema`。仅结构化且具有工作图谱依赖的知识允许共享流程下的动态包范围；所有非空共同字段必须与每条原范围一致，原始差异不得被抹平。来源范围写入规则参考和独立能力证据映射；未知须追问、冲突不适用。该字段不能使候选知识成为已核验或专家确认规则。
