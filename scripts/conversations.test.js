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

function mount(props, spaces, calls, store = new Map()) {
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
  const host = {
    View: class {}, div: element, v_flex: element, h_flex: element,
    props: () => props, spaces: () => spaces, panes: () => [],
    machines: () => [{ name: null, layout: "ready" }], theme: () => ({}),
    shared: key => store.get(key), setShared: (key, value) => store.set(key, structuredClone(value)),
    run: (...args) => calls.push(args),
  };
  const src = read("mods/erik-conversations/main.js").replace(/^import .*;$/gm, "").replace("export default class", "return class");
  const Mod = new Function(...Object.keys(host), src)(...Object.values(host));
  const view = new Mod();
  const cx = { notify() {}, spawn: fn => fn(cx) };
  view.init?.(props, cx);
  view.render(cx);
  return { text, click: id => {
    assert.ok(events.has(id), `missing ${id}`);
    return events.get(id)({}, cx);
  } };
}
