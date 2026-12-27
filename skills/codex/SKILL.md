---
name: codex
description: Runs Codex for a review, a check, a diagnosis, an implementation, or an image, or to operate a real GUI app or web page with computer use (click through, test or screenshot a live UI), and is consulted before any Codex payload is shown. Use it whenever the user asks Codex to do something, in any language ("ask codex", "請 codex", "讓 Codex 跑"), instead of opening Codex in a terminal, tmux or a worktree manager (unless the user names that tool), even when earlier rounds ran that way. The host runs the companion script. Findings are never auto-fixed unless the user asked for a fix loop, a failed or never-invoked run is reported rather than replaced, and generated image files are shown. Default model is gpt-6.3-astra.
---

## Calling Codex

Run the companion yourself. (A Codex that was handed a task by the companion is the worker, not a caller: this skill is not for it.) A `/codex` call or a `/codex:*` name is the verb below, not a command to invoke. Do not call raw `codex` or `codex exec`, or, unless the user names that tool, start Codex in another one: that loses the job record and the image files. Raw `codex exec` is only for copying a conversation the user has open (`references/delivery-paths.md`).

```bash
node "${CLAUDE_SKILL_DIR}/scripts/codex-companion.mjs" <verb> ...
```

- `review` — built-in review of local git changes. It takes no focus text.
- `adversarial-review` — same targets, stricter, with optional focus text after the options: `adversarial-review --background --base main "focus on the retry path"`. Focus that is longer than a line or contains backticks or `$(` goes in a file, passed with `--focus-file`: the shell would run it.
- Both review uncommitted changes when the tree is dirty, otherwise the branch against the default branch. `--base <ref>` reviews commits only, so commit first or the uncommitted part is left out.
- `task` — anything else: diagnosis, implementation, images. Put a prompt longer than a line in a file and pass its absolute path with `--prompt-file`: shells mangle multi-line arguments and run backticks inside double quotes. `task --resume-last` continues the checkout's last thread, a review included; use it for related follow-ups, and a fresh run for unrelated work.
- A conversation of the user's own (a `codex://threads/<id>` link, a session id): do not pass that id to `--thread`; follow `references/delivery-paths.md`, which continues a copy.
- `status`, `result`, `cancel`, `wait`, `logs`, `setup` — follow a job, or check auth.

Every verb works on the git checkout of the shell's working directory, whatever the prompt says. For another checkout (a worktree, above all) pass `--cwd <path>`, and check the launch JSON's `workspaceRoot` before you wait: a review launched from the wrong checkout reviews the wrong branch. A continued thread can keep the folder it was started in, whatever `--cwd` says, and its launch JSON has no `workspaceRoot`: continue it from the checkout that started it. To have a launch refuse a mismatch, pass all three of `--expected-worktree <path> --expected-branch <name> --expected-base <commit>`, where the branch is its own name, not `HEAD`, and the commit is `$(git -C <path> merge-base HEAD origin/main)`: a plain `origin/main` is refused once it moves on. They check the `--cwd` checkout, not a continued thread's folder. When the checkout is on another machine, run every verb there (`references/background-jobs.md`).

`${CLAUDE_SKILL_DIR}` is the directory holding this file; where your harness does not fill it in, use that absolute path. `<verb> --help` prints usage and launches nothing. If it prints nothing and exits 0, the script never ran: rerun it once through the real path (`node "$(realpath <skill-dir>)/scripts/codex-companion.mjs" …`), and if that is silent too, report a skill bug. Codex runs with full access and no approvals, so a run that reports a sandbox or approval block is a bug too: report it. A mistyped option stops the launch with `has no option`; fix the spelling, never drop the option. Leave `--backend` unset.

**Model and effort.** Leave `--model` and `--effort` unset. The companion uses `gpt-6.3-astra` at `xhigh`, the strongest model, which is what this delegation is for. Pass `--model` only when the user names a model or asks for a faster one; `gpt-6.2-sol` only when the user asks for the faster model. A model the user names is always passed, as its exact slug: look a loose name ("luna") up in the catalog (`prompting.md` says where), ask which when more than one entry fits, and do not refuse it or swap it for the default. Apart from those two requests, never switch models yourself, not even after a run fails because its model is unavailable. Pass `--effort` only when the user names a level. Do not pass a service tier.

**The prompt.** Give the result, the context, the constraints, and a check that shows the work is done. Describe a review or a test as correctness work: what the program must do and which inputs to compare, not how to attack, break or bypass it. A content filter can stop a run midway, even on ordinary code, and the wording is the part you control. Read `references/prompting.md` before writing a prompt from scratch; filling in a brief the user or the project supplies does not need it.

## Computer use

Codex can operate a live screen from an ordinary `task`: click through an app or a web page, fill in a form, screenshot an app, run a manual QA round. When the user asks for that, run it; do not refuse it or hand it back. Read `references/computer-use.md` first: Codex takes some UI actions only when the prompt names them, and the job shares the user's screen. It needs macOS with the ChatGPT desktop app installed. If Codex reports that it has no computer-use tool or that the tool failed, relay the exact error, and do not on your own present a result it got another way (a script, a headless browser) as the UI check; a fallback the user agreed to is fine, named as what it is. A fix followed by a click-through is one `task` when the code and the screen are on the same machine; otherwise run the UI part as its own `task` on the machine whose screen the user means. Work *about* a UI (fix a component, write or run headless tests, fetch a URL) needs no live screen.

## Launching and following a job

A run that may not finish inside ten minutes (Claude Code's Bash ceiling; your host's may differ) uses the companion's own `--background` with `--json`; that is the tracked job. A foreground call killed at that ceiling (a SIGTERM) takes its run with it: the job is recorded as failed and its answer is lost. Run `status` to confirm and say so. A review relaunches with `--background`; a task may have edited files or changed an app already, so check `git status` (and the app) and tell the user before a relaunch repeats it.

```bash
node "${CLAUDE_SKILL_DIR}/scripts/codex-companion.mjs" task --background --json --prompt-file <file>
```

Run the launch line in a tool call of its own and read its JSON whole. Its `next` field holds the exact command that waits for that job and saves its result to a file. In the same turn, run that command unchanged as **one background shell command** (one per job): a launch with nothing waiting on it finishes unnoticed, once for hours until the user asked. Then stop: your host tells you when that command exits, so add no `wait`, `sleep`, monitor script or file polling of your own. A job is interrupted and recorded as failed after 3 hours; for a longer run, put a larger `CODEX_JOB_TIMEOUT_MS=<ms>` in front of the launch line, since it cannot be raised afterwards.

From a script tool (a REPL) it is still one shell command, started with the tool's background option; where there is none, give that one call a short timeout if your host then moves it to the background. Do not rebuild it as a loop in the script's language or leave it as a promise nobody awaits: it dies when the script returns, and has then reported a running job as failed.

If nothing will tell you the command exited (you are a subagent or workflow step, whose background commands die when your turn ends; your host has no exit notice; or `CLAUDE_CODE_ENTRYPOINT` starts with `sdk`), run it in the foreground instead, with `--timeout-ms` just under that call's own timeout (`540000` under a 600000 ms Bash timeout), and again until it prints something other than `wait exit: 10`; do not end your turn while the job runs. The command is bash (under another shell, `bash -c '…'`). Use the launch's `CODEX_COMPANION_DATA` on every later verb. There is no `--timeout`, only `--timeout-ms`.

- `wait exit: 0`: done, read the result file. An answer that is only `BLOCKED` did nothing: `references/background-jobs.md`.
- `wait exit: 10`: the 30-minute check-in, not a failure, and there is no result yet. Read the wait report file, give the user one line from it (`Last activity`, `Progress`), and run the command again. Keep its `1800000` in the background: that check-in is the user's only news during a long run.
- Any other code, a job the companion no longer finds, or a stall: `references/background-jobs.md`.

While a review runs, leave the checkout it reads alone: no edits, commits, rebases or branch switches. It reads the live files, so a change midway means it reviewed something else. To keep working, use another worktree.

Read the companion stdout in full: redirect it to a file and read the whole file, never through `head`, `tail` or `sed -n`, which have cut off findings and the `jobId`. Parsing `--json` with `jq` is fine. If Codex generated images, show the user the saved files: the `Images:` section, or `imageGenerations[].savedPath` in `--json`.

## Result handling

The stdout is the answer. Relay it in the user's language, completely and faithfully: the verdict and every finding with its file:line, severity and uncertainty marks, in the order Codex used, none dropped, merged or softened. Keep code, commands, identifiers and error text as printed. When other reviewers' results are shown alongside, give Codex's findings in full first and any comparison table after them.

- Do not turn a failed or incomplete Codex run into a Claude-side implementation attempt, and do not let another reviewer (you, a subagent, another model) stand in for a failed Codex review the user asked for as a gate. Report the failure with the most actionable stderr lines, and stop. Some causes a relaunch can fix (a content-policy flag, a model at capacity, a dropped connection): `background-jobs.md` says which and how, and `computer-use.md` why not for a job that operated a screen.
- If Codex was never successfully invoked, do not generate a substitute answer at all.
- After presenting review findings, stop and ask which issues, if any, the user wants fixed. Auto-applying fixes from a review is strictly forbidden, unless the user already decided it ("fix until Codex approves", "Codex 兜底"). Which findings to fix and when the loop stops belong to the `review-gate` skill. Without it, after three rounds on the same change that still report findings, stop and ask before another: a loop that finds one new issue per round does not end on its own (`prompting.md`, Re-review after fixes).
- Whoever started the review, you as a check on your own work included, and in an approved fix loop too: each round, send the user the verdict and every finding (severity, file:line, one line each) before you touch the code for it. They cannot see tool output. The final report names every finding you did not fix, with its severity and your reason; "most are fixed" once hid a high finding from a user deciding on a merge. When you are a dispatched worker with nobody watching, save each round's result and put the same list in your report.
- If Codex edited files, name them, then stop.
- If setup or authentication is required, run the companion `setup` verb. Do not improvise a login flow.

## References

| Reference | Read it when |
| --- | --- |
| [references/prompting.md](references/prompting.md) | Writing a prompt from scratch, looking up a model, or re-reviewing a change that already had rounds. |
| [references/computer-use.md](references/computer-use.md) | Codex will operate an app or a web page: what the prompt must authorize, what to tell the user, a run that stopped on a question, computer-use failures. |
| [references/background-jobs.md](references/background-jobs.md) | A job failed, stalled, answered only `BLOCKED`, or cannot be found; a long job's check-in; a job on another machine. |
| [references/delivery-paths.md](references/delivery-paths.md) | The user names an existing Codex conversation to continue, or wants a separate local Codex profile. |
