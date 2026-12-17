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
  open().click("move-x");
  open(calls.pop().props).click("target-0");
  open().click("rename-0");
  open(calls.pop().props).submit("Build");
  open().click("fold-0");
  space.tabs[0].name = "New title";
  const restored = open();
  assert.ok(restored.text.includes("Build") && restored.text.includes("Beta"));
  assert.ok(!restored.text.includes("New title"));
  restored.click("fold-0");
  open().click("move-x");
  open(calls.pop().props).click("standalone");
  open().click("fold-0");
  assert.ok(open().text.includes("New title"));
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
  await ui.click("copilot");
  await ui.click("hermes");
  assert.deepEqual(calls, [["tab.new", { space: space.id, argv: ["my-copilot"] }], "Hermes not found on remote"]);
});

function mount(props, spaces, calls, store = new Map(), overrides = {}) {
  const events = new Map();
  const text = [];
  function element() {
    let id;
    const el = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "id") id = args[0];
      if (key === "on_click") events.set(id, args[0]);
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
    View: class {}, div: element, v_flex: element, h_flex: element,
    props: () => props, spaces: () => spaces, panes: () => [],
    machines: () => [{ name: null, layout: "ready" }], theme: () => ({}),
    shared: key => store.get(key), setShared: (key, value) => store.set(key, structuredClone(value)),
    run: (...args) => calls.push(args),
    ...overrides,
  };
  const src = read("mods/erik-conversations/main.js").replace(/^import .*;$/gm, "").replace("export default class", "return class");
  const Mod = new Function(...Object.keys(host), src)(...Object.values(host));
  const view = new Mod();
  const cx = { notify() {}, spawn: fn => fn(cx) };
  view.init?.(props, cx);
  view.render(cx);
  return { text, submit(name) { value = name; submit(); }, click: id => {
    assert.ok(events.has(id), `missing ${id}`);
    return events.get(id)({}, cx);
  } };
}
