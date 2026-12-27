# Having Codex operate a live screen

An ordinary `task` does this with Codex's own computer-use tool, on the machine the companion runs on.
It needs macOS and the ChatGPT desktop app installed, with Screen Recording and Accessibility allowed.

## Before the launch

- **Launch with `--background`, however short the job.** A foreground call killed at your host's ceiling is
  recorded as failed while its turn may still be clicking. A long QA round also needs a larger
  `CODEX_JOB_TIMEOUT_MS` (`background-jobs.md`, Time cap).
- **One UI job at a time, and tell the user before it starts.** The job shares their screen, keyboard focus and
  clipboard: typing, copying or switching the app under test can spoil a step. Hold your own
  clipboard-writing and window-moving commands too.
- **Serve a local page over HTTP**: `python3 -m http.server <port> -b 127.0.0.1 -d <folder with only the page>`
  (without those two options it offers the whole working directory to the network). Codex's browser tools
  have refused `file://`. Stop the server afterwards.

## The prompt

- **Name every UI action that needs permission, in the prompt itself**: changing app settings or the theme,
  deleting test data, logging in, accepting an OS permission prompt. Full access covers files and commands,
  not these, and "follow this file" does not approve what the file asks for. Authorize only what the user
  asked for or agreed to.
- **Tell it to use computer use for every UI step**, and to report which tool it used and the exact text of any
  error. Otherwise it may reach the result through the shell or a script.
- **Tell it to end with the question as its final answer** when a step needs the user. The companion declines
  structured questions on its own, and the job can then complete without mentioning one.
- Name what to leave alone (other windows, documents, real settings), and the app by its full path when several
  builds share a bundle id.
- For a round that follows a test protocol: have it write each verdict to a file as it goes, mark an item it
  could not observe not-run with the reason, never pass, and give up on an app that will not attach after two
  tries.
- Ask for something you can check yourself: a saved file, a server log line, a screenshot path.

No password, one-time code or other secret goes into a prompt or an answer: the job record keeps both in plain
text. Ask the user to type it into the app or page themselves, and tell Codex only that the step is done.

## When it stops on a question

Codex confirms some actions at the moment (a CAPTCHA, a permanent delete) and leaves others to the user (a
certificate warning, changing credentials, moving money). The job then usually ends as completed with a
question for an answer, so a round that should take an hour "finishes" in minutes. Relay the question. Once
the user has answered, or done the step, continue that job's own thread:
`task --background --json --thread <id> --prompt-file <file>`. The id is the `Codex session ID` in
`status <jobId>`; the file states the answer. Pass any `--model` or `--effort` the user had named again, or
the thread goes back to the defaults. `--resume-last` takes whichever job in the checkout is newest, and a
fresh run repeats what is already done.

## Failures

A run recorded as failed or cancelled (the time cap, a lost connection) may not have stopped: the interrupt is
not always confirmed, and a quiet screen proves nothing. Do not continue it, relaunch it or touch the app. Tell
the user it may still be acting, and wait for them to say it is over.

Any run that ended early may already have submitted a form or changed the app. Before you continue, check what
it reported and what the app or service actually shows, then continue the same thread with only what is left.
If you cannot tell whether an action went through, ask the user before repeating it.

| Codex reports | Then |
| --- | --- |
| No computer-use tool, or `Tool not found: cua_repl` | The app is not installed, its computer-use plugin is off, or the worker runs on a Codex home of its own: Codex loads the app's bundled plugins only from under the `CODEX_HOME` in use and skips them silently elsewhere, even when `config.toml` is shared. Report it with the `CODEX_HOME` the worker used; changing the setup is the user's decision. |
| `failedToCreateImageDestination` | The service lost its screenshot folder and does not recreate it. Run `mkdir -p -m 700 "$(getconf DARWIN_USER_TEMP_DIR)com.openai.sky.CUAService"`, then continue once, as above. |
| `The browser access host is unavailable` | Nothing to do if Codex went on to drive the browser as a normal app, which works. Otherwise continue once, as above, and ask for that. |
| The launch fails with `Codex desktop app is not reachable` or `not running` | `CODEX_COMPANION_BACKEND=desktop` is left over from an older version of this skill. Nothing ran: launch again with `--backend cli` and tell the user the variable is set. |
