# 模型与 Skill 生成链路修复验证

验证时间：2026-11-11（北京时间）。案件：`ic-work-context-pilot-20261111`。

## 本次结论

模型调用和分段编制已恢复，真实 Harness 编制任务完成，产生一个路由草稿及两个独立能力草稿。工程回归、归档下载和受控重启验证通过。此结论不代表规则核验、行为评测、专家审阅或业务验收通过。

## 修复范围

| 问题 | 处理及验证 |
| --- | --- |
| 错误分类混淆 | 区分 HTTP 限流／额度／身份故障、连接中断、已知 incomplete／failed。工作台不再把已知未完成终止一律描述为没有收到结果；未知的上游429仍不武断解释为额度不足。 |
| 终止与计量混淆 | 原子保存 completionStatus、白名单终止原因及权威 usage。有用量的失败结算计量，无用量保留未知费用；部分输出不能作为成功工具执行或真实模型验收证据。 |
| 隐藏输出限制 | 未显式配置时移除8192缺省，不发送 max_output_tokens。无上限仅用于已授权 meter-only 案件；仍尊重提供商自身容量，不承诺其无限输出。未恢复120秒总截止或500k/128k配置。 |
| Skill 单次大提交 | 通过原领域仓储逐条保存草稿，使用 CAS、幂等键与精确请求绑定；最终提交复用证据检查及原候选事件。真实会话已保存34个草稿修订后提交成功。 |
| 上下文膨胀与标识损坏 | 仅在请求投影中压缩早期大结果，保留原历史、工具配对、读取凭据和重新读取指针；精确修订ID不再被误脱敏。真实末次调用工具文本由405820 bytes投影为134896 bytes，保留最近工具结果和原图重新读取约束。 |
| 恢复语义 | 复用原 Ticket／Assignment／Harness Session，保留历史未知记录及重试授权。受控重启不创建新的付费调用，也不重写已保存成果。 |
| 候选与晋级混淆 | pack 可产生带 blocker 的 standaloneDrafts；不删除追问、不把推断改成事实、不授予独立执行目的地。独立草稿归档包含警示和晋级依据，发布 staging 拒绝未晋级草稿。 |

真实恢复另外暴露了拆包标题长度与追问依赖闭包问题。模型在原会话中修正步骤后提交成功；编译器随后补齐自动标题摘要、完整步骤保留、追问输入依赖与全局追问保留，并经回归验证。没有人工代写业务 Skill 或直接调用模型旁路。

## 真实编制记录

- 运行链路：superAgent → DshExecutor/Sessions → Harness → trustedtunnel Responses。
- 模型：`gpt-6.1-sol`，推理强度 `high`。最近真实请求记录只含 reasoningEffort，未注入上下文／输出上限。
- 编制 Ticket：`f66b3071e6b466466b745133ed29f860`。
- 编制 Session：`worker-f66b3071e6b466466b745133ed29f860`。
- 候选修订：`rev-545f8408e146ad4ff93f16dcb52a072dba2df71c06550e88381b0cd0af51ba04`。
- 最终草稿修订：34；6项输入、2项输出、8条规则、6项追问。
- 能力步骤：`acceptance-precheck`、`implementation-audit`。
- 包：`deeptacit-ic-acceptance-work`、`deeptacit-cap-b2a3e98496706fdd44b4`、`deeptacit-cap-bcaa1b004d621883007b`。
- 输出摘要：`cc18bc14be5d26d5836c1a7d387450c99d5c31a591cd155217cd818190ed1940`。
- 下载归档：37338 bytes；SHA-256：`ef347087c5cdbf59c8293cfa532cd94eacbdd58bd8f05b6fd45d8cb157e2f2d6`。

两个独立草稿均未晋级，仍由路由内部负责该能力；不能作为已发布技能装载。编制 ready 只表示候选已成功提交。

## 验证结果

| 验证 | 结果 |
| --- | --- |
| 类型检查与构建 | 通过 |
| Vitest全量回归 | 89个文件，1720项通过 |
| 原Node测试 | 128项通过，0跳过 |
| 真实编制 | 原会话通过工具提交候选，编制任务 completed / ready |
| 产物结构 | 路由及两个独立草稿均通过包结构、文件清单及摘要校验 |
| 页面与下载 | 已在浏览器展开当前草案；下载API内容与本地确定性归档一致 |
| 鉴权 | 认证查询200，未认证查询401 |
| 重启恢复 | 213条领域修订、236条模型调用记录完整且内容摘要不变；5条历史未知费用记录保留；无新增付费调用 |
| 发布边界 | 未晋级草稿staging拒绝测试通过；候选保持draft、expertConfirmation=false |

验证产物位于 `.artifacts/skill-chain-repair-20261111/`：

- `real-generation-validation.json`：产物、能力晋级检查、文件与blocker。
- `restart-validation.json`：重启、鉴权、下载和真实模型请求验证。
- `ic-advisory-skills-draft.tar.gz`：仅供隔离审阅的三个草案包。
- `before-final-deploy.sqlite`、`before-persistence-restart.sqlite`：一致性备份。
- `full-tests.log`、`node-tests.log`、`typecheck.log`、`build.log`：工程验证记录。

复现：先在仓库根目录执行 `node --experimental-transform-types --disable-warning=ExperimentalWarning .artifacts/skill-chain-repair-20261111/validate-result.ts`，再执行 `node --disable-warning=ExperimentalWarning .artifacts/skill-chain-repair-20261111/verify-restart.mjs`。第二个脚本需要本机服务和原本地登录日志，仅在本机使用，不输出登录凭据。

## 仍未关闭的业务门槛

当前候选保留6项关键推断、6项关键追问及对应覆盖缺口。独立规则核验、真实装载行为评测、真实验收实例和专家批准尚未完成。

另一个调查任务仍报告S-0175确认意见／合并单元格依据不足及候选读取／引用凭据问题；早期调查任务也保留曾经的供应商等待失败报告。因此案件顶栏仍可能显示“任务未完成”，这是其他未完成任务的投影，不是本次编制仍被未知调用拦截。未将这些任务伪记为完成，也没有清除历史费用或证据缺口。本报告不关闭完整业务试点或发布验收。
