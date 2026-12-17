import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../defaults/" + path, import.meta.url), "utf8");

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

test("a renamed, collapsed group survives reload without changing terminal identities", () => {
  const calls = [], store = new Map();
  const space = { id: "a", active: true, tabs: [{ id: "x", named: true, name: "Alpha" }, { id: "y", named: true, name: "Beta" }] };
  const open = props => mount(props, [space], calls, store);
  open().click("new-group");
  open(calls.pop().props).submit("Work");
  open().right("chat-x");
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
  const edit = mount(calls.pop().props, [space], calls, store, host);
  assert.ok(!edit.has("standalone"));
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

test("live descendants start folded and right-click toggles them without launching a session", async () => {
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
  await ui.settle();
  assert.ok(ui.text.includes("Research") && ui.text.includes("Review"));
  assert.ok(!ui.text.includes("Finished") && !ui.text.includes("Elsewhere"));
  ui.click("helper-child");
  ui.right("chat-chat");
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
  ui.right("chat-t");
  await ui.settle();
  ui.click("helper-child");
  assert.ok(!rail().tips.includes("Done: 1"));
  child.turn++;
  assert.ok(rail().tips.includes("Done: 1"));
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

function mount(props, spaces, calls, store = new Map(), overrides = {}, mod = "erik-conversations") {
  const events = new Map();
  const text = [], tips = [];
  function element() {
    let id;
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "id") id = args[0];
      if (key === "on_click") events.set(id, args[0]);
      if (key === "on_mouse_down" && args[0] === "right") events.set(`right:${id}`, args[1]);
      if (key === "tooltip") tips.push(args[0]);
      if (key === "child" && typeof args[0] === "string") text.push(args[0]);
      if (key === "when" && args[0]) args[1](el);
      return el;
    } });
    return el;
  }
  let submit, value;
  const host = {
    openOverlay: options => calls.push(options), closeOverlay() {},
    Input: { new: element }, InputState: { new: () => ({
      focus() {}, value: () => value, on(key, fn) { if (key === "submit") submit = fn; },
    }) },
    View: class {}, div: element, svg: element, v_flex: element, h_flex: element,
    props: () => props, spaces: () => spaces, panes: () => [],
    terminals: () => [], agents: () => [],
    machines: () => [{ name: null, layout: "ready" }], theme: () => ({}),
    shared: key => store.get(key), setShared: (key, value) => store.set(key, structuredClone(value)),
    run: (...args) => calls.push(args),
    ...overrides,
  };
  const src = read(`mods/${mod}/main.js`).replace(/^import .*;$/gm, "").replace("export default class", "return class");
  const Mod = new Function(...Object.keys(host), src)(...Object.values(host));
  const view = new Mod();
  const tasks = [], timers = [];
  const cx = { notify() {}, timer: { every() {}, after(ms, fn) { timers.push(fn); } }, spawn(fn) {
    const task = fn(cx);
    tasks.push(task);
    return task;
  } };
  view.init?.(props, cx);
  view.render(cx);
  return { text, tips, has: id => events.has(id), async settle() {
    tips.length = 0;
    await Promise.all(tasks.splice(0));
    for (const fn of timers.splice(0)) fn(cx);
    text.length = 0;
    events.clear();
    view.render(cx);
  }, submit(name) { value = name; submit(); }, right(id) { return this.click(`right:${id}`); }, click: id => {
    assert.ok(events.has(id), `missing ${id}`);
    return events.get(id)({}, cx);
  } };
}
