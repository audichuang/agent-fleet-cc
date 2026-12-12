import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { makeTempDir } from "./helpers.mjs"; // hermetic env isolation (sets CODEX_COMPANION_DATA to a temp dir)
import {
  collectCandidateStateRoots,
  findJobByIdAcrossWorkspaces
} from "../../skills/codex/scripts/lib/state.mjs";
import { buildSingleJobSnapshot, resolveCancelableJob } from "../../skills/codex/scripts/lib/job-control.mjs";
import { resolveStateDir } from "../../skills/codex/scripts/lib/state.mjs";

const STATE_ROOT = path.join(process.env.CODEX_COMPANION_DATA, "state");

function seedJobInWorkspaceDir(workspaceDirName, job) {
  const jobsDir = path.join(STATE_ROOT, workspaceDirName, "jobs");
  const jobDir = path.join(jobsDir, job.id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job));
}

test("the test harness redirects HOME so collectCandidateStateRoots never reads the real ~/.claude", () => {
  // collectCandidateStateRoots defaults its homedir to os.homedir() and walks
  // ~/.claude/plugins/data for codex* state dirs. The hermetic harness (helpers.mjs)
  // must redirect HOME to a throwaway sandbox so these lookups never touch the
  // developer's real home — the CLAUDE.md "never reads the real ~/.claude" contract.
  const home = os.homedir();
  assert.ok(
    home.startsWith(os.tmpdir()),
    `os.homedir() must resolve to a temp sandbox during tests, got: ${home}`
  );
});

test("collectCandidateStateRoots includes the configured plugin-data state root", () => {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
  const roots = collectCandidateStateRoots("/some/cwd");
  assert.ok(roots.includes(STATE_ROOT), "the active CODEX_COMPANION_DATA/state root must be a candidate");
});

test("collectCandidateStateRoots finds the retired plugin's data under ~/.claude and CLAUDE_CONFIG_DIR", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-legacy-home-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-legacy-config-"));
  const underHome = path.join(home, ".claude", "plugins", "data", "codex-agent-fleet", "state");
  const underConfig = path.join(configDir, "plugins", "data", "codex-agent-fleet", "state");
  fs.mkdirSync(underHome, { recursive: true });
  fs.mkdirSync(underConfig, { recursive: true });
  const roots = collectCandidateStateRoots("/some/cwd", { homedir: home, env: { CLAUDE_CONFIG_DIR: configDir } });
  assert.ok(roots.includes(underHome), "~/.claude/plugins/data/codex-*/state must be a candidate");
  assert.ok(roots.includes(underConfig), "$CLAUDE_CONFIG_DIR/plugins/data/codex-*/state must be a candidate");
});

test("findJobByIdAcrossWorkspaces finds a job stored under a sibling workspace state dir", () => {
  const job = {
    id: "job-cross-unique-abc",
    workspaceRoot: "/home/user/projectB",
    status: "running",
    phase: "investigating",
    pid: process.pid,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
  seedJobInWorkspaceDir("projectB-deadbeefdeadbeef", job);

  const found = findJobByIdAcrossWorkspaces("/home/user/projectA", "job-cross-unique-abc");
  assert.ok(found, "the job from workspace B must be found from workspace A");
  assert.equal(found.job.id, "job-cross-unique-abc");
  assert.equal(found.job.workspaceRoot, "/home/user/projectB");
  assert.equal(found.workspaceStateDir, path.join(STATE_ROOT, "projectB-deadbeefdeadbeef"));
});

test("cross-workspace lookup reads overdue jobs in a retired store without repairing them", () => {
  const owner = makeTempDir();
  const caller = makeTempDir();
  const id = "task-retired-overdue";
  const record = {
    id,
    workspaceRoot: owner,
    status: "running",
    timeoutAt: new Date(Date.now() - 120_000).toISOString()
  };
  const stateDirName = path.basename(resolveStateDir(owner));
  const jobDir = path.join(os.homedir(), ".claude", "plugins", "data", "codex-retired", "state", stateDirName, "jobs", id);
  fs.mkdirSync(jobDir, { recursive: true });
  const jobFile = path.join(jobDir, "job.json");
  fs.writeFileSync(jobFile, JSON.stringify(record));

  seedJobForWorkspace(owner, { ...record, title: "current copy" });
  const found = findJobByIdAcrossWorkspaces(caller, id, {
    env: { CODEX_COMPANION_DATA: makeTempDir() }
  });
  assert.deepEqual(found.job, record);
  assert.deepEqual(JSON.parse(fs.readFileSync(jobFile, "utf8")), record);
  const currentJobFile = path.join(resolveStateDir(owner), "jobs", id, "job.json");
  assert.equal(JSON.parse(fs.readFileSync(currentJobFile, "utf8")).status, "running");
});

test("findJobByIdAcrossWorkspaces returns null for an unknown id (exact match only)", () => {
  assert.equal(findJobByIdAcrossWorkspaces("/x", "no-such-job-id-zzz"), null);
});

test("findJobByIdAcrossWorkspaces matches the full id only, not a prefix", () => {
  seedJobInWorkspaceDir("projectC-cafecafecafecafe", {
    id: "review-1234567890",
    workspaceRoot: "/home/user/projectC",
    status: "completed",
    phase: "done"
  });
  // a prefix must NOT match (cross-workspace fallback is for explicit full ids)
  assert.equal(findJobByIdAcrossWorkspaces("/x", "review-12345"), null);
  assert.ok(findJobByIdAcrossWorkspaces("/x", "review-1234567890"));
});

test("buildSingleJobSnapshot falls back to a cross-workspace job for an explicit id not found locally", () => {
  const localCwd = makeTempDir(); // an empty local workspace
  seedJobInWorkspaceDir("projD-1111111111111111", {
    id: "task-foreign-9999",
    workspaceRoot: "/home/user/projD",
    status: "completed",
    phase: "done",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z"
  });
  const snap = buildSingleJobSnapshot(localCwd, "task-foreign-9999");
  assert.equal(snap.job.id, "task-foreign-9999");
  assert.equal(snap.crossWorkspace, true, "a cross-workspace hit must be flagged");
});

test("buildSingleJobSnapshot still throws for an explicit id absent from every workspace", () => {
  const localCwd = makeTempDir();
  assert.throws(() => buildSingleJobSnapshot(localCwd, "totally-unknown-id-zzz"), /No job found/i);
});

test("buildSingleJobSnapshot with no reference stays workspace-scoped (no cross-workspace selection)", () => {
  const localCwd = makeTempDir();
  // A foreign active job exists, but a no-reference call must NOT select it.
  seedJobInWorkspaceDir("projE-2222222222222222", {
    id: "task-foreign-E",
    workspaceRoot: "/home/user/projE",
    status: "running",
    phase: "investigating",
    pid: process.pid,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  });
  assert.throws(() => buildSingleJobSnapshot(localCwd, undefined), /No job found|No .*job/i);
});

// cancel <id> from another checkout (2026-10-26: `No job found` left a review running).
function seedJobForWorkspace(workspaceRoot, job) {
  const jobDir = path.join(resolveStateDir(workspaceRoot), "jobs", job.id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify({ workspaceRoot, ...job }));
}

test("resolveCancelableJob finds an active job launched from another checkout by its full id", () => {
  const localCwd = makeTempDir();
  const otherRoot = makeTempDir();
  seedJobForWorkspace(otherRoot, { id: "review-cancel-foreign-1", status: "running", pid: process.pid });
  const resolved = resolveCancelableJob(localCwd, "review-cancel-foreign-1");
  assert.equal(resolved.job.id, "review-cancel-foreign-1");
  assert.equal(resolved.workspaceRoot, otherRoot, "writes must target the job's own checkout");
  assert.equal(resolved.crossWorkspace, true);
});

test("resolveCancelableJob stays workspace-scoped when allowCrossWorkspace is false", () => {
  const localCwd = makeTempDir();
  const otherRoot = makeTempDir();
  seedJobForWorkspace(otherRoot, { id: "review-cancel-foreign-2", status: "running", pid: process.pid });
  assert.throws(
    () => resolveCancelableJob(localCwd, "review-cancel-foreign-2", { allowCrossWorkspace: false }),
    /No job found/
  );
});

test("resolveCancelableJob reports a finished foreign job as finished, not as missing", () => {
  const localCwd = makeTempDir();
  const otherRoot = makeTempDir();
  seedJobForWorkspace(otherRoot, { id: "review-cancel-foreign-3", status: "completed" });
  assert.throws(() => resolveCancelableJob(localCwd, "review-cancel-foreign-3"), /already completed; nothing to cancel/);
});

test("resolveCancelableJob refuses a foreign job whose root does not map back to the dir it was found in", () => {
  const localCwd = makeTempDir();
  seedJobInWorkspaceDir("projF-3333333333333333", {
    id: "review-cancel-foreign-4",
    workspaceRoot: "/home/user/projF",
    status: "running",
    pid: process.pid
  });
  assert.throws(() => resolveCancelableJob(localCwd, "review-cancel-foreign-4"), /belongs to another checkout \(\/home\/user\/projF\); rerun cancel from there/);
});

test("cross-worktree lookup reconciles a dead worker after checkout removal", () => {
  const caller = makeTempDir();
  // Git records the canonical worktree root (macOS temp paths can be symlinks).
  const removed = path.join(fs.realpathSync(caller), "removed-checkout");
  fs.mkdirSync(removed);
  const owner = resolveStateDir(removed);
  fs.rmdirSync(removed);
  const job = { id: "task-cross-dead", workspaceRoot: removed, status: "running", pid: 2147483647 };
  const jobDir = path.join(owner, "jobs", job.id);
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job));

  const snapshot = buildSingleJobSnapshot(caller, job.id);
  assert.equal(snapshot.job.status, "failed");
  assert.match(snapshot.job.errorMessage, /Worker process PID .* exited/);
  for (const file of ["job.json", "terminal.lock", "done.json"]) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(jobDir, file))).status, "failed", file);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(owner, "state.json"))).jobs[0].status, "failed");
  assert.equal(fs.existsSync(removed), false);
  assert.equal(fs.existsSync(path.join(resolveStateDir(caller), "jobs", job.id)), false);
});

test("a copied record with an unrelated PID stays read-only", () => {
  const caller = makeTempDir();
  const job = { id: "task-cross-copy", workspaceRoot: caller, status: "running", pid: 2147483647 };
  seedJobInWorkspaceDir("copied-store", job);
  const found = findJobByIdAcrossWorkspaces(caller, job.id);
  assert.equal(found.job.status, "running");
  const files = fs.readdirSync(path.join(found.workspaceStateDir, "jobs", job.id));
  assert.deepEqual(files, ["job.json"]);
  assert.equal(fs.existsSync(path.join(resolveStateDir(caller), "jobs", job.id)), false);
});
