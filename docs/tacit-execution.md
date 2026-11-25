# deepTacit 业务调查执行层

实现日期：2026-11-04。业务执行、来源证据、知识修订由 deepTacit 管理；Harness 是可选的调查阶段运行时。既有粘贴文本分析、人工结果与独立演示保留。

**当前验收边界：核心执行路径和离线测试已实现，原始材料采集已实跑；真实模型和受限外链的完整试点验收尚未完成。** 不应据此宣称九项任务全部通过业务验收。

## 启动与使用

需要仓库依赖、Node 22.19+ 或 24+、Python 3。DOCX/XLSX 解析只使用 Python 标准库。macOS OCR 使用本机 Swift 编译器及 Apple Vision；其他平台需要含 chi_sim/eng 语言包的 Tesseract。PDF 文字层需要 pdftotext，扫描页图需要 pdftoppm（默认最多前20页）。依赖缺失会记录为不可读，不会标为已解析。

    pnpm install
    pnpm tacit --project ic-production --state .artifacts/tacit/ic-live --port 4322 --input-root 业务数据

1. 在工作台建立事项、目标与适用范围。
2. 打开 /investigation，选择事项，提交允许目录内的原始资料目录。
3. “采集与解析”不需要模型密钥，只生成来源、解析、读取和缺口记录；没有业务结论。
4. “完整模型调查”读取本机 .env 或环境变量中的模型配置，将派生材料发送至已配置的模型 API。页面展示服务商、模型和实际请求地址。密钥不进入浏览器表单或调用日志。
5. 默认运行有界业务工作流；选择 Harness 后，调查阶段使用一个 Agent 和受限材料工具。随后由确定性阶段控制结构化分析、综合、校验和发布。
6. 页面显示阶段、调用预算、实际读取范围；支持停止和检查点续跑。业务状态确认必须通过逐条审阅，不随普通反馈自动升级。
7. 从已有成果页面提交目录形成增量运行，保留基线、旧结果、知识修订、成果与追问差异。
8. 纯采集结果也能作为增量基线；在“材料检索与调查准备”中按原文、类型和覆盖状态检查材料，并选择沿用快照、重读缺口或重新读取关联材料。沿用记录保留原访问时间，失败重读不覆盖旧的可读快照。详见[材料工作台优化](tacit-optimization-v3.md)。

### 模型服务商配置

兼容原有 DEEPSEEK_API_KEY / DEEPSEEK_MODEL，默认地址为 https://api.deepseek.com。
也支持 XAI_API_KEY / XAI_TEXT_MODEL / XAI_API_BASE，xAI默认使用 Responses API，缺省地址为 https://api.x.ai/v1/responses；自定义地址则发送到该网关的 /responses。
通用兼容服务使用 LLM_PROVIDER=compatible、LLM_API_KEY、LLM_MODEL、LLM_API_BASE。
LLM_API_PROTOCOL 可指定 responses 或 chat；xAI可用 XAI_API_PROTOCOL 覆盖默认值。当前xAI使用responses，原有DeepSeek和其他兼容服务默认chat。协议错误时不自动切换或回退。
LLM_PROVIDER 可显式指定 deepseek、xai 或 compatible；未指定时优先选择通用Key、非空DeepSeek Key、xAI Key。通用 LLM_* 配置覆盖对应字段，环境变量覆盖同名 .env 字段。

API地址可填基础地址或完整 /responses、/chat/completions 地址，程序按所选协议规范化后缀；远程地址必须使用HTTPS，不能包含账号、密码、查询参数或片段。本地模型允许回环HTTP。
两个工作台均使用同一配置；来源记录保留实际服务商、模型和端点，不把其他服务标为DeepSeek。XAI_VISION_MODEL当前不启用图像输入，图片仍经本机OCR处理。

默认token单价沿用原有估算参数，更换服务商后需按实际价格调整Run预算；估算费用不等于网关账单。HTTP拒绝记录状态码及白名单诊断（错误码、请求ID、Retry-After），不保存原始错误正文、不自动重试；HTTP 5xx、网络中断或响应不完整仍视为结果未知。

固定输入上限为每文件40MB、目录总计500MB、最多2000项；不跟随符号链接。原件复制为内容寻址快照，保留哈希及路径，不修改业务原件。ZIP膨胀、XML实体、子进程时间及输出均有限制。

## 真实试点入口

下面命令必须使用新的状态目录。它从原始目录启动，不导入此前 Codex 整理的结论：

    pnpm tacit:pilot --input 业务数据/聊天记录 --state .artifacts/tacit/ic-fresh-collect --mode collect
    pnpm tacit:pilot --input 业务数据/聊天记录 --state .artifacts/tacit/ic-fresh-model --mode model --runtime harness

第二条需要已配置模型 Key。结果、完整派生输入、读取记录、评估报告分别保存在状态目录中的 result.json、result.md、evaluation.json。评估明确区分真实网络调用与注入测试传输；词项命中不是语义验收。候选评估基准在 tests/fixtures/tacit/ic-baseline.json，尚未被业务核定。

本轮新工作区采集结果：

- 11 份 DOCX、125 张唯一图片、43 次超链接关系。
- 124 张图片产生 OCR 候选区域，1 张未取得有效文字；全部图片仍按局部/不可读标记。
- 识读结果包括“起草时自行选择参与验收人员”和“中测修调 S-0077”等文字，保存了原图及区域坐标；图形连线与批注语义仍需核读。
- 模型调用0次。外链权限缺口被保存，没有使用 Codex 的浏览器结果替代实际读取。
- 证据目录：.artifacts/tacit/execution-v1/pilot-raw-2。业务原件未修改。

## 外链读取与授权

首批有飞书 Wiki → 文档对象解析、Docx 分页块、电子表格单元格、白板节点，以及飞书/金山独立浏览器快照适配器。

官方接口 Token 仅从服务端环境变量 TACIT_FEISHU_READ_TOKEN 提供，所需文档授权由用户建立；不读取聊天中的账号密码。启动时加 --read-browser 可允许独立浏览器读取。使用系统 Chrome，必要时通过 TACIT_CHROME 指定可执行文件。

需要登录时，先停止使用该浏览配置的读取任务，再运行：

    pnpm tacit:login --state .artifacts/tacit/ic-live --url '<本次材料中的飞书或金山链接>'

用户在独立浏览器中完成登录后关闭窗口，读取任务再使用同一配置。登录工具不会读取、填写聊天记录中的凭据。服务不发送消息、不操作生产流程。

链接限定为已发现来源链、允许的 HTTPS 域名和公网目标；官方接口使用固定主机、GET和拒绝跳转。自动浏览器屏蔽非GET/HEAD/OPTIONS请求，保存可见DOM与首屏截图。该限制可能使依赖POST读取的页面无法加载，必须记录缺口。

**金山虚拟表格、动态画布、折叠内容和细小图形目前没有全量读取保证。** 表格接口有行列及分页预算，白板节点结构与截图也不代表视觉语义全部核验。真实试点中的问题表、A/B关键区域等仍需完成授权后的逐项读取验收；不能以页面打开代替内容读懂。

## 运行时、状态与恢复

阶段：inventory → parse → investigate → analyze → reinvestigate → synthesize → validate → publish。

2026-11-04优化新增提交前数据检查、安全诊断、业务语义评测、最多两轮/八项补证、当前知识与依赖影响视图，以及材料处理Worker和SQLite v2组件存储；详见 [优化实施记录](tacit-optimization-v2.md)。旧执行库在事务内升级，使用同库的旧服务需先停止。

业务Run是进度权威，SQLite保存在状态目录的 execution/execution.sqlite，不迁移或改写旧工作台数据库。来源二进制在 execution/blobs；Harness会话独立持久化在 execution/sessions。运行时通过 runtimeSessionId 关联业务Run，业务知识不依赖会话内部对象。

Harness使用固定的 0.2.1-alpha.2 Agent Loop、工具、会话、投影及JSONL后端组合。它的现成API Key适配包使用 Messages 协议；为延续当前已选的 DeepSeek Chat Completions API，本实现提供窄的协议适配器，支持Chat Completions与Responses，复用Harness Agent循环，不自建第二个通用循环。

Responses使用 input、max_output_tokens、text.format 和扁平函数工具声明。工具结果以 function_call_output / call_id 回传，保留原始输出项及其中的reasoning以支持本地检查点续跑。请求显式 store=false，使用本地完整会话回放，不依赖服务端 previous_response_id。是否遵守不留存配置由实际服务商/网关保证；deepTacit不对第三方留存行为作保证。响应读取 output 中的 output_text、函数调用和 input_tokens/output_tokens；未完成、拒绝或未知输出类型不会发布为正常结果。

受限工具包括：来源清单、检索、区域读取、解析状态、已发现链接读取、图片OCR区域、候选知识提交、成果草案提交。没有任意Shell、生产修改或消息发送工具。所有候选仍须通过业务服务引用校验及独立审阅。

同项目跨进程用30秒租约和5秒心跳互斥。正常停止或租约失效后的遗留运行变为可续跑；已完成的解析与调用结果复用。模型调用先保存意图再发送；结果未知的调用可能已计费，必须显式勾选允许重试，不能保证严格只计费一次。HTTP错误正文、密钥不持久化。

默认累计预算：120次模型调用、120万token、30分钟、最多30个链接、展开深度1、30元估算费用。单次上下文按材料分段，上限48000字符；输出上限8192token。预算价格是可配置估算值，不是账单保证。未知调用按保守预留量统计；服务端API可调整完整预算，页面续跑可调整调用次数、token和耗时。

## 五类成果与知识修订

事项理解、工作知识、具体成果、必要追问、证据记录分别保留稳定key/ID和引用。引用固定到来源哈希及段落、单元格、文档块或OCR区域。校验拒绝不存在的来源/区域、改写引文、缺少双方证据的冲突及模型自行确认。

业务要求、方案建议、方案确认、实施自报、业务复测、规则、冲突和推断分别建模。知识含流程、产品、阶段、批次、SOP版本与节点范围。语义正确和业务归属仍需真实模型评估与业务审阅，代码不能保证仅凭引用定位消除推理错误。

成果草案含具体内容、关联知识和证据；SOP修订、节点契约、报告草案及验证场景均标为草案/未执行，不填造签名、实际数量或“通过”状态。

增量运行保留原来源快照，新增或更正材料产生新知识修订。未在新轮提及的旧知识保留，不能无依据删除。不同分段中同key但不同内容保留变体，避免静默覆盖反证；模型的关系识别质量仍待评估。审阅支持确认、驳回、补充依据和调整适用范围，绑定明确对象版本，记录本地自报身份；不是企业认证。

JSON/Markdown包含固定派生输入、读取清单、证据、差异、调用记录及审阅。ZIP可另行勾选包含二进制原件，打包前重新校验哈希；原件可能含敏感信息，不送入模型。新增审阅后旧导出链接失效，需刷新。

## 验证与仍待完成的验收

    pnpm test:tacit
    pnpm check

本轮 pnpm check 已通过：类型检查、1197 项仓库测试、62 项 deepTacit 测试及构建。测试覆盖原件去重与版本、目录边界、DOCX结构/时间/图片/链接/脱敏、PDF文字层与页图来源、XLSX缓存缺口、五类成果、引用拒绝、跨项目隔离、并发租约、取消、断点续跑、未知调用与预算、真实Harness循环/工具/会话恢复、协议适配、修订/审阅以及完整导出。模型测试使用注入传输，明确不作为真实模型验收。

仍待条件与验证：

1. 配置Key后，从新状态目录完成真实模型运行，检查语义支持、作用域隔离、冲突保留、状态误判和成果可用性，记录实际耗时及费用。
2. 授权后的飞书/金山真实材料读取，逐项检查问题表单元格、A/B关键区域和覆盖缺口；对不能读取的动态画布/虚拟内容继续补适配。
3. 图片复杂关系与关键批注的业务核读；PDF已接入前20页的页图OCR，超过页数和复杂图形仍须补读。
4. 由业务核定候选评估断言及产物。原OA范本、完整SOP等缺失材料应补原件，不能由代码补造。

因此，DT-01/02及执行、证据、成果、修订的工程路径已经可运行；DT-03/04的复杂材料覆盖、DT-06/07的真实质量以及DT-09完整业务验收仍有待完成的检查。

### 模型配置联调记录（2026-11-04）

根目录已有 xAI 配置，兼容接口接入后使用配置中的模型和网关进行了仅含合成JSON请求的连接测试，返回HTTP 429，未取得有效模型输出。没有自动重试，没有发送业务聊天材料。需检查网关额度、模型可用性或限流后再启动真实业务试点，不能将配置已加载等同于模型可用。

安全元数据记录：.artifacts/tacit/providers/connection-check.json；检查日志：.artifacts/tacit/providers/check.log。工作台已显示实际模型服务和请求地址。原始11份DOCX采集记录仍保持0次业务模型调用。

### Responses切换验证（2026-11-04）

按用户要求，xAI默认协议已切换为responses。普通文本分析、分段/综合分析和可选Harness工具循环均使用该协议。参考[xAI官方Responses文档](https://docs.x.ai/developers/rest-api-reference/inference/responses)。

真实最小合成JSON请求已发送到配置网关的 /v1/responses，仍返回HTTP 429，没有取得有效模型结果，没有自动回退到Chat Completions，也未发送业务聊天材料。安全记录：.artifacts/tacit/providers/responses-connection-check.json。

离线测试验证请求字段、输出解析、拒绝/不完整结果、用量统计，以及实际Harness循环中的函数调用、结果回传与reasoning输出项回放。离线工具循环通过不代表远端工具能力已验收。
