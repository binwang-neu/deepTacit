# DeepTacit 工作上下文图谱试点：接口、操作与实施记录

记录日期：2026-11-11。业务范围：集成电路—生产，验收参验与记录汇合。

## 1. 当前结论

已实现图谱领域能力、独立核验、依赖更新、双能力编译、嵌入工作台、真实试用绑定及最终审阅门禁。工程回归和本地 Responses 协议验证通过。**业务试点尚未验收，两个真实业务 Skill 尚未发布。**

首次隔离真实请求由共享主 Agent 发出，经过 Harness 使用当时配置的 xAI Responses 服务；HTTP 429 曾阻断调查。返回的错误类别为 unknown，不能断言额度不足或可短期恢复。没有生成图谱候选、机器核验记录或业务 Skill；没有使用替身结果补填这些状态。

2026-11-11 后续已切换 trustedtunnel / gpt-6.1-sol / Responses / high，并通过合成材料的真实图片及视频采样帧调用；原隔离试点已恢复，原中断轮次已通过 132.252 秒的真实 Responses 重试完成并路由调查；后续执行受案件预算拦截，尚未完成真实业务核验。原图、关联链接和真实业务实例仍须逐项核读；专家审阅尚未发起。详见第 10 节。

## 2. 实际实施状态

| 工作包 | 已交付 | 未完成的业务关卡 |
|---|---|---|
| P01 材料与基线 | 11 份原始聊天文档、136 份材料、4657 个解析区域、125 张图片、52 条链接记录；原件摘要、解析覆盖和材料定位索引 | 原图尚未核验；链接访问 not_attempted；两个能力的真实实例各 0/3 已核验。52 是出现记录数，不表示独立 URL 数 |
| P02 契约与仓储 | 四种不可变领域对象、结构化 knowledge.rule、身份历史映射、共享事务、CAS、权限与幂等；增量升级、备份完整性与历史访问测试 | 不存在需要另行切换的图数据库；正式业务迁移和切换仍受发布门禁约束 |
| P03 轨迹重建 | 三种工作目标、主/执行 Agent 提示词、图谱查询和提案工具；真实材料已在隔离宿主导入 | 模型服务切换并取消总请求时限后，主 Agent 已完成原中断轮次的重试和路由，创建真实调查 Ticket/Assignment；执行者目前受案件预算拦截，尚无真实图谱候选 |
| P04 核验与更新 | 独立 Session 逐项核验节点、关系、身份和推断；材料→图谱→知识→Skill 依赖；人工异议传播；失效注册撤下 | 真实调查/核验 Session 及反证更新案例待完成 |
| P05 双 Skill 与工作台 | 同 Bundle 路由与双独立 Skill 编译契约、各自输入输出、图谱来源；轨迹/依据/工作命令/真实试用/最终审阅表单 | 尚无经过真实材料调查、编制与核验的双 Skill 包 |
| P06 行为评测与试用 | 24 个保留场景；每能力 12 个、六类边界；分能力评分及加载对照门禁；试用必须绑定具体轨迹 | 场景尚未真实执行；没有三个验收实例及三个需求实施事项的真实试用 |
| P07 审阅与发布 | 末端人类签署、六实例门禁、suite 绑定、原生 Registry 及失效保护、恢复工程测试 | 专家确认、真实行为验收、正式发布与生产切换未完成 |

`search_hint_not_fact` 材料索引中，需求演变线索 122 处、验收相关线索 283 处。这些仅是可复现的原文检索定位；同一片段可以命中两类。它们不证明轨迹类型、实例数量、同一身份或规则成立。

## 3. 运行与数据责任

执行链路保持：用户命令/材料变化 → 领域事务 → 领域事件及原 source_ingest Effect → superAgent Engine → DshExecutor/Sessions → Harness → 领域工具。

没有新增图谱任务队列、调度器、模型循环或生产模型调用旁路。图谱是原共享 SQLite 的 tacit_revision 中四种领域对象；TaskBinding、Ticket、Assignment、Session 保持原权威关系。

领域版本：domain=2，skills=6，work_graph_schema=1。构造仓储通过原迁移入口，在已有数据库升级前生成一致性备份；重复升级不新增数据，不为旧记录补造业务事实，拒绝未来图谱版本。

原件、修订、证据、审阅和历史访问保持原存储方式。只读查询是可重建投影，不推进任务。

## 4. 图谱契约

契约文件：`src/tacit/work-graph/contracts.ts`；存取与投影：`src/tacit/work-graph/repository.ts`。

| 契约 | 核心字段与约束 |
|---|---|
| deeptacit.work-trace.v1 | requirement_evolution 或 acceptance_instance；scope、identity、identityGaps、relatedTraceRevisionIds；可记录 merge/split 的确切旧修订和理由 |
| deeptacit.work-event.v1 | 确切 traceRevisionId；事件类型、参与人、businessTime、输入/输出、outcome；记录时间沿用 DomainRevision.at |
| deeptacit.work-decision.v1 | 确切轨迹及事件；当时问题、已知条件、选择、statedReason、结果和未决信息；未明示的理由保留 null |
| deeptacit.work-relation.v1 | 确切起止修订、限定关系类型、scope、citations、basis；possibly_same 必须是 inference，时间先后不构成因果 |
| deeptacit.work-rule.v1 | 继续放在 knowledge.rule；条件、必要输入、例外、建议、生效起止；knowledge.scope 和 workGraphRevisionIds 提供适用范围与来源 |
| deeptacit.work-graph-proposal.v1 | traces/events/decisions/relations；每项 expectedRevision，新增为 0；候选内早先 key 会由服务器解析为确切修订 |

材料明示、推断和未知分别记录为 material_explicit、inference、unknown。存在未知身份时必须记录身份缺口。同编号、同批次不自动合并；身份合并须引用不同旧对象，拆分和合并保留历史映射及影响记录。

候选必须满足当前任务实际读取记录、授权材料范围、确切引用和 CAS。跨案件引用及借助可读端点携带越权传递依赖均被拒绝。领域写入、候选事件及 source_ingest 原队列入队处于同一事务。

## 5. API 与工具

所有 HTTP 接口沿用 Harness browser admission。GET 需 viewer；一般命令需 operator；最终审阅需 approver。JSON 写入要求同源及 `x-tacit-request: 1`，表单要求原工作台 CSRF token。actor 和签名由服务端注入，不信任请求体中的身份声明。

| 接口 | 请求与行为 |
|---|---|
| GET /tacit/api/work-graph | 必需 case；可选 trace、object、asOf、source、relation、offset、limit；limit 最大 100 |
| POST /tacit/api/work-graph/tasks | key、caseId、expectedRevision、purpose、note；purpose 为 build_work_graph / acceptance_precheck / implementation_audit |
| POST /tacit/api/work-graph/skill-request | key、caseId、expectedRevision、knowledgeRevisionIds；固定 ic-acceptance.v1 试点、路由和双独立包 |
| POST /tacit/api/work-graph/pilot-review | 确切 Skill 候选及 digest、CAS、决定、理由、suite、参考答案审阅、六个实例与试用及人工计量；服务端签署 |
| POST /tacit/api/skills/trial | 复用原接口；可选 workTraceRevisionId，服务端冻结有权读取的当前轨迹子图，不能由客户端提交图谱事实 |

查询返回修订、确切证据版本/hash/locator、独立核验记录、当前 freshness、冲突、更正及身份缺口。asOf 表示**知识记录时间**，不表示推断出的业务有效期；历史时点不补造当时未知的信息。

`tacit_work_graph` 是授权范围内的只读工具。`tacit_propose` 在原候选中提交图谱与知识；`tacit_candidate` 返回待核验的确切修订及 checkTargets；`tacit_verify` 沿用逐项核验契约，必须在独立 Session 中核读引用原件。

当前失效图谱的 machineVerified=false，但保留 independentVerificationRecorded 以表示历史曾有核验；正式 expertConfirmation 只认带已认证本地操作员签署的系统审阅，不把聊天“确认”或自行署名当批准。

## 6. Skill 与业务验收门禁

双能力 ID 固定为 acceptance-precheck、implementation-audit。每个步骤必须显式声明自己的 inputKeys 和 outputKeys；独立包按实际规则和输出裁剪，不混入另一能力的输出。服务端从选定知识绑定结构化规则与确切工作上下文；模型不能自行伪造这些绑定。

验收前检查按实际选择的参验者、阶段、批次和轮次核对，条件不足须追问。需求实施核对区分业务要求、更正、修改自报、复测和待核定事项。两者均不执行审批、派单、入库等生产操作。

真实试用沿用独立消费者链路。选定 workTraceRevisionId 后，相关确切子图作为版本化 work-trial-context.v1 进入消费者上下文；图谱变更会使试用失效。冻结保留评测不得另行加载业务图谱，以免超出固定输入。

最终审阅必须包含每类三个不同轨迹，且每个轨迹具有单独、确切绑定的 loaded 试用；不能拿同一试用反复充数。试用模型调用必须是该案件、该消费者 Session 的已结算 network 调用。实际验收需要已核验的启动、参验者和记录事件，以及明确项目/阶段/批次/轮次；需求事项需要求、实施自报及后续复测/澄清/更正证据。还要记录正确性、遗漏/误报、耗时、人工修订量及专家解释。

发布继续要求结构检查、独立规则核验、真实模型成对行为评测与人类批准。业务审阅与发布必须引用同一冻结 suite。分能力门禁分别要求关键场景三次通过、一般场景至少 90%、加载效果优于 baseline，不能用总分遮掩单项失败。

依据失效、身份变更或人工异议沿原依赖传播；只读查询、重复导入和无变化提案不派新任务。原生 Skill Registry 在事务提交后撤下失效包，回滚不撤下；重启仍不装载失效版本。历史文件、审批及核验记录保留，不用旧包静默替代。

## 7. 启动、基线与演练

仅在隔离目录开发，不覆盖当前服务或未提交成果：

```sh
node --disable-warning=ExperimentalWarning scripts/tacit-host.ts \
  --state .artifacts/work-context-next/state --port 4324 --input-root 业务数据 --watchdog
```

状态目录用于插件数据，Harness profile、启动 overlay 和 supervisor.json 放在相邻的 `state.host/`，避免提前写入插件目录破坏所有权检查。CLI 将本地 .env 模型配置转换成非秘密插件配置及 Harness 环境凭据引用；不把 key 写入 overlay 或报告。不要把未认证 Bearer 请求当当前 Harness 的登录方式；脚本通过启动 token 引导 cookie admission。

```sh
node --experimental-transform-types --disable-warning=ExperimentalWarning \
  scripts/tacit-work-graph-baseline.ts 业务数据/聊天记录 .artifacts/work-context-next/baseline
```

基线命令只做本地解析与快照，不调用模型、访问链接或启动任务。输出目录非空时拒绝覆盖，需使用新目录。解析结果与原图核读、真实实例核验分别统计。

```sh
TACIT_SMOKE_WORK_GRAPH=1 TACIT_SMOKE_PUBLISH=1 TACIT_SMOKE_INTERRUPT=1 \
TACIT_SMOKE_IMAGE=1 TACIT_SMOKE_WATCHDOG=1 \
node --disable-warning=ExperimentalWarning scripts/tacit-harness-smoke.ts
```

该演练使用真实固定版本 Harness 与本地 Responses fixture；不读真实业务材料、不调用外部模型。包含图谱、独立核验、固定原件、发布谱系、图片/工具历史恢复、人工停止和看门狗。其发布门禁应拒绝把这些 fixture 记录算成真实验收。

## 8. 验证记录与后续步骤

2026-11-11 工程验证：类型检查与构建通过；最终 Vitest 84 个文件、1669 项通过；Node 126 项通过，无跳过。图谱/工作台/技能/文档专项另行回归。合成的成功审阅门禁测试不构成真实验收记录。

隔离 Harness 的图谱、本地 Responses、独立核验、中断及原图恢复、人工停止、外部看门狗恢复与工作台表单验证通过。迁移测试验证旧数据不变、重复升级、备份完整性、恢复读取及未来版本拒绝。另对已停止的隔离真实试点进行了备份恢复演练：1 个共享数据库、11 份原件及 136 个内容文件，共 148 项摘要与数据库表对账通过；仅恢复到新目录，未启动写服务。

可复核的本地工程与试点证据位于：

- `.artifacts/work-graph-pilot-baseline/manifest.json`、materials.json 和 blobs/：固定材料清单与原件。
- `.artifacts/work-context-pilot-20261111/trace-material-index.json`：仅定位线索的两类材料索引。
- `.artifacts/tacit-refactor-validation/work-graph-harness-smoke.json`：隔离 Harness 协议及恢复结果。
- `.artifacts/work-graph-vitest-final.log`、`.artifacts/work-graph-node-tests.log`：全量离线回归。
- `.artifacts/work-context-pilot-20261111/submission.json`、real-attempt.json、operator-stop.json：真实请求、429 与最终人工停止观察。
- `.artifacts/work-context-pilot-20261111/state/` 和相邻 state.host/：隔离领域库、Harness Session 与宿主审计；保留供恢复调查，不混入当前试点。
- `.artifacts/work-context-pilot-20261111/recovery-rehearsal.json` 和 baseline-immutability.json：停止后恢复对账及拒绝覆盖已冻结清单的验证。
- `evals/work-context/ic-acceptance-holdout.v1.json`：24 个保留场景；reserved_not_run、engineering_provisional，不注入调查/编制/消费者上下文。

后续顺序：

1. 解决当前提供商 429，确认可用的文本和图片能力；额度或限流恢复后显式续接原 Engine 任务，不重复导入或绕过预算。
2. 用调查/独立核验 Session 核读聊天、原图、附件和关联链接，形成候选及覆盖/缺口报告。对不可访问原件记录原因和结论影响。
3. 核定是否存在三次实际验收及三个完整需求实施事项；不足则保持对应业务门槛未完成，不用讨论或合成场景替代。
4. 编制双 Skill，执行独立规则核验、24 场景真实模型加载/未加载成对评测，以及六个真实业务试用。
5. 专家仅在末端审阅；异议形成新记录并复核受影响产物，不覆盖旧失败或旧参考答案。
6. 全部门禁通过后再执行正式备份、停写、迁移对账与切换；出现问题时停止执行并保留新增数据，降级只读，不用旧快照覆盖新知识。

当前未执行正式切换，也未将任何未经真实试用和人工批准的业务 Skill 装载为有效发布版本。

## 9. 续接诊断与等待状态修复（2026-11-11）

在原隔离目录续接了同一主 Session 和领域事件，没有重复导入。第二次真实 xAI Responses 请求仍为 HTTP 429、unknown 类别；账本中两次调用均为 rejected。未生成真实图谱、独立核验或业务 Skill，未解除新产生的供应商等待继续探测。

新增版本化 `deeptacit.provider-readiness.v1` 只读投影。`GET /tacit/api/status` 同时返回运行时健康与 `providerReadiness`；供应商等待单独显示为 health.provider 错误，不把 Sessions 的“无预算重试”解释成模型现在可用。管理页模型信息和工作台进度使用同一投影。工作台轮询摘要包含等待状态，解除等待或到期后能提示状态变化。

诊断复用请求适配器的配置代次身份与原 BudgetLedger，不新建状态表、队列、调度器或模型调用入口。凭据、端点或模型变化后，不将旧配置等待误套到新配置；没有等待记录只表示 unchecked，不声明恢复成功。查询不访问供应商、不释放等待、不恢复 Session，也不扩大图片能力。任意错误文本、凭据与配置摘要不通过此接口输出。

隔离宿主 4324 的认证 GET 验证：工作台明确显示“模型服务等待处理”；管理信息与 API 均为 QUOTA_UNKNOWN。136 份材料中有 125 张图片，正文实际读取与原图成功投递均为 0；52 条链接出现记录包含 29 个不同 URL，成功核读为 0。此统计来自原覆盖投影，不能当成业务事实或“链接不可访问”的结论。报告位于 `.artifacts/work-context-pilot-20261111/continuation-01/readiness-and-gaps.md`，详细读取观察位于同目录 `readiness-observation.json`。

真实执行的阻碍仍为供应商等待、未声明图片能力及未核验的真实实例。下一步需解决模型配置/服务状态后沿原任务链路核读、核验和评测；正式发布及切换门禁保持不变。

本轮验证：类型检查与构建通过；85 个 Vitest 文件、1,678 项通过；Node 126 项通过，无跳过。新增覆盖未知 429 持久等待、配置代次隔离、限流到期、只读认证接口、轮询摘要及状态优先级。已部署到原隔离宿主并验证重启后调用总数仍为 2，没有新增外部请求。全量日志：`.artifacts/work-graph-readiness-vitest-final.log`、`.artifacts/work-graph-readiness-node-tests.log`、`.artifacts/work-graph-readiness-build.log`。


## 10. trustedtunnel 服务修复及原试点续接（2026-11-11）

按最新用户要求，活动配置为 `trustedtunnel`、`gpt-6.1-sol`、`https://api.trustedtunnel.app/v1`、Responses、`high`，启用图片及视频采样帧。已撤掉显式 500,000 token 上下文与 128,000 token 模型输出容量配置；宿主 overlay、管理投影和当前模型元数据均不声明这两个容量。原运行时的单次请求默认值与案件预算独立保留，没有改成不计量或无限预算。

本次先在单独状态目录使用合成说明、红蓝测试图及一秒绿色视频验证，未将其写入真实案件。另一份本机凭据对该地址返回 401 `invalid_api_key`；项目原 `.env` 的服务凭据能够成功执行指定模型的 Responses。错误调用及其归属保留，没有用成功记录覆盖错误。只读模型列表无法确认模型容量，实际请求才作为连通证据。

合成试用产生 7 次成功结算的真实 Responses，涵盖主 Agent 的事件读取与路由、执行 Agent 的原文/图片读取及工具续传。一次成功调用实际携带两张图：测试原图及视频 0.500 秒采样帧；模型分别记录了红蓝左右分区和整幅绿色的候选观察。视频原件、帧摘要、父来源与时间戳保留，未采样画面及音轨仍是缺口。该测试达到预设调用预算后停止，没有继续加预算完成候选/独立核验，因此它证明服务与输入链路可用，不构成两个业务 Skill 的验收。

原隔离试点 4324 更新前已停止宿主并生成一致性备份，137 项内容及数据库完整性验证通过。启动继续使用原 state 与 Harness profile，136 份真实材料和两次历史 429 调用保留；未重复导入。通过原 Engine 显式重排原事件，已有成功归属于原案件与主 Session 的 trustedtunnel 调用，调查继续推进。只有 managed `tacit` 路由会在配置变更后记录下一请求的模型选择；历史请求、工具结果及其他人工 provider 选择不改写，宿主全局模型不被修改。

工程验证：类型检查、构建、86 个 Vitest 文件/1,686 项与 Node 127 项通过。真实协议与输入证据见 `.artifacts/trustedtunnel-repair-20261111/real-smoke.json`；原试点配置及续接见同目录 `original-configuration.json`；一致性备份在 `original-backup/`。这些报告不包含 API Key。

本轮完成模型服务修复与输入链路验证；图谱、两个业务 Skill、真实保留场景评测及末端专家审阅仍须沿原业务验收门禁完成。


## 11. 取消总请求时限与保留未知调用后的续接（2026-11-11）

用户要求取消 120 秒限制并完成原第二轮流式请求。原请求已经在 120006 ms 被适配器中止，HTTP 200 和增量工具参数不足以证明完成；其 unknown 状态、预留用量和诊断保持不变，无法恢复已经关闭的网络流。通过已认证的原操作员命令明确授权另一计费尝试，不伪记原调用结算，也不将部分流作为工具指令执行。

`modelTimeoutSeconds` 现在默认 0，表示不设置适配器总请求计时器；可选 15–300 秒有限时配置继续可用。0 不传给 `AbortSignal.timeout(0)`，人工取消、Session 取消、字节边界和案件预算继续生效。已准备的调用保持配置快照，新配置不追溯修改历史请求。原 Engine 的独立评估 `eval.timeoutSeconds` 同时支持 0；本案件宿主已设为 0，避免长流进行时评估过期重派。未另建调度器或模型循环。

更新前暂停并停止原宿主，生成 `no-deadline-backup/` 一致性备份，之后使用原 state、profile 和 Session 重启。原案件原有 120000 总 token 预算中仍保留未知调用的 69692 输入与 8192 输出预留，再次发送上下文会超预算。因此通过原预算 CAS 命令有限增加输入/总量到 240000，保留 12 次调用、120000 输出及 600000 ms 案件计量边界；这不是模型容量配置，也没有改为无限预算。授权与调整均留有审计。

真实续接通过 Harness 原生 `session/prompt` 接受为同一主 Session 的后续消息，调查目标及原事件不变，没有重复导入。2026-11-11 15:18:59（北京时间）新的网络请求已 dispatched；最终结果见同目录后续结算记录，未结算前不得声称第二轮完成。

工程验证覆盖默认/显式零配置、原有限时校验、150 秒 SSE 完成及实际耗时结算、人工取消保留 unknown、禁用评估超时不重复路由、原生配置表单保存。证据位于 `.artifacts/trustedtunnel-repair-20261111/no-deadline-*`；日志包含宿主登录入口，仅本地保留，不公开令牌。


15:21:11（北京时间）重试调用 `call-3d735ff7-4c53-469d-bbbe-cdaf653d051f` 成功结算，耗时 **132252 ms**，提供商报告输入 29096、输出 6269 tokens，Responses ID 为 `resp_09b2c3e28bb1dcc2016af416e82ec087d09c6b23ab5279a8e8`。完整终态经原解析器校验后，Harness 执行 `tacit_route`，创建 Ticket `5d42593568e6d9cd3b86dfbd14ae287f`、Assignment `6bbaf8ce5e311c8c51ff1d94434b0045`。这是原被中断轮次的新计费重试完成，不是原网络连接恢复。

随后主会话另一次请求成功结算；执行者及后续主会话请求受到案件保守预算预留拦截，未实际发出这些新请求。没有继续扩大预算，没有生成图谱候选，也没有把任务创建当作业务调查完成。后续需在原预算审计机制下处理材料调查所需容量或缩小单次上下文；本轮限定的超时修复与中断轮次重试已完成。最终证据见 `no-deadline-completed.json`；86 个 Vitest 文件/1692 项、Node 127 项通过，类型检查与构建通过。

## 12. 取消本案经济预算拦截并形成真实图谱候选（2026-11-11）

用户明确要求“取消预算拦截，完成调查任务，产生图谱候选”。通过原认证预算 CAS API，将 `ic-work-context-pilot-20261111` 改为 `mode=meter-only`；调用次数、输入/输出/总 tokens、耗时与费用不再触发经济准入拦截，继续计量并保留历史未知结果。链接容量调整为52条出现记录、深度仍为1，没有放宽案件材料授权或出站地址检查。其他案件未随之改为仅计量。

通过原任务 retry 和 Harness 原生 Session 续接，没有重复导入、另建模型循环或直接写业务表。调查 Ticket `5d42593568e6d9cd3b86dfbd14ae287f` 的新 Assignment `2eae1b0d22a58a6ebb049140b4624c9a` 在北京时间15:49:50由调查者提交 `tacit_report ready`，原 Engine 将 Ticket 标记为 completed。旧预算失败 Assignment 继续保留。

实际模型通过 `tacit_propose` 成功落库两份候选：

| 候选对象 | 确切候选修订 | 内容 |
|---|---|---|
| `ic-a2-package01-requirement-evolution` | `rev-986f9297725c39dcf35f8584dab22f9d1c21827f8c7327bc3987b003749adb35` | 需求提出、实施自报及后续报告汇合检查请求 |
| `ic-a2-package02-roles-and-ui-fragment` | `rev-f6f16dc234dd301acd1cbadf4e1a9c9d027bd3169ea7cd5298c52e3de10c5f08` | 阶段参验规则、同段同批报告汇合、版本适用边界及起草界面片段 |

合计2条轨迹、6个事件、3个事项、4条候选知识（其中3条含结构化规则）、2份草案和5个追问。第一条为需求演变；第二条为ZKC1075S/26001/JY261560起草界面片段，保留项目、轮次及运行SOP版本缺口，不计为完整验收闭环。不把N2当验收轮次，不把上线自报视为业务复测通过。未产生决策或显式关系对象，不能据对象数量宣称完整恢复业务经过。

只读共享库与认证图谱API交叉检查：8个图谱对象均能解析到确切材料修订；35处引用（33条不同原文片段）匹配固定区域及调查Session读取凭据。累计68条读取凭据、25个不同来源、12条原图读取凭据；覆盖投影记录11张不同原图成功送达。机械引用核对不替代语义独立核验。候选提交时仍有144个来源、52条链接出现记录、链接正文已读0及185项材料覆盖缺口；没有整份文档全文读取完成。

两次实际链接访问均未取得可用正文，失败快照留存。飞书域名本机DNS解析为198.18.*非公网地址，出站检查拒绝访问；金山文档保留访问失败状态，不据此推断链接内容或权限。其余链接尚未访问，不能统称不可访问。报告样例和PDF缺正文；真实分批、返工轮次及跨阶段同编号缺完整原件链，实际验收实例数量门槛保持未完成。

主Agent已读取候选事件，但尚未成功派发独立核验：事件返回过大被截断，并报告提供商可见工具定义将服务端可选的继承字段作为必填。后续需修复交接契约；不能把调查完成等同于核验完成。当前图谱8项均为 `machineVerified=false`、`expertConfirmation=false`，未生成已发布业务Skill。

本轮同时修正出站脱敏误伤版本化 `deeptacit.*.v1` 协议标识的问题，保留凭据检查及实际密钥拒绝。Node专项19项、Vitest供应商/图谱/预算68项、类型检查和构建通过。该代码已构建，活动宿主未为此重启；本次候选依靠原工具校验反馈修正后提交成功。下次受控宿主重启后才应用该代码修正。

完整候选、图谱修订、读取与引用核对、调用归属、预算审计和任务结束状态在 `.artifacts/work-context-pilot-20261111/investigation-meter-only/`，入口报告为 `report.md`，结构化导出为 `result.json`，认证API投影为 `work-graph-view.json`。本轮截至结束共有45次已结算调用、2次历史拒绝及1次保留的历史unknown，无在途调用。调查Session在ready结束授权后另有 `No active authorized task for this tool` 的turn终止记录，未撤销已提交候选或原Engine的completed结果，后续应避免任务结束后继续调用领域工具。

## 13. 关系画布与证据侧栏（2026-11-11）

工作台“工作上下文”默认提供 SVG 关系画布，保留可切换的记录列表。节点涵盖轨迹、事件、决策、关系记录、规则知识及材料。业务关系实线仅来自确切 `work_relation` 修订；归属、依赖、引用、反证引用及原件派生映射用虚线区分。布局、同编号和时间远近不创造关系，不将候选或视觉识读结果显示为已核验事实。

点击节点或连线，在侧栏查看内容、起止对象、适用范围、未知与推断、确切修订、生成身份、独立核验和人工确认状态，并核读固定版本原文及原图。材料版本按保存的修订或记录时依赖解析，不以最新材料替换旧引用；缺少端点或原文时显示缺口。历史时点不带入后续知识。支持缩放、适合宽度、背景拖动、搜索高亮、关联聚焦、展开和 Escape 收起；选择、缩放及双视图参数通过宿主链接保留，刷新后可继续核读。

沿用现有 Harness 父面板增强交互，材料 iframe 仍禁用脚本。画布为可重建只读投影，没有新调度器、图数据库、领域写入或模型调用；人工浏览不登记为 Agent 阅读凭据。原图谱分页保留，每页30条图谱记录，并补充相关知识和证据子图；单页画布最多160个节点，截取与缺失均有提示。

本案实际显示25个节点（2轨迹、6事件、4知识及13个证据/派生材料修订）、36条保存的归属/依赖/引用/来源连线；尚无显式业务关系记录，不补造实线。所有业务候选保持待独立核验及人工未确认。浏览器验证节点与连线选择、原图加载、列表切换、搜索、缩放、展开及刷新保留选择；浏览前后仍为45次已结算调用、2次拒绝、1次unknown、68条读取凭据和2次链接访问。

验证：Vitest 87文件/1697项及Node原业务128项通过；修复服务端画布参数白名单后，HTTP与画布26项再次通过，类型检查及构建通过。新测试覆盖确切归属、反证、历史原件、更正后的复核提示、跨案件缺失端点、HTML转义、只读交互与宿主/HTTP刷新链接。备份与验证日志位于 `.artifacts/work-context-pilot-20261111/canvas-validation/`；重启使用原共享状态目录，先停止supervisor，保留调查候选和历史调用。

## 14. 核验交接、双 Skill 准备与更新恢复验证（2026-11-11）

本轮按五项任务推进。Responses 函数声明显式 `strict:false`，避免供应商把服务端可选的继承字段规范化为必填；服务端 Zod 校验、原事项/来源继承和独立 Session 约束不变。`tacit_event` 返回版本化有界摘要，确切修订通过 `view=revision` 分页读取；大候选通过 `tacit_candidate` 的 revision/workContext/checkTargets 三个视图完整读取。编制与规则核验/行为评判的大上下文也支持有摘要的精确分页；独立核验上下文必须所有页面实际送达成功模型请求，缺页、被脱敏替换或 unknown 调用不满足门禁。候选和上下文读取不计作原件证据。历史主会话中被截断的大事件仅在请求投影中替换为重新读取入口，不改持久历史。

同一个 Skill 包可容纳同一流程中不同版本、阶段和节点的结构化、图谱溯源规则。包范围是共同路由字段，原始每条知识范围以服务端绑定 `sourceScopes` 保存在规则与证据映射中；不能合并成通用授权、改流程、捏造版本或把未知当匹配。旧的非结构化知识仍保持原完全相同范围要求。冻结评测的调用下限预检遵守经审计的 `meter-only`，不撤销计量、未知费用或其他发布门禁。

原主 Session 成功派发两个独立核验 Ticket。第一包 `rev-986f9297725c39dcf35f8584dab22f9d1c21827f8c7327bc3987b003749adb35` 已由 `worker-7d29d3e41a92313849cda0bccf2a3fc3` 提交核验修订 `rev-b59fdec255d9f028690ee43c34c65387c7b334cd4af3d3996f473c8df7e190ed`，7/7 逐项 supported。该结论限于窄包需求演变、实施自报/检查请求分层和 draft/not_run 核对草案，不表示真实生产验收通过。独立核验补读后续报告形式意见，指出仍需报告样例、OA参照PDF正文及对应任务、最终复测链；定向链接调用返回旧失败缓存，没有新正文。第二包独立 Session `worker-74bc9f1cd21bfbe1d67dab59648d8ed5` 保存了原文与原图读取，尚未提交最终核验。

累计92次成功结算、3次拒绝、1次保留的历史unknown。本轮在完成47次成功请求后供应商返回HTTP429，原因未明，进入 `QUOTA_UNKNOWN` 等待；不能断言额度不足，也没有清除等待反复请求。第二包核验及主会话因此受阻，无在途调用。没有领域成果发布或专家确认。认证API已保存最小定向补证请求及双能力编制请求 `rev-23d73e449a416d684db3de10f372f1eeb9e3f78e41c839bf35637b3f093c2dcb`，选取三条原有结构化候选知识；尚无Skill candidate、编译包、独立规则结果、行为评测或真实业务试用。保留场景没有提前暴露给调查、编制或消费者。

在真实数据的隔离副本中，以明确标记的合成来源质量元数据变更验证：无关来源不影响当前Skill请求；相关来源变化沿材料→工作事件→知识→Skill请求定位到确切路径；事务异常回滚、旧修订保留和重启保留失效通过。未把演练数据写入活动案件，未把模拟变更当真实新业务证据。已发布包撤下与不装载失效版本由原自动化测试覆盖；真实包尚不存在，真实撤下/重新发布演练保留未完成。

一致性备份/隔离恢复对账156个文件通过；本地Responses替身的原生Harness集成覆盖中断、图片、人工停止及外部看门狗恢复，明确不作为真实模型/业务验收。87个Vitest文件/1703项、Node原业务128项、类型检查及构建通过。活动4324宿主已受控重启应用修复，保持原数据、仅计量模式及供应商等待。

交付记录在 `.artifacts/work-context-pilot-20261111/closure-validation/report.md`，包括完整修订和调用投影、104处引用出现记录的原文匹配、材料缺口、请求回执、隔离影响传播和恢复记录。当前144份材料、52条链接出现记录、98条读取凭据，覆盖投影显示12张原图成功送达、链接正文已读0及184项缺口。三个完整真实验收实例、三个完整需求—实施—后续反馈事项、真实消费者任务及专家末端签署仍是业务验收门槛，不能由上述工程验证关闭。
