# Feishu intake recovery and receipt visibility · 2026-11-25

The ZKHW matter had two independent states: the human had stopped its business execution, and the optional Feishu startup probe had failed. The old watch/history loops returned permanently when that probe failed. A valid incoming message could also be absent from the matter because the old observation path discarded intake while business work was paused.

`Setup.recoverFeishu` now probes only the enabled optional bot, shares concurrent probes, and applies a result only while setup identity and lifetime remain current. Source watch, history and chat-name loops wait with abortable bounded backoff rather than exiting on the startup failure. This does not restart Harness, approve paid calls, or resume a stopped matter.

Authenticated authorized messages are retained as immutable per-case receipts even while business execution is stopped. Inbox replay is bounded by a durable subscription cursor, the original subscription time, source identity and current grants. Only latest message versions are dispatched, once, through the existing domain event path after explicit continuation. Revoked or disconnected sources cannot dispatch saved receipts. Original materials, revisions, unknown-cost history and stop controls remain intact.

The information-source view separates connection health from processing authorization, shows receipt/classification times and pending count, and refreshes these fields without replacing forms. DT includes reconnect and an advanced same-application direct-route repair. The latter verifies official identity before saving a route and preserves the original private configuration; it does not reroute other websites. The live connection recovered using the existing route; the direct-route repair was covered by isolated tests, not applied to the healthy live connection.

Live evidence: the private message created at 2026-11-25 11:23:40 Beijing was recovered at 12:03:22; an earlier message was also retained. The UI displayed “在线收件”, “事项已停止 · 仅保存消息，不执行任务”, and 2 pending messages. No real stopped matter was resumed to test paid processing. Resume/idempotency, source disablement, startup recovery, edited-message replay and case isolation were verified in automated tests.

UI adjustments in the same iteration unify relation-toolbar controls to 32px height / 12px type and the existing green palette; the Skill compilation button has white 12px text. Matter order is presentation-only browser-profile storage, with native drag/drop, embedded pointer grip dragging and Alt+arrow keyboard ordering. Sorting does not submit business commands.

Validation artifacts live under `.artifacts/dt-feishu-always-on-20261125/`: final full suite 2297 passed, 129 historical Node tests passed, and TypeScript plus isolated build passed. Deployment waits for `restartProtection=idle`; the previous paused setting is restored by the authenticated API. Browser screenshots record the actual toolbar, compilation button and source receipts.

## 部署后真实验证（2026-11-25）

飞书事件连接、历史补收均已就绪。ZKHW 持续信息源显示“在线收件”，已补收2条消息，其中最新消息业务时间为11月25日11:23:40（北京时间）。实际浏览器确认：最近收件12:03、2条待分析、事项已停止，仅保存消息不执行任务，并提供原连接重试入口。截图见证据目录 verified-inbox.jpg。

对比两次安全部署前快照，5489/5491条既有修订均未丢失或改写；ZKHW全部2785条模型调用记录逐字保持一致，无新增模型调用。事项控制仍为第6版 stop，委托仍为第17版 paused。没有擅自恢复该事项，没有新增费用授权。完整对比及原消息定位见 verification.json。

2292项 Vitest、129项历史测试通过，TypeScript与生产构建通过。自动重连、停止期间收件和继续后的最新版本去重释放已用故障回归验证；生产事项保持停止，因此未在生产触发后续业务模型执行。

A live performance regression was found during validation: frequent receipt status refreshed the whole historical dependency graph. Live status now reads only observation/message/review receipts; typed revision reads avoid loading unrelated material bodies for inbox replay. The real ZKHW receipt endpoint responded in 653ms, and the final host retained its original process with zero watchdog restarts during final verification. Pointer-handle dragging was exercised in the embedded browser; reload preserved the order, then the test restored the original ordering.

## 用户新消息复验（2026-11-25 14:19，北京时间）

用户真实发送“收件验证 1125”：14:19:05.622发送，14:19:25.278已持久保存，耗时19.656秒。仅1份回执，无派发事件；原2785条模型调用逐字保持，旧修订无改写。DT实际来源页面显示最近收到14:19、在线收件、2条待分析及事项停止。另重跑4文件220项针对性测试全部通过。

本轮未恢复生产事项或批准待确认调用，不能据此声称生产业务续跑已验证；该路径使用隔离故障测试验证。本轮另外观察到外层Harness页面WebSocket连接generation超时，直接DT页面可用，此项与飞书收件结果分别记录，尚未修复。完整证据为 reverification.json、reverification-tests-direct.log、reverified-inbox.jpg。
