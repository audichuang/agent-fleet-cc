# Following a background job

## Contents

- Exit codes, the one-off `wait`, and waiting when nothing notifies you (below)
- [A job on another machine](#a-job-on-another-machine)
- [At `wait exit: 10` (30-minute check-in)](#at-wait-exit-10-30-minute-check-in)
- [When the job failed (`wait exit: 1`)](#when-the-job-failed-wait-exit-1)
- [When `wait` or `status` cannot find the job](#when-wait-or-status-cannot-find-the-job)
- [Time cap](#time-cap)
- [Rules](#rules)

Launch with `--background --json`. The payload's `jobId` is the handle. Then run the command
in its `next` field as **one background shell command**, unchanged. It waits up to 30 minutes, saves
the result once the job has ended, and prints `wait exit: <code>`. `next` names both files, the wait
report (`codex-wait-<jobId>.out`) and the result (`codex-result-<jobId>.md`): one pair per job, so two
sessions sharing `/tmp` do not overwrite each other. Lost the launch JSON: the same command with
`wait <jobId>` and `result <jobId>` works for any job.

| Exit | Meaning |
| --- | --- |
| `0` | completed: the result file holds the answer to relay; one that only says `BLOCKED` did nothing (below) |
| `1` | failed (including the time cap below) |
| `2` | cancelled |
| `10` | still running: the wait timed out, the job did not fail |

A one-off foreground `wait <jobId> --timeout-ms 100000` returns the same codes; keep the
timeout under the Bash call's own (2 minutes by default in Claude Code). Bare `wait` waits 4 minutes.

**Nothing will tell you the background command ended** (a subagent, a workflow step, an Agent
SDK session): SKILL.md says how to run the command in the foreground. A host with its own
tool for waiting on a command it started can wait on the background command with that instead.
Neither is the polling ruled out below. A host rule that wants a watcher on every dispatched agent is
met by this command; for more frequent check-ins, lower its `--timeout-ms`. A host skill that says to debug and
resubmit a failed background job does not apply to a Codex job: report it (SKILL.md).

## A job on another machine

When the checkout is on another host, run every verb there over ssh. The job record stays on that host.

- Use the skill installed on that host (`~/.claude/skills/codex/scripts/codex-companion.mjs`, or its
  agent's own skill directory). Do not search for the script with `find`: that once ran a retired copy
  from a plugin cache.
- A non-login shell often lacks `node` and `codex`: launch through `bash -lc`.
- Copy the prompt or focus file there first, and pass its absolute path and `--cwd` as they are on that host.
- Take the command in the launch JSON's `next` and run it as one background command on your own machine:
  `ssh -n -o ServerAliveInterval=30 <host> '<the command>'` (the keepalive makes a dead link exit). It has no single quotes, so it needs no escaping. Do not detach it on
  the remote side (`nohup`, `setsid`): your host would never hear that it ended.
- `ssh` exiting `255`, or no `wait exit:` line, means the connection dropped, not that the job ended:
  run the same command again, and never relaunch the job for it.
- The result file is on that host: copy it back, or print all of it.

## At `wait exit: 10` (30-minute check-in)

The wait report file holds the last `wait` report, which is the same report as
`status <jobId>`: no extra call is needed. Each `Progress` line says how long ago it was written;
`Last activity` is the newest write to the log; `Codex session ID` is the thread id, printed once
Codex has a thread (not in the first seconds): note it, it is the handle if the job record is
ever lost (below).

- `Last activity` under 30 minutes: it is working. Run the command again; a one-line progress note to
  the user is enough. A `! … process may be stuck` mark alone is not a stall: it shows after
  about 2 minutes of quiet, which a long think (`Thinking.`), `Compacting context.`,
  `Sleeping …` or a running command all cause.
- Quiet for 30 minutes or more, or looping (the log at `Log:` shows the same command failing
  the same way over and over, with no file changes in between): tell the user what you saw
  (the last line and how long ago) and offer `cancel <jobId>`, and run the command again while they
  decide. Never cancel unless the user says to.

A long run can span several check-ins. That is the design, not a
problem to work around: do not swap the command for your own polling of files, `find -newer…`
scans or `sleep` loops. They miss the job's own state, and `find`'s time flags differ between
macOS and Linux.

## When the job failed (`wait exit: 1`)

`result <jobId>` prints the reason. A relaunch can clear some capacity and transport failures; report the failure to the user either way, and never let another reviewer stand in for the
run (SKILL.md). Whatever the cause, a failed task may already have made changes. Before a relaunch, inspect the
checkout, tell the user what changed, and ask Codex only for what is left. A review has nothing to repeat.

**A job that operated an app or a web page is never relaunched from this table,** whatever the reason: it may already
have submitted something, or still be acting. Follow `computer-use.md`, Failures, instead.

| The reason says | What it means | Then |
| --- | --- | --- |
| `flagged for possible cybersecurity risk` (`[cyberPolicy]`) | A content filter stopped the run, at the start or many minutes in, sometimes on plain correctness reviews. There is no verdict, and rerunning it unchanged was refused again every time it was tried. | First read what it left: `Last message before the failure` in `result`, the log, and any files Codex wrote have held real bugs. Relay them as unconfirmed leads from an unfinished review, never as a pass. Reword once as a code-correctness task, describing what the code must do rather than how it could be attacked or bypassed, and relaunch; tell the user about the refusal even when that works. Refused again, or a built-in `review` (it has no wording to change): report, and stop. When the user or the project already says what to do after a refusal, do that instead. |
| `Selected model is at capacity` (`[serverOverloaded]`), or `Policy-restricted capacity is unavailable` (`[policyCapacityUnavailable]`) | The model was overloaded. | Relaunch unchanged once, after about two minutes. |
| `codex app-server request 'thread/start' timed out after 120000ms` or `codex app-server client is closed.` while starting | The runtime did not acknowledge thread startup. An immediate relaunch can fail again against the same runtime. | Check the job log and existing work before any retry. Relaunch once after about two minutes if the failure appears transient. |
| `app-server disconnected before the turn completed` or `app-server exited unexpectedly` | The connection to Codex dropped mid-turn. An immediate relaunch during the same outage failed again. | Relaunch once after about two minutes; if `setup` then reports a problem, report that instead. |
| `no rollout found for thread id` or `already has an active writer` | `task --thread` could not open that thread; nothing was sent to it. | For a conversation the user named, follow delivery-paths.md, "A conversation the user names". Otherwise report it. |

"About two minutes" is a pause before the one relaunch, not a polling loop. Run it as its own
background command (`sleep 120` with nothing chained after it) and relaunch when your host
reports that it exited; Claude Code refuses a foreground `sleep 120; <command>` and a busy-wait
dressed up as one (`until [ $SECONDS … ]; do sleep 5; done`) is the same thing. Where nothing will
report a background exit (a subagent or workflow step), relaunch at once instead: it is still the
one relaunch, and a second failure is reported, not retried.

Other policy flags (`[misalignmentPolicyViolation]`, "biological risk") are not wording problems
to route around: report them. `Reconnecting... N/M` lines in the log are Codex retrying on its
own, not a failure.

Any other reason (auth, a usage limit, a turn error that names your prompt or repo): report it as
printed and stop. A `setup` that says to log in is the answer only after a rerun of `setup`
agrees.

A completed job (`wait exit: 0`) can still have done nothing: the answer says `BLOCKED` because
Codex could not start its own shell (`code-mode host timed out`, not even `pwd` ran). Do not
relaunch the full prompt; it was blocked the same way again. Run one foreground task that only runs
`pwd`, with a ten-minute call timeout (a blocked one took over four minutes to answer): if it works,
relaunch once; if not, report it and stop.

## When `wait` or `status` cannot find the job

`No job found for "<id>"` for a job you launched does not prove the record is gone, nor that the
run is still going.

1. Retry with the **full** job id: `wait`, `status` and `result` look across workspaces for a
   full id, not for a prefix.
2. Retry with the launch's environment. Records live under `CODEX_COMPANION_DATA` (default
   `~/.local/state/codex-companion`); a launch that set it is found only where it pointed. The
   launch JSON's `logFile` shows which directory that was.
3. Still missing: the outcome is unknown. Say so, with the thread id from an earlier report,
   and ask the user to look at that thread. Do not report it
   as running, finished or failed.
4. Once the user has seen the thread end, collect its answer on the record with
   `task --thread <id>` and a
   prompt that asks for the final report. A report file the prompt had Codex write can be
   relayed too: say it came from the file, not from `result`.

Never relaunch the prompt as a fresh run: if the first one is still working, two runs on one
screen or checkout spoil each other.

## Time cap

A job still running after 3 hours (`10800000` ms) is stopped and recorded as failed. Only a
dead job is reaped sooner, so a stuck-but-alive one runs to the cap; that is why you check in. To
allow longer, set a larger `CODEX_JOB_TIMEOUT_MS` (milliseconds) in the environment you launch
the job from; a smaller one only cuts a healthy run short. The cap is read once at launch: a running job cannot be extended. The
record turns failed even when Codex did not confirm the stop, so do not take it as proof that the work
has ended (for a UI job, see `computer-use.md`, Failures).

## Rules

- Finished means `Status` (`--json`: `job.status`) is no longer `queued` or `running`. `Phase`
  is a progress label: never decide completion from it. Prefer `wait`'s exit code.
- Read companion output whole (SKILL.md, Launching and following a job): no `head`, `tail` or
  `sed -n` on it or on the file it was redirected to.
