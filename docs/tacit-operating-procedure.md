# DeepTacit 有证据的业务规程与 Skill 编译

## 目标与边界

DeepTacit 从选定知识及其原始材料版本编制结构化业务规程，并从同一份规程生成 Agent 阅读入口、流程模型、证据版本记录和路径行为评测要求。规程是不可变的领域产物；superAgent 继续拥有 Trigger/Ticket/Assignment/Effects，Harness 继续拥有 Session、模型循环、工具权限及持久化恢复。

本实现借鉴 Skan AOP 的流程与执行分层，不宣称兼容其私有格式或 BPMN。首版是辅助判断规程：明确条件、分支、等待、升级和完成标准，不执行生产审批等业务写入。仅支持有限路径和单一条件分支，不声称实现并行同步、定时事件或循环运行。遇到需要补充的输入，由现有任务链路接纳新输入后继续；规程文件不会启动等待器或重试循环。

## 四层产物

| 产物 | 文件 | 作用 |
| --- | --- | --- |
| Agent 阅读入口 | `SKILL.md` | 从规程渲染节点、判断条件、分支、等待/升级及完成标准；保留适用范围、规则和工具权限限制 |
| 结构化业务规程 | `procedure/procedure.json` | `deeptacit.operating-procedure.v1`，包含每个能力的有限业务图与路径契约 |
| 证据与版本 | `provenance/procedure-refs.json`、`BUILD_INFO.json`，以及已有规则引用 | 绑定确切 SkillSpec 修订、Capability Bundle 摘要、规程摘要、知识、材料版本/位置和图谱修订；不代签专家 |
| 路径行为评测要求 | `evaluation/behavior-requirements.json` | 由同一规程确定路径覆盖与关键路径重复次数；不包含隐藏场景、参考答案或评分标准，不是通过报告 |

原有业务规则、例外、结果模板、能力索引和交付计划继续保留。新包为 `deeptacit.skill-package.v3`，编译器为 `deeptacit.skill-compiler.v3`。包清单检查资源内容摘要、规程版本、证据索引与行为要求的一致性。

## 规程契约

新请求的 SkillSpec 使用 `deeptacit.skill-spec.v2`，必须包含 `procedure` 和每项能力的明确 `outputKeys`。`steps` 是能力契约；每个 step 对应一个同 ID 的 flow。flow 包含：

- `conditions`：条件类型为 `input_present`、`business_assertion` 或 `tool_available`；绑定输入或已声明工具，以及证据规则。业务断言仍需 Agent 结合材料判断，不能把机器可读格式当成语义真实性证明。
- `nodes`：`activity`、`decision`、`wait`、`escalate`、`finish`。等待明确缺失输入与 `resumeWhen`；升级明确接手者和原因；完成绑定业务结果与完成标准。
- `edges`：只引用同 flow 的确切节点；decision 恰有 `true`、`false`、`unknown` 三个出口。未知不得当作 false。activity 恰有一个 `next` 出口。
- `completionCriteria`：明确交付字段、要求和证据规则。finish 必须覆盖该能力的必填输出。
- `paths`：列出从入口到终点的确切 `edgeIds`、预期业务结果和关键程度。每个节点与分支都必须有路径；等待、升级和使用关键规则的路径必须为关键路径。

解析拒绝悬空引用、不可达节点、循环、重复路径、不连续路径、互相矛盾的同一条件结果、未覆盖分支、跨能力规则/输入/输出以及未声明工具。所有业务元素绑定本能力的规则；规则继续由服务端约束到实际读取的授权材料与选定知识。路径证据索引包含经过的节点、关系、条件和完成标准所引用的全部规则。

工具声明及规程中的接手者都不授予权限。没有业务依据的条件或升级建议须在独立核验中保留为缺口，不能因图结构有效便当作已确认业务标准。

## 工程方法与业务依据

编制者用 `tacit_skill_context view=methods` 核读版本化方法契约及实际隔离消费环境。`advisory-evidence-comparison.v1` 规定实际输入来源、工具可用性、范围定位、三态证据、对照顺序、有限对照完成及等待交接；它是 DeepTacit 的工程设计，不是客户业务事实、成功运行记录或专家批准。

使用方法时，通过 `engineering-methods` 草稿片段保存 `{contractId,digest}` 数组到 `procedure.engineeringMethods`。编译器把确切契约及条款写入 `provenance/procedure-refs.json`，校验未知契约、摘要变化、重复引用和包内篡改。旧包没有该字段时继续可读，不追溯补认方法依据。

独立核验上下文包含候选绑定的契约和消费环境，仍须完整送达核验者的成功模型请求。候选声明方法后，每项受支持规程要素还需 `methodCitations`，精确给出 `contractId`、`digest`、`clauseId` 和原文 `quote`。引用有效只说明条款可定位；核验者仍须判断该要素是否正确应用方法。业务规则必须有原件依据，规程支持仍须关联规则已获支持、独立核读业务证据且无未决缺口。工程条款不能代替参与规则、报告生效范围、真实完成记录或正式批准。

当前隔离消费环境是 `advisory-no-business-tools.v1`：加载和未加载两组都只收到本次场景实际提供的材料，没有 `tacit_read`、`tacit_image` 或其他业务工具。纯材料对照不能要求这些工具，用户声称已读也不能变成工具回执；原件或图片没有提供、无法看清时须保留输入缺口。作者及核验者拥有的案件原件读取权限不随 Skill 转移给消费者。

## 编制与断点恢复

仍使用 `skill.requested → 原 Source/Effects → superAgent → Harness skill_author`。

编制者可用 `tacit_skill_context view=history`，沿 `nextOffset` 分页读取本请求之前同案件、同 lineage 的最近授权草案及其独立规则/规程核验意见。历史边界按仓储插入顺序固定，后到的核验或本轮候选不会改变分页内容。服务端选择版本，不接受模型指定案件或候选；旧材料范围超出当前授权时不返回该草案。返回内容不包含评测场景、参考答案、消费输出或评分，也不生成原件读取回执。历史意见仅供定位修订，不能代替当前原件核读或新版本的独立核验；没有可用历史时返回 `baseline=null`。

`tacit_skill_draft_save` 沿用原事务、幂等键与 CAS，增加以下增量片段：

1. `procedure-flow`：`value={id,entryNodeId}`，先保存 flow。
2. `procedure-condition`、`procedure-node`、`procedure-edge`、`procedure-completion`、`procedure-path`：指定 `flowId`，每次保存一个 `value`。

`tacit_skill_draft` 返回各 flow 的已存元素 ID；指定 section、flowId 和 entryId 可读取确切片段。中间草稿允许不完整，最终 commit 必须通过整个规程、证据读取和当前输入校验。同一请求绑定原编制 Session，重启不另建领域执行状态机。

single 从完整规程编译；pack 的独立 Skill 仅保留对应能力 flow、规则及输入输出闭包。路由包保存完整规程作为路由依据，明确禁止执行已交给独立 Skill 的能力。消费者使用 Harness 原生 Skill Registry 和 `skill` 工具加载路由及实际目标；没有晋级的草稿不会注册为可用独立 Skill。

## 独立核验与真实消费

独立 skill_checker 使用原来的独立 Session 和原件读取回执。除逐规则 checks 外，新规程要求：

- 提交确切 `procedureDigest`。
- 在 `procedureChecks` 中对每个 `flowId:kind:elementId` 提交 verdict、理由、原件引用和缺口；kind 包括 condition/node/edge/completion/path。
- 不允许少核、重复核或多核其他版本；supported 必须有独立读取的证据、已支持的关联规则并且没有未决缺口。

loaded 消费者必须实际读取业务规则、例外、模板、规程及证据版本索引的每一页，且这些工具结果必须进入成功归属的模型请求。pack 还要求实际加载所选独立 Skill 并读取其资源；只加载路由不算完成该能力消费。

结构化输出增加：

```json
{
  "resultFields": [{ "key": "result", "value": "实际业务输出" }],
  "procedureTrace": {
    "procedureDigest": "上下文给出的根规程摘要",
    "flowId": "实际能力ID",
    "pathId": "实际路径ID",
    "edgeIds": ["按实际顺序经过的关系ID"],
    "completionIds": [],
    "observations": [
      { "conditionId": "条件ID", "outcome": "unknown", "basis": "该判断在输入中的实际依据" }
    ]
  }
}
```

上述仅为字段说明，ID 和摘要须符合实际 schema。程序校验版本、路径、条件结果和完成字段的一致性；独立行为评判者继续判断实际输入是否支持观察、路径选择及业务结论。自述的正确路径不构成真实性证明。

baseline 上下文只收到场景输入和相同业务工具限制，不收到规程、路径要求、编制历史和隐藏答案；不要求其报告规程轨迹。

## 路径行为评测与发布

冻结场景继续覆盖六类边界、保留首次尝试、关键场景三次及加载/未加载成对比较。新增约束：

- 每个新规程场景必须指定 `capabilityKey` 与 `procedurePathId`，匹配确切路径的业务结果和关键程度。
- 冻结前必须覆盖全部规程路径。新 suite 使用 `deeptacit.skill-suite.v2` 并绑定规程摘要。
- loaded 的程序检查还比较实际报告路径与隐藏评测场景要求；预期路径不会传给消费者。
- 报告逐条给出 flow/path 的场景数、已评判次数和通过情况；缺少任一路径或独立规程核验不能发布。
- 原有真实模型记录、相对 baseline 改善、独立规则核验、人工业务批准和试点业务门禁继续生效。工程替身测试永远不能冒充真实模型或真实业务验收。

条件、分支、等待、升级、完成标准或路径变化，生成对应 flow 的 change_set，要求 recheck、reevaluate、recompile、human_review。规程级工程方法引用增删或摘要变化，即使 flow 正文不变，也对使用该规程的 flow 产生上述复核要求；摘要同时绑定 flow 与其方法引用。仅编制 spec 修订或包装变化，不应无故产生业务规程变化项。原有证据依赖与影响传播继续失效相关候选、评测及发布投影。

## 工作台与兼容迁移

新增只读 `GET /tacit/api/skills/procedure?case=<caseId>&candidate=<candidateRevisionId>`，沿用 Harness 身份接纳与 viewer 权限，检查案件归属；返回实际规程、证据版本和路径要求。历史包明确返回 `legacy_without_procedure`，不根据旧自然语言补造分支。

工作台在现有技能区域显示各能力节点、关系、等待、升级和路径数量，提供 JSON 查看与原包下载；核验结果与评测报告显示逐项规程检查和路径缺口。不新增复杂页面或图谱执行入口。

无需改写历史数据库或做破坏性 SQL 迁移。历史 compiler.v1/v2 请求、包、修订、审批和下载继续可读；新请求固定 compiler.v3，拒绝无结构化规程的旧 spec。已有发布包不被原地改写；新增发布要求结构化规程及其完整门禁。升级旧技能时，显式提交更新请求并保留原 lineage；重新编制、独立核验、冻结新场景及人工审批。

## 验证与验收范围

自动化覆盖四层产物确定性、tar 资源和摘要、引用闭包、异常图结构、无规程提交拒绝、事务回滚、增量保存/恢复、历史包访问、pack 原生路由消费、独立逐项核验、路径冻结、baseline 隔离，以及“结构正确但业务错误仍被独立判失败”。

这些验证使用临时 SQLite 和合成业务材料，不修改生产试点或注入人工参考结论。真实集成电路业务的新规程编制、逐项核验、保留场景评测和专家验收必须另有实际 Harness 模型记录；旧评测不能自动转成新规程的通过记录。
