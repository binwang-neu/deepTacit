# DeepTacit plugin iteration 3: configuration and operations

This iteration adds a host-native configuration and operations view to the existing DeepSeek Harness Plugin Manager page and the panel's Deployment settings. It does not add a second admin surface, WebServer, authentication system, or lifecycle. It also does not claim production readiness, enterprise identity, a real-business pilot, expert approval, or a formally released Skill.

## Plugin configuration

The shared configuration page displays non-secret model and local-profile authorization fields. In the supported desktop SDK, Plugin Manager `ConfigPageForm` wraps the same volatile-only Settings service as the management panel; it is not a full restart-field editor. Only resource fields are editable through these forms:

- provider, model id, API base, protocol, and image-input capability;
- `modelCredentialRef`, which is a Harness credential reference and must never contain an API key;
- the stable id and display label of the single authenticated local-profile operator;
- cumulative `viewer`, `operator`, `approver`, and `admin` grants;
- existing volatile resource limits.

Model, credential-reference, and access fields are read-only in these native forms. Change them in the Profile user configuration while disabled, then restart through Harness; do not silently submit them to the volatile Settings API. Resource limits remain volatile and apply without a restart. The page never accepts or returns a credential value.

## Case-scoped metering without economic admission caps (0.3.5)

`CaseBudget.mode` is optional: omitted/`limited` retains every existing cap. Explicit human-authorized `meter-only` skips only economic admission caps (calls, input/output/total tokens, cumulative request duration, and estimated-cost ceiling). Reservations, actual usage, estimates and unknown charges remain recorded. Per-call deadlines, attribution, provider waits, unresolved-result retry gates, link count/depth and source authorization stay enforced. There is no new LLM control tool or automatic restart/retry.

Original cap values remain saved and take effect again when an audited adjustment restores limited mode, including all prior metered use. A plain `configure` cannot switch an existing budget's effective mode; changes go through the existing human-only, idempotent CAS `adjust`. Mode is never made global or enabled by default for other cases. The existing workspace shows the active mode, continued metering and the inactive old economic caps. Installing this feature alone does not enable meter-only for any case.

## Offline safety, timeout and context patch (0.3.4)

Hosted `modelTimeoutSeconds` defaults to 0 (no total request deadline); finite limits remain integers from 15 to 300 seconds. Parent cancellation remains active when the deadline is disabled. It uses the supported native volatile-resource path, but a stable reference is read only when an operation takes its settings snapshot. Credential resolution and `prepareCall` preserve that snapshot; changing the setting affects the next newly prepared call, never an already prepared/in-flight timer, reservation or unknown charge. No plugin restart is required for this resource-only change. Omitted values use the disabled default; invalid values fail rather than silently clamping. It is a shared total deadline for preparation and asynchronous transport, not a stream idle timer or a token cap. Credential resolution is outside that dispatch deadline. Finite deadlines reserve their selected duration; disabled deadlines reserve zero duration and settled calls record actual elapsed time. Case token/call budgets and unknown-result admission remain in force.

Transport diagnostics store only fixed stages/error categories, abort origin, content-type class, bounded counters and timings. They do not persist arbitrary provider messages, stacks, response bodies, tool text, image bytes or credentials. Headerless probing/replay does not double-count received bytes. HTTP rejection handling remains unchanged; uncertain dispatches, failed streams or missing authoritative usage remain unknown billing, with no automatic repeat and no erasure of conservative reservations.

Context projection changes only the temporary outbound conversation. Older material inventories and search previews may become clearly labelled navigation summaries, not evidence. A malformed old inventory is replaced only with an explicit reload notice, never invented source counts. `tacit_materials` pages sources and per-source regions; omitted pages do not become read/coverage proof. `tacit_read`, Skills, error results and assistant Responses replay stay intact. Every tool result retains its call id and position.

Only older tool-result images beyond the two most recent are omitted from a request, with a clear notice and reload instruction. User images and every image in the newest tool-result batch remain attached. Original attachments, durable history, citations and read receipts are never removed; an omitted image cannot be claimed as currently visible or independently verified. This policy does not prove complete business analysis or successful future gateway performance.

The patch can be built and verified with injected local responses while the installed plugin stays disabled. Packaging or passing offline tests does not authorize installing/enabling the plugin, resending business materials, or retrying an unknown charge.

## Streaming Responses transport compatibility (0.3.3)

Responses requests now use `stream: true`; chat-completions requests keep their existing JSON/non-stream contract. `postModel` accepts Responses SSE only for an explicitly streaming `/responses` request, and still accepts a complete JSON response from compatible gateways. For absent or plain-text media headers, a bounded prefix probe identifies explicit SSE framing and replays the exact bytes through a single reader (no clone/tee); a missing header or HTTP 200 alone is never success. JSON framing remains compatible. The bounded incremental reader accepts only an authoritative `response.completed` envelope. Deltas, `[DONE]`, truncated streams, failure/incomplete events and malformed data never become a successful result. UTF-8/chunk framing, total/event/terminal limits, cancellation and credential guards apply before delivery.

Stateless Responses requests explicitly include `reasoning.encrypted_content`. The completed envelope retains tool arguments, call ids, reasoning replay metadata and native usage. The existing provider ledger settles only authoritative usage; interrupted/invalid streams remain unknown billing and are not silently replayed. A completed result missing usage does not fabricate a zero-cost settlement. No second Agent loop, job queue or transport retry policy is introduced.

The exact gateway response `detail: "Stream must be set to true"` maps to a fixed safe diagnostic; arbitrary provider error bodies and secret-bearing details remain hidden. Live acceptance uses isolated synthetic text/function calls, not saved business materials. Installing this patch does not itself authorize resuming paused business work.

## Directory submission feedback and duplicate preparation (0.3.2)

The parent Harness panel observes native iframe `submit` events, immediately shows a live submission status, and prevents a second submission while the same document is navigating. Native validation and POST semantics remain intact; no material-page script or CSP relaxation is added, and named submitters and form fields are not disabled. Load, error, pageshow and unmount release the guard. Investigation feedback explicitly describes local inventory/document parsing/OCR, not a fictitious accepted background task.

`DomainCommands` coalesces in-flight callers for the same case, key and request hash. Changed content with the same key or a competing key on an already preparing case is rejected before parsing. Failures and aborts release the in-memory guard, existing durable receipts remain the replay authority, and revision checks still run both before preparation and at commit. This is request coalescing, not another task queue or controller; the original Engine/Effects pipeline still starts only after successful preparation.

Authenticated, CSRF-validated investigation errors return a script-free recovery form with the typed directory preserved and an escaped error. Its explicit return-target marker permits the parent panel to recover navigation only from the exact investigation POST path. Real material/model work is not started by the UI progress indicator.

## Desktop form source compatibility (0.3.1)

The desktop `dsh-app://app` carrier validates its own source, strips `Origin` and `Sec-Fetch-Site`, and forwards requests with the shell-owned Harness cookie. Raw plugin routes must still call `ctx.connection.admit` before any write. After successful admission, the additional write-source fence accepts an absent Origin but rejects any explicit foreign, opaque (`null`) or custom-scheme Origin, plus cross-site Fetch Metadata. An absent Origin alone is never authentication.

Forms still require the secret page CSRF token, exact operation path, writable repository and appropriate role. JSON commands still require `x-tacit-request: 1` and bounded JSON. Browser same-origin submissions remain supported. Regression coverage includes the native “保存，下一步添加材料” form and retains all rejection cases. No desktop/custom/null Origin is added to an allowlist and no host authentication setting is relaxed.

## Package rename (0.3.0)

The public package, server row and browser module are now `deeptacit`; display metadata uses DeepTacit, and the retained-data command is `deeptacit-data`. Uninstall `dsh-superagent` before installing the renamed bundle. Copy only its non-secret row configuration to the new `deeptacit` row; credential references keep resolving through Harness. Never enable both plugins over the same store.

Fresh installs use `$DSH_HOME/plugins/deeptacit`. Existing recognizable `$DSH_HOME/plugins/dsh-superagent` data is reused in place, with the database, Registry releases, Session ids and ownership sentinel retained. The current active marker uses the new identity; both identities are recognized for active-data safety. Two independent existing stores require an explicit reviewed `stateDir`, rather than guessing. The bundle includes legacy presets to restore existing Session headers, not a second old plugin. Historical tool/message/skill protocol ids remain stable to preserve history and idempotency.

## Internal Session workspace isolation (0.2.1)

Managed orchestrator and worker Sessions use the host's `sessionController.create({ sessionId, cwd, agentPreset })` interface, without `workspaceId` or `workspaceRegistry.create`. Their working directories remain unchanged; enabling the plugin no longer adds plugin storage or task directories to the user's workspace list. Sessions remain ordinary durable Harness Sessions, not fake subagents or archived Sessions.

On resolving an existing managed Session, upgrade cleanup checks its exact membership and canonical cwd. It detaches only that Session from the matching legacy workspace, and removes an empty default-titled registration through `workspaceRegistry.delete`. Shared or user-renamed registrations are preserved. The directory, database, Session id and log are never deleted or rewritten. This is registration cleanup through public host interfaces, not a filesystem migration; the host currently has no atomic empty-workspace compare-and-delete API.

## Live non-secret status

`GET /orchestrator/api/operations` returns only the status needed by the authenticated host page:

- model provider/settings, credential reference, and `configured`, `missing`, or `unavailable` availability;
- configured and effective cumulative roles, Harness browser authenticator, and `authenticated_local_operator` assurance;
- state-directory source and ownership-sentinel validity;
- current and expected DeepTacit domain and draft-Skill schema versions;
- this startup's migration result, backup creation, backup count, and latest backup filename;
- active/database state and the fixed disable/uninstall retention policy.

Credential availability resolves the reference once for that status operation. The resolved value is neither returned, logged, nor cached. Provider errors are collapsed to `unavailable` so their detail cannot disclose secret material.

## Export, uninstall, reinstall, and purge

The page provides the installed CLI names and retention guidance:

```sh
deeptacit-data status
deeptacit-data export --target /absolute/new-backup.sqlite
```

If the Profile-local executable is not on `PATH`, use:

```sh
pnpm --dir "$DSH_HOME/profiles/<profile>" exec deeptacit-data <arguments>
```

Export may run while the plugin is active and refuses to overwrite its absolute target. Disable and uninstall retain data; neither exports nor purges it. Reinstall reuses the retained state directory. Purge remains a separate explicit offline operation requiring an inactive plugin, a valid DeepTacit ownership sentinel, and exact absolute-path confirmation. The page intentionally does not offer a one-click purge.

## Identity and Skill boundary

The displayed principal is one stable local Profile identity backed by Harness browser-session admission. It is not proof of a named person or enterprise identity; volatile peer evidence remains audit-only. Draft Skills remain advisory and schema-versioned. Since the skills_schema=6 increment, a separate approver-only command can formally activate a current v2 candidate only after structural promotion, complete non-stale independent checks, complete real-model evaluation, and explicit signed business approval all pass. Activation uses verified staging, immutable versions, local-edit detection, rollback protection, and the host-native `ctx.skills` registry; it does not add a second catalog or identity system. No current real-business pilot is claimed to have passed that gate.

Isolated acceptance must use a new `DSH_HOME`, Profile, state directory, input root, placeholder credential, and random port; it must not touch a real Profile or real pilot data.
