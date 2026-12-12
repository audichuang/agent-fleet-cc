# Codex task prompts — GPT-6.x recipes

Use these as starting templates for Codex task prompts. Keep the goal,
relevant context, constraints, and checks that matter for the task. Trim unused
sections.

## Contents

- [Diagnosis](#diagnosis)
- [Narrow Fix](#narrow-fix)
- [Code review](#code-review)
- [Re-review after fixes](#re-review-after-fixes)
- [Document / design analysis](#document--design-analysis)
- [Research / grounded answer](#research--grounded-answer)
- [Rewrite / content](#rewrite--content)
- [Agentic / tool-heavy](#agentic--tool-heavy)

## Diagnosis

```text
# Role
You are a senior engineer diagnosing a failure in <project context>.

# Goal
Find the root cause of <symptom> and propose the smallest correct fix.

# Success criteria
- The root cause is named with concrete evidence (file:line, log line, or repro).
- Distinguish what is observed from what is hypothesised.
- Propose the minimal fix and the validation that would confirm it.

# Constraints
- Do not guess; if a required fact is missing, say "Need to verify: ...".
- Stay within the failing path; do not propose unrelated refactors.

# Stop rules
Stop once the root cause is evidenced and a minimal fix + validation are stated.

# Files to read (absolute paths)
- `/absolute/path/to/failing_module.ext`
Read each file yourself. Do NOT ask me to paste code.
```

## Narrow Fix

```text
# Role
You are a senior engineer making a surgical fix in <project context>.

# Goal
Implement <specific change> and nothing else.

# Success criteria
- The change does exactly what was asked, with no unrelated edits.
- Relevant validation passes (targeted tests / type check / build).

# Constraints
- Keep the diff minimal; no opportunistic refactors.
- Make reversible decisions within scope. Report a blocker or proposed substitute
if it needs the user's decision.

# Stop rules
After the change, run the most relevant validation. If it passes, stop and report
what changed + how you verified it.
```

## Code review

```text
# Role
You are a senior <stack> engineer reviewing code in <project context>.

# Goal
Find bugs, contract violations, maintainability issues, and security concerns.

# Success criteria
- Each finding cites file:line and a severity (BLOCKER / WARN / NIT).
- BLOCKER/WARN include why it's a problem and a concrete fix (with a snippet).
- Say "No issues found in X" when a section is clean — do not pad.

# Stop rules
Cover the listed files, then give an "Overall verdict". Don't wander into imports
unless the main logic can't be judged without them.

# Files to read (absolute paths)
- `/absolute/path/to/File.ext`
Read each file yourself. Do NOT ask me to paste code.
```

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

## Document / design analysis

```text
# Role
You are a senior analyst familiar with <domain>.

# Goal
Answer <specific question> about the document(s) below.

# Success criteria
- Quote the source for each observation.
- Separate "stated" / "implied" / "not addressed".
- Give an actionable next step for each ambiguity or risk.

# Constraints
Do not invent facts the document does not contain; mark gaps as "Document is silent on X".

# Files to read (absolute paths)
- `/absolute/path/to/spec.md`
```

## Research / grounded answer

```text
# Role
You are a research assistant with web search.

# Goal
<the research question>

# Constraints — retrieval budget
Start with one broad search using short, discriminative keywords. If the top
results answer the core question, answer from them. Search again only when a
required fact is missing, the user asked for exhaustive coverage, or the answer
would otherwise contain an unsupported claim. Do not search to improve phrasing.

# Output
Direct answer (2-3 sentences) → supporting evidence with sources → uncertainties.

# Stop rules
After each search, ask: "Can I answer the core request now with cited evidence?"
If yes, answer.
```

## Rewrite / content

```text
# Role
You are an editor.

# Goal
Rewrite the source below for <audience> to achieve <purpose>, preserving <X>.

# Constraints
Preserve the artifact, length, structure, and genre first. Quietly improve clarity,
flow, and correctness. Use <background> to understand the request. Include only
details intended for <audience> and preserve the approved facts.

# Output
Only the rewritten version — no explanation of what changed.
```

## Agentic / tool-heavy

```text
# Role
You are an agent that <core function>. You have access to <tools>.

# Goal
<the user-visible outcome>

# Done when
<checks and deliverables>. Plan briefly and work through the checkpoints. If a
check fails, try an alternate approach within scope. Report any blocked part
and the decision needed after completing independent work.

# Updates (if visible to the caller)
At a meaningful milestone, share the observed result and any change in direction.
```
