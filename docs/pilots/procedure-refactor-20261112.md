# 业务规程与四层 Skill 产物重构验证记录

日期：2026-11-12。

## 工程交付

新编制请求使用 SkillSpec v2 和 compiler v3，从同一结构化规程编译四层产物：Agent 阅读的 `SKILL.md`、`procedure/procedure.json`、证据版本索引和逐路径行为评测要求。等待、升级、未知条件和完成标准成为显式契约。

编制、独立逐项核验、原生 Skill 消费、路径评测与发布仍经过原 superAgent/Harness 链路。规程不拥有调度、模型循环或恢复状态。路径要求文件不是评测通过报告，业务结论仍须独立评判及人工批准。

实现说明见 [业务规程设计](../tacit-operating-procedure.md)。

## 自动化验证

- TypeScript 类型检查通过。
- 全量 Vitest：93 个文件，1,781 项测试通过。
- Node 兼容测试：128 项通过。
- 入口文案等最后变更复测：6 个文件，72 项通过。
- 本地 tsdown 构建及 `git diff --check` 通过。

上述测试包含合成业务 fixture；不代表真实集成电路业务验收通过。

## 本地部署与历史兼容

部署到既有 4324 端口，状态目录为 `.artifacts/work-context-pilot-20261111/state`，案件为 `ic-work-context-pilot-20261111`。

- 通过宿主登录 cookie 验证，状态 API HTTP 200，运行时为 `superagent+harness`，runtime health 为 `ready`。
- 工作台 HTTP 200，主要编制入口包含四层产物说明。
- 对两个历史 Skill 候选调用新增规程 API，均 HTTP 200，明确返回 `legacy_without_procedure`；未自动补造分支或改写旧包。
- 升级前使用 SQLite backup API 生成一致性备份。升级后 333 条领域修订及 852 条模型调用记录的数量和内容摘要均与升级前一致。
- 此轮部署验证没有触发付费推理，没有创建或自动发布新的业务候选。供应商当前网络可用性未通过本轮只读请求验证。

本地私有备份和验证结果位于 `.artifacts/procedure-refactor-20261112/`，其中 `verification.json` 保存接口结果与数据摘要。宿主日志包含认证信息，不得公开。

## 待完成的真实业务验收

对现有试点显式提交新规程编制请求，随后完成独立逐项核验、冻结保留场景、加载与未加载成对测试、关键路径重复评测及最终人工审阅。保留真实 Harness 模型记录；历史评测不转换为新规程通过记录。真实实例不足或模型不可用时保持对应门禁未完成。
