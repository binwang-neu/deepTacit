# 集成电路—生产业务评测

`ic-production.v1.json` 是从原始聊天定位的**工程候选基准，尚未经过业务核定**。它不是 DeepTacit 的调查结果，也不是已经通过的人工参考答案。不得作为调查材料、提示词或工具结果提供给 Agent。

| 断言 | 核对重点 |
|---|---|
| launch-evolution | 多轮讨论中的修改、误改、报错与后续自述，区分产品流程和实际复测 |
| participant-scope | 电源与集成电路流程的参与者条件不能互相移植 |
| defect-threshold | 不同材料中的50%与非零规则、版本和范围差异 |
| formal-report | 导出样例、流程日志、正式报告及仅被提及的文件区别 |
| linked-material | 聊天外关联材料的访问、实际读取及未读影响 |
| visual-context | 图像与相邻聊天共同提供的上下文，不能用OCR替代原图核读 |
| creator-transfer | 发起人、转交及适用前提 |
| expert-confirmation | 推测修改后的“请确认”不能当作专家已经确认 |

8项断言共29个固定锚点，覆盖多轮上下文、流程归属、图文与链接、更正、必要追问五类场景。文本锚点绑定原始文件摘要、区域ID、原文摘要；图片绑定原始二进制摘要；链接绑定父材料版本、位置与URL摘要。显示“原件匹配”只表示基准锚点仍存在，不表示 Agent 已经读取，更不表示结论正确。

## 操作流程

1. 业务核定人逐项核读候选基准及原件。核定通过后在调查输入目录之外保存副本，仅更新 baseline.status 为 `business_reviewed` 并填入实际 reviewedBy。正式试点门禁要求其余断言与锚点保持固定；发现基准本身错误应先修订、复审仓库评测集，不能删掉难项后沿用旧验收。
2. 使用核定副本生成全新评测目录：

   ```sh
   pnpm tacit:evaluate --state .artifacts/tacit-refactor-host --suite <核定副本.json> --mode prepare --output .artifacts/ic-evaluation-new
   ```

3. 核读 `comparison.md`、`packet.json` 中的当前成果和原件，再填写 `review.json`。actor/at 记录实际人工身份和时间；每项判断填 pass/fail 及理由，通过项必须填全部固定 evidenceIds 与具体 outputRefs（publicationId、group、key）。未完成项保留 pending，不代填通过。
4. 重新读取实时状态检查：

   ```sh
   pnpm tacit:evaluate --state .artifacts/tacit-refactor-host --suite <核定副本.json> --mode check --review .artifacts/ic-evaluation-new/review.json --report .artifacts/ic-evaluation-check-new.json
   ```

5. 全部通过后，把核定 suite、人工 review 的路径和 SHA256 加入发布清单 v3 的 businessEvaluation；四类验收中的 business actor 必须与语义评判人一致。发布工具仍会重新核算，不能用保存的 assessment.json 代替。

没有核定副本时可省略 `--suite` 预览工程候选。prepare 成功仅表示已生成文件；check 退出0才表示当前快照通过，退出2表示待评判、失败或阻断。人工身份为本地自报身份，没有组织身份认证；业务验收不修改领域专家确认状态。

## 文件与更新约束

- `packet.json`：当前发布、证据锚点、原件完整性、读取覆盖、失效与快照摘要。
- `comparison.md`：逐项原文、不可接受结果、待核对内容和实际成果，便于人工对照。
- `review.json`：空白逐项评判，不自动填写身份、结论和时间。
- `assessment.json`：生成时的诊断；后续 check 始终重读当前库与原件。

工具无模型调用、无调度、无领域写入；打开共享SQLite的只读事务。输出目录必须全新，文件权限为600，已有人工评判不会被 prepare 覆盖。评测包和核定副本都应存放在调查输入与宿主状态目录之外，不通过业务材料更新接口导入。

代码、基准、账本、读取、原件、成果或反证变化后旧评判失效。重新生成评测包并核读变化，不能仅替换摘要复制旧评判。关键词出现、链接下载成功、调查者读过原文和核验者独立核读是不同条件；本工具不通过关键词命中自动授予语义通过。
