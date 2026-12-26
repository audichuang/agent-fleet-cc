# Codex Plugin ↔ Codex CLI — Sync & Health Audit

Living audit of whether the **`codex` skill** (`skills/codex/`; the `codex` plugin until 3.0.0) is still in sync with the
upstream **OpenAI Codex CLI** it drives, and whether its health-check + long-run
observability machinery is sound. The Codex CLI moves daily; this doc records what was
checked, the verdict, and the exact evidence anchors so the next pass is a diff, not a
rebuild.

> Scope note: this audits the plugin's dependency on Codex's **app-server v2 JSON-RPC
> protocol** and its own **job/health/observability runtime**. It is not a review of Codex
> internals.

---

## How to keep this current

**The routine pass is the `codex-upstream-sync` skill** (`.claude/skills/codex-upstream-sync/`): its
script automates steps 1–1c and the Part 1 method-name check, and prints the Audit-log row to
fill in. The steps below are what it does, plus the full audits it escalates to.

When you want to re-check after new Codex commits land:

1. **Find what changed upstream** since the baseline below:
   ```bash
   git -C /path/to/codex log --since=<BASELINE_DATE> --oneline -- \
     codex-rs/app-server-protocol codex-rs/app-server codex-rs/core/src
   ```
1b. **Diff the checked-in wire schema first** — the cheapest high-signal pass, and enough on its
   own for a patch bump. `codex-rs/app-server-protocol/schema/json/` is the generated contract, so
   a rename or removal cannot hide in it (unlike reading Rust structs, where a `#[serde(rename)]`
   is easy to miss). Pin the installed binary to a tag (`git rev-list -1 rust-v<version>`) rather
   than diffing to `main`, which runs ahead of what is installed. With no tag locally, export the
   installed binary's own schema (`codex app-server generate-json-schema --out <dir>`) and find the
   release branch whose checked-in `schema/json` matches it byte for byte; that branch is the pin:
   ```bash
   git -C /path/to/codex diff --stat <BASELINE> rust-v<version> -- codex-rs/app-server-protocol/schema/json
   # then read only the DELETIONS — additions are ignored by a tolerant client
   git -C /path/to/codex diff <BASELINE> rust-v<version> -- codex-rs/app-server-protocol/src \
     | grep -E '^-' | grep -vE '^\-\s*(//|\*)'
   ```
   Also run `npm run build:codex` (its `prebuild` regenerates types from the **installed** binary,
   so `tsc` is a real drift check), and for anything touching the error/failure paths, a
   **real-engine smoke** — a live rejected turn has twice disproved a source-plausible assumption
   that the schema alone could not settle.
1c. **Model catalog: read `~/.codex/models_cache.json`, don't call `model/list`.** It is the raw
   upstream catalog the CLI already fetched — every model's `slug`, `visibility`,
   `supported_reasoning_levels`, `default_reasoning_level`, `priority`, `upgrade` — and it carries
   its own `fetched_at` + `client_version`, so you can see how fresh it is before trusting it.
   Offline, no account, no broker contention, no quota. (Fields are snake_case here; the
   app-server v2 wire shape is the camelCase view of the same data.) Fall back to a live
   `model/list` only if the cache is stale or the question is about the wire shape itself.
2. **Re-run the two audits** (each is a multi-agent workflow that reads both repos and
   adversarially verifies every non-trivial finding — see "How the audits were run"):
   - Protocol-drift audit (11 dimensions).
   - Health + observability audit (7 areas).
3. **Update** the result tables, the "Action items" section, and the **Baseline** block, then
   append a dated row to the **Audit log** at the bottom.
4. **Re-verify the dependency surface** (Part 1 → "What the plugin sends/reads"): that list is
   the durable checklist. If Codex renamed/removed anything on it, that is a breaking drift.

**Severity language.** Protocol: `breaking` (a request would now be rejected, or a
notification/item rename silently drops data) → `should-upgrade` (adopt to match, nothing
breaks) → `cosmetic` (additive, ignored fine) → `none`. Health: `bug` → `should-improve` →
`minor-gap` → `solid`.

---


## GPT-6.3 Astra catalog and live turn check (2026-12-12)

A second, delegation-only Codex profile's `models_cache.json` from CLI 0.177.1
(`fetched_at` 2026-12-12T01:00:42Z) had a selectable `gpt-6.3-astra` entry
including the companion's `xhigh` default, and so did the default profile's
cache. The slug matches [OpenAI's Codex model guide](https://learn.chatgpt.com/docs/models).

When validating a model with the live engine, expose the intended launcher as
`codex` on a test-local `PATH` and use an isolated checkout and companion data
directory. Submit one synthetic background task with a known reply. Require
`wait` to exit 0, match the reply from `result`, and verify the actual model and
effort in that profile's session `turn_context`. On 2026-12-12 this passed with
`codex-sub`, CLI 0.177.1, and `gpt-6.3-astra` at `low`.

Persistent mode has a separate lifecycle. The CLI catalog includes a
`persistent` effort for this model, whereas the Responses API exposes persistent
reasoning as a mode and omits fixed effort. Treat it as a separate integration
from the companion's background job mode.
[Codex release guide](https://learn.chatgpt.com/docs/whats-new/gpt-63-astra#persistent-mode)
[Responses API guide](https://developers.openai.com/api/docs/guides/persistent-reasoning)

## Baseline

| | |
|---|---|
| Codex CLI HEAD | `99660ab3c7` (main @ 2026-08-23; installed binary codex-cli **0.149.0** — still no `rust-v0.149.0` tag, only `release/0.149.0-alpha.*` branches (the nearest tag is `rust-v0.150.0-alpha.7`), so keep pinning diffs to main) |
| Last re-check | 2026-08-23 (wire-schema diff `646f7c0a91`→main, deletion-only read of the 6 files that have any; durable-checklist re-assertion; `build:codex` against types regenerated from the installed 0.149.0 binary). **Second pass same day**, doc-only, no new diff: an independent Codex review found the managed-auto-review anchor overstated, so every `model_auto_review.rs` pin in the checklist was re-read at `99660ab3c7` and proof was split from inference — see the newest Audit-log row. |
| Last FULL 11-dimension audit | 2026-07-21 @ `d5998e7452` (codex-cli 0.144.6) → `codex@1.3.2` |
| Plugin version now | unversioned since `9cd3c69` (skills ship without version numbers; the commit message is the change record) |
| Codex repo checked | the sibling `../codex` checkout, or `$CODEX_REPO` (the path differs per machine) |

> **2026-08-09 re-check (`57f42a8113` → main `646f7c0a91`, 80 commits, 20 on protocol paths;
> installed CLI 0.146.1 → **0.147.0**):** **No drift — no plugin change needed.** Cheapest possible
> pass this time: the wire-schema diff is **5 files, +411/−0 — zero deletions anywhere** — and the
> diffstat for `ServerNotification.json`, `ClientRequest.json`, `ServerRequest.json`,
> `v2/item.rs` and `core/src/protocol` is **empty**, i.e. the plugin's entire dependency surface
> (notifications, methods, declines, item variants) is byte-untouched; no checklist re-assertion
> needed. The only two non-comment deletions in `app-server-protocol/src` are both non-wire: the
> broker concurrency-lane label on `externalAgentConfig/detect` (`global("config")` →
> `global("external-agent-detect")`, a method the plugin never calls) and `HookExecutionMode`
> gaining `#[derive(Default)]`. New and unread: `ModelListResponse.multiAgentVersion` (#37433),
> `HooksListResponse` execution mode (#37538), `auto_review.ignore_rules` + `required_on_models` on
> `configRequirements/read` (#37519, #37511). `build:codex` green against types regenerated from
> the installed **0.147.0** binary; full `npm test` exit 0 (twice) on Node 24.16.
> **The one thing worth knowing (behaviour, not drift):** #37511 lets a **managed** workspace
> require auto-review per model, and the plugin's exact `thread/start` pair —
> `approvalPolicy:"never"` + `sandbox:"danger-full-access"` — is literally the tested case at
> `app-server/tests/suite/v2/model_auto_review.rs:119-136`: it **succeeds**, silently coerced to
> `on-request` + `auto_review`, sandbox downgraded to **`workspace-write`**. Two consequences.
> (a) The plugin deliberately picks `danger-full-access` because its target hosts cannot start
> bwrap (`codex.mjs:60-81`), and it does **not** read `thread/started.sandbox`
> (`codex.mjs:574-581` takes only id/name/agentNickname/agentRole) — so on that narrow
> intersection (managed workspace + protected model + bwrap-incapable host) a job would fail as an
> opaque turn error with the cause invisible. Recorded, not coded: the trigger needs an enterprise
> config this plugin's users mostly don't have, and the fix would be dead weight until one hits it.
> (b) The **reject** path (`-32600` "you need to use auto review") is reachable only from
> thread-settings updates and turn overrides (`:166-203`) — which the plugin never sends, since
> `turn/start` carries only `threadId/input/model/effort/outputSchema`. Also hard-errors: protected
> model while auto-review is disabled outright (`:137-150`), with a clear message.
> **Model catalog re-checked offline** (`~/.codex/models_cache.json`, fetched 2026-08-09, stamped
> `client_version` 0.146.0): **1.5.0's ticket lane still holds** — `gpt-5.6-luna` is
> `visibility:"list"`, levels `low…max` with **no `ultra`**, `default_reasoning_level:"medium"`,
> priority 3; sol priority 1 / default `low`; no newer family. The catalog also now carries
> #37433's field, and it **corroborates a rule the plugin already had**: `multi_agent_version` is
> `v2` on sol/terra (the two that offer `ultra`) and `v1` on luna — which is exactly why
> `gpt-5-6-prompting/SKILL.md` refuses to pass `ultra` ("triggers proactive multi-agent delegation
> this single-agent runner can't observe"). Upstream made that reasoning machine-readable; the
> guidance needs no edit.
>
> **2026-08-07 re-check (`2b5bdcf675` → main `57f42a8113`, 159 commits, 61 on protocol paths):**
> **No drift — no plugin change needed.** Wire-schema diff: 22 files, **+249/−4**, and all four
> deleted lines are the same `description` string being reworded. Zero method / notification /
> item-variant removals; the whole Part-1 durable checklist re-asserted green against the
> checked-in schema JSON (11 requests, 19 notifications, 8 declines, 10 item types,
> `TurnStartParams{threadId,input,model,effort,outputSchema}`, `TurnError{message,codexErrorInfo,
> additionalDetails}`). Everything new is additive and unread by the plugin:
> `InitializeParams.extensions` (per-session MCP extension negotiation, #36910 — it *demotes*
> `mcpServerOpenaiFormElicitation` to "legacy", but the field is still there and the plugin sends
> neither), `ModelListResponse.modelSpecialty` (only value so far: `cyber`, used by the TUI for
> safer defaults), `transparentBackground` on the `imageGeneration` item, `onboardingEntrypoint`
> on account-login-completed. `ReasoningEffort` unchanged (`None…Max/Ultra/Custom`).
> `build:codex` green against types regenerated from the installed 0.146.1 binary; full `npm test`
> green on Node 24.
> **One semantic change worth knowing (not drift):** #36893 made
> `commandExecution.command` and `commandActions` **redacted display values, no longer executable
> commands** — secrets are stripped before the item reaches the client, on live items, completed
> items and replayed history alike. The plugin only logs/heartbeats them, so this is a free win
> (job logs can no longer leak a secret that appeared in a command line); the thing not to do is
> ever treat a logged command as replayable. Also landed: #37132 enforces managed-auth
> requirements locally *before* credentials are used — no wire change to `account/read`, but on a
> managed workspace a disallowed login method now fails earlier and harder.
> **Model catalog re-checked offline** — no live `model/list` needed: `~/.codex/models_cache.json`
> is the raw upstream catalog the CLI already fetched (`fetched_at` + `client_version` in the
> file; it was 4 h old and stamped 0.146.1 at check time). `gpt-5.6-luna` is still
> `visibility:"list"` with `supported_reasoning_levels` up to **`max`** (no `ultra`), so
> **1.5.0's ticket-lane routing (luna @ `max`) still holds**; sol is still priority 1 with
> `default_reasoning_level:"low"`; no newer family. Upstream independently corroborates the lane —
> #37103 routes API-key Guardian reviews to luna, and `gpt-5.4-mini.upgrade` is still luna.
>
> **2026-08-02 re-check (`e363b08c91` → main `2b5bdcf675`, 352 commits; 46 past the previous
> pass's forward-look `4642370542`, 13 of those on protocol paths):** **No drift — no plugin
> change needed.** Schema diff: 50 files, +2450/−233, **zero** method/notification/item-variant
> removals. Everything new is a surface the plugin never calls (`threadSection/*` + `thread/section/move`,
> plugin search, external-agent-config import) or an additive field (`readOnlyHint` on tool-call
> items, `encrypted_function_args` in resume history, `ToolRequestUserInputParams.isBlocking`).
> The one type change on a read path is cosmetic: `CommandAction.read.path` moved
> `AbsolutePathBuf` → `LegacyAppPathString`, **both plain JSON strings**. The plugin's `isPinned`
> churn resolved as predicted (added 0.146.0, removed again). **Response shapes the plugin sends
> back are all still valid** — `PermissionsRequestApprovalResponse{permissions,scope,strictAutoReview?}`,
> `ToolRequestUserInputResponse{answers}`, `McpServerElicitationRequestResponse{action,content,_meta}`
> — despite #36365 (strict auto-review for MCP elicitations) and #36410 (explicit input blocking)
> touching those paths. Launch path unchanged (`codex app-server` untouched; `cli/src/main.rs`
> churn is all remote/exec-server daemon). `gpt-5.6-sol`/`terra`/`luna` still the newest family,
> `ReasoningEffort` enum unchanged (incl. `Custom` catch-all). Note: `currentTime/read` — in the
> plugin's decline table — is `#[experimental]` upstream so it is absent from `ServerRequest.json`
> by design (an export test asserts it); the entry is a harmless no-op, not drift.
> **Cheapest way to redo this pass** (~4 commands, no agents): schema diff for method/notification
> deletions, then assert the Part-1 durable checklist against the checked-in schema JSON with a
> throwaway Python script — every list in it is machine-checkable from `ClientRequest.json` /
> `ServerNotification.json` / `ServerRequest.json` / `v2/ItemCompletedNotification.json`.

> **2026-07-31 re-check (codex-cli 0.145.0 → 0.146.0, `4a443994bd` → `rust-v0.146.0` = `e363b08c91`,
> 154 commits, 59 touching protocol paths):** **No drift — no adaptation needed.** New, faster
> method this pass: **diff the checked-in wire schema**
> (`codex-rs/app-server-protocol/schema/json/`, refreshed upstream by #36239) instead of re-reading
> Rust structs — it is the generated contract, so a rename/removal cannot hide in it. Result: 40
> files, +1069/−38, and the ONLY field deletion anywhere in `app-server-protocol/src` is
> `first_party_type` (app metadata, outside the plugin's read set). Zero notification names
> added/removed; `ClientRequest` gained exactly one method (`externalAgentConfig/import/recordHistory`,
> never called) and lost none; `TurnStartParams` / `ThreadStartParams` / `ThreadResumeParams` /
> `ReviewStartParams` / `ConfigReadResponse` / `ModelListResponse` diffstats are **empty**;
> `v2/item.rs` changed only by two `#[serde(default)]` additions on `commandExecution`
> (`pluginId`/`scriptPath`) with no variant added or removed; `protocol/v1.rs`
> (`InitializeCapabilities`) untouched. `gpt-5.6-sol`/`terra`/`luna` all still in the catalog (no
> newer family), `ReasoningEffort` unchanged. **Forward-looking:** main at `4642370542` (0.147-era,
> +152 further commits) also has zero notification / item-variant / client-method changes on the
> plugin's surface — the `isPinned` field added in 0.146.0 is already removed again there, so don't
> chase it. Verified additionally by regenerating types from the installed 0.146.0 binary
> (`prebuild:codex`) + `tsc`, full `npm test` on Node 24, and a **real-engine smoke** (below).

> **2026-07-22 re-check (codex-cli 0.144.6 → 0.145.0, HEAD `d5998e7452` → `4a443994bd`, 58 commits):**
> No drift on the plugin's app-server v2 surface — **no plugin change needed.** Verified two ways:
> (a) **diff** — the commits touching the protocol paths are all internal (sandbox / proxy /
> plugin-list / rollout / HTTP client / response-item-ID assignment); the ones touching the
> `app-server-protocol` crate are purely **additive** (new `configRequirements/read` fields,
> `PluginListParams.forceRefetch`, `PathUri`/`FeedbackRequirements`) — `config/read` (what the plugin
> reads) untouched, zero diff lines hit a durable-checklist identifier. (b) **source-grounded** —
> every durable-checklist item was confirmed to still EXIST with its expected shape in the 0.145.0
> source: all 10 sent requests present in the v2 schema, `turn/start` params (`thread_id`/`input`/
> `model`/`effort`/`output_schema`) on `turn.rs`, Bedrock `usesCodexManagedCredentials` present
> (`common.rs`), `InitializeCapabilities` fields present, all 18 notifications + 9 item.type variants
> in the v2 schema, all 8 server-request decline names in `server_request_definitions!`.
> `build:codex` regenerated types from the installed 0.145.0 CLI and tsc passed. Scope: diff +
> source-grounded checklist verification (proportionate to a patch bump), not the full multi-agent
> 11-dimension pass. The last FULL audit remains 2026-07-21 @ `d5998e7452`.
>
> The result tables below still describe the deeper 2026-07-13 pass; their `file:line` anchors are
> from that commit unless a log row notes a newer one.

---

## Part 1 — Protocol sync

### What the plugin sends / reads (the durable checklist)

The plugin speaks Codex **app-server v2** over JSON-RPC (`scripts/lib/app-server.mjs`,
`scripts/lib/codex.mjs`). If Codex renames/removes any of these, it is breaking drift:

- **Requests sent:** `initialize`, `initialized` (notify), `thread/start`, `thread/resume`,
  `thread/unarchive` (`{ threadId }`, only after `thread/resume` refuses with "session <id> is
  archived. Run `codex unarchive …`" — that wording is matched, app-server `thread_processor.rs`),
  `thread/name/set`, `thread/list`, `turn/start`, `turn/interrupt`, `review/start`,
  `account/read`, `config/read`, `model/list`.
- **initialize capabilities:** `{ experimentalApi:false, requestAttestation:false,
  optOutNotificationMethods:[ item/agentMessage/delta, item/reasoning/summaryTextDelta,
  item/reasoning/summaryPartAdded, item/reasoning/textDelta ] }`.
- **turn/start params:** `{ threadId, input:[{type:"text",text,text_elements:[]}], model|null,
  effort|null, outputSchema|null }`. Note it carries **no** approval/sandbox override — that
  matters, see next item. (The **desktop** backend's turn is different: since 2.0.1 it asks the
  app for `approvalPolicy:"never"` + `permissions:":danger-full-access"`, the same fields the
  app's own "Full access" selector sends — `docs/codex-desktop-ipc-audit.md` B14. Still never a
  raw `sandboxPolicy`.)
- **thread/start settings:** `{ approvalPolicy:"never", sandbox: resolveSandboxMode() }`
  (`codex.mjs:89-90,102-103`; sandbox defaults to `danger-full-access` because target hosts
  cannot start Codex's bwrap sandbox). Since 0.147.0 (#37511) a **managed** workspace with
  `auto_review.required_on_models` **coerces** what we send at `thread/start` instead of
  rejecting it. **All anchors below re-read at `99660ab3c7` (2026-08-23, second pass) —
  `app-server/tests/suite/v2/model_auto_review.rs`; the managed requirement under test is
  `[auto_review] required_on_models = ["protected-model"]`, `:35`.** What the test *proves*,
  stated no wider:
  - `thread/start` with `model` = protected, `approval_policy = Never`, `approvals_reviewer =
    User`, `sandbox = DangerFullAccess` **succeeds**, and asserts the requested `never` is
    **preserved** while the reviewer becomes `auto_review` and the sandbox is downgraded:
    `assert!(matches!(started.sandbox, SandboxPolicy::WorkspaceWrite{..}))` (`:162-180`;
    `assert_protected_with_policy` `:109-119`).
  - **Correction to this doc's own earlier wording (2026-08-23, second pass):** the coerced
    policy is **not** always `on-request`. Every explicitly-requested policy survives, `Never`
    included (`APPROVAL_POLICIES` `:36-47`, loop `:132-146`); `on-request` is only what you get
    when no policy is sent at all (`UNSAFE = [(None, Some(User))]` `:48`, loop `:147-161`,
    `assert_protected` defaulting to `OnRequest` `:105-107`). The plugin sends `never`
    explicitly, so its coerced pair is `never` + `auto_review` + `workspace-write`. *(The dated
    2026-08-09 blockquote above says `on-request` and is left as written — its anchors are pinned
    to `646f7c0a91`, and this correction is about the claim, not that row's verdict.)*
  - **The hard `-32600` "you need to use auto review" is a property of the ROUTE, not of one
    field — corrected 2026-08-23 (third pass).** This doc previously said it fires *only* on an
    explicit `approvals_reviewer = User`. **That is false.** `:232-239` sends a thread-settings
    update carrying nothing but `sandbox_policy = Some(SandboxPolicy::DangerFullAccess)` on a
    protected-model thread and asserts the same rejection (`assert_error` pins the code at `:84`).
    The claim was disproven by bytes inside the very range the old wording cited (`:202-239`). The
    proven matrix, per route:
    - **`thread/start` — coerces everything; there is no reject case.** `approval_policy = Never`
      + `approvals_reviewer = User` + `sandbox = DangerFullAccess` in one call **succeeds**, with
      the sandbox downgraded to `WorkspaceWrite` (`:162-180`).
    - **`thread/settings/update` — rejects two *different* fields.** `approvals_reviewer = User`
      (`:210-220`, the `UNSAFE` loop) **and** a lone `sandbox_policy = DangerFullAccess`
      (`:232-239`). It **accepts and coerces** any explicitly-requested `approval_policy`
      (`:221-231`).
    - **`turn/start` override — rejects `approvals_reviewer = Some(User)`**, both on a thread
      already on the protected model (`:240-247`) and with `model` set in the same turn
      (`:250-258`). A turn carrying just `thread_id` + a protected `model` **succeeds** and
      coerces via a settings-updated notification (`:259-267`, and with an explicit thread policy
      `:269-286`).
    **The plugin's own conclusion survives the correction, on a narrower argument.** The reject
    lane belongs to the two *mutate-an-existing-thread* routes, and the plugin sends **neither**
    trigger field on either: its `turn/start` params are
    `{threadId, input, model|null, effort|null, outputSchema|null}` (see the params bullet above),
    and `grep -rn "settings/update\|sandboxPolicy\|thread/fork" skills/codex/scripts`
    (excluding the vendored `lib/shared/`) is **empty** — the plugin never sends a settings update
    at all. Keep it that way, and note the one **untested cell**: `TurnStartParams` *does* carry an
    optional `sandboxPolicy` (`app-server-protocol/schema/json/v2/TurnStartParams.json`, top-level
    `properties`; only `input` + `threadId` are required), and **no upstream test sends it on a
    protected model**. Given `:232-239`, that is the single field never to add to our `turn/start`.
    (2026-10-08: the desktop turn's `permissions:":danger-full-access"` resolves to the same
    `DangerFullAccess`, so on a managed protected-model workspace it is expected to fail loud with
    "you need to use auto review" — `core/src/session/step_settings.rs:316-337` at `72c959528e` —
    exactly as the user picking Full access in the app would. `CODEX_SANDBOX_MODE` drops it.)
    Auto-review disabled outright is a separate hard error (`:181-194`).
  - **`thread/resume` / `thread/fork` are on the coerce lane, PROVEN for the approval fields:**
    `thread_resume_and_fork_upgrade_legacy_protected_model_settings` (`:290-381`) sends both, with
    `approval_policy = Some(Never)` + `approvals_reviewer = Some(User)` (`:325-340`, `:355-369`)
    and again with no settings at all (`:341-354`, `:370-379`), and asserts
    `assert_protected_with_policy(… Never)` every time — never `assert_error`.
    `buildResumeParams` (`codex.mjs:97-105`) sends `approvalPolicy:"never"` and **no**
    `approvalsReviewer` at all.
  - **What the resume conclusion now rests on — restated 2026-08-23 (third pass).** It used to
    rest on "the reviewer field is the only one that ever triggers `-32600`"; the bullet above
    killed that premise, so the argument is rebuilt from what is actually proven:
    - **Discriminating evidence, PROVEN:** resume and fork **accept** `approvals_reviewer =
      Some(User)` (`:355-369`, `:325-340`) — the exact field `thread/settings/update` hard-rejects
      at `:210-220`. So `thread/resume` behaves like the settings-**establishment** lane
      (`thread/start`), not the settings-**mutation** lane that owns the reject case. That is the
      load-bearing argument now, and it is sharper than the premise it replaces: it distinguishes
      the two lanes instead of assuming there is only one trigger field.
    - **Still INFERENCE, and it matters more than it used to:** no resume test sends a `sandbox`
      field, while `buildResumeParams` sends `danger-full-access`. `:162-180` remains the *only*
      anchor for the `danger-full-access` → `workspace-write` downgrade and it is a `thread/start`
      anchor. Sandbox is no longer a field that is harmless everywhere — one lane coerces it
      (`:162-180`), another rejects it (`:232-239`) — so "resume coerces our sandbox" is an
      inference that resume follows the lane the bullet above places it on, not a proof.
    - **Residual failure mode if that inference is wrong:** on a managed workspace with a
      protected model, `thread/resume` would return `-32600` — a **rejected `client.request`**
      (`codex.mjs:1111`), i.e. a loud JSON-RPC request error, not a silent run with the wrong
      sandbox. Note it would *not* travel the `TurnError` path: `describeTurnError` only ever sees
      `result.turn?.error` / `result.error` (`codex.mjs:1255-1256`), so the surfaced wording would
      come from the request rejection, not from that formatter. Cheap proof either way is a resume
      test carrying a sandbox field; upstream has not written one.
- **Server→client requests it auto-declines** (`SERVER_REQUEST_REPLIES`):
  `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
  `item/permissions/requestApproval`, `item/tool/requestUserInput`,
  `mcpServer/elicitation/request`, `item/tool/call`, `account/chatgptAuthTokens/refresh`,
  `attestation/generate`, `currentTime/read`, + v1 `applyPatchApproval`/`execCommandApproval`.
- **Notifications handled** (`applyTurnNotification`): `thread/started`,
  `thread/name/updated`, `turn/started`, `item/started`, `item/completed`, `turn/completed`,
  `error`, `model/rerouted`, `guardianWarning`, `thread/tokenUsage/updated`,
  `turn/plan/updated`, `turn/diff/updated`, `account/rateLimits/updated`, `warning`,
  `configWarning`, `deprecationNotice`, `model/safetyBuffering/updated`,
  `windows/worldWritableWarning`, (added 1.3.0) `item/commandExecution/outputDelta`, and
  `hook/completed` and `item/mcpToolCall/progress` (21 in all; recounted 2026-10-21).
- **item.type variants rendered:** `agentMessage`, `reasoning`, `commandExecution`,
  `fileChange`, `mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `webSearch`,
  `enteredReviewMode`, `exitedReviewMode`.
  Since codex-cli 0.146.x (#36893), `commandExecution.command` and `commandActions` are
  **redacted display strings, not executable commands** — safe to log verbatim (that is the
  point), never safe to treat as replayable.
- **`TurnError` fields read** (`error` notification + terminal `turn.error`): `message`,
  `willRetry` (on the notification), and — added 1.4.1 — `codexErrorInfo`, `additionalDetails`.
  `codexErrorInfo` is a string tag OR a single-key object (`{ httpConnectionFailed: {…} }`); the
  plugin reads the tag either way. **Mapping (re-read at `b741e480e2`, 2026-10-03):** Codex derives the code from the error
  **variant, not the HTTP status**. An upstream 400 is `CodexErrorDetails::UnexpectedStatus`, which now
  maps to `{ httpConnectionFailed: { httpStatusCode } }` (`codex-rs/protocol/src/error.rs`
  `to_codex_protocol_error`), no longer `other`, and never `badRequest`. So nothing may gate on
  `badRequest` to recognise a model-gate 400. The plugin no longer gates on codes at all (the old
  `MODEL_GATE_CODES` fallback went with the 1.6.4 no-downgrade change); it only prints the tag.
  A misalignment block (`TurnError.misalignment`, added upstream 2026-08-26) carries a
  `detailedExplanation`, which `describeTurnError` appends; its `steer` is a next-turn instruction
  and stays out of the message.

### Results (11 dimensions, all adversarially verified)

| Dimension | Verdict | Note |
|---|---|---|
| initialize handshake | ✅ none | `InitializeCapabilities` (v1.rs:44-60) is all `#[serde(default)]`/Option, no `deny_unknown_fields`; the new `mcpServerOpenaiFormElicitation` is defaulted, so omitting it is correct. 4 opt-out delta names still exact (common.rs:1641,1668-1670). |
| `turn/completed` terminal error **#32280** | ✅ none | New `error` was added to the **v1** `TurnCompleteEvent` (protocol.rs:1955), which the plugin never reads. The plugin reads the **pre-existing** v2 `Turn.error.message` (thread_data.rs:240-273) via `resolveFinalMessage` — already forward-compatible. `#32263` startedAt likewise additive. |
| notification method names | ✅ none | All 18 handled names byte-identical upstream; none added/renamed/removed this week. Guardian/idle commits are core-only. |
| reasoning effort values | ✅ none | `ReasoningEffort` = None/Minimal/Low/Medium/High/XHigh/Max/**Ultra**/`Custom(String)` (openai_models.rs:40-52). Plugin's `max` is real; `Custom` catch-all means no effort string can 400. `ultra` deliberately not exposed (it triggers proactive multi-agent behavior, a poor fit for a single-agent task/review runner). |
| default model | ✅ none | Plugin default `gpt-5.6-sol` matches this week's promotion of Sol to default; `terra`/`luna` variants also valid. Live catalog, 2026-08-02 (see log row): `gpt-5.6-sol` is `isDefault:true`; **`gpt-5.6-luna` is `hidden:false`** (selectable, not an internal tier) and is the declared `upgrade` target of `gpt-5.4-mini`; per-model `supportedReasoningEfforts` = `low…max` **+ `ultra` on sol/terra only** (luna has no `ultra`; `gpt-5.5`/`5.4`/`5.4-mini`/`spark` stop at `xhigh`, i.e. `max` is out-of-catalog for them — harmless only because `ReasoningEffort` has a `Custom(String)` catch-all). Note `defaultReasoningEffort` is **`low` for sol** / `medium` for terra+luna, well below the plugin's `xhigh` default — the plugin always sends an explicit effort, so this never leaks through. |
| model/list + spawn backend | ✅ none | `model/list` req/resp shape matches; this week's spawn model-override / backend-restriction are internal to Codex multi-agent, touch no wire the plugin uses. |
| review / guardian flow | ✅ none | `review/start` params, `ReviewTarget`, `delivery`, `reviewThreadId`, `enteredReviewMode`/`exitedReviewMode` all match. |
| server→client declines | ✅ none | `SERVER_REQUEST_REPLIES` mirrors the current `server_request_definitions!` set; nothing would hit `-32601` or hang a turn. |
| thread start/resume/name/list params | ✅ none | No renamed/removed/newly-required field on the params the plugin sends. |
| **config/account/auth** | ⚠️ **should-upgrade** → **FIXED 1.3.0**, re-fixed **1.3.2** | `account/read` can return `Account::AmazonBedrock`. 1.3.0 added the branch (was falling through to a generic label with `authMethod:null`). In codex-cli 0.144.6 the field was renamed/retyped `credentialSource` (string enum) → `usesCodexManagedCredentials` (bool); 1.3.2 reads the bool with a legacy-string fallback so the label stops silently dropping. |
| item types + payloads | ✅ none | Every `item.type` tag + field the plugin reads still matches the Rust enum + serde renames; web-search→extension migration and item-ID-prefix change are wire-transparent (plugin treats `item.id` opaquely). |

**Bottom line:** No breaking drift. One trivial, cosmetic auth-label gap (now fixed).

---

## Part 2 — Health-check & long-run observability

Both of the operator's hard requirements were checked against the ~20-minute task shape:
(1) health checks never false-kill a working task and always finalize a dead one;
(2) live progress is observable throughout, including `--background` via `/codex:status` and
`/codex:logs`.

### Results (7 areas, all adversarially verified)

| Area | Verdict | Note |
|---|---|---|
| Watchdog false-kill safety | ✅ solid | HUNG-by-silence needs `quietMs>15min` **AND** broker unreachable; a healthy long command keeps the broker socket answerable, so it's never killed. `confirmRounds=2` + escalate-not-kill absorb blips. Dead turns still caught (DEAD / missedOwnDeadline / broker-dead). Unit-tested (liveness.test.mjs). |
| Idle broker reap vs. active task | ✅ solid | The reaper counts open sockets; a `--background` worker holds one persistent broker socket for the whole turn (`withAppServer`), so `count≥1` and the 5s idle timer never arms mid-turn. |
| Background progress durability | ✅ solid | Every non-delta notification is flushed **synchronously** to the per-job log (`appendFileSync`) and turn identity to `events.ndjson`; `/codex:logs` live-tails the full rich stream, `/codex:status` shows phase + activity. A background task is not a black box. |
| **Transport-watchdog hang** | ⚠️ **should-improve** → **FIXED 1.3.0** | On the default broker path, an app-server **crash** (broker survives) left the worker socket open+silent → turn hung to the 1h cap. Now the broker tears down client sockets on app-server death. |
| **Command-output heartbeat** | ⚠️ **should-improve** → **FIXED 1.3.0** | A single long command emitted no handled notification between start/complete, so logs/status went dark for minutes although `item/commandExecution/outputDelta` was arriving and being discarded. Now surfaced as a throttled heartbeat. |
| **Quiet-item liveness** | ⚠️ **should-improve** → **FIXED 1.8.0** | Checked against codex main `062439b2f8` (2026-10-06, installed codex-cli 0.160.1) — a targeted read, not a full re-check, so the Baseline row is unchanged. With reasoning deltas opted out, a `reasoning`, `contextCompaction` or `sleep` item (`app-server-protocol/src/protocol/v2/item.rs`, `ThreadItem`) left the log silent, and `status` flagged a working turn "may be stuck" after 2 min. `item/started` for each, and `item/completed` for compaction, now write one line. `hook/completed` (logged only when not `completed` or ≥10 s) and `item/mcpToolCall/progress` (`common.rs` `server_notification_definitions!`) were dropped and now surface too. Still dropped on purpose: `thread/status/changed`, `item/commandExecution/terminalInteraction`, `item/fileChange/patchUpdated`, the `item/autoApprovalReview/*` pair (unreachable at `approvalPolicy: "never"`). |
| **Transport-watchdog test coverage** | ⚠️ **should-improve** → **FIXED 1.3.0** | The mid-turn-disconnect finalizer had no regression test (every test stubbed `exitPromise` to never resolve). Now covered. |
| Stuck-running reconcile | ⚠️ **minor-gap** → **FIXED 1.3.0** | Reconcile was pure PID-liveness; a recycled PID (or a foreground job, which gets no watchdog) could stick "running". Now a persisted-deadline backstop finalizes past-deadline jobs regardless of PID liveness. |

**Bottom line:** The core machinery is solid. Four small improvements applied in 1.3.0; the
most important is the broker teardown on app-server death (a real default-path hang). An
independent Codex (GPT-5.6) review of the diff then caught two follow-on races that were
hardened in the same 1.3.0 (see Action items): the broker teardown misclassifying an
*intentional* shutdown's app-server close as a death, and a TOCTOU in the reconcile deadline
backstop that could false-finalize a job whose deadline had just been refreshed.

---

## Action items from the 2026-07-13 run

**Applied in `codex@1.3.0`** (432 codex + 109 shared tests green):

1. **Broker teardown on app-server death** — `app-server-broker.mjs`
   (`wireAppServerDeathTeardown` + a single shared `shutdown` promise that destroys sockets;
   the death handler no-ops when a shutdown is already in progress, so an *intentional*
   close is not misread as a death). Test: `tests/codex/app-server-broker.test.mjs`.
2. **Command-output heartbeat** — `codex.mjs` (`item/commandExecution/outputDelta`, throttled
   to ≤1/20s on a monotonic clock, real UTF-8 byte count only). Tests:
   `tests/codex/notification-surfacing.test.mjs`.
3. **Deadline backstop in `reconcileDeadPidJobs`** — `state.mjs`; the CAS guard re-checks the
   deadline on the *fresh* record (TOCTOU close). Tests: `tests/codex/state.test.mjs`
   (incl. the refreshed-deadline race guard).
4. **Transport-watchdog regression test** — `tests/codex/transport-watchdog.test.mjs`
   (disconnect→reject is the tight guard; post-final-answer asserts the success outcome).
5. **`amazonBedrock` auth-status branch** — `codex.mjs` `buildAppServerAuthStatus`. Test:
   `tests/codex/runtime.test.mjs` + fixture profile `bedrock-account`.

**Deliberately NOT changed (with rationale):**

- **`ultra` reasoning effort** — Codex's top tier exists, but it triggers proactive
  multi-agent behavior; exposing it in a single-agent headless task/review runner is a product
  choice, not drift. (Minor doc nit: `gpt-5-6-prompting/SKILL.md` calls `max` the "top tier";
  it's the plugin's top *recommended* tier. Left as-is.)
- **`item/mcpToolCall/progress` heartbeat** — same shape as the command-output heartbeat and a
  candidate if MCP-heavy long turns become common; deferred (command output is the dominant
  long-run case). <!-- ponytail: add if MCP tool calls dominate a long turn -->
- **Unrendered `item.type` variants** (noted 2026-07-31) — `describeStartedItem` /
  `describeCompletedItem` return null for `subAgentActivity`, `imageGeneration`, `contextCompaction`,
  `hookPrompt`, `sleep`, `imageView`, `plan`, `userMessage`, so those items produce no progress line
  and `/codex:status`'s phase goes quieter during them. NOT a black box — every non-delta
  notification is still flushed to the per-job log — and none of these are new (the enum is unchanged
  since the previous baseline). Worth a line each only if a real run shows a long stretch of silence;
  `subAgentActivity` is the likeliest, as Codex's multi-agent paths grow.
  <!-- ponytail: add a case per variant only when a real run goes quiet on one -->
- **Broker teardown end-to-end test** — the wiring seam has a unit test; a fake-engine e2e that
  kills the app-server mid-turn would be a stronger guard (see the `e2e-testing` skill) if this
  path ever regresses in practice.

---

## How the audits were run

Each audit was a multi-agent workflow: one agent per dimension/area read **both** repos and
produced a structured finding with `file:line` evidence; every non-trivial finding then went
to an independent adversarial verifier that tried to refute it against the cited source. Only
verified findings are recorded above. (Re-running: fan out the same dimensions/areas listed in
the two result tables.) After the fixes were applied, the full diff was handed to an
independent **Codex (GPT-5.6)** review as a third pass; it caught the two follow-on races noted
in the health bottom-line, which were fixed and re-tested. Recommended when re-running: repeat
that Codex diff-review before considering the pass done.

---

## Audit log

| Date | Codex HEAD | Plugin | Outcome |
|---|---|---|---|
| 2026-12-26 | `f8cc658d46` (main; 597 commits past `640a5d9e24`; installed codex-cli 0.180.0 on the Mac mini and the MacBook this pass was driven from, pin `origin/release/0.180.0-alpha.5-a27c0bb9` @ `cb203331e9`) | skill (unversioned) | **Pin moved 0.177 → 0.180, no breaking drift.** `build:codex` green against the 0.180.0 binary; dropped commits none; methods +1/−0 at the pin (`account/organizationMessages/dismiss`, never called), +2/−0 on main (adds the `model/list/changed` notification); companion names gone upstream: none. (1) Schema deletions are approval-callback description rewords and the `SkillDependencies`/`SkillInterface`/OTel definitions and `ThreadTurnsListResponse` reshapes; no shipped script names `turns/list`, `skills/list` or those types — **none**. (2) Changed params at the pin are all optional additions (`TurnStartParams` tool-output `kind`, `ConfigReadParams.excludeOrigins`, `ExperimentalFeatureListParams`); no new required field — **none**. (3) New terminal errors `GatewaySpendLimitExceeded` (wire tag `gatewaySpendLimitExceeded`) and `StrongSessionRequired` (tag `httpConnectionFailed` from an HTTP response, `other` from the stream): covered by background-jobs.md's "any other reason … report it as printed and stop" — **none**. (4) Catalog: default `gpt-6.3-astra` still listed. Forward look: additive only — heads-up, no action. Real engine: a promptless `exec --json fork` of a thread, then a companion `task --thread` on the copy, both succeeded on 0.180.0. **Not run:** the two full audits, `review`, background and cancel paths against the real engine. |
| 2026-12-12 | `640a5d9e24` (main; 1373 commits past `7457b7268f`; installed codex-cli 0.177.3 on the Mac mini, pin `origin/release/0.177-dace0eb0` @ `eb656c034f`) | skill (unversioned) | **Pin moved 0.169 → 0.177, no breaking drift; default model moved to `gpt-6.3-astra`.** The check script found no pin at first: since 0.176 upstream also cuts `release/<major.minor>-<sha>` branches, so `refMatchesRelease` now accepts that shape for a stable `x.y.z` only (a prerelease keeps its exact branch; a non-hex suffix such as `-prep` is refused), with a test. Three schema-identical candidates (`0.177-219674a3`, `-230069e8`, `-dace0eb0`), each read: (1) schema deletions are description rewords, the `RealtimeVoice` enum move and the experimental `currentTime/read` removal, never called — **none**. (2) Params the companion sends: `ThreadListParams` gains optional `includedThreadIds`, `ThreadStartParams` optional dynamic-tool `outputSchema`; `ApprovalsReviewer` now defaults to `auto_review` for eligible sessions, but the companion sends `approvalPolicy: "never"` (`codex.mjs` thread/start, resume), so no approval request reaches a reviewer — **none**. (3) New terminal `CodexErrorDetails` `APISpendLimitExceeded`, `LinuxSandboxExecutableNotProvided`, `UsageAccountingFailed` (pin), `GatewaySpendLimitExceeded` (main), wire tags `apiKeySpendLimitExceeded`/`organizationSpendLimitExceeded`/`projectSpendLimitExceeded`/`bioPolicy`: unlisted reasons are report-and-stop (`references/background-jobs.md`) — **none**. Methods +3 (`modelProvider/default/set`, `thread/sample/textDelta`, `thread/search/partial`), none called; companion names gone upstream: none. `build:codex` green against 0.177.3. **Model catalog** (`~/.codex/models_cache.json`, fetched 2026-12-12T09:06Z by 0.177.1, refetched by 0.177.3): `gpt-6.3-astra` priority 1 (#67276 `219674a394`), `gpt-6.2-sol` 2, `gpt-6.2-astra` relabelled previous generation. The user chose `gpt-6.3-astra` as the default after a **real-engine smoke on this account**: a `task` and a working-tree `review` with `--model gpt-6.3-astra` completed (rollouts `gpt-6.3-astra` at `xhigh`; the review found the two `refMatchesRelease` defects fixed above), then a `task` with no `--model`/`--effort` generated an image (archived rollout `gpt-6.3-astra` at `xhigh`). The catalog also advertises a `persistent` level on it; the companion's effort allow-list already refuses it. **Ops note:** after the brew upgrade the new `codex-code-mode-host` sat behind a macOS allow prompt; every tool call failed with `gRPC code-mode host timed out waiting for session opening response` (`code-mode/src/grpc_session/deadline.rs`, 60 s `TRANSPORT_TIMEOUT`) in both `~/.codex` and `~/.codex-sub` until the user allowed it. **Not run:** the two full audits; the bundled `real-engine-smoke.mjs`; ~1100 core-only commits triaged by title only; other hosts' installed versions. |
| 2026-11-17 | `7457b7268f` (main; 806 commits past `a09812981d`; installed codex-cli 0.169.0 on the Mac mini, the newest non-alpha release (0.171.0-alpha.12 exists, not installed); other hosts not checked; pin `origin/release/0.169.0-alpha.11-a65bdc08` @ `fa266e73c4`) | skill (unversioned) | **Pin moved 0.166 → 0.169, no breaking drift; default model moved to `gpt-6.2-sol`.** `build:codex` green against the 0.169.0 binary. At the pin (590 commits past `aa861107cb`, 143 on protocol paths; dropped commits none; methods +4/−0, none the companion calls; companion names gone upstream: none): (1) schema deletions are the audio `audio_url` → `url`/`fileId` reshapes in `TurnStartParams`/`ThreadResumeParams`/`TurnSteerParams` (the companion sends no audio) and the `CommandExecutionRequestApprovalParams` source enum (answered with a fixed decline); no new required field in any params the companion sends — **none**. (2) New terminal `CodexErrorDetails` `AccessProgramNotEnabled`, `ContentPolicyViolation`, `InferenceHookDenied` (wire tag `inferenceHookDenied`), `InvalidAudioInput`, `WorkspaceAccessDenied`: `isTerminalTurnError` keys on `willRetry` and `references/background-jobs.md` routes any unlisted reason to report-and-stop, as `modelNotFound` was — **none**. (3) #60700 (`83e3d63ba1`) finalizes aborted turns and answers a repeated `turn/interrupt` with `no active turn to interrupt`; that message already existed at `aa861107cb` (`turn_processor.rs:1445`) and `turn/interrupt` already replied on `TurnAborted`. The companion sends one interrupt and only logs a failure (`handleCancel`), so **none**. (4) `agentMessage` gains nullable `moderation` (#59842, #60172); `text`/`phase`/`delivery` unchanged, `recordItem` ignores it — **cosmetic** (a moderated answer is relayed without a note). (5) #60525 (`86a5522ded`) returns `model/list` in catalog display order; `setup` only tests membership and lists the first five visible ids as suggestions — **cosmetic**. (6) #60434 (`ac37f98c73`) resets turn summaries at turn start, so a stale pre-turn error no longer fails a good turn — **none** (helps `buildResultStatus`). Forward look (main, not shipped): #62066 (`58627e6fea`) ties a pending `turn/interrupt` reply to its target turn; the companion's 120 s request timeout still bounds it — **none**; #60904 makes `AgentMessageDisplay` a `show`/`hide`/`block` union without blanking `text` — **cosmetic, heads-up**; `currentTime/read` (experimental) removed, never called — **none**; new `CodexErrorDetails` on main: the pin's set (`InvalidAudioInput` predates `a09812981d`) plus `UsageAccountingFailed` (terminal) and `WebsocketMessageTooLarge` (`RetryPolicy::FallBackToHttp`, retried over HTTP); main moved the terminal list from `retry_delay`'s `=> None` arm into `retry_policy()`'s `=> RetryPolicy::Never` arms, which the check script misread as "retryable or unclassified" until this pass fixed `parseErrorVariants` — **none** (unlisted reasons are reported). **Model catalog** (`~/.codex/models_cache.json`, fetched 2026-11-17T19:33Z by 0.169.0, the GPT-6.2 launch day): `gpt-6.2-sol` and `gpt-6.2-astra` listed with the same effort range as `gpt-6.1-sol`; `gpt-6-astra` relabelled previous generation; at that first read `gpt-6.1-sol` was still priority 1. A refetch the same evening (`fetched_at` 2026-11-17T19:58Z) promoted `gpt-6.2-sol` to priority 1 and `gpt-6.2-astra` to 2, relabelling `gpt-6.1-sol` "Previous generation", which matches the move below. The user chose to move the default to `gpt-6.2-sol` and frontier to `gpt-6.2-astra` (`e3577e4`) after a **real-engine smoke on this account**: one `task` and one working-tree `review` with `--model gpt-6.2-sol`, both completed, and the rollout recorded `"model":"gpt-6.2-sol"`; after the change, a `task` with no `--model`/`--effort` generated an image (rollout `gpt-6.2-sol` at `xhigh`, `Images:` listed the saved PNG) and `setup --json` reported the default supported. **Not run:** the two full audits; the bundled `real-engine-smoke.mjs` (the hand-run task and review stood in); about 290 core-only commits per range triaged by title only; the desktop IPC path; other hosts' installed versions. |
| 2026-11-02 | `a09812981d` (main; 362 commits past `970111f6cb`; installed codex-cli **0.166.0** on this Mac (MacBook Pro); other hosts not checked; pin `origin/release/0.166.0-alpha.6-2cdbd7ec` @ `aa861107cb`) | skill (unversioned) | **Pin moved 0.164 → 0.166, no breaking drift; `build:codex` green against the 0.166.0 binary.** At the pin (332 commits past `fd591b6049`, 85 on protocol paths; no dropped commits; methods +0/−0; companion names gone upstream: none): (1) `ReviewDelivery` lost `detached` — #57667 (`26ad281fd1`) removed detached review; the companion already sends `delivery: "inline"` (`skills/codex/scripts/lib/codex.mjs` `review/start`) and still reads `reviewThreadId`, which now always echoes the supplied thread — **none** (stale comment updated). (2) `AbsolutePathBuf` definition / "When empty, defaults to …" deletions are `HooksListParams` (`cwds` re-described, new optional `threadId`) and network-permission description rewrites; the companion never calls `hooks/list` — **none**. (3) `*Params` changed at the pin read against Part 1: `TurnStartParams`/`TurnSteerParams` gain only optional `additionalContext[].name`; `ReviewStartParams` as (1) — no new required field — **none**. (4) `ThreadItem` gains flat optional `startedAtMs`/`completedAtMs` (#57420 etc., "payload stays flat on the wire") and image items `generationId` (#57552); readers ignore unknown keys — **none**. (5) New `CodexErrorDetails` / wire tags: `modelNotFound` (terminal) — `isTerminalTurnError` keys on `willRetry`, and `references/background-jobs.md` already says report-and-stop for any unlisted reason — **none**; `policyCapacityUnavailable` (#57452 `6a6e2fb1f0`, "Policy-restricted capacity is unavailable. Please try again later.", retried like an overload) — **should-upgrade (doc)**: the failure table's capacity row named only `[serverOverloaded]`, so it now names both tags. (6) #57840 (`7ce5fa7bdc`) rejects `thread/resume` and input when the configured provider no longer matches the thread's saved provider, with structured `ModelProviderError` data — surfaces as a request error the companion prints; report-and-stop is right — **none**. Forward look (main, not shipped): `ReviewStartParams` same as the pin; `InputAudioContentItem` becomes `audio_url` | `file_id` in `ThreadResumeParams`/`TurnStartParams`/`TurnSteerParams` (#58430; companion sends no audio) and `CommandExecutionRequestApprovalParams` reshapes its source enum (`command`/`writeStdin`; the companion answers approvals with a fixed decline and reads no params) — **none**; new notification `thread/section/changed` (#58380; unhandled notifications are ignored) and terminal `invalidAudioInput` — **none**. Model catalog: `~/.codex/models_cache.json` fetched by 0.166.0 lists the default `gpt-6.1-sol`. **Not run:** the two full audits and the real-engine smoke (nothing `breaking`, no failure path changed in a way the companion acts on); other hosts' installed versions. |
| 2026-10-25 | `970111f6cb` (main; 88 commits past `c2d5ea52e1`; installed codex-cli **0.164.0** on Mac mini, MacBook Pro and Ubuntu, the npm `latest`; npm `alpha` is `0.165.0-alpha.1`; pin `origin/release/0.164.0-alpha.11` @ `fd591b6049`) | skill (unversioned) | **Pin moved 0.163 → 0.164, no breaking drift; `build:codex` green against the 0.164.0 binary.** At the pin (330 commits past `30c1058df6`, 70 on protocol paths): the only schema deletions are `ThreadItem::ImageGeneration.result` leaving `required` — #54398 (`aabf13307a`) uploads generated images to the attachment store and sends `fileId` instead of inline `result` when the upload works, inline `result` as the fallback; `savedPath` is still filled from the local save (`v2/item.rs:1019`, `thread_history.rs:926`). `imageGenerationRecord` keys on `savedPath` and reads `result` only as short non-`data:` text behind a `typeof` check, so a missing `result` is `none`. `savedPath` does not depend on the upload: `ext/image-generation/src/tool.rs:249` saves locally before, and independently of, the attachment upload that picks `fileId` vs inline, so a `fileId` item carries the same `savedPath` an inline one did (`none`). #54420 adds `inputImages` (additive). The `app-server-protocol/src` deletions are `ManagedHooksRequirements` on `configRequirements/read` (#55965, never called) and `RolloutItem::Compacted` boxing (#55733, rollout internals): `none`. `feedback/save` (+1 method, unused). `GatewayLoginRequired` (terminal, no wire tag) and #55923's resume-settings restore were classified in the 2026-10-22 row and now ship: `none`. No `*Params.json` the companion sends changed. Forward look (main, not shipped): #56445 makes model-not-found a terminal `[modelNotFound]` wire tag instead of a retry — `codexErrorCode` passes any tag through and `references/background-jobs.md`'s "any other reason: report it" covers it (`none`; a heads-up that a mistyped `-m` will now fail fast). `HooksListParams.cwds` drops `AbsolutePathBuf` (unused) and the `src` deletions are `#[cfg(test)]` module moves (#56247): `none`; every other entry is additive. **Not run:** real-engine smoke, the two full audits, an image job against 0.164.0 (no image runs in this week's transcripts on any of the three machines). |
| 2026-10-22 | `c2d5ea52e1` (main; 42 commits past `a6839a4812`; installed codex-cli **0.163.0** on Mac and Ubuntu, still the npm `latest`; pin `origin/release/0.163.0-alpha.10.2` @ `30c1058df6`, unchanged — the installed binary's exported `schema/json` matches every `origin/release/0.163.0-alpha.10.x`/`11.x` branch byte for byte; npm `alpha` is `0.164.0-alpha.11`) | skill (unversioned) | **Forward look, no drift.** Nothing in range ships in an installed binary yet. `schema/json` is **additive only** (zero `^-` lines): `feedback/save` + `FeedbackSave{Params,Response}` (#55940), `ApplicationStorageRequirements` on `configRequirements/read` (#55965); the companion calls neither. `protocol/src/error.rs` gains `CodexErrorDetails::GatewayLoginRequired` in the terminal (`=> None`) arm of `retry_delay`, with no new wire `codexErrorInfo` tag, so it arrives as `other` + message; nothing keys on it. #55923 makes `thread/resume` restore the thread's persisted `service_tier` / `reasoning_summary` / `personality` unless the request overrides them; `buildResumeParams` sends none of the three, so a resumed job now inherits them, which is the intended behaviour. Everything else in range (`thread/sample`, MCP OAuth, SQLite `log_dir`, plugin pagination, managed-config source) is outside the companion's surface. **Not run:** `build:codex` (same 0.163.0 binary as the 2026-10-21 green run), real-engine smoke, the two full audits; Baseline block not moved. |
| 2026-10-21 | `a6839a4812` (main; installed codex-cli **0.163.0** = `origin/release/0.163.0-alpha.10.2` `30c1058df6`, matched byte for byte by the exported schema; no `rust-v0.163.0` tag locally) | skill (unversioned; the usage-driven optimization pass) | **Workflow pass: five dimension agents (wire schema, methods/notifications, error/status shapes, review/auth, model catalog), each non-cosmetic finding adversarially verified.** **No drift against the installed pin:** `schema/json` at the pin is byte-identical to the `cc7ba33601` baseline (the 68 commits between change only `#[test]` fns in `app-server-protocol/src` and add `protocol/src/error.rs` `ResponseIncomplete`). Every params schema the companion sends and every name it reads re-checked against the exported 0.163.0 schema. Cosmetic, recorded for the next pass: (1) **`ResponseIncomplete`** (#53451/#53670) is now terminal and maps to code `other` with message `Incomplete response returned, reason: <reason>` (`error.rs:86-92,119-120,421`), so a `max_output_tokens` stop fails the turn instead of retrying; nothing keys on it. (2) **Failure codes the skill now names** (`references/background-jobs.md`, "When the job failed"), anchored at the pin: `cyberPolicy` (fallback text "This request has been flagged for possible cybersecurity risk.", non-retryable, `error.rs:435,497`, `v2/shared.rs:158`), `serverOverloaded` ("Selected model is at capacity. Please try a different model."), `misalignmentPolicyViolation`; bio-policy, invalid-prompt and exhausted content-filter refusals all arrive as `other` and can only be matched by message. The disconnects the companion sees have no wire shape: they are its own strings (`app-server.mjs:349`, `codex.mjs:1133`). (3) **`-32001` collision:** upstream `OVERLOADED_ERROR_CODE = -32001` (`app-server/src/error_code.rs:7`, sent on a full transport queue, reachable over stdio) equals the companion's `BROKER_BUSY_RPC_CODE`; effect is benign (a needless direct retry), so tell them apart by message, never by code. Predates the baseline (`7053aa5457`). (4) The handled-notification checklist had undercounted: the companion also handles `hook/completed` and `item/mcpToolCall/progress` (21 + 4 opt-outs, as the 2026-10-11 second pass said); the checklist is corrected in this pass. (5) `ReasoningEffort` is a free non-empty string on the wire (unknown → `Custom`, `openai_models.rs:62-75,144-158`). **Forward look, not in 0.163.0:** `aabf13307a` (#54398) makes the `imageGeneration` item's `result` optional (`anyOf` `fileId` / `result`); `imageGenerationRecord` reads `result` only as a `typeof`-guarded fallback behind `savedPath`, so nothing breaks, but re-check once the installed CLI carries it. `MessagePhase::partial_answer`: no change in range, the 2026-10-11 decision stands. **Not run:** the two full audits (Baseline block not moved), a real-engine smoke of the failure paths. `build:codex` green against types regenerated from 0.163.0. |
| 2026-10-08 | `72c959528e` (main; installed codex-cli **0.161.0**, no `rust-v0.161.0` tag locally) | 2.0.0 → **2.0.1** | **Single-agent pass (Claude subagent, read-only).** 163 commits past `b741e480e2`; wire-schema diff +1106/−52, every deletion a reworded description, the `MessagePhase` enum growing, or `SkillsListResponse.path` changing string type. Every request, notification, server request (bar the known experimental `currentTime/read`) and item type the plugin uses re-asserted against the HEAD schema JSON; no new required field. Catalog re-read offline (`models_cache.json`, `client_version` 0.161.0). **Forward-looking, not in 0.161.0** (binary-string check: 0 hits): `MessagePhase::PartialAnswer` (#51241) — the plugin keeps only the last agentMessage, so a partial answer would drop from `result` once it ships; `subAgentActivity.model`/`reasoningEffort` (#51463); `rootTurnId`/`parentTurnId` (#51415). Plugin change this pass: the desktop turn's permissions (see the turn/start bullet). Not run: `npm test` / `build:codex` inside the audit, real-engine smoke. |
| 2026-10-11 (second pass) | `cc7ba33601` (main; installed codex-cli **0.162.1** = `origin/release/0.162-4fa4a329`, matched by exported schema) | 3.0.0 (skill, unbumped on the maintainer's call) | **Single-agent pass (Claude subagent, read-only) plus a real-engine smoke of 13 tasks.** No current drift: all 12 methods, sent params, 21+4 notifications, 13 item types and `TurnError` match 0.162.1; generated TS from 0.162.1 type-checks. One latent break fixed: `codex app-server --enable image_generation` exits 1 on any key the CLI does not know, so the spawn now passes `-c features.image_generation=true`, which only warns (`configWarning`). The desktop turn's `permissions` / `collaborationMode` are `#[experimental]` in `v2/turn.rs:245,285`, present in the app's bundled 0.162.0-alpha.17.2. Anchors that moved: `common.rs:1641,1668-1670` → `:1996,2026-2028`; `v2/notification.rs:56` → `:66`; `protocol/src/models.rs:415` → `:416`, `:952-953` → `:954-955`; the auto-review string is in `config/src/constraint.rs:19`. Companion anchors moved too (`codex.mjs` resolveSandboxMode `:79-91`, buildResumeParams `:112-123`); `MODEL_GATE_CODES` is gone. |
| 2026-10-11 | `cc7ba33601` (main; installed codex-cli **0.162.1**, no `rust-v0.162.1` tag locally) | 3.0.0 (skill; folded in) | **Single-agent pass, not the two workflows** (read-only; diffed from `b741e480e2`, 292 commits, 69 on `app-server`/`app-server-protocol`). **No breaking drift.** Wire-schema diff is **30 files, +2147/−55**; all 55 deleted lines are accounted for: 46 `MessagePhase` description rewords, 3 `"verse"` line shifts (`RealtimeVoice` grew), 6 `AbsolutePathBuf`→`LegacyAppPathString` on skill/plugin `path`. Every params schema the companion sends is byte-identical except additive `TurnStartParams` (`parentTurnId`/`rootTurnId`), `ThreadListParams` (`excludedThreadIds`) and `ThreadResumeParams` (embedded history items only); `ServerRequest.json` untouched. Checklist re-asserted at `cc7ba33601`: 11 requests, 19 notifications + 4 opt-out names, the server-request declines (`currentTime/read` absent from `ServerRequest.json` at both ends — experimental, pre-existing), `TurnError`, `TurnStatus`, `ReasoningEffort` (no new `codexErrorInfo` variant; `error.rs` gained only non-wire `agent_context`). `model_auto_review.rs` has an empty diff; the `step_settings.rs:316-337` reject body is unchanged. `build:codex` green against types regenerated from 0.162.1, which already carries `partial_answer` but not `readState`/`excludedThreadIds`/`retain`. **Not adopted, on purpose:** #51241 `MessagePhase::partial_answer`. The inferred-completion timer is safe (arms only on `final_answer`, matching upstream's `FinalAnswer \| None` terminal test), but the result still keeps only the last message, so an answer sent as partial → tools → final loses its first part. A join was tried and reverted after review: it broke `adversarial-review` (the structured-output path `JSON.parse`s the joined text) and dropped an untagged final message (upstream: providers set `phase` inconsistently, `protocol/src/models.rs:952-953`), and the desktop backend summarises separately. Revisit with a fix scoped to the plain-text task result. **Not adopted (low):** #51602 makes a repeated `thread/list` page-fill cursor a retryable `-32603` (our filtered resume-last lookup); #52721 tags the shutdown `-32600` with `data.reason:"serverShuttingDown"`. Experimental additions (`thread/readState/*`, `thread/items/read`, `readStates`, prediction forks) are invisible at `experimentalApi:false`. The Baseline block was **not** moved: the recipe's two audits were not re-run. |
| 2026-10-03 | `b741e480e2` (main; installed codex-cli **0.160.0**, no `rust-v0.160.0` tag locally) | 1.7.0 (unreleased, folded in) | **Single-agent pass, not the two workflows** (Codex in the desktop app, gpt-6-astra, read-only; diffed from `99660ab3c7`). Request shapes all still accepted; the dependency checklist holds. **One real bug, pre-existing at the baseline:** an `agentMessage` with `phase:"final_answer"` and `delivery:"async"` (`send_message_to_user_async`, `request_user_input_async`) is sent mid-turn, and the 250 ms inferred-completion timer ended the job on it; it now ignores `delivery:"async"` (`tests/codex/async-agent-message.test.mjs`, red before the fix). Adopted: `thread/resume` sends `excludeTurns: true` (full-history hydration is deprecated for paginated threads; only the id is read); review `delivery` pinned to `inline` (detached is deprecated and was never passed); `TurnError.misalignment.detailedExplanation` surfaced. Not adopted: `persistent` effort (maps to reasoning `disabled` upstream; no catalog model advertises it). The Baseline block above was **not** moved: the recipe's two audits were not re-run. |
| 2026-09-30 | installed CLI **0.159.2** (same catalog as the row below; no new source diff) | 1.6.3 → **1.6.4** | **Behavior change, not an 11-dimension audit.** The result tables above still describe the 2026-08-23 baseline. What changed in the plugin: model-unavailable turns no longer retry on `gpt-6-sol`; the luna ticket lane is gone; `codex app-server` is spawned with `--enable image_generation` and completed `imageGeneration` items (`savedPath`, `failure`) are recorded instead of dropped; slash commands are removed. `TurnStartParams.serviceTier` stays unread. Generated types were not checked in. |
| 2026-09-30 | installed CLI **0.159.2** (no Codex source checkout on this machine; catalog `~/.codex/models_cache.json` `fetched_at` 2026-09-30T11:25:06Z, `client_version` 0.159.2). Types regenerated with `codex app-server generate-ts` into a temp dir and diffed against the checked-in `.generated/app-server-types` (themselves from 2026-09-06). | 1.6.2 → **1.6.3** | **Catalog pass, not an 11-dimension audit.** The result tables above still describe the 2026-08-23 baseline (CLI 0.149.0). What was checked: the live model catalog, and a method-name diff of `ClientRequest` / `ServerNotification` plus `TurnStartParams` / `ThreadStartParams`. **Model routing was stale and is updated in 1.6.3:** priority-1 slug is `gpt-6.1-sol` ("latest workhorse"); `gpt-6-astra` is the frontier; `gpt-6-sol` is the previous workhorse; `gpt-6-luna` is the fast lane (efforts `low`…`max`, no `ultra`, `multi_agent_version` v2). `gpt-5.6-sol`/`terra`/`luna` remain, labeled older. No 6.x terra. **Plugin methods still exist** (`thread/start`, `thread/resume`, `turn/start`, `review/start`, `model/list`, `account/read`, `config/read`, `turn/interrupt`, `thread/list`, `thread/name/set`). `thread/rollback` is gone from the 0.159.2 client union; the plugin never called it. New and unread: `thread/attachment/*`, `account/gatewayOAuth/*`, optional `TurnStartParams.disabledPluginIds` and `serviceTier`. `personality` is deprecated on thread/turn start. Generated types were **not** checked in — `tsc` was not re-run against them. |
| 2026-08-23 (third pass) | `99660ab3c7` (main; unchanged) | 1.6.0 (**unchanged** — doc-only, and this time the word is accurate) | **A second independent Codex (gpt-5.6) review found the second pass's `-32600` scope claim FALSE, and the host re-verified it by reading the bytes.** The doc said the managed-auto-review rejection fires *only* on an explicit `approvals_reviewer = User`; `model_auto_review.rs:232-239` sends a **thread-settings update carrying only `sandbox_policy = Some(SandboxPolicy::DangerFullAccess)`** and asserts the same `-32600` (`assert_error`, code pinned `:84`) — bytes that sat *inside* the `:202-239` range the old wording cited. **Three fixes, all doc:** (1) the checklist bullet is rewritten **per route, not per field** — `thread/start` coerces everything incl. sandbox (`:162-180`); `thread/settings/update` rejects **two** fields, `approvals_reviewer = User` (`:210-220`) *and* a lone `sandbox_policy` (`:232-239`), while coercing any explicit `approval_policy` (`:221-231`); the `turn/start` override rejects `approvals_reviewer` (`:240-258`) but coerces a bare `thread_id` + protected `model` (`:259-267`, `:269-286`). The plugin's conclusion **survives on a narrower argument**: the reject lane belongs to the two mutate-an-existing-thread routes and the plugin sends neither trigger field on either — `grep -rn "settings/update\|sandboxPolicy\|thread/fork" plugins/codex/scripts` (minus vendored `lib/shared/`) is **empty**. New **untested cell** recorded: `TurnStartParams` does carry an optional `sandboxPolicy` (`schema/json/v2/TurnStartParams.json`, only `input` + `threadId` required) and no upstream test sends it on a protected model — so that is the one field never to add to our `turn/start`. (2) The **resume argument is rebuilt**, because it had leaned on the dead premise. Its load-bearing anchor is now *discriminating* rather than absolute: resume/fork **accept** `approvals_reviewer = Some(User)` (`:325-340`, `:355-369`) — the exact field the settings-update lane hard-rejects — which places resume on the establishment lane with `thread/start`. The sandbox half stays **inference** and now matters more, since sandbox is a proven reject trigger on one lane and a proven coerce target on another; residual failure mode if wrong is a **loud** `-32600` on a managed-workspace resume, not a silent wrong-sandbox run. (3) The second-pass row is **annotated, not rewritten**, in three places — including its own “doc-only … touched no plugin code”, which is true of the protocol-audit subpass but not of the commit that carried it (`4b982c9` also changed `codex-companion.mjs`, `lib/codex.mjs`, `lib/job-control.mjs`, `lib/render.mjs`; confirmed with `git show --stat`). **Re-proven this pass** (opened at `99660ab3c7`): `app-server/tests/suite/v2/model_auto_review.rs` **read end-to-end, all 400 lines** — every anchor in the checklist plus the previously-unread `:232-239`; `v2/TurnStartParams.json`'s property list; `buildResumeParams` / `buildThreadParams` / `resolveSandboxMode` (`codex.mjs:70-105`); the plugin's absence of any settings-update or `sandboxPolicy` send; and `git show --stat` on `4b982c9` / `8a94501`. **Carried forward, NOT re-run:** the first pass's whole wire-schema sweep, the notification / item-variant / server-request checklist assertions, `build:codex`, and the live-engine smoke. **Lesson for the next pass:** the second pass cited a line *range* and reasoned only from the part it had read — an anchor is not verified until the whole range is opened. |
| 2026-08-23 (second pass) | `99660ab3c7` (main; unchanged) | 1.5.0 → **1.6.0** | **Doc-only correction pass — no new upstream diff was run.** *(Annotation, 2026-08-23 third pass: “doc-only” is true of the **protocol-audit subpass only** — the commit this row describes, `4b982c9`, also carried the codex runtime fixes it lists elsewhere: `scripts/codex-companion.mjs`, `scripts/lib/codex.mjs`, `scripts/lib/job-control.mjs`, `scripts/lib/render.mjs` + 4 test files. Verdict unchanged; the scope word was too wide.)* An independent Codex (gpt-5.6) review of the first pass's commits found this doc's managed-auto-review anchor **overstating what its test proves**, and the host re-verified it by reading the bytes. Two fixes: (1) **Baseline** said `codex@1.5.0`; the repo is `1.6.0` (`npm run check-version`) since the failed-turn fix landed. (2) The durable checklist's `thread/start` / `thread/resume` bullet is rewritten to separate proof from inference, all anchors re-read at `99660ab3c7`: the resume/fork test (`model_auto_review.rs:290-381`) sends `approvals_reviewer = Some(User)` and **no `sandbox` field**, while the plugin sends the reviewer *not at all* and `danger-full-access` — so "the same unsafe pair the plugin sends" was wrong in both directions. The coerce-lane conclusion **survives** (and is stronger than before: `-32600` fires only on an explicit `approvals_reviewer`, `:202-239` / `:240-258`, and a bare `turn/start` with a protected `model` coerces fine at `:259-267` — exactly the plugin's shape), but the **sandbox** half of it is now labelled inference, since `:162-180` is a `thread/start` anchor. *(Annotation, 2026-08-23 third pass: “`-32600` fires only on an explicit `approvals_reviewer`” is **FALSE** — `:232-239`, inside the range this row itself cites, rejects a settings update carrying only `sandbox_policy = DangerFullAccess`. The row's conclusion about the plugin's own `turn/start` shape still holds; see the third-pass row below and the rewritten checklist bullet for the per-route matrix that replaces the per-field claim.)* Same pass also corrected a claim this doc had carried since 2026-08-09: the coerced approval policy is **not** always `on-request` — an explicitly-requested policy survives (`:36-47`, `:132-146`), and the plugin sends `never` explicitly, so its coerced triple is `never` + `auto_review` + `workspace-write`. **Re-proven this pass:** every `model_auto_review.rs` anchor in the checklist, plus `buildResumeParams` (`codex.mjs:97-105`) and `resolveSandboxMode` (`:70-82`). **Carried forward, not re-run:** the whole 2026-08-23 first-pass wire-schema sweep and `build:codex` — this pass touched no plugin code. *(Annotation, 2026-08-23 third pass: that last clause is wrong as written and right as meant — the **protocol-audit subpass** touched no plugin code, but its commit `4b982c9` did; `build:codex` was genuinely not re-run either way, so the carried-forward list stands.)* |
| 2026-08-23 | `99660ab3c7` (main; installed CLI 0.149.0) | 1.5.0 (**unchanged**) | **No drift — record-only.** 639 commits past `646f7c0a91`. Wire-schema diff (`git -C <codex> diff --stat 646f7c0a91 99660ab3c7 -- codex-rs/app-server-protocol/schema/json`) is **54 files, +5560/−195** — the biggest since this log started, yet **only 6 files carry any deletion at all**: `ClientRequest.json` (3), the two aggregate schemas (92, 63), `v2/HooksListResponse.json` (33), `v2/RawResponseItemCompletedNotification.json` (2), `v2/ThreadResumeParams.json` (2). Swap `--stat` for `--numstat … \| awk '$2>0'` to get that list in one command; then read only those files' `^-` lines. All 3 `ClientRequest.json` deletions are **loosening, not breaking**: `FunctionCallOutputResponseItem.call_id` `string`→`[string,null]` and dropped from `required`, and `account/usage/read` params `null`→nullable object. `ServerNotification.json` is **+333/−0** — the whole notification surface untouched — and every params schema the plugin sends is **byte-identical** (`ThreadStartParams`, `TurnStartParams`, `ReviewStartParams`, `ThreadListParams`, `ModelListParams`, `GetAccountParams`, `ConfigReadParams`); `ThreadResumeParams`' top-level fields are untouched too, its 2 deletions being the same embedded `FunctionCallOutputResponseItem` loosening. Checklist re-asserted: 12 request methods, 19 handled notifications + the 4 opt-out delta names, the 9 server-request declines, the 10 item variants (`v2/item.rs` is **+9/−0**), `TurnError{message,codexErrorInfo,additionalDetails}`, `will_retry` (`v2/notification.rs:56`), and the `TurnStatus` wire values. `build:codex` green against types regenerated from the installed 0.149.0 binary. **Additive-only upstream news, none of it a plugin change:** `CodexErrorDetails::MisalignmentPolicyViolation` (`protocol/src/error.rs:136`) is a **new `codexErrorInfo` tag** and is **non-retryable** (`:389`) — it is not in `MODEL_GATE_CODES` (`codex.mjs:1242`) and the plugin reads tags opaquely, so it surfaces in `errorMessage` without wrongly arming the model fallback; `KnownPlan::EduPlus`/`EduPro` (`protocol/src/account.rs:38,41`) with Bedrock's `uses_codex_managed_credentials` still at `v2/account.rs:42`; `ReasoningEffort` unchanged (None/Minimal/Low/Medium/High/XHigh/Max/Ultra/`Custom(String)`), so 1.5.0's `max` and the `Custom` catch-all both still hold. **One open question closed, recorded not coded:** upstream now proves `thread/resume` and `thread/fork` are on the auto-review **coerce** lane, not the `-32600` reject lane (`model_auto_review.rs:291-378`), so `buildResumeParams` is as safe as `thread/start`; the durable checklist carries the re-pinned anchors. |
| 2026-08-09 | `646f7c0a91` (main; installed CLI 0.147.0) | 1.5.0 (**unchanged**) | **No drift — record-only.** 80 commits past `57f42a8113`, 20 on protocol paths. Cheapest pass yet: wire-schema diff is **+411/−0 (zero deletions)** and the diffstat for `ServerNotification.json` / `ClientRequest.json` / `ServerRequest.json` / `v2/item.rs` / `core/src/protocol` is **empty** — the plugin's whole dependency surface is byte-untouched, so no checklist re-assertion was needed. The two `app-server-protocol/src` deletions are non-wire (a broker lane label on the never-called `externalAgentConfig/detect`; `#[derive(Default)]` on `HookExecutionMode`). `build:codex` green against types regenerated from the installed 0.147.0 binary; `npm test` exit 0 twice on Node 24.16. **One behaviour learned, recorded not coded:** #37511's managed `auto_review.required_on_models` **silently coerces** the plugin's `thread/start` pair (`approvalPolicy:"never"` + `danger-full-access`) to `on-request` + `auto_review` + **`workspace-write`** — the tested case at `model_auto_review.rs:119-136`. The plugin picks full-access precisely because its hosts can't run bwrap and never reads `thread/started.sandbox`, so on managed-workspace + protected-model + bwrap-incapable hosts a job fails opaquely; too narrow an intersection to carry code for. The hard `-32600` "you need to use auto review" path is unreachable from the plugin (settings-update / turn-override only; `turn/start` carries no approval or sandbox fields — the durable checklist now says so). **Catalog re-checked offline:** luna still `visibility:"list"`, `low…max`, no `ultra` → **ticket lane holds**; and #37433's new `multi_agent_version` (`v2` on sol/terra, `v1` on luna) independently corroborates why `gpt-5-6-prompting` refuses to pass `ultra`. |
| 2026-08-07 | `57f42a8113` (main; installed CLI 0.146.1) | 1.5.0 (**unchanged**) | **No drift — record-only.** 159 commits past `2b5bdcf675`, 61 on protocol paths. Wire-schema diff +249/−4 with the only deletions being one reworded `description`; full durable checklist re-asserted green from the checked-in schema JSON; `build:codex` (types regenerated from the 0.146.1 binary) + full `npm test` green on Node 24. Additions are all unread: `InitializeParams.extensions`, `ModelListResponse.modelSpecialty`, `transparentBackground`, `onboardingEntrypoint`. **Two things learned, both recorded above rather than coded:** (1) #36893 makes `commandExecution.command`/`commandActions` **redacted display values** — a free secret-leak win for job logs, and a standing "never replay a logged command" rule; (2) the model catalog can be checked **offline** from `~/.codex/models_cache.json` (raw upstream catalog + `fetched_at`/`client_version`), which is how 1.5.0's luna-@-`max` ticket lane was re-confirmed (`visibility:"list"`, levels `low…max`, no `ultra`) without a live `model/list`. Recipe folded into "How to keep this current" step 1c. |
| 2026-08-02 | installed CLI 0.146.0 (live account, no source diff) | 1.4.1 (**unchanged** — guidance-only edit) | **Live model-catalog check, prompted by OpenAI's 2026-07-30 price cut** (Luna −80% → $0.20/$1.20, Terra −20% → $2/$12, Sol unchanged; `Fast mode` replaces Priority Processing). Verdict: **no protocol drift, one guidance gap closed.** Evidence = a real `model/list {includeHidden:true}` against this machine's ChatGPT account: 8 models, `gpt-5.6-luna` **`hidden:false`** with `supportedReasoningEfforts` `low…max` (no `ultra`), `defaultReasoningEffort:"medium"`, text+image, and `gpt-5.4-mini.upgrade === "gpt-5.6-luna"` — so Luna is the supported small-model lane, not an internal tier. The `gpt-5-6-prompting` skill had it written off as "rarely the right fit" and carried Terra's **pre-cut** price; both fixed, plus the rule that **Luna is only worth delegating to at `--effort max`** (≈27 → ≈51 on the Artificial Analysis index off→max) and its two real weak spots (MRCR v2 512K–1M ≈41% vs Sol ≈74%; OSWorld 2.0 ≈46%). `codex-rescue.md` gained a "Luna lane" so a small fully-specified task can reach Codex at all (its charter previously excluded simple asks). **Verified live on 0.146.0:** read-only Q&A turn `--model gpt-5.6-luna --effort max` → correct answers with correct `file:line`, 23s; write turn in a scratch git repo → correct `slugify` hardening + a passing `node:test` file, 1m49s, `touchedFiles` exactly the two requested. **Re-run recipe:** `model/list` goes through the shared broker via `listSupportedModels`, which returns `{checked:false, detail:"Shared Codex broker is busy."}` whenever any turn holds the broker — probe with `CodexAppServerClient.connect(cwd, {disableBroker:true})` + `client.request("model/list", {includeHidden:true})` instead. **Fixture realigned to this evidence:** `fake-codex-fixture.mjs` had `gpt-5.6-luna` as `hidden:true` (wrong) and no hidden entry at all in the `model-unsupported` branch, so setup's `!hidden` suggestion filter was never exercised; it now carries the real hidden entry (`codex-auto-review`) and `runtime.test.mjs` asserts it is never suggested — proven non-vacuous (dropping the filter reddens exactly that assertion). |
| 2026-08-02 | `2b5bdcf675` (main, 0.147-alpha era; installed CLI still 0.146.0) | 1.4.1 (**unchanged**) | **No drift — record-only.** 352 commits past `e363b08c91` (13 on protocol paths past the last forward-look). Zero method / notification / item-variant removals; all additions are surfaces the plugin never calls (`threadSection/*`, plugin search, external-agent-config import) or additive fields (`readOnlyHint`, `encrypted_function_args`, `isBlocking`). Only read-path type change is `AbsolutePathBuf` → `LegacyAppPathString` on `CommandAction.read.path` — both plain strings. Decline-reply shapes re-verified against the structs (#36365 / #36410 touched those paths but not the response types). Launch path + model catalog + `ReasoningEffort` unchanged. Details + the cheap re-run recipe in the Baseline block. |
| 2026-07-31 | `e363b08c91` (`rust-v0.146.0`, codex-cli 0.146.0) | 1.4.0 → **1.4.1** | **No protocol drift** (details in the Baseline block: wire-schema diff of `app-server-protocol/schema/json/`, 154 commits / 59 on protocol paths, only additive changes + one deletion outside the read set; forward-checked to main `4642370542` too). **Two fixes applied, both long-standing gaps rather than adaptations.** (1) **Structured error fields were never read.** `TurnError.codexErrorInfo` + `additionalDetails` existed since before the previous baseline and the plugin used neither — every failure decision and surfaced reason came from regex-matching English. 1.4.1 tags the code and keeps the details in `errorMessage` (via `describeTurnError`, so it flows to `/codex:status`, `/codex:wait`, the persisted record, and `--json` alike), gates `isModelUnavailableFailure` on the codes a gate can arrive under, and prefers a structured `unauthorized` over the auth regex in `isTerminalTurnError` (`willRetry` still outranks it). **The live smoke earned its keep here:** the first attempt allow-listed `badRequest`, which a real rejected turn disproved — the code came back `other`, because the mapping is by error variant (`UnexpectedStatus` → `_ => Other`), so that version would have silently disabled the 1.4.0 model fallback. `fake-codex-fixture.mjs` now emits `codexErrorInfo: "other"` so the hermetic e2e reproduces the real shape and fails on exactly that mistake. (2) **A job in the wrong state was reported as missing** — `/codex:cancel <just-finished-id>` said `No job found`; `matchJobReference` could not distinguish "predicate excluded it" from "unknown id", which also left `resolveResultJob`'s "still running" message dead for an explicit reference. Both now say what is true. **Verified:** 469 codex + full chain green on Node 24, `build:codex` against types regenerated from the 0.146.0 binary, and a real-engine smoke on live 0.146.0 (launch → `wait --timeout-ms 0` 79ms → completed exit 0 → cancel → `wait` exit 2; plus the real rejected turn and the two new cancel messages). Scope: wire-schema diff + source-grounded checklist + live smoke (proportionate to a patch bump), not the full multi-agent 11-dimension pass. |
| 2026-07-22 | `4a443994bd` (codex-cli 0.145.0) | 1.4.0 (**unchanged by this audit**) | **No drift — record-only.** codex-cli 0.144.6 → 0.145.0 (58 commits past `d5998e7452`). **Diff:** commits touching the protocol paths are all internal (sandbox / proxy / plugin-list / rollout / HTTP client factory / response-item-ID assignment `#34645` — plugin treats `item.id` opaque); the 3 touching `app-server-protocol` are all **additive**: new `configRequirements/read` fields (`sqlite_home`/`log_dir`/`model_catalog_json`/`feedback`/… on `ConfigRequirements`; `v2/config.rs`) + a `ConfigRequirementReadonly` write-error variant, `PluginListParams.forceRefetch`, new `PathUri`/`FeedbackRequirements`. **`config/read` (`ConfigReadResponse`) — what the plugin reads — untouched;** the new `configRequirements/read` endpoint is not called by the plugin. Zero diff lines hit a durable-checklist identifier. **Source-grounded:** confirmed every checklist item still exists with its expected shape in the 0.145.0 source — 10/10 sent requests in the v2 schema, `turn/start` params incl. `output_schema` on `turn.rs`, Bedrock `usesCodexManagedCredentials` (`common.rs`), `InitializeCapabilities` (`experimental_api`/`request_attestation`/`optOutNotificationMethods`), all 18 notifications + 9 item.type variants, all 8 server-request decline names (`server_request_definitions!`). `build:codex` regenerated types from the installed 0.145.0 CLI; `tsc` passed. Scope: diff + source-grounded checklist verification (proportionate to a patch bump), not the full multi-agent 11-dimension pass. (Plugin 1.4.0 = the unrelated model-auto-fallback feature, not driven by this sync.) |
| 2026-07-13 | `2b0b37abb7` | 1.2.0 → **1.3.0** | No breaking protocol drift. 4 health/observability improvements + 1 auth-label fix applied, then 2 follow-on races (broker intentional-close, reconcile deadline TOCTOU) + 2 nits (monotonic clock, UTF-8 byte count) hardened after an independent Codex (GPT-5.6) diff review. 432 codex + 109 shared green. |
| 2026-07-21 | `d5998e7452` (codex-cli 0.144.6) | 1.3.1 → **1.3.2** | **No breaking drift.** Re-ran all 11 dimensions (adversarially verified) + a coverage critic against 153 commits since `800715d201` (73 protocol-surface). 8 dimensions `none`; 3 non-none, all non-breaking. **Two source-grounded fixes applied in 1.3.2:** (1) **Bedrock auth label** — `account/read`'s `Account::AmazonBedrock` field was renamed/retyped `credentialSource` (string enum `awsManaged`/`codexManaged`) → `usesCodexManagedCredentials` (bool) and the `AmazonBedrockCredentialSource` enum deleted (`protocol/src/account.rs`, `app-server-protocol/src/protocol/v2/account.rs`); the plugin read `account.credentialSource` so the label silently dropped. `buildAppServerAuthStatus` (`codex.mjs`) now reads the bool, mapping true→`codexManaged`/false→`awsManaged`, with a legacy-string fallback for older CLIs. (2) **v1 decline shape** — `ReviewDecision::Denied` became a struct variant `{denied:{rejection}}` (`protocol/src/protocol.rs:4106`, snake_case externally tagged); the dead-path v1 `applyPatchApproval`/`execCommandApproval` replies in `app-server.mjs` were corrected from `{decision:"denied"}` to `{decision:{denied:{rejection}}}` (v2 turn/start flow uses `{decision:"decline"}`, unchanged — never triggered). Coverage critic: all_covered, only new methods are the Apps API (`app/read`/`app/installed`, plugin never calls); no request struct the plugin populates carries `deny_unknown_fields`. **Verified live:** real-engine e2e smoke vs codex-cli 0.144.6 (launch→cancel→wait, 0 violations) + `build:codex` typecheck vs types generated from the installed CLI + full `npm test` green. |
| 2026-07-16 | `800715d201` (rust-v0.144.5) | 1.3.1 (**unchanged**) | **No breaking drift — record-only, no plugin change.** Re-audited all 5 dependency dimensions (requests sent · notifications · item types · account/auth · initialize+server-requests) against 112 commits since `2b0b37abb7`, each finding adversarially refuted against current Rust. Every change touching the plugin's read surface is additive/cosmetic and ignored: `emittedAtMs` (notification timestamp — additive **top-level sibling** of `method`/`params`, not an envelope wrapper; `common.rs:1731-1742`), `cacheWriteInputTokens` (`thread/tokenUsage/updated`; `v2/thread.rs:1458`), `spendControlReached` (`account/rateLimits/updated`; `v2/account.rs:536`), pagination `next_cursor` (responses only — **`thread/list` still does NOT require cursor/limit**, both `Option`, no `deny_unknown_fields`). The two removed fields (`mcpToolCall.appContext.templateId`, `ThreadItemsListResponse.data`) are outside the plugin's read set. `server_request_definitions!` + `InitializeCapabilities` byte-identical since baseline. Launch path (bare `codex app-server` → stdio; `cli/src/main.rs:516`) and hard default model `gpt-5.6-sol` (`codex-companion.mjs:96`) both still valid. |
