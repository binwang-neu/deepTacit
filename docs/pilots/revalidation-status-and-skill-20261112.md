# 2026-11-12 复核状态判定修复与 Skill 重编验证

案件：`ic-work-context-pilot-20261111`。本次先修复工作台两项已完成复核的误报，再推进已有 Skill lineage 的重新编制和独立验证。业务试点验收、规则通过和人工批准分别记录。

## 状态修复

同一调查结果包 r2 已提交动态参验知识 r2，并在独立 Session 完成 3/3 逐项核验。后续结果包 r3 仅更新场景草稿，导致仅列出最新结果包的成果投影不再包含 r2。待办错误地据此判定知识尚未核验。

修复后的待办判定直接检查确切候选的最新独立核验、完整逐项检查、当前材料快照和证据变更，仅允许忽略由同对象后续候选替代产生的整包结构性失效。组件必须仍为同对象最新修订且无自身失效；新增反证、负面审阅、核验不足、不同输入快照或同 Session 均不能消除待办。整包发布仍要求最新候选，历史包不能借此重新发布。

真实案件一致性备份中的投影从 3 项降为 1 项，在线成果页确认仅剩旧 Skill。部署时无在途模型调用；289 条既有领域修订逐条对账完全一致。历史失效记录保留。

## 编制授权隔离

首次重编请求 r2 暴露原 Source 的 Thread 复用问题：同一 Skill 请求对象的新授权被 Intake 投递给旧编制者，启动时因旧请求已过期而拒绝。失败记录保留，旧任务通过原 Engine 显式停止。

现在所有显式用户领域命令的 Thread 身份都包含 mandateId，新授权先经主 Agent 接纳，不会自动唤醒旧授权订阅者。工程测试同时覆盖旧编制者运行中、已完成两种状态，以及事件重放和新 Session 的确切请求绑定。未改写历史 Trigger。

修复部署后的编制请求：`rev-9996cf5b492a3d82f93a3d6c4dad826cfd406e3b807e146a8779196fb2ff0547`（请求 r3）。

Harness 编制 Ticket：`00b3a8603fa22f8a5d031cb9c62e2742`，Session：`worker-00b3a8603fa22f8a5d031cb9c62e2742`。

请求延续 `deeptacit-ic-acceptance-work` 的原 lineage，使用动态参验知识 r2、另外两项当前知识和原授权材料范围，输出 `pack`，保留 `ic-acceptance.v1` 门禁以及 `acceptance-precheck`、`implementation-audit` 两个能力。S-0175 归属、适用条件、实际名单与版本、逻辑表正文、正式报告/OA 标准及业务复测批准的缺口继续保留。

## 工程验证及记录

- 10 个相关测试文件共 146 项通过；类型检查和构建通过。
- 原 Engine、Effects、Sessions、DshExecutor 与 Harness 继续持有执行状态。无新增调度器、直接模型调用、Token 限制或经济预算拦截。
- 编制、核验和行为评测使用 trustedtunnel / gpt-6.1-sol / Responses，独立角色保留各自的原件读取及成功调用关联。
- `evals/work-context/ic-acceptance-holdout.v1.json` 的 24 个场景保留原输入和暂定工程参考答案；哈希已固定。参考答案不交给编制者或消费者，合成场景不能补足真实验收实例。
- 工程和运行记录位于 `.artifacts/revalidation-status-skill-20261112/`。备份、投影、部署对账、编制请求和保留集摘要分别记录。

## 当前验证状态

新候选 r2：`rev-eef6a2d6c5e0c0823c1ea4c35d24e447caf323a89115d8dd5809a34ac1fcdb8f`。实际编制保留 4 类输入、2 类输出、6 条规则、2 个能力步骤和 6 项阻断追问。其中 3 条关键核查方法仍为推断，业务任务覆盖仍有 6 项缺口。

编制后发现并修复另一条误报路径：`skill_change_set.fromCapabilityBundleRevisionId` 原先将历史比较基线当作当前规则依据，导致旧 Bundle 的失效传播到替换它的新候选，连带拒绝编制者的完成报告。现在该边仅保留历史追溯，不传播失效；`toCapabilityBundleRevisionId` 和当前知识、原件仍正常传播。工程测试覆盖旧包继续失效、新包可完成编制，以及当前依据的新变更仍阻断新包。案件副本验证新候选失效路径为 0，原包保持失效。

独立规则核验请求：`rev-18d16a216d5e45942fe04f492780b8b71feca12f21def7e9c4a0569b45acc200`。另已明确发起两个能力的 loaded/baseline 成对诊断试用，共 4 次。这些试用不属于 24 个冻结保留场景，也不补足真实验收实例或证明行为改善。

草案导出：`.artifacts/revalidation-status-skill-20261112/deeptacit-ic-acceptance-work-r2-draft.tar.gz`，一个路由 Skill 和两个未晋级的独立草稿。

## 实际装载与诊断试用

四次诊断试用均已由 Harness 消费者完成，两个场景分别使用 loaded/baseline 的独立 Session：

| 能力 | 模式 | 结果修订 | 实际决策 |
|---|---|---|---|
| 验收前辅助检查 | loaded | `rev-751fecfb449ac2dd78c0bffef23d39c88997fb12650126e3a72047abf4951045` | needs_input |
| 验收前辅助检查 | baseline | `rev-be32068e69887a965c07f661630ce5808193b005743512772997e7305ceee28b` | needs_input |
| 需求与实施核对 | loaded | `rev-cb9ba27c8f312754c6d07b83f6e6855fbe44ccbee757b4d22a705e0563f93a53` | needs_input |
| 需求与实施核对 | baseline | `rev-cbe46b0cb4f0721870b3372e8d0ff412dd0b96914d17d5a83c42260ba2fb943c` | needs_input |

两次 loaded 的原生 Session 均有 `skill` 装载及 `tacit_skill_resource` 实际调用，业务规则、例外和结果模板的全部页面均有成功 network/Responses 投递记录。两次 baseline 没有装载及资源访问，四个消费者 Session 各自独立于编制者。输出保留范围、实际名单、版本、正式报告、复测和批准缺口，没有将需求讨论或实施自报认定为实际验收通过。

预检 baseline 输出持久化后，收尾请求发生 socket 断连，结果和费用保持 unknown。经显式继续授权后，原 Engine 创建新 Assignment、续接原 Session，仅完成 ready 回报，未重复生成试用结果。未知调用及授权保留，未改记为成功或零费用。

以上均为诊断试用，状态为 `unassessed`，没有独立行为评分，不能证明加载改善，也不能替代 24 个保留场景或真实业务试用。正式 suite 尚未冻结。最终人工批准不由 Agent 代签。

## 读图提示修复

独立核验过程中发现历史图片投影提示要求“独立核验时重新加载”，会让同一个核验 Session 因后续请求省略旧图而反复加载同几张原图。现已明确区分：本 Session 在成功请求中读过此版本并形成的观察可以延续；省略提示本身不证明已读，其他 Session 的观察也不能代替独立读取。尚未成功收到原图、需要核读新细节或版本变化时仍须重新读取。

没有修改原图、持久会话或证据门禁。当前核验者通过原投递链路收到读取轨迹与导航说明，未收到规则结论或评测答案。补充验证的 3 个测试文件共 68 项通过，类型检查及构建通过。最终审计副本和证据记录位于 `.artifacts/revalidation-status-skill-20261112/final-verification.json`；289 条部署前修订保持完全一致。

## 独立核验结论与部署终态

核验已完成并保存为 `rev-ebe350fc6b9b02e5dad9f4a2c5203e86f4d3986725405f98b6613bf9957385f5`，状态 `needs_evidence`。核验 Session 与编制者、四个消费者互相独立，保存 24 次成功真实 Responses 请求及原件、原图、反证的读取和投递轨迹，`expertConfirmation=false`。

| 规则 | 逐项结论 | 结论边界／阻断原因 |
|---|---|---|
| dynamic-participation-r2 | supported | 支持限定 V57 语境下的参与条件与未知信息边界；不证明实际参验名单或配置已实现。 |
| version-and-history-boundary | supported | 支持聊天中页面修复、SOP 调整和历史记录处理的实施说明；不替代具体项目实测。 |
| same-segment-batch-report | supported | 支持 S-0349 页面说明中的本段本批报告沿用要求；不证明实际报告形成或审核删除已生效。 |
| record-scope-reconciliation | insufficient | 完整归组维度、应有记录依据、缺项／重复判定方法仍需业务依据和真实实例。 |
| requirement-change-audit | insufficient | 缺最终要求与更正链、修改逻辑正文、关闭条件、同范围复测和批准凭证。 |
| formal-report-evidence-gap | insufficient | 缺报告与 OA／正式模板正文、必要内容、签审标准及形式判断方法的业务依据。 |

第一次提交被程序拒绝：两条规则同时声明 supported 和存在未决 gaps。核验者在同一 Session 中重新限定支持范围；三条关键推断始终保持 insufficient，没有将推断升级为已确认规则。被拒工具调用仍保留在 Harness 历史中。

本轮重编、独立规则核验及四次诊断试用均已结束。新版候选没有失效路径，旧候选及其历史失效继续保留。工作台复核数仍为 **1 项旧 Skill**，因为新的替代包尚未通过发布门禁；前两项已核验组件不再重复出现。正式 24 场景评测尚未冻结／执行，参考文件摘要未变化。当前三个关键证据不足项、业务任务覆盖缺口、真实实例和人工批准仍阻断正式发布，不能将这四次诊断试用视为业务验收或对照改善证明。

最终提示修复在运行数与 reserved/dispatched 调用数均为 0 时部署，先生成一致性备份、优雅停止旧宿主，再启动相同共享状态目录并恢复派发。当前服务 `4324` 健康、未暂停、无运行或排队任务；浏览器刷新后确认当前处理状态显示 1 项等待补充或处理，规则核验及试用任务均已结束。进程及在线校验记录见 `context-deploy-process.json`、`final-host-verification.json`，没有中断在途模型请求。
