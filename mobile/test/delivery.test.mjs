import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Chats } from "../chats.mjs";
import { Coordinator } from "../coordinator.mjs";
import { finals, running } from "../desktop.mjs";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "linked-chats-"));
  const workspace = { id: "maps", folder: home, desktop: { space: "alpha", copilotHome: home } };
  const rows = ["River", "Forest"].map((title, i) => {
    const session = crypto.randomUUID();
    const path = join(home, "session-state", session);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "inuse.42.lock"), "42");
    writeFileSync(join(path, "events.jsonl"), "");
    const activity = { address: `t${i}`, created: 100, turn: 0, state: "idle" };
    return { workspace: "maps", space: "alpha", tab: title, title, session, activity,
      pid: 42, turn: 0, status: "live", permissions: { mode: "manual", scope: "normal" } };
  });
  const transport = {
    directory: async () => rows,
    finals, running,
    deliver: async (_, target) => ({ status: "sent", target, receipt: { marker: "herdr-phone-abc" } }),
  };
  let chats, coordinator;
  function restart() {
    chats?.db.close();
    chats = new Chats(home);
    chats.syncLinks([workspace]);
    coordinator = new Coordinator(chats.db, null, transport);
  }
  restart();
  const pair = device => chats.db.prepare("INSERT INTO devices VALUES (?, ?)").run(device, Date.now() + 60000);
  pair("phone");
  t.after(() => { chats.db.close(); rmSync(home, { recursive: true }); });
  function append(row, events, time = Date.now(), advance = true) {
    const path = join(home, "session-state", row.session, "events.jsonl");
    for (const [type, data] of events)
      appendFileSync(path, JSON.stringify({ type, data, timestamp: new Date(time).toISOString() }) + "\n");
    if (advance) row.activity.turn = ++row.turn;
  }
  function answer(row, content, { phone = false, time, phase = "final_answer" } = {}) {
    const id = crypto.randomUUID();
    append(row, [
      ["user.message", { messageId: id, interactionId: id, content: phone ? "# herdr-phone-abc check" : "Check" }],
      ["assistant.message", { originatingMessageId: id, interactionId: id, turnId: id, phase, content }],
      ["assistant.turn_end", { turnId: id }],
    ], time);
  }
  return {
    rows, answer, append, restart, pair, transport,
    poll: () => coordinator.observe(chats, rows, new Map([["maps", workspace]])),
    replies: () => chats.thread(workspace, 999).turns.map(turn => turn.reply),
    work: () => chats.thread(workspace, 999).turns.map(turn => turn.message),
    alerts: (device = "phone") => chats.decisions(device),
    watch: () => coordinator.answer(workspace, { message: "Let me know when River finishes" }, "phone", 1),
    select: () => coordinator.answer(workspace, { message: "How is Forest" }, "phone", 1),
    target: () => coordinator.focus("maps", "phone")?.target.title,
    read: through => chats.read("maps", "phone", through),
    link: enabled => chats.syncLinks(enabled ? [workspace] : []),
  };
}

test("a new phone gets pending decisions and new completions, not a backlog of old alerts", async t => {
  const f = fixture(t);
  const [river, forest] = f.rows;
  f.answer(river, "First.");
  f.answer(forest, "Which route?");
  await f.poll();
  f.pair("new");
  f.restart();
  f.answer(river, "Second.");
  await f.poll();
  assert.deepEqual(f.alerts("new"), [{ id: "maps", turn: 2 }, { id: "maps", turn: 3, kind: "finished" }]);
  assert.deepEqual(f.alerts().map(a => a.turn), [1, 2, 3]);
  assert.deepEqual(f.replies(), ["River: First.", "Forest: Which route?", "River: Second."]);
});

test("a watched turn notifies once with the verified answer or just the turn status", async t => {
  for (const kind of ["status only", "no final", "verified"]) {
    const f = fixture(t);
    const [river] = f.rows;
    river.status = kind === "status only" ? "unavailable" : "busy";
    river.activity.state = "working";
    f.append(river, [["user.message", { messageId: "m", interactionId: "i" }]], Date.now(), false);
    assert.match((await f.watch()).reply, /I'll notify you/);
    f.restart();
    if (kind !== "status only") river.status = "live";
    river.activity.state = "done";
    f.append(river, [
      ["assistant.message", { originatingMessageId: "m", interactionId: "i", turnId: "t",
        phase: kind === "verified" ? "final_answer" : "commentary", content: "Four points." }],
      ["assistant.turn_end", { turnId: "t" }],
    ]);
    await f.poll();
    await f.poll();
    assert.deepEqual(f.replies(), [kind === "verified" ? "River: Four points." : "River finished its turn."], kind);
    assert.deepEqual(f.alerts(), [{ id: "maps", turn: 1, kind: "finished" }]);
  }
});

test("a transient directory failure defers a phone result without raising a false warning", async t => {
  const f = fixture(t);
  assert.equal((await f.select()).reply, "Sent to Forest.");
  f.answer(f.rows[1], "Four points.", { phone: true });
  f.rows[1].activity.state = "done";
  const directory = f.transport.directory;
  f.transport.directory = async () => { throw Error("Disconnected"); };
  await f.poll();
  f.transport.directory = directory;
  await f.poll();
  assert.deepEqual(f.replies(), ["Forest: Four points."]);
  assert.deepEqual(f.alerts(), [{ id: "maps", turn: 1, kind: "finished" }]);
});

for (const state of ["idle", "done"]) {
  test(`an unanswered phone request ending ${state} gets one warning, not a completion`, async t => {
    const f = fixture(t);
    const forest = f.rows[1];
    assert.equal((await f.select()).reply, "Sent to Forest.");
    await f.poll();
    assert.deepEqual(f.replies(), []);
    f.answer(forest, "Interrupted.", { phone: true, phase: "commentary" });
    forest.activity.state = state;
    f.restart();
    await f.poll();
    await f.poll();
    assert.deepEqual(f.alerts(), [{ id: "maps", turn: 1 }]);
    f.answer(forest, "Later desktop task.");
    await f.poll();
    assert.deepEqual(f.replies(), [
      "Forest: I couldn't verify the result. Check the desktop chat before retrying.",
      "Forest: Later desktop task.",
    ]);
  });
}

test("two agents finish offline, including a phone request, without stealing the reply target", async t => {
  const f = fixture(t);
  const [river, forest] = f.rows;
  f.answer(river, "Old history.", { time: 1 });
  assert.equal((await f.select()).reply, "Sent to Forest.");
  f.answer(forest, "Done, exactly!", { phone: true });
  f.answer(river, "First.");
  f.answer(river, "Second.");
  f.restart();
  await f.poll();
  f.restart();
  await f.poll();
  assert.deepEqual(f.replies(), ["River: First.", "River: Second.", "Forest: Done, exactly!"]);
  assert.equal(f.target(), "Forest");
  assert.deepEqual(f.alerts().map(a => a.turn), [1, 2, 3]);
  f.read(2);
  f.restart();
  await f.poll();
  assert.deepEqual(f.alerts(), [{ id: "maps", turn: 3, kind: "finished" }]);
});

test("only verified finals count, and unlinking prevents catch-up across a new link", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const f = fixture(t);
  const [river, forest] = f.rows;
  f.answer(river, "Working.", { phase: "commentary" });
  f.answer(river, "Blocker: Missing file.");
  f.answer(forest, "Which route?");
  await f.poll();
  assert.deepEqual(f.replies(), ["River: Blocker: Missing file.", "Forest: Which route?"]);
  assert.ok(f.alerts().every(item => !item.kind));
  assert.equal((await f.select()).reply, "Sent to Forest.");
  f.link(false);
  t.mock.timers.tick(100);
  f.answer(river, "Private.");
  f.answer(forest, "Private phone task.", { phone: true });
  await f.poll();
  t.mock.timers.tick(100);
  f.link(true);
  f.answer(river, "Public.");
  await f.poll();
  assert.deepEqual(f.replies(), ["River: Blocker: Missing file.", "Forest: Which route?", "River: Public."]);
  assert.deepEqual(f.alerts(), [{ id: "maps", turn: 2 }, { id: "maps", turn: 3, kind: "finished" }]);
});

test("an idle tab, a closed session and an unfinished message do not produce a result", async t => {
  const f = fixture(t);
  const [river, forest] = f.rows;
  await f.poll();
  f.answer(forest, "Unverified.");
  forest.status = "saved";
  f.append(river, [
    ["user.message", { messageId: "m", interactionId: "i", turnId: "0" }],
    ["assistant.intent", { intent: "Check the river crossing" }],
    ["assistant.message", { originatingMessageId: "m", interactionId: "i", turnId: "t",
      phase: "final_answer", content: "Not yet." }],
  ]);
  await f.poll();
  assert.deepEqual(f.replies(), []);
  f.append(river, [["assistant.turn_end", { turnId: "t" }]], Date.now(), false);
  await f.poll();
  assert.deepEqual(f.replies(), ["River: Not yet."]);
  assert.deepEqual(f.work(), ["Check the river crossing"]);
});

test("a recorded synthetic Autopilot tool completion delivers only its successful summary", async t => {
  const f = fixture(t);
  f.append(f.rows[0], [
    ["user.message", { messageId: "m", interactionId: "i", agentMode: "autopilot" }],
    ["assistant.message", { originatingMessageId: "m", interactionId: "i", turnId: "2",
      toolRequests: [{ name: "task_complete", toolCallId: "tc", arguments: { summary: "Survey: ready!" } }] }],
    ["tool.execution_complete", { toolCallId: "tc", interactionId: "i", turnId: "2", success: true }],
    ["session.task_complete", { summary: "Survey: ready!", success: true }],
    ["assistant.turn_end", { turnId: "2" }],
  ]);
  await f.poll();
  assert.deepEqual(f.replies(), ["River: Survey: ready!"]);
});
