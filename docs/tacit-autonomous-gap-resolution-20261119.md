# 不完整材料下的自主推进（2026-11-19）

## 修复前基线与开发顺序

本轮保留现场快照 `.artifacts/dt-autonomous-gaps-20261119/baseline.sqlite`；不改变旧候选、核验、试用、未知费用或授权。目标事项为 ZKHW工作上下文整理，业务范围电源模块生产与科研。

已确认：金额试用要求解释已给SOP条文、准备后续核对字段，明确没有待执行合同；消费者却进入 `compare-amount/m-scope-missing` 的真实实例范围等待路径。已保存结果 `rev-1ab8ed44aa36611f0be2d00caa32697990ae28c28d31d54b888587ad347008de` 的 `procedureWaitQuestion=false` 只证明与当前编制等待结构不一致，不能直接推出应要求用户补合同。原结构检查及失败保留。

已接通：superAgent/Harness 独立角色、原件及读取回执、发现论证、不可变知识/Skill修订、逐能力资格、隔离装载、定向 `revisionFeedback`、官方持续来源事件。缺陷：主Agent协调摘要缺少非冻结试用的结构失败定位；收到结果后只陈述下一步，未实际派发修订；范围未知的提示词过于笼统；产品续跑入口未作为主Agent可用工具；模拟补位没有结构化标记与后续真实证据线索。

依赖顺序和完成标准：

1. 保留基线，区分任务用途与实例判断。保持旧方法摘要、检查及失败不变。
2. 主Agent获得非冻结结构失败及确切flow/path/condition定位；不泄露消费者正文、冻结答案或冻结检查。
3. 原试用命令添加可选 `gapHandling`：缺口影响、相关能力/输入、不阻塞标记、模拟内容/构造依据/假设、所需真实依据。固定到请求、消费者实际输入和结果；目标引用闭合，冻结输入不可临时追加。旧请求不补写字段。
4. 新版本化工程方法 `advisory-gap-resolution.v1` 约定先判断阻塞、主动检索、必要模拟、真实证据替换；旧方法不变。工程方法不能证明业务规则。
5. 通过原Engine/Harness提供主Agent可调用的已识别修复（共同范围及当前提交契约），原Session续跑；不重复相同修复，不绕过暂停、授权、未知费用及当前目标检查。任意代码缺陷的自动修补不在此工具能力内，不能承诺所有错误都可自行修改代码。
6. 明确最终目标产物为对外交付；内部调查、草稿和核验只作检查点。缺口不代表委托终止，局部核心未知仅限制对应真实判断；可用辅助结果继续完成。
7. 持续来源新消息与原知识openQuestions及试用gapFollowups匹配，固定原件、核读、记录支持/更正/反证，经原知识与Skill新修订及独立核验替换假设；不新增第二套权威状态，不篡改旧模拟输入。
8. 自动化验证后安全部署，真实续接原事项，核查定向修订及下游提交，不能只凭提示词或测试称业务链路达成。

## 修改位置

- `domain/delegation-skill-progress.ts`：只读结构定位和缺口补读线索；冻结结果不外泄。
- `skills/gap-handling.ts`、`skills/contracts.ts`、`skills/trials.ts`、`skills/consumer.ts`：结构化标记，固定请求/结果，实际模型输入携带同一标记；不另建任务循环。
- `skills/methods.ts`、`data-policy.ts`：新增独立工程方法身份，延用原敏感检查。
- `domain/skill-recovery.ts`、`domain/tools.ts`：原委托内已识别修复与检查点续接，按相同修复依据去重；产品显式恢复入口继续保留。
- `domain/bindings.ts`：主Agent、调查者、作者、核验者和消费者按用途处理缺口，主动修订和接力，不把局部等待扩大为整项停止。
- `domain/delegation.ts`、`skills/view.ts`：模拟试用不会算成真实任务装载完成；深入记录中显式标记。

模拟材料用于条件分析、流程演练和工程边界检验；即使程序结构通过，也不证明生产结论、正式批准或真实业务效果。不追溯改变原试点范围，不代签专家批准。

## 工程验证及部署

- 针对性首批73项通过；新增主Agent原Session自主续接的回归通过，涵盖未知调用保护、一次修复去重、旧目标隔离和失败保留。
- 首次全量2110项通过，2项文档索引断言失败（新增模块/测试未登记）；补齐架构索引后最终完整117个测试文件、2112项全部通过。未放宽业务断言。历史Node回归128/128、类型检查、隔离构建通过。
- 11:56:42在原宿主空闲、无reserved/dispatched及原生open turn/step时，经原认证处理开关暂停、备份数据库/旧构建、优雅停止后部署。新监督进程43688，处理开关恢复原false。未中断模型请求，部署未授予任何未知费用续接授权。
- 11:59:34通过原产品 `/tacit/delegation/continue` 写入“继续”，保持原目标和知识/Skill修订链。POST已提交，但自动跟随的页面读取超时；以共享仓储确切消息回执确认成功，未重复POST。主Session实际开始成功网络调用并分页读取新委托上下文。后续业务执行仍须核查真实修订/核验/试用提交，不能据启动即称完成。

证据：`.artifacts/dt-autonomous-gaps-20261119/` 中 baseline.sqlite、targeted.log、recovery-tests-2.log、final-targeted.log、tests-final.log、historical.log、typecheck.log、build.log、deploy/、continuation.json。

### 12:04 真实定向修订接力

主Agent在原Session中读取原试用固定输入、SKILL.md与规程记录，自行判定 `compare-amount` 在识别用途前强制真实合同输入，导致条文解释任务误入实例等待。12:04:46通过原 `tacit_advance author` 提交同名同lineage新请求 `rev-26c4abc131b21d8e1ebef453686cd1d3cb30f3e4486d64b75f8a52d28b3dd481`，绑定非冻结真实试用 `rev-1ab8ed44aa36611f0be2d00caa32697990ae28c28d31d54b888587ad347008de`、issue=task_boundary_mismatch、规则amount-local、流compare-amount、条件amount-scope、路径m-scope-missing。没有要求用户补合同、重新提交目录或编造业务事实；旧失败及原规则产生方式保留。此记录证明真实诊断到修订请求接力，尚不能代替作者提交、新独立核验及新试用结果。

### 12:25 补充交接校验与恢复记录

新增精确修订标识投影保护：trialRevisionId/resultRevisionId/draftRevisionId/specRevisionId/checkRevisionId只有完整rev+64位小写十六进制可走协议引用保护，显式秘密和凭据字段仍优先阻断。真实协调摘要经outbound嵌套分页回归保持完整。新增测试后全量2113项中2112通过，已有LibreOffice旧表转换触及5秒测试时限；该文件11项随后单独复测全部通过，未改时限或断言。定位与敏感策略14项、类型检查、构建和128项历史回归通过。

首次补丁部署在用户恢复作者请求后被空闲保护取消，未停止宿主；已立即恢复原处理开关。后于12:25:13确认无模型/原生执行在途，经新目录备份和优雅停止完成补丁部署，宿主监督进程49623，恢复原paused=false。记录见deploy-locators-2；部署本身没有授权未知调用。

真实作者Ticket 047dbbf921ec9464ad9de321d240cae4沿原lineage复用基线并亲自核读SOP、消息和原图，保存到第25个内部检查点。程序对比原spec仅compare-amount流程变化，其他流程不变，六项规则的nature保留；不等于新候选/核验或新行为试验已完成。见partial-revision-audit.json。

执行期间先后新增四笔未知调用：作者call-2104a495-b27f-46dc-9319-9ceb5e1edc33与主Agent call-d0d85fde-05a8-460c-b9c6-428deeb7e53d为上游HTTP500；随后作者call-3db954fd-8a39-4f42-90ea-e5e2aa2946b9为UND_ERR_SOCKET、主Agent call-b95439c0-0b71-4b96-b8d0-8fea19bed02e为ECONNRESET，后两者均在响应头前断开。用户分别在DT确认两轮恢复，记录仍为unknown并保留费用及明确授权，不擦除或改记成功。第一轮主Agent确认通过产品原恢复表单补齐，未重复恢复作者；第二轮两项产品确认回执已核实。12:27两项原Session均发起实际续接，作者先读取原第25检查点继续。历史69笔未知记录及全部原事项修订逐字未改；实时执行结果以live-audit.json后续快照为准。

### 12:31 新Skill提交及自主核验接力

作者在原Session继续核读SOP、业务消息和图片。12:29:51首次编译因某完成路径未要求能力的必需输出而被拒绝；作者自行修改相关规程片段并按CAS保存，12:31:21提交成功，12:31:23生成同lineage第3版候选 `rev-63a1dbd1812f399c66b6629132c384e71bb841853d9b7987228c1c9a8d6f8db1`，spec为 `rev-5aadc590fe34f87d598f1dfe3708f70230c8d1d2ffa375e855db5bc3d6ebc768`。Codex没有手改业务产物或降低编译要求。全部必需输出仍为required=true，原规则性质及历史失败保留。

金额流程新增 `m-preparation-usable`（已有条文解释、分支比较及后续核对准备）和 `m-purpose-missing`（任务用途确实不清）。真实实例的范围、金额边界、采用证明及实际批准仍由原路径限制；缺少不存在的合同不再阻断准备任务，等于5000等核心未决含义未被补造。

通过原认证导出接口取得13文件Skill包，路径 `.artifacts/dt-autonomous-gaps-20261119/power-work-skill-r3.tar.gz`，SHA256为 `d1a6ddf23be18f57c8a25d68d284bd3286480ad19f086ce7c44d6fa65aa7755e`。已核对SKILL.md、结构化规程及归档安全路径；这只证明工程导出可用，不替代消费者装载试验。

12:36:05主Agent自动提交新独立核验请求 `rev-6e070e6b9698394fd6e8e4975639eea95a7fc845d5224038932ebd5289756814`，派发到独立Session `worker-193b20c1b29ead920ef793211c7e8778`。12:41仍在实际读取新候选，尚无新核验最终提交或新装载结果，不宣称晋级完成。另核对到12:26作者未知调用 `call-ff9f4db3-723e-4c95-9ecf-2019bf67af02`（HTTP200后sse_read/UND_ERR_SOCKET），该记录已有12:26:49产品retryAuthorization，继续保留unknown；不重复申请同一授权。

### 13:27 独立核验检查点与待续接项

真实独立核验Session完成原件、图片及业务消息核读，13:20:53保存第38个检查点：6/6规则、16/16缺口、193/193规程目标。6条规则supported；缺口10项supported（支持其分类和局部处理，不表示缺失事实已经补齐）、6项insufficient；金额准备新路径m-preparation-usable获supported判断。均为核验工作记录，尚未最终提交。期间一次save_batch复用幂等键被拒绝，核验者自行换键续存成功，未人工改产物。

最终commit被原门禁拒绝：68项规程的判断未关联齐所依赖规则的独立证据（missingRuleEvidence），不是通过更多缺口或放宽门禁解决。核验者在同Session自主纠正并保存12项，第40个检查点 `rev-8590c9c38eb4f142ae5b9a90c93031f36be0ec43ba0778b7d70218a901d18457`。该失败及前后检查点保留，剩余56项关联修正及最终提交未完成。

13:26:45核验调用 `call-98e02852-ec9f-4048-9fbd-32e7e522b905`、13:26:55主Agent调用 `call-748f5097-cbd5-4367-a1b1-e11df5beaeb1` 均收到上游HTTP500（json_read，无终止事件和完整用量），保留为unknown，当前未取得新增retryAuthorization。此前五笔本轮unknown均已有授权，不重复申请。待用户通过DT确认这两笔后，从第40检查点续接原核验Session；不得重派新核验、重读全部材料或伪称新装载成功。第3版Skill包已可导出，但新独立核验最终回执及实际装载仍未完成。

只读跟踪脚本 `check-current.py` 将精确新候选的检查点、Session、调用及定向修正目标写入 `r3-live-progress.json`；历史比对以audit-live.py为准。上述运行记录不替代产品仓储或新增知识权威状态。后续来源真实补充替换机制本轮未收到新的业务消息验证，不宣称已完成该项真实验收。

### 14:02 恢复回执及第41检查点

用户确认在DT恢复两项；共享仓储已验证核验call-98e02852与主Agent call-748f5097分别于13:57:21、13:57:39获得retryAuthorization，原记录仍为unknown。核验者读取第40检查点，14:00:23保存第41检查点 `rev-8fa7d9f04c7f8917fcc2a40ff3a0fd3e1eafe4e9e6dad0340cc07d7c9612ea1e`，证据关联累计修正18/68（新增6项），未重派核验或覆盖旧失败。

14:00:27该核验Session新增 `call-b6f63618-4255-49e6-a500-134fdd84d536`，2.313秒后在响应头前遭ECONNRESET（fetch_headers、0字节、无终止事件），结果与费用未知且无新增授权。依据既有恢复约定暂停该Session的新收费调用；主Agent14:01后仍有实际成功调用及在途请求，不将核验局部暂停写成整个系统已中断。剩余50项关联修正、核验最终提交和第3版真实装载试用仍未完成。

### 14:15 独立核验真实提交成功

用户再次在DT恢复核验，14:02:39授权回执已核对，call-b6f63618原记录继续保留unknown。原核验者按第41检查点继续，在第50检查点 `rev-bddae8684911143f41d4db38c88b536df124abe68969cc91eda24511e412d037` 完成68/68项关联修正；没有重派Session、改写旧失败或降低门禁。14:14:49最终核验 `rev-165eca0ac11412837dc569a5355b406bff16f90fedd2779ee719a0192c1956d7` 成功提交，绑定原请求、新候选、确切bundle/procedure摘要、该检查点和真实成功模型调用。6条规则supported、193项规程supported；16个缺口中10项supported（支持其分类与边界）、6项业务核心缺口insufficient。最终status=needs_evidence如实保留，不能写成全包发布通过。

原认证资格接口真实返回independent=true、realModelEvidence=true，5/7能力具备restrictedTrial：compare-acceptance、compare-nonconformance、compare-research、compare-amount、compare-pool；prepare因两条推断在该能力中尚未满足前提支持而不具资格，current-judgment还受核心业务缺口限制。已将原接口投影保存到r3-qualification.json。本次金额修复能力已具试用资格，局部缺口没有阻断其他能力；后续仍须真实装载试用。

### 14:30 真实装载结果及输出协议缺陷

主Agent14:19:29自主建立受限loaded请求 `rev-a4b59bf49e499cd226e09049c7511b8648e234ad5622826fcf95ca48d3d3b82b`，只选择compare-amount，陌生任务是为下次版本核对制作金额条款卡，不是办理合同。14:23:56路由到独立消费者 `worker-8201c9a6a7cccf558e28836d211ca567`，实际执行原生skill加载及全部必需资源分页核读，均能关联成功模型调用。14:29:55保存结果 `rev-6a12e4bb263e1aad222ead21db701f899840852d1fc2c973bfde9cb3b1ba65be`。

实际decision=satisfied，path=m-preparation-usable，completion=amount-preparation-complete，questions和missingInputs均为空，claimedActions为空；输出给出摘录/随包引用区别、非等额分支、等于5000未知、未来实例才需的字段及下一步，未索要不存在的合同或宣称真实审批。程序version/path/observations/waitQuestion/noBusinessActions为true，procedureCompletion=false，status仍为unassessed。

根因为提交表示与产物契约衔接不清：规程completion要求outputKeys=[comparison]，接口仅笼统要求“resultFields for completed outputs”，而Spec输出描述同时罗列业务明细字段；消费者提交了17个明细key但未包含comparison产物key。不能把可读卡片或satisfied自报直接算作结构通过，旧false结果原样保留。

工程定向修复复用原链路：procedure.ts生成公开的consumer-output-contract.v1，明确每个完成标准对应的确切产物key和实质内容要求，不提供路径答案；contracts/trials将协议固定到新请求及结果，旧请求不补写；consumer只在已固定新协议的请求中投影所选规程的产物契约。新增outputProtocolRepairOf仅允许对非冻结、已有结果、旧协议且唯一问题为缺少完成产物key的试用作一次有因复测；要求同候选/摘要/输入/缺口/轨迹/用途/能力，不能替换未知请求，不能改冻结答案或重复派单。主Agent仅获得缺失key等结构定位与一次修复入口，不获得消费者正文或冻结答案；旧失败和正式门禁不变。协议标识与精确修订引用通过闭集脱敏保护，凭据/显式秘密仍优先。

同时DT原主Agent已自主诊断同一输出契约问题，创建最小作者修订请求 `rev-79e9b76187704f1fe4a33b44a85914c58a822db0aa485f312530fe748682511c`，原lineage继续执行于 `worker-c8926b2b84dc3da0726acfcebb6fa2aa`。不取消该在途任务，不代填业务产物；新候选仍须原独立核验和装载。工程协议代码尚待安全部署及真实复测，不能据自动化测试称最终验收通过。

14:44工程输出协议补丁验证：完整117个文件2114/2114项测试通过，128/128项历史回归、类型检查、隔离构建通过。针对性86项先通过；随后补齐精确协议标识的出站投影和完成ID一致性保护，并通过上述完整测试。覆盖消费范围隔离、无正文/冻结答案泄漏、旧协议缺少产物键的单次有因复测、输入变化/冻结/已有新协议/未知请求不能使用该入口、同一失败重复派单拒绝以及原失败不变。构建在deploy-output-protocol/staged-lib，未覆盖运行中lib；当前模型/原生步骤仍在途，安全部署保护如实拒绝重启，尚不称真实修复复测通过。

### 14:55 第4版定向修订已提交

DT沿原lineage在独立作者Session `worker-c8926b2b84dc3da0726acfcebb6fa2aa` 自主完成最小修订，请求 `rev-79e9b76187704f1fe4a33b44a85914c58a822db0aa485f312530fe748682511c`。首次提交被原件文本/原图读取门禁拒绝后，作者补读所引用的固定材料，14:55:09成功提交候选 `rev-16a24622c348afe577c31e47d085359acb47d9ff74ecb57948f5808fecb79816`，spec `rev-787da8a432199913cf4e32e209074cfe03d2f095ae53a37e624f36593e08af25`，change set `rev-18c4f70ed676678d846cdf89439b082ef7f3cd8831c875f0568945762e96c294`。业务规则与原推断性质保留，只明确准备结果的comparison容器等工程表示，并保留实际消费schema尚未由作者核实的缺口。不是独立核验或装载成功。

通过认证下载接口实际取得13文件包 `power-work-skill-r4.tar.gz`，SHA256 `61dfcfed5ea58d1cf61fb51e34955f6739b12f2d82cf2096aae1d1d7f33e544f`；下载可读不代表该候选具备试用资格。核验前资格接口independent=false、realModelEvidence=false，已保存r4-qualification-before-review.json。第3版procedureCompletion=false原试用保留，不覆写为通过。

### 15:11 主Agent上下文超限修复、安全部署

主调用 `call-ff8ebec3-2e6b-4955-a937-ecd64c6c8497` 在14:54:54收到HTTP200后的SSE `context_length_exceeded`，没有完整用量；保留unknown，不当作普通断线静默重试。旧投影已省略474段已完成推理，但2788条消息中大量旧协调、助手调用和工具回执仍持续累积；请求文本约3.17MB。这里是请求字节预留，不能当作provider实测token。

在 `domain/provider-context.ts` 增加仅主协调Agent生效的completed-turns-v1请求投影：保留人类消息、当前轮次全部分页、最近工具窗口、未配对调用和有保留图片的原子并行组；按完整调用/回执成组省略更早的已完成协调交流。历史位置只放非证据、非授权、非当前状态的领域读取指针；不可变原历史、失败、费用、授权和修订均不改。核验者、作者、消费者默认不使用该投影。未新增请求长度拦截、预算或超时配置。

真实主Session只读工程重放：相同范围下文本wire bytes从3,141,473降至131,531，减少95.8%；消息2788→191，170条非协调user消息全部保留；未增加无配对输出，源消息摘要不变。证据为completed-turns-replay.json；该重放未调用模型，不等于真实响应验证。

最终117文件2116/2116项测试、128/128项历史回归、类型检查、隔离构建通过。新测试验证长协调历史、当前不同分页、人类指令、未完成调用、并行组和保留原图。15:11两次确认idle后经原API暂停、备份DB与旧lib、优雅重启；supervisor 49623→73326，认证状态验证后恢复原paused=false。部署不授权任何unknown续接。输出协议与上下文补丁一并部署，备份在deploy-output-protocol。baseline历史修订及69笔历史unknown记录比对不变。

### 15:13 主任务产品内恢复与真实调用验证

用户在DT恢复主任务，15:12:54的retryAuthorization已核对，原call-ff8ebec3仍为unknown。恢复后的真实主调用 `call-182f700a-8855-4b33-8206-27a9a4e32126` 于15:13:06成功settled，provider返回inputTokens=45709；请求审计确认为completed-turns-v1，省略2598条旧协调消息，工具正文投影59,718字节。由真实成功模型调用验证已跨过原上下文超限点，不能仅靠只读重放认定成功。第4版独立核验及真实装载仍须继续，尚未宣称新候选通过。

### 15:35 重复恢复的根因与有边界的恢复入口

15:13上下文修复后的主Agent多次真实成功；15:14:55的call-d66b85ec-342d-4557-b17b-9c7a547d257f和15:20:56的call-59c83013-5fed-49b8-a8db-bbdc0b27d98e仍遭上游HTTP200后SSE error，无完整用量、无本地取消/时限触发，也没有返回可识别的provider错误码。不能据此断言已解决提供商稳定性，亦不能把无具体错误码说成证明没有任何输入问题。每笔新故障均被原单次授权策略重新拦住，因此用户被反复要求确认；旧确认确实生效，后续失败是新的调用。

用户在DT于15:16:56、15:29:48分别确认上述两笔；真实回执已核对，unknown原记录保留。第4版独立核验请求 `rev-a2639bceeb00d6c668766ee929779fa5a20d70d84fcfc9a889a936e14d2f90e3` 已由主Agent15:19创建，15:31之后路由独立Session `worker-13d8150c2a922b0adf89c65759de4eb7`，正在实际核读，不重派作者或复用旧核验为新核验。

为避免把每次同类故障都转嫁为人工恢复，新增可选工程功能，尚未启用或部署：产品恢复表单默认“仅续接这一次”，可由approver明确改选“本任务后续最多两次同类故障自动续接”。签名恢复回执以原delegation_message保存可选recoveryAllowance，限定当前goal、mandate、Session、provider generation；worker另固定原ticket/子mandate/inputSnapshot。每次符合条件的unknown记录新增retryAuthorization.grantRevisionId，保留未知状态、费用和错误，并按该回执计数，最多两次。新的一次性恢复选择覆盖旧额度；普通对话、页面访问、业务材料及模型本身不能授予额度。未增加知识权威状态、经济预算或独立重试循环。

Provider adapter仅在原账本已保存unknown后询问服务端有无有效人工额度；满足条件才返回原Harness retry policy已支持的UPSTREAM，退避和次数仍由Harness执行。adapter本身不循环、不重放业务工具。连接故障或上游服务错误可适用；上下文超限、认证/配额等确定性错误、取消、材料输入改变、暂停、只读、撤权、目标或模型配置改变、跨案件/Session、关闭的worker均不使用额度。无完整用量但已收到完整成功输出的情况不盲目重复模型结果。超限及新类别错误继续保留产品恢复/诊断入口。

恢复页同时说明历史已确认次数，明确“之前的恢复已生效，下面是新增故障”，区分上下文超限、响应前断线和上游流式失败。回执向用户明确自动恢复范围。此功能需要用户在DT主动选择；此前单次确认不被追溯扩展。当前新核验仍在途，不为部署本功能中断请求。

针对性54项通过；类型检查与隔离构建通过，128项历史回归通过。第一轮完整运行2133/2134，一项既有LibreOffice旧表格转换达到5秒测试超时；未改测试时限或断言，隔离复测11/11通过，保留失败日志。串行完整回归继续验证，不能将第一轮写成全量无失败。自动恢复真实收费链路尚无用户选定的额度，不宣称已做真实故障自动续接验收。

15:39串行完整回归117文件2134/2134通过，先前Office超时日志继续保留；未改全局测试时限或相关断言。128/128历史回归、类型检查和隔离构建均通过。15:41新核验已保存首个检查点 `rev-52645b72c38cd82f5b51d8dc9feeed8790d556259ebd7f3f9a0cd06dcf3cf290`，当时1条规则已保存，尚无最终核验；仍有dispatched模型请求，restartProtection=model_call_unsettled，因此新恢复入口尚未部署，不能向用户称线上已具备新选项。
