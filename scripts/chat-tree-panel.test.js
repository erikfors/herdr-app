import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function mount(action, target, runtime) {
  const text = [], events = new Map(), tasks = [], reports = [];
  let panel;
  function element() {
    let id;
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "id") id = args[0];
      if (key === "on_click") events.set(id, args[0]);
      if (key === "on_key_down") events.set("key:" + id, args[0]);
      if (key === "child" && typeof args[0] === "string") text.push(args[0]);
      if (key === "when" && args[0]) args[1](el);
      return el;
    } });
    return el;
  }
  const host = { div: element, h_flex: element, v_flex: element, theme: () => ({}),
    closeOverlay: () => panel.close(), openOverlay: () => {}, exec() {}, terminals() {}, panes() {}, spaces() {}, machines() {} };
  for (const name of ["tree-controls", "tree-panel"]) {
    const source = readFileSync(new URL(`../defaults/mods/erik-conversations/${name}.js`, import.meta.url), "utf8");
    const names = [...source.matchAll(/^export (?:async )?(?:function|class|const) (\w+)/gm)].map(m => m[1]);
    Object.assign(host, new Function(...Object.keys(host), source.replace(/^import .*;$/gm, "")
      .replace(/^export /gm, "") + `\nreturn {${names.join(",")}};`)(...Object.values(host)));
  }
  const cx = { spawn: fn => tasks.push(fn(cx)), notify() {}, stop_propagation() {},
    focus_handle: () => ({ focus() {} }) };
  panel = new host.ChatTreePanel({ treeControl: { action, target }, overlay: "fictional" }, cx,
    result => reports.push(result), runtime);
  const render = () => { text.length = 0; events.clear(); panel.render(cx); };
  render();
  return { text, reports, async settle() { while (tasks.length) await Promise.all(tasks.splice(0)); render(); },
    click(id) { assert.ok(events.has(id), `Missing ${id}`); events.get(id)({}, cx); render(); },
    key(key) { events.get("key:tree-control")({ key }, cx); render(); } };
}

test("mounted force control requires explicit multi-root choice and warns before commands; Escape cancels", async () => {
  const target = { machine: null, space: "s", tab: "t", terminals: ["t1", "t9"] };
  const calls = [], runtime = { snapshot: async () => ({
    terminals: [{ address: "t1", state: "live" }, { address: "t2", parent: "t1", state: "live" },
      { address: "t9", state: "live" }], identities: { $local: "fictional" }, gaps: [],
  }), command: async (...args) => calls.push(args) };
  const panel = mount("force", target, runtime);
  await panel.settle();
  assert.ok(panel.text.join(" ").includes("Choose an agent root"));
  assert.match(panel.text.join(" "), /panes.*chat.*disappear/i);
  assert.match(panel.text.join(" "), /no.*transcript.*guarantee/i);
  panel.click("tree-execute");
  assert.deepEqual(calls, []);
  panel.click("tree-root-t1");
  assert.match(panel.text.join(" "), /t1.*2.*recursive/i);
  panel.key("escape");
  panel.click("tree-execute");
  await panel.settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(panel.reports, []);
});

test("mounted Stop exposes full-tree survivors and supports keyboard root choice without force escalation", async () => {
  const target = { machine: null, space: "s", tab: "t", terminals: ["t1", "t9"] };
  const rows = [{ address: "t1", state: "live", status: { state: "working" } },
    { address: "t2", parent: "t1", state: "live", status: { state: "working" } },
    { address: "t9", state: "live", status: { state: "working" } }];
  const calls = [], runtime = { snapshot: async () => ({
    terminals: structuredClone(rows), identities: { $local: "fictional" }, gaps: [],
    panes: [{ pane: "p1", tab: "t", terminal: "t1" }, { pane: "p9", tab: "t", terminal: "t9" }],
    spaces: [{ id: "s", machine: null, tabs: [{ id: "t" }] }], machines: [{ name: null, layout: "ready" }],
  }), command: async (operation, address) => {
    calls.push([operation, address]);
    if (address === "t1") rows[0].status = { state: "idle" };
    return { key: "esc", outcome: address === "t1" ? "stopped" : "still_working" };
  } };
  const panel = mount("stop", target, runtime);
  await panel.settle();
  panel.key("enter");
  assert.deepEqual(calls, []);
  panel.key("down");
  panel.key("enter");
  await panel.settle();
  assert.deepEqual(calls, [["interrupt", "t1"], ["interrupt", "t2"]]);
  assert.equal(panel.reports[0].complete, false);
  assert.match(panel.text.join(" "), /Incomplete.*2.*Survivors: t2/);
  assert.match(panel.text.join(" "), /t1: stopped/);
  assert.match(panel.text.join(" "), /t2: survivor/);
  panel.click("tree-execute");
  await panel.settle();
  assert.equal(calls.length, 2);
});

test("mounted Close confirms whole-tab active work and removes both root trees without touching mixed peers", async () => {
  const target = { machine: null, space: "s", tab: "t", terminals: ["t1", "t9"] };
  const rows = [{ address: "t1", state: "live" }, { address: "t2", parent: "t1", state: "live" },
    { address: "t9", state: "live" }, { address: "t8", state: "live" }];
  const calls = [], runtime = { snapshot: async () => {
    const panes = [{ pane: "p1", tab: "t", terminal: "t1" }, { pane: "p9", tab: "t", terminal: "t9" },
      { pane: "p2", tab: "mixed", terminal: "t2" }, { pane: "p8", tab: "mixed", terminal: "t8" }]
      .filter(p => rows.find(t => t.address === p.terminal).state === "live");
    return { terminals: structuredClone(rows), panes, spaces: [{ id: "s", machine: null,
      tabs: panes.some(p => p.tab === "t") ? [{ id: "t" }, { id: "mixed" }] : [{ id: "mixed" }] }],
    machines: [{ name: null, layout: "ready" }], identities: { $local: "fictional" }, gaps: [] };
  }, command: async (operation, address) => {
    calls.push([operation, address]);
    const row = rows.find(t => t.address === address); row.state = "finished"; return { ...row };
  } };
  const panel = mount("close", target, runtime);
  await panel.settle();
  assert.match(panel.text.join(" "), /whole.*tab.*active work/i);
  assert.deepEqual(calls, []);
  panel.click("tree-execute");
  await panel.settle();
  assert.deepEqual(calls, [["kill", "t1"], ["kill", "t2"], ["kill", "t9"]]);
  assert.equal(panel.reports[0].complete, true);
  assert.match(panel.text.join(" "), /Closed observed.*3/);
  assert.equal(rows[3].state, "live");
});

test("mounted Close names remaining structures instead of treating a queued root-tab close as success", async () => {
  const calls = [];
  const target = { machine: null, space: "s", tab: "root", terminals: [] };
  const runtime = { snapshot: async () => ({
    terminals: [], panes: [{ pane: "root-mod", tab: "root", mod: "fictional" }],
    spaces: [{ id: "s", machine: null, tabs: [{ id: "root" }] }],
    machines: [{ name: null, layout: "ready" }], identities: { $local: "fictional" }, gaps: [],
  }), closeTab: async captured => { calls.push(captured.tab); return null; } };
  const panel = mount("close", target, runtime);
  await panel.settle(); panel.click("tree-execute"); await panel.settle();
  assert.deepEqual(calls, ["root"]);
  assert.equal(panel.reports[0].complete, false);
  assert.match(panel.text.join(" "), /Remaining panes: root-mod/);
  assert.match(panel.text.join(" "), /Remaining tabs: root/);
});
