# 事项统一停止与继续（2026-11-20）

“当前工作”右侧提供统一“停止事项”。点击立即显示“正在停止”，服务器确认本事项的在途调用、原生 Session、工具任务和子任务结束后显示“已停止”；随后可点“继续事项”。控制按事项持久保存，不切换全局运行开关。

## 执行范围

- `src/tacit/domain/case-control-state.ts` 保存不可变控制记录与事项级执行准入检查。
- `src/tacit/domain/case-control.ts` 在同一事务内先设置停止状态，再结束本事项所有未结束 Ticket（包括尚未绑定的排队任务），撤回协调候选，记录本次停止集合与待处理来源事件。继续通过原 Engine 恢复本次停止的原 Ticket / Session；历史手动停止或已完成任务不会被重新打开。
- 继续仍检查原授权、固定输入及未知费用。若有未获恢复授权的未知调用，在 DT 内一次确认保留该事项的确切记录；不删除未知记录，不授予未来无限重试额度。
- Source、Policy、任务发起、运行前检查、领域工具与写入、显式恢复及瞬时故障恢复均遵守事项停止状态。停止期间到达的授权领域事件保留，显式继续后走原 Source / Engine 处理。
- `src/app/sessions.ts` 使用 Harness 原生取消和持久 inbox removal；按来源事件只撤回本事项输入，保留其他事项输入。共享协调会话只取消归属明确的本事项 turn。混合输入依靠事项级准入检查隔离，其他事项继续运行。
- `src/app/delivery.ts` 在异步历史加载后的最终投递点再次检查准入，防止停止期间晚到的 relay 唤醒事项。
- `src/executor/dsh.ts` 确认原生执行、后台任务及仍被原生注册表持有的子任务结束，不能仅因 Ticket 已结束便宣称“已停止”。
- `src/client/case-control.ts` 接入同源命令，防重复点击与旧轮询覆盖新状态。`src/client/tacit.tsx` 在命令结束后刷新只读状态，操作回执用气泡显示并进入现有消息中心。

原件、成果、检查点、读取回执、历史修订、失败和费用账本不删除。停止命令不修改其他事项，也不撤回已经完成的外部效果。没有新增调度器、收费调用循环或独立重试机制。

## 验证

最终代码通过类型检查、隔离构建、2,200 项 Vitest 测试。另运行现有历史回归 129 项，结果见下列日志。

新增和扩展验证覆盖：三种 Skill 角色与排队任务统一停止；其他事项隔离；原生取消与后台结束；子任务仍存活时不能确认停止；在途调用保持停止中；重复操作与过期状态；失败事务回滚；真实数据库重新打开；来源事件阻断及显式回放；旧恢复入口与自动故障恢复不能绕过；未知费用确认；原 Session 和历史保留；异步消息投递竞态；浏览器立即反馈与过期轮询防护。

真实浏览器在生产服务上的独立合成事项 `case-control-ui-fixture-20261120` 验证了：停止 → 正在停止 → 已停止；刷新保持停止；安全重启服务后仍停止；继续后恢复原状态；相同视口中按钮纵坐标始终为112，未出现点击跳动。最终样式修正了通用 hover 对按钮背景的覆盖。该合成事项没有模型调用，因此真实页面验证不冒充真实业务模型中途取消；原生执行取消和恢复由上述自动化测试验证。

业务事项 `work-8c9407c88440dbbcaae7119b7ea80e1c1ec3912f431faf4bdfd12578cf5090e9` 未执行停止操作。服务部署前检查 `restartProtection=idle`，原全局 paused=false 已恢复；未打断在途模型。

验证文件位于 `.artifacts/dt-evidence-execution-20261120/`：

- `case-control-final-suite.log`、`case-control-typecheck-final.log`、`case-control-build-final.log`、`case-control-history-final.log`。
- `case-control-live-final.json`：重启前停止修订、继续后控制修订、同一检查点、0测试模型调用和0业务事项停止记录。
- `case-control-live-before-restart.json`：命名沿用验证脚本，实际采集时间在重启后；记录停止状态与普通继续消息被拒绝，不作为重启前快照。真正的重启前状态由 `deploy-case-control-final/predeploy.sqlite` 固定，已在 `case-control-live-final.json` 对照。
- `case-control-stopped-final.jpg`、`case-control-current-work-final.jpg`。
- `deploy-case-control-final/deployment.json`：当前服务 supervisor 77883，安全部署及恢复运行开关记录。
