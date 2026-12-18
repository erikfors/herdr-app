import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function adapter() {
  const source = readFileSync(new URL("../defaults/mods/erik-conversations/tree-controls.js", import.meta.url), "utf8");
  const names = [...source.matchAll(/^export (?:async )?(?:function|class|const) (\w+)/gm)].map(m => m[1]);
  return new Function(source.replace(/^import .*;$/gm, "").replace(/^export /gm, "") +
    `\nreturn { ${names.join(",")} };`)();
}

test("cancelling destructive tree control sends no runtime command", async () => {
  const { controlChatTree } = adapter();
  let calls = 0;
  const result = await controlChatTree("force", { machine: null, space: "s", tab: "t", terminals: ["t1"] },
    { root: "t1", confirmed: false }, { snapshot() { calls++; }, command() { calls++; } });
  assert.equal(result.cancelled, true);
  assert.equal(result.complete, false);
  assert.equal(calls, 0);
});

function fixture(rows, extra = {}) {
  const calls = [], target = { machine: null, space: "s", tab: "t", terminals: ["t1"] };
  const runtime = {
    now: () => 100,
    snapshot: async () => ({
      terminals: structuredClone(rows),
      panes: [{ pane: "p1", tab: "t", terminal: "t1" },
        { pane: "p2", tab: "child-tab", terminal: "t2" },
        { pane: "keep", tab: "child-tab", terminal: "other" }],
      spaces: [{ id: "s", machine: null, tabs: [{ id: "t" }, { id: "child-tab" }] }],
      machines: [{ name: null, layout: "ready" }, { name: "beta", layout: "ready" }],
      identities: { $local: "fixture-core", beta: "beta-core" }, gaps: [],
    }),
    command: async (operation, address) => {
      calls.push([operation, address]);
      const row = rows.find(t => t.address === address);
      if (operation === "kill") { row.state = "finished"; return structuredClone(row); }
      if (operation === "get") return structuredClone(row);
      row.status = { state: "idle" };
      return { key: address, outcome: "stopped" };
    },
    ...extra,
  };
  return { runtime, calls, target };
}

test("force targets deep visible, hidden and outliving descendants, not same-ID remote roots or mixed-tab peers", async () => {
  const { controlChatTree } = adapter();
  const f = fixture([
    { address: "t1", state: "live" },
    { address: "t2", parent: "t1", state: "live", labels: { "herdr.space": "another" } },
    { address: "t3", parent: "t2", state: "finished" },
    { address: "t4", parent: "t3", state: "live", die_with_parent: false },
    { address: "beta/t1", state: "live" },
    { address: "other", state: "live" },
  ]);
  const result = await controlChatTree("force", f.target, { root: "t1", confirmed: true }, f.runtime);
  assert.deepEqual(f.calls.filter(c => c[0] === "kill"), [["kill", "t1"], ["kill", "t2"], ["kill", "t4"]]);
  assert.deepEqual(result.members.map(t => t.address), ["t1", "t2", "t3", "t4"]);
  assert.equal(result.observedComplete, true);
  assert.deepEqual(result.survivors, []);
  assert.deepEqual(result.unknown, []);
});

test("missing explicit roots, stale ownership and disconnected chats never redirect to focus", async () => {
  const { controlChatTree } = adapter();
  for (const change of ["no-root", "missing-root", "changed-pane", "offline"]) {
    const f = fixture([{ address: "t1", state: "live" }, { address: "other", state: "live" }]);
    const snapshot = f.runtime.snapshot;
    f.runtime.snapshot = async () => {
      const s = await snapshot();
      if (change === "changed-pane") s.panes[0].terminal = "other";
      if (change === "offline") s.machines[0].layout = "unavailable";
      return s;
    };
    const root = change === "no-root" ? undefined : change === "missing-root" ? "missing" : "t1";
    const result = await controlChatTree("stop", f.target, { root }, f.runtime);
    assert.equal(result.observedComplete, false, change);
    assert.deepEqual(f.calls, [], change);
    assert.ok(result.gaps.length > 0, change);
  }
});

test("graceful stop reconciles new and disappearing descendants and reports working survivors without force", async () => {
  const { controlChatTree } = adapter();
  const rows = [{ address: "t1", state: "live", status: { state: "working" } },
    { address: "t2", parent: "t1", state: "live", status: { state: "working" } }];
  const f = fixture(rows);
  f.runtime.command = async (operation, address) => {
    f.calls.push([operation, address]);
    if (operation === "get") return { address, state: "finished" };
    if (address === "t1") {
      rows.push({ address: "t3", parent: "t2", state: "live", status: { state: "working" } });
      rows.splice(rows.findIndex(t => t.address === "t2"), 1);
    } else rows.find(t => t.address === address).status = { state: "idle" };
    return { key: address, outcome: "stopped" };
  };
  const result = await controlChatTree("stop", f.target, { root: "t1" }, f.runtime);
  assert.deepEqual(f.calls.filter(c => c[0] === "interrupt"), [["interrupt", "t1"], ["interrupt", "t3"]]);
  assert.deepEqual(result.members.map(t => t.address), ["t1", "t2", "t3"]);
  assert.deepEqual(result.survivors, ["t1"]);
  assert.equal(result.observedComplete, false);
  assert.ok(f.calls.every(c => c[0] !== "kill"));
});

test("Close kills every whole-tab root tree and observes automatic cleanup without closing mixed child tabs", async () => {
  const { controlChatTree } = adapter();
  const rows = [{ address: "t1", state: "live" }, { address: "t2", parent: "t1", state: "live" },
    { address: "t9", state: "live" }, { address: "other", state: "live" }];
  const f = fixture(rows);
  f.target.terminals.push("t9");
  const original = f.runtime.snapshot;
  f.runtime.snapshot = async () => {
    const s = await original();
    s.panes.push({ pane: "p9", tab: "t", terminal: "t9" }, { pane: "mod", tab: "child-tab", terminal: null });
    s.panes = s.panes.filter(p => !p.terminal || rows.find(t => t.address === p.terminal)?.state !== "finished");
    if (!s.panes.some(p => p.tab === "t")) s.spaces[0].tabs = s.spaces[0].tabs.filter(t => t.id !== "t");
    return s;
  };
  f.runtime.closeTab = async () => assert.fail("Automatic terminal cleanup must avoid structural close.");
  const result = await controlChatTree("close", f.target, { confirmed: true }, f.runtime);
  assert.deepEqual(f.calls.filter(c => c[0] === "kill"), [["kill", "t1"], ["kill", "t2"], ["kill", "t9"]]);
  assert.equal(result.complete, true);
  assert.equal(result.structuralComplete, true);
  assert.deepEqual(result.remainingPanes, []);
  assert.equal(rows.find(t => t.address === "other").state, "live");
});

test("partial failures, loss and renamed machine identities remain incomplete without controlling a replacement core", async () => {
  const { controlChatTree } = adapter();
  const f = fixture([{ address: "t1", parent: "beta/t2", state: "live" },
    { address: "beta/t2", parent: "t1", state: "live" },
    { address: "t3", parent: "beta/t2", state: "lost" }]);
  const original = f.runtime.snapshot;
  let reads = 0;
  f.runtime.snapshot = async () => {
    const s = await original();
    if (++reads > 2) s.identities.beta = "replacement";
    return s;
  };
  f.runtime.command = async (operation, address) => {
    f.calls.push([operation, address]);
    throw new Error("fictional command timed out");
  };
  const result = await controlChatTree("force", f.target, { root: "t1", confirmed: true }, f.runtime);
  assert.deepEqual(f.calls, [["kill", "t1"]]);
  assert.equal(result.observedComplete, false);
  assert.deepEqual(result.members.map(m => m.address), ["t1", "beta/t2", "t3"]);
  assert.ok(result.failures.some(m => m.address === "t1"));
  assert.ok(result.unknown.includes("beta/t2"));
  assert.ok(result.unknown.includes("t3"));
});

test("tree work has a total deadline and bounds an endlessly spawning tree without a success claim", async () => {
  const { controlChatTree } = adapter();
  const f = fixture([{ address: "t1", state: "live" }]);
  let clock = 0;
  f.runtime.now = () => clock;
  const snapshot = f.runtime.snapshot;
  f.runtime.snapshot = async () => { clock += 101; return snapshot(); };
  const expired = await controlChatTree("stop", f.target, { root: "t1", budgetMs: 100 }, f.runtime);
  assert.deepEqual(f.calls, []);
  assert.equal(expired.observedComplete, false);
  assert.match(expired.gaps.join(" "), /deadline/i);
  const rows = [{ address: "t1", state: "live" }];
  const spawning = fixture(rows);
  const command = spawning.runtime.command;
  spawning.runtime.command = async (...args) => {
    const response = await command(...args);
    if (args[0] === "kill") rows.push({ address: `t${rows.length + 1}`, parent: args[1], state: "live" });
    return response;
  };
  const bounded = await controlChatTree("force", spawning.target, { root: "t1", confirmed: true }, spawning.runtime);
  assert.equal(bounded.complete, false);
  assert.ok(spawning.calls.filter(c => c[0] === "kill").length <= 4);
  assert.ok(bounded.survivors.length + bounded.unknown.length > 0);
});

test("native boundary joins retained parents using core identity, rejects ambiguous aliases and uses bounded explicit commands", async () => {
  const { createTreeRuntime } = adapter();
  const calls = [];
  const host = {
    exec: async (command, args, options) => {
      calls.push([command, args, options]);
      const response = args[0] === "server" ? { core: { id: "local-core", name: "local-host" } }
        : args[0] === "machine" ? { machines: [{ name: "beta", id: "beta-core", host: "beta-host", state: "connected" }] }
          : args[0] === "ls" ? { terminals: [
            { address: "t1", state: "live" },
            { address: "t2", parent: "local-core/t1", state: "finished" },
            { address: "beta/t3", parent: "local-host/t2", state: "live" },
          ], hidden_finished: 0, machines: [] } : { key: "esc", outcome: "still_working" };
      return { code: 0, stdout: JSON.stringify(response), stderr: "" };
    },
    terminals: () => [], panes: () => [], spaces: () => [],
    machines: () => [{ name: null, layout: "ready" }, { name: "beta", layout: "ready" }],
  };
  const runtime = createTreeRuntime(host);
  const snapshot = await runtime.snapshot(1234);
  assert.deepEqual(snapshot.terminals.map(t => [t.address, t.parent]), [
    ["t1", undefined], ["t2", "t1"], ["beta/t3", "t2"],
  ]);
  assert.equal(snapshot.identities.$local, "local-core");
  await runtime.command("interrupt", "beta/t3", 900);
  assert.deepEqual(calls.at(-1), ["hc", ["interrupt", "beta/t3", "--json", "--timeout", "0.9"], { timeout: 900 }]);
});

test("local core replacement and unresolved ancestry invalidate completion even after an acknowledgement", async () => {
  const { controlChatTree } = adapter();
  const f = fixture([{ address: "t1", state: "live" }]);
  let reads = 0;
  const snapshot = f.runtime.snapshot;
  f.runtime.snapshot = async () => {
    const s = await snapshot();
    if (++reads > 1) s.identities.$local = "replacement";
    s.gaps = ["Missing retained ancestor: t9."];
    return s;
  };
  const result = await controlChatTree("force", f.target, { root: "t1", confirmed: true }, f.runtime);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(result.unknown, ["t1"]);
  assert.equal(result.complete, false);
  assert.ok(result.gaps.includes("Missing retained ancestor: t9."));
});

test("ownership changes before the first command and duplicate ancestry never authorize destructive guessing", async () => {
  const { controlChatTree } = adapter();
  for (const changed of ["ownership", "duplicate"]) {
    const rows = [{ address: "t1", state: "live" }, { address: "t2", parent: "t1", state: "live" }];
    if (changed === "duplicate") rows.push({ address: "t2", parent: "other", state: "live" });
    const f = fixture(rows);
    let reads = 0;
    const snapshot = f.runtime.snapshot;
    f.runtime.snapshot = async () => {
      const s = await snapshot();
      if (changed === "ownership" && ++reads > 1) s.panes[0].terminal = "other";
      return s;
    };
    const result = await controlChatTree("force", f.target, { root: "t1", confirmed: true }, f.runtime);
    assert.deepEqual(f.calls, [], changed);
    assert.equal(result.complete, false, changed);
    assert.ok(result.gaps.length > 0, changed);
  }
});

test("every lifecycle dispatch rejects root and descendant creation replacements from refreshed snapshots or get", async () => {
  const { controlChatTree } = adapter();
  for (const action of ["stop", "force", "close"]) for (const change of ["root", "descendant", "get"]) {
    const rows = [{ address: "t1", parent: null, created_ms: 1, state: change === "descendant" ? "finished" : "live" }];
    if (change === "descendant") rows.push({ address: "t2", parent: "t1", created_ms: 2, state: "live" });
    const f = fixture(rows);
    f.target.created = { t1: 1 };
    let reads = 0;
    const initial = f.runtime.snapshot;
    f.runtime.snapshot = async () => {
      reads++;
      if (change === "root" && reads > 1) rows[0].created_ms = 99;
      if (change === "descendant" && reads > 2) rows[1].created_ms = 99;
      const s = await initial();
      if (change === "get" && reads > 1) s.terminals = [];
      return s;
    };
    const command = f.runtime.command;
    f.runtime.command = async (operation, address) => operation === "get"
      ? { address, parent: null, created_ms: 99, state: "live" } : command(operation, address);
    const result = await controlChatTree(action, f.target, { root: "t1", confirmed: true }, f.runtime);
    assert.deepEqual(f.calls.filter(c => ["interrupt", "kill"].includes(c[0])), [], `${action}/${change}`);
    assert.equal(result.complete, false, `${action}/${change}`);
    assert.ok(result.unknown.includes(change === "descendant" ? "t2" : "t1"), `${action}/${change}`);
    assert.match(result.gaps.join(" "), /creation identity changed/);
  }
});

test("Close preserves uncaptured independent roots appearing after confirmation and expands only proven descendants", async () => {
  const { controlChatTree } = adapter();
  for (const change of ["before-dispatch", "after-root", "reconcile", "descendant"]) {
    const rows = [{ address: "t1", parent: null, created_ms: 1, state: "live" },
      { address: "t2", parent: "t1", created_ms: 2, state: "live" }, { address: "other", parent: null, state: "live" }];
    const f = fixture(rows);
    f.target.created = { t1: 1 };
    let added = false, reads = 0;
    const appear = () => {
      if (added) return;
      added = true;
      if (change === "descendant") rows.push({ address: "late-child", parent: "t2", created_ms: 3, state: "live" });
      else rows.push({ address: "new-root", parent: null, created_ms: 3, state: "live" },
        { address: "new-child", parent: "new-root", created_ms: 4, state: "live", die_with_parent: false });
    };
    const initial = f.runtime.snapshot;
    f.runtime.snapshot = async () => {
      reads++;
      if (change === "before-dispatch" && reads === 2 || change === "reconcile" && reads === 4) appear();
      const s = await initial();
      s.panes = s.panes.filter(p => rows.find(t => t.address === p.terminal)?.state === "live");
      if (added) {
        const address = change === "descendant" ? "late-child" : "new-root";
        if (rows.find(t => t.address === address).state === "live") s.panes.push({ pane: "new-pane", tab: "t", terminal: address });
      }
      s.spaces[0].tabs = s.panes.some(p => p.tab === "t") ? [{ id: "t" }, { id: "child-tab" }] : [{ id: "child-tab" }];
      return s;
    };
    const command = f.runtime.command;
    f.runtime.command = async (...args) => {
      const response = await command(...args);
      if (args[0] === "kill" && args[1] === "t1" && ["after-root", "descendant"].includes(change)) appear();
      return response;
    };
    f.runtime.closeTab = async captured => f.calls.push(["tab.close", captured.tab]);
    const result = await controlChatTree("close", f.target, { confirmed: true }, f.runtime);
    const killed = f.calls.filter(c => c[0] === "kill").map(c => c[1]);
    if (change === "descendant") {
      assert.deepEqual(killed, ["t1", "t2", "late-child"]);
      assert.equal(result.complete, true);
    } else {
      assert.deepEqual(killed, change === "before-dispatch" ? [] : change === "after-root" ? ["t1"] : ["t1", "t2"], change);
      assert.equal(rows.find(t => t.address === "new-root").state, "live", change);
      assert.equal(rows.find(t => t.address === "new-child").state, "live", change);
      assert.equal(result.complete, false, change);
      assert.match(result.gaps.join(" "), /membership changed|uncaptured independent root/);
      assert.ok(result.members.every(m => !["new-root", "new-child"].includes(m.address)), change);
    }
    assert.equal(rows.find(t => t.address === "other").state, "live");
    assert.ok(!f.calls.some(c => c[0] === "tab.close"));
  }
});

test("spawn-pending loss and an unprocessed last-wave idle child are unknown, never full-tree success", async () => {
  const { controlChatTree } = adapter();
  const lost = fixture([{ address: "t1", state: "finished", reason: "spawn_pending" }]);
  const pending = await controlChatTree("force", lost.target, { root: "t1", confirmed: true }, lost.runtime);
  assert.deepEqual(pending.unknown, ["t1"]);
  assert.equal(pending.complete, false);
  const rows = [{ address: "t1", state: "live" }];
  const f = fixture(rows);
  const command = f.runtime.command;
  f.runtime.command = async (...args) => {
    const response = await command(...args);
    if (args[0] === "interrupt") rows.push({ address: `t${rows.length + 1}`, parent: args[1],
      state: "live", status: { state: "idle" } });
    return response;
  };
  const result = await controlChatTree("stop", f.target, { root: "t1" }, f.runtime);
  assert.equal(result.complete, false);
  assert.deepEqual(result.unknown, ["t5"]);
});

test("final disappearance lookup arriving after the deadline cannot turn missing evidence into complete", async () => {
  const { controlChatTree } = adapter();
  const rows = [{ address: "t1", state: "live" }];
  let clock = 0;
  const f = fixture(rows, { now: () => clock });
  f.runtime.command = async (operation, address) => {
    if (operation === "interrupt") { rows.length = 0; return { key: "esc", outcome: "exited" }; }
    clock = 101;
    return { address, state: "finished" };
  };
  const result = await controlChatTree("stop", f.target, { root: "t1", budgetMs: 100 }, f.runtime);
  assert.equal(result.complete, false);
  assert.deepEqual(result.unknown, ["t1"]);
  assert.match(result.gaps.join(" "), /deadline/i);
});

test("Close queues only its confirmed whole root tab after terminal cleanup and verifies disappearance", async () => {
  const { controlChatTree } = adapter();
  const rows = [{ address: "t1", state: "live" }, { address: "other", state: "live" }];
  const f = fixture(rows);
  let closed = false;
  const original = f.runtime.snapshot;
  f.runtime.snapshot = async () => {
    const s = await original();
    s.panes = s.panes.filter(p => p.terminal === "other" || p.terminal === "t1" && rows[0].state === "live");
    if (!closed) s.panes.push({ pane: "root-mod", tab: "t", terminal: null });
    else s.spaces[0].tabs = s.spaces[0].tabs.filter(t => t.id !== "t");
    return s;
  };
  f.runtime.closeTab = async target => { f.calls.push(["tab.close", target.tab]); closed = true; };
  const result = await controlChatTree("close", f.target, { confirmed: true }, f.runtime);
  assert.deepEqual(f.calls, [["kill", "t1"], ["tab.close", "t"]]);
  assert.equal(result.complete, true);
  assert.equal(result.structuralComplete, true);
  assert.equal(rows[1].state, "live");
});

test("Close remains incomplete when a hidden descendant or disconnection appears after the queued root-tab close", async () => {
  const { controlChatTree } = adapter();
  for (const change of ["late-child", "unattributed-root", "offline"]) {
    const rows = [{ address: "t1", state: "live" }];
    const f = fixture(rows);
    let closed = false;
    const initial = f.runtime.snapshot;
    f.runtime.snapshot = async () => {
      const s = await initial();
      s.panes = closed ? [] : rows[0].state === "live" ? [s.panes[0]] : [{ pane: "root-mod", tab: "t", mod: "fictional" }];
      s.spaces[0].tabs = closed ? [] : [{ id: "t" }];
      if (closed && change === "offline") s.machines[0].layout = "unavailable";
      return s;
    };
    f.runtime.closeTab = async () => {
      closed = true;
      if (change === "late-child") rows.push({ address: "late", parent: "t1", state: "live", die_with_parent: false });
      if (change === "unattributed-root") rows.push({ address: "unattributed", parent: null, state: "finished" },
        { address: "unattributed-child", parent: "unattributed", state: "live", die_with_parent: false });
    };
    const result = await controlChatTree("close", f.target, { confirmed: true }, f.runtime);
    assert.equal(result.complete, false, change);
    assert.deepEqual(f.calls.filter(c => c[0] === "kill"), [["kill", "t1"]]);
    if (change === "late-child") assert.deepEqual(result.unknown, ["late"]);
    else if (change === "unattributed-root") assert.deepEqual(result.unknown, ["unattributed", "unattributed-child"]);
    else assert.match(result.gaps.join(" "), /identity\/connection changed/);
  }
});
