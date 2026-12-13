#!/usr/bin/env node
// real-engine-smoke.mjs — Layer-2 E2E: drive the REAL installed engines
// (codex) through a live background job and assert its `wait` exit-code
// contract. This is a MANUAL gate: it spends real
// model tokens (two short turns run to completion; the rest are cancelled within ~seconds) and
// needs the engines to be authed. It is intentionally NOT part of `npm test`.
//
// What it asserts, per ready engine:
//   - launch a real background job, cancel it, `wait` -> exit 2 (cancelled)   [all]
//   - `wait --timeout-ms 0` on a still-active job returns FAST (no 240s block) [codex]
//   - one tiny task and one adversarial-review run to completion: wait -> 0, the
//     task's reply comes back, the review JSON parses, and the model in Codex's own
//     rollout `turn_context` is the one the companion requested            [codex]
//     (the cancel checks above prove nothing about a model or prompt change)
//
// It probes each engine's binary first and skips the ones that aren't there
// (only ENOENT means missing — a binary that runs and exits non-zero still
// counts as present, since auth is not checked here). It isolates each run in a
// temp workspace and prunes the job records it creates. Exit 0 if every ready
// engine honors the contract, else exit 1.
//
// Zero-dependency ESM. Read ../SKILL.md "Gotchas" for why each odd bit exists
// (multi-line JSON parsing, no-pid seeding, watchdog/self-match cleanup traps).

import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// .claude/skills/e2e-testing/scripts -> repo root is 4 levels up.
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function run(args, opts = {}) {
  return spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: opts.timeout ?? 60000,
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env || {}) },
  });
}

// codex `task --json` prints MULTI-LINE pretty JSON; never take the
// last line — parse the whole payload.
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function dataRoots() {
  const roots = new Set();
  roots.add(process.env.CODEX_COMPANION_DATA
    || path.join(os.homedir(), ".local/state/codex-companion"));
  return [...roots];
}

// Readiness = the binary is on PATH. ENOENT is the only signal that it is
// missing; a non-zero exit means it ran, which is enough to try a real job
// against (auth failures surface as the job failing, which is the point).
function binaryPresent(bin) {
  const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 15000 });
  return r.error?.code !== "ENOENT";
}

function pruneState(roots, wsBase) {
  for (const root of roots) {
    const stateDir = path.join(root, "state");
    try {
      for (const entry of fs.readdirSync(stateDir)) {
        if (entry.startsWith(wsBase)) {
          fs.rmSync(path.join(stateDir, entry), { recursive: true, force: true });
        }
      }
    } catch {
      // state dir may not exist for this engine — fine.
    }
  }
}

// The companion's request.model is only what it asked for; the rollout's
// turn_context is what Codex actually ran. Rollouts live under whichever
// CODEX_HOME the `codex` launcher uses, so search every ~/.codex* home.
function rolloutModels(threadId) {
  const homes = new Set([process.env.CODEX_HOME].filter(Boolean));
  for (const n of fs.readdirSync(os.homedir())) if (n.startsWith(".codex")) homes.add(path.join(os.homedir(), n));
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const hit = walk(p); if (hit) return hit; }
      else if (e.name.startsWith("rollout-") && e.name.includes(threadId)) return p;
    }
    return null;
  };
  for (const home of homes) {
    for (const sub of ["sessions", "archived_sessions"]) {
      const file = walk(path.join(home, sub));
      if (!file) continue;
      const models = new Set();
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        if (!line.includes('"turn_context"')) continue;
        const m = parseJson(line)?.payload?.model;
        if (m) models.add(m);
      }
      return [...models];
    }
  }
  return null;
}

function completedRun(cfg, roots) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "real-codex-full-"));
  const wsBase = path.basename(ws);
  const checks = [];
  const git = (...a) => execFileSync("git", ["-c", "user.email=smoke@example.invalid", "-c", "user.name=smoke", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd: ws, stdio: "pipe" });
  try {
    fs.writeFileSync(path.join(ws, "math.mjs"), "export function add(a, b) {\n  return a + b;\n}\n");
    git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
    // A plain bug for the review to find; the task ignores it.
    fs.writeFileSync(path.join(ws, "math.mjs"), "export function add(a, b) {\n  return a - b;\n}\n");
    fs.writeFileSync(path.join(ws, "..", wsBase + ".prompt"), "Reply with exactly the single word SMOKE-PONG and nothing else. Do not run commands or edit files.");
    const runs = [
      { label: "task", args: ["task", "--background", "--json", "--cwd", ws, "--prompt-file", path.join(ws, "..", wsBase + ".prompt")] },
      { label: "adversarial-review", args: ["adversarial-review", "--background", "--json", "--cwd", ws, "focus on arithmetic correctness"] },
    ];
    for (const r of runs) {
      const id = parseJson(run([cfg.script, ...r.args], { cwd: ws }).stdout)?.jobId;
      if (!id) { checks.push({ label: `${r.label} launches`, pass: false, info: "no jobId" }); continue; }
      const w = run([cfg.script, "wait", id, "--cwd", ws, "--timeout-ms", "540000"], { cwd: ws, timeout: 560000 });
      // Not terminal: cancel before the workspace and its state are deleted, or the turn keeps spending quota untracked.
      if (w.status !== 0 && w.status !== 1 && w.status !== 2) run([cfg.script, "cancel", id, "--cwd", ws, "--json"], { cwd: ws, timeout: 30000 });
      const job = parseJson(run([cfg.script, "result", id, "--cwd", ws, "--json"], { cwd: ws }).stdout)?.job;
      const res = job?.result;
      const ok = r.label === "task"
        ? w.status === 0 && /SMOKE-PONG/.test(res?.rawOutput ?? "")
        : w.status === 0 && res?.result?.verdict && res?.parseError == null;
      checks.push({ label: `${r.label} completes and its answer parses`, pass: Boolean(ok), info: `exit=${w.status}` });
      const wanted = job?.request?.model;
      const actual = job?.threadId ? rolloutModels(job.threadId) : null;
      if (actual === null || actual.length === 0) checks.push({ label: `${r.label} model (no rollout turn_context found; not checked)`, pass: true, info: `requested=${wanted}` });
      else checks.push({ label: `${r.label} ran on the requested model`, pass: actual.length === 1 && actual[0] === wanted, info: `requested=${wanted}, rollout=${actual.join(",")}` });
    }
    return checks;
  } catch (err) {
    checks.push({ label: "completed run", pass: false, info: String(err.stderr || err.message).trim().split("\n")[0] });
    return checks;
  } finally {
    fs.rmSync(path.join(ws, "..", wsBase + ".prompt"), { force: true });
    fs.rmSync(ws, { recursive: true, force: true });
    pruneState(roots, wsBase);
  }
}

const ENGINES = {
  codex: {
    script: path.join(REPO, "skills/codex/scripts/codex-companion.mjs"),
    binary: "codex",
    launch: (ws) => ["task", "smoke: reply with the single word ok", "--background", "--json"],
    cancel: (ws, id) => ["cancel", id, "--cwd", ws, "--json"],
    waitFor: (ws, id, ms) => ["wait", id, "--cwd", ws, "--timeout-ms", String(ms), "--json"],
  },
};

function smokeEngine(name, cfg, roots) {
  if (!binaryPresent(cfg.binary)) return { name, skipped: `${cfg.binary} not on PATH` };

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `real-${name}-`));
  const wsBase = path.basename(ws);
  const checks = [];
  try {
    const launchArgs = cfg.launch(ws);
    const launched = run([cfg.script, ...launchArgs], { cwd: ws, timeout: 60000 });
    const obj = parseJson(launched.stdout);
    const id = obj?.jobId;
    if (!id) {
      return { name, fail: `launch produced no jobId: ${(launched.stderr || launched.stdout || "").trim().slice(0, 200)}` };
    }

    // codex: prove --timeout-ms 0 returns fast (the falsy-zero fix) before cancel.
    if (name === "codex") {
      const t0 = Date.now();
      const w0 = run([cfg.script, ...cfg.waitFor(ws, id, 0)], { cwd: ws, timeout: 20000 });
      const dt = Date.now() - t0;
      checks.push({
        label: "wait --timeout-ms 0 returns fast (no 240s default block)",
        pass: dt < 10000,
        info: `${dt}ms, exit=${w0.status}`,
      });
    }

    // Parity: cancel -> wait -> exit 2 (cancelled). Holds even if the model
    // call never really started, because the job record exists and is cancellable.
    run([cfg.script, ...cfg.cancel(ws, id)], { cwd: ws, timeout: 30000 });
    const w = run([cfg.script, ...cfg.waitFor(ws, id, 15000)], { cwd: ws, timeout: 30000 });
    const proj = parseJson(w.stdout);
    const jobStatus = proj?.status ?? proj?.job?.status ?? "?";
    checks.push({
      label: "cancelled job -> wait exits 2",
      pass: w.status === 2,
      info: `exit=${w.status}, status=${jobStatus}`,
    });

    if (name === "codex") checks.push(...completedRun(cfg, roots));
    return { name, checks };
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    pruneState(roots, wsBase);
  }
}

function main() {
  const roots = dataRoots();

  console.log("# Real-engine E2E smoke (live codex)\n");
  let failed = 0;
  let ran = 0;
  for (const [name, cfg] of Object.entries(ENGINES)) {
    const r = smokeEngine(name, cfg, roots);
    if (r.skipped) {
      console.log(`- ${name}: SKIP — ${r.skipped}`);
      continue;
    }
    if (r.fail) {
      failed++;
      console.log(`- ${name}: FAIL — ${r.fail}`);
      continue;
    }
    ran++;
    for (const c of r.checks) {
      if (!c.pass) failed++;
      console.log(`- ${name}: ${c.pass ? "PASS" : "FAIL"} — ${c.label}  (${c.info})`);
    }
  }

  console.log(`\nEngines exercised: ${ran}. Contract violations: ${failed}.`);
  console.log("Watchdogs for the cancelled jobs self-terminate once they read the terminal state.");
  process.exit(failed > 0 ? 1 : 0);
}

main();
