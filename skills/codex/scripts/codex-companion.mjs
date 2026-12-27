#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

import { parseArgs, splitRawArgumentString } from "./lib/args.mjs";
import { isEntryPoint } from "./lib/entry.mjs";
import {
    buildPersistentTaskThreadName,
    DEFAULT_CONTINUE_PROMPT,
    describeTurnError,
    findLatestTaskThread,
    getCodexAuthStatus,
    codexUnavailableError,
    getCodexAvailability,
    getSessionRuntimeStatus,
    interruptAppServerTurn,
    listSupportedModels,
    parseStructuredOutput,
    readOutputSchema,
    runAppServerReview,
    runAppServerTurn,
    runDesktopTurn
  } from "./lib/codex.mjs";
import { isThreadOwnedByDesktop, probeDesktop } from "./lib/desktop-ipc.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { collectReviewContext, ensureGitRepository, resolveReviewTarget } from "./lib/git.mjs";
import { binaryAvailable, isProcessAlive, terminateProcessTree } from "./lib/process.mjs";
import { loadPromptTemplate, interpolateTemplate } from "./lib/prompts.mjs";
import { truncateToByteBudget } from "./lib/strings.mjs";
import {
  applyJobPatchIfActive,
  generateJobId,
  jobFilePath,
  listJobs,
  readJobFile,
  resolveJobDoneFile,
  resolveJobFileInStateDir,
  resolveStateDir,
  upsertJob,
  writeCompletionSignalFile,
  writeJobFile
} from "./lib/state.mjs";
import { readCurrentTurnIdentity, resolveAuthoritativeStatus } from "./lib/codex-progress.mjs";
import {
  buildSingleJobSnapshot,
  buildStatusSnapshot,
  readStoredJob,
  readStoredJobWithRetry,
  resolveCancelableJob,
  resolveResultJob,
  sortJobsNewestFirst
} from "./lib/job-control.mjs";
import {
  appendLogLine,
  createJobLogFile,
  createJobProgressUpdater,
  createJobRecord,
  createProgressReporter,
  indexedTerminalStatus,
  nowIso,
  resolveJobTimeoutMs,
  runTrackedJob,
  readSessionId
} from "./lib/tracked-jobs.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";
import { parseExpectedTriplet, assertWorktreeAlignment } from "./lib/worktree-guard.mjs";
import {
  renderNativeReviewResult,
  renderReviewResult,
  renderStoredJobResult,
  renderCancelReport,
  renderJobStatusReport,
  renderSetupReport,
  renderStatusReport,
  renderTaskResult
} from "./lib/render.mjs";

const ROOT_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const REVIEW_SCHEMA = path.join(ROOT_DIR, "schemas", "review-output.schema.json");
const DEFAULT_STATUS_WAIT_TIMEOUT_MS = 240000;
const DEFAULT_STATUS_POLL_INTERVAL_MS = 2000;
const VALID_REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

// Defaults applied when the caller does not pass --model / --effort. Overridable
// via env so a workspace can pin a different model or dial reasoning effort
// down. Default to the explicit `gpt-6.3-astra` slug (the catalog's top model). Use the
// explicit slug — the old `gpt-5.6` family alias was not resolvable on
// ChatGPT-account Codex (400), and this plugin does not rewrite names.
// A gated default fails in place. Do not retry on gpt-6-sol or gpt-6-luna.
// See skills/codex/references/prompting.md for model-selection guidance.
function resolveDefaultModel() {
  const fromEnv = process.env.CODEX_DEFAULT_MODEL?.trim();
  return fromEnv || "gpt-6.3-astra";
}
function resolveDefaultEffort() {
  const fromEnv = process.env.CODEX_DEFAULT_EFFORT?.trim().toLowerCase();
  if (fromEnv && VALID_REASONING_EFFORTS.has(fromEnv)) {
    return fromEnv;
  }
  return "xhigh";
}

function printUsage() {
  console.log(
    [
      "Usage:",
      "  node scripts/codex-companion.mjs setup [--json]",
      "  node scripts/codex-companion.mjs review [--wait|--background] [--json] [--base <ref>] [--scope <auto|working-tree|branch>] [--model <model>] [--effort <level>]",
      "  node scripts/codex-companion.mjs adversarial-review [--wait|--background] [--json] [--base <ref>] [--scope <auto|working-tree|branch>] [--model <model>] [--effort <level>] [--focus-file <path> | focus text]",
      "  node scripts/codex-companion.mjs task [--background] [--json] [--write] [--resume-last|--resume|--fresh|--thread <id>] [--backend <auto|cli|desktop>] [--new-thread-via <cli|app>] [--model <model>] [--effort <level>] [--prompt-file <path> | prompt]",
      "  node scripts/codex-companion.mjs status [job-id] [--all] [--json]",
      "  node scripts/codex-companion.mjs wait <job-id> [--timeout-ms <ms>] [--poll-interval-ms <ms>] [--json]",
      "  node scripts/codex-companion.mjs logs [job-id] [--follow] [--json]",
      "  node scripts/codex-companion.mjs result [job-id] [--json]",
      "  node scripts/codex-companion.mjs cancel [job-id] [--json]",
      "",
      "Every verb takes [--cwd <dir>]: the git checkout to work on (default: the current directory).",
      "A new run starts there; a thread continued with --thread or --resume-last may keep the folder it started in.",
      "Every verb but setup also takes [--expected-worktree <path> --expected-branch <name> --expected-base <ref>]:",
      "all three or none; the verb refuses to run unless the --cwd checkout, branch and base match."
    ].join("\n")
  );
}

function outputResult(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
  } else {
    process.stdout.write(value);
  }
}

function outputCommandResult(payload, rendered, asJson) {
  outputResult(asJson ? payload : rendered, asJson);
}

function normalizeRequestedModel(model) {
  if (model == null) {
    return resolveDefaultModel();
  }
  const normalized = String(model).trim();
  if (!normalized) {
    return resolveDefaultModel();
  }
  // Forward the requested model verbatim. The plugin deliberately does not
  // alias or rewrite model names: the old `spark` -> `gpt-5.3-codex-spark`
  // alias pointed at a slug that does not exist in Codex's model catalog and
  // was sent literally to the provider, surfacing only as an opaque turn
  // failure. Callers pass real Codex model ids (e.g. gpt-5.3-codex).
  return normalized;
}

function normalizeReasoningEffort(effort) {
  if (effort == null) {
    return resolveDefaultEffort();
  }
  const normalized = String(effort).trim().toLowerCase();
  if (!normalized) {
    return resolveDefaultEffort();
  }
  if (!VALID_REASONING_EFFORTS.has(normalized)) {
    throw new Error(
      `Unsupported reasoning effort "${effort}". Use one of: none, minimal, low, medium, high, xhigh, max.`
    );
  }
  return normalized;
}

function normalizeArgv(argv) {
  if (argv.length === 1) {
    const [raw] = argv;
    if (!raw || !raw.trim()) {
      return [];
    }
    return splitRawArgumentString(raw);
  }
  return argv;
}

// Thrown by parseCommandInput so main prints usage instead of running the verb.
class HelpRequested extends Error {}

function parseCommandInput(argv, config = {}) {
  const parsed = parseArgs(normalizeArgv(argv), {
    ...config,
    aliasMap: {
      C: "cwd",
      ...(config.aliasMap ?? {})
    }
  });
  // Judged with this verb's own options and aliases: a value an option consumes, or a
  // token after `--`, is data. `adversarial-review --help` used to launch a real review.
  // A single argument is one raw string normalizeArgv split: options and prompt text
  // together. There `--help` counts only before any prompt text ("--fresh --help"),
  // so "why does foo --help crash" stays a prompt.
  const fromRawString = argv.length === 1;
  if (parsed.helpRequested && (!fromRawString || parsed.helpBeforeText)) {
    throw new HelpRequested();
  }
  return { ...parsed, fromRawString, knownOptions: [...(config.valueOptions ?? []), ...(config.booleanOptions ?? [])] };
}

// task and the review verbs read leftover positionals as prompt or focus text, so a
// mistyped option used to become text and the run went ahead without it: `task --backnd
// desktop …` ran on the CLI, with no computer use and no warning. A token that is its own
// argument, or one a raw string carries before any prompt text, was meant as an option.
// One raw string ("why does foo --verbose crash") still keeps an inline flag as text, and
// `--` or the verb's text-file option (--prompt-file, --focus-file) pass any text through.
function rejectMistypedOptions(verb, parsed, textFile = null) {
  const suspect = parsed.unknownOptions.find(({ token, beforeText }) =>
    /^-+[A-Za-z]/.test(token) && (!parsed.fromRawString || beforeText)
  );
  if (!suspect) {
    return;
  }
  const key = suspect.token.replace(/^-+/, "").split("=", 1)[0];
  const guess =
    parsed.knownOptions.find((option) => editDistance(option, key) <= 2) ??
    parsed.knownOptions.find((option) => key.length >= 3 && (option.startsWith(key) || key.startsWith(option)));
  const fileGuess = guess ?? (key.endsWith("-file") ? textFile : null);
  const hint = fileGuess ? ` Did you mean \`--${fileGuess}\`?` : "";
  const textNote = textFile ? ` Text that has to start with a dash goes after \`--\` or in --${textFile}.` : "";
  throw new Error(`\`${verb}\` has no option \`${suspect.token}\`.${hint} Run \`${verb} --help\` for its options.${textNote}`);
}

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

// The job verbs take a job id and nothing free-form, so a leftover `--flag` is an option
// this verb does not have. parseArgs keeps unknown flags as positionals (task's prompt text
// needs that), which here read as a second job id or vanished silently: `wait <id>
// --timeout 590` failed with "accepts exactly one job id". Name the flag instead.
function rejectUnknownOptions(verb, positionals) {
  const unknown = positionals.find((token) => token.startsWith("-") && token !== "-");
  if (!unknown) {
    return;
  }
  const key = unknown.replace(/^-+/, "").split("=", 1)[0];
  const hint = key.startsWith("timeout")
    ? " The wait timeout is `--timeout-ms <ms>`, in milliseconds."
    : "";
  throw new Error(`\`${verb}\` has no option \`${unknown}\`.${hint} Run \`${verb} --help\` for its options.`);
}

function resolveCommandCwd(options = {}) {
  return options.cwd ? path.resolve(process.cwd(), options.cwd) : process.cwd();
}

function resolveCommandWorkspace(options = {}) {
  return resolveWorkspaceRoot(resolveCommandCwd(options));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shorten(text, limit = 96) {
  const normalized = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return "";
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, limit - 3)}...`;
}

function firstMeaningfulLine(text, fallback) {
  const line = String(text ?? "")
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean);
  return line ?? fallback;
}

// Structured failure reason for a failed runner result — surfaced on BOTH the
// foreground --json payload AND the persisted job record (via runTrackedJob), so a
// failed turn never shows a bare "failed" or a success-sounding summary. Non-null on
// failure: a messageless error still yields a definite reason rather than degrading
// to the "<title> finished." summary fallback.
function failureReasonFor(result) {
  if (result.status === 0) {
    return null;
  }
  // A failure can arrive two ways: a standalone `error` notification (→ result.error)
  // or a terminal `turn/completed` carrying `turn.error` (which is NOT copied into
  // result.error). Prefer the most specific real message before the generic fallback.
  return (
    describeTurnError(result.turn?.error) ??
    describeTurnError(result.error, result.stderr) ??
    "Codex ended the turn with a failure but reported no error detail."
  );
}

// Confirm the configured default model (respecting CODEX_DEFAULT_MODEL) is one this
// account/CLI can actually use. model/list needs an authenticated app-server, so skip
// the probe when Codex is missing or logged out — the auth nextStep covers that case.
async function resolveDefaultModelSupport(cwd, defaultModel, codexStatus, authStatus) {
  if (!codexStatus.available || !authStatus.loggedIn) {
    return { checked: false, defaultModel, supported: null, available: [], detail: "requires codex login" };
  }
  const result = await listSupportedModels(cwd);
  if (!result.checked) {
    return { checked: false, defaultModel, supported: null, available: [], detail: result.detail };
  }
  const ids = result.models.map((model) => model.id);
  return {
    checked: true,
    defaultModel,
    supported: ids.includes(defaultModel),
    available: result.models.filter((model) => !model.hidden).map((model) => model.id),
    detail: null
  };
}

async function buildSetupReport(cwd, actionsTaken = []) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const nodeStatus = binaryAvailable("node", ["--version"], { cwd });
  const npmStatus = binaryAvailable("npm", ["--version"], { cwd });
  const codexStatus = getCodexAvailability(cwd);
  const authStatus = await getCodexAuthStatus(cwd);
  const modelStatus = await resolveDefaultModelSupport(cwd, resolveDefaultModel(), codexStatus, authStatus);
  const desktopStatus = await probeDesktop();

  const nextSteps = [];
  if (!codexStatus.available) {
    nextSteps.push("Install Codex with `npm install -g @openai/codex`.");
  }
  // Steer the user to log in whenever they are not authenticated, UNLESS we
  // positively know auth is unnecessary (requiresOpenaiAuth === false). When the
  // account/config read failed, requiresOpenaiAuth is null (unknown) — we must
  // still surface login guidance rather than silently dropping it.
  if (codexStatus.available && !authStatus.loggedIn && authStatus.requiresOpenaiAuth !== false) {
    nextSteps.push("Run `!codex login`.");
    nextSteps.push("If browser login is blocked, retry with `!codex login --device-auth` or `!codex login --with-api-key`.");
  }
  if (modelStatus.checked && !modelStatus.supported) {
    const suggestions = modelStatus.available.slice(0, 5).join(", ");
    nextSteps.push(
      `Codex does not list the default model \`${modelStatus.defaultModel}\` for your account. Run \`codex update\`, or set \`CODEX_DEFAULT_MODEL\` to one you have${suggestions ? `: ${suggestions}` : ""}.`
    );
  }

  return {
    ready: nodeStatus.available && codexStatus.available && authStatus.loggedIn,
    node: nodeStatus,
    npm: npmStatus,
    codex: codexStatus,
    auth: authStatus,
    model: modelStatus,
    sessionRuntime: getSessionRuntimeStatus(process.env, workspaceRoot),
    desktop: desktopStatus,
    actionsTaken,
    nextSteps
  };
}

async function handleSetup(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const finalReport = await buildSetupReport(resolveCommandCwd(options));
  outputResult(options.json ? finalReport : renderSetupReport(finalReport), options.json);
}

// Codex's API rejects inputs over ~1 MB. The adversarial-review prompt inlines
// the collected review content (self-collect diffs + untracked files) verbatim,
// which is otherwise unbounded. Cap the FINAL rendered prompt well under the hard
// limit, truncating only the variable review input on a UTF-8 boundary so a huge
// diff degrades to a truncated-but-valid prompt instead of a hard API failure.
export const MAX_REVIEW_PROMPT_BYTES = 800 * 1024;
const REVIEW_TRUNCATION_NOTICE =
  "\n\n[... review input truncated to fit the Codex input size limit; review the most relevant changes above ...]\n";

export function buildAdversarialReviewPrompt(context, focusText) {
  const template = loadPromptTemplate(ROOT_DIR, "adversarial-review");
  const render = (reviewInput) =>
    interpolateTemplate(template, {
      REVIEW_KIND: "Adversarial Review",
      TARGET_LABEL: context.target.label,
      USER_FOCUS: focusText || "No extra focus provided.",
      REVIEW_COLLECTION_GUIDANCE: context.collectionGuidance,
      REVIEW_INPUT: reviewInput
    });

  const full = render(context.content);
  if (Buffer.byteLength(full, "utf8") <= MAX_REVIEW_PROMPT_BYTES) {
    return full;
  }

  // Reserve room for the template framing (everything except REVIEW_INPUT) and
  // the truncation notice, then fit the review content into what remains.
  const overheadBytes = Buffer.byteLength(render(""), "utf8") + Buffer.byteLength(REVIEW_TRUNCATION_NOTICE, "utf8");
  const contentBudget = Math.max(0, MAX_REVIEW_PROMPT_BYTES - overheadBytes);
  const truncated = `${truncateToByteBudget(context.content, contentBudget)}${REVIEW_TRUNCATION_NOTICE}`;
  const rendered = render(truncated);
  if (Buffer.byteLength(rendered, "utf8") <= MAX_REVIEW_PROMPT_BYTES) {
    return rendered;
  }
  // Final hard backstop: the framing itself (e.g. an oversized USER_FOCUS) can
  // exceed the cap even after REVIEW_INPUT is emptied. Truncate the entire
  // rendered prompt so we never blow the Codex API input limit. This is a no-op
  // on the normal path; here it trims the tail to guarantee a sendable request.
  return truncateToByteBudget(rendered, MAX_REVIEW_PROMPT_BYTES);
}

function ensureCodexAvailable(cwd) {
  const availability = getCodexAvailability(cwd);
  if (!availability.available) {
    throw codexUnavailableError(availability);
  }
}

function buildNativeReviewTarget(target) {
  if (target.mode === "working-tree") {
    return { type: "uncommittedChanges" };
  }

  if (target.mode === "branch") {
    return { type: "baseBranch", branch: target.baseRef };
  }

  return null;
}

function validateNativeReviewRequest(target, focusText) {
  if (focusText.trim()) {
    throw new Error(
      `\`review\` now maps directly to the built-in reviewer and does not support custom focus text. Retry with \`adversarial-review ${focusText.trim()}\` for focused review instructions.`
    );
  }

  const nativeTarget = buildNativeReviewTarget(target);
  if (!nativeTarget) {
    throw new Error("This `review` target is not supported by the built-in reviewer. Retry with `adversarial-review` for custom targeting.");
  }

  return nativeTarget;
}

function renderStatusPayload(report, asJson) {
  return asJson ? report : renderStatusReport(report);
}

function isActiveJobStatus(status) {
  return status === "queued" || status === "running";
}

function getCurrentClaudeSessionId() {
  return readSessionId(process.env);
}

function filterJobsForCurrentClaudeSession(jobs) {
  const sessionId = getCurrentClaudeSessionId();
  if (!sessionId) {
    return jobs;
  }
  return jobs.filter((job) => job.sessionId === sessionId);
}

function findLatestResumableTaskJob(jobs) {
  return (
    jobs.find(
      (job) =>
        (job.jobClass === "task" || job.resumableReview) &&
        job.threadId &&
        job.status !== "queued" &&
        job.status !== "running"
    ) ?? null
  );
}

function coerceMs(value, fallback, floor = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.max(floor, n);
}

function waitExitCode(snapshot) {
  if (snapshot.waitTimedOut) return 10;
  const status = snapshot.job?.status;
  if (status === "completed") return 0;
  if (status === "cancelled") return 2;
  return 1; // failed, or any non-completed terminal state
}

// A timed-out wait prints the same report as a finished one, so say in words that the
// job is still going: `Status: running` plus a non-zero exit reads as a failure.
function renderWaitTimeoutNotice(snapshot) {
  if (!snapshot.waitTimedOut) {
    return "";
  }
  const seconds = Math.round(snapshot.timeoutMs / 1000);
  return (
    `\nWait timed out after ${seconds}s; the job is still ${snapshot.job.status}, not failed. ` +
    `Run \`wait ${snapshot.job.id}\` again to keep waiting.\n`
  );
}

async function waitForSingleJobSnapshot(cwd, reference, options = {}) {
  const timeoutMs = coerceMs(options.timeoutMs, DEFAULT_STATUS_WAIT_TIMEOUT_MS, 0);
  const pollIntervalMs = coerceMs(options.pollIntervalMs, DEFAULT_STATUS_POLL_INTERVAL_MS, 100);
  const allowCrossWorkspace = options.allowCrossWorkspace;
  const deadline = Date.now() + timeoutMs;
  let snapshot = buildSingleJobSnapshot(cwd, reference, { allowCrossWorkspace });

  while (isActiveJobStatus(snapshot.job.status) && Date.now() < deadline) {
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
    snapshot = buildSingleJobSnapshot(cwd, reference, { allowCrossWorkspace });
  }

  return {
    ...snapshot,
    waitTimedOut: isActiveJobStatus(snapshot.job.status),
    timeoutMs
  };
}

async function resolveLatestTrackedTaskThread(cwd, options = {}) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const sessionId = getCurrentClaudeSessionId();
  const jobs = sortJobsNewestFirst(listJobs(workspaceRoot)).filter((job) => job.id !== options.excludeJobId);
  const visibleJobs = filterJobsForCurrentClaudeSession(jobs);
  const activeTask = visibleJobs.find((job) => (job.jobClass === "task" || job.resumableReview) && (job.status === "queued" || job.status === "running"));
  if (activeTask) {
    throw new Error(`Task ${activeTask.id} is still running. Use \`status\` before continuing it.`);
  }

  const trackedTask = findLatestResumableTaskJob(visibleJobs);
  if (trackedTask) {
    return { id: trackedTask.threadId };
  }

  if (sessionId) {
    return null;
  }

  return findLatestTaskThread(workspaceRoot);
}

async function executeReviewRun(request) {
  ensureCodexAvailable(request.cwd);
  ensureGitRepository(request.cwd);

  const target = resolveReviewTarget(request.cwd, {
    base: request.base,
    scope: request.scope
  });
  const focusText = request.focusText?.trim() ?? "";
  const reviewName = request.reviewName ?? "Review";
  if (reviewName === "Review") {
    const reviewTarget = validateNativeReviewRequest(target, focusText);
    const result = await runAppServerReview(request.cwd, {
      target: reviewTarget,
      threadName: buildPersistentTaskThreadName(reviewName),
      model: request.model,
      effort: request.effort,
      onProgress: request.onProgress
    });
    const errorMessage = failureReasonFor(result);
    const payload = {
      review: reviewName,
      target,
      threadId: result.threadId,
      sourceThreadId: result.sourceThreadId,
      codex: {
        status: result.status,
        stderr: result.stderr,
        stdout: result.reviewText,
        reasoning: result.reasoningSummary
      },
      ...(errorMessage ? { errorMessage } : {}),
      ...(result.imageGenerations?.length ? { imageGenerations: result.imageGenerations } : {})
    };
    const rendered = renderNativeReviewResult(
      {
        status: result.status,
        stdout: result.reviewText,
        stderr: result.stderr,
        imageGenerations: result.imageGenerations,
        // The render needs the reason too, or a failed review that still captured
        // review text prints as a finished one. This site never needed the body
        // comparison the other two do (1.6.0 spelled that as a `hadAgentMessage`
        // gate, removed in 1.6.2): reviewText comes only from an exitedReviewMode
        // item, never from the error text, so it can never BE the reason
        // (see renderNativeReviewResult, which checks anyway).
        errorMessage
      },
      { reviewLabel: reviewName, targetLabel: target.label, reasoningSummary: result.reasoningSummary }
    );

    return {
      exitStatus: result.status,
      threadId: result.threadId,
      turnId: result.turnId,
      payload,
      rendered,
      // On failure use the real reason, not the success-sounding "<review> completed."
      summary: firstMeaningfulLine(result.reviewText, errorMessage ?? `${reviewName} completed.`),
      errorMessage,
      jobTitle: `Codex ${reviewName}`,
      jobClass: "review",
      targetLabel: target.label
    };
  }

  const context = collectReviewContext(request.cwd, target);
  const prompt = buildAdversarialReviewPrompt(context, focusText);
  const result = await runAppServerTurn(context.repoRoot, {
    prompt,
    model: request.model,
    effort: request.effort,
    sandbox: "read-only",
    outputSchema: readOutputSchema(REVIEW_SCHEMA),
    persistThread: true,
    archiveAfterTurn: true,
    threadName: buildPersistentTaskThreadName(reviewName),
    onProgress: request.onProgress
  });
  const parsed = parseStructuredOutput(result.finalMessage, {
    status: result.status,
    failureMessage: result.error?.message ?? result.stderr
  });
  const errorMessage = failureReasonFor(result);
  const payload = {
    review: reviewName,
    target,
    threadId: result.threadId,
    context: {
      repoRoot: context.repoRoot,
      branch: context.branch,
      summary: context.summary
    },
    codex: {
      status: result.status,
      stderr: result.stderr,
      stdout: result.finalMessage,
      reasoning: result.reasoningSummary
    },
    result: parsed.parsed,
    rawOutput: parsed.rawOutput,
    parseError: parsed.parseError,
    reasoningSummary: result.reasoningSummary,
    ...(errorMessage ? { errorMessage } : {}),
    ...(result.imageGenerations?.length ? { imageGenerations: result.imageGenerations } : {})
  };

  return {
    exitStatus: result.status,
    threadId: result.threadId,
    turnId: result.turnId,
    payload,
    rendered: renderReviewResult(parsed, {
      reviewLabel: reviewName,
      targetLabel: context.target.label,
      reasoningSummary: result.reasoningSummary,
      imageGenerations: result.imageGenerations,
      // Unconditional, same as executeTaskRun: a turn that returned a VALID review JSON
      // and then died parses cleanly and would otherwise render a clean verdict.
      // `reviewFailureLines` does its own body comparison — a different, narrower check
      // than `renderNativeReviewResult`'s `distinct`, which also weighs stderr — so
      // gating here only prevented that comparison from ever running.
      errorMessage
    }),
    summary: parsed.parsed?.summary ?? parsed.parseError ?? firstMeaningfulLine(result.finalMessage, errorMessage ?? `${reviewName} finished.`),
    // Structured failure reason (same contract as executeTaskRun) so a failed
    // review does not surface as a bare "failed" with an empty result.
    errorMessage,
    jobTitle: `Codex ${reviewName}`,
    jobClass: "review",
    targetLabel: context.target.label
  };
}


async function executeTaskRun(request) {
  const workspaceRoot = resolveWorkspaceRoot(request.cwd);
  ensureCodexAvailable(request.cwd);

  const taskMetadata = buildTaskRunMetadata({
    prompt: request.prompt,
    resumeLast: request.resumeLast
  });

  let resumeThreadId = request.threadId ?? null;
  if (!resumeThreadId && request.resumeLast) {
    const latestThread = await resolveLatestTrackedTaskThread(workspaceRoot, {
      excludeJobId: request.jobId
    });
    if (!latestThread) {
      throw new Error(NO_TASK_THREAD_MESSAGE);
    }
    resumeThreadId = latestThread.id;
  }

  if (!request.prompt && !resumeThreadId) {
    throw new Error("Provide a prompt, a prompt file, piped stdin, or use --resume-last.");
  }

  const runTurn = request.backend === "desktop" ? runDesktopTurn : runAppServerTurn;
  const result = await runTurn(workspaceRoot, {
    resumeThreadId,
    prompt: request.prompt,
    defaultPrompt: resumeThreadId ? DEFAULT_CONTINUE_PROMPT : "",
    model: request.model,
    effort: request.effort,
    sandbox: request.write ? "workspace-write" : "read-only",
    onProgress: request.onProgress,
    persistThread: true,
    archiveAfterTurn: true,
    newThreadVia: request.newThreadVia ?? "cli",
    threadName: resumeThreadId ? null : buildPersistentTaskThreadName(request.prompt || DEFAULT_CONTINUE_PROMPT)
  });

  const rawOutput = typeof result.finalMessage === "string" ? result.finalMessage : "";
  const failureMessage = result.error?.message ?? result.stderr ?? "";
  const errorMessage = failureReasonFor(result);
  const rendered = renderTaskResult(
    {
      rawOutput,
      failureMessage,
      // Pass the structured reason unconditionally. renderTaskResult decides how to
      // state it: it compares the reason against the body and drops to a bare marker
      // when they are the same text, which is the check this used to approximate with
      // `result.hadAgentMessage`. That proxy withheld the reason on exactly the two
      // shapes where nothing else carried it — see renderTaskResult, which also carries
      // the containment ceiling this comparison inherits.
      errorMessage,
      reasoningSummary: result.reasoningSummary,
      imageGenerations: result.imageGenerations
    },
    {
      title: taskMetadata.title,
      jobId: request.jobId ?? null,
      write: Boolean(request.write)
    }
  );
  const payload = {
    status: result.status,
    threadId: result.threadId,
    ...(request.backend === "desktop" ? { backend: "desktop" } : {}),
    rawOutput,
    touchedFiles: result.touchedFiles,
    reasoningSummary: result.reasoningSummary,
    // Foreground `task --json` prints this payload directly — carry the failure
    // reason here too, not only on the persisted record (status/wait/result).
    ...(errorMessage ? { errorMessage } : {}),
    ...(result.imageGenerations?.length ? { imageGenerations: result.imageGenerations } : {})
  };

  return {
    exitStatus: result.status,
    threadId: result.threadId,
    turnId: result.turnId,
    payload,
    rendered,
    summary: firstMeaningfulLine(rawOutput, firstMeaningfulLine(failureMessage, errorMessage ?? `${taskMetadata.title} finished.`)),
    // Structured failure reason so a failed turn surfaces WHY (status/wait/--json),
    // not a bare "failed" with an empty result. See describeTurnError + the finalize
    // in runTrackedJob, which persists this onto the job record.
    errorMessage,
    jobTitle: taskMetadata.title,
    jobClass: "task",
    write: Boolean(request.write)
  };
}

function buildReviewJobMetadata(reviewName, target) {
  return {
    kind: reviewName === "Adversarial Review" ? "adversarial-review" : "review",
    title: reviewName === "Review" ? "Codex Review" : `Codex ${reviewName}`,
    summary: `${reviewName} ${target.label}`
  };
}

function buildTaskRunMetadata({ prompt, resumeLast = false }) {
  const title = resumeLast ? "Codex Resume" : "Codex Task";
  const fallbackSummary = resumeLast ? DEFAULT_CONTINUE_PROMPT : "Task";
  return {
    title,
    summary: shorten(prompt || fallbackSummary)
  };
}

// What to run after a background launch. Verbs and the id only: the caller just ran the
// companion, so it knows the path, and an exact id is found from any checkout under the
// same data dir, which is why a launch with CODEX_COMPANION_DATA says to keep it.
export function followUpHint(jobId, env = process.env) {
  const dataDir = env.CODEX_COMPANION_DATA?.trim();
  // Literal paths, no ${...}: hosts paste this into ssh quotes and script template strings.
  const companion = `"${process.execPath}" "${fileURLToPath(import.meta.url)}"`;
  const waitFile = path.join(os.tmpdir(), `codex-wait-${jobId}.out`);
  const resultFile = path.join(os.tmpdir(), `codex-result-${jobId}.md`);
  return (
    `Nothing announces the end of this job. In this same turn, run this as one background shell command: ` +
    `\`${dataDir ? `export CODEX_COMPANION_DATA="${dataDir}"; ` : ""}code=0; ${companion} wait ${jobId} --timeout-ms 1800000 > "${waitFile}" || code=$?; ` +
    `[ "$code" -eq 10 ] || ${companion} result ${jobId} > "${resultFile}" 2>&1; echo "wait exit: $code"\`. ` +
    `Exit 10 means it is still running (not a failure), so run it again; ` +
    `any other code means it ended (0 done, 1 failed, 2 cancelled): ` +
    `read the whole result file, which holds the answer or the reason it failed. ` +
    `Do not poll job files or pipe output into head or tail.` +
    (dataDir ? ` Keep CODEX_COMPANION_DATA=${dataDir} set for every later verb.` : "")
  );
}

export function renderQueuedTaskLaunch(payload) {
  // Human line + a machine-readable sentinel so a consumer scanning stdout can
  // reliably detect the dispatch and capture the job id without parsing prose.
  return (
    `${payload.title} started in the background as ${payload.jobId}.\n` +
    `${followUpHint(payload.jobId)}\n` +
    `[[codex-task status=dispatched id=${payload.jobId}]]\n`
  );
}

function getJobKindLabel(kind, jobClass) {
  if (kind === "adversarial-review") {
    return "adversarial-review";
  }
  return jobClass === "review" ? "review" : "rescue";
}

function createCompanionJob({ prefix, kind, title, workspaceRoot, jobClass, summary, write = false }) {
  return createJobRecord({
    id: generateJobId(prefix),
    kind,
    kindLabel: getJobKindLabel(kind, jobClass),
    title,
    workspaceRoot,
    jobClass,
    summary,
    write
  });
}

function createTrackedProgress(job, options = {}) {
  const logFile = options.logFile ?? createJobLogFile(job.workspaceRoot, job.id, job.title);
  return {
    logFile,
    progress: createProgressReporter({
      stderr: Boolean(options.stderr),
      logFile,
      onEvent: createJobProgressUpdater(job.workspaceRoot, job.id)
    })
  };
}

function buildTaskJob(workspaceRoot, taskMetadata, write, backend = "cli") {
  const job = createCompanionJob({
    prefix: "task",
    kind: "task",
    title: taskMetadata.title,
    workspaceRoot,
    jobClass: "task",
    summary: taskMetadata.summary,
    write
  });
  // Cancel, the watchdog and the hard timeout read this to stop a desktop turn in the
  // app instead of on the broker.
  return backend === "desktop" ? { ...job, backend } : job;
}

function buildTaskRequest({ cwd, model, effort, prompt, write, resumeLast, jobId, expected, backend = "cli", threadId = null, newThreadVia = "cli" }) {
  return {
    ...(newThreadVia === "app" && { newThreadVia }),
    cwd,
    model,
    effort,
    prompt,
    write,
    resumeLast,
    jobId,
    backend,
    ...(threadId && { threadId }),
    ...(expected != null && { expected })
  };
}

const TASK_BACKENDS = new Set(["auto", "cli", "desktop"]);

// How a NEW desktop task gets its thread: "cli" (a one-line bootstrap turn, no UI) or
// "app" (the app's own new chat: deep link + one Enter keypress in its window).
export function resolveNewThreadVia(requested, env = process.env) {
  const value = requested ?? env.CODEX_COMPANION_NEW_THREAD_VIA ?? "cli";
  if (value !== "cli" && value !== "app") {
    throw new Error(`Unknown --new-thread-via ${value}. Use cli or app.`);
  }
  return value;
}
const THREAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// auto keeps today's behaviour (the CLI) unless the target thread is already open in
// the Codex desktop app — there the CLI cannot resume it anyway (the app holds the
// thread's single-writer lock), so the follow-up goes to the app.
export async function resolveTaskBackend(requested, threadId, deps = {}) {
  const backend = requested ?? process.env.CODEX_COMPANION_BACKEND ?? "auto";
  if (!TASK_BACKENDS.has(backend)) {
    throw new Error(`Unknown --backend ${backend}. Use auto, cli, or desktop.`);
  }
  if (backend === "cli") {
    return "cli";
  }
  if (backend === "desktop") {
    const probe = await (deps.probeDesktop ?? probeDesktop)();
    if (!probe.available) {
      throw new Error(`${probe.detail} Start the Codex desktop app, or use --backend cli.`);
    }
    return "desktop";
  }
  return threadId && (await (deps.isThreadOwnedByDesktop ?? isThreadOwnedByDesktop)(threadId)) ? "desktop" : "cli";
}

// Reviews created by older versions have no persistent thread.
const NO_TASK_THREAD_MESSAGE =
  "No previous Codex task thread was found for this repository. For an older ephemeral review, " +
  "start a fresh `task` whose prompt restates the findings to act on.";

function readTaskPrompt(cwd, options, positionals) {
  if (options["prompt-file"]) {
    return fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8");
  }

  const positionalPrompt = positionals.join(" ");
  return positionalPrompt || readStdinIfPiped();
}

// Focus text is often a paragraph full of code spans; a file keeps the shell out of it.
function readReviewFocus(cwd, options, positionals) {
  const inline = positionals.join(" ").trim();
  if (options["focus-file"] === undefined) {
    return inline;
  }
  if (!String(options["focus-file"]).trim()) {
    throw new Error("--focus-file needs a path (an unset variable leaves it empty).");
  }
  if (inline) {
    throw new Error("Pass either --focus-file or inline focus text, not both.");
  }
  const focus = fs.readFileSync(path.resolve(cwd, options["focus-file"]), "utf8").trim();
  if (!focus) {
    throw new Error(`--focus-file ${options["focus-file"]} is empty: write the focus into it, or drop the flag.`);
  }
  return focus;
}

function requireTaskRequest(prompt, resumeLast) {
  if (!prompt && !resumeLast) {
    throw new Error("Provide a prompt, a prompt file, piped stdin, or use --resume-last.");
  }
}

async function runForegroundCommand(job, runner, options = {}) {
  const { logFile, progress } = createTrackedProgress(job, {
    logFile: options.logFile,
    stderr: !options.json
  });
  const execution = await runTrackedJob(job, () => runner(progress), { logFile });
  outputResult(options.json ? execution.payload : execution.rendered, options.json);
  if (execution.exitStatus !== 0) {
    process.exitCode = execution.exitStatus;
  }
  return execution;
}

function spawnDetachedTaskWorker(cwd, jobId, logFile = null, deps = {}) {
  const spawnImpl = deps.spawnImpl ?? spawn;
  const openLog = deps.openLog ?? ((p) => fs.openSync(p, "a"));
  const closeLog = deps.closeLog ?? ((fd) => fs.closeSync(fd));
  const scriptPath = path.join(ROOT_DIR, "scripts", "codex-companion.mjs");

  // Inherit the detached worker's stderr into the job log so a crash stack (the
  // app-server dispatch guard's diagnostic, or the crash-net's final log line) is
  // preserved in background mode — previously stdio:"ignore" sent it to /dev/null,
  // exactly the forensics we want under daily Codex churn. Best effort: fall back
  // to "ignore" if the log cannot be opened.
  let stderrTarget = "ignore";
  let logFd = null;
  if (logFile) {
    try {
      logFd = openLog(logFile);
      stderrTarget = logFd;
    } catch {
      stderrTarget = "ignore";
      logFd = null;
    }
  }

  let child;
  try {
    child = spawnImpl(process.execPath, [scriptPath, "task-worker", "--cwd", cwd, "--job-id", jobId], {
      cwd,
      env: process.env,
      detached: true,
      stdio: ["ignore", "ignore", stderrTarget],
      windowsHide: true
    });
  } finally {
    if (logFd !== null) {
      try {
        closeLog(logFd); // the child inherited the fd; the parent no longer needs its copy
      } catch {
        // already closed / never opened
      }
    }
  }

  child.unref();
  return child;
}

function spawnWatchdog(cwd, jobId, logFile = null, deps = {}) {
  const spawnImpl = deps.spawnImpl ?? spawn;
  const openLog = deps.openLog ?? ((p) => fs.openSync(p, "a"));
  const closeLog = deps.closeLog ?? ((fd) => fs.closeSync(fd));
  const scriptPath = path.join(ROOT_DIR, "scripts", "codex-watchdog.mjs");

  // Route the detached watchdog's stderr into the job log, mirroring the worker: the
  // watchdog is the sole actor that recovers a hung/dead background turn, so a crash
  // stack or diagnostic from it is exactly the forensics we want preserved rather than
  // sent to /dev/null by stdio:"ignore". Best effort: fall back to "ignore".
  let stderrTarget = "ignore";
  let logFd = null;
  if (logFile) {
    try {
      logFd = openLog(logFile);
      stderrTarget = logFd;
    } catch {
      stderrTarget = "ignore";
      logFd = null;
    }
  }

  let child;
  try {
    child = spawnImpl(process.execPath, [scriptPath, "--cwd", cwd, "--job", jobId], {
      cwd,
      env: process.env,
      detached: true,
      stdio: ["ignore", "ignore", stderrTarget],
      windowsHide: true
    });
  } finally {
    // Close the parent's copy of the inherited fd even if the spawn threw, so a failed
    // launch never leaks the log fd.
    if (logFd !== null) {
      try {
        closeLog(logFd);
      } catch {
        // already closed / never opened
      }
    }
  }

  child.unref();
  return child;
}

function enqueueBackgroundTask(cwd, job, request, deps = {}) {
  const spawnWorker = deps.spawnWorker ?? spawnDetachedTaskWorker;
  const launchWatchdog = deps.spawnWatchdog ?? spawnWatchdog;
  const { logFile } = createTrackedProgress(job);
  appendLogLine(logFile, "Queued for background execution.");

  const child = spawnWorker(cwd, job.id, logFile);
  // D: stamp a deadline at enqueue so the watchdog can reap a job whose worker dies/wedges
  // BEFORE it ever promotes queued->running (a queued record had no timeoutAt, so
  // missedOwnDeadline never tripped and a reachable broker kept it HEALTHY forever).
  // runTrackedJob resets timeoutAt fresh on promotion, so this only bounds the queued phase.
  const timeoutMs = resolveJobTimeoutMs();
  const queuedRecord = {
    ...job,
    status: "queued",
    phase: "queued",
    pid: child.pid ?? null,
    logFile,
    request,
    timeoutAt: new Date(Date.now() + timeoutMs).toISOString(),
    timeoutMs,
    // Background jobs are designed to outlive the dispatching session/turn (e.g. a
    // subagent-dispatched --background rescue). SessionEnd cleanup must not reap them.
    background: true
  };
  writeJobFile(job.workspaceRoot, job.id, queuedRecord);
  upsertJob(job.workspaceRoot, queuedRecord);

  // Launch the detached liveness watchdog so a hung or dead background turn is
  // reconciled to a terminal state (and a .done signal written) even when no
  // one polls status. Best effort: a watchdog spawn failure must never
  // block the actual task launch.
  try {
    launchWatchdog(cwd, job.id, logFile);
  } catch {
    appendLogLine(logFile, "Warning: liveness watchdog failed to start.");
  }

  const signalFile = resolveJobDoneFile(job.workspaceRoot, job.id);
  return {
    payload: {
      jobId: job.id,
      status: "queued",
      title: job.title,
      summary: job.summary,
      // The launch line is the caller's one look before the job runs: the checkout it will
      // run in (a review from the main checkout instead of the worktree meant reviewed the
      // wrong branch) and, for the app, the backend, so no `sleep; status` is needed. Only a
      // new run is known to start there: a continued thread can keep the folder it was
      // started in (an app continuation sends no cwd, a thread still loaded in a broker
      // ignores the resume's cwd, and --resume-last can pick a thread another checkout
      // started), so a continuation promises no checkout.
      ...(request.threadId ? {} : { workspaceRoot: job.workspaceRoot }),
      ...(job.backend ? { backend: job.backend } : {}),
      logFile,
      // Hosts that never loaded the skill copied the old `signalFile` from here into
      // `until [ -f … ]` loops (no exit status, no check-in, killed at the Bash ceiling) and
      // piped `result` into head/tail. The launch line is the one output every caller reads,
      // so it says how to follow the job. Kept last: a launch cut by `| tail` still shows it.
      next: followUpHint(job.id)
    },
    logFile,
    signalFile
  };
}

async function handleReviewCommand(argv, config) {
  const parsed = parseCommandInput(argv, {
    valueOptions: [
      "base", "scope", "model", "effort", "cwd", "expected-worktree", "expected-branch", "expected-base",
      // The built-in review takes no focus, so only adversarial-review reads one from a file.
      ...(config.textFile ? [config.textFile] : [])
    ],
    booleanOptions: ["json", "background", "wait"],
    aliasMap: {
      m: "model"
    }
  });
  rejectMistypedOptions(config.verb, parsed, config.textFile);
  const { options, positionals } = parsed;

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected });
  const focusText = readReviewFocus(cwd, options, positionals);
  const target = resolveReviewTarget(cwd, {
    base: options.base,
    scope: options.scope
  });

  config.validateRequest?.(target, focusText);
  const metadata = buildReviewJobMetadata(config.reviewName, target);
  const model = normalizeRequestedModel(options.model);
  const effort = normalizeReasoningEffort(options.effort);
  const job = createCompanionJob({
    prefix: "review",
    kind: metadata.kind,
    title: metadata.title,
    workspaceRoot,
    jobClass: "review",
    summary: metadata.summary
  });
  job.resumableReview = true;
  const request = {
    kind: "review",
    cwd,
    base: options.base,
    scope: options.scope,
    model,
    effort,
    focusText,
    reviewName: config.reviewName,
    jobId: job.id,
    ...(expected != null && { expected })
  };

  if (options.background) {
    ensureCodexAvailable(cwd);
    ensureGitRepository(cwd);
    const { payload } = enqueueBackgroundTask(cwd, job, request);
    outputCommandResult(payload, renderQueuedTaskLaunch(payload), options.json);
    return;
  }

  await runForegroundCommand(
    job,
    (progress) =>
      executeReviewRun({
        ...request,
        onProgress: progress
      }),
    { json: options.json }
  );
}

async function handleReview(argv) {
  return handleReviewCommand(argv, {
    verb: "review",
    reviewName: "Review",
    validateRequest: validateNativeReviewRequest
  });
}

async function handleTask(argv) {
  const parsed = parseCommandInput(argv, {
    valueOptions: ["model", "effort", "cwd", "prompt-file", "backend", "thread", "new-thread-via", "expected-worktree", "expected-branch", "expected-base"],
    // "wait" is accepted and discarded (as in handleReviewCommand): an unrecognised
    // --flag becomes a positional, and positionals ARE the prompt — so a forwarded
    // `--wait` would otherwise be sent to Codex as part of the prompt text.
    booleanOptions: ["json", "write", "resume-last", "resume", "fresh", "background", "wait"],
    aliasMap: {
      m: "model"
    }
  });
  rejectMistypedOptions("task", parsed, "prompt-file");
  const { options, positionals } = parsed;

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected });
  const model = normalizeRequestedModel(options.model);
  const effort = normalizeReasoningEffort(options.effort);
  const prompt = readTaskPrompt(cwd, options, positionals);

  const resumeLast = Boolean(options["resume-last"] || options.resume);
  const fresh = Boolean(options.fresh);
  if (resumeLast && fresh) {
    throw new Error("Choose either --resume/--resume-last or --fresh.");
  }
  const explicitThread = options.thread ? String(options.thread).trim() : null;
  if (explicitThread && !THREAD_ID_PATTERN.test(explicitThread)) {
    throw new Error(`--thread expects a Codex thread id (a UUID), got ${explicitThread}.`);
  }
  if (explicitThread && (resumeLast || fresh)) {
    throw new Error("--thread already names the thread to continue; drop --resume-last/--resume/--fresh.");
  }
  const write = Boolean(options.write);
  const taskMetadata = buildTaskRunMetadata({
    prompt,
    resumeLast: resumeLast || Boolean(explicitThread)
  });
  // Resolve the follow-up thread here, not in the worker, so the backend choice (and the
  // job's backend field that cancel/watchdog read) is fixed before the job exists.
  const threadId = explicitThread ?? (resumeLast ? (await resolveLatestTrackedTaskThread(workspaceRoot))?.id ?? null : null);
  if (resumeLast && !threadId) {
    throw new Error(NO_TASK_THREAD_MESSAGE);
  }
  const backend = await resolveTaskBackend(options.backend, threadId);
  const newThreadVia = resolveNewThreadVia(options["new-thread-via"]);

  if (options.background) {
    ensureCodexAvailable(cwd);
    requireTaskRequest(prompt, resumeLast || Boolean(explicitThread));

    const job = buildTaskJob(workspaceRoot, taskMetadata, write, backend);
    const request = buildTaskRequest({
      cwd,
      model,
      effort,
      prompt,
      write,
      resumeLast,
      jobId: job.id,
      expected,
      backend,
      threadId,
      newThreadVia
    });
    const { payload } = enqueueBackgroundTask(cwd, job, request);
    outputCommandResult(payload, renderQueuedTaskLaunch(payload), options.json);
    return;
  }

  const job = buildTaskJob(workspaceRoot, taskMetadata, write, backend);
  await runForegroundCommand(
    job,
    (progress) =>
      executeTaskRun({
        cwd,
        model,
        effort,
        prompt,
        write,
        resumeLast,
        jobId: job.id,
        backend,
        threadId,
        newThreadVia,
        onProgress: progress
      }),
    { json: options.json }
  );
}

async function handleTaskWorker(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd", "job-id"]
  });

  if (!options["job-id"]) {
    throw new Error("Missing required --job-id for task-worker.");
  }

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  // The parent spawns this worker before it writes the job file (see enqueueBackgroundTask);
  // bounded-wait for that write rather than hard-throwing if we win the bootstrap race.
  const storedJob = await readStoredJobWithRetry(workspaceRoot, options["job-id"]);
  if (!storedJob) {
    throw new Error(`No stored job found for ${options["job-id"]}.`);
  }

  const request = storedJob.request;
  if (!request || typeof request !== "object") {
    throw new Error(`Stored job ${options["job-id"]} is missing its task request payload.`);
  }

  // B1b: background task-worker re-verifies the expected-worktree contract from the
  // stored request. assertWorktreeAlignment is a no-op when request.expected is absent.
  assertWorktreeAlignment({ cwd, expected: request.expected });

  const { logFile, progress } = createTrackedProgress(
    {
      ...storedJob,
      workspaceRoot
    },
    {
      logFile: storedJob.logFile ?? null
    }
  );
  const run = request.kind === "review" ? executeReviewRun : executeTaskRun;
  await runTrackedJob(
    {
      ...storedJob,
      workspaceRoot,
      logFile
    },
    () =>
      run({
        ...request,
        onProgress: progress
      }),
    { logFile }
  );
}

async function handleStatus(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "timeout-ms", "poll-interval-ms", "expected-worktree", "expected-branch", "expected-base"],
    booleanOptions: ["json", "all", "wait"]
  });
  rejectUnknownOptions("status", positionals);

  const cwd = resolveCommandCwd(options);
  const expected = parseExpectedTriplet(options);
  // C4: assert the worktree BEFORE any job lookup — passing the triplet must GUARD
  // (not merely disable the cross-workspace fallback), else the host believes it is
  // guarded while we operate on the current cwd's workspace in the wrong worktree.
  assertWorktreeAlignment({ cwd, expected });
  const reference = positionals[0] ?? "";
  if (reference) {
    const snapshot = options.wait
      ? await waitForSingleJobSnapshot(cwd, reference, {
          timeoutMs: options["timeout-ms"],
          pollIntervalMs: options["poll-interval-ms"],
          allowCrossWorkspace: !expected
        })
      : buildSingleJobSnapshot(cwd, reference, { allowCrossWorkspace: !expected });
    outputCommandResult(snapshot, renderJobStatusReport(snapshot.job) + renderWaitTimeoutNotice(snapshot), options.json);
    return;
  }

  if (options.wait) {
    throw new Error("`status --wait` requires a job id.");
  }

  const report = buildStatusSnapshot(cwd, { all: options.all });
  outputResult(renderStatusPayload(report, options.json), options.json);
}

async function handleWait(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "timeout-ms", "poll-interval-ms", "expected-worktree", "expected-branch", "expected-base"],
    booleanOptions: ["json"]
  });
  rejectUnknownOptions("wait", positionals);

  const cwd = resolveCommandCwd(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected }); // C4: assert-before-query (see handleStatus)
  const reference = positionals[0] ?? "";
  if (!reference) {
    throw new Error("`wait` requires a job id. Run `status` to list active jobs, then pass one (e.g. `wait <job-id>`).");
  }
  if (positionals.length !== 1) {
    throw new Error("`wait` accepts exactly one job id.");
  }

  const snapshot = await waitForSingleJobSnapshot(cwd, reference, {
    timeoutMs: options["timeout-ms"],
    pollIntervalMs: options["poll-interval-ms"],
    allowCrossWorkspace: !expected
  });
  outputCommandResult(snapshot, renderJobStatusReport(snapshot.job) + renderWaitTimeoutNotice(snapshot), options.json);
  process.exitCode = waitExitCode(snapshot);
}

function handleResult(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "expected-worktree", "expected-branch", "expected-base"],
    booleanOptions: ["json"]
  });
  rejectUnknownOptions("result", positionals);

  const cwd = resolveCommandCwd(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected }); // C4: assert-before-query (see handleStatus)
  const reference = positionals[0] ?? "";
  const resolved = resolveResultJob(cwd, reference, { allowCrossWorkspace: !expected });
  const { job } = resolved;
  const storedJob = resolved.storedJob ?? readStoredJob(resolved.workspaceRoot, job.id);
  const payload = {
    job,
    storedJob
  };

  outputCommandResult(payload, renderStoredJobResult(job, storedJob), options.json);
}

function handleTaskResumeCandidate(argv) {
  const { options } = parseCommandInput(argv, {
    valueOptions: ["cwd"],
    booleanOptions: ["json"]
  });

  const cwd = resolveCommandCwd(options);
  const workspaceRoot = resolveCommandWorkspace(options);
  const sessionId = getCurrentClaudeSessionId();
  const jobs = filterJobsForCurrentClaudeSession(sortJobsNewestFirst(listJobs(workspaceRoot)));
  const candidate = findLatestResumableTaskJob(jobs);

  const payload = {
    available: Boolean(candidate),
    sessionId,
    candidate:
      candidate == null
        ? null
        : {
            id: candidate.id,
            status: candidate.status,
            title: candidate.title ?? null,
            summary: candidate.summary ?? null,
            threadId: candidate.threadId,
            completedAt: candidate.completedAt ?? null,
            updatedAt: candidate.updatedAt ?? null
          }
  };

  const rendered = candidate
    ? `Resumable task found: ${candidate.id} (${candidate.status}).\n`
    : "No resumable task found for this session.\n";
  outputCommandResult(payload, rendered, options.json);
}

async function handleCancel(argv) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "expected-worktree", "expected-branch", "expected-base"],
    booleanOptions: ["json"]
  });
  rejectUnknownOptions("cancel", positionals);

  const cwd = resolveCommandCwd(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected }); // C4: assert-before-query — never cancel a job in the wrong worktree
  const reference = positionals[0] ?? "";
  const { workspaceRoot, job, crossWorkspace } = resolveCancelableJob(cwd, reference, {
    env: process.env,
    allowCrossWorkspace: !expected
  });
  // A job found in another checkout runs on that checkout's broker session.
  const jobCwd = crossWorkspace ? workspaceRoot : cwd;
  const existing = readStoredJob(workspaceRoot, job.id) ?? {};
  // Turn identity now lives in events.ndjson (Option A: progress -> events), not the
  // per-job record, so recover the current ids from there for the turn interrupt.
  const { threadId, turnId, brokerEndpoint } = readCurrentTurnIdentity(resolveStateDir(workspaceRoot), job.id);

  const completedAt = nowIso();
  const cancelPatch = {
    status: "cancelled",
    phase: "cancelled",
    pid: null,
    completedAt,
    cancelledAt: completedAt,
    errorMessage: "Cancelled by user."
  };

  // C1: claim the terminal transition FIRST, then signal — only the CAS winner may
  // signal/kill. A loser (the worker finalized the job itself during/just before
  // this) must NOT touch the process: its pid may already be recycled to an unrelated
  // process. Routing the write through the CAS also means a job that finalized itself
  // is not clobbered back to "cancelled" (first terminal writer wins, consistent with
  // the runner, watchdog, and dead-PID reconcile). Mirrors shared cancelJob.
  const result = applyJobPatchIfActive(workspaceRoot, job.id, () => cancelPatch);

  // A vanished per-job file (stored===null) is NOT recreated: the shared finalizeJob
  // refuses to resurrect a removed job, and an active job's record is never pruned
  // (pruneJobs keeps all active), so a missing record means external deletion that
  // stays gone. cancel simply loses in that case (first terminal writer wins).
  const finalizedAsCancelled = result.applied;
  // On CAS loss the job was finalized by someone else (worker/watchdog/another cancel).
  // result.stored is the pre-claim snapshot — still "running"/"queued" — so reporting it
  // would mis-state a finished job as active. Read the terminal.lock as authority first
  // (R1), then fall back to the legacy index, then to "cancelled".
  const finalStatus = finalizedAsCancelled
    ? "cancelled"
    : resolveAuthoritativeStatus(resolveStateDir(workspaceRoot), job.id) ??
      indexedTerminalStatus(workspaceRoot, job.id) ??
      "cancelled";

  let interrupt = { attempted: false, interrupted: false };
  if (finalizedAsCancelled) {
    appendLogLine(job.logFile, "Cancelled by user.");

    // We own the terminal transition — now reap. Best-effort interrupt the Codex turn,
    // then signal the worker using the PER-JOB pid the CAS just read
    // (result.stored.pid) — authoritative over the index snapshot's job.pid, which can
    // be stale or absent. Only signal a pid still alive (never a recycled one).
    interrupt = await interruptAppServerTurn(jobCwd, { threadId, turnId, brokerEndpoint, ...((existing.backend ?? job.backend) ? { backend: existing.backend ?? job.backend } : {}) });
    if (interrupt.interrupted) {
      appendLogLine(job.logFile, `Requested Codex turn interrupt for ${turnId} on ${threadId}.`);
    } else if (interrupt.attempted) {
      appendLogLine(job.logFile, `Codex turn interrupt failed${interrupt.detail ? `: ${interrupt.detail}` : "."}`);
    } else if (interrupt.detail) {
      // A no-op is not a failure — say which precondition was missing instead of
      // dropping it (no broker session recorded, no turn identity, no Codex CLI).
      appendLogLine(job.logFile, `Codex turn interrupt skipped: ${interrupt.detail}`);
    }

    // Per-job pid is authoritative; fall back to the index snapshot's pid only when
    // the per-job record carries none (mirrors shared cancelJob's `…?.pid ?? job.pid`).
    const killPid = result.stored?.pid ?? existing.pid ?? job.pid ?? null;
    if (Number.isInteger(killPid) && killPid > 0 && isProcessAlive(killPid)) {
      terminateProcessTree(killPid);
    }

    // Terminal signal so a monitor waiting on <jobId>.done wakes after a user
    // cancellation (the watchdog also exits on terminal state, so it cannot
    // backfill this signal). Skipped when the CAS lost to an existing terminal
    // state — that actor already wrote the authoritative signal.
    writeCompletionSignalFile(workspaceRoot, job.id, {
      status: "cancelled",
      reason: "Cancelled by user."
    });
  }

  const nextJob = { ...job, ...cancelPatch, status: finalStatus };
  const payload = {
    jobId: job.id,
    status: finalStatus,
    title: job.title,
    turnInterruptAttempted: interrupt.attempted,
    turnInterrupted: interrupt.interrupted
  };

  outputCommandResult(payload, renderCancelReport(nextJob), options.json);
}

const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled"]);

// Poll-and-tail loop for attach: emit new log bytes, and once the job
// reaches a terminal status do one final flush and exit. Fully seam-injectable
// (readChunk/readStatus/sleep/write) for deterministic tests; maxPolls is a
// safety bound so a never-terminal job can't loop forever.
export async function streamJobLog(deps = {}) {
  const readChunk = deps.readChunk ?? (() => "");
  const readStatus = deps.readStatus ?? (() => null);
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const pollIntervalMs = deps.pollIntervalMs ?? 500;
  const maxPolls = deps.maxPolls ?? Number.POSITIVE_INFINITY;
  // If the per-job record can't be read (pruned by MAX_JOBS eviction, or resolved
  // to the wrong state dir), readStatus returns null. Give up after a bounded run
  // of consecutive nulls so the tail degrades to a clean stop instead of looping
  // forever. A readable status resets the run.
  const maxConsecutiveNullStatus = deps.maxConsecutiveNullStatus ?? 20;

  let polls = 0;
  let nullStatusRun = 0;
  for (;;) {
    const chunk = readChunk();
    if (chunk) {
      write(chunk);
    }
    const status = readStatus();
    if (status && TERMINAL_JOB_STATUSES.has(status)) {
      const tail = readChunk();
      if (tail) {
        write(tail);
      }
      return status;
    }
    if (status == null) {
      nullStatusRun += 1;
      if (nullStatusRun >= maxConsecutiveNullStatus) {
        return null;
      }
    } else {
      nullStatusRun = 0;
    }
    polls += 1;
    if (polls >= maxPolls) {
      return status;
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * Returns a readChunk() closure that reads newly-appended bytes from logFile
 * and decodes them through a single persistent StringDecoder so multibyte
 * codepoints that straddle a poll boundary are reassembled correctly.
 *
 * @param {string} logFile  absolute path to the log file
 * @returns {{ readChunk: () => string, flush: () => string }}
 */
export function makeUtf8LogReader(logFile) {
  const decoder = new StringDecoder("utf8");
  let offset = 0;
  function readChunk() {
    try {
      const buf = fs.readFileSync(logFile);
      if (buf.length <= offset) return "";
      const slice = buf.subarray(offset);
      offset = buf.length;
      return decoder.write(slice);
    } catch {
      return ""; // log not created yet / transient read error — try again next poll
    }
  }
  function flush() {
    return decoder.end();
  }
  return { readChunk, flush };
}

// Pure read-path derivation of a job's log file. state.mjs's resolveJobLogFile mkdirs
// (it shares ensureJobDir with resolveJobFile), so using it to READ a log re-creates a
// jobs/<id>/ dir a concurrent prune just removed — an empty dir with no terminal.lock is
// invisible to both the orphan sweep and the job list, so it leaks forever. The log sits
// beside job.json in the directory-per-job layout, so the pure jobFilePath twin gives it.
// (The natural home is state.mjs next to jobFilePath; this lane does not own that file.)
const pureJobLogPath = (workspaceRoot, jobId) =>
  path.join(path.dirname(jobFilePath(workspaceRoot, jobId)), "log");

export async function handleAttach(argv, deps = {}) {
  const { options, positionals } = parseCommandInput(argv, {
    valueOptions: ["cwd", "poll-interval-ms", "expected-worktree", "expected-branch", "expected-base"],
    // `logs --follow` hands its argv here; attach always follows, so the flag is a no-op.
    booleanOptions: ["json", "follow"]
  });
  rejectUnknownOptions("attach", positionals);
  const cwd = resolveCommandCwd(options);
  const expected = parseExpectedTriplet(options);
  assertWorktreeAlignment({ cwd, expected }); // C4: assert-before-query (see handleStatus)
  const reference = positionals.join(" ").trim() || null;

  // Resolve the job: an explicit reference (local, then cross-workspace via
  // buildSingleJobSnapshot's fallback), else the newest still-active job in the
  // current workspace.
  let workspaceRoot;
  let jobId;
  let logFile;
  let statusStateDir;
  let jobTimeoutMs;
  if (reference) {
    const snapshot = buildSingleJobSnapshot(cwd, reference, { allowCrossWorkspace: !expected });
    workspaceRoot = snapshot.workspaceRoot;
    jobId = snapshot.job.id;
    jobTimeoutMs = snapshot.job.timeoutMs;
    // For a cross-workspace hit, read from the job's PHYSICAL state dir;
    // re-deriving from workspaceRoot can resolve to a different (missing) path.
    statusStateDir = snapshot.stateDir ?? resolveStateDir(workspaceRoot);
    const statusFile = snapshot.stateDir
      ? resolveJobFileInStateDir(snapshot.stateDir, jobId)
      : jobFilePath(workspaceRoot, jobId);
    // Derive the log from the SAME per-job dir as the resolved job.json (a pure
    // join, no mkdir) so a record missing logFile never re-derives a wrong dir
    // under the current workspace root (directory-per-job: log sits beside job.json).
    logFile = snapshot.job.logFile ?? path.join(path.dirname(statusFile), "log");
  } else {
    workspaceRoot = resolveCommandWorkspace(options);
    const active = sortJobsNewestFirst(listJobs(workspaceRoot)).find(
      (job) => job.status === "queued" || job.status === "running"
    );
    if (!active) {
      throw new Error("No active Codex job to attach to. Run `status` to inspect known jobs.");
    }
    jobId = active.id;
    jobTimeoutMs = active.timeoutMs;
    logFile = active.logFile ?? pureJobLogPath(workspaceRoot, jobId);
    statusStateDir = resolveStateDir(workspaceRoot);
  }

  const { readChunk: defaultReadChunk } = makeUtf8LogReader(logFile);
  const readChunk = deps.readChunk ?? defaultReadChunk;
  const readStatus =
    deps.readStatus ??
    (() => {
      try {
        // R1: read the AUTHORITATIVE status (terminal.lock over a stale-running
        // job.json), not raw job.json.status. A markJobRunning-vs-finalizeJob race
        // can leave job.json "running" after a finalize won the lock; reading raw
        // status would tail a finished job until maxPolls (past the job hard cap).
        return resolveAuthoritativeStatus(statusStateDir, jobId) ?? null;
      } catch {
        return null;
      }
    });

  const requestedIntervalMs = Number(options["poll-interval-ms"]);
  const pollIntervalMs = deps.pollIntervalMs ?? (Number.isFinite(requestedIntervalMs) && requestedIntervalMs > 0 ? requestedIntervalMs : 500);
  return streamJobLog({
    readChunk,
    readStatus,
    sleep: deps.sleep,
    write: deps.write,
    pollIntervalMs,
    // Finite production ceiling (past the job's own hard cap) so a job that
    // never reaches a readable terminal state can't tail forever, while a healthy
    // long job is still followed to its own terminal state, not cut off early.
    maxPolls: deps.maxPolls ?? defaultFollowMaxPolls(pollIntervalMs, jobTimeoutMs),
    maxConsecutiveNullStatus: deps.maxConsecutiveNullStatus
  });
}

// Headroom past the job's hard cap before `logs --follow` gives up on a job whose
// status never turns terminal; the hard-cap timer finalizes the record well within it.
const FOLLOW_HEADROOM_MS = 5 * 60 * 1000;

// Poll budget for `logs --follow`: covers the job's hard cap plus headroom, so the
// ceiling tracks DEFAULT_JOB_TIMEOUT_MS and CODEX_JOB_TIMEOUT_MS instead of a fixed count.
export function defaultFollowMaxPolls(pollIntervalMs, jobTimeoutMs) {
  const capMs = Number.isFinite(jobTimeoutMs) && jobTimeoutMs > 0 ? jobTimeoutMs : resolveJobTimeoutMs();
  // `--poll-interval-ms -5` gets past the caller's `|| 500`; a non-positive interval would
  // make this negative (give up at once) or Infinity.
  const intervalMs = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 500;
  return Math.ceil((capMs + FOLLOW_HEADROOM_MS) / intervalMs);
}

export async function handleLogs(argv, deps = {}) {
  const { positionals, options } = parseCommandInput(argv, {
    valueOptions: ["cwd", "poll-interval-ms", "expected-worktree", "expected-branch", "expected-base"],
    booleanOptions: ["json", "follow"]
  });
  rejectUnknownOptions("logs", positionals);
  // C4: logs previously ignored the triplet entirely (flags not even parsed) and the
  // no-id fallback below read the current cwd's latest job log unguarded. Assert here
  // so both the fallback AND the handleAttach delegation are gated.
  assertWorktreeAlignment({ cwd: resolveCommandCwd(options), expected: parseExpectedTriplet(options) });
  // With no explicit id and no live job, fall back to the most recent job's
  // persisted log instead of erroring (attach semantics require a live job).
  if (!positionals[0]) {
    const workspaceRoot = resolveCommandWorkspace(options);
    const jobs = sortJobsNewestFirst(listJobs(workspaceRoot));
    const live = jobs.find((j) => j.status === "queued" || j.status === "running");
    if (!live && jobs[0]) {
      const logFile = jobs[0].logFile ?? pureJobLogPath(workspaceRoot, jobs[0].id);
      let log = "";
      try { log = fs.readFileSync(logFile, "utf8"); } catch { /* no log yet */ }
      outputResult(log, false);
      return;
    }
  }
  return handleAttach(argv, deps);
}

async function main() {
  const [subcommand, ...argv] = process.argv.slice(2);
  if (!subcommand || subcommand === "help" || subcommand === "--help") {
    printUsage();
    return;
  }
  try {
    switch (subcommand) {
      case "setup":
        await handleSetup(argv);
        break;
      case "review":
        await handleReview(argv);
        break;
      case "adversarial-review":
        await handleReviewCommand(argv, {
          verb: "adversarial-review",
          reviewName: "Adversarial Review",
          textFile: "focus-file"
        });
        break;
      case "task":
        await handleTask(argv);
        break;
      case "task-worker":
        await handleTaskWorker(argv);
        break;
      case "status":
        await handleStatus(argv);
        break;
      case "wait":
        await handleWait(argv);
        break;
      case "attach":
        await handleAttach(argv);
        break;
      case "logs":
        await handleLogs(argv);
        break;
      case "result":
        handleResult(argv);
        break;
      case "task-resume-candidate":
        handleTaskResumeCandidate(argv);
        break;
      case "cancel":
        await handleCancel(argv);
        break;
      default:
        throw new Error(`Unknown subcommand: ${subcommand}`);
    }
  } catch (error) {
    if (error instanceof HelpRequested) {
      printUsage();
      return;
    }
    throw error;
  }
}

// Structured failure envelope mirrored to stdout. The codex-rescue subagent (and
// other machine consumers) capture stdout only, so a stderr-only failure is
// invisible to them — they would see an empty result and assume success.
export function buildMainErrorEnvelope(error) {
  const message = error instanceof Error ? error.message : String(error);
  return { status: "error", error: message, exitCode: 1 };
}

const invokedDirectly = isEntryPoint(import.meta.url);

// A reader that closes the pipe early (`... 2>&1 | head`) makes the next stdout or
// stderr write emit an async EPIPE 'error'. Unhandled, it crashes a foreground run
// mid-turn. Ignore EPIPE so the run finishes and records its result; rethrow the rest.
export function rethrowUnlessEpipe(error) {
  if (error?.code !== "EPIPE") throw error;
}

if (invokedDirectly) {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", rethrowUnlessEpipe);
  }
  main().catch((error) => {
    const envelope = buildMainErrorEnvelope(error);
    // stdout: structured envelope for machine consumers (rescue subagent).
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
    // stderr: the human-readable message, as before.
    process.stderr.write(`${envelope.error}\n`);
    process.exitCode = envelope.exitCode;
  });
}

export { enqueueBackgroundTask, spawnDetachedTaskWorker, spawnWatchdog };
