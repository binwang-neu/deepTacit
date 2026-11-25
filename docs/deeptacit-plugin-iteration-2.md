# DeepTacit plugin iteration 2

This iteration hardens the installable `dsh-superagent` package inside DeepSeek Harness. It does not declare production readiness, enterprise identity, a real-business pilot, expert approval, or a formally released Skill.

## Host integration

- The plugin uses Harness `credentials` and persists only `modelCredentialRef`. It resolves the credential once at the start of each provider operation and does not cache it, so rotation applies to the next operation.
- The default state directory is `$DSH_HOME/plugins/dsh-superagent`. An absolute `stateDir` remains available only as an explicit development or isolated-test override.
- Browser routes use Harness `connection.admit`; the plugin starts no second WebServer or authentication system.
- The stable logical identity is the configured local-profile operator. A Harness peer id is volatile session evidence, not a durable person or enterprise identity.

## RBAC and signatures

Roles are cumulative: `admin` → `approver` → `operator` → `viewer`.

- GET routes require `viewer`.
- Ordinary mutations require `operator`.
- Answers, reviews, budget retry and recheck require `approver`.
- Revocation and task-control routes require `admin`.

Authenticated routes replace any caller-supplied `actor`. Answer and review records persist the stable principal, label, authenticator and `authenticated_local_operator` assurance. Volatile peer id and signing time exist only in `tacit_signature_audit`. This is authenticated local-profile attribution, not named-person proof.

## Schema and retained data

The core Store remains schema 11. DeepTacit independently records domain schema 2 and draft-Skill schema 3 in `tacit_domain_meta`.

- Fresh install creates the current schema transactionally.
- Existing versioned or iteration-1 domain data is backed up with SQLite `VACUUM INTO` before migration.
- Migration is atomic and refuses a database newer than the plugin supports; downgrades are never attempted.
- Disable and uninstall retain `$DSH_HOME/plugins/dsh-superagent`.
- Re-enable and restart reopen the same database.

The package installs `dsh-superagent-data` for explicit offline operations. If the Profile-local binary is not on `PATH`, run it as `pnpm --dir "$DSH_HOME/profiles/<profile>" exec dsh-superagent-data <arguments>`.

```sh
dsh-superagent-data status
dsh-superagent-data export --target /absolute/new-backup.sqlite
dsh-superagent-data purge --confirm "$DSH_HOME/plugins/dsh-superagent"
```

Use `--state-dir /absolute/path` only when the plugin used an explicit override. Export refuses to overwrite a target. Purge requires the exact resolved state directory as confirmation, a valid plugin-data sentinel, and an inactive plugin process; it otherwise fails closed. Neither disable nor uninstall invokes purge.

## Verification boundary

Automated coverage includes credential rotation and non-leakage, admission `401/403`, route role enforcement, server-owned actors, signature-audit separation, fresh/v1/newer/rollback schema cases, restart persistence, retained-data export/purge guards, package allowlisting, and isolated install/upgrade/disable/uninstall/reinstall/restart smoke tests.

Smoke tests must use a new isolated `DSH_HOME`, Profile, plugin state and input root. They must not use the real GUI Profile, port 4322, or real pilot material. Draft Skill output remains advisory and unreleased.
