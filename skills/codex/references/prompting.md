# Prompting Codex

A sentence with the intended result and a check is often enough. For more, give the goal, the
context, the constraints and what "done" means, and let Codex choose how to get there. What
follows is what a good prompt still gets wrong here.

- **Unattended.** A companion job cannot pause for an answer. Say which decisions Codex may make,
  and have it finish independent work and report the decision it needs.
- **The target repo's `AGENTS.md` is followed closely,** so a rule like "confirm before X" can stop
  the run. When the job needs X, say these instructions take precedence for this task.
- **The user's own software.** When Codex tests or reviews it, say so in the first lines: it is the
  user's product, and the run checks that it works and data survives, not security. Describe each
  test case as something a user does, and each review question as an input and the result it should
  give. A test brief full of words like "destructive" or "break" was refused as a cybersecurity
  request; the same tests, reworded, ran to the end. If the user pastes the prompt into the Codex
  app, have them start a new conversation after a refusal.
- **Long searches for failing inputs** have been stopped midway: have Codex write each confirmed
  finding to a file as it goes, so a stopped run keeps them.
- **Reviews.** Tell Codex it did not write the change. Use `review` or `adversarial-review` for local
  git changes, `task` for a target outside them.
- **On `task --resume-last`,** send only the delta and any correction. Codex remembers the rest.
- Use absolute paths for inputs outside the checkout, and state the output language when it matters.
- A prompt the user will paste somewhere goes in a fenced `text` block.

## Models

SKILL.md says when to pass `--model` or `--effort`. When you do:

- The catalog is `${CODEX_HOME:-$HOME/.codex}/models_cache.json`, for the profile the worker uses;
  check its fetch date. It lists each model's slug and reasoning levels.
- Pass an exact slug. The companion does not rewrite names, and a family alias (`gpt-5.6`) was
  rejected with HTTP 400. Several generations of one name can be listed: ask which when more than
  one fits, and ask for the slug when none does.
- Check a requested effort against that model's levels. The companion refuses some the catalog
  lists: `ultra` hands the turn to agents this runner cannot observe, so for Ultra or Persistent
  mode the user needs a Codex client.
- A model unavailable to the account fails the turn with the provider's message. The companion does
  not retry on a weaker slug, and neither should you: report it and let the user choose.

## Re-review after fixes

The focus text of an `adversarial-review` on a change that has already had rounds (pass it with
`--focus-file`). An open "find what is wrong" focus finds one new issue per round on the same
change: one session ran 13 rounds that way, one new reader of the same lock entry each time, and
it converged in the round its prompt named the invariant and asked for every site to be checked.
The review still answers in its JSON shape (findings plus a summary), so ask for the
enumeration to land there.

```text
# Invariant
<the one property the earlier findings were all instances of, e.g. "every reader of the
lock entry treats a missing owner as unlocked">

# Already fixed (do not re-report unless the fix itself is wrong)
- <round N finding, file:line, how it was fixed>

# Refuted (re-report only with evidence that answers the refutation)
- <round N finding, file:line, the evidence that refuted it, e.g. the consumer contract or a run>

# Task
Check EVERY site in this diff and its callers where the invariant must hold. Report one
finding per site that violates it, plus anything the fixes above broke. In the summary, list
every site you checked (file:line) and whether it holds, so a clean site is visible too.
```
