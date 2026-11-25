# DeepTacit「继续」无响应：调查与恢复

事项：ZKHW工作上下文整理（`work-8c9407c88440dbbcaae7119b7ea80e1c1ec3912f431faf4bdfd12578cf5090e9`）。原始数据库、业务材料、六笔已授权未知调用、旧草稿及负面核验均保留。

## 修复前证据

- 21:24，原作者正常结束并提交第 2 版候选 `rev-e94fd82b334a619aa943eb989b8da7a54ac37699b2b370aa1eb3bc43b72ae2db`。作者完成在主 Session 中仅形成不唤醒的 `notice`。其候选来源事件 disposition 没有 Eval/fanout。`tacit_report` 直接调用 `engine.report`，遗漏通用执行工具已有的 `reportRelay → Sessions.relay → Effects`，导致主 Agent 空闲后没有自动衔接。
- 22:15:08，“继续”及委托事件已保存。主 Session 第 237 轮领取两个 inbox 输入，未产生 `step/start` 或模型预留。宿主重启后，Harness 追加 `interrupted` 结束记录。没有证据表明此轮已经向提供商发出收费请求。
- 外部看门狗仅检查 `sessionStats.openStep`、pendingCalls、turnOutline.draft。`draft` 是响应草稿，无法保护第一步之前的完整活跃 turn；现在改查原生 `turnBoundary.openTurnStartSeq`。
- CPU 采样确认工作台重复计算材料快照、解析调用账本以及转换历史成果占用事件循环。修复前本案离线 caseOutcomes 为 3.267 秒，一次真实 status 请求为 3.41 秒。它是服务负载来源；不能仅凭采样断言是每一次历史中断的唯一原因。

证据：`.artifacts/dt-continue-20261118/baseline.sqlite`、`host-sample.txt`、`cpu.json`、`cpu2.json`。基线备份用于离线性能核对，仅增加了派生索引，不改写业务行。

## 改动

- `domain/report.ts` 统一复用原有工作报告接力；调查、作者、消费者、核验者和评判者的终态报告与 waking relay 在同一个 Store 事务保存。普通 progress 不唤醒，失败、等待和 ready 按原 reportRelay 语义处理。
- 主 Agent 对 worker_report 的计量归属核对其真实 Ticket 与原触发事件，避免共享主 Session 的上一个事项被错用。
- 看门狗保护已领取消息、未开始第一步的完整 Harness turn，不新增任务重试器。
- Session 活动投影只保存从服务端 relay 提取的事件身份及结束类别，不保留消息正文。对照仓储中的确切案件显示准备阶段或中断原因，复用产品“检查原因并继续／继续已保存任务”入口；其他事项的共享 Session 失败不会污染本事项。
- 请求内复用同一材料子集的精确旧版指纹；源集合归一化不改变指纹算法。账本添加案件、Session 派生索引，恢复时只读取相关 Session，但保留跨案件未知调用保护。
- 首页只投影最新成果、指定成果只投影指定版本；完整成果接口、原件与下载内容不删减。

## 真实续接

通过已登录 DT 的原生 `/tacit/delegation/continue` 表单恢复，未直接改数据库、伪造工具结果或旁路请求模型。22:31:56 保存续接消息，主 Session 第 238 轮产生多次成功模型调用，22:34:35 起向用户给出回复；创建 r2 独立检查请求并接纳 Ticket `b1c1257248817a15dfcb9eeb68303352`，使用新的独立 Harness Session 核验原第 2 版。

浏览器现场已确认：新回复可见，第 2 版 Skill 可阅读／下载，当前工作显示新的检查者与 179 个规程目标、6 条规则和 13 个缺口。此时尚无本版最终核验结论，不能称核验通过。

实时验证轨迹保存在 `.artifacts/dt-continue-20261118/live-recovery.json`。新增修复需在宿主空闲、无在途模型调用或原生 turn 后部署；不以强行重启正在执行的核验换取部署完成。

## 验证结果与部署边界

- 类型检查、隔离构建通过；完整 Vitest 2100/2100 与历史 Node 回归 128/128 通过。随后增加“预请求准备阶段按案件显示”用例及真实报告归属断言，相关 111 项通过，新增用例未更改运行代码。
- 真实 Runtime 集成测试验证 `tacit_report ready → durable Effects relay → main Session steer inbox`；普通 progress 不唤醒。共享主 Session 对真实报告绑定预算，伪造 Ticket 不能接管另一个案件。
- 看门狗回归覆盖 `openTurnStartSeq=0`、无模型预留和 openStep 的第一步前保护；turn 结束后才允许空闲重启。状态回归覆盖中断、跨案件隔离和重新开始后的旧错误清除。
- 同一业务行的离线成果投影由 3267 ms 降至 1026 ms（单次程序测量，不是用户实测）；优化后的完整工作台状态投影为 1186 ms。
- 运行恢复已在产品中生效，但新增代码尚未替换当前进程。核验正在执行，不强行部署；构建产物及带空闲保护的部署脚本在 `deploy/` 保留。需要在没有在途调用、原生 Harness turn/step 后进行安全部署及现场复测，不能将工程测试通过写成全部线上修复完成。


## 2026-11-19 部署与进一步定位

- 10:17 后复核确认服务仍在运行旧构建：没有在途模型请求、未结束 Harness turn/step 或待执行 Effects，产品仍显示可继续；上一轮的源码修复没有部署。
- 在全程空闲检查、经认证暂停、数据库备份和优雅退出后，10:24 部署上一轮报告接力／看门狗／状态投影修复；10:31 再安全部署本轮补充修复。两次均恢复原暂停状态，未打断模型请求，未更改未知费用授权。
- 新定位：主 Agent 的委托交接只有整包交付统计及候选 blockers，没有逐能力原生资格及已有试用请求。该电源第2版整包 needs_evidence，但五个 compare 能力已具备受限资格；prepare 本身不具备资格。先前只对 prepare 做 diagnostic，完成后主 Agent 停止，遗漏五个合格能力的下一步。
- `delegation-skill-progress.ts` 从确切候选、原独立检查、原资格函数和历史请求派生协调摘要，不新增权威状态或控制器。返回逐能力阻断与未尝试的受限能力；成功、失败、未知或无结果的既有受限请求均计为已尝试，禁止借“继续”原样重跑。诊断结果仍为 unassessed，不继承为通过。消费者输出及隐藏答案不进入摘要。更正目标或证据变化后不推荐旧候选。
- 主 Agent 提示词要求“继续”落实为当前授权内的具体派发，或说明确切阻断与产品下一步；不能用将来时状态消息冒充续跑。所有请求仍须经过原 commands、CAS、资格门禁和 Engine／Harness。
- 新回归覆盖整包不足但局部可试用、失败能力不掩盖合格兄弟能力、诊断未评判、请求去重、旧目标及材料失效、消费者隔离。真实 Runtime 回归覆盖产品继续命令 → 原 Source → Engine → 持久化 Effects → 原主 Session 的单次唤醒，重复键不重复投递。
- 类型检查与隔离构建通过，完整 Vitest 2102/2102 与历史回归128/128通过。首次并行全量出现已有 LibreOffice 5秒时限超时；单工作者完整重跑通过，没有放宽或删除测试断言。
- 10:34 在真实浏览器中通过“检查原因并继续 → 继续已保存任务”提交。新消息 revision `rev-c08acdc5947a5130b69328fb35cac64069c14f366a7c3a568f979a5533734de6`，领域事件 `evt-885fa578ab734f99cdc5bfa54d4bb4c68d9ab36c5a70e2ff8d88d19f97d80439`，原主 Session 第244轮开始，已有多个成功网络调用；随后10:38:20创建受限 loaded 请求 `rev-c34063246bec84ec48104805d9cff6af13c6879dcd4c93190309f85a03624686`，原生资格复查仅选择 compare-amount。10:41后经原 Engine 接纳 Ticket `0a6aecfb75bbb8603fabd82bc924d21a`，新独立消费者实际进入 running，完成成功网络调用并开始 tacit_skill_resource 读取，产品当前工作同步显示具体步骤。按钮续跑已验证到真正执行，新的行为试用尚未完成；不能称 Skill 已通过正式评测。证据见 `.artifacts/dt-continue-20261119/live-verification.json`。旧候选、独立核验及准备诊断修订逐字不变，此前9笔未知调用记录逐字保留。

## 2026-11-19 10:47 试用结果保存失败与原任务恢复

本次停止已确认是结果提交的敏感文本误报，不是新的上游断线：消费者已原生加载包并核读五项声明资源，`tacit_skill_trial_submit` 的 `response.resultFields[5].value` 被 schema 拒绝。该 `rule-ids` 字段使用 `knowledgeRevisionId=rev-<64hex>`、`materialRevisionId=rev-<64hex>` 及 `bundleDigest=<64hex>` 定位依据，实际修订与包摘要均可在共享仓储核对；没有证据表明它是凭据。主 Agent 已由 blocked 报告自动唤醒并明确等待工程修复，随后正常结束，不属于报告丢失。

- `src/tacit/data-policy.ts` 在原敏感检测内，仅识别封闭列表的版本引用赋值及摘要赋值，严格限制完整格式；凭据标签、敏感字段和显式配置的秘密仍优先遮蔽。未关闭校验，也未修改真实输出以绕过门禁。
- `skill-recovery.ts` 基于现有 Ticket 的最新 blocked/failed 报告生成可续接投影，经 CAS 摘要、幂等键、原授权、暂停状态、原生执行和未知费用检查后，调用原 Engine 的 retry/note 续接原 Session。隔离消费者、规则检查与行为评判复用各自固定请求的校验，不将试用请求摘要误当材料摘要。没有第二套任务状态或循环。
- 工作台显示准确阻断原因，新增“检查原因并继续 → 继续原任务”；原表单通过认证的 `/tacit/tasks/continue` 提交，过期/失败回到原事项处理。未知调用仍须产品内单独确认，入口不能替用户授权。该入口处理已修复或补充后的继续，不承诺自动修复未知代码缺陷。
- 首轮真实 UI 发现上述摘要类型错配，曾显示“材料已变化”并阻止执行；据此补充消费者固定请求回归后再部署，没有绕过检查发起调用。历史失败保留。

类型检查与隔离构建通过；最终完整 Vitest 2107/2107，历史 Node 回归128/128。原先被拒绝的真实工具参数在离线校验中原样通过，17个结果字段未被修改。回归覆盖真实凭据仍拦截、格式近似值拒绝、同原任务续接、重复键/过期状态、暂停/在途执行/未知费用/越权/材料变更、消费者请求与材料摘要区分。部署前均确认无活跃请求和原生 turn/step，备份数据库及原构建，恢复原处理开关。

11:13 通过真实 DT 的“继续原任务”按钮续接 Ticket `0a6aecfb75bbb8603fabd82bc924d21a`，创建原 Ticket 的第二个 assignment，仍使用 `worker-0a6aecfb75bbb8603fabd82bc924d21a`，原失败报告和原加载/核读记录保留。最终保存结果与主 Agent 衔接另见后续验证记录，不能仅因请求启动就声称提交成功。

首轮续接实际暴露了第二层断点：11:13消费者读取上下文后仍返回blocked，因为上下文只有未改变的业务输入，没有可核实的部署校验契约；它没有再次提交。此前“启动请求”不能作为完成证明。进一步在加载试用上下文提供与实际校验共用的 `deeptacit.text-reference-policy.v2` 和 `submissionRecorded`，明确在用户显式续接、原schema明确拒绝且尚无结果时，可通过正常校验仅保存原输出一次；成功或未知提交不得重复，不授予未知模型调用恢复权。对照组不获得加载包的规程/引用契约，原有隔离测试保持。所有入口仍通过同一Engine，没有自动重试循环。

### 最终真实保存验证（11:24—11:25）

第二次产品续接在原Ticket内创建第三个assignment，仍使用原独立消费者Session。11:24:51，正常工具提交成功保存 `rev-1ab8ed44aa36611f0be2d00caa32697990ae28c28d31d54b888587ad347008de`（原请求 `rev-c34063246bec84ec48104805d9cff6af13c6879dcd4c93190309f85a03624686`）；11:25:19消费者报告ready，Engine将原Ticket以completed结束。主Session第247轮被实际唤醒并执行成功网络调用，读取原结果事件，产品“任务与核验详情”显示该试用已完成及保存修订。

对照原拒绝参数：共两次submit工具调用（首次明确schema拒绝，修复后一次成功），幂等键相同；17个结构化结果字段仍齐全，其中16个值逐字相同。引用字段仅删去材料版本号前的“包内”两字，全部知识/材料版本号和包摘要仍原值；原带“包内”的完整旧参数也已离线原样验证通过，因此成功不依赖删去该措辞。正文由消费者自行追加工程续接说明，未声称逐字重放；判断、规程路径、条件观察和questions维持原值，入库响应与实际提交语义一致。原生load仅1次，9次资源分页调用均来自此前读取，没有重跑材料。

本次结果为unassessed、expertConfirmation=false、network调用，未作正式通过。程序检查的版本、路径、观察、完成结构及无业务操作为true，但 `procedureWaitQuestion=false`：选择等待路径却没有必要追问，作为实际行为失败保留，不能以工程保存修复掩盖。原核验needs_evidence和核心业务边界保留。候选、规则核验和旧准备诊断逐字不变，全部69笔历史未知调用（含本案9笔）逐字保留，当前验证未新增未知调用。

证据目录 `.artifacts/dt-trial-submit-20261119/`：`baseline.sqlite`、三次安全部署记录与原构建备份、`original-payload-regression.json`、`actual-submission.json`、`live-audit.json`、`tests-policy-final.log`、`historical-final.log`、`typecheck-policy-final.log`、`build-policy-final.log`。最终2107项测试和128项历史回归通过，未删除或放宽基线隔离断言。
