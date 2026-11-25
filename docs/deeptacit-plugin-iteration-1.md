# DeepTacit 可安装插件：迭代 1 实施记录

日期：2026-11-06

## 结论

本迭代已把 DeepTacit 的正式验证入口从仓库 `link:` 开发宿主扩展为可审计 tarball，并证明该 tarball 能安装到全新隔离 DeepSeek Harness Web Profile。安装后的 DeepTacit 复用该 Profile 唯一的 WebServer、认证、Session、LLM 和插件生命周期；DeepTacit 插件本身不创建专属端口或第二套认证。

`scripts/tacit-host.ts` 继续保留为开发、故障复现和迁移演练工具，不再作为正式插件安装证明。

最终验收包为 `.artifacts/deeptacit-plugin-iteration-1-release/dsh-superagent-0.1.0.tgz`，SHA-256 为 `9ba58a63eb1fd294cf914aa58b233a43a6dc7c066d9dc5c536a534ea88fbdc6e`。包审计报告为 `.artifacts/deeptacit-plugin-iteration-1-release/package-report.json`；隔离生命周期报告为 `.artifacts/deeptacit-plugin-smoke-iteration-1-release/smoke-report.json`。smoke 使用随机端口 52016，结束后无监听；原共享开发宿主 4322 在验收前后保持运行且未被修改。

## 已完成范围

### 包与安装

- `pnpm plugin:pack` 先构建，再生成 tarball，并检查发布文件白名单、必需入口、DSH bundle 元数据、开发绝对路径和明显凭据泄漏。
- 包仍保留内部兼容 ID `dsh-superagent` 和版本 `0.1.0`。
- tarball 只包含构建入口、bundle patch、locale、README、提示词和内建 Skill 资源；不包含源码、测试、脚本、`.env`、状态、业务数据或日志。
- `pnpm plugin:smoke` 创建全新隔离 Profile，从 tarball 而不是 `link:` 安装包，并使用全新状态目录和空材料目录。

### 同宿主与认证

- 插件挂载到 Profile 自己的 WebServer；验证脚本只配置一个随机测试端口。
- 未认证宿主根页面返回 401。
- 使用该宿主打印的认证引导取得同一个宿主 Cookie 后，根页面返回 200。
- 同一 Cookie 访问 `/tacit/api/status` 和 `/tacit/workbench` 均返回 200。
- 未启动或探测 DeepTacit 专属 4322 服务。

### 品牌边界

- 服务端入口不再安装 `installHostBrand`，不再改写宿主 HTML 或客户端 bundle。
- bundle patch 不再禁用 `ui-brand-official`。
- 客户端不再注册 `sidebar.brand.mark`、`sidebar.brand.name` 或 `conversation.hero.brand.mark`。
- 客户端不再 shadow/reorder Harness 原生 Plugins 入口。
- DeepTacit 只注册自己的工作台、运行管理和 Plugin Manager 配置页；自己的侧栏入口继续使用 DeepTacit 图标。

### 生命周期

隔离 Profile 已实际验证以下序列：

1. 从 tarball 安装并启动：宿主、状态 API、工作台均正常。
2. 停用 DeepTacit entry：宿主仍正常，DeepTacit API 和工作台路由返回 404。
3. 重新启用：原状态目录重新打开，API 和工作台恢复 200。
4. 再次停止并重启 Harness：API 和工作台恢复 200。
5. 每次停止均在 30 秒内优雅退出，没有使用 SIGKILL。

### 业务边界

- 验证只使用新建隔离状态和空材料目录。
- 没有读取或写入真实试点。
- Skill 编译器仍固定生成 `status=draft`、`expertConfirmation=false`。
- Skill 列表仍固定 `releaseAvailable=false`。
- 本迭代没有实现 S07 人工发布，也没有宣称真实模型或业务验收完成。

## 验证命令

```sh
pnpm typecheck
pnpm exec vitest run \
  tests/bundle-patch.spec.ts \
  tests/index.spec.ts \
  tests/client.spec.tsx \
  tests/tacit-skills.spec.ts \
  tests/tacit-skill-consumer.spec.ts \
  tests/tacit-skill-evaluation.spec.ts
pnpm check
pnpm plugin:pack --output .artifacts/deeptacit-plugin-iteration-1-release
pnpm plugin:smoke \
  --package .artifacts/deeptacit-plugin-iteration-1-release/dsh-superagent-0.1.0.tgz \
  --output .artifacts/deeptacit-plugin-smoke-iteration-1-release
```

## 自动验收项

| 项目 | 通过条件 |
|---|---|
| 发布包白名单 | 无源码、测试、脚本、`.env`、状态、业务数据和日志 |
| 必需入口 | `lib/index.js`、`lib/index.d.ts`、`lib/client.js`、`cordis.patch.yml` 存在 |
| 安装来源 | Profile 依赖是 tarball `file:`，不是 `link:` |
| 宿主认证 | 未认证 401；认证后宿主、DeepTacit API 和工作台 200 |
| 停用 | 宿主 200；DeepTacit API 和工作台 404 |
| 重新启用 | DeepTacit API 和工作台恢复 200 |
| 重启 | DeepTacit API 和工作台恢复 200 |
| 优雅停止 | 四次宿主停止均无需 SIGKILL |
| 真实试点隔离 | 新状态、空材料目录，`realPilotWritten=false` |
| Skill 发布边界 | 草案、无专家确认、正式发布不可用 |

最终执行结果：专项 6 个测试文件、48 项测试通过；`pnpm check` 的 typecheck、完整 Vitest、Node tacit 测试和生产构建全部退出 0。最终包 402054 bytes、29 个归档条目，五项包审计全部通过。隔离生命周期四阶段全部通过，认证状态分别为未认证根页面 401、认证根页面 200；启用阶段 API/工作台 200，停用阶段均为 404。

## 未纳入本迭代

以下内容仍属于后续迭代：

- 把正式 provider 凭据从开发 `.env` 完整迁入 Harness credential/provider 服务。
- 为新安装自动分配宿主管理的默认插件数据目录；当前仍需 Profile patch 明确配置绝对 `stateDir` 和 `inputRoot`。
- 组织级登录主体、RBAC 和 S07 人工签署。
- schema 升级注册表、卸载数据策略和正式回滚矩阵。
- 将同源 iframe 工作台迁移为全原生 React 页面。
- Plugin Manager/catalog 正式发布、签名或公共注册表发布。
- 真实 provider/model 预算、真实业务评测和正式 Skill 发布。

因此本迭代的完成定义是“可安装插件的工程闭环”，不是“生产发布完成”或“业务 Skill 正式验收完成”。
