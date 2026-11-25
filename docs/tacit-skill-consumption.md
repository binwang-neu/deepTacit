# Skill 原生消费者与试用接口

日期：2026-11-06。对应 S05 工程实现；真实业务使用、完整持久化会话恢复和 S06 评测仍待验收。

## 请求与运行所有权

`POST /tacit/api/skills/trial` 接受 key、caseId、candidateRevisionId、expectedDigest、mode、input、actor。expectedDigest 是领域候选修订摘要；确切包摘要从候选读取，不接受客户端替换。mode 为 loaded 或 baseline，input 只提供试用场景，不提交标准答案。

命令要求现有宿主认证、同源及 `X-Tacit-Request: 1`。工作台表单 `/tacit/skills/trial` 使用原 CSRF 防护。只读模式拒绝写入。候选须为当前、无未决依赖变更，包文件须通过摘要验证；人类请求创建继承案件材料和预算边界的子授权。

事务写入 skill_trial_request、skill.trial_requested 及原 source_ingest Effect。原主 Agent 通过 tacit_route 派发 skill_consumer，原 DshExecutor/Sessions/Harness 管理生命周期。TaskBinding 仅增加 skillTrialRequestRevisionId，不拥有重试、租约或调度状态。事件重放沿用原收据和 Engine 去重。

## 隔离与原生加载

原 Sessions 的可选 decorateSession 端口在工具就绪后装配插件，SessionBinding 持有其释放函数。消费者使用局部隔离的 Harness SkillRegistry；loaded 只登记候选包中的一个技能，baseline 不提供原生 skill 工具或技能目录。

固定 `@deepseek-ai/dsh-tool-skill@0.2.1-alpha.2`，使用其 NativeSkill.apply 与原生渲染，不复制技能加载器。该版本宿主外层目录钩子会清空局部加载器目录；局部原生 pre-step 钩子以 prepend 顺序运行，已用真实工具与目录测试验证。消费者另过滤宿主 skill-invocation 注入，模型请求拒绝额外人类消息；新输入须新建试用请求。

消费者工具只包含 tacit_skill_trial_context、tacit_skill_resource（仅 loaded）、tacit_skill_trial_submit、tacit_report，以及 loaded 下的原生 skill。资源采用固定相对路径和 8,000 字符分页，不读取任意文件或网络。没有业务系统工具，依赖缺失须在输出中说明。编制会话、原始聊天、隐藏答案、宿主其他技能及通用领域写工具不提供给消费者。任务标题、派发说明与提示词由服务端固定，主 Agent 不能通过这些字段追加业务答案。

每次受保护操作重查授权、当前候选与输入依赖。知识或材料发生相关变化后，不能继续使用旧输入提交成果；非 ready 的进度报告仍可解释等待原因，但必须保有授权。

## 返回、投递和成功调用

1. 最终 tools/result 观察器核对原生加载或资源工具的真实值及最终渲染正文，记录 Session/Ticket/Assignment、请求、包摘要、工具调用及正文摘要。被策略替换、取消或失败的结果不记为读取。
2. 原提供商适配器在账本 dispatch 后，将实际检查/遮蔽后的序列化出站工具正文交给观察器；只有 Harness 历史和真实出站正文都匹配同一工具调用及摘要，才记录投递尝试。
3. 投递关联原预算账本调用。unknown/rejected 不视为成功消费；trace 明确显示 state、provider、model、transport。

提交 loaded 结果要求独立消费者 Session、成功归属调用、原生加载，以及业务规则、例外和模板的全部页面进入成功调用。baseline 必须零技能访问。每个请求最多一个不可变结果；幂等重放返回原收据，另一次尝试需新请求。

结果保存精确版本、输出、限制、轨迹与 modelCallIds，固定 status=unassessed、expertConfirmation=false。全部调用为 network 才标记 modelTransport=network，注入测试或未知传输记录为 injected_or_unknown。成功提交不代表规则正确、质量达标或正式发布。

## 数据、查询与恢复

共享 Store 的领域增量版本由 skills_schema=1 升为 2，新增 tacit_skill_access 和 tacit_skill_delivery；未知版本被拒绝。试用仍采用原不可变 tacit_revision、事件、事务及 Effect，依赖图连接候选→试用请求→试用结果。相关上游变更使旧结果需复核。

`GET /tacit/api/skills/trials?case=...` 返回只读请求、结果、原任务投影与读取/投递轨迹；`GET /tacit/api/skills` 同时包含试用信息。GET 不执行模型调用、不解除提供商等待、不自动重试。工作台提供明确的独立试用表单和未评分结果。

Store 重开测试验证确切绑定与轨迹保留并重新构建原生加载器。尚未完成真实模型在持久化 Harness 会话中断后的完整续接演练，不能把重开 Store 测试当作该验收通过。

## 验证与剩余边界

新增消费者专项测试覆盖原 Engine 派发、原生目录/加载、宿主技能隔离、资源分页、模型投递、无技能对照、失效/撤销、策略替换、路径限制和 Store 重开。提供商测试检查实际序列化且已遮蔽的 Responses 工具输出；HTTP 测试覆盖同源保护与只读空态。全量检查为 1,473 项测试、类型检查与构建通过。

这些使用合成场景和模型替身。加载/不加载目前是独立请求，尚未冻结配对的模型/输入/评分标准，也没有隐藏评测集、独立规则核验或质量判定器。下一步按 S06 实施，并保留真实模型、首项集成电路技能、业务核定及正式发布门禁。


后续进展（2026-11-06）：S06 的独立规则核验、冻结成对试用与语义评分工程链路已加入，见 [评测接口说明](tacit-skill-evaluation.md)。独立临时试用仍标记 unassessed，不能作为冻结用例结果冒用；真实模型与业务验收尚未关闭。该批完成时增量元数据为 skills_schema=3；Capability/双输出/Registry 批次已继续增量升级至 6。
