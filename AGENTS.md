# DeepTacit local startup

When asked to start or reopen DT, use the trusted local launcher, preserving the existing state:

- Run `node --experimental-transform-types --disable-warning=ExperimentalWarning scripts/tacit-open.ts --check --no-start` to check an existing host. An HTTP listener alone is not proof that the browser can use DT.
- The default local deployment is port 4324 with `.artifacts/work-context-pilot-20261111/state`. Do not create a new state directory or restart a running host merely to recover browser login.
- `scripts/tacit-open.ts` starts the existing supervisor if offline and opens a private local login handoff in the default browser. `--prepare` prepares that handoff without opening another browser; `--check` is read-only and never starts a host.
- For an in-app browser, read the current `.artifacts/work-context-pilot-20261111/state.host/browser-entry.json` inside the tool runtime, validate its loopback origin, and navigate to its native `loginUrl` with the intended `tacit` workspace target. Never print the URL, Token, cookie or file contents in messages, tool output, prompts or reports. Use the browser tool to perform and verify browser actions.
- Do not use a bare root URL as the login bootstrap when the browser is unauthenticated. Do not disable authentication or expose a server endpoint that gives anonymous pages the private login reference.
- Verify the actual browser workbench after login before reporting success. Starting the host or restoring login must not resume stopped matters, authorize unknown model calls, or change budgets.
- Deployment must honor `restartProtection` in `scripts/tacit-host-health.ts`; never interrupt in-flight model calls or Harness steps for a deployment.
