# DeepTacit 部署、迁移与恢复

## 可安装插件验证

`pnpm check` 后，用 `pnpm plugin:pack --output <新目录>` 生成并审计 tarball，再用 `pnpm plugin:smoke --package <tarball> --output <新目录>` 在全新隔离 Harness Profile 验证安装、宿主认证、工作台、停用/启用、优雅停止和重启。smoke 必须使用新状态和空材料目录，不连接真实试点，也不启动 4322 开发宿主。完整边界和验收记录见[可安装插件迭代 1](deeptacit-plugin-iteration-1.md)。

正式安装由目标 Profile 的 `plugin add <tarball>` 完成，并在其 patch 中为 `dsh-superagent` 配置绝对 `stateDir` 与 `inputRoot`。该 Profile 的 WebServer 和认证是唯一 HTTP/身份边界；插件不得禁用宿主官方品牌、改写宿主静态资源或启动第二个 WebServer。不要把 token、根目录 `.env`、浏览器配置或 Cookie 放进报告。

## 开发宿主隔离验证

`pnpm tacit:host --state <新目录> --port 4322 --input-root 业务数据 --watchdog` 仅用于开发、故障复现和迁移演练。宿主预置固定 Harness 私有 profile、领域工具与主/执行 Session 提示词，无 GitHub 配置、worktree 或编码 CLI 依赖。`--dump-config` 只输出配置，`--help` 查看参数。

启动日志含本机认证地址。登录后以 Harness 根页面 `/` 为统一入口，侧栏“工作台”处理业务，“运行管理”查看共享调度；会话和插件配置继续使用平台原有入口。

`/tacit` 现在跳转到平台的 DeepTacit 面板，`/?tacit=<工作台相对地址>` 支持定位案件、固定成果和历史记录。原根页面 `/?case=...`、`/?result=...`、`/?run=...` 由客户端在平台内解析；`/investigation`、`/demo` 兼容入口也进入平台。若多个数据库有相同 ID，会要求选择数据库，不能猜测。原 `/result.md`、`/result.json` 下载链接继续保留。

业务面板通过同源 iframe 复用原有表单和历史页面，内容路由为 `/tacit/workbench`；它共用 Harness WebServer、认证和领域 API，不是独立服务或第二个执行器。保存、审阅和业务内导航留在内容面板，顶层地址同步当前案件以便刷新恢复。内容页禁止材料脚本和外站嵌入，仅允许同源平台承载。任务中的主／调查／核验会话链接通过 Harness Session 目录检查和原生导航打开；没有会话时显示可解释错误。

工作台与历史页面使用 Harness 的背景、文字、边框、按钮、字体和圆角主题变量；父面板将已解析的变量同步到同源内容文档。修改平台外观时无需刷新工作台，深浅色随平台即时更新。表单仍由原服务端处理，材料页面不运行脚本。直接打开内容地址时使用随系统变化的备用配色；平台内以 Harness 的主题设置为准。

外部看门狗只检查进程/HTTP存活，三次失败后有界重启；不会因业务歧义或模型额度错误重启。SIGKILL 后会等待原共享状态锁约30秒的失效窗口，不强抢活锁。人工 SIGTERM/SIGINT 停止父进程会转发给子进程并禁止自动拉起。新隔离宿主的审计、Harness profile 和启动 patch 位于状态目录相邻的 `<state>.host/`，其中审计为 `supervisor.json`；插件状态目录由生命周期服务初始化。发布检查仍能读取历史状态目录内的旧版审计。

## 迁移与对账

1. 工程演练可用在线一致性备份：`pnpm tacit:baseline --state <旧状态树> --output <新备份目录> --materials 业务数据`。每个库单独一致；最终切换前必须停止全部旧写服务，再生成最终备份。
2. `pnpm tacit:migrate --source <冻结库> --identity <稳定快照ID> --dry-run`。需要原生材料/成果时增加 `--namespace <稳定业务命名空间> --blobs <备份根目录>`。dry-run 不打开目标。
3. 去掉 dry-run、加 `--state <新共享状态>` 进行导入。状态目录不能同时有运行宿主；迁移工具取得原宿主同一目录锁。
4. 同一 namespace 可关联对应案件库和执行库；其他历史来源必须使用不同 namespace。稳定数据库 identity 对应一个冻结快照；变更源库需新 identity，不能把变化吞成重复导入。
5. 对账所有表数量、主键、行摘要、原件哈希及关联。旧行完整进入只读归档；案件、粘贴来源、人工/模型原成果、调查输出、原件和审阅有显式原生映射。任务、租约与旧活动 Run 不导入为新任务。
6. 重复执行应新增零行、零修订。原件缺失、哈希变化、历史冲突或不支持表都阻止迁移。报告在本地保存，不把人工旧成果认作新 Harness 产出。

## 离线业务评测

固定集成电路试点评测见 [evals/README.md](../evals/README.md)。它只读共享 Store，不调用模型、不推进任务、不回写知识。人工答案不得放进 `业务数据` 或宿主状态目录，也不得作为调查材料导入。

```sh
pnpm tacit:evaluate --state .artifacts/tacit-refactor-host --mode prepare --output .artifacts/ic-evaluation-new
pnpm tacit:evaluate --state .artifacts/tacit-refactor-host --mode check --review .artifacts/ic-evaluation-new/review.json
```

prepare 要求全新输出目录，生成当前材料/成果核对清单、空白评判表和未通过原因。仓库基准目前为 `candidate`；由业务核定人实际核读后，将核定副本的 baseline.status 改为 business_reviewed 并填写 reviewedBy，通过 `--suite <核定副本>` 重新 prepare。不能代填核定或通过记录。review 必须逐项记录实际人工判断、理由、全部固定证据 ID 及具体成果项，不能只填总分或删除失败项。

check 每次重读当前库和原件，退出0表示通过，退出2表示待评判、失败或阻断。代码、基准、账本、原件、成果或反证变化后旧评判失效，需生成新包并重新核读；不通过修改摘要把旧评判移植到新快照。评判为本地自报身份，不代写领域专家确认。输出目录不会覆盖已有评判表。

## 发布与统一切换

`pnpm tacit:release --state <目录> --mode check --evidence <验收清单> --output <门禁报告>` 是只读检查，失败退出码2。`--mode activate --actor <操作员> --reason <原因> --evidence <清单>` 仅在取得独占目录锁并通过门禁时解除只读标记。工具不自动停止旧服务、不恢复旧快照、不代替人工业务验收。

验收清单 schema 为 `deeptacit.acceptance.v3`，需要当前 sourceDigest、stateDigest、四条 category（architecture/business/reliability/migration）的 passed 记录、actor、details、artifacts（相对清单的路径和 SHA256），以及实际旧写进程停止记录 legacyWriters（pid/stopped）。先运行 check 获取摘要。所有附件哈希必须匹配，记录的旧 PID 必须确已退出；PID复用会保守阻止切换。该清单是操作员的署名验收记录，不是密码学签名，也不能自动证明业务语义。

必填 `businessEvaluation`：`suite` 与 `review` 各为 `{path, sha256}`，路径相对验收清单。工具校验文件摘要，并从当前共享数据库、原件和代码重新生成评测快照、重新判断；不接受保存的 `assessment.json` 中的通过标志。集成电路试点必须沿用仓库固定的8项断言与29个原件锚点；业务人员可核定基准副本，不能删除或改写断言来绕过验收。语义评判人必须与四类验收中的 business actor 一致。

必填 `pilot`：`caseId`、`publicationIds` 和 `coverageGaps`。默认检查集成电路试点案件 `ic-production-shared-runtime-validation`；检查其他演练案件必须显式传 `--case <ID>`，activate 时也需一致。publicationIds 必须等于案件当前全部 Agent 发布修订。每个未读/不完整材料及链接，须在 coverageGaps 中按门禁报告的 requiredGapIds 填写 `{id, reason, impact}`，由业务验收 actor 对原因及影响负责；报告只输出链接摘要标识与原文位置，避免把 URL 中的访问凭据复制到验收报告。

硬门禁逐案、逐发布修订检查：规范领域事件 → Trigger → Ticket → Assignment → 独立调查/核验 Session → 成功 Responses 工具调用 → 对应候选和逐项核验 → 主 Session 发布。调用必须记录原生 network 传输、返回摘要、结算时间、工具名称和工具续传，且发生在该 Assignment 与领域修订的时间范围内。跨案件拼接、注入 HTTPS 替身、旧调用缺传输归属、仅返回文本、过期输入、反证失效和缺少独立原文读取均不能通过。原件文件必须存在且摘要一致。

含图片的试点至少需要一个原图由调查者和核验者的真实 Responses 调用分别发送；原图读取收据或 OCR 不代替实际图像输入。含链接的试点至少需要一项链接已取得完整快照、并通过领域读取工具读取内容。其他访问或解析缺口须逐条说明，不能将下载成功当作内容已读。四类人工评测报告仍负责语义正确性、覆盖的重要程度以及固定业务场景是否达标；这些机器检查不替代参考答案评测。迁移历史、无未处理未知请求及宿主停止条件继续保留。

v1、v2 清单不再允许激活。旧调用原始审计保留；没有 transport/result 元数据的历史成功调用不追补成“真实调用”，需新版本实际执行产生记录。stateDigest 现在包含读取收据、原始 Trigger/Ticket、领域事件、失效、授权、预算、链接访问和主 Session 身份；这些记录变化后需重新验收。

正式切换顺序：停止旧写入 → 结束/取消旧任务 → 最终一致性备份 → 最终迁移和对账 → 停止新验证宿主 → 更新验收记录 → 发布门禁 → 启动新宿主核查页面和配置 → 开放写入。旧数据库与原件只读保留。不能依据中间测试通过提前切换。

## 只读降级与恢复

1. 给共享宿主父进程发送 SIGTERM 并确认退出。
2. `pnpm tacit:release --state <目录> --mode read-only --actor <操作员> --reason <原因>`。
3. 重启共享宿主；案件/历史可读，领域写入与模型调用被阻止。原有新知识和调用审计保留。不得由工作台“恢复”按钮绕过发布检查。
4. 修复后重新完成相应验收；停止宿主，使用 activate 门禁解除只读。设置中的全局暂停仍需人工确认后解除；不自动恢复被人工停止的任务。

备份校验：`pnpm tacit:restore --backup <备份目录>`。恢复演练增加 `--destination <全新目录>`，验证清单、数据库完整性/表摘要和全部原件摘要后，用临时目录完成恢复。禁止覆盖现有目录，失败清理临时目录，绝不启动旧写服务。新系统已有写入时不能用旧备份覆盖；旧版本写兼容性不在该恢复工具承诺范围内。

## 常见等待

- **429原因未知/额度/认证**：查看案件调用 diagnostic，修复账户或配置后用 recheck-provider 显式解除相应配置代次等待，再由原 Engine 允许的人工重试继续。不要连续请求探测额度。
- **429限流及过长等待**：错误解析同时检查网关包裹的 `code` 和 `type`，以可识别的限流类型分类；不能将 `rate_limit_error` 直接解释为余额不足。`retryAfterCapped=true` 表示提供商等待时长超过24小时诊断上限，86400仅为截断记录，不是实际恢复时间；这类等待须核对账户后显式解除，不能按截断值定时重试。旧等待记录通过同配置代次的最近拒绝调用保守识别，查询不修改历史。
- **更新根目录 Key**：宿主在启动时读取 `.env`。先确认没有在途请求，备份后停止外部 supervisor，再重启同一宿主加载配置；不要只杀 Harness 子进程触发看门狗恢复旧配置。Key、模型和端点参与配置代次计算，新 Key 不继承旧代次等待；原 Engine 恢复正在执行的会话后，不要重复提交 retry。通过原会话的网络调用结算和工具续传确认恢复，模型目录 HTTP 200 本身不构成推理成功。
- **结果未知**：核对提供商账单/状态；retry-unknown 仅授权另一次付费尝试，原预留保留。不能伪记成功或免费。

管理员通过 `POST /tacit/api/task` 的 `resume` 操作显式恢复人工停止的原 Ticket，需提交案件、Ticket 和恢复原因。共享 Engine 重新校验原 Mandate，保留停止记录和已结束 Assignment，复用原 Harness Session。自动唤醒、看门狗和普通 retry 均不能恢复人工停止的任务。对仍开放且等待的任务，可用 `continue` 通过原 Input 投递链路提供修复事实或操作说明；这不解除未知计费、扩大案件范围或替代模型核验。

已由 Agent 完成的 Skill 编制任务也可显式 `continue`，用于修复上下文读取等工程问题后补做同一请求。入口校验当前请求、授权、原材料快照及该 Session 产生的确切当前候选，再由原 Engine 新建 Assignment 并续接原 Harness Session。请求被替代、材料变化、授权撤销、跨案件或人工停止均拒绝。旧候选和核验不改写；有实质修改时仍须产生新候选，重新进行独立核验和评测，不能继承旧版通过结论。

图片原件摘要与 Harness 规范化附件摘要分别保存。`tacit_image` 校验原件后，记录本 Session、输入快照、材料摘要与规范化附件的关联；覆盖和规则核验只在成功调用确实携带相应附件且关联早于调用时认可送达。附件送达不等于细节可读或业务结论通过。历史记录缺少关联时须重新读取图片，不能自动回填成已核验。

不可变候选的完整分页在单次模型请求中保持可见，不受最近八个工具结果窗口淘汰；同摘要、视图的重复页只有在后续精确页已覆盖时才压缩。不得以跨修订页面拼接补齐缺口，持久会话及原读取记录保持不变。
- **预算耗尽**：读取案件 budgets 的 digest，经 /budget 提交有理由的 CAS 调整；不清零历史账本。
- **原生图片未启用**：工具报告视觉缺口。OCR只产生候选文本；启用支持图像的服务路由并完成真实图片验收后才可关闭视觉门禁。
- **链接需登录/不可访问**：记录缺口和影响；授权人处理后通过 refresh-link 显式允许新尝试，旧快照和访问预算保留。
- **输入已变化**：旧 Session 不得覆盖新知识。通过材料事件为相关事项建立当前输入的新分配；反证候选需独立核验。
