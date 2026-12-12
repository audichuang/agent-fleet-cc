import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { writeJobFile, saveState } from "../../skills/codex/scripts/lib/state.mjs";
import { resolveWorkspaceRoot } from "../../skills/codex/scripts/lib/workspace.mjs";
import { buildSingleJobSnapshot } from "../../skills/codex/scripts/lib/job-control.mjs";
import "./helpers.mjs";
import { buildEnv, installFakeCodex } from "./fake-codex-fixture.mjs";

const COMPANION = path.resolve("skills/codex/scripts/codex-companion.mjs");

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-"));
  const run = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  run(["init", "-q", "-b", "feat"]);
  run(["config", "user.email", "t@t"]); run(["config", "user.name", "t"]);
  fs.writeFileSync(path.join(dir, "f"), "1");
  run(["add", "."]); run(["commit", "-qm", "base"]);
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  return { dir, base };
}

function runTask(cwd, extraArgs, env = {}) {
  return spawnSync(process.execPath, [COMPANION, "task", "--cwd", cwd, ...extraArgs, "noop"], {
    encoding: "utf8",
    env: { ...process.env, CODEX_COMPANION_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "pd-")), ...env }
  });
}

// C4: the expected-worktree gate must ASSERT (not merely drop the cross-workspace
// fallback) on the read/query/cancel commands too — otherwise a host that passes the
// triplet believes it is guarded while these commands still operate on the CURRENT
// cwd's workspace in the WRONG worktree. A mismatched triplet must fail with a
// worktree-mismatch BEFORE any job lookup, not exit 0 / "no job found".
function runCmd(cmd, cwd, args, env = {}) {
  return spawnSync(process.execPath, [COMPANION, cmd, "--cwd", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, CODEX_COMPANION_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "pd-")), ...env }
  });
}
// branch matches (makeRepo uses "feat") so the TOPLEVEL check is what fails.
const MISMATCH = (base) => ["--expected-worktree", "/definitely/not/here", "--expected-branch", "feat", "--expected-base", base];

for (const [cmd, extra] of [
  ["status", []],
  ["wait", ["--timeout-ms", "0", "some-job-id"]],
  ["result", ["some-job-id"]],
  ["cancel", ["some-job-id"]],
  ["attach", ["some-job-id"]],
  ["logs", []]
]) {
  test(`${cmd}: mismatched expected-worktree asserts and exits non-zero before any job lookup`, () => {
    const { dir, base } = makeRepo();
    const r = runCmd(cmd, dir, [...MISMATCH(base), ...extra]);
    assert.notEqual(r.status, 0, `${cmd} must reject a worktree mismatch; got exit ${r.status}\n${r.stdout}\n${r.stderr}`);
    assert.match(
      r.stderr + r.stdout,
      /worktree mismatch|WorktreeMismatch/i,
      `${cmd} must fail with a worktree-mismatch, not "no job" / exit 0\nstdout: ${r.stdout}\nstderr: ${r.stderr}`
    );
  });
}

test("task: mismatched expected-worktree exits non-zero before engine", () => {
  const { dir, base } = makeRepo();
  const r = runTask(dir, ["--expected-worktree", "/definitely/not/here", "--expected-branch", "feat", "--expected-base", base]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /worktree mismatch|WorktreeMismatch/i);
});

test("task: partial triplet is rejected (all-or-none)", () => {
  const { dir } = makeRepo();
  const r = runTask(dir, ["--expected-worktree", dir]); // missing branch+base
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /all-or-none/i);
});

test("task: valid triplet passes the gate and enqueues the job (--background)", () => {
  const { dir, base } = makeRepo();
  // Past the gate the launch probes codex, so give it the fake one, not whatever is on the dev PATH.
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-bin-"));
  installFakeCodex(binDir);
  // branch is "feat" (from git init -b feat), base is the HEAD commit SHA
  const r = runTask(dir, [
    "--expected-worktree", dir,
    "--expected-branch", "feat",
    "--expected-base", base,
    "--background"
  ], buildEnv(binDir));
  assert.equal(r.status, 0, `expected exit 0 but got ${r.status}; stderr: ${r.stderr}`);
  // renderQueuedTaskLaunch emits "started in the background" and the sentinel
  assert.match(r.stdout, /started in the background|status=dispatched/i);
});

test("task-worker: re-verifies expected from stored request, exits non-zero on mismatch", () => {
  const { dir, base } = makeRepo();
  const pluginData = fs.mkdtempSync(path.join(os.tmpdir(), "pd-worker-"));
  // Override CODEX_COMPANION_DATA for this process so writeJobFile uses the same state dir
  const origPluginData = process.env.CODEX_COMPANION_DATA;
  process.env.CODEX_COMPANION_DATA = pluginData;

  let workspaceRoot, jobId;
  try {
    workspaceRoot = resolveWorkspaceRoot(dir);
    jobId = "test-worker-gate-" + Date.now();
    const record = {
      id: jobId,
      status: "queued",
      phase: "queued",
      workspaceRoot,
      title: "test",
      summary: "test",
      request: {
        cwd: dir,
        prompt: "noop",
        // expected points at a non-existent path — this should cause mismatch
        expected: {
          worktreePath: "/nope",
          worktreeBranch: "feat",
          worktreeBase: base
        }
      }
    };
    writeJobFile(workspaceRoot, jobId, record);
  } finally {
    // Always restore so we don't affect other tests even if an exception occurs
    if (origPluginData === undefined) {
      delete process.env.CODEX_COMPANION_DATA;
    } else {
      process.env.CODEX_COMPANION_DATA = origPluginData;
    }
  }

  const r = spawnSync(process.execPath, [COMPANION, "task-worker", "--cwd", dir, "--job-id", jobId], {
    encoding: "utf8",
    env: { ...process.env, CODEX_COMPANION_DATA: pluginData }
  });

  assert.notEqual(r.status, 0, `expected non-zero exit but got ${r.status}; stdout: ${r.stdout}; stderr: ${r.stderr}`);
  assert.match(r.stderr + r.stdout, /worktree mismatch|WorktreeMismatch/i,
    `expected mismatch message but got:\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
});

test("review: mismatched expected-worktree exits non-zero before engine", () => {
  const { dir, base } = makeRepo();
  const r = spawnSync(process.execPath,
    [COMPANION, "review", "--cwd", dir, "--scope", "working-tree",
     "--expected-worktree", "/nope", "--expected-branch", "feat", "--expected-base", base],
    { encoding: "utf8", env: { ...process.env, CODEX_COMPANION_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "pd-")) } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /worktree mismatch|WorktreeMismatch/i);
});

test("expected mode disables cross-workspace job fallback in buildSingleJobSnapshot", () => {
  // Workspace A: has a job seeded in a shared state dir
  const pluginData = fs.mkdtempSync(path.join(os.tmpdir(), "pd-cwguard-"));
  const origPluginData = process.env.CODEX_COMPANION_DATA;
  process.env.CODEX_COMPANION_DATA = pluginData;

  const { dir: dirA, base: baseA } = makeRepo();
  const { dir: dirB, base: baseB } = makeRepo();

  let workspaceRootA;
  const jobId = "cross-ws-guard-test-" + Date.now();

  try {
    workspaceRootA = resolveWorkspaceRoot(dirA);
    // Seed a completed job into workspace A's state
    writeJobFile(workspaceRootA, jobId, {
      id: jobId,
      status: "completed",
      phase: "done",
      workspaceRoot: workspaceRootA,
      title: "test",
      summary: "test",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString()
    });

    // Without expected triplet: cross-workspace fallback finds the job from B's cwd
    const snapDefault = buildSingleJobSnapshot(dirB, jobId /* no options → allowCrossWorkspace defaults true */);
    assert.equal(snapDefault.job.id, jobId, "default mode must find cross-workspace job");
    assert.equal(snapDefault.crossWorkspace, true, "must be flagged as cross-workspace");

    // With allowCrossWorkspace: false (expected mode): must NOT find it, must throw
    assert.throws(
      () => buildSingleJobSnapshot(dirB, jobId, { allowCrossWorkspace: false }),
      /No job found/i,
      "expected mode must throw instead of crossing workspace boundary"
    );
  } finally {
    if (origPluginData === undefined) {
      delete process.env.CODEX_COMPANION_DATA;
    } else {
      process.env.CODEX_COMPANION_DATA = origPluginData;
    }
  }
});

// B1c -- wait path: status --wait with expected triplet must not cross workspace
test("status --wait --expected-worktree blocks cross-workspace lookup (non-zero exit, no foreign job returned)", () => {
  // Create workspace A (foreign) and workspace B (current).
  // Seed a completed job into A. Then invoke `status --wait <foreignJobId>` from B
  // with --expected-worktree pointing at B + B's branch/base.
  // With allowCrossWorkspace: false the companion must exit non-zero (job not found).
  const pluginData = fs.mkdtempSync(path.join(os.tmpdir(), "pd-wait-cwguard-"));

  // Workspace A: foreign repo with the job
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-A-"));
  const runA = (args) => spawnSync("git", args, { cwd: dirA, encoding: "utf8" });
  runA(["init", "-q", "-b", "feat"]);
  runA(["config", "user.email", "t@t"]); runA(["config", "user.name", "t"]);
  fs.writeFileSync(path.join(dirA, "f"), "1");
  runA(["add", "."]); runA(["commit", "-qm", "base"]);

  // Workspace B: the "current" repo
  const { dir: dirB, base: baseB } = makeRepo(); // branch = "feat"

  // Seed completed job into A's state (using dirA as cwd so resolveWorkspaceRoot picks the right dir)
  const workspaceRootA = resolveWorkspaceRoot(dirA);
  const foreignJobId = "foreign-wait-guard-" + Date.now();
  const env = { ...process.env, CODEX_COMPANION_DATA: pluginData };

  // Temporarily redirect process CODEX_COMPANION_DATA so writeJobFile goes to the shared pluginData
  const origPluginData = process.env.CODEX_COMPANION_DATA;
  process.env.CODEX_COMPANION_DATA = pluginData;
  try {
    writeJobFile(workspaceRootA, foreignJobId, {
      id: foreignJobId,
      status: "completed",
      phase: "done",
      workspaceRoot: workspaceRootA,
      title: "foreign",
      summary: "foreign",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString()
    });
    saveState(workspaceRootA, {
      version: 1,
      config: { stopReviewGate: false },
      jobs: []
    });
  } finally {
    if (origPluginData === undefined) {
      delete process.env.CODEX_COMPANION_DATA;
    } else {
      process.env.CODEX_COMPANION_DATA = origPluginData;
    }
  }

  // Invoke: status --wait <foreignJobId> from dirB with expected triplet pointing at dirB
  // Use --timeout-ms 0 so the wait loop exits immediately instead of blocking.
  const r = spawnSync(process.execPath, [
    COMPANION, "status",
    "--cwd", dirB,
    "--wait",
    "--timeout-ms", "0",
    "--expected-worktree", dirB,
    "--expected-branch", "feat",
    "--expected-base", baseB,
    foreignJobId
  ], { encoding: "utf8", env });

  assert.notEqual(r.status, 0,
    `expected non-zero (job not found) but got ${r.status}; stdout: ${r.stdout}; stderr: ${r.stderr}`);
  // Must not have returned the foreign job as found
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(foreignJobId.replace(/-/g, "\\-") + ".*completed", "i"),
    "foreign job must not appear as completed in output");
});

// B1c -- wait command: `wait` with expected triplet must not cross workspace
test("wait --expected-worktree blocks cross-workspace lookup (non-zero exit, no foreign job returned)", () => {
  const pluginData = fs.mkdtempSync(path.join(os.tmpdir(), "pd-wait2-cwguard-"));

  // Workspace A: foreign repo
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-A2-"));
  const runA = (args) => spawnSync("git", args, { cwd: dirA, encoding: "utf8" });
  runA(["init", "-q", "-b", "feat"]);
  runA(["config", "user.email", "t@t"]); runA(["config", "user.name", "t"]);
  fs.writeFileSync(path.join(dirA, "f"), "1");
  runA(["add", "."]); runA(["commit", "-qm", "base"]);

  // Workspace B: current repo
  const { dir: dirB, base: baseB } = makeRepo();

  const workspaceRootA = resolveWorkspaceRoot(dirA);
  const foreignJobId = "foreign-wait2-guard-" + Date.now();
  const env = { ...process.env, CODEX_COMPANION_DATA: pluginData };

  const origPluginData = process.env.CODEX_COMPANION_DATA;
  process.env.CODEX_COMPANION_DATA = pluginData;
  try {
    writeJobFile(workspaceRootA, foreignJobId, {
      id: foreignJobId,
      status: "completed",
      phase: "done",
      workspaceRoot: workspaceRootA,
      title: "foreign2",
      summary: "foreign2",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: new Date().toISOString()
    });
    saveState(workspaceRootA, {
      version: 1,
      config: { stopReviewGate: false },
      jobs: []
    });
  } finally {
    if (origPluginData === undefined) {
      delete process.env.CODEX_COMPANION_DATA;
    } else {
      process.env.CODEX_COMPANION_DATA = origPluginData;
    }
  }

  // Invoke: `wait <foreignJobId>` from dirB with expected triplet pointing at dirB
  const r = spawnSync(process.execPath, [
    COMPANION, "wait",
    "--cwd", dirB,
    "--timeout-ms", "0",
    "--expected-worktree", dirB,
    "--expected-branch", "feat",
    "--expected-base", baseB,
    foreignJobId
  ], { encoding: "utf8", env });

  assert.notEqual(r.status, 0,
    `expected non-zero (job not found) but got ${r.status}; stdout: ${r.stdout}; stderr: ${r.stderr}`);
  assert.doesNotMatch(r.stdout + r.stderr, new RegExp(foreignJobId.replace(/-/g, "\\-") + ".*completed", "i"),
    "foreign job must not appear as completed in output");
});

// A review launched from the main checkout reviews the main checkout's branch, however the
// prompt names the worktree. `--cwd` points it at the worktree, and the launch JSON's
// workspaceRoot is how the caller sees which one it got before the job runs.
test("review --background --cwd <worktree>: the launch JSON names the worktree, not the shell's checkout", () => {
  const { dir } = makeRepo();
  const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-wt-")), "wt");
  spawnSync("git", ["worktree", "add", "-q", "-b", "fix", wt], { cwd: dir, encoding: "utf8" });
  fs.writeFileSync(path.join(wt, "f"), "2");
  fs.writeFileSync(path.join(dir, "f"), "3");
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "wtguard-bin-"));
  installFakeCodex(binDir);
  const env = { ...buildEnv(binDir), CODEX_COMPANION_DATA: fs.mkdtempSync(path.join(os.tmpdir(), "pd-")) };
  const launch = (args) => spawnSync(process.execPath, [COMPANION, "review", "--background", "--json", "--scope", "working-tree", ...args], { cwd: dir, encoding: "utf8", env });

  const here = launch([]);
  assert.equal(here.status, 0, here.stderr);
  assert.equal(fs.realpathSync(JSON.parse(here.stdout).workspaceRoot), fs.realpathSync(dir));

  const there = launch(["--cwd", wt]);
  assert.equal(there.status, 0, there.stderr);
  const payload = JSON.parse(there.stdout);
  assert.equal(fs.realpathSync(payload.workspaceRoot), fs.realpathSync(wt));
  spawnSync(process.execPath, [COMPANION, "wait", payload.jobId, "--cwd", wt, "--timeout-ms", "15000"], { encoding: "utf8", env });
});
