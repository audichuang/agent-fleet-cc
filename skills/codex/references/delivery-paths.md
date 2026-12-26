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
id. Try `task --thread <id>` first. Two errors have a way forward, and neither has sent anything
to the conversation:

| Error | Cause | Then |
| --- | --- | --- |
| `no rollout found for thread id` | It is stored under another Codex home. The `codex` on `PATH` can be a wrapper that sends agents to a separate one. | Find the home: `find ~/.codex* -name "rollout-*<id>*.jsonl"`. Rerun with `CODEX_HOME` set to it, the real binary's directory first on `PATH` (`which -a codex` lists both), and a `CODEX_COMPANION_DATA` of its own (next section). |
| `already has an active writer` | The user's desktop app or a terminal has it open, and a thread takes one writer. | Copy it, below. Do not ask the user to quit the app, and do not wait for it. |

The copy starts with the whole history and leaves the original alone. The companion has no verb
for it, so this first turn is a raw call, run from the checkout the conversation is about:

```bash
CODEX_HOME=<home> <real codex> exec -s read-only -o <answer-file> fork <id> - < <prompt-file> > <log> 2>&1; echo $?
grep '^session id:' <log>
```

The answer is in `<answer-file>`; the `session id` is the copy's. Drop `-s read-only` only when the
user asked Codex to change files. Later rounds go through the companion as
`task --thread <copy id>`, with the same environment as in the table, so they are recorded. A
`task` runs with full access whatever the first turn had: for a review, say in the prompt that it
must not edit. Tell the user the discussion is in a copy and will not appear in the conversation
they have open.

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
