# DeepTacit 本机入口与登录恢复

本轮补齐了本机启动、原生登录交换、401恢复指引及登录恢复后的页面同步。鉴权仍由 Harness Connection 持有，没有向匿名网页提供登录令牌，也没有延长 Cookie 有效期或关闭认证。

## 使用

在项目目录双击 `打开 DeepTacit.command`，或运行 `pnpm tacit:open`。入口检查现有服务；服务离线时启动原有 supervisor，在线时复用原进程并读取当前安全登录引用，不为登录恢复重启服务或创建新数据库。默认是本机4324端口和原案件数据库。

`--target '/tacit/workbench?case=...'` 可指定返回的事项；`--check --no-start` 仅验证登录交换和健康状态；`--prepare --no-start` 为本机集成准备私有登录跳转文件而不打开默认浏览器。后两者的控制台回执不含 Token、Cookie 或登录URL。Codex内置浏览器按项目 AGENTS.md 使用同一私有引用，在工具运行时完成原生登录并验证实际工作台，不能仅检查端口后打开普通地址。

浏览器已有有效登录态时按原生Cookie进入页面。普通根链接或嵌入工作台失去登录态时显示中文恢复说明，并保留可校验的原事项位置；只在本机可信入口重新登录。页面轮询收到401时显示恢复气泡及指引，不刷新草稿或派发任务；登录恢复后，原只读轮询自动恢复同步。已经停止的事项仍保持停止。

## 修改位置

- `src/tacit/domain/browser-entry.ts`：根入口适配器；原生 `authorizeIndex` 决定 Token/Cookie 是否有效，适配器仅改变401展示和清洁跳转目的地。登录后的 index.html 仍由原生静态宿主鉴权和渲染。只接受当前本机authority与GET/HEAD，保留合法工作台目标及会话深链接。
- `src/tacit/domain/bindings.ts`：在现有宿主组合中安装入口；每次启动写入本机私有 `state.host/browser-entry.json`。该文件为0600，HTTP不能下载。
- `scripts/tacit-open.ts` 与 `打开 DeepTacit.command`：本机可信入口、重复启动锁、受限启动等待、原生登录交换和实际DT健康检查。私有跳转HTML为0600；OS打开参数只包含本机文件路径，不包含Token。
- `src/tacit/domain/workspace-http.ts`：GET未认证嵌入页面提供同一恢复说明，API和提交操作继续拒绝未认证请求。
- `src/client/tacit.tsx`：区分401与网络故障，保留未发送内容，在恢复Cookie后继续只读同步。
- `AGENTS.md`：固定本项目的启动检查和安全登录操作要求，避免再次只验证端口或向未登录浏览器打开普通根地址。

## 验证

全量2,209项Vitest、129项历史回归、类型检查及构建通过。新增8项入口测试，并增加登录失效后保留草稿、恢复同步的客户端测试；覆盖匿名请求、无效/重复Token、原生Cookie属性、目标与会话深链接、Host拒绝、HTML注入、私有文件权限及符号链接、旧引用不触发重复启动、无敏感输出等。

真实部署的无Cookie根入口、错误Token和嵌入工作台均返回401中文恢复页，不签发Cookie；匿名业务API仍返回401。真实本机入口通过原生Token交换及带Cookie的DT健康检查。使用当前私有入口在Codex内置浏览器实测返回原ZKHW事项，URL已移除Token，事项仍为“已停止”，193/193的核验检查点仍保留。此操作没有恢复业务任务或授权未知费用。

图形界面双击启动文件的默认浏览器端到端验证未取得可确认结果：Terminal界面访问被工具限制，Safari界面读取超时。已完成的真实验证是CLI准备/认证检查，以及同一安全入口在内置浏览器的登录和页面返回；不把这两项写成默认浏览器双击已通过。

证据目录：`.artifacts/dt-browser-entry-20261123/`。包括 `tests.log`、`history.log`、`typecheck.log`、`build.log`、`http-verification.json`、`restored-workbench.jpg` 及 `deploy/deployment.json`。部署前确认原生执行空闲，保留部署前数据库，原全局暂停开关已恢复；没有中断在途模型。
