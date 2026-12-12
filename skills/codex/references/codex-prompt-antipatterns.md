# Codex prompt anti-patterns

| Anti-pattern | Use instead |
| --- | --- |
| Generic reminders to reason step by step | Give the outcome and checks. Describe a sequence when dependencies or checkpoints matter. |
| Elaborate personas or expertise claims | Name the system, the reviewer or implementer role, and the governing specification. |
| Global rules for style, length, and structure | Keep the format the audience or artifact needs. Leave one-line updates short. |
| Blanket demands for accuracy | Name the source of truth, the evidence to cite, and how to report a gap. |
| A prescribed itinerary for a routine task | Name the affected behavior, relevant context, and test. Let the agent choose the route. |
| Repeated requirements copied from the repository | Keep durable rules in the repository and point to the ones that affect the task. |
| Asking an unattended worker to wait for a decision | Specify what it may decide. Ask it to finish independent work and surface decisions requiring the user. |
| Increasing effort to compensate for a vague prompt | Clarify the outcome and how to verify it. Check the model catalog if the task needs more reasoning. |

Change one instruction at a time and compare comparable tasks before making a
new prompt the default. [OpenAI's guidance on updating skills and prompts](https://learn.chatgpt.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)
