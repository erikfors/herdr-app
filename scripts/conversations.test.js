import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect as inspectTasks } from "../defaults/mods/erik-conversations/copilot-tasks.cjs";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";
import { createLaunchProfileHost } from "../defaults/mods/erik-conversations/launch-profile-host.js";
import { projectChatProfile } from "../defaults/mods/erik-conversations/chat-profile-view.js";
import { createChatProfileBinding, ChatProfileDraft, describeLegacyChatProfile } from "../defaults/mods/erik-conversations/chat-profile-binding.js";
import { createStoredLaunchProfileService } from "../defaults/mods/erik-conversations/stored-profile-service.js";

const read = path => readFileSync(new URL("../defaults/" + path, import.meta.url), "utf8");

test("MCP servers… lists the chat's servers and plugins with On/Off and nothing else", async () => {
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
      { id: "quiet", name: "Quiet MCP", enabled: false, source: "workspace" },
    ] }, plugins: { status: "ready", scope: "inherited", entries: [
      { id: "addon", name: "Fictional plugin", enabled: true, source: "user" },
    ] } } });
  const service = { async describeLaunchProfile(request) {
    requests.push(request); return { ok: true, value: description };
  }, async prepareProfileLaunch() { assert.fail("The panel only reads"); } };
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
  assert.deepEqual(panel.text, ["MCP servers", "Fictional MCP", "On", "Quiet MCP", "Off",
    "Plugins", "Fictional plugin", "On", "Change these for new chats in Advanced settings.", "Done"]);
  panel.click("mcp-done");
  assert.ok(panel.closed);
  assert.deepEqual([...store], [["unrelated", { keep: true }]]);
  assert.equal(space.tabs[0].active, true);
  assert.deepEqual(calls, []);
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
    assert.match(panel.text.join(" "), /gone|offline|connecting|changed/i, change);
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
  assert.ok(unbound.tips.includes("Only for agent chats; this one's agent is unknown or changed."));
  store.set('erik-conversations.direct.["s","hermes"]', { id: "target" });
  open().right("chat-target");
  open(calls.pop().props).click("chat-action-mcp");
  const panel = open(calls.pop().props);
  await panel.settle();
  assert.equal(requests[0].preset, "hermes");
  assert.ok(panel.text.includes("Couldn't read this chat's MCP servers."));
  assert.deepEqual([...store], [['erik-conversations.direct.["s","hermes"]', { id: "target" }]]);
});

test("MCP servers that can't be read show one short line", async () => {
  for (const status of ["unknown", "failed", "unsupported"]) {
    const calls = [], store = new Map(), space = { id: "s", machine: null, active: true,
      tabs: [{ id: "target", status: "working" }] };
    const target = { machine: null, space: "s", tab: "target", terminals: ["t1"], created: { t1: 1 },
      profile: { preset: "copilot", keys: ["copilot"], bound: [] } };
    const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
      terminals: () => [{ address: "t1", created_ms: 1 }], createNativeLaunchProfileService: () => ({
        async describeLaunchProfile() { return { ok: true, value: { target: { machine: null,
          workspace: "s", sourceTab: "target", preset: "copilot" }, runtime: { installed: true },
          capabilities: { mcp: { status, scope: "inherited", entries: [] },
          plugins: { status: "unsupported", scope: "inherited", entries: [] } } } }; },
      }) };
    const panel = mount({ chatMcp: target }, [space], calls, store, host);
    await panel.settle();
    assert.deepEqual(panel.text, ["MCP servers", "Couldn't read this chat's MCP servers.", "Done"], status);
    assert.deepEqual(calls, []);
    assert.equal(store.size, 0);
  }
});
test("MCP capture rejects ambiguous terminal incarnations instead of selecting the first match", () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "target" }] };
  const host = { panes: () => [{ tab: "target", terminal: "t1", program: { key: "copilot" } }],
    terminals: () => [{ address: "t1", created_ms: 1 }, { address: "t1", created_ms: 1 }] };
  const open = options => mount(options, [space], calls, new Map(), host);
  open().right("chat-target"); const menu = open(calls.pop().props);
  menu.click("chat-action-mcp");
  assert.deepEqual(calls, []);
  assert.ok(menu.tips.includes("Only for agent chats; this one's agent is unknown or changed."));
});

function chatControlFixture({ tabs = [{ id: "current", active: true }, { id: "target" }], exec, run } = {}) {
  const calls = [], interrupts = [];
  const machineList = [{ name: null, layout: "ready" }, { name: "laptop", layout: "unavailable" }];
  const space = { id: "s", machine: null, active: true, tabs };
  const host = {
    panes: () => [{ pane: "p1", tab: "target", terminal: "t1" }, { pane: "p9", tab: "current", terminal: "t9" }],
    terminals: () => [{ address: "t1", state: "live" }, { address: "t2", parent: "t1", state: "live" },
      { address: "t3", parent: "t2", state: "live" }, { address: "t4", parent: "t1", state: "finished" },
      { address: "t9", state: "live" }],
    // Another machine being offline must not block this chat.
    machines: () => machineList,
    exec: exec ?? (async (bin, args) => { interrupts.push([bin, ...args]); return { code: 0, stdout: "{}", stderr: "" }; }),
    ...(run ? { run: (...args) => run(space, calls, ...args) } : {}),
  };
  const open = options => mount(options, [space], calls, new Map(), host);
  const dialog = action => {
    open().right("chat-target");
    open(calls.pop().props).click(`chat-action-${action}`);
    return open(calls.pop().props);
  };
  return { calls, interrupts, space, machineList, dialog };
}

test("Close asks once, then ends the chat's subagents and closes its tab", async () => {
  const f = chatControlFixture();
  const panel = f.dialog("close");
  assert.deepEqual(panel.text, ["Close chat?", "Ends the chat and its 2 subagents.", "Cancel", "Close"]);
  await panel.click("tree-execute"); await panel.idle(); await panel.settle();
  assert.deepEqual(f.calls, [
    ["terminal.kill", { terminal: "t3" }], ["terminal.kill", { terminal: "t2" }],
    ["tab.close", { id: "target", confirmed: true }]]);
  assert.ok(panel.closed);
});

// Like the app, tab.new only adds its tab a moment later.
const lateTabs = (space, calls, name, args) => {
  calls.push([name, args, space.tabs.length]);
  if (name === "tab.new") Promise.resolve().then(() => space.tabs.push({ id: "fresh", named: true, name: args.name }));
  return null;
};
const terminalLaunch = (space, launch) => {
  assert.equal(launch[0], "tab.new");
  assert.equal(launch[1].space, space);
  assert.equal(launch[1].focus, false);
  assert.match(launch[1].name, /^Terminal pending /);
  assert.equal(launch[1].mod, undefined);
};

test("closing a workspace's last chat leaves its Terminal tab, without starting another chat", async () => {
  const f = chatControlFixture({ tabs: [{ id: "target", active: true }], run: lateTabs });
  const panel = f.dialog("close");
  await panel.click("tree-execute"); await panel.idle();
  for (let i = 0; i < 5; i++) await panel.settle();
  terminalLaunch("s", f.calls[0]);
  assert.deepEqual(f.calls.at(-1), ["tab.close", { id: "target", confirmed: true }, 2]);
  assert.ok(panel.closed);
});

test("force stopping a workspace's only chat leaves its Terminal tab", async () => {
  const f = chatControlFixture({ tabs: [{ id: "target", active: true }], run: lateTabs });
  const panel = f.dialog("force");
  await panel.click("tree-execute"); await panel.idle();
  for (let i = 0; i < 5; i++) await panel.settle();
  terminalLaunch("s", f.calls[0]);
  assert.deepEqual(f.calls.slice(1).map(([cmd]) => cmd), ["terminal.kill", "terminal.kill", "terminal.kill"]);
});

test("every workspace gets one Terminal tab, shown above its chats rather than as one", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "chat", name: "Real chat", named: true, active: true }] };
  const open = () => mount(null, [space], calls, store, { workspaceTerminals: true });
  open(); open();
  assert.equal(calls.filter(c => c[0] === "tab.new").length, 1, "one Terminal across renders");
  terminalLaunch("s", calls[0]);
  space.tabs.push({ id: "term", named: true, name: calls[0][1].name });
  let ui = open();
  assert.deepEqual(calls.at(-1), ["tab.rename", { id: "term", name: "Terminal" }]);
  space.tabs[1].name = "Terminal";
  ui = open();
  assert.ok(ui.has("chat-chat") && !ui.has("chat-term"));
  assert.ok(ui.has("workspace-terminal"));
  ui.click("workspace-terminal");
  assert.deepEqual(calls.at(-1), ["tab.select", { id: "term" }]);
  const rail = mount({ part: "rail" }, [space], calls, store, { workspaceTerminals: true });
  assert.ok(!rail.text.some(text => /unknown/i.test(text)));
  const before = calls.length;
  open();
  assert.equal(calls.length, before, "a bound Terminal is left alone");
});

test("a Terminal tab that never arrives is retried after a pause, not given up for good", async () => {
  const calls = [], store = new Map(), realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const space = { id: "s", machine: null, active: true, tabs: [{ id: "chat", name: "Chat", named: true, active: true }] };
    const launches = () => calls.filter(c => c[0] === "tab.new").length;
    for (let i = 0; i < 6; i++) { mount(null, [space], calls, store, { workspaceTerminals: true }); now += 10_001; }
    assert.equal(launches(), 3);
    now += 60_000;
    mount(null, [space], calls, store, { workspaceTerminals: true });
    assert.equal(launches(), 4);
  } finally { Date.now = realNow; }
});

test("the Terminal tab is never a chat command target", async () => {
  const calls = [], queue = ["close-chat"], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "term", name: "Terminal", named: true, active: true }] };
  store.set(`erik-conversations.workspace-terminal.${JSON.stringify([null, "s"])}`, { tab: "term" });
  const ui = mount(null, [space], calls, store,
    { nextCommand: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {}) });
  await ui.settle(); await ui.settle(); await ui.settle();
  assert.equal(queue.length, 0);
  assert.deepEqual(calls, []);
});

test("Stop interrupts the chat and every subagent; Force stop ends them", async () => {
  const stop = chatControlFixture();
  const panel = stop.dialog("stop");
  assert.deepEqual(panel.text, ["Stop chat?", "Interrupts the chat and its 2 subagents.", "Cancel", "Stop"]);
  await panel.click("tree-execute"); await panel.idle(); await panel.settle();
  assert.deepEqual(stop.interrupts.map(args => args.slice(0, 3)),
    [["hc", "interrupt", "t3"], ["hc", "interrupt", "t2"], ["hc", "interrupt", "t1"]]);
  assert.deepEqual(stop.calls, []);
  assert.ok(panel.closed);
  const force = chatControlFixture();
  const forced = force.dialog("force");
  assert.deepEqual(forced.text, ["Force stop chat?", "Ends the chat and its 2 subagents now. The chat may close.",
    "Cancel", "Force stop"]);
  await forced.click("tree-execute"); await forced.idle(); await forced.settle();
  assert.deepEqual(force.calls, [["terminal.kill", { terminal: "t3" }], ["terminal.kill", { terminal: "t2" }],
    ["terminal.kill", { terminal: "t1" }]]);
});

test("chat commands act on the active chat: close-chat, stop-chat, force-stop-chat, chat-menu, mcp", async () => {
  const tabs = [{ id: "other" }, { id: "target", active: true }];
  for (const [command, action] of [["close-chat", "close"], ["stop-chat", "stop"], ["force-stop-chat", "force"]]) {
    const calls = [], queue = [command];
    const ui = mount(null, [{ id: "s", machine: null, active: true, tabs }], calls, new Map(),
      { nextCommand: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {}) });
    await ui.settle(); await ui.settle();
    assert.deepEqual(calls.at(-1).props.treeControl, { action, target: { machine: null, space: "s", tab: "target", terminals: [] } });
  }
  const calls = [], queue = ["chat-menu"];
  const ui = mount(null, [{ id: "s", machine: null, active: true, tabs }], calls, new Map(),
    { nextCommand: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {}) });
  await ui.settle(); await ui.settle();
  assert.equal(calls.at(-1).props.chatMenu.tab, "target");
  assert.equal(calls.at(-1).at, "pointer");
  const mcpCalls = [], mcpQueue = ["mcp"];
  mount(null, [{ id: "s", machine: null, active: true, tabs }], mcpCalls, new Map(),
    { nextCommand: () => mcpQueue.length ? Promise.resolve(mcpQueue.shift()) : new Promise(() => {}) });
  await ui.settle(); await ui.settle();
  assert.equal(mcpCalls.at(-1).props.chatMcp.tab, "target");
});

test("Cancel and Esc leave the chat alone", async () => {
  for (const gesture of ["cancel", "escape"]) {
    const f = chatControlFixture();
    const panel = f.dialog("close");
    if (gesture === "cancel") panel.click("tree-cancel");
    else panel.key("tree-control", "escape");
    await panel.settle();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.interrupts, []);
  }
});

test("a failed stop shows one short line and keeps the dialog open", async () => {
  const f = chatControlFixture({ exec: async (_bin, args) =>
    ({ code: args[1] === "t2" ? 1 : 0, stdout: "{}", stderr: "fictional failure" }) });
  const panel = f.dialog("stop");
  await panel.click("tree-execute"); await panel.idle(); await panel.settle();
  assert.ok(panel.text.includes("Couldn't stop 1 of 3."));
  assert.ok(!panel.closed);
});

test("a chat that is gone or on an offline machine can't be closed, and says why", async () => {
  const f = chatControlFixture();
  const panel = f.dialog("close");
  f.space.tabs = f.space.tabs.filter(tab => tab.id !== "target");
  await panel.click("tree-execute"); await panel.idle(); await panel.settle();
  assert.ok(panel.text.includes("This chat is already gone."));
  assert.deepEqual(f.calls, []);
  const remote = chatControlFixture();
  const offline = remote.dialog("close");
  remote.machineList[0].layout = "unavailable";
  await offline.click("tree-execute"); await offline.idle(); await offline.settle();
  assert.ok(offline.text.includes("Its machine is offline."));
  assert.deepEqual(remote.calls, []);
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
  assert.deepEqual(calls, [{ mod: "erik-conversations", kind: "popup", frame: "none", width: 236,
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

test("rendered Stop and Force stop keep their action when an idle chat starts working", async () => {
  for (const action of ["stop", "force"]) for (const gesture of ["click", "enter", "space"]) {
    for (const rerender of gesture === "click" ? [false] : [false, true]) {
      const calls = [], space = { id: "s", machine: null, tabs: [{ id: "t", status: "idle" }] };
      let status = "idle";
      const host = { panes: () => [{ tab: "t", terminal: "root" }],
        terminals: () => [{ address: "root", state: "live", status }] };
      const menu = mount({ chatMenu: { machine: null, space: "s", tab: "t", terminals: ["root"] } },
        [space], calls, new Map(), host);
      assert.ok(menu.has("chat-action-unread"));
      if (gesture !== "click") {
        const steps = action === "stop" ? 4 : 5;
        for (let i = 0; i < steps; i++) menu.key("chat-menu", "down");
        await menu.settle();
      }
      status = space.tabs[0].status = "working";
      if (rerender) await menu.settle();
      if (gesture === "click") menu.click(`chat-action-${action}`);
      else menu.key("chat-menu", gesture);
      assert.equal(calls.length, 1, `${action}/${gesture}/${rerender}`);
      assert.equal(calls[0].props.treeControl.action, action, `${action}/${gesture}/${rerender}`);
    }
  }
});

test("rendered menu actions reject removal and disabled targets without choosing another action", async () => {
  for (const change of ["working", "offline", "deleted", "root-removed"]) {
    for (const gesture of ["click", "enter", "space"]) for (const rerender of [false, true]) {
      if (gesture === "click" && rerender) continue;
      const calls = [], store = new Map(), tab = { id: "t", status: "idle" };
      const space = { id: "s", machine: null, tabs: [tab] };
      let status = "idle", layout = "ready", roots = [{ tab: "t", terminal: "root" }];
      const host = { panes: () => roots, machines: () => [{ name: null, layout }],
        terminals: () => [{ address: "root", state: "live", status }] };
      const menu = mount({ chatMenu: { machine: null, space: "s", tab: "t", terminals: ["root"] } },
        [space], calls, store, host);
      const action = change === "working" ? "unread" : "stop";
      if (gesture !== "click") {
        for (let i = 0; i < (action === "unread" ? 3 : 4); i++) menu.key("chat-menu", "down");
        await menu.settle();
      }
      if (change === "working") status = tab.status = "working";
      if (change === "offline") layout = "unavailable";
      if (change === "deleted") space.tabs = [];
      if (change === "root-removed") roots = [];
      if (rerender) await menu.settle();
      if (gesture === "click") menu.click(`chat-action-${action}`);
      else menu.key("chat-menu", gesture);
      assert.deepEqual(calls, [], `${change}/${gesture}/${rerender}`);
      assert.equal(store.size, 0, `${change}/${gesture}/${rerender}`);
    }
  }
});

test("chat menus skip disabled Rename, cancel safely and explain connecting or stale targets", async () => {
  const calls = [], space = { id: "s", machine: null, active: true, tabs: [{ id: "t" }] };
  let layout = "loading";
  const host = { machines: () => [{ name: null, layout }] };
  const options = { chatMenu: { machine: null, space: "s", tab: "t", terminals: [] } };
  const menu = mount(options, [space], calls, new Map(), host);
  assert.ok(menu.tips.includes("Machine connecting. Wait to rename."));
  menu.click("chat-action-rename");
  assert.deepEqual(calls, []);
  menu.key("chat-menu", "down");
  menu.key("chat-menu", "enter");
  assert.equal(calls.pop().props.tab, "t");
  layout = "unavailable";
  const cancel = mount(options, [space], calls, new Map(), host);
  assert.ok(cancel.tips.includes("Machine disconnected. Reconnect to rename."));
  cancel.key("chat-menu", "escape");
  cancel.click("chat-action-edit");
  assert.deepEqual(calls, []);
  layout = "ready";
  const stale = mount(options, [space], calls, new Map(), host);
  space.tabs = [];
  stale.click("chat-action-rename");
  await stale.settle();
  assert.ok(stale.tips.includes("Chat no longer available"));
  stale.key("chat-menu", "up");
  stale.key("chat-menu", "enter");
  assert.deepEqual(calls, []);
});

test("the chat menu is a compact Windows-style list: short labels, groups, reasons only on hover", async () => {
  const space = { id: "s", machine: null, tabs: [{ id: "t", status: "idle" }] };
  const host = { panes: () => [{ tab: "t", terminal: "root" }],
    terminals: () => [{ address: "root", state: "live", status: "idle" }] };
  const menu = mount({ chatMenu: { machine: null, space: "s", tab: "t", terminals: ["root"] } }, [space], [], new Map(), host);
  assert.deepEqual(menu.text, ["Rename", "Edit chat…", "New tab…", "Mark unread", "MCP servers…",
    "Stop…", "Force stop…", "Close…"]);
  assert.ok(menu.tips.includes("Only for agent chats; this one's agent is unknown or changed."), "why MCP servers is greyed shows on hover");
  space.tabs = [];
  await menu.settle();
  assert.ok(!menu.text.includes("Chat no longer available"), "reasons never push rows apart");
  assert.ok(menu.tips.includes("Chat no longer available"));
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

for (const name of ["erik-conversations", "erik-workspaces"]) test(`${name} splits the rail and selects existing workspaces and chats`, () => {
  const layout = JSON.parse(read(`layouts/${name}.json`));
  const body = layout.children.find(n => n.id === "body");
  const rail = body.children.find(n => n.id === "rail");
  assert.equal(rail.type, "column");
  assert.notEqual(rail.resizable, false);
  assert.ok(rail.divider.width > 0 && rail.divider.hover);
  assert.equal(rail.children.length, 2);
  assert.ok(rail.children.every(n => n.size.weight > 0 && n.min > 0));
  const [work, agents] = rail.children;
  const calls = [];
  const spaces = [
    { id: "a", name: "One", tabs: [] },
    { id: "b", name: "Two", machine: null, active: true, tabs: [{ id: "t", name: "Chat" }] },
  ];
  const open = ({ content }, all = spaces) => mount(content.props, all, calls, new Map(), {}, content.mod);
  const upper = open(work), lower = open(agents);
  assert.ok(upper.has("add-space") && !upper.has("agent-copilot"));
  assert.ok(lower.has("agent-copilot") && !lower.has("add-space"));
  assert.deepEqual(open(work, []).text, ["WORKSPACES", "+ Create workspace"]);
  assert.deepEqual(open(agents, []).text, []);
  upper.click("space-a");
  open(body.children.find(n => n.id === "sidebar")).click("chat-t");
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

test("a New chat window that fails to draw still says why and closes", async () => {
  const calls = [], space = { id: "s", machine: null, active: true, folder: "/project", tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: profileFixture(),
    knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true, run: ["copilot"] }],
  });
  ui.click("new-chat");
  await ui.settle();
  ui.newChat.view.chatLauncher.render = () => { throw new Error("element `v_flex` was already added to a parent"); };
  await ui.newChat.settle();
  assert.ok(ui.text.some(text => /already added to a parent/.test(text)));
  ui.click("chat-failed-close");
  assert.equal(ui.newChat, null);
});

test("draft setup puts title first and agent then project in a read-only row without working-folder controls", async () => {
  const calls = [], remembered = [], space = { id: "s", machine: null, active: true, folder: "/project", tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: profileFixture(remembered),
    knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true, run: ["copilot"] }],
  });
  ui.click("new-chat");
  await ui.settle();
  assert.ok(ui.newChat, "New chat opens as its own window");
  assert.deepEqual(ui.text.slice(0, 5), ["New chat", "Agent", "Copilot", "Project", "s"]);
  assert.equal(ui.inputCount, 1);
  assert.ok(!ui.has("chat-details") && !ui.has("copilot") && !ui.has("shell"));
  assert.ok(!ui.text.some(text => /folder|directory|workspace root|More options/i.test(text)));
  ui.click("chat-cancel");
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
});

function profileFixture(remembered = [], agentKey = "copilot", argv = ["my-copilot"]) {
  return {
    describeLaunchProfile: async () => ({ ok: true, value: {
      schemaVersion: 1, savedDefaults: {}, rememberedSelection: null,
      effective: { agentKey }, provenance: {}, capabilities: {},
    } }),
    prepareProfileLaunch: async context => ({ ok: true, value: {
      schemaVersion: 1, argv, snapshot: { context, agentKey },
    } }),
    recordSuccessfulProfileLaunch: (context, launch) => {
      remembered.push({ context, ...launch });
      return { ok: true, value: { remembered: true } };
    },
  };
}

function canonicalProfileFixture(workspace = "s", mcpEntries = null) {
  const store = new Map(), prepared = [], verified = [];
  let writes = 0, unavailable = false, folder = "/fictional-transient";
  const captured = { context: { machine: null, workspaceId: workspace }, source: null, name: "Fictional" };
  const host = {
    captureTarget: request => {
      if (unavailable) throw new Error("Fictional target unavailable");
      return { machine: null, workspace, sourceTab: null, sourcePane: null, ...request, folder };
    },
    readRuntime: async target => ({ installed: true, identity: target.preset, revision: "fictional-1",
      argv: target.preset === "shell" ? [] : [`fictional-${target.preset}`],
      flags: target.preset === "copilot" ? {
        model: true, reasoning: true, mode: true, mcpEnable: true, mcpDisable: true, builtinDisable: true,
      } : {}, source: "fictional" }),
    readCatalog: async () => ({ status: "ready", revision: "fictional-models", source: "fictional",
      models: [{ id: "fictional-model", provider: null, label: "Fictional model",
        efforts: ["low", "high"], available: true, restriction: "enabled" }] }),
    readConnections: async () => ({
      mcp: { status: "ready", source: "fictional", revision: "fictional-mcp", entries: mcpEntries ?? [
        { id: "opaque-a", name: "Fictional server", source: "user", enabled: false,
          restriction: "unknown", availability: "detected", connectivity: "unknown", control: "launch-only" },
      ] },
      plugins: { status: "empty", source: "fictional", revision: "fictional-plugins", entries: [] },
    }),
    verifyNativeCreation: async (snapshot, native) => { verified.push({ snapshot, native }); return true; },
    shared: key => structuredClone(store.get(key) ?? null),
    setShared(key, value) { writes++; store.set(key, structuredClone(value)); },
  };
  const real = createStoredLaunchProfileService(host);
  const service = { ...real, prepareProfileLaunch: async request => {
    const result = await real.prepareProfileLaunch(request);
    if (result.ok) prepared.push(result.value);
    return result;
  } };
  return { service, host, store, captured, prepared, verified, get writes() { return writes; },
    failTarget: value => { unavailable = value; }, setFolder: value => { folder = value; } };
}

function memoryLastPick(initial = {}) {
  const picks = { ...initial };
  return { picks, read: preset => picks[preset] ?? null, write: (preset, pick) => { picks[preset] = structuredClone(pick); } };
}

test("Start chat always names a model so managed settings cannot swap it: the last pick, else the first usable one", async () => {
  const f = canonicalProfileFixture(), lastPick = memoryLastPick(), owner = {};
  const bridge = createChatProfileBinding(f.service, { lastPick });
  let view = await bridge.describe(f.captured, {}, owner);
  assert.equal(view.model.label, "Fictional model");
  assert.ok(!view.model.options.some(option => option.id == null || /default|auto/i.test(option.label)));
  assert.deepEqual(view.reasoning.options.map(option => option.label), ["Low", "High"]);
  let launch = await bridge.prepareLaunch(f.captured, {}, owner);
  assert.deepEqual(launch.value.argv.slice(0, 5), ["fictional-copilot", "--model", "fictional-model", "--reasoning-effort", "low"]);
  assert.deepEqual(lastPick.picks.copilot, { model: { id: "fictional-model", provider: null }, reasoning: "low" });
  lastPick.picks.copilot.reasoning = "high";
  view = await bridge.describe(f.captured, {}, owner);
  assert.equal(view.reasoning.label, "High", "the last reasoning pick is shown as itself");
  launch = await bridge.prepareLaunch(f.captured, {}, owner);
  assert.ok(launch.value.argv.join(" ").includes("--reasoning-effort high"));
  lastPick.picks.copilot = { model: { id: "retired-model", provider: null }, reasoning: "high" };
  view = await bridge.describe(f.captured, {}, owner);
  assert.equal(view.model.label, "Fictional model", "a last pick that is gone falls back to an available model");
  lastPick.picks.copilot.reasoning = "low";
  launch = await bridge.prepareLaunch(f.captured, { rememberModel: false, reasoning: "high" }, owner);
  assert.equal(launch.ok, true, launch.message);
  assert.equal(lastPick.picks.copilot.reasoning, "high", "the last pick is recorded even when the project does not remember it");
  const terminal = await bridge.prepareLaunch(f.captured, { agent: "shell" }, (await bridge.describe(f.captured, { agent: "shell" }, owner), owner));
  assert.deepEqual(terminal.value.argv, [], "Terminal stays without model flags");
});

test("model and reasoning picks reproject without re-reading the agent, and built-in or plugin requests never block Start", async () => {
  const f = canonicalProfileFixture(), owner = {};
  let reads = 0;
  const bridge = createChatProfileBinding({ ...f.service,
    describeLaunchProfile: async request => { reads++; return f.service.describeLaunchProfile(request); } });
  await bridge.describe(f.captured, {}, owner);
  const before = reads;
  const view = bridge.reproject(f.captured, { reasoning: "high" }, owner);
  assert.equal(view.reasoning.value, "high");
  assert.equal(reads, before, "a pick is instant: no agent read");
  const edits = { connections: { mcp: { enabled: ["opaque-a", "never-detected"], disabled: [] },
    builtins: null, plugins: { enabled: ["some-plugin"], disabled: [] } } };
  await bridge.describe(f.captured, edits, owner);
  assert.ok(JSON.stringify(bridge.reproject(f.captured, edits, owner)).includes("never-detected (unavailable)"),
    "setup keeps the undetected request visible; only Start skips it");
  const launch = await bridge.prepareLaunch(f.captured, edits, owner);
  assert.equal(launch.ok, true, launch.message);
  const argv = launch.value.argv.join(" ");
  assert.ok(argv.includes("--enable-mcp-server Fictional server") && !argv.includes("never-detected") && !argv.includes("some-plugin"));
});

test("built-in MCP servers such as GitHub's get On and Off, and the launch honors them", async () => {
  const builtin = (id, name, enabled) => ({ id, name, source: "builtin", enabled, restriction: "unknown",
    availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: !enabled, disable: true } });
  const f = canonicalProfileFixture("s", [builtin("opaque-github", "github-mcp-server", true),
    builtin("opaque-computer", "computer-use", false)]), owner = {};
  const bridge = createChatProfileBinding(f.service);
  const view = await bridge.describe(f.captured, {}, owner);
  const item = id => view.connections.mcp.items.find(entry => entry.id === id);
  assert.deepEqual([item("opaque-github")?.selected, item("opaque-computer")?.selected], [true, false]);
  const off = item("opaque-github").options.find(option => option.id === "disabled");
  assert.equal(off.disabled, false, off.message);
  const on = item("opaque-computer").options.find(option => option.id === "enabled");
  const connections = { ...off.intent, mcp: { enabled: on.intent.mcp.enabled, disabled: off.intent.mcp.disabled } };
  const launch = await bridge.prepareLaunch(f.captured, { connections }, owner);
  assert.equal(launch.ok, true, launch.message);
  const argv = launch.value.argv.join(" ");
  assert.ok(argv.includes("--disable-mcp-server github-mcp-server") && argv.includes("--enable-mcp-server computer-use"), argv);
});

test("Advanced reopens after Apply or Close, and Start retries once after saved settings changed underneath", async () => {
  const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), calls = [];
  const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
  const ui = mount(null, [space], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["fictional-copilot"] }],
  });
  ui.click("new-chat"); await ui.idle();
  const overlays = () => calls.filter(call => call?.props?.chatSettings).length;
  for (const button of ["advanced-apply", "advanced-cancel", "advanced-apply"]) {
    const count = overlays();
    ui.click("chat-advanced-settings"); await ui.idle();
    assert.equal(overlays(), count + 1, `Advanced opens again after ${button}`);
    const editor = ui.openOverlay(); await editor.idle();
    editor.click(button); await editor.idle(); await ui.idle();
  }
  const description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace", fields: { autopilot: false },
    expectedRevisions: description.state.revisions })).ok, true);
  ui.input(0, "After a save elsewhere");
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.equal(calls.filter(call => Array.isArray(call) && call[0] === "tab.new").length, 1, "stale state refreshes and starts");
});

test("changing agents in Advanced drops the previous agent's edits and Start launches the selected preset", async () => {
  for (const [agent, saveDefaults] of [
    ["custom-agent", false], ["custom-agent", true], ["shell", false], ["shell", true],
  ]) {
    const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), calls = [];
    const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
    const ui = mount(null, [space], calls, f.store, {
      launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
      knownAgents: async () => [
        { key: "copilot", name: "Copilot", installed: true },
        { key: "custom-agent", name: "Custom agent", installed: true },
      ],
    });
    ui.click("new-chat"); await ui.idle();
    ui.click("chat-model"); await ui.settle();
    ui.click("chat-model-option-0"); await ui.settle();
    ui.click("chat-reasoning"); await ui.settle();
    ui.click("chat-reasoning-option-1"); await ui.settle();
    ui.click("chat-remember-model"); await ui.settle();
    ui.click("chat-advanced-settings"); await ui.idle();
    const editor = ui.openOverlay(); await editor.idle();
    editor.click("advanced-autopilot"); await editor.settle();
    editor.click("advanced-mcp-opaque-a"); await editor.settle();
    editor.click("advanced-agent"); await editor.settle();
    editor.click(`advanced-agent-option-${agent === "shell" ? 2 : 1}`); await editor.idle();
    if (saveDefaults) { editor.click("advanced-save"); await editor.settle(); }
    editor.click("advanced-apply"); await editor.idle(); await ui.idle();
    assert.ok(ui.text.includes(agent === "shell" ? "Terminal" : "Custom agent"), ui.text.join("\n"));
    await ui.click("chat-submit"); await ui.idle();
    const launches = calls.filter(call => Array.isArray(call) && call[0] === "tab.new");
    assert.equal(launches.length, 1, ui.text.join("\n"));
    assert.deepEqual(launches[0][1].argv, agent === "shell" ? undefined : ["fictional-custom-agent"]);
    assert.equal(f.prepared[0].snapshot.rememberModel, false);
    assert.equal(f.prepared[0].snapshot.intent.connections, null);
    assert.equal(f.writes, saveDefaults ? 1 : 0, "only an explicit project-default save may write before creation");
  }
});

test("changing agents loads the selected preset's defaults, while Cancel preserves the original draft", async () => {
  const f = canonicalProfileFixture(), calls = [];
  const service = createStoredLaunchProfileService({ ...f.host, readRuntime: async target => ({
    ...await f.host.readRuntime({ ...target, preset: "copilot" }), argv: [`fictional-${target.preset}`],
  }) });
  const description = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
  assert.equal((await service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-model", provider: null }, reasoning: "high", autopilot: false },
    expectedRevisions: description.state.revisions })).ok, true);
  const bridge = createChatProfileBinding(service), saved = structuredClone([...f.store]);
  const ui = mount(null, [{ id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] }],
    calls, f.store, { launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
      knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true },
        { key: "custom-agent", name: "Custom agent", installed: true }] });
  ui.click("new-chat"); await ui.idle();
  ui.click("chat-model"); await ui.settle();
  ui.click("chat-model-option-0"); await ui.settle();
  ui.click("chat-reasoning"); await ui.settle();
  ui.click("chat-reasoning-option-0"); await ui.settle();
  for (const action of ["advanced-cancel", "advanced-apply"]) {
    ui.click("chat-advanced-settings"); await ui.idle();
    const editor = ui.openOverlay(); await editor.idle();
    editor.click("advanced-agent"); await editor.settle();
    editor.click("advanced-agent-option-1"); await editor.idle();
    editor.click(action); await editor.idle(); await ui.idle();
    assert.ok(ui.text.includes(action === "advanced-cancel" ? "Copilot" : "Custom agent"));
    assert.ok(ui.text.includes(action === "advanced-cancel" ? "Low" : "High"));
  }
  await ui.click("chat-submit"); await ui.idle();
  const launches = calls.filter(call => Array.isArray(call) && call[0] === "tab.new");
  assert.equal(launches.length, 1, ui.text.join("\n"));
  assert.deepEqual(launches[0][1].argv,
    ["fictional-custom-agent", "--model", "fictional-model", "--reasoning-effort", "high", "--mode", "interactive"]);
  assert.deepEqual([...f.store].filter(([key]) => key === "erik-conversations.launch-profiles.v1"), saved);
});

test("saved wrapper overrides never block Start or erase remembered model choices", async () => {
  for (const alreadySelected of [false, true]) {
    const f = canonicalProfileFixture(), calls = [];
    let wrapper = false;
    const service = createStoredLaunchProfileService({ ...f.host,
      readRuntime: async target => target.preset === "custom-agent" && wrapper
        ? { installed: true, identity: "fictional-wrapper", revision: null,
          argv: ["powershell.exe", "-NoProfile"], flags: {}, source: "knownAgents" }
        : { ...await f.host.readRuntime({ ...target, preset: "copilot" }), argv: [`fictional-${target.preset}`] },
      readCatalog: async target => target.preset === "custom-agent" && wrapper
        ? { status: "unsupported", revision: null, models: [] } : f.host.readCatalog(target),
    });
    const description = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
    assert.equal((await service.saveLaunchDefaults({ description, scope: "app",
      fields: { autopilot: true }, expectedRevisions: description.state.revisions })).ok, true);
    const saved = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
    const seed = await service.prepareProfileLaunch({ description: saved,
      draft: { ...saved.draft, model: { id: "fictional-model", provider: null }, reasoning: "high" },
      attemptId: `saved-wrapper-${alreadySelected}`, order: 1 });
    assert.equal(seed.ok, true, seed.message);
    assert.equal((await service.recordSuccessfulProfileLaunch({ snapshot: seed.value.snapshot,
      native: { source: "native-reconciliation", status: "created", attemptId: seed.value.snapshot.attemptId,
        machine: null, workspace: "s", tabId: "fictional-old" } })).ok, true);
    if (alreadySelected) {
      const selection = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
      assert.equal((await service.saveLaunchDefaults({ description: selection, scope: "workspace",
        fields: { agent: "custom-agent" }, expectedRevisions: selection.state.revisions })).ok, true);
    }
    wrapper = true;
    const before = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
    const bridge = createChatProfileBinding(service), livePanes = [], liveTerminals = [];
    const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
    const ui = mount(null, [space], calls, f.store, { launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
      knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true },
        { key: "custom-agent", name: "Custom agent", installed: true }],
      panes: () => livePanes, terminals: () => liveTerminals });
    ui.click("new-chat"); await ui.idle();
    if (!alreadySelected) {
      ui.click("chat-advanced-settings"); await ui.idle();
      const editor = ui.openOverlay(); await editor.idle();
      editor.click("advanced-agent"); await editor.settle();
      editor.click("advanced-agent-option-1"); await editor.idle();
      editor.click("advanced-apply"); await editor.idle(); await ui.idle();
    }
    assert.ok(ui.text.includes("fictional-model"), "saved unavailable model stays visible");
    await ui.click("chat-submit"); await ui.idle();
    const launches = calls.filter(call => Array.isArray(call) && call[0] === "tab.new");
    assert.equal(launches.length, 1, ui.text.join("\n"));
    assert.deepEqual(launches[0][1].argv, ["powershell.exe", "-NoProfile"]);
    space.tabs.push({ id: "new-wrapper", named: true, name: launches[0][1].name });
    livePanes.push({ tab: "new-wrapper", pane: "new-pane", terminal: "new-terminal" });
    liveTerminals.push({ address: "new-terminal", state: "live", created_ms: 123 });
    await ui.settle(); await ui.settle(); await ui.idle();
    const after = (await service.describeLaunchProfile({ machine: null, workspace: "s", preset: "custom-agent" })).value;
    assert.deepEqual(after.draft.model, before.draft.model, "unsupported launch must not overwrite remembered model");
    assert.equal(after.draft.reasoning, "high");
    assert.equal(after.draft.autopilot, true, "saved intent is preserved, not silently reset");
    assert.equal(after.state.rememberModel, before.state.rememberModel);
    assert.equal(f.verified.length, 2, "new launch remembrance ran after verified creation");
  }
});

test("Apply saves project defaults and starts without waiting for unrelated discovery", async () => {
  const f = canonicalProfileFixture(), calls = [];
  let discovery = true;
  const blocked = new Promise(() => {});
  const bridge = createChatProfileBinding(createStoredLaunchProfileService({ ...f.host,
    readCatalog: async () => discovery ? { status: "empty", models: [] } : blocked,
    readConnections: () => discovery ? f.host.readConnections() : blocked,
  }));
  const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
  const ui = mount(null, [space], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  discovery = false;
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.settle();
  editor.click("advanced-autopilot"); await editor.settle();
  editor.click("advanced-save"); await editor.settle();
  editor.click("advanced-apply"); await editor.flush(); await ui.flush();
  assert.equal(f.store.get("erik-conversations.launch-profiles.v1").workspaces[0].fields.autopilot, false);
  ui.click("chat-submit"); await ui.flush();
  assert.deepEqual(calls.filter(chatLaunch).map(([, args]) => args.argv), [["fictional-copilot", "--mode", "interactive"]]);
});

test("an open dropdown closes on a press outside it, and picking closes it at once", async () => {
  const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), calls = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge,
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["fictional-copilot"] }],
  });
  ui.click("new-chat"); await ui.idle();
  ui.click("chat-reasoning"); await ui.settle();
  assert.ok(ui.has("chat-reasoning-option-1"));
  ui.newChat.click("out:chat-reasoning-box", {}); await ui.settle();
  assert.ok(!ui.has("chat-reasoning-option-1"), "outside press closes");
  ui.click("chat-reasoning"); await ui.settle();
  ui.click("chat-reasoning-option-1"); await ui.settle();
  assert.ok(!ui.has("chat-reasoning-option-0"));
  assert.ok(ui.text.includes("High"));
});

test("canonical bridge inherits saved Agent and Remember false without writing or exposing launch context", async () => {
  const f = canonicalProfileFixture();
  let description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s", preset: "shell" })).value;
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { agent: "shell" }, expectedRevisions: description.state.revisions })).ok, true);
  description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  assert.equal((await f.service.setRememberLastSetup({ description, rememberModel: false,
    expectedRevisions: description.state.revisions })).ok, true);
  const writes = f.writes;
  const bridge = createChatProfileBinding(f.service);
  const view = await bridge.describe(f.captured, {});
  assert.equal(view.agent.value, "shell");
  assert.equal(view.rememberModel, false);
  assert.deepEqual(view.defaults.fields, ["agent"]);
  assert.ok(!JSON.stringify(view).includes("fictional-transient"));
  assert.equal(f.writes, writes);
});

test("canonical bridge saves only selected defaults and preserves explicit preference errors and Terminal argv omission", async () => {
  const f = canonicalProfileFixture();
  let description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-model", provider: null }, reasoning: "high" },
    expectedRevisions: description.state.revisions });
  const bridge = createChatProfileBinding(f.service), owner = {};
  await bridge.describe(f.captured, {}, owner);
  assert.equal((await bridge.saveProjectDefaults(f.captured, { autopilot: false, model: null },
    ["autopilot"], owner)).ok, true);
  assert.equal((await bridge.setRememberLastSetup(f.captured, false, owner)).code, "stale-state");
  description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  assert.deepEqual(description.draft.model, { id: "fictional-model", provider: null });
  assert.equal(description.draft.reasoning, "high");
  assert.equal(description.draft.autopilot, false);
  await bridge.describe(f.captured, {}, owner);
  assert.equal((await bridge.setRememberLastSetup(f.captured, false, owner)).ok, true);
  const view = await bridge.describe(f.captured, { agent: "shell" }, owner);
  assert.deepEqual(view.defaults.fields, ["agent"]);
  const rejected = await bridge.saveProjectDefaults(f.captured, { agent: "shell" }, ["model"], owner);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.field, "model");
  assert.equal((await bridge.saveProjectDefaults(f.captured, { agent: "shell" }, ["agent"], owner)).ok, true);
  await bridge.describe(f.captured, { agent: "shell" }, owner);
  const terminal = await bridge.prepareLaunch(f.captured, { agent: "shell" }, owner);
  assert.equal(terminal.ok, true);
  assert.deepEqual(terminal.value.argv, []);
  assert.ok(!Object.hasOwn(terminal.value.native, "argv"));
  assert.equal(terminal.value.native.folder, "/fictional-transient");
  assert.equal((await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value.target.preset, "shell");
});

test("canonical owner isolation rejects superseded failed closed and post-Apply stale descriptions", async () => {
  const f = canonicalProfileFixture("bridge-owners"), parent = {}, child = {};
  let delayed = false, release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const bridge = createChatProfileBinding({ ...f.service, describeLaunchProfile: async request => {
    const result = await f.service.describeLaunchProfile(request);
    if (delayed && request.preset === "shell") {
      entered();
      await new Promise(resolve => { release = resolve; });
    }
    return result;
  } });
  await bridge.describe(f.captured, {}, parent);
  await bridge.describe(f.captured, { agent: "shell" }, child);
  assert.equal((await bridge.prepareLaunch(f.captured, {}, parent)).value.snapshot.target.preset, "copilot");
  assert.equal((await bridge.prepareLaunch(f.captured, { agent: "shell" }, parent)).code, "stale-target");
  delayed = true;
  const older = bridge.describe(f.captured, { agent: "shell" }, parent);
  await started;
  await bridge.describe(f.captured, {}, parent);
  release();
  await assert.rejects(older, /superseded|expired/i);
  assert.equal((await bridge.prepareLaunch(f.captured, {}, parent)).value.snapshot.target.preset, "copilot");
  f.failTarget(true);
  await assert.rejects(bridge.describe(f.captured, {}, parent));
  f.failTarget(false);
  assert.equal((await bridge.prepareLaunch(f.captured, {}, parent)).ok, false);
  await bridge.describe(f.captured, {}, parent);
  parent.closed = true;
  assert.equal((await bridge.saveProjectDefaults(f.captured, {}, ["agent"], parent)).ok, false);
  assert.equal((await bridge.prepareLaunch(f.captured, {}, parent)).ok, false);
  assert.equal(f.writes, 0);
});

test("native setup launches the prepared chat once and remembers only after terminal confirmation", async () => {
  const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), calls = [];
  const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
  const livePanes = [], liveTerminals = [];
  const ui = mount(null, [space], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["fictional-copilot"] }],
    panes: () => livePanes, terminals: () => liveTerminals,
  });
  ui.click("new-chat"); await ui.settle();
  ui.input(0, "Fictional launch");
  ui.click("chat-model"); await ui.settle();
  ui.click("chat-model-option-0"); await ui.settle();
  ui.click("chat-remember-model");
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  const launches = calls.filter(call => Array.isArray(call) && call[0] === "tab.new");
  assert.equal(launches.length, 1, "Start chat must dispatch instead of showing an integration placeholder");
  assert.deepEqual(launches[0][1].argv, ["fictional-copilot", "--model", "fictional-model", "--reasoning-effort", "low", "--mode", "autopilot"]);
  assert.equal(launches[0][1].folder, undefined, "native inherited-folder fallback is preserved");
  assert.equal(f.writes, 0, "dispatch alone must not remember a setup");
  space.tabs.push({ id: "new", named: true, name: launches[0][1].name });
  await ui.settle(); await ui.settle();
  assert.equal(f.verified.length, 0, "a tab alone is not proof of terminal creation");
  livePanes.push({ tab: "new", pane: "new-pane", terminal: "new-terminal", program: { key: "copilot" } });
  liveTerminals.push({ address: "new-terminal", state: "live", created_ms: 123 });
  await ui.settle(); await ui.settle();
  assert.equal(f.verified.length, 1);
  assert.equal(f.verified[0].snapshot, f.prepared[0].snapshot);
  const current = await f.service.describeLaunchProfile({ machine: null, workspace: "s" });
  assert.equal(current.value.state.rememberModel, false);
  assert.equal(current.value.draft.model, null);
  assert.equal(ui.newChat, null, "the box closes once the chat starts");
  assert.equal(calls.filter(call => Array.isArray(call) && call[0] === "tab.new").length, 1);
});

test("native setup rejects refreshed explicit-folder drift and dispatches matching captured folders", async () => {
  for (const scope of ["workspace", "chat"]) {
    for (const changed of [false, true]) {
      const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), calls = [];
      const space = { id: "s", active: true, machine: null, folder: "/native",
        tabs: [{ id: "source", active: true }] };
      let folder = "/original";
      f.setFolder(folder);
      const saveFolder = value => scope === "workspace"
        ? f.store.set(workspaceKey(space), { root: value })
        : f.store.set(chatFolderKey(space, "source"), value);
      saveFolder(folder);
      const ui = mount(null, [space], calls, f.store, {
        launchProfiles: bridge, settingsBinding: bridge, nativeDispatch: true,
        knownAgents: async () => [{ key: "copilot", installed: true, run: ["fictional-copilot"] }],
      });
      ui.click("new-chat"); await ui.settle();
      if (changed) { folder = "/changed"; saveFolder(folder); f.setFolder(folder); }
      ui.click("chat-model"); await ui.settle();
      ui.click("chat-model-option-0"); await ui.settle();
      await ui.click("chat-submit"); await ui.idle(); await ui.settle();
      assert.equal(f.prepared.length, 1, "the refreshed profile itself is valid");
      assert.equal(f.prepared[0].native.folder, folder);
      const launches = calls.filter(call => Array.isArray(call) && call[0] === "tab.new");
      assert.equal(launches.length, changed ? 0 : 1, `${scope} folder drift must not dispatch`);
      if (changed) {
        assert.ok(ui.text.includes("The folder changed. Open New chat again."));
        assert.equal(f.writes, 0);
      } else assert.equal(launches[0][1].folder, "/original");
    }
  }
});

// Production also opens each workspace's Terminal tab; that is not a chat launch.
const chatLaunch = call => Array.isArray(call) && call[0] === "tab.new" && !/^Terminal pending/.test(call[1]?.name ?? "");

test("production startup connects New chat setup and Terminal preserves the source and newer focus", async () => {
  const f = canonicalProfileFixture(), calls = [], livePanes = [], liveTerminals = [];
  const space = { id: "s", active: true, machine: null, folder: "/fictional-transient", tabs: [] };
  const other = { id: "other", active: false, machine: null, folder: "/other", tabs: [] };
  let verifier;
  const host = {
    nativeProfiles: true,
    createNativeLaunchProfileService: options => {
      verifier = options.verifyNativeCreation;
      f.host.verifyNativeCreation = options.verifyNativeCreation;
      return f.service;
    },
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["fictional-copilot"] }],
    panes: () => livePanes, terminals: () => liveTerminals,
  };
  const ui = mount(null, [space, other], calls, f.store, host);
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.has("chat-model") && ui.has("chat-advanced-settings"));
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.settle();
  editor.click("advanced-agent"); await editor.settle();
  editor.click("advanced-agent-option-1"); await editor.settle();
  editor.click("advanced-apply"); await ui.settle();
  assert.ok(ui.text.includes("Terminal"));
  space.active = false; other.active = true;
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  const launch = calls.find(call => chatLaunch(call))[1];
  assert.equal(launch.space, "s");
  assert.equal(launch.focus, false);
  assert.equal(launch.argv, undefined);
  assert.equal(launch.folder, undefined);
  assert.equal(f.writes, 0);
  space.tabs.push({ id: "terminal", named: true, name: launch.name, index: 1 });
  livePanes.push({ tab: "terminal", pane: "p", terminal: "t", program: { key: "shell" } });
  liveTerminals.push({ address: "t", state: "live", created_ms: 99 });
  await ui.settle(); await ui.settle();
  assert.ok(f.writes > 0, "native verification permits confirmed Terminal remembrance");
  assert.equal(await verifier(f.prepared[0].snapshot, { source: "native-reconciliation",
    status: "created", attemptId: f.prepared[0].snapshot.attemptId, machine: null, workspace: "s", tabId: "other" }), false);
  const renames = calls.filter(call => Array.isArray(call) && call[0] === "tab.rename");
  assert.ok(renames.length > 0 && renames.every(([, args]) => args.id === "terminal" && args.name === ""),
    "once settled, the placeholder gives way to the chat's (empty) title");
  space.tabs[0].name = "Manual name";
  const before = calls.length;
  await ui.settle();
  assert.ok(!calls.slice(before).some(call => Array.isArray(call) && call[0] === "tab.rename"), "a manual name is kept");
});

test("production setup cancellation starts nothing and discovery failure stays actionable", async () => {
  for (const failed of [false, true]) {
    const f = canonicalProfileFixture(), calls = [];
    if (failed) f.failTarget(true);
    const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, f.store, {
      nativeProfiles: true, createNativeLaunchProfileService: () => f.service,
      knownAgents: async () => [{ key: "copilot", installed: true }],
    });
    ui.click("new-chat"); await ui.settle();
    if (failed) {
      assert.ok(ui.has("chat-settings-retry"));
      await ui.click("chat-submit"); await ui.idle(); await ui.settle();
      assert.ok(ui.text.some(text => /Setup unavailable/.test(text)));
    }
    ui.click("chat-cancel");
    assert.ok(!calls.some(call => chatLaunch(call)));
    assert.equal(f.writes, 0);
  }
});

test("canonical controller preserves saved and staged Remember false while native dispatch stays disconnected", async () => {
  const f = canonicalProfileFixture();
  const description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  await f.service.setRememberLastSetup({ description, rememberModel: false,
    expectedRevisions: description.state.revisions });
  const bridge = createChatProfileBinding(f.service), calls = [], writes = f.writes;
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge,
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.labels.includes("Remember model, not checked"));
  assert.ok(!ui.text.some(text => /not a function|Unsupported launch-profile/.test(text)));
  ui.click("chat-model"); await ui.settle();
  ui.click("chat-model-option-0"); await ui.settle();
  assert.ok(ui.labels.includes("Remember model, not checked"));
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("Starting chats isn't connected in this build."));
  assert.equal(f.writes, writes);
  assert.deepEqual(calls, []);
});

test("a New chat setup error can be closed", async () => {
  const f = canonicalProfileFixture();
  const bridge = createChatProfileBinding(f.service);
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], f.store, {
    launchProfiles: bridge, settingsBinding: bridge,
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  f.failTarget(true);
  ui.click("new-chat"); await ui.flush();
  assert.ok(ui.text.some(text => /Setup unavailable/.test(text)));
  ui.click("chat-error-dismiss"); await ui.settle();
  assert.ok(!ui.text.some(text => /Setup unavailable/.test(text)));
});

test("canonical Retry recovers the saved preference and clears only discovery errors without losing staged false", async () => {
  const f = canonicalProfileFixture();
  const description = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  await f.service.setRememberLastSetup({ description, rememberModel: false,
    expectedRevisions: description.state.revisions });
  const bridge = createChatProfileBinding(f.service), calls = [], writes = f.writes;
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, f.store, {
    launchProfiles: bridge, settingsBinding: bridge,
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  f.failTarget(true);
  ui.click("new-chat"); await ui.flush();
  ui.input(0, "Keep the recovered draft");
  assert.ok(ui.text.some(text => /Setup unavailable/.test(text)));
  f.failTarget(false);
  ui.click("chat-settings-retry"); await ui.flush();
  assert.ok(ui.labels.includes("Remember model, not checked"));
  assert.ok(!ui.text.some(text => /Setup unavailable/.test(text)));
  assert.equal(ui.inputValue(0), "Keep the recovered draft");

  ui.click("chat-remember-model"); await ui.flush();
  ui.click("chat-remember-model"); await ui.flush();
  const current = (await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value;
  await f.service.setRememberLastSetup({ description: current, rememberModel: true,
    expectedRevisions: current.state.revisions });
  const explicitWrites = f.writes;
  f.failTarget(true);
  ui.click("chat-model"); await ui.flush();
  ui.click("chat-model-option-0"); await ui.flush();
  assert.ok(!ui.text.some(text => /Setup unavailable/.test(text)), "picking a model does not read the agent again");
  f.failTarget(false);
  assert.ok(ui.labels.includes("Remember model, not checked"), "explicit false survives a newer saved true");
  assert.ok(!ui.text.some(text => /Setup unavailable/.test(text)));
  assert.equal(f.writes, explicitWrites);
  assert.equal(explicitWrites, writes + 1);
  assert.deepEqual(calls, []);
});

test("closing New chat also closes its Advanced settings window", async () => {
  const f = canonicalProfileFixture(), binding = createChatProfileBinding(f.service);
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], f.store,
    { launchProfiles: binding, settingsBinding: binding, knownAgents: async () => [{ key: "copilot", installed: true }] });
  ui.click("new-chat"); await ui.settle();
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.settle();
  ui.click("chat-cancel"); await ui.settle();
  assert.equal(editor.view.closed, true);
});

test("canonical editor owns accepted refreshes and filters changed or empty writable groups", async () => {
  const f = canonicalProfileFixture(), bridge = createChatProfileBinding(f.service), owners = new Set(), calls = [];
  const binding = { ...bridge, describe: (...args) => { owners.add(args[2]); return bridge.describe(...args); } };
  const host = { launchProfiles: binding, settingsBinding: binding,
    knownAgents: async () => [{ key: "copilot", installed: true }] };
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, f.store, host);
  ui.click("new-chat"); await ui.settle();
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay();
  await editor.click("advanced-save"); await editor.idle();
  assert.equal(f.writes, 0, "ticking saves nothing until Apply");
  await editor.settle();
  assert.equal(owners.size, 1, "Advanced reuses the open setup instead of reading the agent again");
  editor.click("advanced-agent"); await editor.settle();
  editor.click("advanced-agent-option-1"); await editor.settle();
  assert.equal(owners.size, 2, "another agent is read for the Advanced copy");
  assert.ok(editor.labels.includes("Save as project defaults, checked"));
  editor.click("advanced-apply"); await editor.idle(); await ui.idle();
  assert.equal((await f.service.describeLaunchProfile({ machine: null, workspace: "s" })).value.target.preset, "shell");
  assert.ok(ui.text.includes("Terminal"));
  assert.ok(!calls.some(call => Array.isArray(call) && call[0] === "tab.new"));

  const empty = canonicalProfileFixture(), base = createChatProfileBinding(empty.service);
  let saves = 0;
  const noFields = { ...base,
    describe: async (...args) => ({ ...await base.describe(...args), defaults: { state: "ready", fields: [] } }),
    saveProjectDefaults: (...args) => { saves++; return base.saveProjectDefaults(...args); },
  };
  const disabled = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], empty.store,
    { ...host, launchProfiles: noFields, settingsBinding: noFields });
  disabled.click("new-chat"); await disabled.settle(); disabled.click("chat-advanced-settings");
  const readOnly = disabled.openOverlay(); await readOnly.settle();
  await readOnly.click("advanced-save"); await readOnly.idle(); await readOnly.settle();
  assert.ok(readOnly.labels.includes("Save as project defaults, not checked"));
  await readOnly.click("advanced-apply"); await readOnly.idle(); await readOnly.settle();
  assert.equal(saves, 0);
  assert.equal(empty.writes, 0);
});

test("Apply still applies when the ticked project defaults have nothing left to save", async () => {
  const f = canonicalProfileFixture(), base = createChatProfileBinding(f.service);
  let writable = true;
  const binding = { ...base, describe: async (...args) => {
    const view = await base.describe(...args);
    return writable ? view : { ...view, defaults: { state: "ready", fields: [] } };
  } };
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], f.store,
    { launchProfiles: binding, settingsBinding: binding, knownAgents: async () => [{ key: "copilot", installed: true }] });
  ui.click("new-chat"); await ui.idle();
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.idle();
  editor.click("advanced-save"); await editor.idle();
  assert.ok(editor.labels.includes("Save as project defaults, checked"));
  writable = false;
  editor.click("advanced-agent"); await editor.idle();
  editor.click("advanced-agent-option-1"); await editor.idle();
  editor.click("advanced-apply"); await editor.idle(); await ui.idle();
  assert.equal(editor.view.closed, true);
  assert.ok(ui.text.includes("Terminal"));
  assert.equal(f.writes, 0);
});

test("canonical bridge prepares ordered exact RAM proof and remembers only through its creating service", async () => {
  const f = canonicalProfileFixture("bridge-orders");
  const first = createChatProfileBinding(f.service), second = createChatProfileBinding(f.service);
  const ownerA = {}, ownerB = {};
  const view = await first.describe(f.captured, {}, ownerA);
  await second.describe(f.captured, {}, ownerB);
  const connections = { mcp: { enabled: ["opaque-a"], disabled: [] }, builtins: null,
    plugins: { enabled: [], disabled: [] } };
  const edits = { model: view.model.options[0].id, reasoning: "high", autopilot: null,
    rememberModel: false, connections };
  const [a, b] = await Promise.all([
    first.prepareLaunch(f.captured, edits, ownerA), second.prepareLaunch(f.captured, {}, ownerB),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual([a.value.snapshot.order, b.value.snapshot.order], [2, 3]);
  assert.notEqual(a.value.snapshot.attemptId, b.value.snapshot.attemptId);
  assert.strictEqual(a.value, f.prepared.find(value => value.snapshot.order === 2));
  assert.equal(a.value.native.folder, "/fictional-transient");
  assert.deepEqual(a.value.snapshot.intent.model, { id: "fictional-model", provider: null });
  assert.equal(a.value.snapshot.intent.reasoning, "high");
  assert.equal(a.value.snapshot.intent.autopilot, null);
  assert.equal(a.value.snapshot.rememberModel, false);
  assert.equal(f.writes, 0);
  const proof = { adapter: first, snapshot: a.value.snapshot };
  const native = { source: "native-reconciliation", status: "created",
    attemptId: proof.snapshot.attemptId, machine: null, workspace: "bridge-orders", tabId: "native-a" };
  const replacement = createChatProfileBinding(createStoredLaunchProfileService(f.host));
  assert.equal((await replacement.recordSuccessfulProfileLaunch({ snapshot: proof.snapshot, native })).code, "invalid-success");
  const recorded = await proof.adapter.recordSuccessfulProfileLaunch({ snapshot: proof.snapshot, native });
  assert.equal(recorded.ok, true);
  assert.strictEqual(f.verified[0].snapshot, proof.snapshot);
  const writes = f.writes;
  assert.equal((await proof.adapter.recordSuccessfulProfileLaunch({ snapshot: proof.snapshot, native })).value.status, "duplicate");
  assert.equal(f.writes, writes);
  const next = await f.service.describeLaunchProfile({ machine: null, workspace: "bridge-orders" });
  assert.equal(next.value.state.rememberModel, false);
  assert.equal(next.value.draft.model, null);
  assert.deepEqual(next.value.draft.connections.mcp.enabled, ["opaque-a"]);
  const lost = await replacement.recordSuccessfulProfileLaunch({ snapshot: structuredClone(proof.snapshot), native });
  assert.equal(lost.code, "invalid-success");
  assert.equal(f.writes, writes);
  assert.ok(!JSON.stringify([...f.store.values()]).includes("fictional-transient"));
  const elevated = await f.service.prepareProfileLaunch({ description: next.value, draft: next.value.draft,
    attemptId: "fictional-persisted-floor", order: 100 });
  assert.equal((await f.service.recordSuccessfulProfileLaunch({ snapshot: elevated.value.snapshot,
    native: { ...native, attemptId: "fictional-persisted-floor", tabId: "native-floor" } })).ok, true);
  const floor = (await f.service.describeLaunchProfile({ machine: null, workspace: "bridge-orders" })).value.state.nextOrder;
  const fresh = createChatProfileBinding(f.service);
  await fresh.describe(f.captured);
  assert.equal((await fresh.prepareLaunch(f.captured)).value.snapshot.order, floor + 1);
});

// Fictional fields follow docs/launch-profiles.md at producer a2d33bd.
function v1ProfileDescription() {
  return {
    target: { machine: "fictional", workspace: "work", sourceTab: "source", preset: "copilot",
      folder: "C:\\Fictional project" },
    runtime: { identity: "fictional-runtime", revision: "v1", installed: true,
      executable: "C:\\Fictional runtime\\copilot.exe", argv: ["copilot"],
      flags: { model: true, reasoning: true, mode: true }, source: "fictional-help" },
    capabilities: {
      models: { status: "ready", source: "fictional-models.list", scope: "target-account", revision: "catalog",
        models: [
          { id: "fictional-a", provider: "first", label: "Fictional A", efforts: ["low", "high"],
            available: true, restriction: "enabled" },
          { id: "fictional-b", provider: "second", label: "Fictional B", efforts: ["max"],
            available: true, restriction: "unconfigured" },
        ] },
      autopilot: { status: "ready", source: "fictional-help", scope: "launch" },
      mcp: { status: "unsupported", source: null, scope: "launch" },
      plugins: { status: "unsupported", source: null, scope: "launch" },
    },
    draft: { model: null, reasoning: null, autopilot: true, connections: null },
    state: { status: "missing", revisions: {
      modelDefaults: 0, connectionDefaults: 0, modelPreference: 0, connectionPreference: 0,
    }, rememberModel: true, remembered: { model: { status: "missing" }, connections: { status: "missing" } } },
    provenance: { model: "runtime", reasoning: "runtime", autopilot: "default" }, connectionProvenance: {}, issues: [],
  };
}

function v1ConnectionsDescription() {
  const description = v1ProfileDescription();
  Object.assign(description.runtime.flags, { mcpEnable: true, mcpDisable: true, builtinDisable: true });
  description.capabilities.mcp = {
    status: "ready", source: "copilot-mcp-list", scope: "launch", revision: "fictional-mcp-1",
    entries: [
      { id: "opaque-user", name: "Enabled MCP", source: "user", enabled: true, restriction: "unknown",
        availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: false, disable: true } },
      { id: "opaque-disabled", name: "Disabled MCP", source: "workspace", enabled: false, restriction: "unknown",
        availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: true, disable: true } },
      { id: "opaque-builtin", name: "Builtin MCP", source: "builtin", enabled: true, restriction: "unknown",
        availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: false, disable: true } },
    ],
    counts: { detected: 3, configuredEnabled: 2, configuredDisabled: 1, unknown: 0, healthy: null },
  };
  description.capabilities.plugins = {
    status: "ready", source: "copilot-plugin-list", scope: "inherited", revision: "fictional-plugins-1",
    entries: [{ id: "opaque-addon", name: "Fictional addon", source: "plugin", enabled: true, restriction: "unknown",
      availability: "detected", connectivity: "unknown", control: "unsupported", actions: { enable: false, disable: false } }],
    counts: { detected: 1, configuredEnabled: 1, configuredDisabled: 0, unknown: 0, healthy: null },
  };
  return description;
}

test("a draft left on Auto from before still projects, with Auto shown as unavailable", () => {
  const description = v1ConnectionsDescription();
  description.capabilities.models.models.push({ id: "auto", provider: null, label: "Auto", efforts: ["low", "high"], available: true });
  description.draft.model = { id: "auto", provider: null };
  const view = projectChatProfile(description);
  assert.ok(!view.model.options.some(option => /auto/i.test(option.label)));
  assert.match(view.model.message ?? view.model.messages?.join(" ") ?? "", /unavailable/i);
});

test("v1 connection presentation separates requested opaque-ID intent from configured state, listing built-ins but not plugins", async () => {
  const description = v1ConnectionsDescription();
  description.draft.connections = { mcp: { enabled: ["opaque-disabled"], disabled: ["opaque-user"] },
    builtins: null, plugins: { enabled: [], disabled: [] } };
  description.connectionProvenance = {
    "opaque-disabled": "requested-policy-unverified", "opaque-user": "requested-policy-unverified",
  };
  const before = structuredClone(description);
  const view = projectChatProfile(description);
  assert.equal(view.connections.mcp.state, "ready");
  assert.equal(view.connections.mcp.builtins, undefined, "no Built-in MCPs control");
  assert.deepEqual(view.connections.mcp.items.map(item => [item.id, item.selected, item.value, item.restriction]),
    [["opaque-user", false, "disabled", "unknown"], ["opaque-disabled", true, "enabled", "unknown"],
      ["opaque-builtin", true, null, "unknown"]]);
  assert.ok(view.connections.mcp.items.every(item => item.options.every(option => option.id !== null)), "no Default choice");
  assert.match(view.connections.mcp.message, /policy unverified/i);
  const calls = [], store = new Map();
  const ui = mount(null, [{ id: "work", machine: "fictional", active: true, tabs: [] }], calls, store, {
    launchProfiles: profileFixture(), settingsBinding: { describe: async () => view },
    knownAgents: async () => [{ key: "copilot", installed: true }],
    machines: () => [{ name: "fictional", layout: "ready" }],
  });
  ui.click("new-chat"); await ui.flush();
  assert.ok(ui.text.includes("2 MCPs"));
  assert.ok(ui.tips.some(tip => /Enabled MCP \(off\)/.test(tip) && /Disabled MCP(?! \()/.test(tip) &&
    !/Fictional addon/.test(tip) && /policy unverified/i.test(tip)));
  assert.ok(!ui.text.some(text => /Disabled MCP|Fictional addon/.test(text)), "names stay on hover");
  assert.deepEqual(description, before);
  assert.equal(store.size, 0);
  assert.deepEqual(calls, []);
});

test("Advanced MCP switches stage per-chat requests, built-ins included; plugins and policy-locked servers stay put", async () => {
  const description = v1ConnectionsDescription();
  description.capabilities.mcp.entries.push(
    { id: "opaque-blocked", name: "Blocked MCP", source: "user", enabled: false, restriction: "blocked",
      availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: false, disable: false } },
    { id: "opaque-required", name: "Required MCP", source: "workspace", enabled: true, restriction: "required",
      availability: "detected", connectivity: "unknown", control: "launch-only", actions: { enable: false, disable: false } });
  const before = structuredClone(description), edits = [], calls = [], store = new Map();
  const ui = mount(null, [{ id: "work", machine: "fictional", active: true, tabs: [] }], calls, store, {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async (_captured, draft) => {
      edits.push(structuredClone(draft));
      return projectChatProfile(description, { rememberModel: draft.rememberModel,
        draft: { ...description.draft, ...(Object.hasOwn(draft, "connections") ? { connections: draft.connections } : {}) } });
    } },
    knownAgents: async () => [{ key: "copilot", installed: true }],
    machines: () => [{ name: "fictional", layout: "ready" }],
  });
  ui.click("new-chat"); await ui.flush();
  ui.click("chat-remember-model");
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.flush();
  assert.ok(editor.text.includes("Blocked MCP") && editor.tips.some(tip => /policy blocked/i.test(tip)));
  assert.ok(editor.text.includes("Required MCP") && editor.tips.some(tip => /policy required/i.test(tip)));
  for (const id of ["advanced-builtins", "advanced-plugins-opaque-addon"])
    assert.ok(!editor.has(id), `${id} is not offered`);
  assert.ok(editor.has("advanced-mcp-opaque-builtin") && editor.text.includes("Builtin MCP"), "built-ins get a switch");
  assert.ok(!editor.text.some(text => /Fictional addon|Default/.test(text)));
  const unchanged = edits.length;
  for (const id of ["advanced-mcp-opaque-blocked", "advanced-mcp-opaque-required"]) {
    editor.click(id); await editor.flush();
  }
  assert.equal(edits.length, unchanged);
  editor.click("advanced-mcp-opaque-disabled"); await editor.flush();
  assert.deepEqual(edits.at(-1).connections, { mcp: { enabled: ["opaque-disabled"], disabled: [] },
    builtins: null, plugins: { enabled: [], disabled: [] } });
  assert.equal(edits.at(-1).rememberModel, false, "connection requests do not depend on Remember model");
  assert.ok(editor.labels.includes("Disabled MCP, on"));
  editor.click("advanced-mcp-opaque-user"); await editor.flush();
  assert.deepEqual(edits.at(-1).connections.mcp.disabled, ["opaque-user"]);
  assert.ok(editor.labels.includes("Enabled MCP, off"));
  editor.click("advanced-mcp-opaque-user"); await editor.flush();
  assert.deepEqual(edits.at(-1).connections.mcp.disabled, [], "back to its configured state clears the request");
  assert.ok(editor.labels.includes("Enabled MCP, on"), "an already-on server can be switched back on");
  editor.click("advanced-apply"); await ui.flush();
  assert.ok(ui.text.includes("4 MCPs"));
  assert.deepEqual(description, before);
  assert.deepEqual(calls.filter(Array.isArray), []);
  assert.equal(store.size, 0);
});

test("v1 unavailable discovery preserves explicit intent and Reset clears connection requests", async () => {
  for (const status of ["empty", "failed", "unsupported", "unknown"]) {
    const description = v1ConnectionsDescription();
    description.capabilities.models = { ...description.capabilities.models, status: status === "unknown" ? "failed" : status, models: [] };
    const total = status === "empty" ? 0 : null;
    description.capabilities.mcp = { ...description.capabilities.mcp, status, entries: [],
      counts: { detected: total, configuredEnabled: total, configuredDisabled: total, unknown: total, healthy: null } };
    description.draft = { model: { id: "removed-model", provider: null }, reasoning: "removed-effort", autopilot: null,
      connections: { mcp: { enabled: ["removed-opaque"], disabled: ["another-opaque"] },
        builtins: null, plugins: { enabled: [], disabled: [] } } };
    const before = structuredClone(description), edits = [], calls = [], store = new Map();
    const projected = projectChatProfile(description);
    assert.deepEqual(projected.connections.mcp.items?.map(item => [item.id, item.selected]),
      [["removed-opaque", true], ["another-opaque", false]], status);
    assert.equal(projected.connections.mcp.counts.detected, total);
    assert.equal(projected.connections.plugins.state, "ready", "one category failure must not erase the other");
    const ui = mount(null, [{ id: "work", machine: "fictional", active: true, tabs: [] }], calls, store, {
      launchProfiles: profileFixture(),
      settingsBinding: { describe: async (_captured, draft) => {
        edits.push(structuredClone(draft));
        return projectChatProfile(description, { draft: { ...description.draft,
          ...(Object.hasOwn(draft, "connections") ? { connections: draft.connections } : {}) } });
      } },
      knownAgents: async () => [{ key: "copilot", installed: true }],
      machines: () => [{ name: "fictional", layout: "ready" }],
    });
    ui.click("new-chat"); await ui.flush();
    assert.ok(ui.text.includes("removed-model"));
    assert.ok(ui.text.includes(status === "empty" ? "1 MCP" : "MCPs unavailable"), status);
    assert.ok(ui.tips.some(tip => tip.includes("removed-opaque") && /unavailable/i.test(tip)));
    assert.ok(!Object.hasOwn(edits.at(-1), "connections"), "opening must not silently clear saved intent");
    ui.click("chat-model"); await ui.flush();
    assert.ok(!ui.has("chat-model-option-0"), "no Default to fall back on when models can't be read");
    ui.click("chat-advanced-settings");
    const editor = ui.openOverlay(); await editor.flush();
    assert.ok(editor.text.some(text => text.includes("removed-opaque")) && editor.tips.some(tip => /unavailable/i.test(tip)));
    editor.click("advanced-connections-inherit"); await editor.flush();
    assert.equal(edits.at(-1).connections, null);
    editor.click("advanced-apply"); await ui.flush();
    assert.ok(ui.text.includes(status === "empty" ? "0 MCPs" : "MCPs unavailable"),
      "resetting intent must preserve the catalog's actual known/unknown state");
    assert.ok(!ui.tips.some(tip => tip.includes("removed-opaque")));
    assert.deepEqual(description, before);
    assert.deepEqual(calls.filter(Array.isArray), []);
    assert.equal(store.size, 0);
  }
});

test("v1 presentation projects every supplied model and staged effort without exposing native context", () => {
  const description = v1ProfileDescription();
  description.capabilities.models.models.unshift({ id: "auto", provider: null, label: "Auto", efforts: null,
    available: true, restriction: "enabled" });
  const before = structuredClone(description);
  const view = projectChatProfile(description, {
    draft: { model: { id: "fictional-b", provider: "second" }, reasoning: "max", autopilot: false },
    rememberModel: false,
  });
  assert.deepEqual(view.model.options.map(option => option.label),
    ["Fictional A (first)", "Fictional B (second)"], "no Default and no Auto");
  assert.deepEqual(view.model.options[1].intent, { id: "fictional-b", provider: "second" });
  assert.equal(view.model.value, view.model.options[1].id);
  assert.deepEqual(view.reasoning.options.map(option => [option.id, option.label]), [["max", "Max"]]);
  assert.equal(view.reasoning.value, "max");
  assert.equal(view.reasoning.label, "Max");
  assert.equal(view.autopilot.value, false);
  assert.equal(view.rememberModel, false);
  assert.deepEqual(view.context, { machine: "fictional", workspace: "work", sourceTab: "source", preset: "copilot" });
  assert.equal(view.agent.editable, false);
  assert.equal(view.project.editable, false);
  assert.ok(!JSON.stringify(view).includes("C:\\\\Fictional"));
  assert.deepEqual(description, before);
});

test("v1 model restrictions stay visible but unavailable and ambiguous identities cannot be selected", async () => {
  const description = v1ProfileDescription();
  description.capabilities.models.models[1].available = false;
  description.capabilities.models.models[1].restriction = "disabled";
  description.capabilities.models.models.push({
    id: "fictional-a", provider: "third", label: "Fictional A alternate", efforts: null,
    available: true, restriction: "enabled",
  });
  const view = projectChatProfile(description);
  assert.equal(view.model.options.length, 3);
  assert.equal(view.model.options[0].disabled, true);
  assert.match(view.model.options[0].message, /ambiguous/i);
  assert.equal(view.model.options[1].disabled, true);
  assert.equal(view.model.options[1].message, "disabled");
  assert.equal(view.model.options[2].disabled, true);
  let descriptions = 0;
  const calls = [];
  const ui = mount(null, [{ id: "work", machine: "fictional", active: true, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async () => { descriptions++; return view; } },
    knownAgents: async () => [{ key: "copilot", installed: true }],
    machines: () => [{ name: "fictional", layout: "ready" }],
  });
  ui.click("new-chat"); await ui.flush();
  ui.click("chat-model"); await ui.flush();
  assert.ok(!ui.has("chat-model-option-0"), "nothing to pick when every model is unavailable");
  assert.equal(descriptions, 1);
  assert.deepEqual(calls, []);
});

test("v1 reasoning distinguishes unknown, absent and runtime-restricted effort choices", () => {
  const description = v1ProfileDescription();
  let view = projectChatProfile(description);
  assert.equal(view.model.value, null);
  assert.equal(view.model.label, "Choose a model");
  assert.equal(view.reasoning.value, null);
  assert.deepEqual(view.reasoning.options, []);
  description.draft = { model: { id: "fictional-a", provider: "first" }, reasoning: null, autopilot: null };
  description.provenance.autopilot = "preset";
  description.capabilities.models.models[0].efforts = null;
  view = projectChatProfile(description);
  assert.equal(view.reasoning.state, "unknown");
  assert.match(view.reasoning.message, /unknown/i);
  assert.deepEqual(view.reasoning.options, []);
  assert.equal(view.autopilot.value, null);
  assert.equal(view.autopilot.provenance, "preset");
  description.capabilities.models.models[0].efforts = [];
  view = projectChatProfile(description);
  assert.equal(view.reasoning.state, "ready");
  assert.match(view.reasoning.message, /no explicit/i);
  assert.equal(view.reasoning.label, "None");
  description.capabilities.models.models[0].efforts = ["low", "high"];
  description.runtime.reasoningValues = ["low"];
  view = projectChatProfile(description);
  assert.deepEqual(view.reasoning.options.map(option => [option.id, option.label, option.disabled]),
    [["low", "Low", false], ["high", "High", true]]);
  description.draft.reasoning = "obsolete";
  view = projectChatProfile(description);
  assert.equal(view.reasoning.value, "obsolete");
  assert.match(view.reasoning.message, /selected reasoning.*unavailable/i);
});

test("v1 failed discovery preserves explicit selection and leaves pending connection and writer slots gated", async () => {
  const description = v1ProfileDescription();
  description.capabilities.models = { ...description.capabilities.models, status: "failed", models: [] };
  description.draft.model = { id: "removed-model", provider: null };
  description.draft.autopilot = null;
  description.provenance.model = "remembered";
  description.provenance.autopilot = "preset";
  description.state.rememberModel = false;
  description.state.status = "newer";
  description.capabilities.mcp = { status: "ready", source: "fictional-metadata", scope: "launch" };
  description.issues = [{ code: "model-unavailable", field: "model", message: "Choose an available model." }];
  const view = projectChatProfile(description);
  assert.notEqual(view.model.value, null);
  assert.equal(view.model.provenance, "remembered");
  assert.match(view.model.message, /failed/i);
  assert.equal(view.connections.mcp.state, "unknown");
  assert.equal(view.connections.mcp.items, undefined);
  assert.equal(view.connections.plugins.state, "unsupported");
  assert.equal(view.rememberModel, false);
  assert.ok(view.warnings.some(warning => /read.only/i.test(warning)));
  assert.equal(view.defaults.state, "unavailable");
  let saves = 0;
  const calls = [];
  const ui = mount(null, [{ id: "work", machine: "fictional", active: true, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async () => view, saveProjectDefaults: () => { saves++; } },
    knownAgents: async () => [{ key: "copilot", installed: true }],
    machines: () => [{ name: "fictional", layout: "ready" }],
  });
  ui.click("new-chat"); await ui.flush();
  ui.click("chat-model"); await ui.flush();
  assert.ok(ui.text.includes("removed-model"), "the remembered model stays named");
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.flush();
  assert.ok(editor.labels.includes("Autopilot, off"));
  assert.ok(editor.tips.includes("Project defaults integration pending."));
  editor.click("advanced-save"); await editor.flush();
  await editor.click("advanced-apply"); await editor.idle(); await editor.flush();
  assert.equal(saves, 0);
});

test("chat setup dispatches once to its captured target and remembers only the exact native match", async () => {
  const calls = [], remembered = [], validations = [];
  const a = { id: "a", machine: null, active: true, folder: "/project",
    tabs: [{ id: "source", active: true }] };
  const b = { id: "b", machine: null, active: false, folder: "/elsewhere", tabs: [] };
  let release;
  const adapter = profileFixture(remembered);
  adapter.prepareProfileLaunch = async (context, overrides) => {
    validations.push([context, overrides]);
    await new Promise(resolve => { release = resolve; });
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot: { agentKey: "copilot" } } };
  };
  const ui = mount(null, [a, b], calls, new Map(), {
    launchProfiles: adapter,
    knownAgents: async () => [{ key: "copilot", installed: true }],
    panes: () => [{ tab: "source", cwd: "/captured", focused: true }],
  });
  ui.click("new-chat"); await ui.settle();
  ui.input(0, "Fix the parser");
  const first = ui.click("chat-submit");
  ui.click("chat-submit");
  a.active = false; b.active = true; a.folder = "/changed";
  release(); await first; await ui.settle();
  assert.equal(validations.length, 1);
  assert.deepEqual(calls, [["tab.new", {
    space: "a", argv: ["my-copilot"], name: calls[0][1].name, focus: false,
  }]]);
  assert.deepEqual(remembered, []);
  const token = calls[0][1].name;
  b.tabs.push({ id: "unrelated", named: true, name: token });
  await ui.settle();
  assert.deepEqual(remembered, []);
  a.tabs.push({ id: "native-chat", named: true, name: token });
  await ui.settle(); await ui.settle();
  assert.deepEqual(calls.at(-1), ["tab.rename", { id: "native-chat", name: "Fix the parser" }]);
  assert.equal(remembered.length, 1);
  assert.deepEqual(remembered[0].context, { machine: null, workspaceId: "a" });
  assert.ok(remembered[0].launchId.includes("native-chat"));
  assert.deepEqual(remembered[0].snapshot, { agentKey: "copilot" });
  assert.ok(!calls.some(([cmd]) => cmd === "tab.select" || cmd === "space.select"));
});

test("asynchronous creation retains its original service and exact snapshot after adapter replacement", async () => {
  const calls = [], recorded = [], replacementRecords = [];
  const snapshot = Object.freeze({ agentKey: "copilot", model: "fixture-model" });
  const space = { id: "s", active: true, machine: null, tabs: [] };
  let release;
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => {
    await new Promise(resolve => { release = resolve; });
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot } };
  };
  adapter.recordSuccessfulProfileLaunch = function (_context, launch) {
    recorded.push({ service: this, snapshot: launch.snapshot });
    return { ok: true };
  };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  const dispatched = ui.click("chat-submit");
  ui.configureLaunchProfiles(profileFixture(replacementRecords));
  release(); await dispatched; await ui.idle();
  space.tabs.push({ id: "native", name: calls[0][1].name, named: true });
  await ui.settle(); await ui.settle();
  assert.equal(recorded.length, 1);
  assert.strictEqual(recorded[0].service, adapter);
  assert.strictEqual(recorded[0].snapshot, snapshot);
  assert.deepEqual(replacementRecords, []);
  assert.equal(calls.filter(([command]) => command === "tab.new").length, 1);
});

test("launch bookkeeping excludes raw snapshots and private native context including recorder errors", async () => {
  const calls = [], writes = [], store = new Map(), marker = "fictional-private-launch-context";
  const snapshot = Object.freeze({ version: 1,
    target: Object.freeze({ folder: `C:\\${marker}` }),
    runtime: Object.freeze({ executable: `C:\\${marker}\\cli.exe`, argv: Object.freeze(["cli", marker]) }),
    intent: Object.freeze({ model: null, reasoning: null, autopilot: true }),
  });
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => ({ ok: true, value: {
    schemaVersion: 1, argv: ["my-copilot", marker], snapshot,
  } });
  adapter.recordSuccessfulProfileLaunch = () => ({ ok: false,
    errors: [{ code: "storage-invalid", message: marker }] });
  const notes = [];
  const ui = mount(null, [space], calls, store, {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
    setShared(key, value) { writes.push(structuredClone(value)); store.set(key, structuredClone(value)); },
    notify: note => notes.push(note),
  });
  ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle();
  space.tabs.push({ id: "native", name: calls[0][1].name, named: true });
  await ui.settle(); await ui.settle();
  assert.ok(writes.length > 1);
  const allowed = new Set(["schemaVersion", "status", "token", "title", "agentKey",
    "beforeTerminals", "before", "tab", "requiresProof", "error"]);
  assert.ok(writes.every(record => Object.keys(record).every(key => allowed.has(key))));
  assert.ok(!JSON.stringify(writes).includes(marker));
  assert.ok(!JSON.stringify([...store.values()]).includes(marker));
  assert.deepEqual(notes.map(note => note.title), ["Chat started, but its model choice wasn't saved."]);
  assert.ok(!JSON.stringify(notes).includes(marker));
  assert.equal(calls.filter(([command]) => command === "tab.new").length, 1);
});

test("dismissing setup during validation creates nothing and never records a successful launch", async () => {
  const calls = [], remembered = [];
  let release;
  const adapter = profileFixture(remembered);
  adapter.prepareProfileLaunch = async () => {
    await new Promise(resolve => { release = resolve; });
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot: { agentKey: "copilot" } } };
  };
  const space = { id: "s", active: true, machine: null, folder: "/project", tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  const pending = ui.click("chat-submit");
  ui.click("chat-cancel");
  release(); await pending; await ui.idle();
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
});

test("an unavailable selected agent fails honestly without preparing or substituting a provider", async () => {
  const calls = [], remembered = [];
  const adapter = profileFixture(remembered);
  adapter.prepareProfileLaunch = async () => { throw new Error("must not prepare unavailable agent"); };
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: false }],
  });
  ui.click("new-chat"); await ui.settle();
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("That agent isn't installed on this machine."));
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
});

test("proof-losing reload skips both remembrance categories without preparation or redispatch", async () => {
  const calls = [], writes = [], store = new Map();
  const a = { id: "a", active: true, machine: null, tabs: [] };
  const b = { id: "b", active: false, machine: null, tabs: [] };
  let preparations = 0;
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => {
    preparations++;
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"],
      snapshot: Object.freeze({ model: "fixture-model", rememberModel: true }) } };
  };
  adapter.recordSuccessfulProfileLaunch = () => {
    writes.push("model", "connections");
    return { ok: true };
  };
  const notes = [];
  const host = { launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
    notify: note => notes.push(note.title) };
  const ui = mount(null, [a, b], calls, store, host);
  ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle();
  const token = calls[0][1].name;
  const reloadedStore = new Map(JSON.parse(JSON.stringify([...store])));
  const restored = mount(null, [a, b], calls, reloadedStore, host);
  restored.click("new-chat"); await restored.settle(); await restored.click("chat-submit"); await restored.idle();
  restored.click("chat-cancel"); await restored.settle();
  b.tabs.push({ id: "other-workspace", named: true, name: token });
  a.tabs.push({ id: "native", named: true, name: token }, { id: "ambiguous", named: true, name: token });
  await restored.settle();
  assert.ok([...reloadedStore.values()].every(value => value.status === "pending" && !value.tab));
  assert.deepEqual(writes, []);
  a.tabs.pop();
  await restored.settle(); await restored.settle();
  const lost = "Chat started, but its setup wasn't saved after the restart.";
  assert.deepEqual(notes, [lost]);
  assert.ok(!restored.text.includes(lost), "bookkeeping stays out of the chat list");
  assert.deepEqual(writes, []);
  assert.equal(preparations, 1);
  assert.equal(calls.filter(([command]) => command === "tab.new").length, 1);
  a.tabs[0].name = "My manual rename";
  const again = mount(null, [a, b], calls, reloadedStore, host);
  await again.settle();
  assert.ok(again.text.includes("My manual rename"));
  assert.deepEqual(notes, [lost], "the warning shows once");
  assert.equal(calls.filter(([command]) => command === "tab.rename").length, 1);
  assert.deepEqual(writes, []);
});

test("pending chat reload reconciles late identity once without relaunching or overwriting a manual rename", async () => {
  const calls = [], remembered = [], store = new Map();
  const space = { id: "s", active: true, machine: null, folder: "/project", tabs: [] };
  const notes = [];
  const host = { launchProfiles: profileFixture(remembered),
    knownAgents: async () => [{ key: "copilot", installed: true }], notify: note => notes.push(note.title) };
  const ui = mount(null, [space], calls, store, host);
  ui.click("new-chat"); await ui.settle();
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  const token = calls[0][1].name;
  const restored = mount(null, [space], calls, store, host);
  restored.click("new-chat"); await restored.settle();
  await restored.click("chat-submit"); await restored.idle();
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
  space.tabs.push({ id: "late-native", named: true, name: token });
  await restored.settle();
  space.tabs[0].name = "My manual rename";
  await restored.settle();
  const again = mount(null, [space], calls, store, host);
  await again.settle();
  assert.equal(remembered.length, 0);
  assert.deepEqual(notes, ["Chat started, but its setup wasn't saved after the restart."]);
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
  assert.equal(calls.filter(([cmd]) => cmd === "tab.rename").length, 1);
  assert.deepEqual(calls.at(-1), ["tab.rename", { id: "late-native", name: "" }]);
});

test("moving to another pane during checks preserves the newer native focus", async () => {
  const calls = [];
  let release, focus = { space: "s", tab: "source", pane: "first", terminal: "one" };
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => {
    await new Promise(resolve => { release = resolve; });
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot: { agentKey: "copilot" } } };
  };
  const space = { id: "s", machine: null, active: true, folder: "/project", tabs: [{ id: "source", active: true }] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: adapter, focused: () => focus,
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  const pending = ui.click("chat-submit");
  focus = { ...focus, pane: "second", terminal: "two" };
  release(); await pending; await ui.idle();
  assert.equal(calls[0][1].focus, false);
});

test("removed source, removed target and disconnected machine never retarget a checked launch", async () => {
  for (const change of ["source", "workspace", "machine"]) {
    const calls = [], remembered = [], store = new Map();
    const space = { id: "s", active: true, machine: "remote", folder: "/project",
      tabs: [{ id: "source", active: true }] };
    const all = [space];
    let release, layout = "ready";
    const adapter = profileFixture(remembered);
    adapter.prepareProfileLaunch = async () => {
      await new Promise(resolve => { release = resolve; });
      return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot: { agentKey: "copilot" } } };
    };
    const ui = mount(null, all, calls, store, {
      launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
      machines: () => [{ name: "remote", layout }],
    });
    ui.click("new-chat"); await ui.settle();
    const pending = ui.click("chat-submit");
    if (change === "source") space.tabs.length = 0;
    if (change === "workspace") all.length = 0;
    if (change === "machine") layout = "unavailable";
    release(); await pending; await ui.idle();
    assert.deepEqual(calls, [], change);
    assert.deepEqual(remembered, [], change);
    assert.equal(store.size, 0, change);
  }
});

test("a disappearing inherited folder keeps native follow and home-fallback intent instead of mandatory explicit validation", async () => {
  const calls = [], checks = [];
  const space = { id: "s", active: true, machine: null, folder: "/gone", tabs: [{ id: "source", active: true }] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
    panes: () => [{ tab: "source", pane: "p", cwd: "/gone", focused: true }],
    exec: async (...args) => { checks.push(args); return { code: 1 }; },
  });
  ui.click("new-chat"); await ui.settle();
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
  assert.equal(Object.hasOwn(calls[0][1], "folder"), false);
  assert.deepEqual(checks, []);
});

test("saved workspace and chat folders remain explicit and never silently fall back when invalid", async () => {
  for (const scope of ["workspace", "chat"]) {
    const calls = [], checks = [], store = new Map();
    const space = { id: "s", active: true, machine: null, folder: "/inherited", tabs: [{ id: "source", active: true }] };
    const key = scope === "workspace" ? workspaceKey(space) : chatFolderKey(space, "source");
    const value = scope === "workspace" ? { root: "/missing-explicit" } : "/missing-explicit";
    store.set(key, value);
    const ui = mount(null, [space], calls, store, {
      launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
      exec: async (_cmd, argv) => { checks.push(argv.at(-1)); return { code: 1 }; },
    });
    ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle(); await ui.settle();
    assert.deepEqual(checks, ["/missing-explicit"], scope);
    assert.deepEqual(calls, [], scope);
    assert.deepEqual([...store], [[key, value]], scope);
  }
});

test("draft inherited-context drift gates creation rather than silently retargeting or pinning a different folder", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", active: true, machine: null, folder: "/workspace", tabs: [{ id: "source", active: true }] };
  let cwd = "/captured";
  const ui = mount(null, [space], calls, store, {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
    panes: () => [{ tab: "source", pane: "p", cwd, focused: true }],
  });
  ui.click("new-chat"); await ui.settle();
  cwd = "/changed";
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("Inherited launch folder changed or cannot be verified. Reopen New chat; no chat was started."));
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

test("ambiguous inherited pane folders stay internal and block unsafe submission without adding setup controls", async () => {
  const calls = [], store = new Map(), space = { id: "s", active: true, machine: null,
    tabs: [{ id: "source", active: true }] };
  const ui = mount(null, [space], calls, store, {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
    panes: () => [{ tab: "source", pane: "one", cwd: "/first", focused: false },
      { tab: "source", pane: "two", cwd: "/second", focused: false }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(!ui.text.some(text => /Effective folder|Folder for this chat/i.test(text)));
  assert.equal(ui.inputCount, 1);
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("Inherited launch folder changed or cannot be verified. Reopen New chat; no chat was started."));
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

test("remember failure reports safely without retrying launch or replacing the exact profile snapshot", async () => {
  const calls = [], received = [], store = new Map(), snapshot = Object.freeze({ agentKey: "copilot", model: "fixture-model" });
  const space = { id: "s", active: true, machine: null, folder: "/project", tabs: [] };
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => ({ ok: true,
    value: { schemaVersion: 1, argv: ["my-copilot"], snapshot } });
  adapter.recordSuccessfulProfileLaunch = (_context, launch) => {
    received.push(launch);
    return { ok: false, errors: [{ code: "storage-invalid", message: "Fictional store unavailable" }] };
  };
  const notes = [];
  const host = { launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
    notify: note => notes.push(note.title) };
  const ui = mount(null, [space], calls, store, host);
  ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle();
  space.tabs.push({ id: "native", name: calls[0][1].name, named: true });
  await ui.settle(); await ui.settle(); await ui.settle();
  assert.equal(received.length, 1);
  assert.strictEqual(received[0].snapshot, snapshot);
  assert.deepEqual(notes, ["Chat started, but its model choice wasn't saved."]);
  const reloaded = mount(null, [space], calls, store, host);
  await reloaded.settle();
  assert.equal(received.length, 1);
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
});

test("model-only Remember defaults on independently of the obsolete whole-profile preference and stages without writes", async () => {
  const calls = [], remembered = [], store = new Map();
  const adapter = profileFixture(remembered), describe = adapter.describeLaunchProfile;
  adapter.describeLaunchProfile = async (...args) => {
    const result = await describe(...args);
    result.value.rememberLastSetup = false;
    return result;
  };
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, store, {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.labels.includes("Remember model, checked"));
  assert.ok(!ui.has("chat-model") && !ui.has("chat-reasoning"));
  assert.ok(ui.tips.includes("Use this model and reasoning next time."));
  assert.ok(!ui.has("chat-remember"));
  ui.click("chat-remember-model"); await ui.settle();
  assert.ok(ui.labels.includes("Remember model, not checked"));
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("Turning off Remember model isn't supported here."));
  ui.click("chat-cancel");
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
  assert.equal(store.size, 0);
});

test("settings projection renders supplied model choices and compatible reasoning without writing or launching", async () => {
  const calls = [], store = new Map(), edits = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, store, {
    launchProfiles: profileFixture(),
    settingsBinding: {
      describe: async (_captured, draft) => {
        edits.push(structuredClone(draft));
        return {
          model: { value: draft.model ?? "fictional-a", label: "Fictional A", state: "ready",
            options: [{ id: "fictional-a", label: "Fictional A" }, { id: "fictional-b", label: "Fictional B" }] },
          reasoning: { value: "standard", label: "Standard", state: "ready",
            options: [{ id: "standard", label: "Standard" }] },
          connections: { mcp: { state: "unknown", message: "Discovery unavailable" },
            plugins: { state: "ready", items: [{ id: "p", name: "Fictional plugin", selected: true }] } },
        };
      },
    },
    knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.text.includes("Fictional A"));
  ui.click("chat-model"); await ui.settle();
  ui.click("chat-model-option-1"); await ui.settle();
  assert.equal(edits.at(-1).model, "fictional-b");
  assert.ok(ui.text.includes("MCPs unavailable"));
  assert.ok(!ui.text.includes("Fictional plugin") && !ui.tips.some(t => t.includes("Fictional plugin")),
    "plugins have no per-chat switch, so they are not listed");
  ui.click("chat-remember-model"); await ui.settle();
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  assert.ok(ui.text.includes("Starting chats isn't connected in this build."));
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

test("Advanced opens as a window beside the box; Cancel drops edits and Apply can save project defaults", async () => {
  const calls = [], saves = [];
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: {
      describe: async (_captured, edits) => ({
        agent: { value: "copilot", label: "Copilot" },
        autopilot: { supported: true, value: edits.autopilot ?? true },
      }),
      saveProjectDefaults: async (captured, edits, fields) => {
        saves.push({ context: captured.context, edits, fields });
        return { ok: true };
      },
    },
    knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  ui.click("chat-advanced-settings");
  assert.equal(calls.at(-1).kind, "window");
  const editor = ui.openOverlay(); await editor.settle();
  assert.ok(editor.labels.includes("Autopilot, on"));
  editor.click("advanced-autopilot"); await editor.settle();
  editor.click("advanced-cancel"); await ui.settle();
  ui.click("chat-advanced-settings");
  const reopened = ui.openOverlay(); await reopened.settle();
  assert.ok(reopened.labels.includes("Autopilot, on"), "Cancel throws away the edit");
  reopened.click("advanced-autopilot"); await reopened.settle();
  reopened.click("advanced-save"); await reopened.settle();
  assert.deepEqual(saves, [], "ticking the box alone saves nothing");
  await reopened.click("advanced-apply"); await reopened.idle(); await reopened.settle(); await ui.settle();
  assert.deepEqual(saves, [{
    context: { machine: null, workspaceId: "s" },
    edits: { rememberModel: true, autopilot: false },
    fields: ["agent", "autopilot", "connections"],
  }]);
  assert.ok(reopened.closed);
  ui.click("chat-cancel");
  assert.ok(!calls.some(call => Array.isArray(call) && call[0] === "tab.new"));
});

test("a failed project-default save keeps Advanced open with the error and applies nothing", async () => {
  const calls = [], saves = [];
  const ui = mount(null, [
    { id: "a", name: "Alpha", active: true, machine: null, tabs: [] },
    { id: "b", name: "Beta", active: false, machine: null, tabs: [] },
  ], calls, new Map(), {
    settingsBinding: {
      describe: async (_captured, edits) => ({
        agent: { value: "copilot", label: "Copilot" },
        autopilot: { supported: true, value: edits.autopilot ?? true },
      }),
      saveProjectDefaults: async (captured, edits, fields) => {
        saves.push(captured.context.workspaceId);
        return saves.length === 1 ? { ok: false, errors: [{ message: "Disk is full." }] } : { ok: true };
      },
    },
    launchProfiles: profileFixture(),
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.flush();
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.flush();
  editor.click("advanced-project"); await editor.flush();
  editor.click("advanced-project-option-1"); await editor.flush();
  editor.click("advanced-autopilot"); await editor.flush();
  editor.click("advanced-save"); await editor.flush();
  await editor.click("advanced-apply"); await editor.idle(); await editor.flush();
  assert.ok(editor.text.includes("Disk is full."));
  assert.ok(!editor.closed);
  assert.ok(ui.text.includes("Alpha"), "nothing was applied to the box");
  await editor.click("advanced-apply"); await editor.idle(); await editor.flush(); await ui.flush();
  assert.deepEqual(saves, ["b", "b"]);
  assert.ok(editor.closed);
  assert.ok(ui.text.includes("Beta"));
  assert.ok(!calls.some(call => Array.isArray(call) && call[0] === "tab.new"));
});

test("Advanced project Apply recaptures only the explicit project and does not follow focus", async () => {
  const calls = [], descriptions = [];
  const a = { id: "a", name: "Alpha", machine: null, active: true, tabs: [{ id: "a-source", active: true }] };
  const b = { id: "b", name: "Beta", machine: "remote", active: false, tabs: [{ id: "b-source", active: true }] };
  const ui = mount(null, [a, b], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async (captured, edits) => {
      descriptions.push({ captured, edits: structuredClone(edits) });
      return { agent: { value: edits.agent ?? "copilot", label: edits.agent ?? "Copilot" },
        autopilot: { supported: true, value: true } };
    } },
    knownAgents: async ({ on }) => [{ key: on === "remote" ? "other" : "copilot", installed: true }],
    machines: () => [{ name: null, layout: "ready" }, { name: "remote", layout: "ready" }],
  });
  ui.click("new-chat"); await ui.settle();
  a.active = false; b.active = true; await ui.settle();
  assert.ok(ui.text.includes("Alpha"));
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.settle();
  editor.click("advanced-project"); await editor.settle();
  editor.click("advanced-project-option-1"); await editor.settle();
  assert.deepEqual(descriptions.at(-1).captured.context, { machine: "remote", workspaceId: "b" });
  assert.equal(descriptions.at(-1).captured.source, "b-source");
  editor.click("advanced-agent"); await editor.settle();
  assert.ok(editor.text.includes("Terminal"));
  editor.click("advanced-agent-option-0"); await editor.settle();
  editor.click("advanced-apply"); await ui.settle();
  assert.ok(ui.text.includes("Beta"));
  assert.ok(ui.text.includes("other"));
  assert.ok(!ui.text.some(text => /folder|directory/i.test(text)));
  assert.ok(!calls.some(call => Array.isArray(call)));
});

test("unknown connection selections and unsupported controls remain warnings with optional details closed", async () => {
  const calls = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async () => ({
      model: { state: "discovery-failed" },
      autopilot: { supported: false, message: "Autopilot unsupported for this engine." },
      connections: { mcp: { state: "ready", items: [{ id: "u", name: "Undetermined MCP", selected: null }] },
        plugins: { state: "ready", items: [{
          id: "restricted", name: "Restricted plugin", selected: true, editable: false, status: "restart-required",
        }] } },
    }) },
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.text.includes("MCPs unknown"));
  assert.ok(ui.text.filter(text => text === "Unavailable").length === 2, "model and reasoning say Unavailable");
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.settle();
  assert.ok(editor.tips.includes("Autopilot unsupported for this engine."));
  assert.ok(!editor.has("advanced-plugins-restricted"), "plugins are not offered");
  editor.click("advanced-mcp-u"); await editor.settle();
  assert.ok(editor.labels.includes("Undetermined MCP, off"), "an MCP without choices cannot be toggled");
});

test("failed settings discovery keeps edits and offers a read-only retry without launching", async () => {
  const calls = [];
  let attempts = 0;
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async () => {
      if (++attempts === 1) throw new Error("Metadata unavailable. Retry discovery.");
      return { model: { state: "ready", value: "fixture", label: "Recovered model",
        options: [{ id: "fixture", label: "Recovered model" }] } };
    } },
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  ui.input(0, "Keep this title");
  assert.ok(ui.text.includes("Metadata unavailable. Retry discovery."));
  ui.click("chat-settings-retry"); await ui.settle();
  assert.ok(ui.text.includes("Recovered model"));
  assert.equal(ui.inputValue(0), "Keep this title");
  assert.deepEqual(calls, []);
});

test("Advanced Apply invalidates the owning setup snapshot without a forced parent render", async () => {
  const calls = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async (_captured, edits) => ({
      agent: { value: edits.agent ?? "copilot", label: edits.agent === "shell" ? "Terminal" : "Copilot" },
    }) },
    knownAgents: async () => [{ key: "copilot", name: "Copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.flush();
  assert.ok(ui.text.includes("Copilot"));
  ui.click("chat-advanced-settings");
  const editor = ui.openOverlay(); await editor.flush();
  editor.click("advanced-agent"); await editor.flush();
  editor.click("advanced-agent-option-1"); await editor.flush();
  editor.click("advanced-apply"); await ui.flush();
  assert.ok(ui.text.includes("Terminal"));
});

test("legacy setup actions use their current event context rather than a retained render context", async () => {
  const calls = [], advanced = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(),
    openAdvancedSettings: async context => { advanced.push(context); },
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.flush();
  ui.click("chat-remember-model"); await ui.flush();
  assert.ok(ui.labels.includes("Remember model, not checked"));
  ui.click("chat-advanced-settings"); await ui.flush();
  assert.deepEqual(advanced, [{ machine: null, workspaceId: "s" }]);
  ui.click("chat-submit"); await ui.flush();
  assert.ok(ui.text.includes("Turning off Remember model isn't supported here."));
  ui.click("chat-cancel"); await ui.flush();
  assert.ok(!ui.has("chat-submit"));
  assert.deepEqual(calls, []);
});

test("connection names live in the hover text of one short line", async () => {
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], new Map(), {
    launchProfiles: profileFixture(),
    settingsBinding: { describe: async () => ({
      connections: { mcp: { state: "ready", items: [
        { id: "f", name: "Fictional MCP", selected: true }, { id: "g", name: "Quiet MCP", selected: false }] } },
    }) },
    knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.flush();
  assert.ok(ui.text.includes("1 MCP"));
  assert.ok(!ui.text.some(text => /Fictional MCP|Quiet MCP/.test(text)));
  assert.ok(ui.tips.includes("MCPs: Fictional MCP, Quiet MCP (off)"));
});

test("the box without settings shows only title, agent, project and Remember model", async () => {
  const calls = [], remembered = [], store = new Map();
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, store, {
    launchProfiles: profileFixture(remembered), knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.deepEqual(ui.text, ["New chat", "Agent", "copilot", "Project", "s", "Remember model",
    "Advanced settings", "Cancel", "Start chat"]);
  assert.ok(!ui.has("chat-connections") && !ui.has("chat-model"));
  assert.deepEqual(calls, []);
  assert.deepEqual(remembered, []);
  assert.equal(store.size, 0);
});

test("Advanced settings delegates the captured context to one separate-editor hook or honestly reports it unavailable", async () => {
  const calls = [], requests = [], store = new Map();
  const a = { id: "a", active: true, machine: null, tabs: [] };
  const b = { id: "b", active: false, machine: null, tabs: [] };
  const host = { launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }] };
  const missing = mount(null, [a, b], calls, store, host);
  missing.click("new-chat"); await missing.settle();
  missing.click("chat-advanced-settings"); await missing.settle();
  assert.ok(!missing.text.some(text => /error|unavailable/i.test(text)), "a disabled link does nothing");
  assert.deepEqual(calls, []);
  const connected = mount(null, [a, b], calls, store, { ...host,
    openAdvancedSettings: context => { requests.push(context); return null; },
  });
  connected.click("new-chat"); await connected.settle();
  a.active = false; b.active = true; await connected.settle();
  connected.click("chat-advanced-settings"); await connected.settle();
  assert.deepEqual(requests, [{ machine: null, workspaceId: "a" }]);
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

test("uncertain native dispatch stays pending across reopen and reconciles late without automatic retry", async () => {
  const calls = [], remembered = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const notes = [];
  const host = { launchProfiles: profileFixture(remembered),
    knownAgents: async () => [{ key: "copilot", installed: true }],
    run: (...args) => { calls.push(args); if (args[0] === "tab.new") throw new Error("Uncertain dispatch"); return null; },
    notify: note => notes.push(note.title),
  };
  const ui = mount(null, [space], calls, store, host);
  ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  await ui.click("chat-submit"); await ui.idle();
  const reloaded = mount(null, [space], calls, store, host);
  reloaded.click("new-chat"); await reloaded.settle(); await reloaded.click("chat-submit"); await reloaded.idle();
  assert.equal(calls.length, 1);
  assert.deepEqual(remembered, []);
  space.tabs.push({ id: "native", named: true, name: calls[0][1].name });
  await reloaded.settle(); await reloaded.settle();
  assert.equal(remembered.length, 0);
  assert.deepEqual(notes, ["Chat started, but its setup wasn't saved after the restart."]);
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
});

test("native correlation is not shown as a manual chat title while rename confirmation is pending", async () => {
  const calls = [], space = { id: "s", active: true, machine: null, tabs: [] };
  const ui = mount(null, [space], calls, new Map(), {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle(); await ui.click("chat-submit"); await ui.idle();
  const token = calls[0][1].name;
  space.tabs.push({ id: "native", named: true, name: token, index: 1 });
  await ui.settle(); await ui.settle();
  assert.ok(ui.text.includes("Chat 1"));
  assert.ok(!ui.text.includes(token));
  space.tabs[0].name = "User's later title";
  await ui.settle();
  assert.ok(ui.text.includes("User's later title"));
});

test("overlapping setup copies cannot overwrite an unresolved launch after asynchronous checks", async () => {
  const calls = [], store = new Map(), releases = [];
  const space = { id: "s", active: true, machine: null, folder: "/project", tabs: [] };
  const adapter = profileFixture();
  adapter.prepareProfileLaunch = async () => {
    await new Promise(resolve => releases.push(resolve));
    return { ok: true, value: { schemaVersion: 1, argv: ["my-copilot"], snapshot: { agentKey: "copilot" } } };
  };
  const host = { launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }] };
  const first = mount(null, [space], calls, store, host), second = mount(null, [space], calls, store, host);
  first.click("new-chat"); second.click("new-chat"); await first.settle(); await second.settle();
  first.click("chat-submit"); second.click("chat-submit"); await first.idle(); await second.idle();
  releases[0](); await first.idle();
  releases[1](); await second.idle();
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
});

test("unknown profile schema is an honest integration error, not permission to launch defaults", async () => {
  const calls = [], store = new Map(), adapter = profileFixture();
  adapter.describeLaunchProfile = async () => ({ ok: true, value: {
    schemaVersion: 2, effective: { agentKey: "copilot" },
  } });
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, store, {
    launchProfiles: adapter, knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.ok(ui.text.includes("Unsupported launch-profile description. Expected contract v0 / schema 1."));
  await ui.click("chat-submit"); await ui.idle();
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

test("without an adapter ordinary Bob, Clanker and Terminal retain their working legacy route without bookkeeping", async () => {
  for (const key of ["copilot", "hermes", "shell"]) {
    const calls = [], store = new Map(), space = { id: "remote/a", machine: "remote", active: true, tabs: [] };
    const ui = mount(null, [space], calls, store, {
      knownAgents: async ({ on }) => {
        assert.equal(on, "remote");
        return [{ key: "copilot", installed: true, run: ["my-copilot"] },
          { key: "hermes", installed: true, run: ["my-hermes"] }];
      },
      machines: () => [{ name: "remote", layout: "ready" }],
    });
    ui.click("new-chat"); await ui.settle();
    assert.ok(ui.has("copilot") && ui.has("hermes") && ui.has("shell"));
    await ui.click(key); await ui.idle(); await ui.settle();
    assert.equal(calls.length, 1, key);
    assert.equal(calls[0][0], "tab.new", key);
    assert.equal(calls[0][1].space, space.id, key);
    assert.deepEqual(calls[0][1].argv, key === "shell" ? undefined : [key === "copilot" ? "my-copilot" : "my-hermes"]);
    assert.equal(calls[0][1].name, undefined, key);
    assert.equal(store.size, 0, key);
  }
});

test("legacy New chat snapshots source folder on open and keeps A targeted after asynchronous focus moves to B", async () => {
  const calls = [], store = new Map(), notices = [];
  const a = { id: "a", machine: null, active: true, folder: "/native", tabs: [{ id: "source", active: true }] };
  const b = { id: "b", machine: null, active: false, folder: "/other", tabs: [] };
  store.set(workspaceKey(a), { root: "/captured-root" });
  let release, focus = { space: "a", tab: "source", pane: "p", terminal: "one" };
  const ui = mount(null, [a, b], calls, store, {
    knownAgents: () => new Promise(resolve => { release = resolve; }),
    focused: () => focus, notify: notice => notices.push(notice),
  });
  ui.click("new-chat"); await ui.settle();
  store.set(workspaceKey(a), { root: "/changed-after-open" });
  const pending = ui.click("copilot");
  a.active = false; b.active = true; focus = { space: "b", tab: null, pane: null, terminal: null };
  release([{ key: "copilot", installed: true, run: ["configured-copilot"] }]);
  await pending; await ui.idle();
  assert.deepEqual(calls, [["tab.new", { space: "a", argv: ["configured-copilot"],
    folder: "/captured-root", focus: false }]]);
  assert.deepEqual(notices, []);
  assert.deepEqual([...store.keys()], [workspaceKey(a)]);
});

test("unconfigured production views leave dormant draft launch bookkeeping and native titles untouched", async () => {
  const calls = [], space = { id: "s", active: true, machine: null,
    tabs: [{ id: "draft-native", name: "Chat pending fictional", named: true }] };
  const key = 'erik-conversations.chat-launch.v1.[null,"s"]';
  const pending = { schemaVersion: 1, status: "pending", token: "Chat pending fictional",
    title: "Draft title", snapshot: null, before: [] };
  const store = new Map([[key, pending]]);
  const ui = mount(null, [space], calls, store);
  await ui.settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(store.get(key), pending);
});

test("legacy inherited disappearance retains native fallback and newer workspace focus without launch bookkeeping", async () => {
  const calls = [], checks = [], store = new Map();
  const a = { id: "a", active: true, machine: null, folder: "/gone", tabs: [{ id: "source", active: true }] };
  const b = { id: "b", active: false, machine: null, folder: "/other", tabs: [] };
  let release;
  const ui = mount(null, [a, b], calls, store, {
    knownAgents: () => new Promise(resolve => { release = resolve; }),
    panes: () => [{ tab: "source", pane: "p", cwd: "/gone", focused: a.active }],
    exec: async (...args) => { checks.push(args); return { code: 1 }; },
  });
  ui.click("new-chat"); await ui.settle();
  const pending = ui.click("copilot");
  a.active = false; b.active = true;
  release([{ key: "copilot", installed: true, run: ["configured-copilot"] }]); await pending; await ui.idle();
  assert.deepEqual(calls, [["tab.new", { space: "a", argv: ["configured-copilot"], focus: false }]]);
  assert.deepEqual(checks, []);
  assert.equal(store.size, 0);
});

test("legacy source folder drift before dispatch is reported rather than silently changing the captured folder", async () => {
  const calls = [], notices = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [{ id: "source", active: true }] };
  let cwd = "/captured";
  const ui = mount(null, [space], calls, store, {
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["configured-copilot"] }],
    panes: () => [{ tab: "source", pane: "p", cwd, focused: true }],
    notify: notice => notices.push(notice),
  });
  ui.click("new-chat"); await ui.settle();
  cwd = "/changed"; await ui.click("copilot"); await ui.idle();
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
  assert.equal(notices[0].title, "Inherited launch folder changed or cannot be verified. Reopen New chat; no chat was started.");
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
  await launcher.click("agent-copilot"); await launcher.idle();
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
    assert.ok(!sidebar.has("fold-base"));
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
    assert.ok(open().has("fold-base"));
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

test("agents sit in the collapsible Base tab, and closing one lets its shortcut start fresh", async () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "bob", named: true, name: "Direct" }, { id: "other", active: true }] };
  const store = new Map([[`erik-conversations.direct.${JSON.stringify(["s", "copilot"])}`, { kind: "bound", id: "bob" }]]);
  const host = {
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
    panes: () => [{ pane: "p", tab: "bob", terminal: "t", program: { key: "copilot" } }],
    terminals: () => [{ address: "t", state: "live" }],
    run: (...args) => { calls.push(args); if (args[0] === "tab.close") space.tabs.shift(); return null; },
  };
  const open = props => mount(props, [space], calls, store, host);
  const list = open();
  assert.ok(list.text.includes("Bob") && list.has("fold-base") && list.has("chat-bob"), "agents open in the Base tab");
  list.click("fold-base");
  assert.ok(!open().has("chat-bob"), "the Base tab folds");
  open().click("fold-base");
  open().right("chat-bob");
  open(calls.pop().props).click("chat-action-close");
  const panel = open(calls.pop().props);
  await panel.click("tree-execute"); await panel.idle();
  assert.deepEqual(calls.at(-1), ["tab.close", { id: "bob", confirmed: true }]);
  const rail = open({ part: "rail" });
  assert.ok(!rail.has("recover-copilot"), "no Start fresh step after a deliberate close");
  await rail.click("agent-copilot"); await rail.idle();
  assert.equal(calls.at(-1)[0], "tab.new");
  assert.deepEqual(calls.at(-1)[1].argv, ["copilot"]);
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
  await restored.click("agent-hermes"); await restored.idle();
  assert.equal(calls.filter(([cmd]) => cmd === "tab.new").length, 1);
  assert.deepEqual(calls.at(-1), ["tab.select", { id: "late" }]);
});

for (const mod of ["erik-conversations", "erik-workspaces"]) test(`${mod} shows only the agent tile for pending, saved and missing chats`, async () => {
  const calls = [], store = new Map();
  const space = { id: "s", active: true, machine: null, tabs: [] };
  const host = {
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
    panes: () => [{ tab: "saved", terminal: "old", program: { key: "shell" } }],
    terminals: () => [{ address: "old", state: "live" }],
  };
  const open = props => mount(props, [space], calls, store, host, mod);
  const legacy = open({ part: "rail" });
  assert.ok(legacy.has("space-s"));
  await legacy.click("agent-copilot");
  const checkAgents = status => {
    const agents = open({ part: "agents" });
    assert.deepEqual(agents.textAt("agents"), ["AGENTS", "Bob", status, "Clanker", "Hermes", "+ Add agent shortcut"]);
    assert.deepEqual(agents.clickTargets, ["agent-copilot", "agent-hermes", "add-agent"]);
    return agents;
  };
  checkAgents("Launch pending");
  space.tabs.push({ id: "saved", name: calls[0][1].name, named: true });
  const restored = checkAgents("Saved chat");
  assert.ok(open(null).text.includes("Bob (saved)"));
  calls.length = 0;
  restored.click("agent-copilot");
  await restored.settle();
  assert.deepEqual(calls, [["tab.select", { id: "saved" }]]);
  space.tabs.length = 0;
  checkAgents("Tab missing");
});

test("dragging chats reorders them, joins or leaves groups, and dropping on a loose chat asks for a new group", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: ["a", "b", "c", "d"].map(id => ({ id, named: true, name: id.toUpperCase() })) };
  store.set("erik-conversations.v1.s", [{ id: 0, name: "Work", members: ["d"], folded: false, tint: 1 }]);
  const open = () => mount(null, [space], calls, store);
  open().drag("chat-c", ["chat-a", "chats-s"], 0.1);
  assert.deepEqual(calls.pop(), ["tab.move", { id: "c", index: 1 }]);
  open().drag("chat-a", ["chat-c", "chats-s"], 0.9);
  assert.deepEqual(calls.pop(), ["tab.move", { id: "a", index: 3 }]);
  open().drag("chat-a", ["chat-a", "chats-s"], 0.9);
  assert.deepEqual(calls, [], "dropping a chat on itself does nothing");
  open().drag("chat-b", ["group-head-0", "group-0", "chats-s"]);
  assert.deepEqual(store.get("erik-conversations.v1.s")[0].members, ["d", "b"]);
  open().drag("chat-b", ["chats-s"]);
  assert.deepEqual(store.get("erik-conversations.v1.s")[0].members, ["d"], "dropped outside every group: standalone");
  open().drag("chat-b", ["chat-d", "group-0", "chats-s"], 0.1);
  assert.deepEqual(store.get("erik-conversations.v1.s")[0].members, ["d", "b"], "beside a grouped chat joins its group");
  assert.deepEqual(calls.pop(), ["tab.move", { id: "b", index: 3 }]);
  open().drag("chat-c", ["chat-a", "chats-s"]);
  const prompt = calls.pop();
  assert.equal(prompt.frame, "none");
  assert.deepEqual(prompt.props, { space: "s", machine: null, tab: "c", newGroup: true, with: "a" });
  mount(prompt.props, [space], calls, store).submit("Pair");
  assert.deepEqual(store.get("erik-conversations.v1.s").map(g => [g.name, g.members]), [["Work", ["d", "b"]], ["Pair", ["a", "c"]]]);
  assert.deepEqual(calls.filter(Array.isArray).pop(), ["tab.move", { id: "c", index: 2 }]);
});

test("dragging group headers reorders groups and a released drag outside the window ends on the next move", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "a" }, { id: "b" }] };
  store.set("erik-conversations.v1.s", [{ id: 0, name: "One", members: ["a"] }, { id: 1, name: "Two", members: ["b"] }]);
  const ui = mount(null, [space], calls, store);
  ui.drag("group-head-1", ["group-head-0", "group-0", "chats-s"], 0.2);
  assert.deepEqual(store.get("erik-conversations.v1.s").map(g => g.name), ["Two", "One"]);
  ui.drag("group-head-0", ["chat-b", "group-1", "chats-s"], 0.2);
  assert.deepEqual(store.get("erik-conversations.v1.s").map(g => g.name), ["One", "Two"], "a chat row inside a group is part of its group's drop target");
  ui.click("down:chat-a", { button: "left" });
  ui.click("move:chats-s", { local_position: { x: 0, y: 0 }, bounds: { x: 0, y: 0, width: 1, height: 1 } });
  assert.equal(ui.view.dnd.current, null, "no button held: the drag is over");
  assert.deepEqual(calls, []);
});

test("agent chats in Base keep the window's tab order, so dragging one moves it", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "h", name: "Direct", named: true }, { id: "c", name: "Direct", named: true }] };
  store.set('erik-conversations.direct.["s","copilot"]', { id: "c" });
  store.set('erik-conversations.direct.["s","hermes"]', { id: "h" });
  const roles = ui => ui.text.filter(t => /^(Bob|Clanker)/.test(t));
  assert.deepEqual(roles(mount(null, [space], calls, store)), ["Clanker (saved)", "Bob (saved)"]);
  mount(null, [space], calls, store).drag("chat-c", ["chat-h", "chats-s"], 0.1);
  assert.deepEqual(calls.pop(), ["tab.move", { id: "c", index: 1 }]);
  space.tabs.reverse();
  assert.deepEqual(roles(mount(null, [space], calls, store)), ["Bob (saved)", "Clanker (saved)"]);
});

test("a dragged chat or workspace shows its name beside the pointer until it is dropped", async () => {
  const calls = [], store = new Map();
  const space = { id: "s", name: "Home", machine: null, active: true, tabs: [{ id: "a", name: "Alpha", named: true }, { id: "b", name: "Beta", named: true }] };
  const ui = mount(null, [space], calls, store);
  const at = (x, y) => ({ pressed_button: "left", position: { x, y }, local_position: { x: x - 10, y: y - 20 }, bounds: { x: 10, y: 20, width: 300, height: 600 } });
  ui.click("down:chat-a", { button: "left", position: { x: 50, y: 100 } });
  ui.click("move:drag-chats-s", at(51, 101));
  await ui.flush();
  assert.ok(!ui.labels.includes("Moving Alpha"), "a press that barely moves is still a click");
  ui.click("move:drag-chats-s", at(60, 160));
  await ui.flush();
  assert.ok(ui.labels.includes("Moving Alpha"));
  ui.click("winup:chats-s", { button: "left" });
  await ui.flush();
  assert.ok(!ui.labels.includes("Moving Alpha"));
  const rail = mount({ part: "workspaces" }, [space], calls, store);
  rail.click("down:space-s", { button: "left", position: { x: 50, y: 100 } });
  rail.click("move:drag-rail", at(50, 140));
  await rail.flush();
  assert.ok(rail.labels.includes("Moving Home"));
});

test("dragging workspaces in the rail moves them within their machine", () => {
  const calls = [], store = new Map();
  const all = [{ id: "w1", name: "One", machine: null, active: true, tabs: [] },
    { id: "w2", name: "Two", machine: null, tabs: [] }, { id: "w3", name: "Three", machine: null, tabs: [] },
    { id: "r1", name: "Remote", machine: "box", tabs: [] }];
  const rail = () => mount({ part: "workspaces" }, all, calls, store, { machines: () => [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }] });
  rail().drag("space-w3", ["space-w1", "workspaces"], 0.2);
  assert.deepEqual(calls.pop(), ["space.move", { id: "w3", index: 1 }]);
  rail().drag("space-w1", ["space-w3", "workspaces"], 0.8);
  assert.deepEqual(calls.pop(), ["space.move", { id: "w1", index: 3 }]);
  rail().drag("space-w1", ["space-r1", "workspaces"], 0.8);
  assert.deepEqual(calls, [], "workspaces stay on their own machine");
});

test("a folded Tab is a stack: its lead chat and counts, and a press unfolds it", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true,
    tabs: [{ id: "a", name: "Alpha", named: true, status: "working" }, { id: "b", status: "blocked" }] };
  store.set("erik-conversations.v1.s", [{ id: 0, name: "Work", members: ["a", "b"], folded: true, tint: 1 }]);
  const ui = mount(null, [space], calls, store);
  assert.ok(ui.text.includes("Alpha") && ui.tips.includes("Awaiting input: 1") && !ui.has("chat-a"));
  ui.click("stack-0");
  assert.equal(store.get("erik-conversations.v1.s")[0].folded, false);
  assert.ok(mount(null, [space], calls, store).has("chat-a"));
});

test("a folded Base never shows its Terminal: it leads with an agent chat and counts only agents", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true,
    tabs: [{ id: "term", name: "Terminal", named: true }, { id: "c", name: "Direct", named: true }] };
  store.set(`erik-conversations.workspace-terminal.${JSON.stringify([null, "s"])}`, { tab: "term" });
  store.set("erik-conversations.fold.s.terminal", true);
  store.set('erik-conversations.direct.["s","copilot"]', { id: "c" });
  const ui = mount(null, [space], calls, store);
  assert.ok(!ui.text.some(t => /Terminal/.test(t)), ui.text.join("|"));
  assert.ok(ui.text.includes("1") && !ui.text.includes("2"), "the pill counts the agent only");
  space.tabs.pop(); store.delete('erik-conversations.direct.["s","copilot"]');
  const empty = mount(null, [space], calls, store);
  assert.ok(!empty.text.some(t => /Terminal|Empty/.test(t)) && !empty.has("stack-base"));
});

test("a workspace keeps one Terminal: it adopts a plain shell tab and closes idle duplicates", () => {
  const calls = [], store = new Map();
  const shell = tab => ({ pane: `p-${tab}`, tab, terminal: `t-${tab}`, program: { key: "shell" } });
  const native = { id: "n", machine: null, active: true, tabs: [{ id: "first", named: false, name: "1" }] };
  const old = { id: "o", machine: null, tabs: [{ id: "legacy", name: "Terminal", named: true }, { id: "chat", name: "Work", named: true }] };
  const dup = { id: "d", machine: null, tabs: [{ id: "extra", name: "Terminal", named: true }, { id: "busy", name: "Terminal", named: true },
    { id: "bound", name: "Terminal", named: true }] };
  store.set(`erik-conversations.workspace-terminal.${JSON.stringify([null, "d"])}`, { tab: "bound" });
  const host = { workspaceTerminals: true,
    panes: () => [shell("first"), shell("legacy"), { pane: "w", tab: "chat", terminal: "w", program: { key: "copilot" } },
      shell("extra"), { ...shell("busy"), program: { key: "nvim" } }, shell("bound")] };
  mount(null, [native, old, dup], calls, store, host);
  mount(null, [native, old, dup], calls, store, host);
  assert.ok(!calls.some(c => c[0] === "tab.new"), "no second Terminal, so no stray Chat 1");
  assert.deepEqual(store.get(`erik-conversations.workspace-terminal.${JSON.stringify([null, "n"])}`), { tab: "first" });
  assert.deepEqual(store.get(`erik-conversations.workspace-terminal.${JSON.stringify([null, "o"])}`), { tab: "legacy" });
  assert.deepEqual([...new Set(calls.filter(c => c[0] === "tab.close").map(c => JSON.stringify(c)))],
    [JSON.stringify(["tab.close", { id: "extra", confirmed: true }])], "only the idle duplicate closes");
});

test("a spare Terminal is closed and a placeholder renamed once, however often the list redraws before Herdr catches up", async () => {
  const calls = [], store = new Map();
  const space = { id: "d", machine: null, active: true, tabs: [{ id: "extra", name: "Terminal", named: true },
    { id: "bound", name: "Terminal", named: true }, { id: "chat", name: "Chat pending one", named: true }] };
  store.set(`erik-conversations.workspace-terminal.${JSON.stringify([null, "d"])}`, { tab: "bound" });
  store.set(`erik-conversations.chat-name.v1.${JSON.stringify([null, "d", "chat"])}`,
    { schemaVersion: 1, token: "Chat pending one", title: "Some nice to haves" });
  const shell = tab => ({ pane: `p-${tab}`, tab, terminal: `t-${tab}`, program: { key: "shell" } });
  const host = () => ({ workspaceTerminals: true, launchProfiles: profileFixture(),
    panes: () => [shell("extra"), shell("bound"), { pane: "w", tab: "chat", terminal: "w", program: { key: "copilot" } }] });
  const ui = mount(null, [space], calls, store, host());
  await ui.settle();
  await ui.settle();
  for (const part of ["workspaces", "agents", "bar"]) mount({ part }, [space], calls, store, host());
  assert.deepEqual(calls.filter(c => c[0] === "tab.close"), [["tab.close", { id: "extra", confirmed: true }]]);
  assert.deepEqual(calls.filter(c => c[0] === "tab.rename"), [["tab.rename", { id: "chat", name: "Some nice to haves" }]]);
});

test("a native workspace's first tab waits for its shell before a Terminal is opened beside it", () => {
  const calls = [], store = new Map();
  const space = { id: "n", machine: null, active: true, tabs: [{ id: "first", named: false, name: "1" }] };
  let panes = [];
  const host = { workspaceTerminals: true, panes: () => panes };
  mount(null, [space], calls, store, host);
  assert.deepEqual(calls, []);
  panes = [{ pane: "p", tab: "first", terminal: "t", program: { key: "shell" } }];
  mount(null, [space], calls, store, host);
  assert.deepEqual(calls, [["tab.rename", { id: "first", name: "Terminal" }]]);
});

test("a chat placeholder name is replaced by its title once its launch settles", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true, tabs: [
    { id: "a", name: "Chat pending one", named: true }, { id: "b", name: "Chat pending two", named: true },
    { id: "c", name: "Chat pending three", named: true }] };
  const name = (tab, token, title) => store.set(`erik-conversations.chat-name.v1.${JSON.stringify([null, "s", tab])}`, { schemaVersion: 1, token, title });
  name("a", "Chat pending one", "Some nice to haves");
  name("b", "Chat pending two", "");
  name("c", "Chat pending three", "Still starting");
  store.set(`erik-conversations.chat-launch.v1.${JSON.stringify([null, "s"])}`, { schemaVersion: 1, status: "created",
    token: "Chat pending three", title: "Still starting", before: [], requiresProof: false, tab: "c", canonical: true });
  const host = { launchProfiles: profileFixture() };
  mount(null, [space], calls, store, host);
  mount(null, [space], calls, store, host);
  const renames = [...new Set(calls.filter(c => c[0] === "tab.rename").map(c => JSON.stringify(c)))].map(c => JSON.parse(c));
  assert.deepEqual(renames.filter(c => c[1].id !== "c"),
    [["tab.rename", { id: "a", name: "Some nice to haves" }], ["tab.rename", { id: "b", name: "" }]]);
});

test("a chat marked unread is washed the same blue as a finished one", () => {
  const calls = [], store = new Map();
  const space = { id: "s", machine: null, active: true,
    tabs: [{ id: "t", status: "idle" }, { id: "d", status: "done" }, { id: "i", status: "idle" }] };
  const theme = () => ({ background: "#10111e", done: "#4aa8ff", working: "#a8f0c6", selected: "#222433",
    accent: "#9dbaff", border: "#333333", foreground: "#ffffff", muted: "#888888" });
  const open = options => mount(options, [space], calls, store, { theme });
  open({ chatMenu: { machine: null, space: "s", tab: "t", terminals: [] } }).click("chat-action-unread");
  const ui = open();
  assert.ok(ui.bg("chat-d"));
  assert.equal(ui.bg("chat-t"), ui.bg("chat-d"));
  assert.notEqual(ui.bg("chat-i"), ui.bg("chat-d"));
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
  assert.ok(!open().text.includes("Unknown") && !open().tips.includes("Unknown"), "chats without a report show nothing");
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

test("each card has a separate fold row for its live descendants, without opening the chat", async () => {
  const calls = [], space = { id: "s", machine: null, active: true,
    tabs: [{ id: "chat", named: true, name: "Build" }, { id: "other" }, { id: "empty" }] };
  const host = {
    panes: () => [{ tab: "chat", pane: "p", terminal: "root" }, { tab: "other", pane: "q", terminal: "second" }],
    terminals: () => [
      { address: "root", state: "live" },
      { address: "helper", name: "Research", state: "live", parent: "root", status: "working" },
      { address: "child", name: "Review", state: "live", parent: "helper", status: "blocked" },
      { address: "second", state: "live" },
      { address: "test", name: "Keyboard checks", state: "running", parent: "second", status: "done" },
      { address: "gone", name: "Finished", state: "exited", parent: "root" },
      { address: "other", name: "Elsewhere", state: "live", parent: "unrelated" },
    ],
  };
  const ui = mount(null, [space], calls, new Map(), host);
  assert.deepEqual(ui.textAt("chat-chat"), ["Build"]);
  assert.deepEqual(ui.textAt("children-chat"), ["\u25b8", "2 subagents", "1 working"]);
  assert.deepEqual(ui.textAt("children-other"), ["\u25b8", "1 subagent"]);
  assert.ok(!ui.has("children-empty"));
  ui.right("chat-chat");
  assert.equal(calls.pop().kind, "popup");
  await ui.settle();
  assert.ok(!ui.text.includes("Research"));
  ui.click("children-chat");
  assert.equal(ui.stopped, 2);
  await ui.settle();
  assert.deepEqual(ui.textAt("children-chat"), ["\u25be", "2 subagents"]);
  assert.deepEqual(ui.textAt("helper-helper"), ["Research", "Working"]);
  assert.deepEqual(ui.textAt("helper-child"), ["Review", "Blocked"]);
  assert.equal(ui.height("helper-child"), 30);
  assert.ok(!ui.has("helper-test"));
  assert.ok(!ui.text.includes("Finished") && !ui.text.includes("Elsewhere"));
  ui.click("children-other");
  await ui.settle();
  assert.deepEqual(ui.textAt("helper-test"), ["Keyboard checks", "Done"]);
  assert.ok(ui.has("helper-child"));
  ui.click("children-chat");
  await ui.settle();
  assert.ok(!ui.has("helper-child") && ui.has("helper-test"));
  assert.deepEqual(calls, []);
  assert.ok(mount({ part: "rail" }, [space], calls, new Map(), host).tips.includes("Awaiting input: 1"));
});

test("a grandchild opens in its root pane, stays selected while folded and returns to the parent", async () => {
  const calls = [], store = new Map(), tab = { id: "chat", status: "idle" };
  const space = { id: "s", machine: null, active: true, tabs: [tab, { id: "other", active: true }] };
  const right = { tab: "chat", pane: "right", terminal: "two" };
  const host = {
    theme: () => ({ selected: "#222433", accent: "#9dbaff", background: "#10111e" }),
    panes: () => [{ tab: "chat", pane: "left", terminal: "one" }, right,
      { tab: "other", pane: "away", terminal: "elsewhere", shown: "another" }],
    terminals: () => [
      { address: "one", state: "live" }, { address: "two", state: "live" },
      { address: "helper", parent: "two", state: "live", name: "Search index", status: "working" },
      { address: "child", parent: "helper", state: "live", name: "History review", status: "working" },
    ],
  };
  store.set("erik-conversations.unread.v1", { '[null,"s","chat"]': true });
  const ui = mount(null, [space], calls, store, host);
  ui.click("children-chat");
  await ui.settle();
  ui.click("helper-child");
  assert.deepEqual(calls, [["terminal.show", { pane: "right", terminal: "child" }]]);
  tab.active = true;
  space.tabs[1].active = false;
  right.focused = true;
  right.shown = "child";
  await ui.settle();
  assert.equal(ui.bg("helper-child"), "#222433");
  assert.notEqual(ui.bg("helper-helper"), "#222433");
  ui.click("children-chat");
  await ui.settle();
  assert.deepEqual(ui.textAt("children-chat"), ["\u25b8", "2 subagents", "History review"]);
  assert.ok(ui.tips.includes("Unread"));
  ui.click("chat-chat");
  assert.deepEqual(calls.slice(1), [["terminal.show", { pane: "right" }], ["tab.select", { id: "chat" }]]);
  right.shown = null;
  await ui.settle();
  assert.deepEqual(ui.textAt("children-chat"), ["\u25b8", "2 subagents", "2 working"]);
  assert.ok(!ui.tips.includes("Unread"));
});

test("stale rows never swap a new pane, restore an unrelated terminal or mark a replacement seen", async () => {
  const calls = [], store = new Map(), space = { id: "s", machine: null, active: true, tabs: [{ id: "chat", active: true }] };
  const root = { address: "root", state: "live" };
  const child = { address: "child", name: "Check", parent: "root", state: "live", status: "done", turn: 3, created_ms: 1 };
  let pane = "p", layout = "ready", shown = "child";
  const ui = mount(null, [space], calls, store, {
    machines: () => [{ name: null, layout }],
    panes: () => [{ tab: "chat", pane, terminal: "root", focused: true, shown }],
    terminals: () => [{ ...root }, { ...child }],
  });
  ui.click("children-chat");
  await ui.settle();
  pane = "different";
  ui.click("helper-child");
  pane = "p";
  child.state = "exited";
  ui.click("helper-child");
  child.state = "live";
  root.state = "exited";
  ui.click("helper-child");
  root.state = "live";
  layout = "unavailable";
  ui.click("helper-child");
  layout = "ready";
  child.created_ms++;
  ui.click("helper-child");
  shown = "unrelated";
  ui.click("chat-chat");
  assert.deepEqual(calls, [["tab.select", { id: "chat" }]]);
  await ui.settle();
  assert.deepEqual(ui.textAt("helper-child"), ["Check", "Done"]);
  ui.click("helper-child");
  assert.deepEqual(calls.at(-1), ["terminal.show", { pane: "p", terminal: "child" }]);
});

test("returning to an inactive parent restores only its own displayed child", async () => {
  const calls = [], parent = { id: "parent", active: false }, other = { id: "other", active: true };
  const space = { id: "s", machine: null, active: true, tabs: [parent, other] };
  let shown = "child";
  const ui = mount(null, [space], calls, new Map(), {
    panes: () => [{ tab: "parent", pane: "p", terminal: "root", shown },
      { tab: "other", pane: "q", terminal: "other", focused: true, shown: "unrelated" }],
    terminals: () => [{ address: "root", state: "live" }, { address: "child", state: "live", parent: "root" }],
  });
  for (shown of ["child", "unrelated"]) {
    await ui.settle();
    ui.click("chat-parent");
    const expected = shown === "child" ? [["terminal.show", { pane: "p" }]] : [];
    assert.deepEqual(calls.splice(0), [...expected, ["tab.select", { id: "parent" }]]);
    parent.active = true;
    other.active = false;
    await ui.settle();
    assert.deepEqual(calls.splice(0), []);
    parent.active = false;
    other.active = true;
    await ui.settle();
  }
});

test("Copilot shows only the selected worker's conversation from the session that owns the launcher", async () => {
  const home = mkdtempSync(join(tmpdir(), "herdr-tasks-"));
  const session = "11111111-1111-4111-8111-111111111111", cwd = "C:\\Garden";
  const source = { address: "t1", pid: 7, foreground: 7, created: 100, home, cwd };
  const processes = [{ name: "pwsh.exe", pid: 7, started: 100 },
    { name: "node.exe", pid: 8, parent: 7, started: 110 },
    { name: "copilot.exe", pid: 9, parent: 8, started: 120 }];
  function hold(id) {
    const dir = join(home, "session-state", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "inuse.9.lock"), "9");
    writeFileSync(join(dir, "inuse.9.hold"), "");
    return dir;
  }
  try {
    const dir = hold(session);
    const events = [
      { type: "session.start", data: { sessionId: session, context: { cwd } } },
      { type: "tool.execution_start", data: { toolName: "task", toolCallId: "a", arguments: { description: "Check dates" } } },
      { type: "subagent.started", agentId: "first", data: { toolCallId: "a" } },
      { type: "user.message", agentId: "first", data: { source: `agent-${session}`, content: "Check February", transformedContent: "context" } },
      { type: "subagent.started", agentId: "second", data: { toolCallId: "b", agentDisplayName: "Check names" } },
      { type: "assistant.message", agentId: "second", data: { content: "Other reply" } },
      { type: "assistant.message", agentId: "first", data: { phase: "analysis", content: "internal" } },
      { type: "assistant.message", agentId: "first", data: { content: "28 days", reasoningText: "internal" } },
      { type: "subagent.completed", agentId: "first", data: {} },
    ];
    writeFileSync(join(dir, "events.jsonl"), events.map(e => JSON.stringify(e)).join("\n") + '\n{"type":');
    const [list] = await inspectTasks([source], processes);
    assert.deepEqual(list.tasks, [
      { id: "first", name: "Check dates", status: "done" }, { id: "second", name: "Check names", status: "working" },
    ]);
    const selected = { ...source, session, selected: "first" };
    const [chat] = await inspectTasks([selected], processes);
    assert.deepEqual(chat.tasks.messages, [{ role: "Parent chat", text: "Check February" }, { role: "Subagent", text: "28 days" }]);
    assert.deepEqual(await inspectTasks([{ ...selected, session: "old" }, { ...source, cwd: "C:\\Other" }], processes), []);
    const child = "22222222-2222-4222-8222-222222222222";
    const other = hold(child);
    assert.deepEqual(await inspectTasks([selected], processes), []);
    writeFileSync(join(dir, "double-supervised"), child);
    writeFileSync(join(other, "workspace.yaml"), `id: ${child}\ncreated_by_session_id: ${session}\n`);
    assert.equal((await inspectTasks([selected], processes))[0].tasks.name, "Check dates");
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("a local Pstack task opens read-only below its own card and disappears when the launcher changes", async () => {
  const calls = [], space = { id: "s", active: true, machine: null, tabs: [{ id: "chat" }, { id: "other", active: true }] };
  const program = { key: "copilot" };
  const terminal = { address: "t1", state: "live", program, cwd: "C:\\Orchard", created_ms: 100,
    pid: 7, foreground: { pid: 7 }, argv: ["pwsh.exe", "-NoExit", "-Command", powershellLine(pstackPreset())] };
  const ui = mount(null, [space], calls, new Map(), {
    terminals: () => [terminal], panes: () => [{ tab: "chat", pane: "p", terminal: "t1", program }],
    window: () => ({ visible: true }), appHome: () => "C:\\Test",
    exec: async (_, args) => {
      const [source] = JSON.parse(args[1]);
      if (source.home !== "C:\\Profile" || !source.wrapper) return { code: 1 };
      const task = { id: "worker", name: "Check dates", status: "done" };
      const tasks = source.selected === "worker" && source.session === "session"
        ? { ...task, messages: [{ role: "Subagent", text: "28 days" }] } : [task];
      return { code: 0, stdout: JSON.stringify([{ address: "t1", session: "session", tasks }]) };
    },
    closeOverlay: id => calls.push(id),
  });
  await ui.settle();
  assert.deepEqual(ui.textAt("children-chat"), ["\u25b8", "1 subagent"]);
  assert.ok(!ui.has("children-other"));
  ui.click("children-chat");
  await ui.settle();
  assert.deepEqual(ui.textAt("task-worker"), ["Check dates", "Done"]);
  ui.click("task-worker");
  const panel = ui.openOverlay();
  await panel.settle();
  assert.deepEqual(panel.textAt("task-messages"), ["Subagent", "28 days"]);
  assert.equal(panel.inputCount, 0);
  terminal.pid++;
  await panel.settle();
  assert.deepEqual(panel.textAt("task-messages"), ["This subagent is no longer available."]);
  panel.click("task-back");
  assert.equal(calls.at(-1), "overlay-1");
});

test("hidden subagents count only unseen turns, including when their parent has no report", async () => {
  const child = { address: "child", parent: "root", state: "live", status: "done", turn: 7, labels: { "herdr.seen": "7" } };
  const space = { id: "s", machine: null, active: true, tabs: [{ id: "t", status: "idle" }] };
  const host = {
    panes: () => [{ tab: "t", pane: "p", terminal: "root" }],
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
    panes: () => [{ tab: "parent", pane: "p", terminal: "root" }, { tab: "current", pane: "q", terminal: "child" }],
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

test("Documents keeps HTML inert until Run HTML and targets the selected terminal for PDFs too", async () => {
  const calls = [], reads = [], store = new Map();
  const space = { id: "a", active: true, folder: "C:\\Trial files" };
  const open = () => mount({ rememberPreview: true }, [space], calls, store, {
    localStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    focused: () => ({ terminal: "t4" }), window: () => ({ platform: "windows" }),
    exec: async cmd => cmd === "powershell" ? { code: 0, stdout: '[{"name":"Prototype.HTML"},{"name":"Guide.pdf"}]' } : { code: 1 },
    readTextFile: async path => { reads.push(path); return null; },
  }, "files");
  const first = open();
  await first.settle();
  first.click("file-Prototype.HTML");
  await first.settle();
  const ui = open();
  await ui.settle();
  assert.ok(ui.text.includes("Run HTML"));
  assert.deepEqual(calls, []);
  ui.click("files-preview");
  ui.click("files-back");
  await ui.flush();
  ui.click("file-Guide.pdf");
  await ui.flush();
  assert.ok(ui.text.includes("View PDF"));
  ui.click("files-preview");
  assert.deepEqual(reads, ["C:\\Trial files/Prototype.HTML", "C:\\Trial files/Prototype.HTML"]);
  assert.deepEqual(calls, [
    ["document.open", { path: "C:\\Trial files/Prototype.HTML", terminal: "t4", interactive: true }],
    ["document.open", { path: "C:\\Trial files/Guide.pdf", terminal: "t4", interactive: false }],
  ]);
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

test("a new folderless workspace starts with only its Terminal and binds its unassigned root after reload without another launch", async () => {
  const calls = [], store = new Map(), spaces = [];
  mount({ part: "rail" }, spaces, calls, store).click("add-space");
  const form = mount(calls.pop().props, spaces, calls, store);
  form.input(0, "Notes");
  await form.click("workspace-save"); await form.idle();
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
  assert.deepEqual(calls.filter(c => c[0] === "tab.rename"), [["tab.rename", { id: "initial", name: "Terminal" }]],
    "its first tab becomes the workspace's Terminal");
  space.tabs[0].name = "Terminal";
  assert.ok(!calls.some(c => c[0] === "tab.new" || c[0] === "tab.close"), "no extra chat, nothing swapped");
  assert.equal(calls.filter(c => c[0] === "space.new").length, 1);
  assert.equal(store.get("erik-conversations.workspace-launches").length, 0);
  const chats = mount(null, spaces, calls, store, { workspaceTerminals: true });
  assert.ok(!chats.has("chat-initial") && chats.has("workspace-terminal"), "a new workspace starts with no chats");
  assert.ok(!calls.some(c => c[0] === "tab.new"));
  chats.click("new-chat"); await chats.settle(); chats.click("shell");
  assert.equal(calls.at(-1)[0], "tab.new");
  assert.equal(calls.at(-1)[1].space, "new");
  assert.equal(calls.at(-1)[1].folder, "/home/test");
});

test("create checks the chosen remote folder and binds only that machine's Terminal after reload", async () => {
  const calls = [], checked = [], spaces = [], store = new Map();
  const host = {
    machines: () => [{ name: null, layout: "ready" }, { name: "build", layout: "ready" }],
    exec: async (_, args, { on }) => { checked.push([on, args.at(-1)]); return { code: 0 }; },
  };
  mount({ part: "rail" }, spaces, calls, store, host).click("add-space");
  const form = mount(calls.pop().props, spaces, calls, store, host);
  form.input(0, "Overnight");
  form.input(1, "C:\\local");
  form.click("workspace-machine-build"); await form.flush();
  assert.equal(form.inputValue(1), "");
  assert.equal(form.has("browse-workspace"), false);
  form.input(1, "/srv/project");
  form.click("workspace-save"); await form.idle();
  assert.deepEqual(checked, [["build", "/srv/project"]]);
  const token = calls[0][1].tab;
  assert.deepEqual(calls, [["space.new", { name: "Overnight", machine: "build", folder: "/srv/project", tab: token }]]);
  const otherCalls = [];
  const other = mount({ workspaceAction: "new", machine: null }, spaces, otherCalls, store, host, "erik-workspaces");
  other.input(0, "Local");
  other.click("workspace-save"); await other.idle();
  assert.equal(otherCalls[0][1].machine, "");
  spaces.push({ id: "other", machine: null, tabs: [{ id: "local", named: true, name: token }] });
  mount({ part: "rail" }, spaces, calls, store, host);
  const remote = { id: "build/s", name: "Overnight", machine: "build", tabs: [{ id: "build/t", named: true, name: token }] };
  spaces.push(remote);
  mount({ part: "rail" }, spaces, calls, store, host);
  const rail = mount({ part: "rail" }, spaces, calls, store, host);
  assert.ok(rail.text.includes("build"));
  assert.equal(store.has(workspaceKey(spaces[0])), false);
  assert.equal(store.get(workspaceKey(remote)).root, "/srv/project");
  assert.deepEqual(calls.slice(1), [["tab.rename", { id: "build/t", name: "Terminal" }]]);
});

test("a late local folder picker cannot replace remote home, even when this computer disconnects", async () => {
  const calls = [], machines = [{ name: null, layout: "ready" }, { name: "build", layout: "ready" }];
  let picked;
  const form = mount({ workspaceAction: "new", machine: null }, [], calls, new Map(), {
    machines: () => machines, pickFolder: () => new Promise(resolve => { picked = resolve; }),
  });
  form.input(0, "Notes");
  form.click("browse-workspace");
  form.click("workspace-machine-build");
  machines[0].layout = "unavailable";
  picked("C:\\local"); await form.idle();
  assert.equal(form.inputValue(1), "");
  form.click("workspace-save"); await form.idle();
  assert.equal(calls[0][0], "space.new");
  assert.equal(calls[0][1].machine, "build");
  assert.equal(calls[0][1].folder, "");
});

test("create keeps a disconnected target visible and rejects stale checks after switching machines", async () => {
  const calls = [], store = new Map(), machines = [{ name: null, layout: "ready" }, { name: "build", layout: "ready" }];
  let checked;
  const form = mount({ workspaceAction: "new", machine: null }, [], calls, store, {
    machines: () => machines, exec: () => new Promise(resolve => { checked = resolve; }),
  });
  form.input(0, "Build");
  form.click("workspace-machine-build"); await form.flush();
  form.input(1, "/srv/project");
  form.click("workspace-save");
  machines.pop();
  checked({ code: 0 }); await form.idle();
  assert.ok(form.text.includes("build (unavailable)"));
  form.click("workspace-save"); await form.idle();
  assert.ok(form.text.includes("build is not connected."));
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
  machines.push({ name: "build", layout: "ready" });
  form.click("workspace-save");
  form.click("workspace-local");
  checked({ code: 0 }); await form.idle();
  assert.equal(form.inputValue(1), "");
  assert.ok(form.has("browse-workspace"));
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
  form.click("workspace-save"); await form.idle();
  assert.equal(calls[0][1].machine, "");
  assert.equal(calls[0][1].folder, "/home/test");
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
  await retry.click("workspace-save"); await retry.idle(); await retry.settle();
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
    launchProfiles: profileFixture(),
  };
  const bar = mount({ part: "bar" }, [space], calls, store, host);
  bar.click("workspace-path");
  const form = mount(calls.pop().props, [space], calls, store, host);
  assert.ok(form.text.includes("Live folder (unchanged): /live"));
  assert.ok(!form.has("browse-workspace"));
  form.input(1, "/default"); form.input(2, "/override");
  await form.click("workspace-save"); await form.idle();
  assert.deepEqual(checked.map(c => [c[1].at(-1), c[2].on]), [["/default", "remote"], ["/override", "remote"]]);
  assert.deepEqual(calls, []);
  assert.equal(space.folder, "/old");
  assert.equal(store.get(workspaceKey(space)).root, "/default");
  assert.equal(store.get(chatFolderKey(space, "remote/t")), "/override");
  const chats = mount(null, [space], calls, store, host);
  chats.click("new-chat"); await chats.settle(); chats.click("chat-submit"); await chats.idle();
  assert.equal(calls.at(-1)[0], "tab.new");
  assert.equal(calls.at(-1)[1].space, space.id);
  assert.equal(calls.at(-1)[1].folder, "/override");
  space.tabs[0].active = false;
  const rail = mount({ part: "rail" }, [space], calls, store, host);
  await rail.click("agent-copilot"); await rail.idle();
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
  await invalid.click("workspace-save"); await invalid.idle();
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
  await clear.click("workspace-save"); await clear.idle();
  assert.deepEqual(store.get(workspaceKey(space)), { root: null, hidden: true });
  assert.equal(store.get(chatFolderKey(space, "t")), null);
  const chats = mount(null, [space], calls, store);
  chats.click("new-chat"); await chats.settle(); chats.click("shell");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "tab.new");
  assert.equal(calls[0][1].space, "s");
  assert.equal(calls[0][1].folder, "/home/test");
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
  await form.click("workspace-save"); await form.idle();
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
  const [command, launch] = calls.pop();
  assert.equal(command, "tab.new");
  assert.equal(launch.space, "s");
  assert.equal(launch.folder, undefined);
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

test("runtime title: an untitled Copilot chat shows the session title Copilot generates from the first prompt, without renaming", async () => {
  const f = await titleFixture();
  assert.deepEqual(f.calls.at(-1), ["tab.rename", { id: "new", name: "" }]);
  assert.ok(f.ui.text.includes("Chat 1"));
  f.title("GitHub Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"), "before the first prompt");
  f.terminal.turn = 0;
  f.title("Plan a birthday party for my cat - GitHub Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Plan a birthday party for my cat"));
  f.terminal.turn = 1;
  f.title("Plan Cat Birthday Party - GitHub Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Plan Cat Birthday Party"));
  assert.ok(!f.ui.text.includes("GitHub Copilot") && !f.ui.text.includes("for my cat"));
  f.terminal.turn = 2;
  f.title("Compare Party Supplies - GitHub Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Plan Cat Birthday Party"), "later turns keep the first title");
  f.title("Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Plan Cat Birthday Party"), "a generic title never replaces a real one");
  assert.equal(f.calls.filter(([cmd]) => cmd === "tab.rename").length, 1, "only launcher token cleanup");
});

test("runtime title: a chat that keeps its launch token name still shows the generated title", async () => {
  const f = await titleFixture({ keepToken: true });
  assert.ok(f.ui.text.includes("Chat 1"));
  f.title("Repair Fictional Parser - GitHub Copilot"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Repair Fictional Parser"));
  f.tab.name = "My own name"; await f.ui.settle();
  assert.ok(f.open().text.includes("My own name") && !f.open().text.includes("Repair Fictional Parser"));
});

test("runtime title: reopening Conversations while the Windows npm shim starts keeps it enrolling", async () => {
  let reported = false;
  const f = await titleFixture({ host: { agents: () => reported ? [f.agent] : [] }, beforeBind({ terminal }) {
    terminal.argv = ["C:\\fictional\\npm\\copilot.cmd"];
    terminal.foreground = { pid: 78, argv: ["vim"] };
  } });
  f.ui.configureChatTitles(true); await f.ui.settle();
  reported = true;
  f.title("Another program's title"); await f.ui.settle();
  assert.deepEqual(f.ui.textAt("chat-new"), ["Chat 1"]);
  f.terminal.foreground = { pid: 77, argv: ["node", "C:\\fictional\\npm\\node_modules\\@github\\copilot\\npm-loader.js"] };
  f.title("Fix Windows Titles - GitHub Copilot"); await f.ui.settle();
  assert.deepEqual(f.ui.textAt("chat-new"), ["Fix Windows Titles"]);
});

function pstackPreset(suffix = "") {
  const line = "$env:COPILOT_HOME = 'C:\\Profile'; $env:SKILL_CHAR_BUDGET = '60000'; " +
    "Remove-Item Env:\\COPILOT_SKILLS_DIRS -ErrorAction SilentlyContinue; " +
    "Remove-Item Env:\\COPILOT_AGENT_SESSION_ID -ErrorAction SilentlyContinue; " +
    "& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\npm\\node_modules\\@github\\copilot\\npm-loader.js' " +
    "--no-auto-update --agent poteto --model fictional --reasoning-effort high --add-dir 'C:\\Profile'";
  return ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    "-NoLogo", "-NoProfile", "-NoExit", "-Command", line + suffix];
}

const powershellLine = run => "& " + run.map(word => `'${word.replaceAll("'", "''")}'`).join(" ");
const titlePrograms = JSON.parse(read("programs.json")).programs;

function pstackChat({ machine = null, suffix, title } = {}) {
  const run = pstackPreset(suffix);
  const argv = ["pwsh.exe", "-NoExit", "-Command", powershellLine(run)];
  return titleFixture({ key: "pstack", run, argv, machine, title, beforeBind({ pane, agent, terminal }) {
    pane.program = agent.program = terminal.program = { key: "copilot" };
    terminal.foreground = { pid: terminal.pid, argv };
  } });
}

test("runtime title: New chat keeps Copilot, Hermes and delayed Pstack reports on their own rows", async () => {
  const calls = [], store = new Map(), panes = [], terminals = [], agents = [];
  const space = { id: "s", active: true, machine: null, folder: "C:\\Orchard", tabs: [] };
  const presets = [
    { key: "copilot", ...titlePrograms.copilot },
    { key: "hermes", ...titlePrograms.hermes },
    { key: "pstack", name: "Pstack", run: pstackPreset() },
  ];
  const host = {
    nativeProfiles: true, spaces: () => [space], machines: () => [{ name: null, layout: "ready" }],
    panes: () => panes, terminals: () => terminals, agents: () => agents,
    workspaceLaunchFolder: () => ({}),
    exec: async (file, args) => file === "C:\\Program Files\\nodejs\\node.exe" && args.at(-1) === "--help"
      ? { code: 0, stdout: "  --mode <mode>\n      [possible values: interactive, plan, autopilot]" }
      : { code: 1 },
    knownAgents: async () => presets.map(preset => ({ ...preset, installed: true })),
    createNativeLaunchProfileService: options => createStoredLaunchProfileService({
      ...createLaunchProfileHost(host), ...options,
      shared: key => store.get(key), setShared: (key, value) => store.set(key, value),
    }),
  };
  const open = () => mount(null, [space], calls, store, host);
  const ui = open();
  for (const [i, preset] of presets.entries()) {
    ui.click("new-chat"); await ui.idle();
    ui.click("chat-advanced-settings");
    const editor = ui.openOverlay(); await editor.idle();
    editor.click("advanced-agent"); await editor.settle();
    editor.click(`advanced-agent-option-${i}`); await editor.idle();
    if (preset.key === "pstack") {
      assert.ok(editor.labels.includes("Autopilot, on"));
      editor.click("advanced-autopilot"); await editor.settle();
      assert.ok(editor.labels.includes("Autopilot, off"));
      editor.click("advanced-save"); await editor.settle();
    }
    editor.click("advanced-apply"); await ui.idle();
    await ui.click("chat-submit"); await ui.idle();
    const launches = calls.filter(chatLaunch);
    assert.equal(launches.length, i + 1, ui.text.join("\n"));
    const [, launch] = launches[i];
    assert.deepEqual(launch.argv, preset.key === "pstack" ? pstackPreset(" --mode interactive") : preset.run, preset.name);
    if (preset.key === "pstack")
      assert.equal(store.get("erik-conversations.launch-profiles.v1").workspaces.find(w => w.preset === "pstack").fields.autopilot, false);
    const tab = preset.key, address = `t${i}`;
    space.tabs.push({ id: tab, index: i + 1, panes: 1, named: true, name: launch.name });
    panes.push({ tab, pane: `p${i}`, terminal: address, program: { key: "shell" } });
    const argv = ["pwsh.exe", "-NoExit", "-Command", powershellLine(launch.argv)];
    terminals.push({ address, state: "live", pid: 41 + i, created_ms: 99 + i, turn: 0,
      argv, foreground: { pid: 41 + i, argv } });
    await ui.idle();
  }
  function report(i, key, title) {
    const pane = panes[i], terminal = terminals[i];
    const agent = { address: terminal.address, space: "s", tab: pane.tab, pane: pane.pane, status: "done" };
    terminal.turn++;
    agents[i] = agent;
    for (const source of [pane, terminal, agent]) Object.assign(source, { program: { key }, title });
  }
  const rows = view => presets.map(({ key }) => view.sidebar.textAt(`chat-${key}`).join(""));
  assert.deepEqual(rows(ui), ["Chat 1", "Chat 2", "Chat 3"]);
  report(0, "copilot", "Orchard Planning - GitHub Copilot");
  await ui.settle();
  assert.deepEqual(rows(ui), ["Orchard Planning", "Chat 2", "Chat 3"]);
  report(1, "hermes", "");
  report(2, "copilot", "Apple Orchard Selection - GitHub Copilot");
  await ui.settle();
  assert.deepEqual(rows(ui), ["Orchard Planning", "Chat 2", "Apple Orchard Selection"]);
  report(2, "copilot", "Another topic - GitHub Copilot");
  assert.deepEqual(rows(open()), ["Orchard Planning", "Chat 2", "Apple Orchard Selection"]);
  terminals[2] = { ...terminals[2], pid: 99, foreground: null };
  await ui.settle();
  assert.deepEqual(rows(ui), ["Orchard Planning", "Chat 2", "Chat 3"]);
});

test("runtime title: Pstack requires the local loader alone and respects pending and supplied names", async () => {
  for (const options of [{ machine: "other" }, { suffix: "; & 'other.exe'" }]) {
    const f = await pstackChat(options);
    f.title("Unrelated title - GitHub Copilot"); await f.ui.settle();
    assert.ok(f.ui.text.includes("Chat 1"));
  }
  const pending = await pstackChat();
  pending.tab.named = true;
  pending.tab.name = "My orchard";
  pending.title("Late title - GitHub Copilot"); await pending.ui.settle();
  assert.ok(pending.open().text.includes("My orchard"));
  const named = await pstackChat({ title: "My garden" });
  named.title("Automatic title - GitHub Copilot"); await named.ui.settle();
  assert.ok(named.open().text.includes("My garden"));
});

test("runtime title: enrollment stops waiting when the chat never reports", async () => {
  const now = Date.now;
  try {
    let reported = false;
    const f = await titleFixture({ host: { agents: () => reported ? [f.agent] : [] } });
    Date.now = () => now() + 10 * 60 * 1000;
    await f.ui.settle();
    Date.now = now;
    reported = true;
    f.title("Too Late - GitHub Copilot"); await f.ui.settle();
    assert.ok(f.ui.text.includes("Chat 1"));
    assert.ok(![...f.store.keys()].some(k => k.startsWith("erik-conversations.chat-title.")));
  } finally { Date.now = now; }
});

async function titleFixture(options = {}) {
  const calls = [], store = options.store ?? new Map();
  const { machine = null, key = "copilot", run = ["copilot"], argv = run } = options;
  const space = { id: "s", machine, active: true, tabs: options.tabs ?? [] };
  const all = [space];
  const address = machine ? `${machine}/t` : "t";
  const pane = { pane: "p", tab: "new", terminal: address, title: "Copilot", program: { key } };
  const terminal = { address, state: "live", pid: 41, argv, title: "Copilot", program: { key } };
  const agent = { address, pane: "p", tab: "new", space: "s", title: "Copilot", program: { key } };
  const host = {
    launchProfiles: profileFixture([], key, run), chatTitles: true,
    machines: () => [{ name: machine, layout: "ready" }],
    knownAgents: async () => [{ key, installed: true, run }],
    panes: () => space.tabs.length ? [pane] : [],
    terminals: () => options.existingOrigin || space.tabs.length ? [terminal] : [],
    agents: () => space.tabs.length ? [agent] : [],
    ...options.host,
  };
  const open = props => mount(props, all, calls, store, host);
  const ui = open();
  ui.click("new-chat"); await ui.settle();
  if (options.title) ui.input(0, options.title);
  await ui.click("chat-submit"); await ui.idle(); await ui.settle();
  const tab = { id: "new", named: true, name: calls[0][1].name, index: 1, panes: 1 };
  space.tabs.push(tab);
  options.beforeBind?.({ pane, terminal, agent, tab, space });
  await ui.settle(); await ui.settle();
  if (!options.keepToken) { tab.named = !!options.title; tab.name = options.title ?? ""; }
  await ui.settle();
  return { ui, open, space, all, tab, pane, terminal, agent, calls, store, host,
    title(value) { pane.title = terminal.title = agent.title = value; } };
}

test("runtime title: shipped agents without title support keep the fallback for their own terminal labels", async () => {
  const fallback = ["claude", "codex", "pi", "pig", "opencode", "cursor", "amp", "grok", "dsh-tui",
    "goose", "antigravity", "kimi", "kiro", "hermes", "qoder", "crush", "gemini", "omp"];
  const shipped = Object.keys(titlePrograms).filter(key => titlePrograms[key].run?.length);
  assert.deepEqual(shipped.sort(), ["copilot", ...fallback].sort(), "declare title support for every shipped agent");
  for (const key of fallback) {
    const { run, name } = titlePrograms[key];
    const f = await titleFixture({ key, run, argv: ["pwsh.exe", "-NoExit", "-Command", powershellLine(run)] });
    assert.deepEqual(f.calls[0][1].argv, run, key);
    f.title(`${name} workspace`); await f.ui.settle();
    assert.deepEqual(f.ui.textAt("chat-new"), ["Chat 1"], key);
  }
  const shell = await titleFixture({ key: "shell", run: [], argv: ["pwsh.exe"], host: { agents: () => [] } });
  shell.title("PowerShell"); await shell.ui.settle();
  assert.deepEqual(shell.ui.textAt("chat-new"), ["Chat 1"]);
});

test("runtime title: Copilot recognizes Windows shell wrappers but not WSL or remote Unix", async () => {
  const { run } = titlePrograms.copilot;
  const line = powershellLine(["C:\\Program Files\\Copilot\\copilot.exe", "--model", "fictional"]);
  for (const [machine, argv, expected] of [
    [null, ["pwsh.exe", "-NoExit", "-Command", line], "Plan gardens"],
    ["win", ["powershell.exe", "-NoLogo", "-NoExit", "-Command", line], "Plan gardens"],
    [null, ["/bin/bash", "-lic", '"$@"; exec "$0" -li', "/bin/bash", ...run], "Chat 1"],
    ["box", ["sh", "-c", `exec "$SHELL" -lic '"$@"; exec "$0" -li' "$SHELL" "$@"`, "sh", ...run], "Chat 1"],
  ]) {
    const f = await titleFixture({ machine, run, argv });
    f.title("Plan gardens - GitHub Copilot"); await f.ui.settle();
    assert.ok(f.ui.text.includes(expected), argv[0]);
  }
});

test("runtime title: generic, host, correlation and inconsistent observations retain fallback", async () => {
  const f = await titleFixture();
  assert.ok(f.ui.text.includes("Chat 1"));
  for (const title of ["Copilot", "Copilot CLI", "GitHub Copilot", "Working...", "Idle", "t",
    "Chat pending fictional-marker", "Workspace fictional-abcdefgh",
    "/fictional/project", "C:\\fictional\\project", "bad\u0007title", "x".repeat(513), "",
    "me@build-box", "me@build-box:~/repo", "ssh build-box", "ssh://me@build-box",
    "build-box:/fictional/repo", "build-box.example.test", "192.0.2.10"]) {
    f.title(title); await f.ui.settle();
    assert.ok(f.ui.text.includes("Chat 1"), JSON.stringify(title));
  }
  f.terminal.title = "Not yet consistently published";
  f.agent.seq = 900;
  await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"), "agent status seq is not a title revision");
  f.title("Repair user@host parsing in SSH connections"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Repair user@host parsing in SSH connections"));
  assert.equal(f.calls.filter(([cmd]) => cmd === "tab.rename").length, 1, "only launcher cleanup");
});

test("runtime title: saved receipts restore conservatively without enrolling completed launches or overwriting unknown records", async () => {
  const f = await titleFixture();
  f.title("Saved fictional intent"); await f.ui.settle();
  assert.ok(f.open().text.includes("Saved fictional intent"));
  const key = [...f.store.keys()].find(k => k.startsWith("erik-conversations.chat-title."));
  const saved = structuredClone(f.store.get(key));
  for (const change of [{ schemaVersion: 2 }, { workspaceId: "another" }, { machine: "remote" },
    { tab: "another" }, { pid: 42 }, { terminal: "another" }, { pane: "another" },
    { title: ["not a string"] }, { initialTitle: null }, { manual: "no" }]) {
    f.store.set(key, { ...saved, ...change });
    const before = structuredClone([...f.store]);
    const restored = f.open(); await restored.settle();
    assert.ok(restored.text.includes("Chat 1"), JSON.stringify(change));
    assert.deepEqual([...f.store], before, "unknown or invalid receipts are never repaired");
  }
  f.store.delete(key);
  const completed = f.open();
  f.title("Completed launch is not an origin receipt"); await completed.settle();
  assert.ok(completed.text.includes("Chat 1"));
  assert.ok(!f.store.has(key), "completed launcher bookkeeping cannot reconstruct an origin");
  const pending = await titleFixture();
  pending.title("Changed while the module was closed");
  const restored = pending.open(); await restored.settle();
  assert.ok(pending.open().text.includes("Changed while the module was closed"), "the same process's title is picked up after a reload");
});

test("runtime title: only the unique originating process can arm adoption, and replacement sessions retire it", async () => {
  for (const kind of ["missing", "split", "mod", "wrong-space", "wrong-address", "unsupported", "missing-pid", "foreground", "malformed-argv"]) {
    let candidates = [];
    const f = await titleFixture({
      host: { panes: () => candidates },
      beforeBind({ pane, terminal, agent }) {
        candidates = kind === "missing" ? [] : kind === "split" ? [pane, { ...pane, pane: "other", terminal: "other" }] : [pane];
        if (kind === "mod") pane.terminal = null;
        if (kind === "wrong-space") agent.space = "another";
        if (kind === "wrong-address") agent.address = "another";
        if (kind === "unsupported") terminal.program = { key: "shell" };
        if (kind === "missing-pid") delete terminal.pid;
        if (kind === "foreground") terminal.foreground = { pid: 99, argv: ["pwsh.exe", "-NoExit", "-Command", "& 'vim'"] };
        if (kind === "malformed-argv") terminal.argv = [{}];
      },
    });
    f.title("A title from an unverified origin"); await f.ui.settle();
    assert.ok(f.ui.text.includes("Chat 1"), kind);
    assert.ok(![...f.store.keys()].some(k => k.startsWith("erik-conversations.chat-title.")), kind);
  }
  const f = await titleFixture();
  f.terminal.pid = 42;
  f.title("Replacement process title"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"));
  f.terminal.pid = 41;
  f.title("Old PID appearing again cannot regain eligibility"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"));
  assert.ok(f.open().text.includes("Chat 1"), "retirement survives reload");
});

test("runtime title: a title is only shown while its own process can be verified again", async () => {
  const f = await titleFixture();
  f.pane.tab = "unrelated";
  f.title("Title from an unverified interval"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"));
  f.pane.tab = "new"; await f.ui.settle();
  assert.ok(f.ui.text.includes("Title from an unverified interval"), "the same process is verified again");
});

test("runtime title: more titled chats do not require more full-list reads per redraw", async () => {
  async function redraw(count) {
    const f = await titleFixture();
    const key = id => `erik-conversations.chat-title.v1.${JSON.stringify([null, "s", id])}`;
    const receipt = f.store.get(key("new"));
    const panes = [], agents = [], terminals = [], expected = [];
    f.space.tabs = [];
    for (let i = 0; i < count; i++) {
      const tab = `chat${i}`, pane = `p${i}`, address = `t${i}`, pid = 100 + i;
      const title = `Review issue ${i}`;
      f.space.tabs.push({ ...f.tab, id: tab, index: i + 1 });
      f.store.set(key(tab), { ...receipt, tab, pane, terminal: address, pid });
      panes.push({ ...f.pane, tab, pane, terminal: address, title });
      agents.push({ ...f.agent, tab, pane, address, title });
      terminals.push({ ...f.terminal, address, pid, title });
      expected.push(title);
    }
    const reads = { spaces: 0, panes: 0, agents: 0, terminals: 0 };
    const ui = mount(null, f.all, f.calls, f.store, { ...f.host,
      spaces: () => { reads.spaces++; return f.all; },
      panes: () => { reads.panes++; return panes; },
      agents: () => { reads.agents++; return agents; },
      terminals: () => { reads.terminals++; return terminals; },
    });
    assert.deepEqual(ui.text.filter(t => t.startsWith("Review issue ")), expected);
    return reads;
  }
  const small = await redraw(2), large = await redraw(40);
  for (const list of Object.keys(small)) {
    assert.ok(large[list] <= small[list], `${list} reads grew from ${small[list]} to ${large[list]}`);
  }
});

test("runtime title: ambiguous reports leave one chat unchanged while another title updates", async () => {
  const f = await titleFixture();
  const tab = { ...f.tab, id: "other", index: 2 };
  f.space.tabs.push(tab);
  const key = id => `erik-conversations.chat-title.v1.${JSON.stringify([null, "s", id])}`;
  f.store.set(key("other"), { ...f.store.get(key("new")), tab: "other", terminal: "t2", pane: "p2", pid: 42 });
  const other = { ...f.agent, tab: "other", address: "t2", pane: "p2", title: "Second issue" };
  const agents = [f.agent, other, f.agent];
  const terminals = [f.terminal, { ...f.terminal, address: "t2", pid: 42, title: other.title }];
  f.title("First issue");
  const ui = mount(null, f.all, f.calls, f.store, { ...f.host, agents: () => agents, terminals: () => terminals,
    panes: () => [f.pane, { ...f.pane, tab: "other", pane: "p2", terminal: "t2", title: other.title }] });
  assert.ok(ui.text.includes("Chat 1") && ui.text.includes("Second issue"));
  agents.pop();
  terminals.push(f.terminal);
  await ui.settle();
  assert.ok(ui.text.includes("Chat 1"));
  terminals.pop();
  await ui.settle();
  assert.ok(ui.text.includes("First issue") && ui.text.includes("Second issue"));
});

test("runtime title: a replacement observed after a metadata or machine gap permanently retires the verified origin", async () => {
  for (const gap of ["source", "machine", "workspace"]) for (const cached of [false, true]) {
    let layout = "ready";
    const f = await titleFixture({ host: { machines: () => [{ name: null, layout }] } });
    if (cached) { f.title("Original cached intent"); await f.ui.settle(); }
    if (gap === "source") f.pane.tab = "unrelated";
    else if (gap === "machine") layout = "unavailable";
    else f.all.splice(0);
    await f.ui.settle();
    f.pane.tab = "new"; layout = "ready";
    if (gap === "workspace") f.all.push(f.space);
    f.terminal.pid = 42; f.title("Replacement intent"); await f.ui.settle();
    f.terminal.pid = 41; f.title("Original PID returns"); await f.ui.settle();
    f.title("A later intent must not revive the origin"); await f.ui.settle();
    assert.ok(f.ui.text.includes("Chat 1"), `${gap}, cached=${cached}`);
    assert.ok(f.open().text.includes("Chat 1"), "retirement survives reload");
    assert.equal(f.calls.filter(([cmd]) => cmd === "tab.rename").length, 1, "only launcher cleanup");
  }
});

test("runtime title: a terminal already present before dispatch is not a new chat's originating session", async () => {
  const f = await titleFixture({ existingOrigin: true });
  f.title("Preexisting terminal's next intent"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"));
  assert.ok(![...f.store.keys()].some(k => k.startsWith("erik-conversations.chat-title.")));
});

test("runtime title: native manual ownership wins even at the cached text and is never reclaimed", async () => {
  const f = await titleFixture();
  f.title("Fictional intent"); await f.ui.settle();
  f.tab.named = true; f.tab.name = "Fictional intent";
  f.title("Queued new intent"); await f.ui.settle();
  assert.ok(f.ui.text.includes("Fictional intent"));
  f.tab.named = false; f.tab.name = "";
  await f.ui.settle();
  assert.ok(f.ui.text.includes("Chat 1"), "clearing a manual name must not restore automatic ownership");
  assert.ok(!f.open().text.includes("Fictional intent"));
  const named = await titleFixture({ title: "Copilot" });
  named.title("Unrequested automatic title"); await named.ui.settle();
  assert.ok(named.ui.text.includes("Copilot"));
  assert.ok(!named.ui.text.includes("Unrequested automatic title"));
  assert.equal(named.calls.filter(([cmd]) => cmd === "tab.rename").length, 1);
});

test("runtime title: enrollment does not depend on profile remembrance and a later launch retains earlier caches", async () => {
  const adapter = profileFixture([], "copilot", ["copilot"]);
  adapter.recordSuccessfulProfileLaunch = async () => { throw new Error("fictional remember failure"); };
  const f = await titleFixture({ host: { launchProfiles: adapter } });
  assert.ok([...f.store.values()].some(value => value.status === "remember-failed"));
  f.title("Earlier chat's stable intent"); await f.ui.settle();
  f.ui.click("new-chat"); await f.ui.settle();
  await f.ui.click("chat-submit"); await f.ui.settle();
  const token = f.calls.filter(([cmd]) => cmd === "tab.new").at(-1)[1].name;
  f.space.tabs.push({ id: "second", named: true, name: token, index: 2, panes: 1 });
  await f.ui.settle(); await f.ui.settle();
  const restored = f.open();
  assert.ok(restored.text.includes("Earlier chat's stable intent"));
  assert.equal(f.calls.filter(([cmd]) => cmd === "tab.new").length, 2);
  assert.equal(f.calls.filter(([cmd]) => cmd === "tab.rename").length, 2, "only two launcher token cleanups");
});

test("runtime title: rows and folded summaries share native manual precedence and cached display", async () => {
  const f = await titleFixture();
  f.title("Fictional grouped intent"); await f.ui.settle();
  f.ui.click("new-group");
  f.open(f.calls.pop().props).submit("Fictional group");
  f.open().right("chat-new");
  f.open(f.calls.pop().props).click("chat-action-edit");
  f.open(f.calls.pop().props).click("target-0");
  f.open().click("fold-0");
  assert.ok(f.open().text.includes("Fictional grouped intent"));
  f.tab.named = true; f.tab.name = "My grouped manual name";
  assert.ok(f.open().text.includes("My grouped manual name"));
  assert.ok(!f.open().text.includes("Fictional grouped intent"));
});

test("runtime title: production remains dormant without explicit title and profile composition", async () => {
  const disabled = await titleFixture({ host: { chatTitles: false } });
  disabled.title("Disabled title"); await disabled.ui.settle();
  assert.ok(disabled.ui.text.includes("Chat 1"));
  assert.ok(![...disabled.store.keys()].some(k => k.startsWith("erik-conversations.chat-title.")));
  const f = await titleFixture();
  f.title("Cached but inactive"); await f.ui.settle();
  f.host.launchProfiles = null;
  const before = structuredClone([...f.store]);
  const production = f.open();
  assert.ok(production.text.includes("Chat 1"));
  assert.deepEqual([...f.store], before);
  production.click("new-chat"); await production.settle();
  assert.ok(production.has("shell"), "the actual legacy launcher remains functional");
});

for (const name of ["erik-conversations", "erik-workspaces"]) test(`${name} positions New chat beside the rail and chat list`, async () => {
  const before = globalThis.window;
  globalThis.window = { viewport_size: () => ({ width: 1600, height: 900 }) };
  try {
    const layout = JSON.parse(read(`layouts/${name}.json`));
    const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], new Map(), {
      launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
      layout: () => layout, settings: () => ({ zoom: 1 }),
    });
    ui.click("new-chat"); await ui.settle();
    const { kind, frame, width, at } = ui.newChat.options;
    assert.deepEqual({ kind, frame, width }, { kind: "window", frame: "none", width: 460 });
    assert.deepEqual(at, { x: 796, y: 270 });
  } finally { globalThis.window = before; }
});

test("Advanced settings sits beside New chat but never covers the chat list", async () => {
  const before = globalThis.window;
  const place = async (listWidth, viewport) => {
    globalThis.window = { viewport_size: () => viewport };
    const layout = { type: "row", children: [
      { type: "block", size: { px: listWidth }, content: { mod: "erik-conversations" } },
      { type: "block", content: { builtin: "terminal" } }] };
    const calls = [];
    const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
      launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
      settingsBinding: { describe: async () => ({ agent: { value: "copilot", label: "Copilot" } }) },
      layout: () => layout, settings: () => ({ zoom: 1 }),
    });
    ui.click("new-chat"); await ui.idle();
    ui.click("chat-advanced-settings"); await ui.idle();
    return calls.at(-1).at;
  };
  try {
    // Room on the right: beside the box (756 + 460 + 12), centred on its usual 600 px height.
    assert.deepEqual(await place(300, { width: 1900, height: 900 }), { x: 1228, y: 150 });
    // No room either side: over the New chat box at the right edge, clear of the 600 px list.
    assert.deepEqual(await place(600, { width: 1280, height: 820 }), { x: 868, y: 110 });
  } finally { globalThis.window = before; }
});

test("New chat without a known layout opens centred, and the button toggles it closed", async () => {
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], [], new Map(), {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  assert.equal(ui.newChat.options.at, undefined);
  ui.sidebar.click("new-chat"); await ui.settle();
  assert.equal(ui.newChat, null);
});

test("Esc closes the New chat box without starting anything", async () => {
  const calls = [];
  const ui = mount(null, [{ id: "s", active: true, machine: null, tabs: [] }], calls, new Map(), {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
  });
  ui.click("new-chat"); await ui.settle();
  ui.key("chat-setup", "escape"); await ui.settle();
  assert.equal(ui.newChat, null);
  assert.ok(!calls.some(call => Array.isArray(call) && call[0] === "tab.new"));
});

test("the new-chat command opens the box for the active project, once", async () => {
  const queue = ["new-chat"];
  const ui = mount(null, [{ id: "a", name: "Alpha", active: false, machine: null, tabs: [] },
    { id: "b", name: "Beta", active: true, machine: null, tabs: [] }], [], new Map(), {
    launchProfiles: profileFixture(), knownAgents: async () => [{ key: "copilot", installed: true }],
    nextCommand: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(() => {}),
  });
  await ui.settle(); await ui.settle();
  assert.ok(ui.newChat);
  assert.ok(ui.text.includes("Beta"));
});


test("every conversations module imports the UI builders it uses", () => {
  // The mount harness provides these globally, so a missing import only fails in the app.
  const dir = new URL("../defaults/mods/erik-conversations/", import.meta.url);
  for (const file of readdirSync(dir).filter(name => name.endsWith(".js"))) {
    const source = readFileSync(new URL(file, dir), "utf8");
    const imported = new Set([...source.matchAll(/^import \{([^}]*)\} from/gm)]
      .flatMap(m => m[1].split(",").map(name => name.trim())));
    const body = source.replace(/^import .*$/gm, "");
    for (const name of ["div", "svg", "h_flex", "v_flex"]) {
      if (new RegExp(`(?<![\\w.])${name}\\(`).test(body)) assert.ok(imported.has(name), `${file} uses ${name} without importing it`);
    }
  }
});

function mount(props, spaces, calls, store = new Map(), overrides = {}, mod = "erik-conversations", transform = source => source) {
  const events = new Map();
  const handles = new Map();
  const overlayViews = overrides.overlayViews ?? new Map();
  const runtimeHost = overrides.runtimeHost ?? {};
  const nativeNodes = new WeakMap(), nodesById = new Map();
  const text = [], tips = [], labels = [], inputs = [], clickTargets = [], backgrounds = new Map();
  let view, stopped = 0, dirty = false, snapshot, renderCount = 0;
  function element() {
    let id, checked = false;
    const node = { children: [], height: null, clips: false, focusHeight: undefined, handle: null, parented: false };
    // Like the runtime: an element given to a parent is consumed and can't be changed again.
    const adopt = child => {
      const owned = child && nativeNodes.get(child);
      if (!owned) return;
      if (owned.parented) throw new Error("element was already added to a parent; elements are single-use values");
      owned.parented = true;
    };
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (node.parented) throw new Error("element was already added to a parent; elements are single-use values");
      if (key === "child") adopt(args[0]);
      if (key === "children") args[0].forEach(adopt);
      if (key === "id") { id = args[0]; nodesById.set(id, el); }
      if (key === "bg" && id) backgrounds.set(id, args[0]);
      if (key === "on_click") { clickTargets.push(id); events.set(id, args[0]); }
      if (key === "checked") checked = args[0];
      if (key === "on_change") events.set(id, (_event, cx) => args[0](!checked, cx));
      if (key === "on_mouse_down" && args[0] === "right") events.set(`right:${id}`, args[1]);
      if (key === "on_mouse_down" && args[0] === "left") events.set(`down:${id}`, args[1]);
      if (key === "on_mouse_move") events.set(`move:${id}`, args[0]);
      if (key === "on_mouse_down_out") events.set(`out:${id}`, args[0]);
      if (key === "on_window_mouse_up") events.set(`winup:${id}`, args[1]);
      if (key === "on_key_down") events.set(`key:${id}`, args[0]);
      if (key === "track_focus") { handles.set(id, args[0]); node.handle = args[0]; }
      if (key === "h") node.height = args[0];
      if (key === "h_auto") node.height = null;
      if (key === "overflow_hidden") node.clips = true;
      if (key === "focus") {
        const style = new Proxy({}, { get: (_, method) => (...values) => {
          if (method === "h") node.focusHeight = values[0];
          if (method === "h_auto") node.focusHeight = null;
          return style;
        } });
        args[0](style);
      }
      if (key === "tooltip") tips.push(args[0]);
      if (key === "accessibility_label") labels.push(args[0]);
      if (key === "child" && typeof args[0] === "string") text.push(args[0]);
      if (key === "child") node.children.push(args[0]);
      if (key === "children") node.children.push(...args[0]);
      if (key === "when" && args[0]) args[1](el);
      return el;
    } });
    nativeNodes.set(el, node);
    return el;
  }
  // Evaluate the retained snapshot's supported height/focus clipping, not a
  // script re-render. Native visual/layout proof remains a separate gate.
  function materialized(value) {
    if (typeof value === "string") return { text: [value], height: 16 };
    const node = value && nativeNodes.get(value);
    if (!node) return { text: [], height: 0 };
    const height = node.handle?.is_focused() && node.focusHeight !== undefined ? node.focusHeight : node.height;
    const limit = node.clips && typeof height === "number" ? height : Infinity;
    const visible = [];
    let used = 0;
    for (const child of node.children) {
      const content = materialized(child);
      if (used + content.height <= limit) visible.push(...content.text);
      used += content.height;
    }
    return { text: visible, height: typeof height === "number" ? height : used };
  }
  let submit, newChat = null;
  const host = {
    ChatProfileDraft, describeLegacyChatProfile, createChatProfileBinding,
    initializeNativeChatLauncher() {},
    // The New chat window mounts itself; the api then talks to it until it closes.
    openOverlay: options => {
      if (!options?.props?.newChat) return calls.push(options);
      newChat = mount({ ...options.props, overlay: `new-chat-${calls.length}-${overlayViews.size}` }, spaces, calls, store,
        { ...overrides, moduleExports, overlayViews, runtimeHost }, mod);
      newChat.options = options;
      return null;
    },
    closeOverlay(id) { (overlayViews.get(id) ?? view)?.close?.(); },
    Input: { new: (...args) => runtimeHost.element(...args) }, InputState: { new: ({ value = "" } = {}) => {
      const input = {
        focus() {}, release() {}, value: () => value, set_value: v => { value = v; },
        on(key, fn) { if (key === "submit") submit = fn; },
      };
      inputs.push(input);
      return input;
    } },
    Checkbox: { new: id => runtimeHost.element().id(id) },
    View: class {}, div: (...args) => runtimeHost.element(...args), svg: (...args) => runtimeHost.element(...args),
    v_flex: (...args) => runtimeHost.element(...args), h_flex: (...args) => runtimeHost.element(...args),
    props: () => props, spaces: () => spaces, panes: () => [], focused: () => null,
    terminals: () => [], agents: () => [], knownAgents: async () => [],
    machines: () => [{ name: null, layout: "ready" }], theme: () => ({}),
    window: () => ({ platform: "linux" }), settings: () => ({}), home: () => "/home/test",
    exec: async () => ({ code: 0 }), pickFolder: async () => null,
    layout: () => null, notify: () => {}, nextCommand: () => new Promise(() => {}),
    shared: key => store.get(key), setShared: (key, value) => store.set(key, structuredClone(value)),
    run: (...args) => { calls.push(args); return null; },
    ...overrides,
  };
  const moduleExports = overrides.moduleExports ?? {};
  if (!overrides.moduleExports && (mod === "erik-conversations" || mod === "erik-workspaces")) {
    const modules = mod === "erik-workspaces" ? ["workspace-actions.js"] :
      ["ui.js", "shared-state.js", "chat-drag.js", "workspace-terminal.js", "profile-helpers.js", "workspace-actions.js", "chat-settings.js", "chat-launcher.js", "chat-titles.js",
      "copilot-chats.js", "unread.js", "tree-controls.js", "tree-panel.js", "chat-mcp.js", "chat-menu.js",
      ...(overrides.nativeProfiles ? ["native-chat-launch.js"] : [])];
    for (const file of modules) {
      const module = read(`mods/${mod}/${file}`);
      const names = [...module.matchAll(/^export (?:async )?(?:const|function|class) (\w+)/gm)].map(m => m[1]);
      const src = module.replace(/^import .*;$/gm, "").replace(/^export /gm, "") + `\nreturn { ${names.join(", ")} };`;
      const exports = new Function(...Object.keys(host), src)(...Object.values(host));
      Object.assign(host, exports);
      Object.assign(moduleExports, exports);
    }
    if (overrides.launchProfiles) host.configureChatLauncher(overrides.launchProfiles, {
      openAdvancedSettings: overrides.openAdvancedSettings,
      settingsBinding: overrides.settingsBinding,
      nativeDispatch: overrides.nativeDispatch,
    });
    if (overrides.chatTitles) host.configureChatTitles(true);
    if (overrides.workspaceTerminals) host.configureWorkspaceTerminals(true);
  }
  Object.assign(host, moduleExports);
  const src = transform(read(`mods/${mod}/main.js`)).replace(/^import .*;$/gm, "").replace("export default class", "return class");
  const Mod = new Function(...Object.keys(host), src)(...Object.values(host));
  view = new Mod();
  if (props?.overlay) overlayViews.set(props.overlay, view);
  const taskErrors = [], timers = [], pending = new Set();
  let focusedHandle;
  const cx = { notify() { dirty = true; }, stop_propagation() { stopped++; }, focus_handle: () => {
    const handle = { focus() { focusedHandle = handle; }, is_focused: () => focusedHandle === handle };
    return handle;
  },
    timer: { every() {}, after(ms, fn) { timers.push(fn); } }, spawn(fn) {
    // Like the runtime: a task handle, not a promise.
    let done = false;
    const task = Promise.resolve(fn(cx)).catch(error => { taskErrors.push(error); })
      .finally(() => { done = true; pending.delete(task); });
    pending.add(task);
    return { cancel() {}, is_done: () => done };
  } };
  function withContext(body) {
    let active = true;
    const frame = new Proxy(cx, { get(target, key) {
      if (typeof target[key] !== "function") return target[key];
      return (...args) => {
        assert.ok(active, `stale event/render context: ${key}`);
        return target[key](...args);
      };
    } });
    try { return body(frame); }
    finally { active = false; }
  }
  runtimeHost.element = element;
  view.init?.(props, cx);
  snapshot = withContext(cx => view.render(cx)); ++renderCount;
  dirty = false;
  async function flush(force = false) {
    // Drain runnable work, not tasks waiting for a future user event.
    await new Promise(resolve => setImmediate(resolve));
    if (taskErrors.length) throw taskErrors.shift();
    for (const fn of timers.splice(0)) fn(cx);
    if (!force && !dirty) return;
    dirty = false;
    tips.length = 0;
    labels.length = 0;
    clickTargets.length = 0;
    text.length = 0;
    events.clear();
    nodesById.clear();
    backgrounds.clear();
    runtimeHost.element = element;
    snapshot = withContext(cx => view.render(cx)); ++renderCount;
  }
  const own = { text, tips, labels, clickTargets, get visibleText() { return materialized(snapshot).text; }, get renderCount() { return renderCount; },
  textAt: id => materialized(nodesById.get(id)).text,
  height: id => materialized(nodesById.get(id)).height,
  get inputCount() { return inputs.length; }, get view() { return view; }, get stopped() { return stopped; }, has: id => events.has(id),
  bg: id => backgrounds.get(id),
  configureLaunchProfiles: adapter => host.configureChatLauncher(adapter),
  configureChatTitles: value => host.configureChatTitles(value),
  settle: () => flush(true), flush: () => flush(),
  // Lets spawned tasks run until none can progress; tasks awaiting user input stay pending.
  async idle() {
    for (let round = 0; round < 50 && pending.size; round++) await new Promise(resolve => setImmediate(resolve));
    return flush(true);
  },
  openOverlay() {
    const options = calls.at(-1);
    return mount({ ...options.props, overlay: `overlay-${calls.length}` }, spaces, calls, store,
      { ...overrides, moduleExports, overlayViews, runtimeHost }, mod);
  }, input(index, value) { inputs[index].set_value(value); },
  key(id, key) { return this.click(`key:${id}`, { key }); },
  cancel() { view.close?.(); },
  inputValue(index) { return inputs[index].value(); },
  focus(id) { assert.ok(handles.has(id), `missing focus target ${id}`); handles.get(id).focus(); },
  submit(name) { inputs[0].set_value(name); withContext(cx => submit({}, cx)); },
  right(id, event) { return this.click(`right:${id}`, event); },
  // Press `from`, move over `path` (innermost first, as GPUI bubbles) at height fraction `y`, release anywhere.
  drag(from, path, y = 0.5) {
    assert.ok(events.has(`down:${from}`), `missing drag source ${from}`);
    withContext(cx => events.get(`down:${from}`)({ button: "left" }, cx));
    const event = { pressed_button: "left", local_position: { x: 4, y: y * 64 }, bounds: { x: 0, y: 0, width: 300, height: 64 } };
    for (const id of path) {
      assert.ok(events.has(`move:${id}`), `missing drop target ${id}`);
      withContext(cx => events.get(`move:${id}`)(event, cx));
    }
    for (const [key, fn] of [...events]) if (key.startsWith("winup:")) withContext(cx => fn({ button: "left" }, cx));
  },
  click: (id, event = {}) => {
    assert.ok(events.has(id), `missing ${id}`);
    return withContext(cx => events.get(id)(event, cx));
  }, get closed() { return view.closed === true; } };
  const box = () => newChat && !newChat.closed ? newChat : null;
  const pick = (key, target) => {
    const open = box();
    if (!open) return own;
    if (["click", "has"].includes(key)) return open.has(target) || !own.has(target) ? open : own;
    if (key === "right") return open.has(`right:${target}`) ? open : own;
    if (key === "key") return open.has(`key:${target}`) ? open : own;
    if (["input", "inputValue"].includes(key)) return target < open.inputCount ? open : own;
    return open;
  };
  const routed = ["click", "has", "input", "inputValue", "key", "focus", "submit", "right"];
  const api = Object.create(null);
  for (const key of Object.keys(Object.getOwnPropertyDescriptors(own))) {
    const descriptor = Object.getOwnPropertyDescriptor(own, key);
    if (descriptor.get) Object.defineProperty(api, key, { enumerable: true,
      // Shared module code makes inputs in the first mount, so inputCount falls back to it.
      get: () => key === "inputCount" ? (box()?.inputCount || own.inputCount)
        : ["text", "tips", "visibleText"].includes(key) && box() ? box()[key] : own[key] });
    else api[key] = routed.includes(key) ? (...args) => pick(key, args[0])[key](...args) : own[key];
  }
  for (const key of ["text", "tips", "labels"]) Object.defineProperty(api, key, { enumerable: true, get: () => box()?.[key] ?? own[key] });
  for (const key of ["settle", "flush", "idle"]) api[key] = async () => { await own[key](); if (newChat) await newChat[key](); await own[key](); };
  Object.defineProperty(api, "newChat", { get: box });
  Object.defineProperty(api, "sidebar", { get: () => own });
  return api;
}
