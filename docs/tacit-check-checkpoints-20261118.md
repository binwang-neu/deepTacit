# 独立核验增量提交（2026-11-18）

## 修复前基线与开发顺序

实际案件 ZKHW工作上下文整理，IC候选 `rev-8cee814389b92f4500f62b980b402c443abe190a5596124a1aee594bf0133287`，5条规则、8个缺口、160个规程核验目标（6流程，36路径）。原工具一次提交所有判断；两次约906秒的HTTP200 SSE在tool_delta后结束，无completed。传输字节不是工具参数正文，现有记录不能定位具体网关限时。当前没有在途请求，最新主会话及核验未知调用尚未恢复授权。基线及只读备份保存在 `.artifacts/skill-checkpoints-20261118/`。

1. `skills/checks.ts` 的全量提交保持兼容和最终权威；新增 `skill_check_draft` 不可变草稿，按request/candidate/bundle/procedure/Session绑定，CAS和幂等，逐项或小批保存。Task续接保留Session、改变Assignment，检查点不能锁死旧Assignment，也不能跨Session继承证据。
2. `skills/review-tools.ts` 新增草稿读取、批量保存、固定修订commit。限制每次参数和返回大小，最终组装仍走原验证器；草稿不能触发ready或晋级。`domain/bindings.ts` 指示恢复先查检查点，仅补缺项，保留负结论。
3. `provider-diagnostics.ts` / `responses-stream.ts` 仅增加枚举和数值的流事件、工具参数增量字节统计；不保存原始参数/私有推理，不执行不完整工具，不新增重试或请求时限。
4. 补充断流后保留、重建仓储/续接、CAS、事务、幂等、跨绑定、撤权、完整性和隐私回归，类型检查与隔离构建后仅在idle时部署。
5. 原Session真实续接必须通过工作台“恢复任务”明确确认未授权未知记录；不能新建Session绕过。检查点、成功调用和最终skill_check串联后才算实际核验成功提交；负结论是有效核验，不是晋级通过。

完成标准：小批判断可持久化、只修正指定条目、断流不丢已提交片段；最终160目标、5规则、8缺口完整验证，证据和独立性门禁不变。自动化协议测试与真实业务执行分开报告。

## 已实施与工程验证

- 新增 `skills/check-drafts.ts`，沿共享修订仓储记录 working paper；同一 request/candidate/bundle/procedure/Session，Assignment更换可续接，跨Session不可继承。每批1–6项、32KB，每项24KB；CAS、幂等、原子回滚；可分页读缺项及单项，精确替换不删除目标，最终结果写入后不再修改草稿。
- `review-tools.ts` 增加 `tacit_skill_check_draft`、`tacit_skill_check_save_batch`、`tacit_skill_check_commit`，保存返回计数与缺项，commit仅key+expectedRevision。保留原全量入口兼容历史；新提示词要求使用检查点。
- `checks.ts` 保留所有最终门禁并可审计关联 `checkpointRevisionId`；`impact.ts` 登记检查点依赖。`workbench-activity.ts` 展示实际保存计数和时间，失败状态不变成运行中，草稿不算最终提交。
- 流式诊断新增事件计数、工具数、工具参数delta UTF-8字节/最大单工具字节、done数及固定工具类别，最多跟踪128个工具；无raw参数或私有推理，不执行半截输出、不新增自动重试或请求时限。
- 113文件2066项全量测试、86项定向测试、128项历史回归、类型检查及隔离构建通过。首次默认并发全量中LibreOffice转换用例触发5秒测试时限，降低测试并发为4且仅将测试时限改为20秒后完整通过；未改变模型时限或生产转换逻辑。
- 15:22在idle确认后部署，监督进程89159，原paused=false已恢复，数据库及原构建备份保留。用户在DeepTacit确认原核验Session恢复，07:24:38Z写入授权回执；原未知费用记录保留。真实检查点首版于07:27:50Z保存（1规则/2缺口），来自正式Harness模型调用，非Codex手工核验。后续以 `live-progress.json` 和最终不可变 `skill_check` 为准；尚不能据此宣称核验全部完成或Skill晋级。

## 真实续接与新上游故障

本轮实际成功保存5个不可变检查点，最后 `rev-7c8c2729ba775835c87257127a8a0a4e8c81b87dd515533d934dfb0489bf8823`（5规则/8缺口/0规程目标）。模型8次成功调用，使用既有Session和已读证据；一次工具幂等键复用错误保留，模型自行改键后继续，未覆盖旧输入。07:35:57Z新请求 `call-74bf4ee0-ab99-42d8-8f05-c96f5df58102` 在约39.9秒返回SSE error；HTTP200、59325传输字节、4事件、工具数和参数delta字节均为0，无本地超时或父取消。与旧的约906秒tool_delta截断不同，不能声称长输出是所有故障的唯一原因。新费用未知记录保留，自动续接被阻止；规则和缺口检查点未丢失。160个规程目标及最终skill_check仍未提交。

用户反馈恢复后仍见恢复按钮，确认是按全案未知数渲染、未区分当前核验与仍待恢复的主Session。新增只读recoveryTasks投影（排除已授权、已结束及在途Session）；运行卡改为具体待恢复工作说明，完整详情保留对应入口，无剩余可恢复任务时移除入口。56项相关测试、113文件2067项全量、类型检查与隔离构建通过；仅在上述请求已终止且Harness idle后于07:39Z部署，原paused=false恢复。新上游故障的恢复须用户在DeepTacit确认，本次部署不授权模型重试。

## 再次恢复与浏览器核对

用户再次在DeepTacit确认，07:43:39.282Z对新上游错误写入续接授权，未知调用原记录保留；核验仍为原Session，Assignment更新为 `56263664dd2547f2d0b4783c5bd86e93`。恢复直接沿用5规则/8缺口检查点，随后真实保存12个规程目标（检查点第7版）；未重新提交整个核验。浏览器运行卡已核对显示“技能独立核验评测／正在请求模型”，并明确“主 Agent 尚待恢复；当前任务继续进行。”，不再用笼统恢复按钮误指当前核验。截图 `recovery-display/after-running.png`；最终提交仍待实际完成。

## 真实最终提交与限制

原核验Session续接后保存共37版检查点，08:18:53.574Z经 `tacit_skill_check_commit` 完成不可变 `skill_check`：`rev-0f4687b779405cf419392c4706537fca11cf5e184872774aefaf4e6b8088a785`，关联检查点 `rev-426d1fde7119b18943a9e746baf17a820b82939dd7b198c94fabb0f3d6227f2a`。最终完整覆盖5条规则、8个缺口、160个规程目标；期间只纠正受最终门禁影响的条目，旧修订仍保留。08:19:28.637Z原ticket completed。权威结果 `needs_evidence`：5规则及160规程元素仅在既定辅助范围获支持，5个动态缺口有据；`participation-standard-gap`、`technical-standard-gap`、`graph-review-gap` 保持insufficient，未代签专家或晋级整包。

最终结果绑定同一独立Session的66次成功network调用（包含此前实际核读，不仅本次续接），41个不同证据分页、17份材料修订；证据分页→成功调用→最终结果的只读审计见 `final-audit.json`。未知调用保留且仅按产品内确认续接；此次恢复后的请求未新增未知记录。新增检查点/小参数提交现已有真实成功链路证明，不能据此保证上游永不中断。
