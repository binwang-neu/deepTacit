# 007 Architecture

This is the developer guide to the implementation. It maps the concepts in [001 Domain model](001-domain.md) through [006 Deployment](006-deployment.md) to classes, interfaces and files. Start with the runtime and Engine, then use the module and test tables as a code index.

## Core classes and glue

Core classes own domain concepts and external boundaries behind small interfaces. Glue translates tool arguments, HTTP requests, Source payloads and DeepSeek Harness events into calls to those classes, then turns results into cards, views and messages.

```mermaid
flowchart TB
  plugins[Source plugins] -->|SourceContext| engine
  tools[Session tools] --> engine
  http[Management routes] --> engine
  engine[Engine] -->|Repositories| store[Store]
  engine -->|Policy| policy[Policy]
  engine -->|SourceScope| registry[SourceRegistry]
  engine -->|Assessor| assessor[MasterAssessor]
  engine -->|Executor| executor[DshExecutor]
  assessor -->|decide| engine
  engine -->|Outbox| outbox[Outbox]
  executor -->|assignmentStarted, inputsDelivered, report| engine
  settings[Settings] -->|policyChanged| engine
  assessor & executor & sessions[Sessions] & outbox -->|enqueue| effects[Effects]
  effects --> store
```

`Runtime` (`src/app/runtime.ts`) constructs the application, supplies dependencies, and owns startup and shutdown. `Engine` constructs its own internal parts. The Executor and Assessor call back into the Engine, so Runtime gives them getters rather than requiring construction in a circular order.

### Plugin identity and retained-data compatibility

`src/plugin-identity.ts` owns the current `deeptacit` identity and the legacy `dsh-superagent` data identity. Fresh installs use the host's `plugins/deeptacit` directory; renamed installs reuse recognizable legacy storage without moving databases or rewriting Session ids. Ambiguous dual data roots fail closed. The bundle retains legacy Agent presets solely to restore persisted Session headers, not to activate the old plugin.

### Runtime

`Runtime` is the composition root; it contains no domain rules. Its constructor locks the state directory, opens the Store and builds each component. If construction fails, it closes the Store and releases the lock.

Startup registers management routes and runs Setup. After setup resolves, it installs Session and Executor hooks, ensures the main Session exists, starts Policy syncs, resumes interrupted Assignments, and starts passes and effects. `ready` marks completion of startup.

Shutdown cancels turns, waits for passes, effects and agents, restores the process environment, closes the Store and releases the lock. Source plugins inject Runtime as the `orchestrator` service through the narrow `SourceHost` interface.

| Part | Module | Does |
| --- | --- | --- |
| Setup | `src/app/setup.ts` | Resolves the repository and the accounts by probing their CLIs the way worker shells run them, writes and applies the workers' environment and command shims, and keeps the setup problems; singleflight optional Feishu recovery updates only the bot account without restarting Harness; Settings checks a changed account through it, and restarts through it, which runs setup again |
| Passes | `src/app/passes.ts` | One pass at a time, every two seconds and whenever a command asks: the due effects, then `Engine.evaluateDue`; a Source's Trigger reaches the Engine through it |
| Outbox | `src/app/outbox.ts` | The Engine's `Outbox` port, and the only writer of the receipts: `send` keeps a message's receipt and queues its `reply` effect in one transaction, and the effect's handler sends it through `SourceRegistry.send`; a message waits while its Source is off, and is dropped when the conversation is gone or not listened to |
| Notices | `src/app/notices.ts` | Converts domain events and worker activity into main-Session messages. `eventNotice` handles domain notices; `reportRelay` forwards questions immediately, keeps ordinary progress on its Ticket, and relays other reports; `followupRelay` names the Tickets that own a human follow-up. Relays arriving during a turn are delivered together at its next step through the DeepSeek Harness inbox |

### Engine

`Engine` (`src/core/engine.ts`) is the only writer of Triggers, Threads, Decisions, Tickets and Assignments. It receives these ports from `src/core/ports.ts`: `Repositories`, a current-Policy getter, `SourceScope`, `Assessor`, `Executor` and `Outbox`. Optional dependencies are `prepareTicket`, `now` and `emit`.

All Engine methods are synchronous. Each command changes its aggregates in one transaction. `evaluateDue` uses a separate transaction for each Eval or Ticket it changes. Ports enqueue external work inside the transaction; adapters perform it after commit. Invalid requests throw `UserError`.

The Engine exposes one entry point and delegates to five internal parts. It owns each command's transaction. Commands spanning parts, such as `attach`, `evaluateDue` and `policyChanged`, call the parts in sequence.

Each part extends `EnginePart` (`src/core/part.ts`), which provides options and shared reads. Dependencies between the parts flow in one direction:

| Part | Responsibility | Depends on |
| --- | --- | --- |
| `Intake` | A Source's Trigger: stored once with its disposition, recorded on its Threads and their correlations, fanned out to the subscribed Tickets and, unless it is a person's message that reached one, queued for Eval on its primary Thread | Tickets |
| `Evals` | The Evals of Threads: batching, the gate's strength, actor and basis with the Trigger that gave them (`primary`), the deadline from the candidate's delivery and its shift by a pause, the requeue of an expired Eval, candidates, replays and hand-backs, the requeue on a Policy change, and the Decision each ends with: accept, stop, ignore or unavailable | Tickets |
| `Tickets` | The Ticket lifecycle: creation from an accept with its Mandate, Subscriptions and first Assignment, the Threads it follows and their closes (`followsDone`), attached Threads and Threads followed for context, Inputs and notes, resume and the messages a resume refuses, retry, restart, stop and end, the Subscriptions it drops, and the notice of a Policy change to the Tickets it bears on | Replies |
| `Assignments` | What the Executor and its workers report: an Assignment started, Inputs reached it or failed to, a restart interrupted it, and a worker's Report with its question for a person | Tickets, Replies |
| `Replies` | Channel writes through the `Outbox`: the acknowledgement, the answer, the result and the attention message, each by the rule that allows it | Nothing |

Commands use imperative names such as `stopTicket`; facts reported by adapters use past-tense names such as `assignmentStarted`. The query `candidate` uses a noun.

Callers receive only their role's `Pick` of the Engine: `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` or `EngineForExecutor`.

| Role | Method | Effect |
| --- | --- | --- |
| Sources | `receive(trigger)` | Stores a Trigger once and answers `stored`, `duplicate`, or `filtered` when no Source receives it; fans it out to the Tickets subscribed to its Threads, where a person's message resumes an ended Ticket at once unless processing is paused, and queues it for Eval on its primary Thread, unless it is a person's message that reached a Ticket, which stays that Ticket's |
| Sources | `bindThread(ticketId, thread, own)` | Makes an open Ticket follow one of the Source's Threads, such as a pull request's, `own` when the Ticket opened it; a closed Thread bound again is open again. The Threads' closes, not a `ready` Report, end the Ticket |
| Sources | `threadClosed(thread, outcome, at)` | A Thread closed: each open Ticket that follows it records the close, and ends once it is done with the Threads it follows (`followsDone`): no Thread it opened is open, or, when it opened none, every Thread it follows closed. It ends `merged` or `closed` as the latest of those closes did, unless work resumed after the close has not reported `ready`, or its Executor took up, by acknowledging or answering it, a person's follow-up it decides after its latest Report other than `progress`, or the end of its last turn; a `dropped` Report then ends it as the close did |
| Main Session | `candidate(triggerId)` | The Eval that holds a Trigger, as its assessor sees it |
| Main Session | `candidateDelivered(evalId)` | The Eval's candidate reached the main Session: its deadline counts from now |
| Main Session | `decide(triggerId, outcome)` | Records an Eval Decision, or a direct Decision for an explicit request. Accept creates the Ticket, Mandate, Assignment, Subscriptions and acknowledgement atomically. An inferred candidate ignored from its card records `ignoredFromCard` before the supplied reason. While `followupOwners` still owns a human follow-up, only stop is allowed |
| Main Session | `attach(ticketId, triggerId, note?)` | Routes a Trigger to a Ticket it points at, whose Executor then decides it as a follow-up, and ends the Eval that holds it, whose other Triggers wait for a fresh Eval; an ended Ticket resumes under its Mandate at once unless processing is paused. A follow-up an Executor still decides is refused, as is one routed back to the Ticket that handed it back |
| Main Session | `requestStatus(ticketId)` | Asks a waiting Executor Session for its status, and answers whether it asked |
| Main Session | `note(ticketId, text)` | Gives a Ticket's Executor a fact from other work as a text Input, which grants nothing |
| Main Session, Executor | `reply(request)` | Queues a message for the Channel its purpose names: `acknowledgement`, `answer`, `result` or `attention` |
| People | `stopTicket(ticketId, reason?)` | A person's stop, which withdraws the Mandate |
| People | `retryTicket(ticketId)` | Ends the stalled Assignment of a Ticket that waits for a person after a `failed` or `blocked` Report, or whose Input delivery failed (`canRetry`), and starts a new one |
| People | `reevaluate(triggerId)` | Queues a stored Trigger for a fresh Eval |
| People | `unsubscribe(thread)` | Drops every Subscription on a Thread, and the Tickets that followed it follow it no more; each keeps deciding the follow-ups it received there |
| People | `dismiss(decisionId)` | Dismisses the problem an `unavailable` Decision shows, which the Decision records |
| Executor | `assignmentStarted(ticketId, assignmentId)` | An Assignment runs; its waiting Inputs go out |
| Executor | `inputsDelivered(ticketId, assignmentId, inputIds)` | Inputs reached the Assignment's Executor Session, where each waits for a step to take it |
| Executor | `inputsRead(ticketId, inputIds)` | The Executor Session took the messages that carry these Inputs into its history (a `user/message` Session event), from which its model has them; a step that claimed them and was cancelled or failed before does not count. Each counts as read once a Report or the end of a turn follows, also after a restart, and its Ticket's end does not let go of it; an Input delivered before reads were recorded counts as read once a Report or the end of a turn followed its delivery |
| Executor | `turnEnded(ticketId, assignmentId)` | A turn of the Executor Session ended, also after a Report, once nothing runs for it in the background or as it hands off to a person. What a step took before, it read (`inputsRead`) |
| Executor | `deliveryFailed(ticketId, assignmentId, error)` | Delivering Inputs failed; the Ticket shows it until a delivery succeeds, a new Assignment starts or the Ticket ends |
| Executor | `report(ticketId, report)` | Records a Report and its question for a person; `dropped` ends the Ticket, and `ready` completes one that follows no Thread, and ends one done with the Threads it follows as they ended |
| Executor | `markUnrelated(ticketId, thread, reason)` | Drops only that Ticket's Subscription to an attached Thread it found unrelated, and hands back, with the reason, the follow-ups there that the Ticket decides |
| Executor | `followForContext(ticketId, thread)` | Subscribes an open Ticket to a related Thread for context: its messages reach the Ticket but lend it no follow-up strength and do not resume it |
| Executor | `handback(ticketId, triggerId, reason)` | Records that the Ticket hands back a Trigger that reached it, with the reason its candidate carries, and queues it for a fresh Eval once no other Ticket decides it, if this Ticket did; it answers whether it queued it. A Ticket hands back each Trigger once and keeps its Subscription |
| Executor | `assignmentInterrupted(ticketId, assignmentId)` | An Assignment was running when the host stopped: one interrupted mid-work, or one that received an Input after its latest Report, starts again with a recovery note and the Inputs delivered to it that its Executor Session did not take, as a retry does; one that had reported since keeps its Session. The DshExecutor reports each at start (`resume`), oldest Ticket first, and queues again a launch that waits |
| Passes | `evaluateDue()` | Unless processing is paused: starts the Evals of the Threads whose queued Triggers wait, one per Thread with the Triggers queued meanwhile as one batch; queues the Triggers of an Eval past its deadline again, twice in a row, and records it `unavailable` the third time; and resumes the ended Tickets a person's message reached during a pause, if their Mandates still hold. An Eval whose candidate has not reached the main Session does not expire. While processing is paused, no Eval expires, and once it resumes each deadline moves later by the pause's length |
| Settings | `policyChanged(from, to, effects)` | Tells each live Ticket the change bears on how (`policyEffects` in `src/policy.ts`: a rule it was accepted under changed or no longer applies, its requester may no longer start work, or proactive work is no longer accepted), and restarts the Evals in progress under the new version |

The Engine keeps batching, authorization, fan-out, resume and attention lifecycle rules private. Several shared predicates make these rules consistent:

- `waitsForPerson` (`src/core/model.ts`): the latest Assignment reported `blocked` or `failed`, and no human message has arrived since. Automatic Inputs and failed launches remain held while this is true.
- `followupOwners`: the Tickets still responsible for a human follow-up received on their own Threads. A Ticket can be live or ended without a human stop and waiting to resume. Handing back the message ends that ownership.
- `settled`: a Decision resolved the request; stop, unavailable, routed and refused-stop Decisions do not count.
- `ticketStage` (`src/core/stage.ts`): implements the stage table in [003 Execution](003-execution.md).

When a Ticket ends, unread follow-ups return to Eval unless another Ticket still owns them or another disposition settled them. Acknowledged, answered and handed-back messages are excluded. For older records without acknowledgement dispositions, the outbox receipt supplies that fact. A final Report also covers messages waiting when the Assignment began, including the message that resumed it. The message that stopped a Ticket is not automatically re-evaluated.

After a change, the Engine emits an event from `DomainEvents` in `src/core/ports.ts`:

`trigger.received`, `eval.started`, `decision.recorded`, `ticket.created`, `ticket.resumed`, `ticket.ended`, `assignment.started`, `assignment.ended`, `thread.subscribed`, `thread.unsubscribed`, `trigger.requeued`, or `policy.changed`.

Runtime turns `ticket.ended`, `trigger.requeued` and `thread.unsubscribed` into notices. A human `trigger.received` delivered to Tickets becomes a follow-up relay. `pullEndNotices` sends one chat notice, using a stable id, when a Ticket ends merged or closed. Other events currently have no consumer.

### Model

`src/core/model.ts` holds the domain types, and `src/core/stage.ts` the Ticket stages. A Decision records why as `reason`, a list of `Reason`s (`src/core/reasons.ts`): each a `code` with its `values` and, for one Trigger of a batch, its `triggerId`.

The core's codes, such as `timeout`, `policyChanged`, `routed` and `startedTicket`, are `REASONS`, with the English that agents read through `reasonText`; a gate or a Source scope gives its own, such as `not_a_member`; and `said` carries words an assessor or a person wrote. The panel words each code by `reason.<code>`, and a Trigger a Source filtered records the Source's code the same way.

A Ticket keeps each fact once. It is open while it has no `ended`, which records when, by whom, why and with what outcome it ended; what it last said is its latest Assignment Report (`latestReport`); and its Executor Session is named after it (`workerSessionId` in `src/executor/dsh.ts`).

Its fields are typed: `origin`, the admissible Trigger that gave its Eval's batch its strength and the batch itself (`triggerId`, `triggerIds`); `execution`, what the Executor chose (`name`, `directory` and `assignment`); `delivery`, the last failed Input delivery (`error`, `at`), until a delivery succeeds, a new Assignment starts or the Ticket ends; and `follows`, the Threads a Source made it follow, each `{thread, own, closed?}`: `own` when the Ticket opened it, and `closed` with `at` and `outcome` once it closed. Tickets alone writes `follows`; the GitHub Source reads its pull requests with `pullsOf` and `pullOf` (`src/sources/github-pull.ts`).

An Input that carries a Trigger records whether a person wrote it, which `waitsForPerson` reads. A Thread also lists in `context` the subscribed Tickets that follow it only for context, and counts in `expired` the Evals of its queued Triggers that expired in a row; an Evaluation records its `primary` Trigger and when its candidate was `delivered`.

A Trigger's disposition records the Tickets it reached, by fan-out or attachment, a person's requeue, each Ticket that handed it back, with the reason, and each Ticket whose Executor acknowledged or answered it.

A Mandate's `basis` (`MandateBasis`) records how the gate admitted its Trigger. Revalidation reads the receiving `source`, `scope` and `row`, the listed `sender`, matched `rules`, and `via`:

| `via` | Admission basis |
| --- | --- |
| `addressed` | An allowed sender addressed the agent |
| `followup` | A message arrived on a Thread with Tickets |
| `admission` | An admission-table cell; `observation` marks an inferred candidate |
| `bot` | A listed bot produced an inferred candidate |

Trigger and Thread `meta` belong to the Source. The core does not interpret them.

### Policy

`src/policy.ts` defines settings schemas, authorization and assessment rules. `settingsPolicy(settings, scope)` returns a fresh, stateless `Policy` on each use:

- `version`, `paused` and `evalTimeoutMs` describe its current state.
- `gate(trigger, thread, tickets)` returns admission strength and basis.
- `revalidate(mandate)` checks whether an existing Mandate still holds.
- `admitsInferred(rules)` permits proactive acceptance only in auto mode with enabled matching rules.

`assessmentOutcome(assessment, settings, strength)` converts the model's assessment to an Engine outcome. It requires a judgement for every enabled rule, settled direction, a matching rule and evidence of intent. Outside auto mode, an inferred accept becomes a “would accept” record.

`policyEffects(tickets, old, now, scope)` identifies which open Tickets a change affects and how. `Engine.policyChanged` notifies only those Tickets. `policyVersion` hashes rules, accept mode and the Sources' Policy parts, including bot lists.

### Store

`Store` (`src/app/store.ts`) owns one SQLite database. Runtime acquires the directory lock before opening it, preventing a second process from migrating or writing the same state.

Its interfaces are grouped by purpose:

- **Domain repositories:** `atomic`, plus `triggers`, `threads`, `tickets` and `decisions`, each with `get`, `save` and list queries. Indexed working sets are `threads.active()`, `tickets.open()`, `tickets.active()` and `read.subscribedThreads`.
- **Read queries:** `read` serves views, tools and Source polls through methods such as `threadTriggers`, `triggerStats`, `search` and `droppedReplies`. These methods never write.
- **Source metadata:** `threads.describe` and `threads.patchMeta` update Source-owned Thread metadata.
- **Settings:** `settings`, `saveSettings`, `blockRevision` and `settingsHistory`. Settings and prompts use numbered `Versions` (`src/app/versions.ts`).
- **Outbox receipts:** `replyStatus` and `receipts`, written only by Outbox. Receipt operations are `get`, `waiting`, `behind`, `add`, `settle` and `withdraw`. `behind` checks whether an earlier message for the same Ticket and conversation is waiting with fewer than three failures. A withdrawn message settles with `channelGone` or `channelIgnored`. Read queries expose failed and dropped replies through `failingReplies`, `droppedReplies` and `droppedSince`.
- **Typed key-value records:** `get`, `set`, `delete` and `keys`, using entries from `KV`.

`afterCommit` runs an action only after the transaction commits, never after rollback. Runtime reads records in their stored shape; the schema 11 migration converts older supported records at startup.

### Effects

`Effects` (`src/app/effects.ts`) is the durable side-effect queue. A command calls `enqueue(kind, key, payload)` inside its transaction; execution begins only after commit.

Each kind/key pair has one row. Enqueuing the same waiting key replaces its payload and makes it due immediately without changing queue order. `handle(kind, run, options)` registers one handler per kind. It processes due rows oldest first, up to the concurrency limit.

Failures retry with exponential backoff. Throwing `Later` defers work without counting a failure, for example when no worker slot is available. `start` begins processing after setup, `drain` stops it during shutdown while preserving pending rows, and `pending`/`idle` expose queue state.

| Kind | Handler | Does | At once | Retry |
| --- | --- | --- | --- | --- |
| `assessment` | MasterAssessor | Steers an Eval's candidate card into the main Session's turn, then tells the Engine it was delivered, which starts the Eval's deadline | 4, none while paused | 2 s doubling to 60 s |
| `launch` | DshExecutor | Launches a pending Assignment: prepare command, Executor Session, assignment message | The free worker slots, none while paused | A passing failure of the model provider or the network runs again after 5 s doubling to 300 s, three times; any other failure, and a failed prepare command, fails its Ticket. One held by a pause or by full worker slots tries again after 5 s |
| `delivery` | DshExecutor | Hands a Ticket's waiting Inputs to its running Assignment, in order | 4, none while paused | 2 s doubling to 60 s; one that waits for a worker slot tries again after 2 s |
| `relay` | Sessions | Steers a worker's report or question, or a person's follow-up, into the main Session's turn | 1, in queue order | 2 s doubling to 60 s |
| `notice` | Sessions | Injects a notice into the main Session without waking it | 1, in queue order | 2 s doubling to 60 s |
| `reply` | Outbox | Sends a message for a Channel through its Source, after the earlier messages of its Ticket to its conversation that have not failed three times; withdrawing the message cancels it | 1, none while paused | 5 s doubling to 300 s; one whose Source is off, or behind an earlier message, tries again after 5 s |

Each kind has a health entry under its name. It reports an error once one of its effects failed three times in a row, except `delivery`, whose failures show on their Ticket instead. Relays keep their order, and so do notices; a failed one holds back the later ones of its kind.

### Sources

Sources extend the host through `SourceKind`, defined in `src/sources/kind.ts`. A kind declares its identity, title, description, configuration `schema` and `fields`, derived `facts`, and `health` entries. Optional behavior includes `scope`, a `channel` (`allowed`, `send`, `link`), `threadContext`, `find`, `policy`, `environment` and `refreshLabels`.

`SourceRegistry` (`registry.ts`) owns registered kinds and stored instances, and implements the Engine's `SourceScope`. Registration claims health entries on `HealthBoard`; duplicate claims and reserved `sync:` names are refused. A SourceContext writes only through its registration's claimed entries, so reports after unregistration do nothing.

Registry configuration methods include `kind`, `instances`, `instance`, `validate`, `validatePolicy`, `policyPart`, `channelAllowed`, `declarations`, `environments`, `find` and `scope`. `find` asks each kind that supports search.

Generic code accesses Source behavior through the registry. `send(message, commands)` calls the kind's Channel and returns `sent`, `gone` or `waiting` if the kind is not installed. `link` resolves its Channel link. `threadContext` pairs a kind's reader with its configuration, or returns nothing when the kind has no reader. Invalid stored configuration disables the instance.

Plugins receive `SourceHost`: the registry and `context(kind)`. The kind itself uses a narrower `SourceContext`, built by `sourceContextOf` in `src/app/source-context.ts`.

That context supplies deployment and commands, setup readiness (`ready`, `configured`, `problem`), configuration, `receive`, `atomic`, and typed `state`. It also exposes Thread reads and metadata writes, Ticket reads and binding/closure commands, Trigger reads, `notify` through Outbox, and `report` for declared health entries.

### DshExecutor

`DshExecutor` (`src/executor/dsh.ts`) provides one Session and directory per Ticket. `start` and `deliver` enqueue `launch` and `delivery` effects. `stop` cancels the turn through `Store.afterCommit`, so a rolled-back end does not stop the worker.

`prepare(ticket, outcome)` supplies the Engine's `prepareTicket` hook: short name, directory and `ticketExecution` assignment text. `workerSessionId(ticket.id)` derives the Session id.

`WorkerSlots` reserves capacity before a launch or a delivery that wakes an idle worker. A human message can use one slot beyond `maxWorkers`, and wakes have priority over launches. `activeCount` supplies panel load.

Transient provider and network failures get three retries. Launches use effect backoff; failed turns receive continuation messages after 15, 30 and 60 seconds. `inputMessage` renders each Input from current Ticket state, and `mandateInstructions` adds the matched-rule limits for inferred work.

`install` subscribes to Session events; `dispose` unsubscribes. A turn end normally reports waiting, except after readiness or while human action is required. Errors report failed. At startup, `resume` reports interrupted Assignments through `assignmentInterrupted` and requeues pending launches that do not wait for a person, oldest Ticket first.

### MasterAssessor

`MasterAssessor` (`src/app/assessment.ts`) lets the main Session assess proactive candidates. `request` queues an assessment effect; `release` drops cached state when its Eval ends.

Its `context`, `read` and `decide` methods serve `orchestrator_eval`, `orchestrator_eval_read` and `orchestrator_eval_decide`. They provide bounded Thread context through `SourceRegistry.threadContext`, repository context, and decision submission. A kind without a context reader supplies only the Trigger and batch.

`assessmentOutcome` converts the model's answer for `Engine.decide`. Evals checks inferred acceptance against the current Policy again.

### Settings

`Settings` (`src/app/settings.ts`) reads and writes revisioned settings blocks. `current` and `view` read them; `save(block, value, revision, origin)` validates a save; `pause(paused, origin)` changes the separate `paused` setting.

Every save declares its origin: `panel`, `tool` or `sync`. Only `panel` can change the execution environment or fields listed in `SETUP_FIELDS` (`src/deployment.ts`).

A Policy-version change calculates `policyEffects`, records which Tickets were notified, and calls `Engine.policyChanged`. `syncable` and `sync(id)` refresh a Source's Policy part. `refreshLabels(id)` refreshes display names.

### Prompts

`Prompts` (`src/app/prompts.ts`) stores configurations as `Versions`. `current`, `version` and `history` read them; `validate`, `preview` and `save(value, baseRevision, source)` check and save them. `compose` and `skills` build Session text.

`builtInParts` lists override keys, roles, default text and required template placeholders. Each override stores team `text` and a `base`: the `builtInBase` key of its original default. Saves preserve that default under `KV.prompts.builtIn`. `defaultChanged` then reports changed defaults, their old text when available, and removed parts.

Validation inherits an omitted base from the saved override, drops removed parts already present in saved data, and rejects blank text or other unknown keys. This allows the save tool to round-trip a configuration it read. `environmentSection` and `policySection` substitute template values once, using own keys only. Configurations without overrides use defaults.

### Sessions

`Sessions` (`src/app/sessions.ts`) manages DeepSeek Harness Sessions for both roles. `ensure` creates a Session with its role's model. `install` follows agent events and registers prompts, skills and tools for managed Sessions.

`prompt` delivers once per request id. `relay` and `notify` enqueue main-Session messages handled by the `relay` and `notice` effects. `src/app/notices.ts` defines their content; `delivery` checks whether a message arrived.

Each model request binds the Session to the current prompt revision. The revisions it used are stored durably: `promptVersion` identifies the active one and `mayRead` restricts which versions a worker can inspect. Registrations are tracked in one map per agent.

`status` and `promptVersion` serve prompt pages. Saves go through `Prompts.save` and notify the main Session. `modelRetry` exposes model-budget retry state.

### Glue

| Glue | Translates |
| --- | --- |
| `src/app/runtime.ts` | The composition root: builds the parts with the interfaces they use, registers the routes and the Source host, and starts and stops dsh-superagent |
| `src/app/notices.ts` | Domain events and worker reports into notices and relays for the main Session |
| `src/app/tools/main.ts`, `src/app/tools/executor.ts` | Tool arguments of the main Session and the Executor Sessions into calls of the core classes, and their results into cards |
| `src/app/http.ts`, `src/app/views/`, `src/app/api.ts` | HTTP requests into calls, and Store reads into the panel's views; `api.ts` types every route for the panel |
| `src/app/resources.ts`, `src/app/links.ts`, `src/app/cards.ts` | Resource names into reads, source messages into links, records into compact cards for models |
| `src/sources/github*.ts`, `src/sources/feishu*.ts`, `src/sources/poll.ts` | GitHub and Feishu payloads into Triggers and Thread facts, and messages into CLI calls |
| `src/deployment.ts`, `src/setup.ts`, `src/infra/` | Setup probes and problems, CLI transport, the agent's process environment |

## Dependency rules

- **Explicit, narrow dependencies.** Each class receives an interface that names what it uses, mostly as `Pick` types of other classes: `ExecutorHost`, `AssessorHost`, `SessionsHost`, `SettingsHost`, `SetupHost`, `PassesHost` and `OutboxHost` for the core classes, and `HttpHost`, `MainToolsHost`, `ExecutorToolsHost`, `ResourceHost`, `LinkHost` and `SourceContextDeps` for the glue, with the Engine as the `Pick` of the role that calls it. The Runtime passes itself only behind such an interface. A Source plugin injects the `orchestrator` service, which its type names as a `SourceHost`: the registry and `context(kind)`; its kind's code sees only its `SourceContext`.
- **What may import what.** `src/core` imports nothing outside itself apart from Node's hashing, and does no I/O. `src/sources` imports nothing from `src/app`. The panel imports only types from the host side, and the plain values of `src/admission.ts`, `src/limits.ts`, `src/setup.ts`, `src/navigation.ts`, `src/sources/host.ts`, `src/core/errors.ts`, `src/core/reasons.ts` and the filter lists of `src/app/api.ts`.
- **One writer per state.** Each kind of state has one writer, and the others read it or ask that writer.

  | State | Writer |
  | --- | --- |
  | Triggers, Threads, Decisions, Tickets, Assignments | Engine |
  | A Source's read positions, and the meta it keeps on its Threads (`label`, `url`, `facts` and its own keys) | That Source, through `SourceContext` |
  | Settings and their history | Settings |
  | Prompt versions | Prompts |
  | Effect rows | Effects |
  | Outbox receipts | The Outbox: the Engine's messages and Sources' `notify` go through its `send`, and its `reply` effects mark them |
  | A health entry | The part that claimed it on the `HealthBoard` (`src/infra/health.ts`), which refuses a second claim: `runtime` the Runtime, which Passes report through, `evals` the Runtime after each pass, `models` Sessions, each effect kind Effects, `worker` the DshExecutor, a Source kind's entries the SourceRegistry for that kind's Source, `sync:<id>` Settings |

  A Source changes a Ticket only through `SourceContext.tickets.bindThread` and `threadClosed`, which call the Engine.
- **Requests and facts.** A method that asks for something is named by an imperative verb and its object, such as `stopTicket` or `bindThread`, and may be refused; a method that records what an adapter did is named in the past tense, such as `assignmentStarted` or `deliveryFailed`. Each host receives the Engine as the role type it needs.
- **Typed fields, and Source data under the Source.** The code reads typed fields of Tickets and Mandates. A Source keeps nothing on a Ticket: which of its Threads a Ticket follows is the Ticket's `follows`, and what it keeps about a Trigger or a Thread is in their `meta`.
- **Fixed refusals.** A refusal a person or an agent can cause is a `UserError(code, values)` from `USER_ERRORS` in `src/core/errors.ts`. The management API answers a `missing` code with 404 and the others with 400, and the panel words each code in its language. Setup problems are `SetupError` codes (`src/setup.ts`) and fixed health texts `HealthCode`s (`src/sources/host.ts`), worded the same way.
### Source-specific dependencies

Some generic modules still refer directly to GitHub or Feishu:

- Outbox applies the Feishu chat word limit.
- `src/app/links.ts` resolves Feishu message links and `repliedTo`. It and Runtime read settings with `feishuSettings`.
- `src/app/resources.ts` reads the `feishu/` and `github/` originals; `src/app/cards.ts` uses `pullOf` for Ticket cards.
- Runtime sends `pullEndNotices` for merged or closed Tickets.
- Executor tools bind reported pull requests with `readPull` and `claimPull`, using the GitHub context exposed by Runtime.
- MasterAssessor reads repository files with `readRepositoryPath`.
- Sessions and Prompts register built-in skills only for GitHub and Feishu. Migration converts their schema-10 records.
- Setup probes only GitHub and Feishu account fields (`SETUP_FIELDS`). Only those Sources receive account setup problems through `SourceContext.problem`.


## Modules

| Path | Responsibility |
| --- | --- |
| `src/client/conversation-branding.ts` | Shared approved conversation logo rendering for initial and incremental snapshots |
| `src/client/knowledge-management.ts` | Inline authenticated archive/delete/restore without navigating or discarding conversation drafts. |
| `src/client/conversation-workspace.ts` | Outcome tabs, local knowledge search/filter, responsive companion conversation, exact same-case drawers and retained drafts; read-only source receipts and browser-profile matter drag/keyboard ordering |
| `src/tacit/conversation-style.ts` | Approved warm-white and forest-green conversation workspace, responsive layout and drawers |
| `src/tacit/domain/conversation-icons.ts` | Trusted interface SVG symbols, separate from untrusted business content |
| `src/app/runtime-bindings.ts` | Domain composition ports; shared execution lifecycle remains in Runtime |
| `src/app/operations.ts` | Non-secret Plugin Manager operations contract for model, access, schema, backup and retained data status |
| `src/app/branding.ts` | Host boot asset branding through the existing webserver and client bundle service |
| `src/client/assets/deeptacit-logo.svg` | Monochrome reference mole vector for sidebar, welcome screen and favicon |
| `src/data-cli.ts` | Offline retained-data status, SQLite export and explicitly confirmed purge entry point |
| `src/tacit/data-lifecycle.ts` | Data ownership sentinel, active-process guard, retained-data status, export and fail-closed purge |
| `src/tacit/domain/access.ts` | Harness browser admission, local-profile RBAC hierarchy and server-owned signature claims |
| `src/tacit/domain/model-configuration.ts` | Non-secret model settings and per-operation Harness credential resolution |
| `src/tacit/domain/operations.ts` | Live non-secret credential availability, cumulative RBAC, schemas, migration backups and retention projection |
| `src/tacit/domain/schema.ts` | Independent DeepTacit schema versions, pre-migration backups, transactional upgrades and downgrade refusal |
| `src/tacit/domain/answers.ts` | Atomic human answers, immutable original evidence, scoped follow-up events and related revision invalidation |
| `src/tacit/domain/impact.ts` | Exact revision dependency graph, bounded change explanations and transitive revalidation guards |
| `src/tacit/domain/revalidation.ts` | Read-only current revalidation targets, exact revision admission and scoped objectives without clearing history |
| `src/tacit/domain/revalidation-handoff.ts` | Exact affected revisions for Router handoff and serialization of work on the same result |
| `src/tacit/domain/review-dispatch.ts` | Durable dispatch of approved review handoffs through the normal investigation queue |
| `src/tacit/domain/workbench-revalidation.ts` | Affected business results, reasons, dependency paths and explicit preparation links in the workbench |
| `src/tacit/domain/attachments.ts` | Bounded approved-root attachment candidates, immutable acquisition, parent provenance and identity caveats |
| `src/tacit/domain/feishu-import.ts` | Explicit official-message imports, immutable resource provenance, scoped restoration and normal domain commands |
| `src/tacit/execution/feishu-messages.ts` | Server-only official message and merged-forward resource reads anchored to an authorized received message |
| `src/tacit/domain/link-acquisition.ts` | Authorized worker and operator link acquisition, attempt ledger and snapshot revisions |
| `src/tacit/domain/link-access.ts` | Server-only credential references, access generations and bounded retry/reuse policy |
| `src/tacit/execution/link-network.ts` | Public DNS validation, pinned TLS/CONNECT transport, redirect checks and sanitized acquisition failures |
| `src/tacit/domain/coverage.ts` | Read-only scoped material and link gaps from exact Harness receipts, image dispatch audits and fixed snapshots |
| `src/tacit/domain/image-delivery.ts` | Exact source-to-normalized-image provenance and Session/snapshot-scoped delivery checks; preserves both content digests |
| `src/tacit/domain/handoff.ts` | Bounded immutable JSON handoff pages, exact digests and retrieval offsets; no execution state |
| `src/tacit/domain/outcomes.ts` | Stable candidate handoff scope and read-only verification, publication and expert-endorsement lineage |
| `src/tacit/domain/questions.ts` | Current question and answer-history projections; stale worker input guard |
| `src/tacit/domain/acceptance.ts` | Read-only same-case publication lineage, real Responses provenance and material/link coverage audits |
| `src/tacit/domain/audit.ts` | Shared read-only SQLite acceptance snapshot and original-byte integrity checks |
| `src/tacit/domain/evaluation.ts` | Fixed semantic suites, version-bound human judgments and recomputed business acceptance |
| `src/tacit/domain/bindings.ts` | DeepTacit composition over original Runtime; domain prompts, scopes and model attribution |
| `src/tacit/domain/budget.ts` | Transactional case model reservations and explicit unknown-charge retry authorization |
| `src/enterprise/client.ts` | Bounded stdio MCP discovery and invocation through the installed connector |
| `src/enterprise/contracts.ts` | Enterprise connector IDs, read schemas and project/version scope checks |
| `src/enterprise/oa-plugin.ts` | Installable OA source entry |
| `src/enterprise/erp-plugin.ts` | Installable ERP source entry |
| `src/enterprise/plugin.ts` | Shared optional source registration and teardown for the two plugins |
| `src/enterprise/server.ts` | Read-only MCP server for the simulated connectors |
| `src/enterprise/fixtures.ts` | Synthetic approvals, purchases, receipts and inspection revisions |
| `src/tacit/domain/enterprise-grants.ts` | Operator-issued case grants, revocation and enterprise material roots |
| `src/tacit/domain/enterprise-tools.ts` | Investigator-scoped search, record retrieval and explicit relation traversal |
| `src/tacit/domain/enterprise-evidence.ts` | Archived record versions, precise evidence gaps and targeted revalidation |
| `src/tacit/domain/enterprise-observation.ts` | Durable change cursors, deduplication and bounded catch-up |
| `src/tacit/domain/enterprise-view.ts` | Enterprise source controls, status and investigation audit views |
| `src/tacit/domain/delegation.ts` | Versioned conversational user mandates, exact-source authorization, scoped autonomous command composition and immutable dialogue |
| `src/tacit/domain/case-naming.ts` | Versioned display titles for new delegated cases, source-read evidence checks, independent stabilization, manual precedence and naming history |
| `src/tacit/domain/delegation-continuation.ts` | Server-validated product continuation, guarded original Source events and actionable repair/continuation drawer |
| `src/tacit/domain/delegation-skill-progress.ts` | Read-only exact-candidate capability eligibility and trial-attempt handoff; preserves diagnostic status and consumer isolation |
| `src/tacit/domain/delegation-actions.ts` | Read-only exact next-action and worker-wait hints; avoids repeated history reads while Engine/Harness retain dispatch, evidence and recovery authority |
| `src/tacit/domain/delegation-view.ts` | Business-goal entry, dialogue and inspectable source grants with pause controls |
| `src/tacit/domain/observations.ts` | Case-scoped Feishu Source observations, verified identity and coverage, stopped-case passive receipts, bounded durable inbox replay, event deduplication and relevant-only acquisition |
| `src/feishu-cli.ts` | Compiled host-only CLI credential bridge entry; errors never print credentials |
| `src/infra/feishu-cli.ts` | Ephemeral official token acquisition and isolated bot CLI environment through pinned transport |
| `src/infra/feishu-credentials.ts` | Host-only private Feishu credential references and isolated official CLI runners; no keychain mutation |
| `src/tacit/domain/feishu-collection.ts` | DeepTacit group collection for live and recovered Feishu messages, with per-chat filters and direct-only outbound delivery |
| `src/tacit/domain/feishu-connection.ts` | Operator-owned connection tests, exact fresh diagnostic receipt, current identity checks and scope edits through Settings/CAS |
| `src/tacit/domain/feishu-connection-view.ts` | Script-free Feishu setup, scope and live receiving guide with separate acquisition and understanding status |
| `src/tacit/domain/feishu-history.ts` | Operator-requested history import receipts and progress after independent live-subscription verification |
| `src/tacit/domain/commands.ts` | Authenticated investigation, revocation and human review transactions |
| `src/tacit/domain/contracts.ts` | Mandate, immutable event, task binding, domain revision and read-only run projection contracts |
| `src/tacit/domain/evidence.ts` | Deterministic quote validation shared with legacy history |
| `src/tacit/domain/history.ts` | Read-only legacy records and split execution-component reconstruction |
| `src/tacit/domain/http.ts` | Shared-host same-origin domain commands, status, export and history routes |
| `src/tacit/domain/materialize.ts` | Explicit namespace mapping, immutable source copying and native legacy-domain projections |
| `src/tacit/domain/materials.ts` | Shared immutable material projection and authorized input-snapshot fingerprint |
| `src/tacit/domain/migration.ts` | Read-only inspection, lossless import and complete digest reconciliation |
| `src/tacit/domain/policy.ts` | Durable authorization provenance and DeepTacit admission policy |
| `src/tacit/domain/provider.ts` | Harness LlmAdapter with Responses tool and image replay; single transport attempt |
| `src/tacit/domain/provider-readiness.ts` | Read-only current-generation provider wait diagnosis; no network probe, wait release or Session restart |
| `src/tacit/domain/publication.ts` | Independent item-check coverage and publication gates; no expert impersonation |
| `src/tacit/domain/repository.ts` | Shared-connection immutable domain records and atomic source effects |
| `src/tacit/domain/source.ts` | Domain events through original Effects and Engine Trigger intake |
| `src/tacit/domain/workspace.ts` | Existing work-case forms and pinned exports over shared domain records |
| `src/tacit/domain/workspace-http.ts` | Task-oriented hosted views, readonly status fingerprints and guarded native forms on the existing Harness webserver |
| `src/tacit/domain/workbench-view.ts` | Outcome-first workspace, full-width current work, matter navigation, native settings, honest next actions and detail separation |
| `src/tacit/domain/workbench-state.ts` | Stable readonly task, budget, material, question and assurance projection without dispatch or model accounting writes |
| `src/tacit/domain/workbench-results.ts` | Immutable result reports, exact-revision knowledge cards and read-only details, bounded assurance, citations and fixed exports |
| `src/tacit/domain/workbench-questions.ts` | Shared question display and version-bound answer forms for the question inbox and knowledge details |
| `src/tacit/domain/knowledge-decision-tables.ts` | Case-scoped decision tables for the local readability pilot, bound to exact knowledge revisions |
| `src/tacit/domain/workbench-materials.ts` | Paginated saved materials, scoped neighboring text and fixed raster previews without model-read receipts |
| `src/tacit/domain/tools.ts` | Scoped material, search, link, vision, proposal, verification and coordination tools |
| `src/tacit/execution/evidence-workspace.ts` | Local evidence search, source activity propagation and honest collection readiness counts |
| `src/tacit/execution/evidence-page.ts` | Paginated, escaped material search with original-source links and neighboring context |
| `src/tacit/data-policy.ts` | Local safe text projections and recursive outbound credential inspection with value-free audit paths |
| `src/tacit/provider-transport.ts` | Shared bounded provider HTTP transport, final request inspection and allowlisted error diagnostics |
| `src/tacit/execution/baseline.ts` | Candidate business evaluation assertions with unacceptable outcomes and expected evidence |
| `src/tacit/execution/context.ts` | Cross-source anchor bundles, bounded contextual retrieval and scoped business identity |
| `src/tacit/execution/understanding.ts` | Conservative business aliases, scope hints and evidence-bound candidate event observations |
| `src/tacit/execution/quality.ts` | Separate model claim checks, context-bound verification cache, artifact field contracts and quality counts |
| `src/tacit/execution/verification-context.ts` | Whole-corpus verification invalidation, bounded quote windows, neighboring provenance and reserved counterevidence capacity |
| `src/tacit/execution/evidence-families.ts` | Recorded message/snapshot origins and duplicate-text groups without inferring independent witnesses |
| `src/tacit/execution/planning.ts` | Value-ranked follow-up requests and explicit distinction between completed reads and resolved questions |
| `src/tacit/execution/vision.ts` | Opt-in bounded native image inspection with snapshot checks, candidate regions and resumable capability gaps |
| `src/tacit/execution/convergence.ts` | Conservative equivalent-candidate consolidation with stable keys, dependency rewiring and preserved evidence |
| `src/tacit/execution/knowledge.ts` | Derived current knowledge, version-bound dependent reviews and transitive impact propagation |
| `src/tacit/ingest/worker.ts` | Cancellable ingestion workers that isolate hashing and parsing from the HTTP event loop |
| `src/tacit/execution/types.ts` | Business Run, stages, materials, rich citations, five outputs and revision contracts |
| `src/tacit/execution/repository.ts` | Versioned SQLite component storage, atomic v1 migration, append-only reviews/evaluations and renewable project leases |
| `src/tacit/execution/service.ts` | Recoverable ingestion, investigation, analysis, synthesis, validation and publication workflow |
| `src/tacit/execution/model.ts` | Budgeted model request port, quote validation and knowledge revisions |
| `src/tacit/execution/runtime.ts` | Scoped Harness conversation bridge through the shared Chat/Responses model port |
| `src/tacit/execution/public-article.ts` | Credential-free static public article extraction over the pinned transport |
| `src/tacit/execution/links.ts` | Read-only Feishu API and isolated browser adapters with access and coverage reporting |
| `src/tacit/execution/page.ts` | Investigation progress, source regions, five outputs, differences and item review UI |
| `src/tacit/execution/http.ts` | Origin/CSRF-protected investigation actions, status, images and pinned exports |
| `src/tacit/execution/export.ts` | Fixed source representations, coverage, revisions, evidence and review exports |
| `src/tacit/execution/evaluate.ts` | Mechanical coverage and explicitly pending business/semantic evaluation gates |
| `src/tacit/ingest/index.ts` | Controlled immutable local snapshots, parser orchestration and OCR adapters |
| `src/tacit/ingest/video.ts` | Bounded local video sampling with fixed demuxers, timestamped immutable frames and explicit audio/coverage gaps |
| `src/tacit/ingest/discovery.ts` | Shared bounded link candidate extraction, provenance and parser cache version |
| `src/tacit/ingest/parse.py` | Bounded standard-library DOCX/XLSX/text and PDF text-layer extraction |
| `src/tacit/ingest/vision.swift` | Local Apple Vision OCR with normalized image-region coordinates |
| `src/tacit/ingest/export.py` | Evidence ZIP builder with optional hash-checked binary originals |
| `src/tacit/model.ts` | Independent work-case, manually recorded result and application-feedback contracts, validation and exports |
| `src/tacit/knowledge-labels.ts` | Shared knowledge type labels for the workbench list, details and graph |
| `src/tacit/store.ts` | Dedicated SQLite database with transactional cases, immutable results, append-only histories and concurrency guards |
| `src/tacit/page.ts` | Standalone work-case forms, result history and self-reported application feedback |
| `src/tacit/workbench-exact-style.ts` | Scoped user-approved reference CSS and exact workspace geometry; no prototype data or scripts |
| `src/tacit/workbench-style.ts` | Shared Harness-styled business and history documents with responsive, script-free forms |
| `src/tacit/platform-navigation.ts` | Shared canonical Harness panel links, allowlisted workbench destinations and historical URL navigation |
| `src/tacit/server.ts` | Loopback HTTP routes with bounded forms, CSRF and revision-pinned downloads |
| `src/tacit/cli.ts` | Independent deepTacit local server entry with optional direct model analysis and an isolated offline demo |
| `src/tacit/analysis.ts` | Pinned line-based work records, strict cited judgment validation and an explicit fixed synthetic sample |
| `src/tacit/deepseek.ts` | Provider/protocol configuration, endpoint validation and bounded text transport with sanitized errors |
| `src/tacit/llm-protocol.ts` | Chat Completions and Responses payloads, output normalization and stateless tool/reasoning replay |
| `src/tacit/jobs.ts` | Persistent analysis reservations, background calls, duplicate guards, shutdown and stale-result protection |
| `src/tacit/panels.ts` | Work-record input, source selection, progress and contextual judgment panels with original citations |
| `src/plugin-identity.ts` | Public deeptacit identity, legacy data ownership recognition and fail-closed host-managed state selection without moving data |
| `src/index.ts` | The main plugin entry: reads the machine settings, starts the Runtime, and gives it the restart that a save of a Source's account uses |
| `src/deployment.ts` | The plugin `Config` and `Machine`; `resolveDeployment` and `resolveFeishuBot` read the repository and the accounts from the Source settings, each CLI run as Executor shells run it; `SETUP_FIELDS` lists the Source fields setup reads. The code names no person, account or organization |
| `src/setup.ts` | Setup problems: `SetupError`, with a code, the place that fixes it and the English text the log, the main Session and the panel share |
| `src/policy.ts` | The Policy: the settings schemas by block, the Policy version, the gate and Mandate revalidation |
| `src/admission.ts` | The admission table's values, each cell's options and defaults, shared with the panel |
| `src/limits.ts` | The limits of the values a person sets, which the settings schemas check and the panel's fields offer |
| `src/kv.ts` | `KV`: every family of `kv` records with its key, its value's type and its owner, and the `Key` and `Family` types the Store and `SourceContext.state` take |
| `src/navigation.ts` | Opens a DeepSeek Harness Session from the panel once the host's catalog lists it |
| `src/core/model.ts` | The domain types, among them the typed Ticket and `MandateBasis`, with `threadKey`, `ticketOutcome`, `reached`, `followupOwners`, `settled`, `waitsForPerson`, `liveTicket`, `runningAssignment`, `latestAssignment` and `latestReport` |
| `src/core/ports.ts` | The ports: `Repositories`, `Policy`, `SourceScope`, `Assessor`, `Executor`, `Outbox`, and the domain events |
| `src/core/engine.ts` | The Engine, the core's entry point, and the role interfaces `EngineForSources`, `EngineForMainSession`, `EngineForPeople`, `EngineForSettings` and `EngineForExecutor` |
| `src/core/part.ts` | `EnginePart`, the base of the Engine's parts, and `EngineOptions` |
| `src/core/intake.ts` | `Intake`: Triggers from Sources, to their Tickets and, unless a person's message reached one, to Eval |
| `src/core/evals.ts` | `Evals`: the Evals of Threads and their Decisions |
| `src/core/tickets.ts` | `Tickets`: the Ticket lifecycle, the Threads a Ticket follows, Subscriptions and Inputs |
| `src/core/assignments.ts` | `Assignments`: the Executor's facts and its workers' Reports |
| `src/core/replies.ts` | `Replies`: the Engine's Channel writes |
| `src/core/stage.ts` | `ticketStage` and `canRetry`: the Ticket stages of [003 Execution](003-execution.md) |
| `src/core/errors.ts` | `UserError` and `USER_ERRORS` |
| `src/core/reasons.ts` | `Reason`, `REASONS` and `reasonText`: why the core recorded a Decision or set a Trigger aside, by code |
| `src/core/ids.ts` | `key`: ids derived from their inputs, equal for equal inputs |
| `src/core/memory.ts` | `MemoryRepositories`: the Store's repositories in memory, in the Store's order and with its nested rollback, for domain tests |
| `src/core/index.ts` | The core's exports |
| `src/app/runtime.ts` | The Runtime, the composition root, with its start and stop |
| `src/app/setup.ts` | Setup, and `setupChanged`, whether a save changes a field setup reads |
| `src/app/passes.ts` | Passes, the pass scheduler |
| `src/app/outbox.ts` | The Outbox: the Engine's `Outbox` port, the receipts and the `reply` effects that send them |
| `src/app/notices.ts` | The main Session's notices and relays: `eventNotice`, `reportRelay`, `resultRelay` and `followupRelay` |
| `src/app/store.ts` | The Store, and `Receipt`, a message of the outbox |
| `src/app/store-read.ts` | `storeReads`: the Store's read queries for the views, the tools and the Sources' polls, which never write |
| `src/app/migration.ts` | The schema 11 migration: one step from schema 10 that writes every stored record in its current shape |
| `src/app/effects.ts` | Effects |
| `src/app/versions.ts` | `Versions`: a record kept as numbered snapshots with a pointer to the current one, for the settings and the prompts |
| `src/app/cache.ts` | `TextCache`: texts kept in memory within a size, the least recently used dropped first |
| `src/app/settings.ts` | Settings |
| `src/app/settings-history.ts` | `policyHistory`: each saved settings revision with what it changed from the one before |
| `src/app/prompts.ts` | Prompts, `builtInParts`, the built-in parts a team may override, and `promptParts`, the order of a role's prompt sections |
| `src/app/context.ts` | The built-in prompt text, read from `prompts/`, and the transcript entries Sessions read |
| `src/app/skill-files.ts` | Packaged text: `promptFile`, which joins a file's one-sentence lines into paragraphs, and the bundled skills |
| `src/app/sessions.ts` | Sessions |
| `src/app/delivery.ts` | `AgentDelivery`: delivers a message to a DeepSeek Harness agent once per request id, also across a restored Session |
| `src/app/retry-health.ts` | `RetryHealth`: which Sessions wait on a model budget retry, for the `models` health entry |
| `src/app/role-models.ts` | Resolves the Eval and Executor models, and seeds a new Session with its role's model |
| `src/app/assessment.ts` | The MasterAssessor, the assessment schema and the window `orchestrator_eval` answers |
| `src/app/execution-environment.ts` | The execution environment: its variables, a Ticket's values, the directory root and the lines of the prompt section, which `src/app/prompts.ts` fills into its template |
| `src/app/source-context.ts` | `sourceContextOf`: each Source kind's `SourceContext` |
| `src/app/links.ts` | `sourceLink`, the page of a Trigger's message, and `candidateCard` |
| `src/app/cards.ts` | Compact cards of Triggers, Tickets, Threads and Decisions for models, the closed set of ticket card states `TICKET_STATES`, and `textPage` |
| `src/app/resources.ts` | `RESOURCES` and `readResource`: what `orchestrator_read` reads, for each role |
| `src/app/tools/tool.ts` | The `Tool` type, `readTool`, the `orchestrator_read` of both roles, and `AcknowledgementSchema` |
| `src/app/tools/main.ts` | The main Session's tools |
| `src/app/tools/executor.ts` | An Executor Session's tools |
| `src/app/http.ts` | The `/orchestrator/api` routes: the same-origin check, request limits and one status per kind of failure |
| `src/app/api.ts` | `Api`, every route with its parameters, query, body and response, and the filters of the lists; it imports only types, so the panel bundles it |
| `src/app/views/text.ts` | The two forms of a view's text: `preview`, plain text on one line, and `markdown` without HTML; `plain` and `readable` |
| `src/app/views/records.ts` | The rows the views share: Triggers, Tickets, Threads, Decisions and Channel links, and `ownersOf`, the owners of follow-ups as one request reads them |
| `src/app/views/tickets.ts` | The Ticket lists by stage, a Ticket's page, the Mandate basis facts and the Executor's load |
| `src/app/views/threads.ts` | The Thread lists, a Thread's timeline, the search and the Decision list |
| `src/app/views/sources.ts` | The Source status: each Source instance's state, its last day's counts, and what it filtered and dropped in that day |
| `src/app/views/settings.ts` | The settings page's view: each block with its revision, each Source's settings with its kind's form, and the execution environment |
| `src/app/views/overview.ts` | The overview: Tickets that need a person, problems, the last day's flow and the Executor's load |
| `src/executor/dsh.ts` | The DshExecutor, `WorkerSlots`, `ticketExecution`, `inputMessage` and `mandateInstructions` |
| `src/executor/background.ts` | A worker's background work in DeepSeek Harness, the shell jobs its Session owns (`ctx.jobs`) and its subagents (`ctx.subagents`): `runningJobs`, `untilQuiet`, `killJobs`, `collectJobs`, `stopSubagents`, `stopBackground`, `until`, and `cancelled`, the workers whose turn a stop of their subagents cancelled |
| `src/infra/commands.ts` | `Commands`, the CLI transport: `run`; `api` and `pages`, limited to the configured repository and validated; `lark` as the bot; `git`. `CliError` carries the code a command's output reports, such as a GitHub HTTP status, and a command that prints nothing fails with how it ended, never with its arguments; `validItems` skips and counts the malformed items of a list |
| `src/infra/environment.ts` | The agent's process environment: command shims, the git configuration and credential helper, `runAsWorker`, and the checks of the environment and of a Ticket's directory |
| `src/infra/paths.ts` | The package's root, where packaged files are |
| `src/infra/text.ts` | Word counts and the chat message limit, `fill` and `sameName` |
| `src/infra/health.ts` | The `HealthBoard`, every part's health entry, each claimed by its one writer |
| `src/sources/kind.ts` | The `SourceKind` protocol |
| `src/sources/registry.ts` | `SourceRegistry` |
| `src/sources/host.ts` | `SourceHost`, `SourceContext`, `Health`, `health` and the fixed health texts |
| `src/sources/poll.ts` | What GitHub and Feishu polling share: `POLL_HORIZON_MS`, `polled`, `cursorAt`, and `pollThreads`, which keeps a failure on its Thread as `pollError` |
| `src/sources/github.ts` | The GitHub kind and plugin entry, exported as `./github-watch`: a poll round of notifications, the pull requests of open Tickets with their CI, and subscribed Threads |
| `src/sources/github-trigger.ts` | GitHub comments, reviews, Issue bodies and CI changes as Triggers, and GitHub addresses |
| `src/sources/github-pull.ts` | The pull request rules: which pull requests a Ticket follows (`claimPull`, `observePull`), the closes it reports to the Engine, and `pullEndNotices`, the chat notice of a Ticket that ended merged or closed |
| `src/sources/github-channel.ts` | The GitHub Channel: comments and review thread replies, `sent` or `gone` |
| `src/sources/github-read.ts` | CI snapshots, repository reads, the `github/` resources, and `githubThreadContext`: an Issue's or pull request's conversation by page |
| `src/sources/feishu.ts` | The Feishu Source kind; the DeepTacit bindings register it inside the shared Runtime for allowed direct-message intake |
| `src/sources/feishu-trigger.ts` | Feishu messages as Triggers, by one rule for live events, history pages and topic pages |
| `src/sources/feishu-loops.ts` | The Feishu loops: recoverable startup with shared optional account probes, the event consumer, history recovery, chat names and polling of subscribed topics |
| `src/sources/feishu-channel.ts` | The Feishu Channel: topic replies, `sent` or `gone` |
| `src/sources/feishu-read.ts` | The `feishu/` reads of a Trigger's message, its root, parent and topic, and `feishuThreadContext`, which gives them to assessments with their images |
| `src/sources/admission-context.ts` | The bounded window an assessment starts from: the first pages of a Trigger's Thread, read through its kind, and the messages around the Trigger |
| `src/sources/feishu-image.ts` | Reads a Feishu message's image as an attachment for the assessing Session |
| `src/client/index.tsx` | The client plugin entry: the sidebar entry, the main panel and the page in DeepSeek Harness's Plugin Manager |
| `src/client/app.tsx` | The panel: header, search, glossary, tabs and the page of the current route |
| `src/client/provider.tsx` | What every page reads from its host: copy, calls, navigation, notices, the state poll, and `restart`, which reads the state quickly while dsh-superagent restarts |
| `src/client/api.ts` | Calls and polls of the management API, typed by `src/app/api.ts`, and the Decision filters of the Eval status |
| `src/client/route.ts` | The tabs, the settings groups, the typed routes that `parseRoute` reads, and the route memory with the settings group opened last |
| `src/client/overview.tsx` | The overview |
| `src/client/source.tsx`, `trigger.tsx`, `eval.tsx`, `execution.tsx` | One file per stage: its status, and its settings where it has some |
| `src/client/thread.tsx`, `ticket.tsx` | The record pages: a Thread with its timeline, and a Ticket with its authorization, Inputs and Assignments |
| `src/client/settings.tsx` | The Settings tab: the group navigation and the group on screen |
| `src/client/settings-kit.tsx` | The building blocks of settings blocks: the settings the stage groups share, `useBlockDraft`, the fields, among them a Source kind's, and the history of saves |
| `src/client/prompts.tsx` | The Prompts settings: the page owns the view it read and its editor the draft, and the Edit, Full prompt and History tabs render from them; a built-in part's editor shows a changed default and keeps or drops the override |
| `src/client/prompt-config.ts` | The prompt configuration by section, by the team sections, skill names, built-in parts (`part/<key>`, with `withOverride`) and part headings the prompt views give, and the line diff of the full prompt, as pure functions |
| `src/client/deployment.tsx` | The Deployment settings, also shown in DeepSeek Harness's Plugin Manager |
| `src/client/draft.tsx` | Settings drafts: `draftReducer`, their states and their merge with a newer saved revision, `saveBarText`, the save bar's line, and the save bar |
| `src/client/controls.tsx` | Local copies of DeepSeek Harness's controls, which follow its markup, keyboard behaviour and design tokens, since the bundle does not import `@deepseek-ai/dsh-client-ui-primitives`; they read no context |
| `src/client/widgets.tsx` | The small components the pages share, which read the panel's context: sections, page heads, load states, times, links, confirmed actions, the setup check and Markdown |
| `src/client/rows.tsx` | The rows the pages share: a Ticket, a Thread and a Decision, a Thread's chip, and the folding of runs of automated messages |
| `src/client/markdown.ts` | The Markdown subset of reports and questions, and the bare addresses in messages, as blocks and inline parts |
| `src/client/text.ts` | Copy by key and the wording of domain values, reasons, senders and times |
| `src/client/tacit-theme.ts` | Resolved Harness design tokens and live theme synchronization for the same-origin business document |
| `src/client/tacit.tsx` | DeepTacit same-origin workbench main panel and Harness Session navigation bridge |
| `src/client/feishu-connection.tsx` | Feishu onboarding dialog, reuse of source settings and explicit source attachment while preserving the composer draft |
| `src/client/marks.ts` | The marks of the states the views classify: a Ticket's or a Thread's stage, a Source's state and a Decision's outcome, each as a dot, an icon, a tone and a label |
| `src/client/locales.ts` | All copy in both languages, and the glossary of [001 Domain model](001-domain.md) |
| `src/client/client.css`, `css.d.ts` | The panel's stylesheet, loaded as text |

The current DeepTacit package does not export standalone `./github-watch` or `./feishu-watch` plugin entries. `TacitBindings` registers the Feishu kind and starts its loops in the same Runtime; GitHub is not mounted by the fixed business host. The Feishu Source remains opt-in through Source configuration and Policy allowlists.

| `src/tacit/model-timeout.ts` | Shared bounded hosted-model total-timeout defaults and strict validation |
| `src/tacit/provider-diagnostics.ts` | Enum-only transport diagnostics, abort origin, stages and actual timing without arbitrary error text |
| `src/tacit/provider-wire-error.ts` | Fixed safe wire-validation reasons without provider payload disclosure. |
| `src/tacit/domain/provider-context.ts` | Ephemeral navigation/image projection preserving durable history, evidence and assistant replay |
| `src/tacit/domain/material-index.ts` | Paged source and region navigation over an already-authorized source set |
| `src/tacit/responses-stream.ts` | Bounded Responses SSE decoding; only a completed authoritative envelope is accepted, with abort, truncation and credential guards |
| `src/tacit/skills/contracts.ts` | Strict advisory Skill specs, evidence references and versioned draft/request contracts |
| `src/tacit/skills/capabilities.ts` | Deterministic Capability Bundle, stable capability IDs, four-way content routing and business-task coverage audit |
| `src/tacit/skills/change-set.ts` | Standard capability/content/task changes and required recheck, reevaluate, recompile or human-review actions |
| `src/tacit/skills/delivery.ts` | Promotion gates, one execution destination per capability and deterministic single/pack output snapshots |
| `src/tacit/skills/publication.ts` | Human-gated verified staging, immutable activation, rollback/local-edit protection and host-native Skill Registry projection |
| `src/tacit/skills/compiler.ts` | Deterministic allowlisted text resources, verified manifest and portable draft archive |
| `src/tacit/skills/portable.ts` | Consumer entry and scoped domain references, with current tool checks and on-demand provenance |
| `src/tacit/skills/task-judgment.ts` | Independent blinded review of frozen business artifacts, excluded from release scoring |
| `src/tacit/skills/task-judgment-tools.ts` | Existing skill judge tools for frozen source reading, visual checks and diagnostic submission |
| `src/tacit/skills/run-identity-schema.ts` | Immutable consumer run identity schema, without credentials or evaluator content |
| `src/tacit/skills/run-identity.ts` | Binds exact candidate, compiler build, archive hash, consumer runtime and frozen execution configuration |
| `src/tacit/skills/deliverables.ts` | Versioned per-use input acquisition, local gap actions, fillable business deliverables and portable WorkBuddy packaging |
| `src/tacit/skills/task-workspace.ts` | Explicitly configured frozen consumer task files, bounded read/frame tools, immutable local deliverables and per-task usage receipts |
| `src/tacit/skills/scope.ts` | Common Skill routing envelopes computed from immutable source scopes; explicit field conflict checks |
| `src/tacit/skills/drafts.ts` | Incremental immutable Skill draft parts with request-bound CAS, idempotent resume and original evidence-gated final compilation |
| `src/tacit/skills/service.ts` | Authorized skill requests and proposals on the shared transaction/Effects chain; exact dependency fingerprints and immutable bundle snapshots |
| `src/tacit/skills/history.ts` | Authorized same-lineage author baseline and independent review feedback, pinned before the current request; excludes evaluation data and original-read receipts |
| `src/tacit/skills/revision-feedback.ts` | Same-lineage non-frozen consumer failure metadata bound to exact rules and paths; excludes consumer text and private evaluation answers |
| `src/tacit/skills/gap-handling.ts` | Immutable trial gap assessment and explicit simulation markers; no business evidence authority |
| `src/tacit/skills/methods.ts` | Pinned normative engineering methods and isolated consumer environment; explicit clause citations never substitute for business evidence or expert approval |
| `src/tacit/skills/download-view.ts` | Visible version-pinned Skill package downloads and links to content and history |
| `src/tacit/skills/graph.ts` | Read-only Skill graph bound to exact candidate, package, capability, rule and evidence revisions |
| `src/tacit/skills/preview.ts` | Exact persisted Skill file previews and matching independent-check gaps without compilation or model execution |
| `src/tacit/skills/qualification-view.ts` | Read-only purpose and capability qualification explanations with localized unresolved paths |
| `src/tacit/evaluation/lineage.ts` | Source, instance and time partitions, near-duplicate exposure and frozen-input isolation |
| `src/tacit/evaluation/corpus.ts` | Read-only real-task corpus audit with material hashes, read provenance and separate program, judgment and human metrics |
| `src/tacit/evaluation/comparison.ts` | First-output three-arm trial audit with equal task/model/environment and independent Sessions |
| `src/client/workbench-anchors.ts` | Precise workbench anchor navigation and temporary history-list highlighting |
| `src/client/workbench-refresh.ts` | Same-case read-only dialogue/result reconciliation; preserves drafts, focus, expanded details and reading position without reloading the frame |
| `src/client/workbench-notifications.ts` | Browser-local latest-ten system messages, safe text projection, deduplication and header bell; no business execution authority |
| `src/tacit/skills/view.ts` | Server-rendered knowledge selection, honest draft state and isolated-use downloads |

| `src/tacit/skills/trials.ts` | Shared-domain isolated consumption requests/results, exact native access and outbound model-delivery provenance |
| `src/tacit/skills/checks.ts` | Independent rule check requests/results, exact evidence reads, scope and exception gates |
| `src/tacit/skills/check-drafts.ts` | Request/candidate/Session-bound immutable review checkpoints, bounded atomic batches, CAS and small final commit through original independent-review gates |
| `src/tacit/skills/evaluation.ts` | Frozen paired scenarios, independent semantic judgments and first-attempt evaluation reports |
| `src/tacit/skills/review-tools.ts` | Restricted rule-checker and behavior-judge tool sets with canonical private contexts |
| `src/tacit/skills/review-delivery.ts` | Exact review/evidence outbound-delivery provenance and successful-call checks |
| `src/tacit/skills/consumer.ts` | Per-consumer isolated Harness skills service and native loader, allowlisted package resources and trial tools |
| `src/tacit/execution/refs.ts` | Shared immutable citation and backwards compatible business scope contracts |
| `src/tacit/skills/evaluation-groups.ts` | Independent capability pass-rate and baseline improvement gates |
| `src/tacit/work-graph/baseline.ts` | Reproducible source inventory and explicit pending business evidence |
| `src/client/work-graph.ts` | Local canvas selection, evidence inspection, navigation and zoom in the existing Harness panel; mounts independent overview/drawer canvases, rebinds replaced live graphs, and keeps overview search/focus/zoom/expansion local |
| `src/tacit/work-graph/canvas.ts` | Read-only exact-revision evidence subgraph; no inferred layout relationships |
| `src/tacit/work-graph/relation-canvas-view.ts` | Shared SVG relation canvas, local navigation and inspector layout for work context and Skill graphs |
| `src/tacit/work-graph/canvas-view.ts` | Script-free SVG canvas, alternative list and version-bound evidence inspector |
| `src/tacit/work-graph/style.ts` | Responsive canvas and evidence sidebar styling using the workbench theme |
| `src/tacit/work-graph/contracts.ts` | Versioned work trace, event, decision, relation and conditional rule contracts |
| `src/tacit/work-graph/pilot.ts` | IC pilot capability configuration and authenticated final business acceptance |
| `src/tacit/work-graph/repository.ts` | Transactional work proposals, exact scoped references and historical graph projection |
| `src/tacit/work-graph/tasks.ts` | Explicit work commands through original domain events and superAgent intake |
| `src/tacit/work-graph/view.ts` | Embedded workbench timelines, evidence, Skill requests and final review forms |

| `src/app/session-activity.ts` | Bounded read-only native Harness activity projection and restore semantics |
| `src/client/skill-compilation.ts` | Skill compilation form guidance and selected business evidence context |
| `src/tacit/workbench-status.ts` | Current business processing and revalidation status explanations |
| `src/tacit/domain/read-projection.ts` | Cached read-only case projection without execution ownership |
| `src/tacit/domain/revalidation-context.ts` | Exact affected-revision revalidation inputs and evidence context |
| `src/tacit/domain/model-recovery.ts` | Human-confirmed unknown-call recovery with immutable receipts, scoped CAS and original Engine/Effects continuation; exact Skill groups atomically reuse per-Session commands |
| `src/tacit/domain/model-recovery-view.ts` | Latest Skill status and business-purpose recovery groups, with earlier work and technical call details collapsed |
| `src/tacit/domain/skill-recovery.ts` | Diagnosed Skill draft recovery in DeepTacit through the original authorized Engine and Session, without fee override |
| `src/tacit/domain/report.ts` | Atomically records domain worker reports and queues the existing waking coordinator relay; routine progress stays internal |
| `src/tacit/domain/task-actions.ts` | Authorized original Engine continuation and stopped-task restoration |
| `src/tacit/domain/workbench-activity.ts` | Task names, actual steps and last native activity for the workbench |
| `src/tacit/domain/workbench-session.ts` | Read-only, case-scoped session details and progress milestones |
| `src/tacit/skills/procedure.ts` | Versioned evidence-bound advisory procedures, branch/path checks, compilation rendering and behavior coverage requirements |
| `src/tacit/work-graph/skill-view.ts` | Objective-driven Skill requests with scope, rule and evidence association guidance |
| `src/tacit/domain/discovery.ts`, `src/tacit/skills/qualification.ts` | Immutable knowledge arguments and read-only evidence-based use qualification. |

| `src/tacit/media/bilibili.ts` | Public Bilibili video import, pinned public DNS/TLS, bounded snapshots and canonical provenance without signed URLs |
| `src/tacit/media/runtime.ts` | Local audio-note analysis and exact timestamped video frames through immutable derived materials |
| `src/tacit/media/audio.py` | Pinned Basic Pitch ONNX pitch candidates and beat estimation; no LLM or auditory verification |
| `src/tacit/media/score.ts` | Evidence-labeled source TAB or suggested frets and timed Markdown/MIDI/MusicXML drafts |
| `src/tacit/media/tools.ts` | Existing Harness worker tools for scoped media reads, visual receipts and CAS score proposals |
| `src/tacit/media/delivery.ts` | Exact case-bound score downloads and visible result cards; read-only and unverified-state preserving |

| `src/tacit/domain/case-control-state.ts` | Durable per-case stop fence and immutable stop/resume snapshots |
| `src/tacit/domain/coordinator.ts` | Resolves a case's isolated coordinator and its historical shared-session identity for accounting and recovery |
| `src/tacit/domain/knowledge-lifecycle.ts` | User-owned per-object knowledge organization, recoverable deletion and immutable history. |
| `src/tacit/domain/task-references.ts` | Resolve explicit user references to exact knowledge or independently verified published report revisions. Route their authorized original evidence into investigation and independent verification. |
| `src/tacit/domain/case-control.ts` | Engine cancellation, native execution confirmation, scoped resume and retained billing history |
| `src/client/case-control.ts` | Same-origin stop/resume control with immediate feedback and monotonic status updates |

| `src/tacit/domain/browser-entry.ts` | Native-authenticated root entry, private local launcher handoff and safe 401 recovery presentation |
| `src/tacit/domain/browser-recovery.ts` | Browser navigation recovery across local host restarts for previously opened workbenches |

| `src/tacit/domain/local-sources.ts` | Immutable case-scoped local source consent, user-delegation proof, canonical identity pinning and commit-time revalidation |
| `src/tacit/domain/proposal-recovery.ts` | Same-Session immutable failed proposal checkpoints, exact-field correction and small commit through existing submission gates |

## Tests

| Test | Covers |
| --- | --- |
| `tests/tacit-conversation-workspace.spec.ts` | Same-case drawer admission, native forms, retained drafts and independent workspace palette |
| `tests/plugin-identity.spec.ts` | Renamed/default data roots, ambiguous stores, legacy ownership and activity guards, retained history and new CLI defaults |
| `tests/tacit-answers.spec.ts` | Human answer provenance, conflicts, transaction rollback, scoped Engine follow-ups and independent verification |
| `tests/tacit-impact.spec.ts` | Transitive evidence impact, scope isolation, historical contrasts, publication guards, exports and visual recapture |
| `tests/tacit-feishu-messages.spec.ts` | Authorized forward closures, root resource access, sanitized failures, public event transport and spreadsheet drawing extraction |
| `tests/tacit-link-recovery.spec.ts` | Pinned public acquisition, redirect/credential policy, login shells, controlled recovery and attachment versions |
| `tests/tacit-enterprise.spec.ts` | Real MCP tool calls, case scope, archived receipts, independent verification and delayed inspection catch-up |
| `tests/tacit-coverage.spec.ts` | Session-isolated page coverage, derived scopes, image delivery provenance, link gaps and immutable candidate/export snapshots |
| `tests/tacit-handoffs.spec.ts` | Real Engine candidate/verification scope inheritance, stale handoff guards, ready semantics and immutable assurance history |
| `tests/tacit-acceptance.spec.ts` | Same-case release lineage, injected/cross-case rejection, native image and linked-content coverage, stale reports and original integrity |
| `tests/tacit-evaluation.spec.ts` | Fixed original anchors, human semantic judgments, stale-review rejection and read-only CLI |
| `tests/tacit-workspace.spec.ts` | Existing forms, material-update provenance, no-op replay and shared case budgets |
| `tests/tacit-delegation.spec.ts` | One-goal submission, source boundaries, corrections, autonomous composition, independent requests, pause and idempotency |
| `tests/tacit-continuation-progress.spec.ts` | Continuing partially supported Skills without hiding eligible siblings, repeating attempted work or leaking consumer outputs |
| `tests/tacit-source-observation.spec.ts` | Source identity and capability gates, received-event deduplication, scoped classification, pause and disconnect |
| `tests/tacit-feishu-application.spec.ts` | Direct application setup, private credential files, isolated bot identity, official check and in-flight rejection |
| `tests/tacit-feishu-connection.spec.ts` | Fresh diagnostic receipts, expiry, source/identity boundaries, owner checks, scoped settings, onboarding status and draft preservation |
| `tests/tacit-investigation-submit.spec.ts` | In-flight investigation coalescing, per-case duplicate prevention, failure/abort retry, preflight and commit-time revision checks |
| `tests/tacit-platform.spec.ts` | Harness ownership, native guided forms, scoped raster originals, readonly status, error recovery and historical database selection |
| `tests/tacit-host-watchdog.spec.ts` | Busy-host liveness tolerance, recovery after watchdog termination and operator-stop ownership |
| `tests/tacit-workbench-guide.spec.ts` | First-use creation, safe defaults, prepared-versus-paused states, readable results, original locators and no model-read side effects |
| `tests/tacit-guided-panel.spec.tsx` | Official directory chooser capability/cancellation/races, bounded readonly polling, dirty-draft protection and lifecycle cleanup |
| `tests/tacit-budget-meter-only.spec.ts` | Scoped metering-only economic admission, audited mode CAS, restored historical limits, unknown gates and unchanged pricing/metering |
| `tests/tacit-model-recovery.spec.ts` | Scoped browser recovery, preserved unknown costs, explicit consent, stale-state rejection and atomic continuation |
| `tests/tacit-model-timeout.spec.ts` | Hosted timeout defaults/bounds, strict resolution and credential-read ordering |
| `tests/tacit-provider-diagnostics.spec.ts` | Deadline/parent cancellation, transport stages, byte counting, safe error whitelists and unknown billing |
| `tests/tacit-provider-context.spec.ts` | Ephemeral navigation projection, clipped-index notices, image freshness, exact identifiers, evidence and replay preservation |
| `tests/tacit-material-index.spec.ts` | Authorized source/region pagination, stable locators and explicit incomplete navigation |
| `tests/tacit-responses-stream.spec.ts` | SSE framing/chunks, completion-only acceptance, abort/limits, credential guards and safe stream-required diagnostics |
| `tests/tacit-provider.spec.ts` | Harness Responses replay, image transport, streamed tool/usage settlement, unknown-billing protection and failure classification |
| `tests/tacit-media.spec.ts` | Public media import, outbound boundaries, derived digests, actual reads, TAB/capo semantics, score timing, authorization and exports |
| `tests/tacit-video.spec.ts` | Video source integrity, timestamp provenance, frame limits, cancellation and unreadable-material fallback |
| `tests/tacit-provider-readiness.spec.ts` | Durable 429/account waits, credential generation isolation, rate-limit expiry and non-mutating safe diagnostics |
| `tests/tacit-refactor.spec.ts` | Atomic domain writes, real Engine replay, backup and lossless migration, publication gates |
| `tests/tacit.test.ts` | Independent manual case/result/feedback persistence, project isolation, concurrency, audit rollback, unrelated-database protection and HTTP guards |
| `tests/tacit-analysis.test.ts` | Synthetic record import, cited analysis validation, fake model transport, timeouts, job persistence, stale outputs, schema migration and isolated demo HTTP flows |
| `tests/core-engine.spec.ts` | Domain rules on in-memory repositories: receiving, Eval, fan-out, resume and stop, interrupted Assignments, the pause, Policy changes, reports and outcomes, attaching, replies, failed deliveries and dismissed problems |
| `tests/stage.spec.ts` | The Ticket stages, row by row |
| `tests/policy.spec.ts` | Source scope, the gate, the admission table, Mandate revalidation, the Policy version, settings migrations and assessment outcomes |
| `tests/registry.spec.ts` | `SourceRegistry`: instances, validation, Policy parts, Channels and Thread context |
| `tests/sources.spec.ts` | The Feishu and GitHub Sources on a `SourceContext`: translation, polls and read positions, the pull request rules, health |
| `tests/commands.spec.ts` | CLI calls as the deployment's accounts, the Channels' answers, and repository-scoped GitHub calls |
| `tests/feishu-read.spec.ts`, `tests/github-read.spec.ts` | Feishu and GitHub reads |
| `tests/admission-context.spec.ts`, `tests/feishu-image.spec.ts` | The Thread window of assessments, and Feishu image reads |
| `tests/assessment.spec.ts` | What the MasterAssessor keeps per Eval, and when it lets go |
| `tests/background.spec.ts` | Waiting for a worker's shell jobs and subagents: an end that woke it, and a host that stops |
| `tests/bundle-patch.spec.ts` | The bundle's patch, read as DeepSeek Harness reads it, and the agent preset of Executor Sessions it defines |
| `tests/effects.spec.ts` | The effect queue: coalescing, limits, retries with backoff, health and shutdown |
| `tests/passes.spec.ts` | Passes: one at a time, the ones asked for during a pass run as one after it, and the runtime health a failed pass reports |
| `tests/outbox.spec.ts` | The Outbox on a running Runtime: messages wait while processing is paused or their Source is not installed |
| `tests/cache.spec.ts` | `TextCache` |
| `tests/queue.spec.ts` | The Runtime's work through the effect queue, and what earlier versions stored |
| `tests/followups.spec.ts` | A person's follow-up on a Ticket's Thread: its notice to the main Session, the tools that act on it, what a burst costs; a worker's hand-back and context follow, and the main Session's note |
| `tests/health.spec.ts` | One health entry per part, each cleared by its own next success |
| `tests/delivery.spec.ts` | `AgentDelivery` |
| `tests/retry-health.spec.ts`, `tests/role-models.spec.ts` | Model budget retries, and the models of the two roles |
| `tests/runtime.spec.ts` | The whole application on a simulated DeepSeek Harness host, through tools and HTTP |
| `tests/tools.spec.ts` | The Sessions' tools: what `orchestrator_read` reads for each role, and the shapes and checks of the other main Session tools |
| `tests/runtime-concurrency.spec.ts` | Work that overlaps: Triggers during a pass, Tickets that change during deliveries and launches |
| `tests/http.spec.ts` | The same-origin and loopback checks, the status of each kind of failure, the body limit, path parameters and queries |
| `tests/settings.spec.ts` | Settings saves that race a model or account check, a Policy sync that a save outran, and the refusals of the pause, a sync and a block |
| `tests/views.spec.ts` | What the management views derive from the Store, such as the Thread a dropped message belongs to |
| `tests/timeline.spec.ts` | A Thread's pages and a Trigger's neighbours by time and then id, with every received Trigger's time in one form |
| `tests/migration.spec.ts` | The schema 11 migration: every stored record in its current shape, and the refusal of older schemas |
| `tests/store.spec.ts` | Repositories and their working sets, in SQLite as in memory, the kv area, with every key of `KV` spelled only in `src/kv.ts` and the migration, settings history and queries |
| `tests/prompts.spec.ts` | Prompt validation, assembly and versions |
| `tests/cards.spec.ts` | The rules the built-in text must state, file by file |
| `tests/model-surface.spec.ts` | Everything models read: tools, prompts, skills and inputs, checked against the tool schemas, the execution environment and the glossary, within a size budget per role |
| `tests/deployment.spec.ts`, `tests/environment.spec.ts`, `tests/index.spec.ts` | The plugin configuration and setup, the agent's process environment, the plugin entry |
| `tests/service-script.spec.ts` | `scripts/dsh-superagent` against fake `ps`, `tmux` and `dsh` |
| `tests/client.spec.tsx`, `tests/navigation.spec.ts`, `tests/controls.spec.tsx` | The client plugin's registration and polling, Session navigation and route memory, the local controls, and the panel's imports, which have no cycle |
| `tests/panel-overview.spec.tsx`, `panel-source.spec.tsx`, `panel-trigger.spec.tsx`, `panel-eval.spec.tsx`, `panel-execution.spec.tsx` | Each page of the panel, against a fake management API answered by route |
| `tests/panel-settings.spec.tsx`, `panel-prompts.spec.tsx`, `panel-deployment.spec.tsx`, `panel-panel.spec.tsx` | The settings groups, drafts and history, the prompts, the Deployment page, and the panel's search, glossary and route memory |
| `tests/draft.spec.ts`, `tests/prompt-config.spec.ts`, `tests/markdown.spec.ts`, `tests/marks.spec.ts` | Draft states, merges and the save bar's line; the prompt configuration by section and the line diff; the Markdown subset and its links; the mark of every state the views classify |
| `tests/locales.spec.ts`, `tests/styles.spec.ts` | The copy in both languages, the stylesheet |
| `tests/class-docs.spec.ts` | Every class in `src` has a JSDoc block before it |
| `tests/docs.spec.ts` | Numbered documents link only to earlier ones, every local link resolves, no document has merge conflict markers, and this document's tables list every module and every test |

`tests/fixtures/` holds what several tests share: `host.ts`, a simulated DeepSeek Harness host; `panel-server.ts` and `panel.tsx`, the fake management API and the panel around a page; `deployment.ts`, a resolved deployment; `git.ts`, the environment of every git the tests start, which names no repository; and `async.ts`.

| `tests/tacit-plugin-iteration-2.spec.ts` | Harness credential rotation and non-leakage, RBAC/signing, fresh and upgraded schemas, rollback, retained-data export and guarded purge |
| `tests/tacit-skill-evaluation.spec.ts` | Independent rule reads, frozen hidden scenarios, paired consumer/judge Sessions, semantic/program gates, budgets and invalidation |
| `tests/tacit-skill-scope-recovery.spec.ts` | Multi-process v3 scope repair, immutable CAS recovery, exact source scopes and product continuation protections |
| `tests/tacit-skill-drafts.spec.ts` | Draft reopen/resume, duplicate receipts, revision conflicts, evidence gates and revoked authorization |
| `tests/tacit-evidence-delivery.spec.ts` | Evidence/conclusion contract closure, capability resource integrity, authorized original discovery and immutable version-conflict recovery |
| `tests/tacit-skill-deliverables.spec.ts` | Delivery contract closure, legacy byte compatibility, targeted review, standalone packaging and incremental author commits |
| `tests/tacit-skill-history.spec.ts` | Stable author history paging, same-lineage and source authorization, private evaluation isolation and no evidence-read side effects |
| `tests/tacit-skill-graph.spec.ts` | Skill graph revision isolation, evidence provenance, package scoping, inference status and local interactions |
| `tests/tacit-skill-preview.spec.ts` | Immutable package content previews, digest validation, case boundaries, escaping and version-specific verification gaps |
| `tests/tacit-workbench-call-status.spec.ts` | Truthful task status for settled, failed and unknown model calls |
| `tests/tacit-workbench-refresh.spec.ts` | Incremental content updates, follow-at-bottom reading, disclosure/form preservation, unsafe/cross-case snapshots and aborted or failed sync regression |
| `tests/tacit-notifications.spec.ts` | Bounded system notification history, deduplication, credential masking, safe rendering and message-center interactions |
| `tests/tacit-gap-handling.spec.ts` | Local gap impact, labeled simulation contracts and credential protection |
| `tests/tacit-repair-policy.spec.ts` | Exact provenance preservation, credential masking and separate incomplete/billing explanations |
| `tests/tacit-skills.spec.ts` | Skill contracts, deterministic tar/resources, native registry compatibility, real Engine author dispatch, evidence reads, transactions, authorization and impact |

| `tests/tacit-skill-consumer.spec.ts` | Native loader/catalog isolation, real Engine dispatch, exact outbound delivery, comparison baseline, stale evidence, revoked authorization and result policy replacement |

| `tests/tacit-work-graph.spec.ts` | Shared Engine graph proposals and independent verification, identities, scope, exact dependencies, migration, capability delivery and business gates |
| `tests/tacit-work-graph-canvas.spec.ts` | Read-only subgraph provenance, history, counter-evidence, escaping and local browsing interactions |

| `tests/tacit-procedure.spec.ts` | Four-layer procedure artifacts, graph integrity, evidence/version binding, incremental resume, historical compatibility and pack closure |
| `tests/tacit-read-projection.spec.ts` | Read projection cache validity and source changes without write or model work |
| `tests/tacit-work-skill-guidance.spec.ts` | Objective-based Skill compilation and selected-evidence applicability guidance |
| `tests/tacit-workbench-activity.spec.ts` | Native task activity and truthful running/waiting/revalidation status |
| `tests/tacit-discovery-promotion.spec.ts` | Orthogonal origin/support, version-pinned reasoning, scoped unknowns and safe trial gates. |
| `tests/tacit-case-corpus.spec.ts` | Real-material task counting, original integrity, trace preservation and honest missing measurements |
| `tests/tacit-evaluation-lineage.spec.ts` | Source/instance/time leakage prevention, near-duplicate inputs and failed-request exposure |
| `tests/tacit-three-arm-comparison.spec.ts` | Exact three-arm identity, model/environment compatibility, first-output preservation and no fabricated usefulness |
| `tests/tacit-task-judgment.spec.ts` | Frozen blinded artifact identity, independent review, successful page delivery and release-score isolation |
| `tests/tacit-skill-qualification-view.spec.ts` | Scoped qualification and trial-boundary explanations without side effects |

| `tests/tacit-knowledge-lifecycle.spec.ts` | Knowledge archive/delete/restore, exact evidence retention, CAS, authorization and new revisions. |
| `tests/tacit-knowledge-management.spec.ts` | Inline knowledge organization, list filters, preserved drawer and conversation draft. |
| `tests/tacit-case-control.spec.ts` | Scoped stop/resume, queue/source fences, cancellation drain, history, unknown consent and UI races |

| `tests/tacit-browser-entry.spec.ts` | Native login exchange, safe recovery, private launcher reference, target preservation and unauthorized API rejection |

| `tests/tacit-local-sources.spec.ts` | Exact user-source consent, legacy intent recovery, file and case isolation, immutable import and replacement/symlink/revoke races |

## Persistence

One SQLite file, `<stateDir>/orchestrator.sqlite`, which only the Store opens.

| Table | Holds | Written by |
| --- | --- | --- |
| `trigger` | Each Trigger, its time `at` in the one form `Date#toISOString` gives, set when the Engine receives it, so times compare as text | Engine |
| `disposition` | Where each Trigger went: `filtered` with the Source's reason code, its Eval and Decision, the Tickets it reached, by fan-out or attachment, whether it was requeued, the Tickets that handed it back with their reasons, and those whose Executor acknowledged or answered it | Engine |
| `trigger_thread` | Which Threads each Trigger is on, with its time and whether a person wrote it, so a Thread's Triggers are read without scanning every Trigger, in order of time and then id: a page of a Thread's timeline continues from a `<at>|<id>` cursor, and Triggers that share a time are not skipped | Store, with each Trigger |
| `thread` | Threads: Subscriptions, the Tickets that follow it for context, queued Triggers, the Eval in progress, the count of its expiries and `meta`; the generated columns `active`, set while Triggers are queued or an Eval runs, and `subscribed`, its Source while a Ticket subscribes to it | Engine; Sources write `meta` |
| `ticket` | Tickets with their Mandate, origin, execution, Assignments, Channels, Inputs and the Threads they follow; the generated columns `open`, set while it has not ended, and `active`, set while Inputs are undelivered or the latest Assignment is pending or running | Engine |
| `decision` | Decisions, by Thread | Engine |
| `effect` | The effect queue: per kind and key, the payload, its order, failed attempts with the last error, and when it is due | Effects; the schema 11 migration queues what earlier versions kept for the main Session |
| `outbox` | The receipt of each message for a Channel, by id, with the Ticket it is for and its `status`, `pending`, `sent` or `dropped`, kept so an id is never queued twice; for a dropped message, when and why, as the generated column `dropped`, its time, and a reason code. A message that waits has a `reply` effect, which holds its attempts | The Outbox |
| `kv` | Every other record, by key | The part that names it |

A generated column is computed from its row's JSON and is empty outside its set, and each has an index over its set, so a pass reads only active work. A database that predates a column gets it when the Store opens it.

`KV` (`src/kv.ts`) defines each key-value record's owner, key and type. All readers and writers use these entries; only migration code names older keys.

| Records | Keys or contents |
| --- | --- |
| Schema | Current schema version |
| Settings versions | `settings-revision`, `settings-version:<n>`, `settings-block-revision:<block>`; snapshots include origin, Policy version and affected Tickets |
| Prompt versions | `prompt-revision`, `prompt-version:<n>` |
| Main Session | `master-id` |
| Session prompt history | `session-prompts:<session id>` |
| Source state | Read positions such as `github-cursor:<number>`, PR CI fingerprints and seen Feishu-topic messages; keys begin with the kind or `thread-` plus a Thread key |
| Display names | `source-labels:<source id>` |

Dismissal is stored on its Decision. Input text is rendered from the Ticket when read, so neither needs a separate key-value record.

Read caches use bounded in-memory `TextCache` instances and are lost on restart. A Session paging through an original Source record or prompt preview must reread offset 0 after a restart. Feishu links resolved after intake are cached the same way; link-based search finds them only after that link has been read during the current process lifetime.

Nothing deletes old records yet, so these grow without bound: the `trigger`, `disposition` and `decision` rows; ended Tickets and their Threads; the outbox's receipts; and in `kv`, every saved settings revision and prompt version, the prompt revisions each Session worked under, and the Sources' records per Thread and per Issue or pull request.

`SCHEMA_VERSION` only increases. A database of a newer version refuses to start; `src/app/migration.ts` upgrades a database of the pre-release schema 10 once, at start, and refuses an older one.

## Model-facing interfaces

### Main Session tools

The main Session has 14 application tools:

| Purpose | Tools |
| --- | --- |
| Read and route | `orchestrator_read`, `orchestrator_route` |
| Manage Tickets | `orchestrator_ticket_retry`, `orchestrator_ticket_request_status`, `orchestrator_ticket_note` |
| Re-evaluate | `orchestrator_trigger_requeue` |
| Assess proactive work | `orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide` |
| Communicate and unsubscribe | `orchestrator_reply`, `orchestrator_thread_unsubscribe` |
| Configure | `orchestrator_settings_save`, `orchestrator_policy_sync`, `orchestrator_prompts_save` |

`orchestrator_route` accepts 1–20 decisions in order. Each accept, attach, stop or ignore runs as a separate Engine command. It also permits ignoring an inferred candidate directly from its card. `orchestrator_ticket_note` sends a fact as context, not authority.

Settings saves select `policy`, `eval`, `executor`, `pause`, or `source`; the last also names its Source id. A prompt save with `preview: true` composes text without saving.

The main Session also has DeepSeek Harness's `skill`, `bash`, `read`, `read_image`, `job_output`, `job_list` and `job_kill`. Avoiding code reads is a prompt rule, not a tool restriction.

### Presets and wait limits

New main Sessions use `dsh-superagent-router` (`ROUTER_PRESET`). Shell commands and job waits return after 5 seconds. If the Web UI selects another preset before the first turn, `Sessions` restores this preset, or `WORKER_PRESET` for a worker.

The `noWait` guard in `src/app/sessions.ts` refuses main-Session shell commands that invoke `sleep` at a command position, shell `timeoutMs` above 30 seconds, and `job_output` waits above 5 seconds. Reports and job results arrive automatically, so waiting only delays incoming candidates.

Existing main Sessions on `standard` also need explicit timeouts for foreground commands and job waits; otherwise that preset's defaults hold the step for 60 and 30 seconds respectively. The host determines the current preset through `presetForSession`, falls back to the Session projection or header, and assumes `standard` if it cannot read the value.

### Executor tools

Each Executor has six application tools:

| Tool | Purpose |
| --- | --- |
| `orchestrator_read` | Read resources available to its own Ticket |
| `orchestrator_ack` | Acknowledge a request |
| `orchestrator_report` | Report progress or an outcome, binding a pull request under the pull-request rules |
| `orchestrator_thread_unrelated` | Drop an unrelated attached Thread, hand back its owned follow-ups and tell the main Session why |
| `orchestrator_thread_follow` | Subscribe to a related Thread for context and tell the main Session |
| `orchestrator_trigger_handback` | Hand back a message once, with a reason carried by its candidate |

A hand-back returns `queued: false` if another Ticket still owns the message, or this Ticket never owned it. For example, a bot message went to Eval independently.

The worker preset is defined in `cordis.patch.yml` and selected through `WORKER_PRESET`. `WORK_TOOLS` in `src/app/sessions.ts` retains available file, search, shell, job, web, skill, todo and subagent tools. Workers do not receive tools for asking or presenting to a person, changing the profile, scheduling work outside worker slots, starting or messaging other Sessions, or editing external documents. Tool calls are refused after the Ticket ends.

### Result shapes and assessment context

Routing results use `{decision?, reason, ticket?}`. `orchestrator_route` returns `{results}`, preserving item order and adding each item's `trigger_id` and `kind`. Invalid or refused items return `refused` and a reason without stopping the batch.

Settings and prompt saves return the saved configuration. Policy sync returns the Source, allowed-list size, and `added` and `removed` names.

`orchestrator_eval` returns context rather than instructions. Assessment instructions live in `runtime/admission` (`prompts/admission.md`), and rules in `runtime/policy`. Its context includes:

- The Trigger text, up to 4,000 characters, with image ids and other Triggers in the batch.
- Up to eight `related_tickets`, open ones first, and `tickets_total`.
- The Eval's `policy_version`.
- A Thread window: the first five messages and five on either side of the Trigger. Messages use `{id, from, at, text}`, normally limited to 400 characters, or 1,200 for the two on either side. Truncated messages include `chars`; image references use `images`.
- Other loaded messages as `{id, from, preview}` stubs of 50 characters. `orchestrator_eval_read` expands them by id.

Ticket cards use the closed `TICKET_STATES` set from `src/app/cards.ts`: an open stage such as `person/review` or `working/queued`, or an ended outcome. Acknowledgements are limited to 100 words whether submitted through accept, assessment or `orchestrator_ack`.

### Read resources

`RESOURCES` in `src/app/resources.ts` defines the resources and generates the tool's `resource` description.

| Resources | Content |
| --- | --- |
| `tickets`, `triggers`, `threads`, `decisions` | Paged lists as `{items, next_offset}`; activity lists put newest first |
| `decision/<id>` | One Decision |
| `thread/<key>` | Label, Tickets, recent Decisions and a page of Triggers |
| `trigger/<id>` | Message text, replied-to Trigger and neighboring messages, excluding CI runs |
| `ticket/<id>` | Related ids, source-batch Triggers, Threads, and first pages of Assignments and Inputs |
| Ticket subresources | `/assignments`, `/inputs`, `/assignment`, `/result`, `/report/<assignment id>`, `/transcript`, `/message/<n>`, `/input/<id>` |
| `settings`, `settings/<block>` | Revisions and summaries, or a complete block ready to save |
| `prompts`, `prompts/<revision>`, `prompts/current`, `prompts/defaults`, `prompt-preview/<id>` | Prompt configurations and composed text |
| `models`, `models/<provider>` | Available models |
| `feishu/<trigger id>/…`, `github/…` | Original Source records, described in the Source skills |

Ticket Threads are marked `context` for context-only follows and `bound` for Source bindings. Assignment pages are newest first and include report previews. Continue lists with `next_offset`. `/input/<id>` accepts an Input's name or id. `settings` includes small blocks in full and summarizes Policy and Source blocks.

Source resources include message neighborhoods, `github/pulls/<n>/thread/<comment id>` and `github/commits/<sha>/checks`.

An original's messages read in one compact shape, `{id, from, at, text, reply_to?, path?, line?, url?}`, not as GitHub or Feishu records them.

An Executor Session reads only its own Ticket, its Threads, the Triggers that reached it or that its request held, the prompt versions it worked under and the originals, and its pages leave out the ids of what it cannot read, Decisions and other Tickets.

Every id a page shows reads through one of these, so a Session walks from one object to the next; hashes nothing reads by, such as an Eval's id or a Policy version, stay off the pages.

A text page has 4,000 UTF-16 code units by default and 8,000 at most, a list 20 items by default and 50 at most.

The names `event/`, `task/` and `observation/` of earlier versions still resolve.

### Messages delivered to Sessions

These messages are steered into the main Session's turn:

| Message | Content |
| --- | --- |
| Candidate | Batch Trigger cards, Thread, `related_tickets`, `tickets_total`, `delivered_to`, referenced Tickets from Issue/PR links, `handed_back` reasons and the next action |
| `follow_up` | One message as its Executor sees it, `replies_to`, receiving Tickets, and the reminder that Executors decide it while the main Session may only stop work |
| `worker_report` | Ticket card, originating Trigger, state and summary up to 600 characters; `chars` and a read pointer when truncated |
| `worker_attention` | Ticket card carrying the question |

Other notices are injected without waking the main Session: `ticket_ended`, `settings_saved`, prompt saves, Trigger requeues, dropped Subscriptions and context follows. A settings notice names the block, changed paths and `read: settings/<block>`. The main Session receives no redundant notice for a save, requeue, unsubscribe or attach it performed itself.

Workers receive assignments and Inputs inline. The first message includes the title, up to 1,500 characters of assignment text and the source Trigger card. Inputs carry a Trigger card with up to 600 characters and `replies_to`, or plain Input text. Read pointers appear only for truncated content.

### Panel-only actions

There is no tool for dismissing an unavailable Decision, rerunning setup, refreshing Source display names, or sending an Executor-owned human follow-up to Eval. The last action is deliberately refused by `orchestrator_trigger_requeue`. Other panel actions have equivalent tools.

Most built-in instructions live in `prompts/*.md`, with one sentence per line joined by `promptFile`. Source skills live in `skills/dsh-superagent-*/SKILL.md`. Tool descriptions and fixed notices such as restart recovery notes remain in code. Assessment instructions live only in `prompts/admission.md`.

`tests/model-surface.spec.ts` checks these surfaces for drift. [004 Prompts](004-prompts.md) explains the team's editable parts.

## Configuration reload

Every plugin configuration key except `stateDir` is volatile. The panel's Deployment settings and DeepSeek Harness's Plugin Manager edit them through DeepSeek Harness's configuration form; the host writes `cordis.patch.yml` and updates the values in place, and dsh-superagent reads each limit when it uses it, so a change applies without a restart.

A settings save that changes a Source field setup reads, such as an account's CLI, and any save while setup waits, restarts dsh-superagent. DeepSeek Harness's settings service does not serve the entry during that restart, so after its own restart dsh-superagent asks it to read the entry again, and an open form becomes editable again.

## Reviewing a change against real data

Point `DSH_HOME` at a temporary directory and create a new profile there. Copy the database from a backup, disable every Source, pause processing and remove the main Session id. Give the GitHub and Feishu CLIs read-only stand-ins.

## Open questions

- Trust: which Trigger fields are trusted, such as the Source's actor and Thread membership, and which are not, such as the body and quotes.
- Deployment isolation: the agent's profile on its own pinned DeepSeek Harness installation, so upgrading DeepSeek Harness elsewhere does not break it.

## Revision-specific revalidation admission

A user investigation command is threaded by `(caseId, objectId, mandateId)`. This prevents Intake subscription fan-out from assigning a fresh authorization to an older investigator before the coordinator's `tacit_route` validation. Targeted revalidation uses the existing Effects, Source, Engine, Assignment and Harness lifecycle; it has no independent scheduler. Identical target/snapshot/change/scope/note requests are deduplicated within the domain transaction, even across fresh form keys.

`tacit_revalidation` is a paged, server-bound handoff of the exact target, original candidate owner, component key/scope/CAS, direct dependencies and change causes. The route inherits the original matter and material scope and requires a fresh investigator Session. `tacit_propose` enforces the owner candidate CAS and target knowledge/artifact identity; it records the target revision in the new candidate. Source reading receipts and independent verification remain mandatory.

The workbench derives each follow-up's progress from the original task projections and its new candidate/verification. Proposal submission alone retains the old affected target and its owner in the outstanding list. They disappear only after a newer same-object revision is independently verified and current. Insufficient verification retains an explanatory wait. Old invalidations and Skill publication gates are never cleared by this projection.

Independent verification of a revalidation candidate receives the same original target/owner plus the exact proposed component revisions through `tacit_revalidation`. The original target being superseded after proposal is expected; the assigned new candidate is what is judged. This identity handoff does not inherit source reading receipts. An explicit operator may continue an agent-completed exact verification under its unchanged, current mandate through the original Engine's `continueCompletedTicket`, sharing the stopped-task restoration implementation. Domain admission rejects changed inputs, cross-case access and human-stopped tasks. Prior insufficient verification revisions remain immutable; continuation never selects a verdict on behalf of the verifier.

## Delegation continuation handoffs

Bare continuation messages retain a derived goal boundary from immutable delegation revisions; substantive corrections and source-input changes keep the stale-goal guard. Routing may adopt an exact earlier event only inside that boundary, after checking both its original grant and current material grant, candidate CAS/snapshot and independent role. A deduplicated delegation-message routing receipt joins the current delegation to the original event and Engine decision; it is diagnostic, not a second knowledge authority. Goal-specific delivery excludes pre-boundary Skills. The product continuation form rechecks activity, unknown-call protection and case CAS, then emits the ordinary delegation Source event; it does not retry workers or invoke a separate model loop. Verification and rollout are recorded in `docs/tacit-delegation-handoff-20261118.md`.


## Unified case execution control

Domain candidate and worker-report relays run in a Harness coordinator Session bound to the originating case. Case IDs and budgets come from durable events and mandates. The case coordinator exposes only domain tools and rejects cross-case event and result identifiers. A held relay leaves the original effect in the queue while other cases can dispatch. Historical shared-session calls remain in the ledger and only block their owning case. Explicit one-time recovery of a historical case call re-enters its saved delegation in the case Session. The host restart guard checks case coordinator turns alongside workers and the existing inbox coordinator.

The current-work stop/resume control composes the existing Engine and Harness cancellation with a durable case fence. Queue intake, worker launch, model attribution, domain writes and recovery must all honor that fence. Only explicit resume clears it; status polling is read-only. See `docs/tacit-case-control-20261120.md` for implementation and validation records.
