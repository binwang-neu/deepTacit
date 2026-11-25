# 跨流程 Skill 提交与产品内恢复（2026-11-18）

## 根因与修复前记录

事项 `work-8c9407c88440dbbcaae7119b7ea80e1c1ec3912f431faf4bdfd12578cf5090e9` 的作者任务 `80cf024b1123e95acdf2ce4d8e2db32f` 已保存草稿第271版，但没有电源 Skill 候选。六项知识具有三种原始 process（电源模块生产与科研、生产、科研），草稿头部采用第一种名称。`skills/service.ts` 即使对 v3 也要求所有知识与包头具有相同非空 process，`SkillSpecSchema` 又复用必须非空 process 的知识 ScopeSchema，使合法共同范围无法表达。single/pack 是包装方式，不应决定业务规则的共同流程。

第二个问题是恢复闭环：作者正确报告工程契约阻塞后，普通协调注记不能恢复 blocked Assignment；产品“继续委托”只重启协调，不知道安全、具体的草稿修复办法。重复“继续”无法改变相同校验。

修复前只读快照：`.artifacts/skill-scope-20261118/baseline.json`。部署前 SQLite 备份位于其 `deploy/predeploy.sqlite`；历史失败、原草稿、原始知识、费用及未知调用不改写。

## 开发与完成条件

1. v3 Skill 头部允许空 process 作为路由包络；知识 ScopeSchema、逐规则 sourceScopes 和 legacy v1/v2 仍保持原有约束。所有显式非空字段必须与引用原知识相符，不允许伪造原知识范围。
2. `skills/scope.ts` 从不可变知识计算共同范围；`tacit_skill_context` 在大摘要及分页正文都返回 authoring.scope。编译 SKILL.md 及业务规则引用说明空范围不代表通用授权。
3. `skills/drafts.ts` 提供只读范围冲突诊断及有限确定性修复；`tacit_skill_draft_repair_scope` 只修改当前作者草稿头部，按 CAS 新增不可变修订。不会改规则、推断性质、规程、证据或门禁。
4. `domain/skill-recovery.ts` 识别同一有效请求的 blocked 作者及可修复草稿，在当前工作显示“检查原因并继续”；抽屉显示原因、草稿版本及“修复草稿并继续”。POST 再核对草稿版本、原任务、输入快照、授权、暂停和整个 Session 的未知调用/运行状态，经原 Engine 恢复原 Session，指导作者调用修复工具和 commit。GET/轮询不启动工作，无第二执行器或重试循环。
5. 产品操作记录使用原领域不可变消息与幂等回执。重复点击、过期请求和仍在运行的任务不能重派；未知费用必须走既有产品恢复授权。无法确定安全修复时不猜业务范围，也不任意执行代码。
6. 自动化验证与正式运行验证分别记录；必须观察原作者真实工具提交产生候选，候选不等于独立核验或发布通过。

## 工程验证

- 类型检查与隔离完整构建通过，保留此前 logo 修复。
- 2097 项 Vitest 全量通过（`--maxWorkers 4`）。首轮并发全量出现外部 LibreOffice 转换5秒超时和新模块文档索引遗漏；补齐索引、限制并发后全量通过，没有跳过测试或放宽断言。
- 128 项历史 Node 测试通过。
- 新测试使用真实 Engine/领域仓储合成夹具验证：失败提交无半写、CAS单头部修复、原证据独立读取门禁、sourceScopes不扩权、推断保留、历史不改写，以及产品内同Session恢复、过期/重复/暂停/越权/未知费用阻断。
- 真实部署前 restartProtection=idle，暂停新任务后再次核对并备份，优雅重启；部署没有中断在途请求，也没有授权任何未知调用。恢复原 paused=false。
- 实际产品操作及后续提交结果见本目录的真实验收补记和 `.artifacts/skill-scope-20261118/`。

## 真实验收补记

已在真实 DeepTacit 页面点击“当前工作 → 检查原因并继续 → 修复草稿并继续”，由正式 Engine 将原 Ticket 增加一个恢复 Assignment，复用 `worker-80cf024b1123e95acdf2ce4d8e2db32f`，没有重建请求或作者。

原作者实际调用 `tacit_skill_draft_repair_scope`，按CAS将271→272，只改header.scope（共同product为电源模块，其余不同字段为空）。随后实际commit反馈两处引用与选定知识不匹配；作者在原Session独立补读所指知识/discovery及原文，仅修research-composite与research-pool的引用片段，272→274。没有改业务指令、性质、原范围或限制，也没有请求用户/工程再介入。

19:52:52 成功提交候选 `rev-d6f21a826410d5eb0dbf192f4638daa521b31a34534deba265c645c68838e273`（第1版）；对应真实模型调用 `call-65a96f1d-caea-407a-be83-bde4ee6bdc93` 已结算，Harness tool call `call_833c07da0c3e4bb0acfbcb97e1de583c` 的结果为成功。作者随后正常报告ready并结束。新候选包含6条规则、7项能力/flows、16个条件、52个节点、55条边和39条路径；两条推断保留推断，逐规则sourceScopes与六项不可变知识逐字一致。

真实验收脚本逐项比较部署前备份：全部已有领域修订和模型调用记录（含未知费用记录）保持不变，原blocked报告保留；inputs/outputs/steps/questions/procedure与第271版一致，头部仅scope变化，规则文本仅两条citations映射变化。下载接口真实返回51,362字节、13文件的Skill包，SKILL.md含路由范围边界，procedure.json保留7个flow。

协调者已自动创建该确切候选的独立Skill核验请求 `rev-58bf638428a026e1dbba4c20efe3f0cbba7fb32d1bf8ba7f7455dd1aa9721508`。这是核验衔接，尚未宣称独立核验、隔离试用、正式发布或真实业务验收通过。

可核对产物：

- `.artifacts/skill-scope-20261118/live-acceptance.json`：不可变历史比较、精确范围、能力与下载验证。
- `.artifacts/skill-scope-20261118/harness-recovery-trace.json`：修复及三次commit的真实工具/模型关联；两次引文拒绝仍保留，没有只记录最后成功。
- `.artifacts/skill-scope-20261118/recovery-entry.jpg`：产品内诊断及修复入口。
- `.artifacts/skill-scope-20261118/skill-created.jpg`：工作台真实Skill卡片与后续协调。
- `.artifacts/skill-scope-20261118/verified-skill-draft.tar.gz`：从正式下载接口读取并验证的草案包。

末次运行核对：上述核验请求已由正式Engine派入新的独立checker Session，任务处于running；不是仅生成未执行的请求。具体Ticket及Session保存在live-acceptance.json。
