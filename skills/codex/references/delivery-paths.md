# Delivery paths — how to hand work to Codex

For model selection, see [prompting.md](prompting.md). Use this page to choose
how the work gets to Codex.

The cost that matters is the one paid on the Claude side. Codex's own token spend is roughly
the same whichever path you pick — the work is identical once it reaches the engine.

## The three paths

| Path | Claude-side cost | Use it when |
| --- | --- | --- |
| companion `task` or `review` from the main thread | ~400 tok (command + result) | The usual path. The host runs the companion itself. |
| `task --resume-last` | same, plus nothing | A follow-up on the same Codex thread. Codex remembers; the host restates nothing. |
| `/subtask` (conversation fork) | inherits the whole conversation | The task genuinely depends on the conversation ("fix the bug we just diagnosed"). Restating the design would cost more than inheriting it. |

**The host runs the companion.** There is no `/codex:*` slash command and no Codex subagent. A batch of independent checks is N companion calls from the main thread.

**A check does not need the conversation.** If the request is already spelled out, the top two rows are the answer. Reach for the fork on a *continuation*, when restating the design would cost more than inheriting the thread.

## `--resume-last`

Related follow-ups belong on one thread. Unrelated work gets a fresh thread: a long chain grows the context the next turn has to recall.

## A conversation the user names

The id in `codex://threads/<id>`, or a session id from the desktop app or a terminal, is a thread
id. Continue a **copy** of it. `task --thread` on the original saves the companion's full access
and no-approval settings into the user's own conversation, and fails anyway while the desktop app
has it open (`already has an active writer`). Use the original only when the user asks for the
reply to land there; tell them about the permission change first.

1. Find its Codex home: `find ~/.codex* -name "rollout-*<id>*.jsonl*"` (older ones are compressed to
   `.jsonl.zst`). It can differ from the one your `codex` uses, since the `codex` on `PATH` may be a
   wrapper that sends agents to a home of their own; `which -a codex` also lists the real binary.
2. Copy it, from the checkout it is about. With no prompt this runs no model turn; it prints the
   copy's `thread_id`. `--disable goals` keeps the copy from resuming a goal the original was
   working on; leave it out only when the user wants that goal continued.
   ```bash
   env -u CODEX_SQLITE_HOME CODEX_HOME=<home> <real codex> exec --disable goals --json fork <id> < /dev/null
   ```
   The unset variables would otherwise tie the run to the profile your shell was set up for.
3. Talk to the copy through the companion, every round, with the same environment:
   ```bash
   env -u CODEX_SQLITE_HOME -u CODEX_COMPANION_APP_SERVER_ENDPOINT CODEX_HOME=<home> \
     PATH="<real codex's directory>:$PATH" CODEX_COMPANION_DATA=<its own dir> CODEX_SANDBOX_MODE=read-only \
     node "<skill-dir>/scripts/codex-companion.mjs" task --thread <copy id> --prompt-file <file>
   ```
   Always send a prompt: without one the companion tells Codex to carry on with the old task. Drop
   `CODEX_SANDBOX_MODE` only when the user wants files changed. The original may still be running and
   editing the same checkout, so first make sure it has stopped. Keep one sandbox per copy: a
   thread still loaded from the last round ignores a changed one, so to go from editing to a
   read-only review, or back, copy the copy (step 2 with its id) and continue in that.

The user's app shows only the original: say that the discussion is in a copy, and relay the answers.

## Separate local Codex profiles

The companion resolves `codex` on `PATH` for setup probes and for app-server.
Configure the intended profile before calling the companion so detached workers
inherit it too. For local SQLite and session separation, set the profile's
`CODEX_HOME` and `CODEX_SQLITE_HOME` in the host environment. When splitting two
companion profiles in the same checkout, also give each a separate
`CODEX_COMPANION_DATA`. The per-checkout broker record lives in that directory and
can otherwise reuse the other profile's app-server.

For example, start a shell for the delegated profile with these settings before
running `setup` or launching a job.

```bash
export CODEX_HOME="/path/to/delegated-codex-home"
export CODEX_SQLITE_HOME="$CODEX_HOME"
export CODEX_COMPANION_DATA="/path/to/delegated-companion-data"
unset CODEX_COMPANION_APP_SERVER_ENDPOINT
```

Keep a launch's profile and data directory for `wait`, `result`, and resume.
If a host injects `CODEX_COMPANION_APP_SERVER_ENDPOINT`, start the other profile
without that endpoint unless it belongs to the intended profile. A launcher
that symlinks auth or config files shares those settings across profiles.

## Four different things are called "fork"

Version-dependent and easy to mix up. Checked against Claude Code 2.1.223:

| Name | Inherits the conversation? | Result returns to this conversation? |
| --- | --- | --- |
| `/subtask` | yes | yes |
| `/fork` | yes | **no** — it becomes a separate background session |
| `context: fork` (skill frontmatter) | **no** — "It won't have access to your conversation history" | yes |
| `Agent(subagent_type: "fork")` | **yes** — "inherits your context" | yes |

The last two rows are the
pair that actually gets confused: near-identical spelling, opposite answer in column one.

**Do not put `context: fork` on the skill.** A forked general-purpose subagent has no `Agent` tool,
so a delegation inside it loops back into the skill. Call the companion directly.
