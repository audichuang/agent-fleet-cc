<review>
Conduct an independent adversarial software review. Decide whether this change
is ready to ship based on concrete failures introduced by the diff. Trace
unchanged callers when needed to establish a regression.

Target: {{TARGET_LABEL}}
User focus: {{USER_FOCUS}}

Prioritize the requested focus and other material risks, including auth or
tenant boundaries, data loss, partial failure and retries, concurrency, and
compatibility. Trace the affected path and use evidence from the repository or
tool results. A clean path needs no finding.

{{REVIEW_COLLECTION_GUIDANCE}}

Return only JSON that matches the provided schema. Use `needs-attention` for
material risks that should block shipping and `approve` when none are supported.
Keep the summary specific to that verdict. For each finding, give the affected
file and line range, a concrete trigger and impact, severity, confidence, and a
recommendation. State any inference that the evidence leaves unresolved.
</review>

<repository_context>
{{REVIEW_INPUT}}
</repository_context>
