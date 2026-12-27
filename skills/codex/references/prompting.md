# Prompting Codex

Use this when composing a prompt for the companion. For a simple task, a sentence
with the intended result and a check is often enough. For larger tasks, give Codex
the **goal**, **context**, **constraints**, and **done when**. Give it room to choose
how to get there. [OpenAI's Codex prompting guide](https://learn.chatgpt.com/docs/prompting#use-editor-context)

## Model selection

The companion sends `gpt-6.3-astra` at `xhigh` when `--model` is omitted. That is the
right model for coding, diagnosis, and review, so leave `--model` unset. When the user
asks for a faster run, pass `--model gpt-6.2-sol`. If the user names another model, pass
its exact Codex slug. [OpenAI's Codex model guide](https://learn.chatgpt.com/docs/models)

| Model | Job | Route here when |
| --- | --- | --- |
| **gpt-6.3-astra** | **frontier** (default) | Coding, planning, diagnosis, review, and long runs. The companion sends this when `--model` is omitted. |
| **gpt-6.2-sol** | **workhorse** | Faster everyday work, and only when the user asks for speed or names it (`--model gpt-6.2-sol`). |

Pass an explicit slug. The companion does not rewrite names. The old family alias `gpt-5.6` was rejected with HTTP 400, so do not invent a `gpt-6.3` alias either. When the user names a model loosely ("luna"), find its exact slug in the catalog below and pass that: several generations of one name can be listed, so ask which when the name fits more than one, and ask for the exact slug when none fits. A model the user named is never refused or replaced with the default. Do not pass a service tier.

Unless the user asked for a model or for speed, the host never switches models on its own. If the model sent, the default or one the user named, is unavailable to the account, the turn fails with the provider's message; the companion does not retry on a weaker slug, and neither should you. Report the failure and let the user choose. The companion has no Fast path. `gpt-6.3-astra` can generate images: the companion enables `image_generation` and returns each saved path.

Check the available model and its supported reasoning levels in the current CLI
catalog. Read `${CODEX_HOME:-$HOME/.codex}/models_cache.json` for the profile the
worker actually uses, and check its fetch date and CLI version. `setup` can also
probe that session's catalog when logged in, and warns when the configured default
is missing. The companion sends `xhigh` for tasks and reviews, once, at the start of
the run. Pass `--effort` only when requested, and check it against
that model's levels and the companion's supported values. The catalog advertises
levels the companion refuses (`ultra` hands the turn to agents this runner cannot
observe); for Ultra or Persistent mode, use a supported Codex client in the model guide.

## Task prompts

- Name the behavior or deliverable and the evidence that proves it is done. Give
  the relevant files, reproduction, logs, fixtures, or design references. A
  precise repo-relative path works when the checkout is known. Use an absolute
  path for inputs outside it. Let Codex find routine context and follow the
  repository's existing conventions.
- Name the interfaces, behavior, scope, and permissions the task depends on.
  Specify the allowed tools or give a usage example when there is a genuine
  restriction or an unfamiliar workflow. Keep durable project rules in
  `AGENTS.md` and recurring methods in a skill. A delegated run follows the
  target repo's `AGENTS.md` closely, so a rule like "confirm before X" can stop it;
  when the job needs X, say these instructions take precedence for this task.
- Ask for a short plan when the approach has several dependent stages or the
  choice of approach matters. Set checkpoints and a measurable stopping
  condition for long work. For routine changes, give the relevant check and let
  Codex pick the steps.
- Have Codex verify the actual outcome. For a bug, replay the repro after the
  fix. For code, name the smallest relevant test or build and ask for the
  observed result. If the check fails, have Codex investigate and try another
  authorized approach. If part of the request is blocked, finish independent
  parts and report the missing result, evidence, and decision needed.
- Ask for judgment where it matters. When feedback conflicts with the evidence,
  have Codex recheck it, revise any error, and explain where the evidence still
  supports the original conclusion.
- When Codex tests or reviews the user's own software, say so in the first lines: it is the user's product, and
  the run checks that it works and data survives, not security. Describe each test case as something a user does,
  and each review question as an input and the result it should give. Long searches for failing inputs have also
  been stopped midway: have Codex write each confirmed finding to a file as it goes, so a stopped run keeps them.
  A test brief full of words like "destructive" or "break" was refused as a cybersecurity request; the same
  tests, reworded, ran to the end. If the user pastes the prompt into the Codex app, have them start a new
  conversation after a refusal.
- For unattended work, state which decisions Codex may make. A companion job
  cannot pause to gather a user reply. Have it report an unresolved decision or
  proposed substitute so the host can ask the user before proceeding.
- For a long job with visible updates, state the useful milestones or interval
  and ask for the latest evidence, material blocker, or change in approach.
  Routine tool calls and unchanged waits need no narration.

## Adapt to the deliverable

- For external writing, give the actual audience, purpose, and required format.
  Distinguish details that inform the writing from details the reader should see.
  If the user asks for a draft, keep sending or publishing outside the task.
- For visual work, give references, responsive or interaction requirements, and
  observable checks. For animation, describe the timing and motion. Treat
  suggested technologies as options unless the task depends on one. Ask for
  render or frame checks when available, including transitions between frames.
  Use the companion for code and automated checks. Route live-screen inspection
  through a host that supports it.
- Start with the prompt you already use. Remove broad formatting, coding-style,
  or design directives one at a time and preserve requirements the artifact
  relies on. Compare the results on the same representative tasks at the
  deployed reasoning settings. [GPT-6.3 prompting best practices](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6.3-astra#prompting-best-practices)

## Reviews and follow-ups

Most delegations here are an independent second opinion on work the host just did.
Stay on the default model unless the user names one. Tell Codex it did not write the change.
Use `review` or `adversarial-review` for local git changes. The reviewer should
judge the diff independently and tie each material finding to a location and a
concrete failure. Use `task` when the task is diagnosis, planning, implementation,
or reviewing a target outside local git changes.
On `task --resume-last`, send the delta and any correction to the prior direction.
See [delivery-paths.md](delivery-paths.md) for choosing the thread.

## Suggested structure

Use only the parts the task needs. See [prompt blocks](prompt-blocks.md) and
[task recipes](codex-prompt-recipes.md) for examples.

```text
Goal: [observable result]
Context: [relevant sources or repro]
Constraints: [requirements and decision boundaries]
Done when: [verification and deliverable]
```

Use the user's language in prose and preserve technical identifiers. State the
worker's output language when it matters. Show any finished prompt in a fenced
`text` block so it can be passed through `--prompt-file`.
