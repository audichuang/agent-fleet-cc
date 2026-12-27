import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { buildEnv, installFakeCodex } from "./fake-codex-fixture.mjs";
import { initGitRepo, makeTempDir, run } from "./helpers.mjs";
import { followUpHint } from "../../skills/codex/scripts/codex-companion.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "skills", "codex", "scripts", "codex-companion.mjs");

// Hosts that never loaded the skill drove background jobs from the launch output alone: they
// copied `signalFile` into `until [ -f … ]` loops and piped `result` into head/tail. The launch
// output now says how to follow the job instead, and no longer hands out the signal file.

function launch(args, behavior = "slow-task") {
  const repo = makeTempDir();
  const binDir = makeTempDir();
  installFakeCodex(binDir, behavior);
  initGitRepo(repo);
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  run("git", ["add", "README.md"], { cwd: repo });
  run("git", ["commit", "-m", "init"], { cwd: repo });
  const launched = run("node", [SCRIPT, ...args], { cwd: repo, env: buildEnv(binDir) });
  assert.equal(launched.status, 0, launched.stderr);
  return { repo, binDir, launched };
}

test("a background launch's JSON says how to follow the job, last, and names no signal file", () => {
  const { launched } = launch(["task", "--background", "--json", "investigate the failing test"]);
  const payload = JSON.parse(launched.stdout);

  assert.equal("signalFile" in payload, false);
  const keys = Object.keys(payload);
  assert.equal(keys[keys.length - 1], "next");
  assert.match(payload.next, new RegExp(` wait ${payload.jobId} --timeout-ms 1800000 > `));
  assert.match(payload.next, /Exit 10 means it is still running/);
  assert.match(payload.next, new RegExp(` result ${payload.jobId} > `));
  assert.match(payload.next, /one background shell command/);

  // A launch cut by `| tail -3` (seen in real sessions, which lost the jobId) still shows the id.
  const tail = launched.stdout.trimEnd().split("\n").slice(-3).join("\n");
  assert.match(tail, new RegExp(payload.jobId));
});

test("the plain-text launch line carries the same follow-up and keeps the dispatch sentinel", () => {
  const { launched } = launch(["task", "--background", "investigate the failing test"]);
  const id = launched.stdout.match(/started in the background as (\S+)\./)?.[1];
  assert.ok(id, launched.stdout);
  assert.match(launched.stdout, new RegExp(` wait ${id} --timeout-ms 1800000 > `));
  assert.doesNotMatch(launched.stdout, /Check `status/);
  assert.match(launched.stdout, new RegExp(`\\[\\[codex-task status=dispatched id=${id}\\]\\]`));
});

// The command between the backticks, run through bash as a host runs it. Only the timeout is changed.
function runNext(next, timeoutMs, env) {
  const command = next.match(/`([^`]+)`/)[1].replace("--timeout-ms 1800000", `--timeout-ms ${timeoutMs}`);
  const [, waitFile, resultFile] = command.match(/> "([^"]+)" \|\|.*> "([^"]+)" 2>&1/);
  fs.rmSync(resultFile, { force: true });
  const ran = run("bash", ["-c", command], { cwd: makeTempDir(), env });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
  const out = { command, stdout: ran.stdout, wait: read(waitFile), result: read(resultFile) };
  fs.rmSync(waitFile, { force: true });
  fs.rmSync(resultFile, { force: true });
  return out;
}

test("the follow-up command runs as written: a running job gives 10 and no result file, a finished one its result", () => {
  const { binDir, launched } = launch(["task", "--background", "--json", "investigate the failing test"]);
  const { next } = JSON.parse(launched.stdout);

  // A new shell or an ssh session does not carry the launch's data dir: the command brings it.
  const { CODEX_COMPANION_DATA: _dropped, ...bare } = buildEnv(binDir);
  const running = runNext(next, 1, bare);
  assert.match(running.stdout, /^wait exit: 10$/m);
  assert.equal(running.result, null);

  const done = runNext(next, 15000, bare);
  assert.match(done.stdout, /^wait exit: 0$/m);
  assert.match(done.wait, /completed/);
  assert.ok(done.result.trim().length > 0);

  // Hosts wrap it in ssh '…' and in script template strings.
  assert.doesNotMatch(done.command, /'|\$\{/);
});

test("the follow-up works as written: wait and result by id alone, from another directory", () => {
  const { binDir, launched } = launch(["task", "--background", "--json", "investigate the failing test"]);
  const { jobId } = JSON.parse(launched.stdout);
  const elsewhere = makeTempDir();

  const waited = run("node", [SCRIPT, "wait", jobId, "--timeout-ms", "15000"], { cwd: elsewhere, env: buildEnv(binDir) });
  assert.equal(waited.status, 0, waited.stdout + waited.stderr);

  const result = run("node", [SCRIPT, "result", jobId], { cwd: elsewhere, env: buildEnv(binDir) });
  assert.equal(result.status, 0, result.stderr);
});

test("the follow-up says a non-10 exit has ended, and carries the data dir only when one is set", () => {
  const plain = followUpHint("task-x", {});
  assert.match(plain, /any other code means it ended \(0 done, 1 failed, 2 cancelled\)/);
  assert.match(plain, /the answer or the reason it failed/);
  assert.doesNotMatch(plain, /CODEX_COMPANION_DATA/);
  const custom = followUpHint("task-x", { CODEX_COMPANION_DATA: "/tmp/d" });
  assert.match(custom, /`export CODEX_COMPANION_DATA="\/tmp\/d"; code=0;/);
  assert.match(custom, /Keep CODEX_COMPANION_DATA=\/tmp\/d set for every later verb\./);
});

test("as written for a failed job: wait exits 1 and result gives the reason", () => {
  const { binDir, launched } = launch(["task", "--background", "--json", "investigate the failing test"], "terminal-error");
  const { jobId } = JSON.parse(launched.stdout);
  const elsewhere = makeTempDir();

  const waited = run("node", [SCRIPT, "wait", jobId, "--timeout-ms", "15000"], { cwd: elsewhere, env: buildEnv(binDir) });
  assert.equal(waited.status, 1, waited.stdout + waited.stderr);

  const result = run("node", [SCRIPT, "result", jobId], { cwd: elsewhere, env: buildEnv(binDir) });
  assert.match(result.stdout + result.stderr, /requires a newer version of Codex/);
});
