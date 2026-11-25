# deepTacit 系统架构

日期：2026-11-04。依据当前 src/tacit 实现。

当前系统为本地单体应用：Node.js 负责页面、业务工作流与模型调用，Python及本机OCR处理材料；SQLite和文件系统保存状态与证据。下图是模块职责划分，各层不是独立部署的微服务。

图中重点是目录业务调查主路径。原粘贴文本分析仍由AnalysisJobs单独执行，直接调用模型并复用配置和协议转换；其任务状态保存在原工作台数据库。固定演示使用独立数据库且不调用模型。

```mermaid
flowchart TB
    User["业务专家 / FDE"]
    Files["原始材料<br/>聊天DOCX / PDF / XLSX / 图片 / 文本"]
    Remote["关联材料<br/>来源链中的飞书 / 金山链接"]

    subgraph DT["deepTacit 本地应用"]
        UI["Web工作台 / CLI<br/>目标与范围 · 调查进度 · 证据查看 · 逐条审阅"]
        HTTP["应用入口<br/>Node.js HTTP · 本地访问 · Origin / CSRF校验"]
        Flow["业务执行层 Investigations<br/>Run / 阶段 / 检查点 / 停止续跑<br/>预算 / 项目租约 / 缺口记录"]
        Tools["材料工具层<br/>目录采集 · 哈希去重 · 结构解析 · OCR<br/>区域检索 · 外链只读获取 · 快照与覆盖记录"]
        Harness["可选 Harness 调查运行时<br/>Agent循环 · 受限工具调用 · 会话恢复"]
        Analysis["分析与知识层<br/>分段分析 · 交叉综合 · 业务范围约束<br/>引用校验 · 冲突保留 · 知识修订与差异"]
        Port["统一模型调用端口<br/>Responses / Chat Completions<br/>调用意图 · 超时取消 · 用量与费用估算"]
        Guard["共享模型出口<br/>提交前遮蔽与审计<br/>有界HTTP / 安全错误诊断"]
        Context["事项上下文与补证<br/>跨材料编号线索 / 时间与说话人<br/>最多两轮、八个任务"]
        Current["当前知识与依赖视图<br/>历史版本 / 有效审阅 / 更正影响<br/>候选回答与语义评测"]
        Review["版本审阅与导出<br/>确认 / 驳回 / 补证 / 调整范围<br/>JSON / Markdown / 证据ZIP"]
        UI --> HTTP --> Flow
        Flow --> Tools
        Flow --> Analysis
        Flow --> Context --> Analysis
        Analysis --> Current --> Review
        Flow -. "选择Harness时启用调查Agent" .-> Harness
        Harness --> Tools
        Harness --> Port
        Analysis --> Port
        Analysis --> Review
        HTTP --> Review
    end

    LLM["外部模型服务<br/>当前：xAI网关 / Responses API<br/>兼容：DeepSeek及其他已适配接口"]
    subgraph Store["本地持久化"]
        Cases[("tacit.sqlite<br/>事项 / 粘贴记录 / 历史文本分析与反馈")]
        Runs[("execution.sqlite<br/>Run / 来源档案 / 读取记录 / 模型调用<br/>证据 / 知识与成果版本 / 审阅记录")]
        Blobs["execution/blobs<br/>原件快照 / 图片 / 远端内容快照"]
        Sessions["execution/sessions<br/>Harness会话JSONL"]
    end
    Output["五类输出<br/>事项理解 · 工作知识 · 具体成果<br/>必要追问 · 证据记录"]

    User --> UI
    Files --> Tools
    Tools --> Remote
    Port --> Guard --> LLM
    HTTP --> Cases
    Flow --> Runs
    Review --> Runs
    Tools --> Blobs
    Harness -. "仅Harness模式" .-> Sessions
    Review --> Output
```

## 业务执行过程

```mermaid
flowchart LR
    A["盘点"] --> B["解析"] --> C["关联材料调查"] --> D["事项上下文分析"] --> I["分析后补证（最多两轮）"] --> E["综合"] --> F["校验"] --> G["发布候选成果"]
    G --> H["人工逐条审阅"]
    H -. "新资料 / 更正 / 增量运行" .-> A
```

采集模式在调查阶段后结束，不调用模型、不生成业务知识。完整模型模式继续分析、综合和发布；发布不代表业务定版。人工审阅以独立记录绑定明确版本，模型不能把候选状态自行升级为专家确认。

Harness只作用于可选调查阶段，业务Run掌管主阶段、预算与完成条件。默认有界工作流也可直接调用统一模型端口。业务知识和证据不依赖Harness会话内部对象。

## 代码对应

| 职责 | 实现 |
| --- | --- |
| 服务与工作台 | src/tacit/server.ts、page.ts、panels.ts、cli.ts |
| 调查页面与HTTP | src/tacit/execution/page.ts、http.ts |
| 主阶段编排 | src/tacit/execution/service.ts |
| 材料导入与解析 | src/tacit/ingest/index.ts、parse.py、vision.swift |
| 外链读取 | src/tacit/execution/links.ts |
| 可选Harness | src/tacit/execution/runtime.ts |
| 模型配置与协议 | src/tacit/deepseek.ts、llm-protocol.ts |
| 统一调用、证据校验与修订 | src/tacit/execution/model.ts |
| 业务契约与数据库 | src/tacit/execution/types.ts、repository.ts；原工作台store.ts |
| 导出与评估 | src/tacit/execution/export.ts、evaluate.ts |

## 当前实现边界

- 图片经本机OCR进入文本分析；尚未启用原生图像模型。音视频转写和直接IM消息同步未包含在本图实现范围内。
- 飞书/金山适配器已有实现，真实授权及复杂画布/虚拟表格的完整读取仍待验收。
- 模型生成的业务知识保持候选；引用定位通过不证明语义支持充分，仍需业务审阅。
- 当前xAI Responses最小请求返回HTTP 429，尚未完成真实模型的端到端业务验收。

运行、预算与验收详情见[tacit-execution.md](tacit-execution.md)。

2026-11-04架构优化已增加共享模型出口、分析后补证、当前知识/依赖视图、SQLite v2组件存储和材料处理Worker。粘贴文本分析也经过共享出口，但仍保留历史任务接口。具体实现与尚未完成的语义能力见[tacit-optimization-v2.md](tacit-optimization-v2.md)。
