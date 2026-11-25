# Current work state and shared coordinator recovery (2026-11-24)

## Problem and changes

The stop button represented write permission, not whether the case had any executable work. It stayed enabled after interruption. Case control now projects `canStop` from case-scoped calls, native Session activity, executable assignments and queued coordination. A queue blocked by the shared coordinator's unresolved calls is not running. Explicit human stop/resume state remains separate; polling does not install a stop fence or resume anything.

The compact status icon previously mixed an animated container with a second pseudo-element spinner. It also rendered a ring for non-running states. Only executing/stopping states now own the child spinner, while blocked/stopped/waiting states have static icons. Reduced motion and stale polling stop animation. The saved-task continuation button uses white text at 12px.

The shared master Session had an unresolved call attributed to `feishu-inbox`, while workbench recovery only inspected calls attributed to the selected business case. Ordinary continuation appeared actionable but the ledger correctly refused further dispatch. Status now includes foreign unresolved calls on this exact coordinator Session, hides ordinary continuation, and opens an explicit recovery form showing exact origins/call IDs.

A separate approver-only shared-coordinator command requires a distinct unchecked consent, a digest of the exact call set/current delegation, and an authenticated signature. It retains unknown accounting, permits one continuation of the original coordinator for the selected case, and grants no subsequent retry allowance. Existing ordinary cross-case recovery protections remain unchanged. Duplicate submissions are idempotent; stale/new-call/running/revoked/stopped conditions reject without authorization. Other cases, stopped work and completed work are not restarted by this command.

## Provider diagnosis limits

The retained original call `call-3c1b0cfd-80a0-4570-8343-165cdfc1abc1` reached HTTP 200 and a completed SSE envelope, then failed wire validation. Its original diagnostic did not preserve the exact validation reason or raw response. This is not evidence of ECONNRESET, and the response cannot be declared successful or free. New failures record only fixed validation reason enums (empty output, unsupported output type, incomplete item, refusal/invalid text, etc.), never provider text or credentials. Validation and billing gates are unchanged. No historical failure was rewritten.

## Validation and deployment evidence

Evidence: `.artifacts/dt-current-work-recovery-20261124/`.

- 2249 Vitest tests passed across 123 files.
- 129 historical Node tests passed.
- TypeScript and isolated production build passed.
- Two safe deployments (initial and final refinement) checked restartProtection idle, held new dispatch, backed up the database, shut down gracefully, and restored the previous processing setting. No in-flight request was interrupted or retry authorized by deployment.
- Live status before: `canContinue=true`, no recovery item for the actual foreign blocker.
- Live status after: `canContinue=false`, exact coordinator recovery visible, `canStop=false`.
- Browser verification: blocked icon has no spinner; stop is disabled; shared recovery form is available in DT. Component validation checked a stationary spinner container, child-only rotation and white 12px saved-task button.

Actual charged continuation remains subject to the user's existing explicit unknown-result/fee recovery agreement; product repair alone is not evidence of successful model execution.

## Actual in-product continuation

The user explicitly confirmed the listed shared-coordinator record. The authenticated DT form submitted one recovery receipt at `2026-11-24T08:25:49.870Z`, `rev-c8565f27eb99a09b47cc810e4a626967ea679597d59483c57bf284923e3b5a1b`. The original coordinator Session resumed this business case. Multiple subsequent model calls settled successfully; live status and browser both showed real execution, with the stop control available again. The old call remains `unknown` with its original diagnosis plus explicit retry authorization. No new failure allowance was inferred. Business delivery is still executing; resumption is not claimed as completion.

All immutable domain revisions present before deployment were byte-for-byte preserved. The user-stopped ZKHW case remained unchanged. Evidence includes `recovery-receipts.json`, `post-recovery-calls.json`, `history-preservation.json`, `stop-disabled.jpg` and `recovered-running.jpg`.


## 新来源与定向复核的恢复

调查任务的绑定保持不可变。新增授权材料或原材料发生变化后，恢复入口生成普通 investigation.requested 交接，使用当前有效授权中原任务范围及新增来源；保留原 Session、候选、历史及费用。交接后旧任务不再占据“当前工作”或重复恢复入口，原记录仍可在工作记录查看。暂停、停止、撤权、在途执行及未知调用保护仍会阻止续接。

主 Agent 可用 tacit_task_recovery 的 source_scope 修复执行同一交接。需要修订原知识或成果时，使用 tacit_advance action=revalidate / targetRevisionId 复用 requestWorkTask；服务端绑定确切 target、owner、key、scope、CAS 和原范围内新增的授权材料，随后经现有 Engine 路由独立工作者。主 Agent 的 actions 会为报告中明确引用的受影响原知识或成果给出可执行命令。仅写入修订 ID 或重复向旧任务发“继续”不等于完成绑定。


### 部分候选更新与独立组件核验

候选整包被后续部分提交替代时，仍然禁止发布旧包。只有具备服务端确切复核交接、材料快照未变、全部组件仍为当前版本、且失效原因仅为整包结构替代的候选，才可继续该确切版本的独立核验。核验结果可完成原组件的定向复核；证据改变、组件更新、人工质疑或核验自身失效均不适用此例外。所有原失效、候选与核验记录保留。

协调交接派发失败时，以暂停状态、事件实际进入 Engine 与否、当前候选评估为恢复依据；实际接纳条件改变后允许有限重试，不能循环重派，也不能因后来无关版本沿用旧失败而阻塞当前候选。
