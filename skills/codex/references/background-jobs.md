# Following a background job

## Contents

- Exit codes, the one-off `wait`, and waiting when nothing notifies you (below)
- [At `wait exit: 10` (30-minute check-in)](#at-wait-exit-10-30-minute-check-in)
- [When the job failed (`wait exit: 1`)](#when-the-job-failed-wait-exit-1)
- [When `wait` or `status` cannot find the job](#when-wait-or-status-cannot-find-the-job)
- [Time cap](#time-cap)
- [Rules](#rules)

Launch with `--background --json`. The payload's `jobId` is the handle. Then run the `wait` loop
from SKILL.md as **one background Bash command**. It prints `wait exit: <code>`, and the last
`wait` report is in `${TMPDIR:-/tmp}/codex-wait-<jobId>.out` (one file per job, so two sessions
sharing `/tmp`, as on Linux, do not overwrite each other's report).

| Exit | Meaning |
| --- | --- |
| `0` | completed: `result <jobId>` prints the answer to relay |
| `1` | failed (including the time cap below) |
| `2` | cancelled |
| `10` | still running: the wait timed out, the job did not fail |

A one-off foreground `wait <jobId> --timeout-ms 100000` returns the same codes; keep the
timeout under the Bash call's own (2 minutes by default in Claude Code). Bare `wait` waits 4 minutes.

**Nothing will tell you the background command ended** (a subagent, a workflow step, an Agent
SDK session): SKILL.md says how to run the loop by hand in the foreground. A host with its own
tool for waiting on a command it started can wait on the background loop with that instead.
Either way this is the loop, not the polling ruled out below. A host skill that says to debug and
resubmit a failed background job does not apply to a Codex job: report it (SKILL.md).

## At `wait exit: 10` (30-minute check-in)

`${TMPDIR:-/tmp}/codex-wait-<jobId>.out` holds the last `wait` report, which is the same report as
`status <jobId>`: no extra call is needed. Each `Progress` line says how long ago it was written;
`Last activity` is the newest write to the log; `Codex session ID` is the thread id, printed once
Codex has a thread (not in the first seconds): note it, it is the handle if the job record is
ever lost (below).

- `Last activity` under 30 minutes: it is working. Rerun the loop; a one-line progress note to
  the user is enough. A `! … process may be stuck` mark alone is not a stall: it shows after
  about 2 minutes of quiet, which a long think (`Thinking.`), `Compacting context.`,
  `Sleeping …` or a running command all cause.
- Quiet for 30 minutes or more, or looping (the log at `Log:` shows the same command failing
  the same way over and over, with no file changes in between): tell the user what you saw
  (the last line and how long ago) and offer `cancel <jobId>`, and rerun the loop while they
  decide. Never cancel unless the user says to.

A long run can span several check-ins. That is the design, not a
problem to work around: do not swap the loop for your own polling of files, `find -newer…`
scans or `sleep` loops. They miss the job's own state, and `find`'s time flags differ between
macOS and Linux.

## When the job failed (`wait exit: 1`)

`result <jobId>` prints the reason. A relaunch can clear some capacity and transport failures; report the failure to the user either way, and never let another reviewer stand in for the
run (SKILL.md). Whatever the cause, a failed task may already have made changes. Before a relaunch, inspect the
checkout, tell the user what changed, and ask Codex only for what is left. A review has nothing to repeat.

| The reason says | What it means | Then |
| --- | --- | --- |
| `flagged for possible cybersecurity risk` (`[cyberPolicy]`) | The prompt's wording tripped a content filter. No review or answer was produced, and rerunning it unchanged was refused again every time it was tried. | Reword once as a code-correctness task, describing what the code must do rather than how it could be attacked or bypassed, and relaunch. Refused again, or a built-in `review` (it has no wording to change): report, and stop. |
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
`pwd`: if it works, relaunch once; if not, report it and stop.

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
checkout spoil each other.

## Time cap

A job still running after 3 hours (`10800000` ms) is stopped and recorded as failed. Only a
dead job is reaped sooner, so a stuck-but-alive one runs to the cap; that is why you check in. To
allow longer, set a larger `CODEX_JOB_TIMEOUT_MS` (milliseconds) in the environment you launch
the job from; a smaller one only cuts a healthy run short. The cap is read once at launch: a running job cannot be extended.

## Rules

- Finished means `Status` (`--json`: `job.status`) is no longer `queued` or `running`. `Phase`
  is a progress label: never decide completion from it. Prefer `wait`'s exit code.
- Read companion output whole (SKILL.md, Launching and following a job): no `head`, `tail` or
  `sed -n` on it or on the file it was redirected to.
