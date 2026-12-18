import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";

const read = path => readFileSync(new URL("../defaults/" + path, import.meta.url), "utf8");

test("MCP menu retains the clicked native preset and reports configured, not live, metadata", async () => {
  const calls = [], store = new Map([["unrelated", { keep: true }]]);
  const space = { id: "s", machine: null, active: true, tabs: [
    { id: "current", active: true, name: "Bob", status: "working" },
    { id: "target", name: "Clanker", status: "working" },
  ] };
  const requests = [];
  const description = Object.freeze({ target: { workspace: "s", sourceTab: "target", preset: "copilot" },
    runtime: { installed: true }, draft: { model: null, reasoning: null, autopilot: null, connections: null },
    capabilities: { mcp: { status: "ready", scope: "launch", entries: [
      { id: "fictional", name: "Fictional MCP", enabled: true, source: "user", connectivity: "unknown",
        control: "launch-only", actions: { enable: false, disable: true } },
    ] }, plugins: { status: "unsupported", scope: "inherited", entries: [] } } });
  const service = { async describeLaunchProfile(request) {
    requests.push(request); return { ok: true, value: description };
  }, async prepareProfileLaunch() { assert.fail("No validation requested"); } };
  const host = { panes: () => [
    { tab: "target", terminal: "t1", program: { key: "copilot", agent: true } },
    { tab: "current", terminal: "t9", focused: true, program: { key: "hermes", agent: true } },
  ], terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => service };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target");
  const menu = open(calls.pop().props);
  menu.click("chat-action-mcp");
  const panel = open(calls.pop().props);
  await panel.settle();
  assert.deepEqual(requests, [{ machine: null, workspace: "s", sourceTab: "target", preset: "copilot" }]);
  assert.match(panel.text.join(" "), /Configured enabled.*current.session.*unknown/i);
  assert.match(panel.text.join(" "), /connectivity.*unknown/i);
  assert.match(panel.text.join(" "), /live.*unavailable/i);
  assert.match(panel.text.join(" "), /Plugins.*unavailable/i);
  assert.match(panel.text.join(" "), /not saved.*not applied/i);
  assert.deepEqual([...store], [["unrelated", { keep: true }]]);
  assert.equal(space.tabs[0].active, true);
  assert.deepEqual(calls, []);
});

test("mounted MCP draft validates through the real profile service without dispatch or retention", async () => {
  const calls = [], requests = [], store = new Map([["other-chat", { unchanged: true }]]);
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "target", status: "working" },
    { id: "other", active: true }] };
  const runtime = { installed: true, identity: "fictional", revision: "1", source: "fixture",
    argv: ["fictional-agent"], flags: { mcpEnable: true, mcpDisable: true } };
  const metadata = { mcp: { status: "ready", scope: "launch", revision: "m1", entries: [
    { id: "fixture-mcp", name: "Fictional MCP", enabled: true, source: "workspace",
      restriction: "allowed", availability: "detected", control: "launch-only",
      actions: { enable: false, disable: true } },
  ] }, plugins: { status: "unsupported", scope: "inherited", revision: null, entries: [] } };
  const real = createLaunchProfileService({ captureTarget: request => ({
    machine: request.machine, workspace: request.workspace, sourceTab: request.sourceTab,
    preset: request.preset, folder: "fictional-folder",
  }), readRuntime: async () => runtime,
  readCatalog: async () => ({ status: "unsupported", models: [] }),
  readConnections: async () => metadata });
  let original;
  const service = { async describeLaunchProfile(request) {
    const result = await real.describeLaunchProfile(request);
    original = result.value; return result;
  }, async prepareProfileLaunch(request) {
    requests.push(request); return real.prepareProfileLaunch(request);
  } };
  const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
    terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => service };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target"); open(calls.pop().props).click("chat-action-mcp");
  const panel = open(calls.pop().props);
  await panel.settle();
  panel.click("mcp-disable-fixture-mcp");
  panel.click("mcp-validate"); await panel.settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].description, original);
  assert.deepEqual(requests[0].draft, { model: null, reasoning: null, autopilot: null,
    connections: { mcp: { enabled: [], disabled: ["fixture-mcp"] },
      builtins: null, plugins: { enabled: [], disabled: [] } } });
  assert.equal(original.draft.connections, null);
  assert.match(panel.text.join(" "), /Validated.*not saved.*not applied/i);
  panel.key("chat-mcp", "escape");
  panel.click("mcp-validate"); await panel.settle();
  assert.equal(requests.length, 1);
  assert.deepEqual([...store], [["other-chat", { unchanged: true }]]);
  assert.deepEqual(calls, []);
  assert.equal(space.tabs[1].active, true);
});

test("MCP controls reject stale captured terminals, rebinding and disconnect before service calls", async () => {
  for (const change of ["recreated", "rebound", "offline", "connecting", "deleted", "different-machine"]) {
    const calls = [], store = new Map(), space = { id: "s", machine: "fixture", active: true,
      tabs: [{ id: "target", name: "Bob" }, { id: "focused", active: true }] };
    const pane = { tab: "target", terminal: "fixture/t1", program: { key: "copilot" } };
    const terminal = { address: "fixture/t1", created_ms: 1 };
    let layout = "ready", invoked = false;
    const host = { panes: () => [pane], terminals: () => [terminal],
      machines: () => [{ name: "fixture", layout }],
      createNativeLaunchProfileService: () => { invoked = true; assert.fail("Stale target reached service"); } };
    const open = options => mount(options, [space], calls, store, host);
    open().right("chat-target");
    const menuOptions = calls.pop().props, captured = menuOptions.chatMenu;
    const menu = open(menuOptions);
    if (change === "recreated") terminal.created_ms = 2;
    if (change === "rebound") pane.program.key = "hermes";
    if (change === "offline") layout = "unavailable";
    if (change === "connecting") layout = "loading";
    if (change === "deleted") space.tabs = [];
    if (change === "different-machine") space.machine = "replacement";
    menu.click("chat-action-mcp");
    assert.deepEqual(calls, [], change);
    const panel = open({ chatMcp: captured });
    await panel.settle();
    assert.match(panel.text.join(" "), /unavailable|disconnected|connecting|changed/i, change);
    assert.equal(invoked, false, change);
    assert.equal(store.size, 0);
  }
});

test("MCP does not guess Bob from a title or focused preset; exact configured shortcut binding is accepted", async () => {
  const calls = [], requests = [], store = new Map(), space = { id: "s", machine: null, active: true,
    tabs: [{ id: "target", name: "Bob" }, { id: "focused", active: true }] };
  const host = { panes: () => [
    { tab: "target", terminal: "t1", program: { key: "shell" } },
    { tab: "focused", terminal: "t9", focused: true, program: { key: "copilot" } },
  ], terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => ({
    async describeLaunchProfile(request) { requests.push(request); return { ok: false, code: "unavailable" }; },
  }) };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target");
  const unbound = open(calls.pop().props);
  unbound.click("chat-action-mcp");
  assert.deepEqual(calls, []);
  assert.match(unbound.text.join(" "), /preset.*unavailable/i);
  store.set('erik-conversations.direct.["s","hermes"]', { id: "target" });
  open().right("chat-target");
  open(calls.pop().props).click("chat-action-mcp");
  const panel = open(calls.pop().props);
  await panel.settle();
  assert.equal(requests[0].preset, "hermes");
  assert.match(panel.text.join(" "), /metadata unavailable/i);
  assert.deepEqual([...store], [['erik-conversations.direct.["s","hermes"]', { id: "target" }]]);
});

test("MCP metadata failures stay unknown and unsupported requests cannot validate or mutate state", async () => {
  for (const status of ["unknown", "failed", "unsupported"]) {
    const calls = [], store = new Map(), space = { id: "s", machine: null, active: true,
      tabs: [{ id: "target", status: "working" }] };
    const target = { machine: null, space: "s", tab: "target", terminals: ["t1"], created: { t1: 1 },
      profile: { preset: "copilot", keys: ["copilot"], bound: [] } };
    const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
      terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => ({
        async describeLaunchProfile() { return { ok: true, value: { target: { machine: null,
          workspace: "s", sourceTab: "target", preset: "copilot" }, runtime: { installed: true },
          capabilities: { mcp: { status, scope: "inherited", entries: [{ id: "unknown",
            name: "Fictional unknown", enabled: null, source: "unknown", control: "unsupported",
            actions: { enable: false, disable: false } }] },
          plugins: { status: "unsupported", scope: "inherited", entries: [] } } } }; },
        prepareProfileLaunch() { assert.fail("Unsupported request reached preparation"); },
      }) };
    const panel = mount({ chatMcp: target }, [space], calls, store, host);
    await panel.settle();
    panel.click("mcp-enable-unknown"); panel.click("mcp-disable-unknown"); panel.click("mcp-validate");
    await panel.settle();
    assert.match(panel.text.join(" "), /Configured unknown.*current-session effective state: unknown/i);
    assert.match(panel.text.join(" "), /unavailable.*runtime.*policy/i);
    assert.deepEqual(calls, []);
    assert.equal(store.size, 0);
  }
});

test("MCP preparation rejects metadata revisions without claiming a pending or applied launch", async () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "target" }] };
  let revision = "first";
  const real = createLaunchProfileService({ captureTarget: request => ({ machine: null,
    workspace: "s", sourceTab: "target", preset: "copilot", folder: "fictional-folder" }),
  readRuntime: async () => ({ installed: true, identity: "fictional", source: "fixture",
    argv: ["fictional-agent"], flags: { mcpDisable: true } }),
  readCatalog: async () => ({ status: "unsupported", models: [] }),
  readConnections: async () => ({ mcp: { status: "ready", scope: "launch", revision, entries: [
    { id: "fixture", name: "Fictional MCP", enabled: true, source: "user", restriction: "allowed",
      availability: "detected", control: "launch-only", actions: { enable: false, disable: true } },
  ] }, plugins: { status: "unsupported", entries: [] } }) });
  const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
    terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => real };
  const open = options => mount(options, [space], calls, new Map(), host);
  open().right("chat-target"); open(calls.pop().props).click("chat-action-mcp");
  const panel = open(calls.pop().props);
  await panel.settle(); panel.click("mcp-disable-fixture");
  revision = "changed"; panel.key("chat-mcp", "enter"); await panel.settle();
  assert.match(panel.text.join(" "), /Validation failed.*metadata changed/i);
  assert.doesNotMatch(panel.text.join(" "), /Validated transient/);
  assert.deepEqual(calls, []);
});

test("MCP capture rejects ambiguous terminal incarnations instead of selecting the first match", () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "target" }] };
  const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
    terminals: () => [{ address: "t1", created_ms: 1 }, { address: "t1", created_ms: 1 }] };
  const open = options => mount(options, [space], calls, new Map(), host);
  open().right("chat-target"); const menu = open(calls.pop().props);
  menu.click("chat-action-mcp");
  assert.deepEqual(calls, []);
  assert.match(menu.text.join(" "), /identity unavailable/i);
});

test("MCP cancellation drops late validation results and unavailable runtimes never prepare", async () => {
  for (const installed of [true, false]) {
    const calls = [], store = new Map(), requests = [], space = { id: "s", machine: null, active: true,
      tabs: [{ id: "target", status: "working" }] };
    let finish;
    const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
      terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => ({
        async describeLaunchProfile() { return { ok: true, value: {
          target: { machine: null, workspace: "s", sourceTab: "target", preset: "copilot" },
          runtime: { installed }, capabilities: { mcp: { status: "ready", scope: "launch", entries: [
            { id: "fixture", name: "Fictional MCP", enabled: true, source: "user",
              control: "launch-only", actions: { enable: false, disable: true } },
          ] }, plugins: { status: "unsupported", scope: "inherited", entries: [] } },
        } }; },
        prepareProfileLaunch(request) { requests.push(request); return new Promise(resolve => { finish = resolve; }); },
      }) };
    const open = options => mount(options, [space], calls, store, host);
    open().right("chat-target"); open(calls.pop().props).click("chat-action-mcp");
    const panel = open(calls.pop().props);
    await panel.settle(); panel.click("mcp-disable-fixture"); panel.click("mcp-validate");
    if (installed) {
      assert.equal(requests.length, 1);
      panel.key("chat-mcp", "escape");
      finish({ ok: true, value: {} });
    } else assert.match(panel.text.join(" "), /runtime unavailable/i);
    await panel.settle();
    assert.equal(requests.length, installed ? 1 : 0);
    assert.doesNotMatch(panel.text.join(" "), /Validated transient/);
    assert.equal(store.size, 0);
    assert.deepEqual(calls, []);
  }
});

test("a core-reset address reuse between menu capture and confirmation never stops the replacement", async () => {
  const roots = [{ address: "t1", parent: null, created_ms: 1 }];
  const row = { address: "t1", parent: null, created_ms: 2, state: "live", status: { state: "working" } };
  const lifecycle = [];
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "target", status: "idle" }] };
  const host = {
    panes: () => [{ id: "p1", tab: "target", terminal: "t1" }],
    terminals: () => roots,
    notify: () => {},
    exec: async (_bin, args) => {
      let value;
      if (args[0] === "server") value = { core: { id: "replacement-core", name: "local" } };
      else if (args[0] === "machine") value = { machines: [] };
      else if (args[0] === "ls") value = { terminals: [row], machines: [] };
      else if (args[0] === "get") value = row;
      else { lifecycle.push(args); value = { key: "esc", outcome: "stopped" }; }
      return { stdout: JSON.stringify(value), code: 0, stderr: "" };
    },
  };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target");
  open(calls.pop().props).click("chat-action-stop");
  const panel = open(calls.pop().props);
  await panel.settle();
  panel.click("tree-execute"); await panel.settle();
  assert.deepEqual(lifecycle, []);
  assert.match(panel.text.join(" "), /Incomplete/);
});

for (const action of ["force", "close"]) test(`mounted menu ${action} cancellation preserves focus and groups without lifecycle commands`, async () => {
  const calls = [], lifecycle = [], store = new Map([["erik-conversations.v1.s",
    [{ id: 1, name: "Keep group", members: ["target"], folded: false, tint: 0 }]]]);
  const original = structuredClone([...store]);
  const space = { id: "s", machine: null, active: true, tabs: [
    { id: "current", active: true, status: "idle" }, { id: "target", status: "working" },
  ] };
  const row = { address: "t1", parent: null, created_ms: 1, state: "live", status: { state: "working" } };
  const host = {
    panes: () => [{ pane: "p1", tab: "target", terminal: "t1" }],
    terminals: () => [{ address: "t1", parent: null, created_ms: 1 }],
    notify: () => {},
    exec: async (_bin, args) => {
      let value;
      if (args[0] === "server") value = { core: { id: "fictional", name: "local" } };
      else if (args[0] === "machine") value = { machines: [] };
      else if (args[0] === "ls") value = { terminals: [row], machines: [] };
      else { lifecycle.push(args); value = row; }
      return { code: 0, stdout: JSON.stringify(value), stderr: "" };
    },
  };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target");
  open(calls.pop().props).click(`chat-action-${action}`);
  const options = calls.pop().props;
  assert.equal(options.treeControl.target.tab, "target");
  const panel = open(options);
  await panel.settle();
  assert.match(panel.text.join(" "), /no retained transcript guarantee/i);
  if (action === "close") assert.match(panel.text.join(" "), /whole clicked tab/);
  panel.key("tree-control", "escape");
  panel.click("tree-execute"); await panel.settle();
  assert.deepEqual(lifecycle, []);
  assert.deepEqual([...store], original);
  assert.equal(space.tabs[0].active, true);
});

test("mounted menu Stop reaches visible-child descendants while preserving inactive unread/grouped chats", async () => {
  const calls = [], controls = [], store = new Map([["erik-conversations.v1.s",
    [{ id: 1, name: "Keep group", members: ["target"], folded: false, tint: 0 }]]]);
  const space = { id: "s", machine: null, active: true, tabs: [
    { id: "current", active: true, status: "idle" }, { id: "target", status: "idle" }, { id: "child", status: "idle" },
  ] };
  const rows = [{ address: "t1", state: "live", status: { state: "idle" } },
    { address: "t2", parent: "t1", state: "live", status: { state: "idle" } },
    { address: "t3", parent: "t2", state: "live", status: { state: "idle" }, die_with_parent: false },
    { address: "t9", state: "live", status: { state: "idle" } }];
  const host = {
    panes: () => [{ pane: "p1", tab: "target", terminal: "t1" }, { pane: "p2", tab: "child", terminal: "t2" },
      { pane: "p9", tab: "current", terminal: "t9" }],
    terminals: () => rows.map(t => ({ ...t, status: t.status.state })),
    notify: notice => calls.push({ notice }),
    exec: async (_, args) => {
      let response;
      if (args[0] === "server") response = { core: { id: "fictional", name: "fictional-host" } };
      else if (args[0] === "machine") response = { machines: [] };
      else if (args[0] === "ls") response = { terminals: structuredClone(rows), hidden_finished: 0, machines: [] };
      else if (args[0] === "interrupt") {
        controls.push(["interrupt", args[1]]);
        response = { key: "esc", outcome: args[1] === "t1" ? "stopped" : "still_working" };
      } else assert.fail(`Unexpected control ${args[0]}`);
      return { code: 0, stdout: JSON.stringify(response), stderr: "" };
    },
  };
  const open = options => mount(options, [space], calls, store, host);
  open().right("chat-target");
  open(calls.pop().props).click("chat-action-unread");
  const original = structuredClone([...store]);
  rows[1].status.state = rows[2].status.state = "working";
  open().right("chat-target");
  const menu = open(calls.pop().props);
  menu.click("chat-action-stop");
  const panel = open(calls.pop().props);
  await panel.settle();
  assert.match(panel.text.join(" "), /t1.*3.*recursive/);
  panel.click("tree-execute");
  await panel.settle();
  assert.deepEqual(controls, [["interrupt", "t1"], ["interrupt", "t2"], ["interrupt", "t3"]]);
  assert.match(panel.text.join(" "), /Incomplete.*3.*Survivors: t2, t3/);
  assert.deepEqual([...store], original);
  assert.equal(space.tabs[0].active, true);
  assert.ok(calls.some(c => c.notice?.body?.includes("t2, t3")));
});

test("manual unread persists through runtime changes and clears only on deliberate chat opening", async () => {
  const calls = [], store = new Map([["legacy-group", [{ name: "Keep" }]]]);
  const space = { id: "s", machine: null, active: true,
    tabs: [{ id: "t", status: "idle", active: true }, { id: "other", status: "idle" }] };
  const open = options => mount(options, [space], calls, store);
  open().right("chat-t");
  open(calls.pop().props).click("chat-action-unread");
  assert.ok(open().tips.includes("Unread"));
  for (const status of ["working", "blocked", "done", "error", null, "idle"]) {
    space.tabs[0].status = status;
    const ui = open();
    assert.ok(ui.tips.includes("Unread"));
    await ui.settle();
    assert.ok(ui.tips.includes("Unread"));
  }
  open().right("chat-t");
  calls.pop();
  open().click("chat-other");
  assert.ok(open().tips.includes("Unread"));
  open().click("chat-t", { modifiers: { shift: true } });
  calls.pop();
  assert.ok(open().tips.includes("Unread"));
  open().click("chat-t");
  assert.ok(!open().tips.includes("Unread"));
  assert.deepEqual(store.get("legacy-group"), [{ name: "Keep" }]);
});

test("unread menu revalidates idle reports and qualified identity at activation", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: "remote", active: true, tabs: [{ id: "t", status: "idle" }] };
  let layout = "ready", status = "idle";
  const host = { machines: () => [{ name: "remote", layout }],
    panes: () => [{ tab: "t", terminal: "remote/root" }],
    terminals: () => [{ address: "remote/root", state: "live", status }] };
  const options = { chatMenu: { machine: "remote", space: "s", tab: "t", terminals: ["remote/root"] } };
  const open = () => mount(options, [space], calls, store, host);
  for (const value of ["working", "blocked", "error", "done", null]) {
    status = value;
    space.tabs[0].status = value;
    assert.ok(!open().has("chat-action-unread"));
  }
  status = "idle";
  space.tabs[0].status = "idle";
  for (const value of ["loading", "unavailable"]) {
    layout = value;
    assert.ok(!open().has("chat-action-unread"));
  }
  layout = "ready";
  const stale = open();
  status = "blocked";
  stale.click("chat-action-unread");
  assert.equal(store.size, 0);
  status = "idle";
  const moved = open();
  space.machine = "different";
  moved.click("chat-action-unread");
  assert.equal(store.size, 0);
  space.machine = "remote";
  const deleted = open();
  space.tabs = [];
  deleted.click("chat-action-unread");
  assert.equal(store.size, 0);
});

test("unread survives offline deletion gaps and clears only after authoritative deletion", () => {
  const calls = [], store = new Map();
  const remote = { id: "s", machine: "remote", active: true, tabs: [{ id: "t", status: "idle" }] };
  const other = { id: "s", machine: "other", tabs: [{ id: "t", status: "idle" }] };
  let layout = "ready";
  const host = { machines: () => [{ name: "remote", layout }, { name: "other", layout: "ready" }] };
  const all = [remote, other], open = options => mount(options, all, calls, store, host);
  open().right("chat-t");
  open(calls.pop().props).click("chat-action-unread");
  other.active = true;
  remote.active = false;
  assert.ok(!open().tips.includes("Unread"));
  open().click("chat-t");
  remote.active = true;
  other.active = false;
  layout = "unavailable";
  assert.ok(open().tips.includes("Unread"));
  remote.tabs = [];
  open();
  remote.tabs = [{ id: "t", status: "idle" }];
  layout = "loading";
  assert.ok(open().tips.includes("Unread"));
  layout = "ready";
  assert.ok(open().tips.includes("Unread"));
  remote.tabs = [];
  open();
  remote.tabs = [{ id: "t", status: "idle" }];
  assert.ok(!open().tips.includes("Unread"));
});

test("folded attention counts unread once per chat independently of urgent runtime and shortcut opening", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true,
    tabs: [{ id: "t", status: "idle" }, { id: "b", status: "blocked" }] };
  store.set("erik-conversations.v1.s", [{ id: 0, name: "Work", members: ["t", "t", "b"], folded: true }]);
  store.set('erik-conversations.direct.["s","copilot"]', { id: "t" });
  const host = { panes: () => [{ tab: "t", terminal: "root" }],
    terminals: () => [{ address: "root", state: "live", status: "idle" },
      { address: "child", parent: "root", state: "live", status: "idle" }] };
  const open = options => mount(options, [space], calls, store, host);
  const menu = open({ chatMenu: { machine: null, space: "s", tab: "t", terminals: [] } });
  menu.click("chat-action-unread");
  assert.ok(open().tips.includes("Unread: 1"));
  assert.ok(open().tips.includes("Awaiting input: 1"));
  assert.ok(!open().has("chat-t"));
  open().click("fold-0");
  assert.ok(open().tips.includes("Unread"));
  const ui = open();
  ui.click("children-t");
  assert.ok(open().tips.includes("Unread"));
  open({ part: "rail" }).click("agent-copilot");
  assert.ok(!open().tips.includes("Unread"));
});

test("chat menus capture the pointer and inactive chat without selecting or mutating reminders", () => {
  const calls = [], store = new Map([["fictional-unread", true]]);
  const space = { id: "remote/s", machine: "remote", active: true,
    tabs: [{ id: "remote/current", active: true }, { id: "remote/target", name: "Target", named: true }] };
  const host = {
    machines: () => [{ name: "remote", layout: "ready" }],
    panes: () => [{ tab: "remote/target", terminal: "remote/root" }],
  };
  const ui = mount(null, [space], calls, store, host);
  ui.right("chat-remote/target", { position: { x: 997, y: 731 } });
  assert.equal(ui.stopped, 1);
  assert.deepEqual(calls, [{ mod: "erik-conversations", kind: "popup", width: 236,
    at: { x: 997, y: 731 }, props: { chatMenu: {
      machine: "remote", space: "remote/s", tab: "remote/target", terminals: ["remote/root"],
    } } }]);
  assert.equal(space.tabs[0].active, true);
  assert.deepEqual([...store], [["fictional-unread", true]]);
  const menu = calls.pop();
  space.tabs[0].active = false;
  space.tabs[1].active = true;
  mount(menu.props, [space], calls, store, host).click("chat-action-rename");
  assert.deepEqual(calls, [["tab.rename", { id: "remote/target" }]]);
});

test("chat menus skip disabled Rename, cancel safely and explain connecting or stale targets", async () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "t" }] };
  let layout = "loading";
  const host = { machines: () => [{ name: null, layout }] };
  const options = { chatMenu: { machine: null, space: "s", tab: "t", terminals: [] } };
  const menu = mount(options, [space], calls, new Map(), host);
  assert.ok(menu.text.includes("Machine connecting. Wait to rename."));
  menu.click("chat-action-rename");
  assert.deepEqual(calls, []);
  menu.key("chat-menu", "down");
  menu.key("chat-menu", "enter");
  assert.equal(calls.pop().props.tab, "t");
  layout = "unavailable";
  const cancel = mount(options, [space], calls, new Map(), host);
  assert.ok(cancel.text.includes("Machine disconnected. Reconnect to rename."));
  cancel.key("chat-menu", "escape");
  cancel.click("chat-action-edit");
  assert.deepEqual(calls, []);
  layout = "ready";
  const stale = mount(options, [space], calls, new Map(), host);
  space.tabs = [];
  stale.click("chat-action-rename");
  await stale.settle();
  assert.ok(stale.text.includes("Chat no longer available"));
  stale.key("chat-menu", "up");
  stale.key("chat-menu", "enter");
  assert.deepEqual(calls, []);
});

test("chat menu activation revalidates captured machine and space, never incidental focus", () => {
  const calls = [], space = { id: "s", machine: "remote", tabs: [{ id: "t" }, { id: "current", active: true }] };
  let layout = "ready";
  const options = { chatMenu: { machine: "remote", space: "s", tab: "t", terminals: ["remote/root"] } };
  const host = { machines: () => [{ name: "remote", layout }] };
  const menu = mount(options, [space], calls, new Map(), host);
  layout = "unavailable";
  menu.key("chat-menu", "enter");
  assert.deepEqual(calls, []);
  layout = "ready";
  space.machine = "different";
  menu.click("chat-action-rename");
  menu.click("chat-action-edit");
  assert.deepEqual(calls, []);
});

test("keyboard menu navigation and outside cancellation do not open the target chat", () => {
  const calls = [], space = { id: "s", machine: null, tabs: [{ id: "t" }] };
  const options = { chatMenu: { machine: null, space: "s", tab: "t", terminals: [] } };
  const menu = mount(options, [space], calls);
  menu.key("chat-menu", "down");
  menu.key("chat-menu", "up");
  menu.key("chat-menu", "space");
  assert.deepEqual(calls, [["tab.rename", { id: "t" }]]);
  calls.length = 0;
  const cancelled = mount(options, [space], calls);
  cancelled.cancel();
  cancelled.key("chat-menu", "enter");
  cancelled.click("chat-action-rename");
  assert.deepEqual(calls, []);
  assert.ok(!mount(null, [space], calls).has("children-t"));
});

test("workspace and chat selection target existing identities, not new terminals", () => {
  const layout = JSON.parse(read("layouts/erik-conversations.json"));
  const calls = [];
  const spaces = [
    { id: "a", name: "One", tabs: [] },
    { id: "b", name: "Two", active: true, tabs: [{ id: "t", name: "Chat" }] },
  ];
  for (const block of layout.children.find(n => n.id === "body").children) {
    const content = block.content;
    if (content.mod !== "erik-conversations") continue;
    const ui = mount(content.props, spaces, calls);
    if (block.id === "rail") ui.click("space-a");
    if (block.id === "sidebar") ui.click("chat-t");
  }
  assert.deepEqual(calls, [["space.select", { id: "a" }], ["tab.select", { id: "t" }]]);
});

test("New group wraps the clicked existing chat once and preserves native order and other groups", () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "other", active: true }, { id: "clicked", named: true, name: "Fictional history" }] };
  const original = structuredClone(space.tabs);
  const store = new Map([["erik-conversations.v1.s", [
    { id: 4, name: "Legacy", members: ["clicked", "other"], folded: true, tint: 2 },
  ]]]);
  const open = props => mount(props, [space], calls, store);
  open().click("fold-4");
  open().right("chat-clicked");
  open(calls.pop().props).click("chat-action-group");
  const form = open(calls.pop().props);
  form.submit("Fictional project");
  const groups = store.get("erik-conversations.v1.s");
  assert.deepEqual(groups[0], { id: 4, name: "Legacy", members: ["other"], folded: false, tint: 2 });
  assert.deepEqual(groups[1].members, ["clicked"]);
  assert.equal(groups[1].name, "Fictional project");
  assert.deepEqual(space.tabs, original);
  assert.equal(open().text.filter(t => t === "Fictional history").length, 1);
  assert.deepEqual(calls, []);
});

test("a renamed, collapsed group survives reload without changing terminal identities", () => {
  const calls = [], store = new Map();
  const space = { id: "a", active: true, tabs: [{ id: "x", named: true, name: "Alpha" }, { id: "y", named: true, name: "Beta" }] };
  const open = props => mount(props, [space], calls, store);
  open().click("new-group");
  open(calls.pop().props).submit("Work");
  open().right("chat-x");
  open(calls.pop().props).click("chat-action-edit");
  open(calls.pop().props).click("target-0");
  open().click("rename-0");
  open(calls.pop().props).submit("Build");
  open().click("fold-0");
  space.tabs[0].name = "New title";
  const restored = open();
  assert.ok(restored.text.includes("Build") && restored.text.includes("Beta"));
  assert.ok(!restored.has("chat-x"));
  restored.click("fold-0");
  open().right("chat-x");
  open(calls.pop().props).click("chat-action-edit");
  open(calls.pop().props).click("standalone");
  open().click("fold-0");
  assert.ok(open().has("chat-x"));
  assert.deepEqual(calls, []);
});

test("Bob uses the workspace machine's configured preset and unavailable Clanker never launches", async () => {
  const calls = [], space = { id: "remote/a", machine: "remote", active: true, tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    knownAgents: async ({ on }) => {
      assert.equal(on, "remote");
      return [{ key: "copilot", installed: true, run: ["my-copilot"] }, { key: "hermes", installed: false }];
    },
    notify: n => calls.push(n.title),
  });
  ui.click("new-chat");
  await ui.settle();
  await ui.click("copilot");
  ui.click("new-chat");
  await ui.settle();
  await ui.click("hermes");
  assert.deepEqual(calls, [["tab.new", { space: space.id, argv: ["my-copilot"] }], "Hermes not found on remote"]);
});

test("agent shortcuts select their direct session without taking over ordinary chats", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [{ id: "other", index: 1 }] };
  const host = {
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["my-copilot"] }],
    panes: () => space.tabs.map(tab => ({ tab: tab.id, terminal: tab.id, program: { key: "copilot" } })),
    terminals: () => space.tabs.map(tab => ({ address: tab.id, state: "live" })),
  };
  const rail = () => mount({ part: "rail" }, [space], calls, store, host);
  assert.ok(!mount(null, [space], calls, store, host).text.includes("Bob"));
  space.tabs.push({ id: "unrelated", named: true, name: "Bob / Direct" });
  const launcher = rail();
  await launcher.click("agent-copilot");
  assert.equal(calls[0][0], "tab.new");
  const { name, argv } = calls[0][1];
  assert.deepEqual(argv, ["my-copilot"]);
  space.tabs.push({ id: "direct", named: true, name });
  await launcher.settle();
  space.tabs[2].name = "My assistant";
  calls.length = 0;
  await rail().click("agent-copilot");
  assert.deepEqual(calls, [["tab.select", { id: "direct" }]]);
  const sidebar = mount(null, [space], calls, store, host);
  assert.ok(sidebar.text.includes("Bob") && sidebar.text.includes("My assistant"));
  sidebar.right("chat-direct");
  mount(calls.pop().props, [space], calls, store, host).click("chat-action-edit");
  const edit = mount(calls.pop().props, [space], calls, store, host);
  assert.ok(edit.has("standalone"));
});

test("Bob and Clanker keep the same bound saved chat after grouping, folding and reload", async () => {
  for (const key of ["copilot", "hermes"]) {
    const calls = [], space = { id: "s", machine: null, active: true,
      tabs: [{ id: "saved", named: true, name: "Fictional saved history" }, { id: "active", active: true }] };
    const binding = `erik-conversations.direct.${JSON.stringify(["s", key])}`;
    const record = { kind: "bound", id: "saved" };
    const store = new Map([[binding, record]]);
    const open = props => mount(props, [space], calls, store, {
      knownAgents() { assert.fail("grouping or bound shortcut must not inspect or launch a runtime"); },
    });
    open().right("chat-saved");
    open(calls.pop().props).click("chat-action-group");
    open(calls.pop().props).submit("Fictional team");
    const sidebar = open();
    assert.ok(!sidebar.has(`fold-agent-${key}`));
    assert.equal(sidebar.text.filter(t => t === "Fictional saved history").length, 1);
    sidebar.click("fold-0");
    assert.ok(!open().has("chat-saved"));
    assert.equal(store.get("erik-conversations.v1.s")[0].folded, true);
    await open({ part: "rail" }).click(`agent-${key}`);
    assert.deepEqual(calls, [["tab.select", { id: "saved" }]]);
    assert.deepEqual(store.get(binding), record);
    assert.deepEqual(space.tabs.map(t => t.id), ["saved", "active"]);
    calls.length = 0;
    open().click("fold-0");
    open().right("chat-saved");
    open(calls.pop().props).click("chat-action-edit");
    open(calls.pop().props).click("standalone");
    assert.ok(open().has(`fold-agent-${key}`));
    assert.deepEqual(store.get(binding), record);
    assert.deepEqual(calls, []);
  }
});

test("cancelled, stale and disconnected grouping never changes groups or substitutes focus", () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "clicked" }, { id: "active", active: true }] };
  const groups = [{ id: 3, name: "Keep", members: ["active"], folded: true, tint: 1 }];
  const store = new Map([["erik-conversations.v1.s", groups]]);
  let connection = "ready";
  const open = props => mount(props, [space], calls, store, {
    machines: () => [{ name: null, layout: connection }],
  });
  const menu = () => {
    open().right("chat-clicked");
    return open(calls.pop().props);
  };
  const form = () => { menu().click("chat-action-group"); return open(calls.pop().props); };
  const cancelled = form();
  cancelled.click("cancel");
  cancelled.submit("Cancelled");
  const offline = form();
  connection = "unavailable";
  offline.submit("Offline");
  menu().click("chat-action-group");
  assert.deepEqual(calls, []);
  connection = "ready";
  const stale = form();
  space.tabs.shift();
  stale.submit("Stale");
  assert.deepEqual(store.get("erik-conversations.v1.s"), groups);
  assert.deepEqual(space.tabs.map(t => t.id), ["active"]);
  assert.deepEqual(calls, []);
});

test("group membership recovery keeps existing groups and ignores malformed or duplicate members", () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "a" }, { id: "b" }] };
  const store = new Map([["erik-conversations.v1.s", [
    null, { id: 1, name: "Legacy", members: ["b", "b", "missing", "a"], folded: true },
    { id: 2, name: "Other", members: ["a"], folded: false, tint: 2 },
  ]]]);
  const open = props => mount(props, [space], calls, store);
  open().click("fold-1");
  open().right("chat-a");
  open(calls.pop().props).click("chat-action-group");
  const form = open(calls.pop().props);
  form.submit("   ");
  assert.equal(store.get("erik-conversations.v1.s").length, 2);
  form.submit("Recovered");
  form.submit("Duplicate submit");
  const groups = store.get("erik-conversations.v1.s");
  assert.deepEqual(groups.map(g => [g.id, g.name, g.members]),
    [[1, "Legacy", ["b"]], [2, "Other", []], [3, "Recovered", ["a"]]]);
  assert.deepEqual(calls, []);
});

test("a late direct tab binds after reload without a second launch", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const host = { knownAgents: async () => [{ key: "hermes", installed: true, run: ["hermes"] }] };
  const rail = () => mount({ part: "rail" }, [space], calls, store, host);
  await rail().click("agent-hermes");
  const { name } = calls[0][1];
  const restored = rail();
  space.tabs.push({ id: "late", named: true, name });
  await restored.settle();
  await restored.click("agent-hermes");
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
  assert.deepEqual(calls.at(-1), ["tab.select", { id: "late" }]);
});

test("a restored shell is not a live agent and replacement requires confirmation", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const host = {
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
    panes: () => [{ tab: "saved", terminal: "old", program: { key: "shell" } }],
    terminals: () => [{ address: "old", state: "live" }],
  };
  const rail = () => mount({ part: "rail" }, [space], calls, store, host);
  await rail().click("agent-copilot");
  space.tabs.push({ id: "saved", name: calls[0][1].name, named: true });
  const restored = rail();
  assert.ok(restored.text.includes("Saved chat"));
  assert.ok(mount(null, [space], calls, store, host).text.includes("Bob (saved)"));
  calls.length = 0;
  restored.click("agent-copilot");
  restored.click("recover-copilot");
  await restored.settle();
  assert.deepEqual(calls, [["tab.select", { id: "saved" }]]);
  await restored.click("confirm-copilot");
  assert.equal(calls[1][0], "tab.new");
  assert.deepEqual(calls[1][1].argv, ["copilot"]);
  assert.equal(space.tabs[0].id, "saved");
});

test("folded Tabs and inactive spaces count each non-idle report, unless offline", () => {
  const store = new Map(), calls = [];
  const space = { id: "a", machine: null, active: true,
    tabs: ["working", "done", "blocked", null, "working", "idle"].map((status, i) => ({ id: String(i), status })) };
  const open = () => mount(null, [space], calls, store);
  open().click("new-group");
  mount(calls.pop().props, [space], calls, store).submit("Work");
  for (const id of ["0", "1", "2"]) {
    open().right(`chat-${id}`);
    mount(calls.pop().props, [space], calls, store).click("chat-action-edit");
    mount(calls.pop().props, [space], calls, store).click("target-0");
  }
  open().click("fold-0");
  assert.ok(open().tips.includes("Awaiting input: 1"));
  assert.ok(open().text.includes("Unknown"));
  space.active = false;
  space.name = "Work";
  const rail = mount({ part: "rail" }, [space], calls, store);
  assert.ok(rail.text.includes("Work") && rail.tips.includes("Awaiting input: 1"));
  assert.ok(rail.tips.includes("Working: 2") && rail.tips.includes("Done: 1"));
  assert.ok(!rail.text.includes("Idle") && !rail.text.includes("0"));
  space.active = true;
  const offline = mount(null, [space], calls, store, { machines: () => [{ name: null, layout: "unavailable" }] });
  assert.ok(offline.text.includes("Offline") && !offline.tips.includes("Awaiting input: 1"));
});

test("split tabs distinguish errors from input and do not attribute them to the last pane", () => {
  const space = { id: "a", machine: null, active: true, tabs: [{ id: "t", index: 1, status: "blocked", panes: 2 }] };
  const ui = mount(null, [space], [], new Map(), {
    panes: () => [{ tab: "t", terminal: "one", program: { key: "copilot" } },
      { tab: "t", terminal: "two", program: { key: "hermes" } }],
    terminals: () => [{ address: "one", status: "error", state: "live" }, { address: "two", status: "working", state: "live" }],
  });
  assert.ok(ui.tips.includes("Error") && !ui.tips.includes("Awaiting input"));
  assert.ok(ui.text.includes("1  2 panes"));
});

test("live descendants use left arrow/count disclosure while right-click only opens the menu", async () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "chat", named: true, name: "Build" }] };
  const host = {
    panes: () => [{ tab: "chat", terminal: "root" }],
    terminals: () => [
      { address: "root", state: "live" },
      { address: "helper", name: "Research", state: "live", parent: "root", status: "working" },
      { address: "child", name: "Review", state: "live", parent: "helper", status: "blocked" },
      { address: "gone", name: "Finished", state: "exited", parent: "root" },
      { address: "other", name: "Elsewhere", state: "live", parent: "unrelated" },
    ],
  };
  const ui = mount(null, [space], calls, new Map(), host);
  assert.ok(ui.text.includes("2") && !ui.text.includes("Research"));
  ui.right("chat-chat");
  assert.equal(calls.pop().kind, "popup");
  await ui.settle();
  assert.ok(!ui.text.includes("Research"));
  ui.click("children-chat");
  assert.equal(ui.stopped, 2);
  await ui.settle();
  assert.ok(ui.text.includes("Research") && ui.text.includes("Review"));
  assert.ok(ui.text.indexOf("\u25be") < ui.text.indexOf("2"));
  assert.ok(!ui.text.includes("Finished") && !ui.text.includes("Elsewhere"));
  ui.click("helper-child");
  ui.click("children-chat");
  await ui.settle();
  assert.ok(!ui.text.includes("Review"));
  assert.deepEqual(calls, [["terminal.peek", { terminal: "child" }]]);
  assert.ok(mount({ part: "rail" }, [space], calls, new Map(), host).tips.includes("Awaiting input: 1"));
});

test("hidden subagents count only unseen turns, including when their parent has no report", async () => {
  const child = { address: "child", parent: "root", state: "live", status: "done", turn: 7, labels: { "herdr.seen": "7" } };
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "t", status: "idle" }] };
  const host = {
    panes: () => [{ tab: "t", terminal: "root" }],
    terminals: () => [{ address: "root", state: "live" }, child],
  };
  const store = new Map();
  const rail = () => mount({ part: "rail" }, [space], [], store, host);
  assert.ok(!rail().tips.includes("Done: 1"));
  child.status = "idle";
  child.turn++;
  assert.ok(rail().tips.includes("Done: 1"));
  child.labels = {};
  child.status = "done";
  const ui = mount(null, [space], [], store, host);
  ui.click("children-t");
  await ui.settle();
  ui.click("helper-child");
  assert.ok(!rail().tips.includes("Done: 1"));
  child.turn++;
  assert.ok(rail().tips.includes("Done: 1"));
});

test("disclosed children focus their existing panes without opening the parent or launching", async () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "parent" }, { id: "current", active: true }] };
  const ui = mount(null, [space], calls, new Map(), {
    panes: () => [{ tab: "parent", terminal: "root" }, { tab: "current", terminal: "child" }],
    terminals: () => [{ address: "root", state: "live" },
      { address: "child", parent: "root", state: "live", name: "Fictional child" }],
  });
  ui.click("children-parent");
  await ui.settle();
  ui.click("helper-child");
  assert.deepEqual(calls, [["pane.focus", { terminal: "child" }]]);
  assert.equal(space.tabs[1].active, true);
});

test("Documents toggles a hidden Files panel without touching the selected tab", () => {
  const layout = JSON.parse(read("layouts/erik-conversations.json"));
  const calls = [];
  const bar = mount(layout.children[0].content.props, [], calls);
  bar.click("documents");
  const panel = layout.children[1].children.find(n => n.id === calls[0][1].id);
  assert.equal(panel.content.mod, "files");
  assert.equal(panel.hidden, true);
  bar.click("documents");
  assert.deepEqual(calls, Array(2).fill(["layout.toggle", { id: "documents" }]));
});

test("Files reopens the chosen document only in the original workspace and folder", async () => {
  const store = new Map(), reads = [];
  const space = { id: "a", active: true, folder: "/project", machine: "host" };
  const open = async () => {
    const ui = mount({ rememberPreview: true }, [space], [], store, {
      localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
      focused: () => ({}), window: () => null,
      exec: async cmd => cmd === "sh" ? { code: 0, stdout: "f\0guide.md\0" } : { code: 1 },
      readTextFile: async path => { reads.push(path); return null; },
    }, "files");
    await ui.settle();
    return ui;
  };
  const first = await open();
  first.click("file-guide.md");
  await first.settle();
  space.id = "b";
  await open();
  space.id = "a";
  space.folder = "/other";
  await open();
  space.folder = "/project";
  const restored = await open();
  assert.deepEqual(reads, ["/project/guide.md", "/project/guide.md"]);
  assert.ok(restored.text.includes("This file is no longer available"));
  restored.click("files-back");
  await open();
  assert.equal(reads.length, 2);
});

const workspaceKey = space => `erik-conversations.workspace.${JSON.stringify([space.machine ?? null, space.id])}`;
const chatFolderKey = (space, tab) => `erik-conversations.chat-folder.${JSON.stringify([space.machine ?? null, space.id, tab])}`;

test("workspace context menu stays at the pointer and targets an inactive workspace", () => {
  const calls = [], spaces = [{ id: "a", name: "One", active: true, tabs: [] }, { id: "b", name: "Two", tabs: [] }];
  const rail = mount({ part: "rail" }, spaces, calls);
  rail.right("space-b", { position: { x: 932, y: 440 } });
  const menu = calls.pop();
  assert.equal(rail.stopped, 1);
  assert.equal(menu.kind, "popup");
  assert.deepEqual(menu.at, { x: 932, y: 440 });
  mount(menu.props, spaces, calls).click("workspace-action-0");
  assert.deepEqual(calls, [["space.rename", { id: "b" }]]);
  assert.equal(spaces[0].active, true);
});

test("hide survives reload, retains attention and identity, and restore never stops sessions", () => {
  const calls = [], store = new Map(), spaces = [
    { id: "a", name: "One", active: true, machine: null, tabs: [{ id: "t", status: "blocked" }] },
    { id: "b", name: "Two", tabs: [] },
  ];
  const open = props => mount(props, spaces, calls, store);
  open({ part: "rail" }).right("space-a");
  open(calls.pop().props).click("workspace-action-2");
  assert.deepEqual(calls, [["space.select", { id: "b" }]]);
  calls.length = 0;
  const restoredRail = open({ part: "rail" });
  assert.ok(!restoredRail.has("space-a") && restoredRail.has("space-b"));
  assert.ok(restoredRail.text.includes("Hidden workspaces (1)"));
  assert.ok(restoredRail.tips.includes("Awaiting input: 1"));
  restoredRail.click("hidden-spaces");
  const hidden = open(calls.pop().props);
  hidden.click("restore-a");
  assert.ok(open({ part: "rail" }).has("space-a"));
  assert.deepEqual(spaces[0].tabs.map(t => t.id), ["t"]);
  assert.deepEqual(calls, []);
});

test("remove opens the existing native confirmation rather than closing directly", () => {
  const calls = [], space = { id: "b", name: "Project", machine: null, tabs: [] };
  mount({ part: "rail" }, [space], calls).right("space-b");
  mount(calls.pop().props, [space], calls).click("workspace-action-3");
  const confirmation = calls.pop();
  assert.equal(confirmation.mod, "confirm");
  assert.match(confirmation.props.detail, /stops all terminals/);
  assert.match(confirmation.props.detail, /files.*not deleted/);
  assert.deepEqual(confirmation.props.command, { name: "space.close", args: { id: "b", confirmed: true } });
  assert.deepEqual(calls, []);
});

test("offline and stale workspace menus never rename, edit or remove the wrong target", () => {
  const calls = [], space = { id: "remote/s", name: "Remote", machine: "remote", tabs: [] };
  const host = { machines: () => [{ name: "remote", layout: "unavailable" }] };
  mount({ part: "rail" }, [space], calls, new Map(), host).right("space-remote/s");
  const options = calls.pop().props;
  const store = new Map(), menu = mount(options, [space], calls, store, host);
  for (const n of [0, 1, 3]) menu.click(`workspace-action-${n}`);
  assert.deepEqual(calls, []);
  menu.click("workspace-action-2");
  assert.equal(store.get(workspaceKey(space)).hidden, true);
  const available = [space];
  const stale = mount(options, available, calls, store, { machines: () => [{ name: "remote", layout: "ready" }] });
  available.length = 0;
  stale.click("workspace-action-3");
  assert.deepEqual(calls, []);
});

test("a folderless workspace binds its unassigned root after reload without another launch", async () => {
  const calls = [], store = new Map(), spaces = [];
  mount({ part: "rail" }, spaces, calls, store).click("add-space");
  const form = mount(calls.pop().props, spaces, calls, store);
  form.input(0, "Notes");
  await form.click("workspace-save");
  assert.equal(calls.length, 1);
  const [command, launch] = calls[0];
  assert.equal(command, "space.new");
  assert.equal(launch.name, "Notes");
  assert.equal(launch.folder, "/home/test");
  assert.equal(launch.machine, "");
  const space = { id: "new", name: "Notes", machine: null, active: true,
    tabs: [{ id: "initial", name: launch.tab, named: true, active: true }] };
  spaces.push(space);
  mount({ part: "rail" }, spaces, calls, store);
  mount({ part: "rail" }, spaces, calls, store);
  assert.equal(store.get(workspaceKey(space)).root, null);
  assert.deepEqual(calls.at(-1), ["tab.rename", { id: "initial", name: "" }]);
  assert.equal(calls.filter(c => c[0] === "space.new").length, 1);
  assert.equal(store.get("erik-conversations.workspace-launches").length, 0);
  const chats = mount(null, spaces, calls, store);
  chats.click("new-chat"); await chats.settle(); chats.click("shell");
  assert.deepEqual(calls.at(-1), ["tab.new", { space: "new", folder: "/home/test" }]);
});

test("create validates before persisting, guards duplicate submit, and cancellation prevents late creation", async () => {
  const calls = [], store = new Map();
  let finish;
  const host = { exec: () => new Promise(resolve => { finish = resolve; }) };
  const form = mount({ workspaceAction: "new", machine: null }, [], calls, store, host);
  form.input(0, "Build"); form.input(1, "/project");
  const first = form.click("workspace-save");
  form.click("workspace-save");
  assert.equal(store.size, 0);
  form.click("workspace-cancel");
  finish({ code: 0 });
  await first;
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
  const retry = mount({ workspaceAction: "new", machine: null }, [], calls, store);
  retry.input(0, "Build"); retry.input(1, "relative");
  await retry.click("workspace-save"); await retry.settle();
  assert.ok(retry.text.includes("Use an absolute folder path."));
  assert.equal(store.size, 0);
  assert.deepEqual(calls, []);
});

test("workspace and chat paths validate on the remote machine and only change future launches", async () => {
  const calls = [], checked = [], store = new Map();
  const space = { id: "remote/s", name: "Project", machine: "remote", active: true, folder: "/old",
    tabs: [{ id: "remote/t", active: true }] };
  const host = {
    machines: () => [{ name: "remote", layout: "ready" }],
    panes: () => [{ tab: "remote/t", cwd: "/live" }],
    exec: async (cmd, argv, options) => { checked.push([cmd, argv, options]); return { code: 0 }; },
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
  };
  const bar = mount({ part: "bar" }, [space], calls, store, host);
  bar.click("workspace-path");
  const form = mount(calls.pop().props, [space], calls, store, host);
  assert.ok(form.text.includes("Live folder (unchanged): /live"));
  assert.ok(!form.has("browse-workspace"));
  form.input(1, "/default"); form.input(2, "/override");
  await form.click("workspace-save");
  assert.deepEqual(checked.map(c => [c[1].at(-1), c[2].on]), [["/default", "remote"], ["/override", "remote"]]);
  assert.deepEqual(calls, []);
  assert.equal(space.folder, "/old");
  assert.equal(store.get(workspaceKey(space)).root, "/default");
  assert.equal(store.get(chatFolderKey(space, "remote/t")), "/override");
  const chats = mount(null, [space], calls, store, host);
  chats.click("new-chat"); await chats.settle(); await chats.click("copilot");
  assert.deepEqual(calls.at(-1), ["tab.new", { space: space.id, argv: ["copilot"], folder: "/override" }]);
  space.tabs[0].active = false;
  const rail = mount({ part: "rail" }, [space], calls, store, host);
  await rail.click("agent-copilot");
  assert.equal(calls.at(-1)[1].folder, "/default");
});

test("invalid or disconnected paths leave stored defaults unchanged, and clearing overrides inherits", async () => {
  const calls = [], store = new Map(), space = { id: "s", machine: null, active: true, folder: "/native",
    tabs: [{ id: "t", active: true }] };
  store.set(workspaceKey(space), { root: "/saved", hidden: true });
  store.set(chatFolderKey(space, "t"), "/override");
  const options = { workspaceAction: "paths", space: "s", machine: null, tab: "t" };
  const invalid = mount(options, [space], calls, store, { exec: async () => ({ code: 1 }) });
  invalid.input(1, "/missing");
  await invalid.click("workspace-save");
  assert.equal(store.get(workspaceKey(space)).root, "/saved");
  let resolve;
  let layout = "ready";
  const late = mount(options, [space], calls, store, {
    exec: () => new Promise(r => { resolve = r; }),
    machines: () => [{ name: null, layout }],
  });
  late.input(2, "");
  const work = late.click("workspace-save");
  layout = "unavailable"; resolve({ code: 0 }); await work;
  assert.equal(store.get(workspaceKey(space)).root, "/saved");
  const clear = mount(options, [space], calls, store);
  clear.input(1, ""); clear.input(2, "");
  await clear.click("workspace-save");
  assert.deepEqual(store.get(workspaceKey(space)), { root: null, hidden: true });
  assert.equal(store.get(chatFolderKey(space, "t")), null);
  const chats = mount(null, [space], calls, store);
  chats.click("new-chat"); await chats.settle(); chats.click("shell");
  assert.deepEqual(calls, [["tab.new", { space: "s", folder: "/home/test" }]]);
});

test("Windows folder checks quote literal paths and fall back only when remote sh is missing", async () => {
  const calls = [], checked = [], space = { id: "s", machine: "win", tabs: [] };
  const folder = "C:\\a $b; (c) 'quoted'\u2019";
  const form = mount({ workspaceAction: "paths", space: "s", machine: "win" }, [space], calls, new Map(), {
    machines: () => [{ name: "win", layout: "ready" }],
    exec: async (cmd, argv, options) => {
      checked.push([cmd, argv, options]);
      if (cmd === "sh") throw new Error("cannot start sh: program not found");
      return { code: 0 };
    },
  });
  form.input(1, folder);
  await form.click("workspace-save");
  assert.equal(checked[1][0], "powershell");
  assert.equal(checked[1][2].on, "win");
  assert.ok(checked[1][1].at(-1).includes("''quoted''\u2019\u2019"));
  assert.deepEqual(calls, []);
});

test("malformed metadata is ignored and launch folders stay scoped to stable machine/space/tab IDs", async () => {
  const calls = [], store = new Map(), space = { id: "s", machine: null, active: true, tabs: [{ id: "t", active: true }] };
  store.set(workspaceKey(space), { root: { folder: "/wrong" }, hidden: "yes" });
  store.set(chatFolderKey(space, "t"), { folder: "/wrong" });
  store.set("erik-conversations.workspace-launches", [null, 3, { token: "Workspace bad", root: {}, machine: null }]);
  const ui = mount(null, [space], calls, store);
  ui.click("new-chat"); await ui.settle(); ui.click("shell");
  assert.deepEqual(calls.pop(), ["tab.new", { space: "s" }]);
  store.set(workspaceKey({ id: "s", machine: "other" }), { root: "/wrong", hidden: true });
  assert.ok(mount({ part: "rail" }, [space], calls, store).has("space-s"));
});

test("native mod clones keep every workspace overlay in the personal copy without migrating shared keys", () => {
  const calls = [], store = new Map(), space = { id: "s", name: "Project", machine: null, tabs: [] };
  const clone = source => source.replaceAll('mod: "erik-conversations"', 'mod: "personal"');
  const open = props => mount(props, [space], calls, store, {}, "erik-conversations", clone);
  const rail = open({ part: "rail" });
  rail.click("add-space");
  assert.equal(calls.pop().mod, "personal");
  rail.right("space-s");
  const menu = calls.pop();
  assert.equal(menu.mod, "personal");
  open(menu.props).click("workspace-action-1");
  assert.equal(calls.pop().mod, "personal");
  open(menu.props).click("workspace-action-2");
  assert.equal(store.get(workspaceKey(space)).hidden, true);
});

function mount(props, spaces, calls, store = new Map(), overrides = {}, mod = "erik-conversations", transform = source => source) {
  const events = new Map();
  const text = [], tips = [], inputs = [];
  let view, stopped = 0;
  function element() {
    let id;
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "id") id = args[0];
      if (key === "on_click") events.set(id, args[0]);
      if (key === "on_mouse_down" && args[0] === "right") events.set(`right:${id}`, args[1]);
      if (key === "on_key_down") events.set(`key:${id}`, args[0]);
      if (key === "tooltip") tips.push(args[0]);
      if (key === "child" && typeof args[0] === "string") text.push(args[0]);
      if (key === "when" && args[0]) args[1](el);
      return el;
    } });
    return el;
  }
  let submit;
  const host = {
    openOverlay: options => calls.push(options), closeOverlay() { view?.close?.(); },
    Input: { new: element }, InputState: { new: ({ value = "" } = {}) => {
      const input = {
        focus() {}, release() {}, value: () => value, set_value: v => { value = v; },
        on(key, fn) { if (key === "submit") submit = fn; },
      };
      inputs.push(input);
      return input;
    } },
    View: class {}, div: element, svg: element, v_flex: element, h_flex: element,
    props: () => props, spaces: () => spaces, panes: () => [],
    terminals: () => [], agents: () => [],
    machines: () => [{ name: null, layout: "ready" }], theme: () => ({}),
    window: () => ({ platform: "linux" }), settings: () => ({}), home: () => "/home/test",
    exec: async () => ({ code: 0 }), pickFolder: async () => null,
    shared: key => store.get(key), setShared: (key, value) => store.set(key, structuredClone(value)),
    run: (...args) => calls.push(args),
    ...overrides,
  };
  if (mod === "erik-conversations") {
    for (const file of ["workspace-actions.js", "unread.js", "tree-controls.js", "tree-panel.js", "chat-mcp.js", "chat-menu.js"]) {
      const module = read(`mods/erik-conversations/${file}`);
      const names = [...module.matchAll(/^export (?:async )?(?:const|function|class) (\w+)/gm)].map(m => m[1]);
      const src = module.replace(/^import .*;$/gm, "").replace(/^export /gm, "") + `\nreturn { ${names.join(", ")} };`;
      Object.assign(host, new Function(...Object.keys(host), src)(...Object.values(host)));
    }
  }
  const src = transform(read(`mods/${mod}/main.js`)).replace(/^import .*;$/gm, "").replace("export default class", "return class");
  const Mod = new Function(...Object.keys(host), src)(...Object.values(host));
  view = new Mod();
  const tasks = [], timers = [];
  const cx = { notify() {}, stop_propagation() { stopped++; }, focus_handle: () => ({ focus() {} }),
    timer: { every() {}, after(ms, fn) { timers.push(fn); } }, spawn(fn) {
    const task = fn(cx);
    tasks.push(task);
    return task;
  } };
  view.init?.(props, cx);
  view.render(cx);
  return { text, tips, get stopped() { return stopped; }, has: id => events.has(id), async settle() {
    tips.length = 0;
    while (tasks.length) await Promise.all(tasks.splice(0));
    for (const fn of timers.splice(0)) fn(cx);
    text.length = 0;
    events.clear();
    view.render(cx);
  }, input(index, value) { inputs[index].set_value(value); },
  submit(name) { inputs[0].set_value(name); submit({}, cx); },
  key(id, key) { return this.click(`key:${id}`, { key }); },
  cancel() { view.close?.(); },
  right(id, event) { return this.click(`right:${id}`, event); }, click: (id, event = {}) => {
    assert.ok(events.has(id), `missing ${id}`);
    return events.get(id)(event, cx);
  } };
}
