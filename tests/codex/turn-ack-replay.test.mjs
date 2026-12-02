import test from "node:test";
import assert from "node:assert/strict";

import "./helpers.mjs"; // hermetic env isolation (side-effect import)
import {
  captureCompanionTurn,
  captureTurn,
  extractTurnIdFromStartResponse,
  resolveFinalMessage
} from "../../skills/codex/scripts/lib/codex.mjs";

function makeFakeClient() {
  return {
    notificationHandler: null,
    exitError: null,
    setNotificationHandler(fn) {
      this.notificationHandler = fn;
    },
    // Never resolves: keep the transport watchdog out of these tests.
    exitPromise: new Promise(() => {})
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// --- A4: buffered-notification replay must be as resilient as the live handler ---

test("captureTurn contains a malformed BUFFERED notification on replay instead of crashing the turn", async () => {
  const client = makeFakeClient();
  const progress = [];
  let resolveAck;
  const promise = captureTurn(client, "thread1", () => new Promise((r) => (resolveAck = r)), {
    idleTimeoutMs: 0,
    onProgress: (event) => progress.push(event)
  });
  let settled = null;
  promise.then((s) => (settled = { ok: s }), (e) => (settled = { err: e }));
  await tick();

  // Before the ACK, state.turnId is null, so this notification is BUFFERED. Its
  // shape (a fileChange item with no `changes`) makes the item renderer throw — the
  // same case the LIVE handler already contains; replay must contain it too.
  assert.doesNotThrow(() => {
    client.notificationHandler({
      method: "item/started",
      params: { threadId: "thread1", item: { type: "fileChange" } }
    });
  });

  resolveAck({ turn: { id: "turn1", status: "inProgress" } }); // ACK -> turnId set -> replay
  await tick();

  const skipNote = progress
    .map((event) => (typeof event === "string" ? event : event?.message))
    .find((message) => typeof message === "string" && /skip|could not process|notification/i.test(message));
  assert.ok(skipNote, "a malformed buffered notification must be skipped+logged on replay, not thrown");
  assert.match(skipNote, /method=item\/started/, "the diagnostic should name the offending method");

  client.notificationHandler({
    method: "turn/completed",
    params: { threadId: "thread1", turn: { id: "turn1", status: "completed" } }
  });
  await tick();
  assert.ok(settled && settled.ok, "the turn must complete, not reject, after a malformed buffered replay");
  assert.equal(settled.ok.completed, true);
});

test("captureTurn applies a buffered thread/started on replay instead of misrouting it to the previous handler", async () => {
  const client = makeFakeClient();
  const prevCalls = [];
  client.notificationHandler = (message) => prevCalls.push(message); // captured as previousHandler
  let resolveAck;
  const promise = captureTurn(client, "thread1", () => new Promise((r) => (resolveAck = r)), { idleTimeoutMs: 0 });
  await tick();

  // Buffered before the ACK; a NEW subthread's thread/started. The live handler
  // special-cases thread/started (applies it regardless of belongsToTurn); replay
  // must do the same instead of routing it to previousHandler.
  client.notificationHandler({ method: "thread/started", params: { thread: { id: "subthread-1", name: "sub" } } });
  resolveAck({ turn: { id: "turn1", status: "inProgress" } });
  await tick();

  assert.equal(
    prevCalls.filter((m) => m.method === "thread/started").length,
    0,
    "a buffered thread/started must be applied on replay, not misrouted to the previous handler"
  );

  client.notificationHandler({
    method: "turn/completed",
    params: { threadId: "thread1", turn: { id: "turn1", status: "completed" } }
  });
  await promise;
});

// --- A1: turn-id extraction from the ACK + fail-fast (never buffer forever) ---

test("extractTurnIdFromStartResponse prefers turn.id and falls back to a top-level turnId", () => {
  assert.equal(extractTurnIdFromStartResponse({ turn: { id: "t1" } }), "t1");
  assert.equal(extractTurnIdFromStartResponse({ turnId: "t2" }), "t2");
  assert.equal(extractTurnIdFromStartResponse({ turn: { id: "t1" }, turnId: "t2" }), "t1");
  assert.equal(extractTurnIdFromStartResponse({ turn: { status: "inProgress" } }), null);
  assert.equal(extractTurnIdFromStartResponse({}), null);
});

test("captureTurn fails fast when the turn/start ACK carries no turn id", { timeout: 4000 }, async () => {
  const client = makeFakeClient();
  // ACK has a turn object but no id and no top-level turnId: we can never gate this
  // turn's notifications, so the old code buffered them forever (silent hang). The
  // fix rejects fast with a protocol error instead.
  const promise = captureTurn(client, "thread1", async () => ({ turn: { status: "inProgress" } }), {
    idleTimeoutMs: 0
  });
  await assert.rejects(promise, (error) => {
    assert.match(error.message, /turn id|ack|track/i);
    return true;
  });
});

test("captureTurn tracks the turn when the ACK carries only a top-level turnId", { timeout: 4000 }, async () => {
  const client = makeFakeClient();
  const promise = captureTurn(client, "thread1", async () => ({ turnId: "turn1", turn: { status: "inProgress" } }), {
    idleTimeoutMs: 0
  });
  await tick();

  // With turnId extracted from the fallback, a turn/completed is dispatched (not
  // buffered forever) and the turn completes.
  client.notificationHandler({
    method: "turn/completed",
    params: { threadId: "thread1", turn: { id: "turn1", status: "completed" } }
  });
  const state = await promise;
  assert.equal(state.completed, true);
});

// --- A2: a terminal turn/completed must converge the turn even if its shape changed ---

test("captureTurn converges when turn/completed omits the turn object", { timeout: 4000 }, async () => {
  const client = makeFakeClient();
  const promise = captureTurn(client, "thread1", async () => ({ turn: { id: "turn1", status: "inProgress" } }), {
    idleTimeoutMs: 0
  });
  await tick();

  // A reshaped turn/completed for the root thread with NO `turn` object. The old
  // code dereferenced params.turn.status, which threw and was swallowed by the
  // dispatch guard, leaving the turn to hang to the hard cap. It must still converge.
  client.notificationHandler({ method: "turn/completed", params: { threadId: "thread1" } });

  const state = await promise;
  assert.equal(state.completed, true, "a turn/completed without a turn object must still converge the turn");
});

// --- A3: the final message must survive a missing/reshaped agentMessage notification ---

// --- A5: a failed/timed-out turn/start ACK must not orphan a turn Codex already started ---

test("captureTurn interrupts the orphaned turn when the ACK fails after a turn/started arrived", async () => {
  const interrupts = [];
  const client = makeFakeClient();
  client.request = async (method, params) => {
    interrupts.push({ method, params });
    return {};
  };
  let rejectAck;
  const promise = captureTurn(client, "thread1", () => new Promise((_resolve, reject) => (rejectAck = reject)), {
    idleTimeoutMs: 0
  });
  let settled = null;
  promise.then((s) => (settled = { ok: s }), (e) => (settled = { err: e }));
  await tick();

  // Codex started the turn and emitted turn/started BEFORE the ACK returned (buffered
  // because state.turnId is still null), then the ACK fails (e.g. the per-RPC timeout).
  client.notificationHandler({ method: "turn/started", params: { threadId: "thread1", turn: { id: "turn1" } } });
  rejectAck(new Error("codex app-server request 'turn/start' timed out after 120000ms"));
  await tick();
  await tick();

  const interrupt = interrupts.find((call) => call.method === "turn/interrupt");
  assert.ok(interrupt, "an ACK failure after turn/started must interrupt the turn Codex started, not orphan it");
  assert.equal(interrupt.params.threadId, "thread1");
  assert.equal(interrupt.params.turnId, "turn1");
  assert.ok(settled && settled.err, "captureTurn still surfaces the ACK failure");
});

test("captureTurn also interrupts the orphaned turn when the ACK returns WITHOUT an id after turn/started", async () => {
  const interrupts = [];
  const client = makeFakeClient();
  client.request = async (method, params) => {
    interrupts.push({ method, params });
    return {};
  };
  let resolveAck;
  const promise = captureTurn(client, "thread1", () => new Promise((resolve) => (resolveAck = resolve)), {
    idleTimeoutMs: 0
  });
  let settled = null;
  promise.then((s) => (settled = { ok: s }), (e) => (settled = { err: e }));
  await tick();

  // turn/started buffered before the ACK, then the ACK returns but with NO usable id
  // (the A1 ETURNACK fail-fast path) — it must still reap the started turn.
  client.notificationHandler({ method: "turn/started", params: { threadId: "thread1", turn: { id: "turn1" } } });
  resolveAck({ turn: { status: "inProgress" } });
  await tick();
  await tick();

  const interrupt = interrupts.find((call) => call.method === "turn/interrupt");
  assert.ok(interrupt, "the ETURNACK fail-fast path must also interrupt a turn Codex started");
  assert.equal(interrupt.params.turnId, "turn1");
  assert.ok(settled && settled.err && settled.err.code === "ETURNACK", "still fails fast with ETURNACK");
});

test("captureTurn attempts no interrupt when the ACK fails and no turn was started", async () => {
  const interrupts = [];
  const client = makeFakeClient();
  client.request = async (method, params) => {
    interrupts.push({ method, params });
    return {};
  };
  let rejectAck;
  const promise = captureTurn(client, "thread1", () => new Promise((_resolve, reject) => (rejectAck = reject)), {
    idleTimeoutMs: 0
  });
  promise.catch(() => {});
  await tick();
  rejectAck(new Error("turn/start failed before any turn was started"));
  await tick();
  await tick();

  assert.equal(
    interrupts.filter((call) => call.method === "turn/interrupt").length,
    0,
    "with no turn id captured there is nothing to interrupt"
  );
});

test("resolveFinalMessage prefers lastAgentMessage, else surfaces a failed turn's error message", () => {
  // The live-accumulated message (phase-independent) wins, even on a failed turn.
  assert.equal(
    resolveFinalMessage({ lastAgentMessage: "live", finalTurn: { status: "failed", error: { message: "boom" } } }),
    "live"
  );
  // No agent message captured + the turn failed -> surface the error so the result
  // is not an empty string.
  assert.equal(
    resolveFinalMessage({ lastAgentMessage: "", finalTurn: { status: "failed", error: { message: "boom" } } }),
    "boom"
  );
  // Completed turn with no captured message and no error -> prior empty-string behavior.
  assert.equal(resolveFinalMessage({ lastAgentMessage: "", finalTurn: { status: "completed" } }), "");
  assert.equal(resolveFinalMessage({ lastAgentMessage: "", finalTurn: null }), "");
});

test("lost turn ACK archives only a confirmed idle thread and preserves the original failure", async () => {
  for (const status of ["idle", "active", "unavailable"]) {
    const client = makeFakeClient();
    const calls = [];
    client.request = async method => {
      calls.push(method);
      if (status === "unavailable") throw new Error("disconnected");
      return { thread: { status: { type: status } } };
    };
    const start = async () => { throw new Error("lost turn ACK"); };
    await assert.rejects(captureCompanionTurn(client, "thread1", start, {
      archiveAfterTurn: true, onProgress() {}
    }), /lost turn ACK/);
    assert.deepEqual(calls, status === "idle" ? ["thread/read", "thread/archive"] : ["thread/read"]);
  }
});
