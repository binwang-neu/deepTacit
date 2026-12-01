# DeepTacit local startup

When asked to start or reopen DT, use the trusted local launcher, preserving the existing state:

- Run `node --experimental-transform-types --disable-warning=ExperimentalWarning scripts/tacit-open.ts --check --no-start` to check an existing host. An HTTP listener alone is not proof that the browser can use DT.
- The default local deployment is port 4324 with `.artifacts/work-context-pilot-20261111/state`. Do not create a new state directory or restart a running host merely to recover browser login.
- `scripts/tacit-open.ts` starts the existing supervisor if offline and opens a private local login handoff in the default browser. `--prepare` prepares that handoff without opening another browser; `--check` is read-only and never starts a host.
- For an in-app browser, read the current `.artifacts/work-context-pilot-20261111/state.host/browser-entry.json` inside the tool runtime, validate its loopback origin, and navigate to its native `loginUrl` with the intended `tacit` workspace target. Never print the URL, Token, cookie or file contents in messages, tool output, prompts or reports. Use the browser tool to perform and verify browser actions.
- Do not use a bare root URL as the login bootstrap when the browser is unauthenticated. Do not disable authentication or expose a server endpoint that gives anonymous pages the private login reference.
- Verify the actual browser workbench after login before reporting success. Starting the host or restoring login must not resume stopped matters, authorize unknown model calls, or change budgets.
- Deployment must honor `restartProtection` in `scripts/tacit-host-health.ts`; never interrupt in-flight model calls or Harness steps for a deployment.

## DT development with Agent Skills

Load the skills relevant to the current change. Use [the installed Agent Skills snapshot](https://github.com/addyosmani/agent-skills/tree/e997ac5b9a74eab332d5e9793bb38a38c8cfdd74) alongside the repository's [architecture](docs/007-architecture.md) and [verification commands](README.md#运行与验证).

| DT task | Skills | What to verify |
| --- | --- | --- |
| Task interruption, stalls, or unexpected retries | `debugging-and-error-recovery`, `observability-and-instrumentation` | Identify the affected case and last durable step. Trace task, session, and model-call state. Verify that continuation uses saved progress and avoids duplicate dispatch. |
| Workbench UI, navigation, or slow pages | `frontend-ui-engineering`, `browser-testing-with-devtools`, `performance-optimization` | Use the authenticated DT workbench and available browser tools. Exercise the affected flow, including return navigation or refresh where relevant. Measure reported delays before and after the change. |
| Feishu ingestion, evidence, or material parsing | `source-driven-development`, `code-review-and-quality` | Check the official API or format contract and the project's existing fixtures. Verify source attribution, revision and deduplication behavior, and original evidence or a specific read failure. |
| New workflows or substantial behavior changes | `spec-driven-development`, `incremental-implementation` | Define observable acceptance criteria. Verify one complete user flow, including a relevant failure or recovery path. |

Use `pnpm test <test-file>` for targeted regression checks and `pnpm check` for release-wide verification. Report the checks that actually ran. For Git and deployment work, use `git-workflow-and-versioning` and `shipping-and-launch` where relevant. Keep commits scoped to the requested changes and follow the local startup instructions above for any deployment.
