# DeepTacit

DeepTacit 从业务目标、原始聊天及关联材料形成可追溯的事项理解、工作知识、成果草案、必要追问和证据记录。它基于 superAgent 编排任务，使用 DeepSeek Harness 执行 Agent。正式插件包名与插件标识统一为 `deeptacit`，界面名称为 DeepTacit；旧 `dsh-superagent` 仅作为历史数据与会话兼容标识。

主要交付正在转向可装载的业务 Skill，上述知识与证据作为生成、核验和持续更新 Skill 的内部基础。已接入共享宿主的技能编制、确定性草案打包、原生 Harness 隔离消费者及工作台试用；已增加独立规则核验、冻结用例与成对行为评分；真实模型和业务试点验收、人工核定及正式发布仍待完成，见[技能实施记录](docs/tacit-skill-implementation-status.md)。

新编制链路以有证据的结构化业务规程为共同依据，生成 `SKILL.md`、条件与分支模型、证据版本和路径评测要求。支持明确的等待、升级与完成标准；逐项规程核验和路径行为评测沿用 superAgent/Harness。历史包继续可读，新发布须重新通过门禁，见[业务规程设计与迁移](docs/tacit-operating-procedure.md)。

这是研究原型。当前处于执行架构重构验收期，旧服务尚未统一切换；真实 xAI Responses 调用返回 429，不能将协议测试视为业务验收通过。实施证据与未关闭门禁见[重构实施记录](docs/tacit-refactor-implementation.md)。

## 从工作台开始

宿主工作台以“一句话委托 → 自主推进 → 成果审阅”为入口。直接描述业务目标，可同时粘贴文件位置、网页或视频链接；系统生成事项和内部任务，在本次委托范围内衔接调查、独立核验、Skill 编制和隔离试用。无需逐阶段点击按钮。没有可用来源时只澄清下一步所需位置或权限，不要求用户先讲完整业务答案。

概览包含对话、当前工作和成果：可以纠正目标，查看实际动作、最近活动和等待原因，阅读或下载成果及 Skill；图谱、证据和版本按需深入。提交委托或发送补充会授权范围内的 AI 工作并计量；浏览、查看原件、搜索和刷新不会调用 AI。暂停只停止新工作，在途请求和历史记录保留；正式发布仍需原门禁和人工批准。持续来源另行核实官方身份、权限及覆盖，不保证飞书全部历史。见[对话委托使用说明](docs/tacit-conversational-guide.md)；原有专业操作见[历史操作与复测卡][workbench-guide]。

[workbench-guide]: <docs/tacit-workbench-guide-0.3.6.md>

## 飞书私聊接入

DeepTacit 可以把允许用户的飞书私聊交给主 Agent，并把主 Agent 的答复发回原私聊消息。该链路复用共享 Source、Policy、Engine 和持久化 Outbox，不启动第二套收件或调度服务。

接入时需要：

- 为飞书应用启用机器人，订阅 `im.message.receive_v1` 事件，并使用仅机器人身份的 `lark-cli` 配置。
- 在 DeepTacit 的飞书 Source 中填写 CLI 路径、启用 Source，并打开“接收私聊”（`directMessages`）。
- 在 Policy 的飞书允许名单中添加可发起请求的用户 `open_id`（`ou_...`）。未列入的用户不会进入主 Agent。

主 Agent 可以直接回答当前消息内就能安全解答的问题。回答与已处理决定在同一事务中持久化，重启或重复调用不会重复发送。需要读取业务材料、调查、独立核验或执行的请求不会被私聊自动扩大为案件授权；主 Agent 会引导用户到 Workbench 建立案件和材料范围。私聊回复作为普通消息发送，群聊回复仍保持在原话题中。

## 运行与验证

需要 Node.js 22.19+ 或 24+、pnpm；DOCX 等解析使用 Python 3，macOS 图片 OCR 使用 Swift/Vision，PDF 使用 Poppler，其他系统图片 OCR 使用 Tesseract。Harness 固定为 `0.2.1-alpha.2`。

```sh
pnpm install
pnpm check

# 构建并审计可安装 tarball
pnpm plugin:pack --output .artifacts/deeptacit-plugin-package

# 在全新隔离 Harness Profile 中从 tarball 安装，验证宿主认证、
# 工作台、停用/卸载/重装、重启与数据保留；只使用新状态与空材料目录
pnpm plugin:smoke --package .artifacts/deeptacit-plugin-package/deeptacit-0.3.6.tgz
# 可加 --upgrade-from <旧版.tgz> 验证升级

# macOS：使用已安装的 Harness 桌面版和 Chrome，真实浏览器点击完整 Web 工作台
# 在全新隔离 Profile 中运行；仅合成材料，暂停执行器并用本地拒绝网关防止模型调用
node scripts/tacit-plugin-browser-smoke.ts --package .artifacts/deeptacit-plugin-package/deeptacit-0.3.6.tgz
```

托管模型的 `modelTimeoutSeconds` 默认 0，表示不设置请求时长拦截；需要时可配置为 15–300 的整数。显式配置的限制覆盖附件准备及整段异步响应，不是 token 预算或流空闲计时器。它可通过宿主原生表单热更新，但每次操作在准备时冻结限时：后续配置只影响下一次准备的调用，不能伸缩已准备或在途请求的 deadline、预留或未知费用。真正的模型身份、凭据引用与授权字段不是热参数；当前宿主原生表单不支持修改这些字段，界面只读，须停用后在 Profile 用户配置层调整再重启。每次请求会保留安全错误分类、阶段与实际耗时，但未知计费仍保持保守预留且禁止自动重试。上下文整理只改变临时请求：材料与区域索引分页，旧导航结果可被明确标注的摘要替代，较旧图片未附送时必须显式说明；持久会话、原图、读取凭据、原文证据及原生工具回放不删除。

新的对话委托沿用当前不设经济拦截的策略，以 `mode: 'meter-only'` 计量全部成功用量、未知预留和估价，不按调用数、token、累计时长及估算费用上限拒绝新调用。历史及专业入口的案件保留原预算模式；变更已有模式仍须明确授权和审计 CAS，不能通过新委托隐式切换。原数值上限保留供审计和恢复。资料访问边界、模型账户限制和未知调用恢复约定继续有效，委托不会自动恢复暂停或未知费用任务。工作台显示当前案件的实际模式。

界面修复验收不能只看单元测试、HTTP 状态或插件 `active`：必须实际操作受影响的表单，检查可见状态、发出的请求、成功跳转和失败重试，并保存截图与验收报告。浏览器脚本使用与桌面相同版本的完整 Harness HTTP 壳；不等同于已操作用户正在使用的 Electron 窗口，也不证明真实业务模型成果已完成。

正式插件安装在既有 Harness Profile 中，复用该 Profile 的 WebServer、认证、Session、LLM 与凭据服务；它不启动 DeepTacit 专属端口或第二套登录。全新安装的状态默认由宿主管理在 `$DSH_HOME/plugins/deeptacit`；改名升级会原地复用已识别的 `$DSH_HOME/plugins/dsh-superagent` 旧数据，若两处都有独立数据则拒绝自动选择，Profile patch 只需配置只读材料 `inputRoot`；绝对 `stateDir` 仅保留作开发或隔离测试覆盖。进入当前 Harness 页面后选择侧栏“工作台”；“运行管理”查看调度与任务。插件保留宿主官方品牌，只注册自身面板和配置页。停用与卸载保留数据，离线导出或显式清除使用 `deeptacit-data`；清除要求插件已停用并逐字确认绝对状态目录。

下面的独立共享宿主仅用于开发、故障复现和迁移演练，不是正式插件的安装入口：

```sh
pnpm tacit:host --state .artifacts/tacit-shared --port 4322 --input-root 业务数据 --watchdog
```

开发宿主需要打开其日志中的本机认证地址。`/tacit` 会定位到平台内的业务面板，根路径保留 Harness 界面；不得把旧状态目录直接交给新宿主，也不得让开发宿主与已安装插件同时打开同一状态目录。

`inputRoot` 是默认只读资料范围。用户在委托或信息来源表单中明确提交的本机绝对目录，使用该事项独立的只读授权，无需搬入默认目录或修改启动参数。授权固定真实路径和文件身份，不能跨事项借用；单文件不会授权父目录。符号链接、路径替换、事项停止和授权撤销仍受检查。Agent 与材料正文不能自行扩大此范围。

正式插件配置只保存 `modelCredentialRef`，每次 provider 操作通过 Harness 凭据服务解析一次，不缓存密钥，因此轮换在下一次操作生效；缺失凭据错误不包含旧值。独立开发工具仍可读取根目录被 Git 忽略的 `.env` 或环境变量，具体字段见 [.env.example](.env.example)。xAI 固定走 Responses。密钥不进入聊天、版本库、插件包或迁移报告。所有插件推理从 Harness LLM 接口发起；没有模型配置时仍能访问工作台与保存的领域记录。只有显式启用原生图片输入的配置才可发送图片；OCR 不等于原生视觉核读。RBAC 与人工签署身份仅证明当前 Harness 本地 Profile 操作员会话，不代表企业用户或具名个人。

```sh
# 使用本地 Responses 替身验证实际 Harness 进程；不代表真实模型验收
TACIT_SMOKE_INTERRUPT=1 pnpm tacit:smoke

# 备份、迁移和恢复命令的具体用法
pnpm tacit:baseline --state <旧状态树> --output <新备份目录> --materials 业务数据
pnpm tacit:migrate --source <冻结数据库> --identity <稳定快照标识> --dry-run
pnpm tacit:restore --backup <备份目录> --destination <全新恢复目录>
pnpm tacit:evaluate --state <新宿主状态目录> --mode prepare --output <全新评测目录>
pnpm tacit:release --state <新宿主状态目录> --mode check
```

恢复工具只写入全新目录，不启动服务。迁移、发布和只读降级见[运维手册](docs/tacit-refactor-operations.md)。试点命令 `pnpm tacit:pilot` 只向已运行的共享宿主提交案件，不能启动独立执行器。

## 架构与文档

- [企业信息源试点安装与演示](docs/enterprise-source-pilot.md)

- [可安装插件迭代 1 实施与验收记录](docs/deeptacit-plugin-iteration-1.md)
- [插件迭代 2：Harness 凭据、身份、结构迁移与保留数据](docs/deeptacit-plugin-iteration-2.md)
- [插件迭代 3：配置与运维体验](docs/deeptacit-plugin-iteration-3.md)
- [重构计划与固定决策](docs/tacit-superagent-refactor-plan.md)
- [实施记录、迁移矩阵与验收状态](docs/tacit-refactor-implementation.md)
- [领域接口与运行约束](docs/tacit-refactor-interfaces.md)
- [固定业务评测集与人工核对流程](evals/README.md)
- [部署、迁移、恢复与故障处理](docs/tacit-refactor-operations.md)
- [共享组件代码索引](docs/007-architecture.md)

原材料、证据、知识和页面相关文档仍保留。编号文档中的 GitHub、编码提示词和原独立执行层说明属于历史背景；当前启动方式、职责和发布门禁以以上重构文档为准。仓库不提供 coding/tacit 双产品模式。

[MIT](LICENSE)

### 本机启动与登录恢复

双击项目中的 `打开 DeepTacit.command`，或运行 `pnpm tacit:open`。入口复用当前服务并完成 Harness 原生登录，服务离线时才启动原有 supervisor；不需要从日志复制 Token。仅检查可用性可运行 `pnpm tacit:open --check --no-start`。登录恢复不会继续已停止事项或授权未知费用调用。
