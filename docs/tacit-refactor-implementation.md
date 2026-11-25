# DeepTacit 重构实施记录

执行依据：2026-11-05 用户确认的 W01—W09 计划。工程代码与离线关卡已实施，**真实模型/业务验收及最终切换未完成**。旧服务4321未停止或改库；新宿主使用隔离目录与端口4322。

## 架构落地

生产入口 `src/index.ts` 固定装配 TacitBindings，复用原 Runtime、Engine、Effects、Passes、Sessions、AgentDelivery、DshExecutor。Harness 是唯一生产 Agent 执行运行时；调查者和核验者是同一执行层中的独立 Session。领域层没有新的 Run 控制器、租约、阶段循环或模型循环。

共享 SQLite 中新增独立版本的 tacit_* 领域表、预算账本、绑定和幂等收据。修订、事件和 source_ingest 同事务提交。任务状态只读投影自原 Ticket/Assignment；会话日志由 Harness 原持久化插件管理。

## 功能迁移矩阵

| 功能 | 原实现 | 当前归属 |
|---|---|---|
| 案件、手工成果、反馈、文字资料 | TacitStore | 共享连接领域仓储；旧记录完整归档，原生对象有明确旧ID映射 |
| DOCX/PDF/图片/链接读取 | ingest、links、vision | 复用解析和出站检查的领域工具，固定原件、读取收据、访问缺口 |
| 证据、事项、知识、成果、问题 | execution领域算法 | 独立不可变组件修订和候选聚合，保留证据、输入与生成身份 |
| 必要追问的人工回答与更正 | 原共享宿主缺少专用闭环 | 回答和材料不可变修订、案件 CAS、原 Effect/Engine 定向复核；独立核验及专家确认边界不变 |
| 调查、核验、补证、生成 | Investigations、AnalysisJobs | 原 Engine 任务与 Harness Session；生产命令不再实例化旧类 |
| 运行、重试、停止、恢复 | 独立 Run/lease | 原 Ticket/Assignment/Session；旧 Run 只读历史 |
| 审阅与发布 | execution review | 单独领域命令；逐项独立机器核验不等于专家确认 |
| 页面、历史与导出 | standalone server | Harness 路由挂载原工作台；旧ID解析、原件下载及历史调查导出 |
| Responses 和计量 | Run绑定模型端口 | Harness LlmAdapter、案件事务预算与调用审计 |
| 健康与看门狗 | 多套循环 | 原健康机制与外部进程监督；遵守原状态锁失效窗口 |

## 工作包与验收状态

“工程关卡通过”表示对应实现和已列验证通过，不表示最终生产/业务验收完成。

| 包 | 当前状态 | 证据／剩余门禁 |
|---|---|---|
| W01 | 基线、备份与恢复工程关卡通过 | 15库、781快照、14原件；810文件已恢复到新目录并校验；正式停写后的最终备份待切换时生成 |
| W02 | 共享宿主工程关卡通过 | 无GitHub配置启动；原执行器派发独立Sessions；停止、恢复测试通过 |
| W03 | 离线协议关卡通过，真实协议未通过 | 实际Harness子进程完成Responses、工具、图片附件与重启恢复；真实请求429 |
| W04 | 迁移演练通过，最终停机迁移待执行 | 全量15库9949原始行归档对账；试点两库4849行、165快照原生迁移；重复导入零新增、修订不变 |
| W05 | 工程关卡通过 | 事务回滚、Effect崩溃窗口、重放去重、授权与稳定事项绑定测试 |
| W06 | 工程与替身链路通过，真实业务待验 | 五类输出、逐项核验、主Session发布、引用分页及独立读取；真实试点尚无生成成果 |
| W07 | 工程与恢复演练通过 | 相关材料失效、反证阻断确认、耗时/费用并发预算、账户等待；实际SIGKILL与看门狗恢复通过；等待原锁失效，监督审计以原子替换写入 |
| W08 | 入口与兼容层已替换，最终兼容验收待切换 | 原工作台表单、导出、旧URL、历史调查与原件下载的隔离宿主检查通过；旧启动命令退役；旧服务仍保留运行 |
| W09 | 未完成 | 真实Responses、图文/链接业务试点、人工参考答案评测、最终停机迁移及统一切换仍未通过 |

## 已执行验证

- `pnpm check`：类型检查、1214项Vitest测试、126项旧领域回归及构建通过；没有跳过旧测试。旧“必须独立运行”架构测试迁移为共享入口、领域依赖和旧入口退役约束。
- `TACIT_SMOKE_INTERRUPT=1 TACIT_SMOKE_IMAGE=1 TACIT_SMOKE_WATCHDOG=1 TACIT_SMOKE_PUBLISH=1 pnpm tacit:smoke`：真实固定版本Harness进程、本地Responses替身；调查、独立核验、主Session发布、未知请求人工续接、原生图片恢复、人工停止和外部崩溃恢复通过。报告显式 externalApi:false，不算真实业务验收。
- 新领域工具测试：未读完整长段不能引用；核验不能复用调查者读取收据；语义相同提案不新增修订；发布不能代写专家确认。
- 更新保护：无关新来源不改变事项材料子集摘要；同路径材料更换使相关候选失效；反证候选阻止旧知识直接确认。
- 迁移保护：粘贴原文哈希、人工成果来源、重复导入、命名空间冲突回滚、损坏备份拒绝恢复。
- 恢复保护：只读降级保存新修订；缺真实调用/发布/四类验收清单时拒绝激活。

## 本地交付证据

以下均为被Git忽略的本地材料，不包含API Key或认证token。

| 路径 | 内容 |
|---|---|
| `.artifacts/tacit-refactor-full-backup-20261105/manifest.json` | 数据库、原件与快照摘要清单 |
| `.artifacts/tacit-refactor-restored-20261105/` | 810文件的恢复演练副本；未启动服务 |
| `.artifacts/tacit-refactor-migration-drill/report.json` | 15库归档对账与重复导入记录 |
| `.artifacts/tacit-refactor-validation/native-migration.json` | 试点两库原生迁移、重复零新增和修订对账 |
| `.artifacts/tacit-refactor-validation/harness-smoke.json` | 实际Harness与本地协议替身的完整链路演练 |
| `.artifacts/tacit-refactor-validation/history-workbench.json` | 迁移后旧URL、历史调查、来源标签与原件下载实机检查 |
| `.artifacts/tacit-refactor-validation/readonly-recovery.json` | 无Key宿主可读、只读拒写、表单移除及修订保留 |
| `.artifacts/tacit-refactor-validation/release-gate.json` | 缺真实模型与四类验收时正确阻止发布 |
| `.artifacts/tacit-refactor-validation/real-pilot.json` | 原始聊天真实导入与实际429记录 |

## 真实试点：尚未通过

原始目录 `业务数据/聊天记录` 已通过新共享命令导入，记录136份去重后的原件/派生图片材料、52条发现的链接。实际主Session通过Harness请求 xAI `grok-4.5` Responses，返回429（提供商未明确额度或限流类别）；安全诊断保留了请求归属，未自动重复调用。

当前成果为0，关联链接实际核读为0。因此五类真实业务输出、图文交叉推理、更正更新和专家参考评测均未完成，不能用旧人工成果或本地替身补齐。真实配置还未启用原生图片输入；OCR只作为候选文本，不足以关闭图像核验项。

## 旧执行层退役清单

- `src/tacit/cli.ts` 不再启动 standalone server，改为共享宿主兼容命令；旧 --project/--baseline/--read-browser 参数拒绝启动。
- `scripts/tacit-pilot.ts` 只向已运行共享宿主提交原始调查，不再创建 Investigations、旧Run或直接模型端口。
- 构建与包 exports 仍不暴露独立 github-watch / feishu-watch 产品入口。固定领域宿主不装配 GitHub 或编码工具；它在同一 Runtime 内挂载飞书 Source，用于“允许用户私聊 → 主 Agent → 飞书回复”。该入口不把私聊自动转成案件授权。
- 旧 server、service、jobs、drivers等模块暂保留为历史回归与领域算法参考，不在生产启动导入链路中实例化。未删除历史数据库、原件或旧进程。

最终切换与回退步骤见[运维手册](tacit-refactor-operations.md)，接口见[接口契约](tacit-refactor-interfaces.md)。发布工具是门禁与审计工具，不自动声称业务验收通过，也不自动终止旧服务。

## 后续推进：发布验收关联与覆盖加固

新增只读 `domain/acceptance.ts`，将发布门禁升级为 v2。逐个当前发布修订核对同一案件的领域事件、规范 Trigger、Ticket、Assignment、独立调查/核验 Session、实际 Responses 工具调用、原文引用、逐项核验与主 Session 发布。源版本、引用读取、无失效和原件文件哈希都需一致；不允许从不同案件拼接通过条件。

Harness 提供商适配器现在记录传输来源、实际发送图像的 SHA256、工具结果数量、返回摘要、工具名/callId 与结算时间；原生网络与注入传输分开。旧调用保留，但没有新元数据的记录不追补成真实成功。语义上下文依旧只由 Harness 持久化，没有新增执行循环。

只读材料清单区分发现链接、获取快照与实际核读。长原文缺页、仅 OCR、权限或解析不完整都保留缺口。含图/链接的试点必须分别取得真实独立图像调用样本和已核读链接材料；其余缺口须由业务验收人逐项填写原因与影响。四类报告绑定同一案件和当前发布修订；事件、读取、失效、链接等变化使报告摘要过期。

验证：`pnpm check` 通过，1238项 Vitest + 126项领域回归，共1364项，零跳过；类型检查、构建通过。真实固定版本 Harness 子进程再次通过中断、原图持久化、人工停止、SIGKILL/看门狗恢复与主 Session 发布；同一批实际运行数据的关联检查通过，同时明确拒绝将本地替身计为真实验收。

当前试点门禁报告仍未通过：136份材料、52条链接、188项读取/覆盖缺口，实际核读均为0；没有真实成功模型调用、独立调查/核验成果或机器核验发布。根目录模型配置代次的429等待保留，没有反复请求外部服务。旧4321保持运行，新4322已使用新构建重启；不执行最终切换。

本轮证据：`.artifacts/tacit-refactor-validation/acceptance-hardening-check.log`、`acceptance-hardening-harness.log`、`acceptance-hardening-release.json` 和 `acceptance-hardening-validation.json`。这些是工程验证及未通过门禁记录，不能代替W09真实业务验收。

## 后续推进：恢复 Harness 平台统一入口

Harness 重新拥有 `/` 根页面；DeepTacit 通过 `deeptacit` 主面板和侧栏“DeepTacit 工作台”内嵌，既有 Superagent 管理面板入口改名为“运行管理”。业务表单通过同源 iframe 复用，内容路由为 `/tacit/workbench`，共享原宿主、认证和领域 API；没有新增业务执行器或模型调用入口。

`/tacit` 定位到平台内的业务面板，原根路径的 case/result/run 链接由客户端在平台内解析，历史同 ID 的数据库选择继续保留。保存、审阅及业务导航留在内容面板，顶层地址记录当前案件以支持刷新。白名单链接契约禁止任意外站/API 页面作为嵌入目标；材料页仍禁止脚本，仅允许同源平台嵌入。

案件页增加主／调查／核验 Session 链接，经原 Harness 会话目录校验和 workspace 导航打开。运行管理概览修正“发送人名单为空即不能接纳任何任务”的错误假设：没有发送人名单策略的领域来源使用自己的案件授权；原有名单来源的告警检查保留。

验证：1251项 Vitest + 126项领域回归，共1377项测试、零跳过，类型检查与构建通过。固定版本 Harness 子进程验证根页面、认证后的表单保存、同源嵌入、五类输出、独立核验、发布、中断/原图恢复、人工停止及看门狗恢复通过，且仍拒绝把本地 Responses 替身算作真实验收。实际浏览器确认侧栏、案件、原根链接、刷新定位、主 Session 和运行管理可用；截图为 `platform-workbench.png`。

4322 已更新；旧4321保持运行。真实试点仍只有原先一次429调用，没有新增真实模型请求、调查任务或发布成果。新验证记录为 `platform-integration-check.log`、`platform-integration-harness.log`、`platform-integration-host.json` 和 `platform-integration-validation.json`；真实业务验收与最终切换继续保持未完成。

## 后续推进：工作台视觉与 Harness 对齐

共享工作台取消旧独立页面的固定浅蓝背景、大字号、彩色引导卡和方形蓝色按钮，统一使用 Harness 的主题变量、紧凑字号、低对比边框、圆角表单及主按钮。入口、案件、材料、审阅和只读历史共用一份样式。业务列表显示当前案件；窄屏自动改为单列。原表单字段、提交契约与领域执行链路保持不变。

父面板在同源内容加载后同步已解析的主题变量，并观察平台主题和字体设置的变化；导航与卸载时释放观察器。内容页继续禁止脚本，没有新增消息命令或执行入口。旧历史页面也移除了无效的脚本引用。

验证：`pnpm check` 通过，1252项 Vitest + 126项领域回归，共1378项、零跳过，类型检查和构建通过。实际浏览器验证深色→浅色→恢复原“跟随系统”设置、案件导航和材料区域；420px窗口下内容宽349px、无横向溢出，测试后恢复默认窗口。截图为 `workbench-harness-dark.png`、`workbench-harness-light.png`、`workbench-harness-narrow.png` 和 `workbench-harness-case.png`。

4322 已重启应用新构建；旧4321未修改。本轮没有发起外部模型调用，既有429等待仍保留。真实业务评测和最终切换仍未完成；本轮按用户新增要求先完成视觉对齐，固定业务评测工具尚未实施。

## 后续推进：共享运行时业务评测与发布门禁 v3

新增只读 `tacit:evaluate`，复用纯业务基准契约并直接读取共享 Store 的一致性快照；不启动旧 Run、模型调用或调度。固定“集成电路—生产”8项工程候选断言、29个原始文本/图片/链接锚点，涵盖多轮上下文、流程归属、图文关联、更正和必要追问。候选尚未由业务人员核定；没有代填参考答案核定、人工通过或专家确认。

工具生成当前发布/证据核对清单及空白逐项评判表。评判必须绑定实际发布项、全部固定证据、人工理由、身份和时间；不能以关键词命中、总通过标签或删去失败项验收。代码、基准、账本、读取、原件、成果或失效变化后旧评判无效。prepare 要求新目录，避免覆盖已有人工记录；评测内容不得进入调查输入。

发布清单升级为 acceptance.v3，必须提供 suite/review 文件及摘要；门禁每次重读原件与数据库，重新计算语义评测，并核对业务验收人与评判人一致。v1/v2 清单不允许激活。集成电路试点不能用改写断言的副本绕过固定场景。共享只读快照逻辑抽到 audit.ts，保留原 stateDigest 的记录顺序。

验证：`pnpm check` 通过，1278项 Vitest + 126项领域回归，共1404项、零跳过，类型检查和构建通过。固定版本 Harness 子进程通过独立调查/核验、主 Session 发布、中断/原图恢复、人工停止及看门狗恢复；本地 Responses 替身依旧被真实门禁拒绝。测试包括已更新附件摘要仍不能绕过人工失败、原件/证据变化使旧评判失效、跨案件与重复项拒绝、链接凭据遮蔽及评测不写库。

实际隔离试点评测包 `.artifacts/tacit-ic-business-evaluation-20261105/` 已生成：29个锚点全部匹配，8项待评判，基准待核定，实际发布0。prepare 退出0；check 与发布门禁均按预期退出2。真实试点仍只有既有1次429调用、0个调查/核验绑定，没有新增外部请求。4322和旧4321保持运行，本轮为离线工具开发，无需重启页面服务；最终切换未执行。

证据：`business-evaluation-check.log`、`business-evaluation-harness.json`、`business-evaluation-assessment.json`、`business-evaluation-release.json`、`business-evaluation-validation.json`。当前 validation.json 记录本轮结果，前一轮浏览器证据保存在 validation-before-business-evaluation.json，未将历史截图伪作本轮重新验证。W09仍需成功真实Responses、真实图文/链接调查、人工业务评测及最终停写迁移验收。

## 浏览器反馈修复：文件分析入口与品牌

用户报告“分析文件和附件”按钮点击无变化。复现确认：链接能跳转，但共享宿主把调查地址渲染为同一业务首页，使用户看到相同顶部内容。现在调查地址使用独立页面，明确显示当前业务、目录输入、调查进度、Session入口及固定材料/审阅；无案件时显示选择入口，未知案件继续拒绝，只读模式不提供写表单。调查提交后留在调查页进度位置，返回链接保留当前案件。

按用户标注将侧栏名称改为“工作台”，通过 Harness sidebar.brand.mark/name 槽替换左上角品牌为 DeepTacit。新矢量标志由三个证据点与D形结构组成，继承当前主题颜色，工作台入口复用同一标志。专用bundle禁用默认品牌插件，保证单一槽所有者；没有修改第三方依赖文件。新建会话与侧栏收起行为仍由 Harness 管理。

验证：完整 `pnpm check` 通过，1278项Vitest和126项领域回归，共1404项、零跳过，类型检查与构建通过。回归沿实际CTA目的地址检查独立调查页、返回业务、无案件选择、未知案件与只读拒写；bundle测试检查默认品牌退出。实际浏览器从业务页点击CTA后，独立文件分析页标题、目录表单和进度可见，新品牌与“工作台”名称可见。

4322已重启更新，旧4321未修改。没有发起模型请求或提交调查；既有429记录保持，真实业务验收仍未完成。记录为 file-navigation-branding-check.log 和 file-navigation-branding-validation.json；前一轮离线评测包绑定旧代码摘要，需要正式评判时重建，不改写其旧摘要。

## 侧栏图标与排序调整

按用户参考图，工作台独立采用2×2四圆点矢量图标，左上角DeepTacit品牌标志保持独立。侧栏固定按工作台、运行管理、自动化任务、插件排列；自身入口使用明确order，插件入口通过Harness原生槽优先级调整位置，复用原图标、名称与目标，不改第三方包或页面DOM。
