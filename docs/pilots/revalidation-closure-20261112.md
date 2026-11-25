# 2026-11-12 定向复核链路修复与真实验证

对象：`ic-work-context-pilot-20261111` 中“动态参验规则：岗位池有无不等于本次参与”。本报告只验证这一条定向复核，不代表全部材料、下游草稿、Skill 或整体试点验收完成。

## 修复内容

- 新授权调查按案件、对象、mandate 分 Thread，避免 Intake 将新复核投递到旧授权的调查 Session。
- 调查者继承原 matter 和材料范围，分页读取确切目标、原 owner、组件 key/scope、CAS 和直接变更依据。写入必须更新原 owner 与选定知识/草稿身份。
- 独立核验者取得同一原目标与原 owner，以及新候选的确切组件修订，对比对象、范围与版本连续性。它不能继承调查者的原件读取记录。
- 显式操作员可继续已经结束、输入仍当前的核验任务，原 Engine 新建 Assignment 并恢复原 Harness Session。沿用既有恢复实现；人工停止、输入过期和跨案件访问不能由此绕过。
- 重复表单不重复建立同一调查；逐项状态区分待提交、处理中、核验等待、补充等待和未完成。只有同对象的新修订独立核验通过后才减少待复核数。失效历史和 Skill 发布门禁保留。

## 真实模型结果

- 新调查 Ticket：`f87fcd04162f8fb1643cfe2ae8cc9cf0`。
- 独立核验 Ticket：`009a104029aee81eeff145bc8688d2b3`，恢复后仍使用同一个独立 Session。
- 原知识 r1：`rev-a8ab5f18ac37bc31acedb446fcaa854c849beda496e8f36402e3620bd2352f7c`。
- 同对象知识 r2：`rev-36af02c8e20143844eaff06aa4de08570424ef8436cacdb81c630a5437b9e06c`。
- 候选 r2：`rev-e9e63fca5ce6d988d0ea801cbb614b02d02a4648639bb5cd535c656ece5abfb9`。
- 首次核验保留为 insufficient：`rev-b1e5c84b10ff7e43da1db2a2683f0c96685c924cd6ae86eb30f72e3e5c519e0d`。缺口是核验者的版本交接，不能伪记通过。
- 补核 supported：`rev-38c8356caeebb158ccbf61e4a500705e5873bee314c967ac6ac75b8dcc5886ba`，3/3 目标通过。
- trustedtunnel / gpt-6.1-sol / Responses，共 63 次真实网络模型调用，全部 settled；调查者与核验者分别有 11、15 条原件读取凭据。
- 新表述限定为 V57 需求核对约束与核查建议；S-0175 意见归属、合并范围以及实际生产运行条件仍保留未知。系统发布不等于专家确认。

工作台待复核从 **4 项降为 2 项**：知识和其候选已经更新；旧核对场景草稿、旧 Skill 仍待分别修订。全部部署前的领域历史修订逐条对账未发生改写。

## 工程验证

相关 8 个测试文件共 212 项通过，类型检查、构建和真实 HTTP 验证通过。端到端工程测试覆盖 Intake 隔离、绑定继承、目标读取、同对象 CAS、不可继承的原件读取、候选提交仍保留数量、insufficient 等待、原 Session 续接、人工停止保护及独立核验后数量减少。

本地演练数据与一致性备份位于 `.artifacts/revalidation-closure-20261112/`：`before-deploy.sqlite`、`before-verifier-repair.sqlite`、请求与续接记录、`http-verification.json`、`outcomes-final.json`、`final-verification.json`。恢复时保留本次新增知识和核验记录；不能用旧备份覆盖新增数据。
