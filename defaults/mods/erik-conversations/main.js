import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { props, spaces, panes, machines, agents, terminals, theme, run, pickFolder, notify, shared, setShared, openOverlay, closeOverlay, knownAgents } from "herdr";

const colors = () => /** @type {Record<string, `#${string}`>} */ (theme());
const priority = states => ["blocked", "error", "done", "working", "idle"].find(s => states.includes(s));

// TabInfo folds errors into blocked. Resolve the raw reports by address,
// retaining the app's seen/unseen semantics for completed turns.
function reports() {
  const live = new Map(terminals().filter(t => t.state === "live" || t.state === "running").map(t => [t.address, t]));
  const children = new Map(), helpers = new Map();
  for (const terminal of live.values()) {
    if (!terminal.parent) continue;
    if (!children.has(terminal.parent)) children.set(terminal.parent, []);
    children.get(terminal.parent).push(terminal);
  }
  const statuses = new Map();
  function add(tab, address) {
    const terminal = live.get(address);
    if (!statuses.has(tab)) statuses.set(tab, new Set());
    if (terminal) statuses.get(tab).add(terminal.status);
  }
  const reported = new Map();
  for (const { tab, address, status } of agents()) {
    add(tab, address);
    reported.set(address, status);
  }
  const all = panes(), byTab = new Map();
  const listed = new Set(all.map(p => p.terminal));
  const seen = new Set();
  function descend(tab, parent, depth) {
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child.address)) continue;
      seen.add(child.address);
      const hasPane = listed.has(child.address);
      const status = child.status === "error" ? "error" : reported.get(child.address) ?? child.status;
      if (!helpers.has(tab)) helpers.set(tab, []);
      helpers.get(tab).push({ child, depth, status, hasPane });
      if (!hasPane) {
        add(tab, child.address);
        descend(tab, child.address, depth + 1);
      }
    }
  }
  for (const pane of all) {
    byTab.set(pane.tab, pane);
    if (pane.terminal) {
      add(pane.tab, pane.terminal);
      descend(pane.tab, pane.terminal, 1);
    }
  }
  return {
    byTab, helpers,
    state(tab) {
      const words = statuses.get(tab.id);
      if (!words) return tab.status;
      if (words.has("blocked")) return "blocked";
      if (words.has("error")) return "error";
      if (tab.status === "blocked" || !["working", "idle", "done"].some(word => words.has(word))) return null;
      const nested = (helpers.get(tab.id) ?? []).filter(h => !h.hasPane).map(h => h.status);
      return priority([tab.status, ...nested]);
    },
  };
}

const labels = { blocked: "Awaiting input", error: "Error", working: "Working", done: "Done",
  unknown: "Unknown", offline: "Offline", loading: "Connecting" };

function displayState(state, connection) {
  if (connection !== "ready") return connection === "loading" ? "loading" : "offline";
  return state ?? "unknown";
}

function signal(state, count = null) {
  const t = colors();
  const color = { blocked: t.blocked, error: t.ansi1, working: t.working, done: t.done }[state] ?? t.muted;
  const item = h_flex().flex_none().items_center().gap(4).text_size(12).text_color(color);
  if (state === "idle") return item;
  const label = labels[state] ?? "Unknown";
  item.tooltip(count ? `${label}: ${count}` : label);
  if (state === "working") {
    const grid = v_flex().gap(1);
    for (let i = 0; i < 3; i++) {
      const row = h_flex().gap(1);
      for (let j = 0; j < 3; j++) {
        row.child(div().size(count ? 3 : 5).rounded(1).bg(color)
          .loop("opacity", { from: 0.16, to: 1, period: 650 + ((i * 3 + j) * 7 % 9) * 125 }));
      }
      grid.child(row);
    }
    item.child(grid);
  } else if (state === "blocked") {
    item.child(div().size(count ? 13 : 17).rounded_full().border_1().border_color(color)
      .flex().items_center().justify_center().child(div().size(count ? 6 : 8).rounded_full().bg(color))
      .loop("opacity", { from: 0.45, to: 1, period: 1800 }));
  } else if (state === "done" || state === "error") {
    item.child(state === "done" ? "\u2713" : "\u00d7");
  } else return item.child(label);
  return count ? item.child(String(count)) : item;
}

function attention(tabs, connection, report) {
  if (connection !== "ready") return signal(displayState(null, connection));
  const states = tabs.map(report.state);
  const row = h_flex().items_center().gap(9);
  for (const state of ["blocked", "error", "working", "done"]) {
    const count = states.filter(s => s === state).length;
    if (count) row.child(signal(state, count));
  }
  if (states.some(s => s == null)) row.child(signal("unknown"));
  return row;
}

function tile(id, title, status, active, action) {
  const t = colors();
  return v_flex().id(id).h(62).flex_none().min_w(0).px(12).gap(5).justify_center().rounded(9)
    .border_1().border_color(active ? t.accent : t.border).bg(active ? t.selected : t.background)
    .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(title).on_click(action)
    .child(div().text_size(14).font_semibold().truncate().child(title)).child(status);
}

function button(id, label, action, active = false) {
  const t = colors();
  return h_flex().id(id).h(28).flex_none().px(7).gap(5).items_center().rounded(6)
    .text_color(active ? t.foreground : t.muted).cursor_pointer()
    .when(active, el => el.bg(t.selected).font_semibold())
    .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(label);
}

function newSpace(_event, cx) {
  cx.spawn(async () => {
    try {
      const folder = await pickFolder({ prompt: "Open workspace" });
      if (folder) run("space.new", { folder, machine: "" });
    } catch { notify({ title: "Could not open folder picker", level: "error" }); }
  });
}

const groupKey = space => `erik-conversations.v1.${space.id}`;
const presets = new Map([["copilot", { role: "Bob", name: "Copilot" }], ["hermes", { role: "Clanker", name: "Hermes" }]]);

function launch(space, key, cx) {
  return cx.spawn(async () => {
    const machine = space.machine ?? "this computer";
    try {
      const available = await knownAgents({ on: space.machine });
      const preset = available.find(a => a.key === key);
      if (!preset?.installed) {
        notify({ title: `${presets.get(key).name} not found on ${machine}`, level: "warning" });
        return;
      }
      if (spaces().some(s => s.id === space.id && s.machine === space.machine)) {
        run("tab.new", { space: space.id, argv: preset.run });
      }
    } catch { notify({ title: `Cannot check agents on ${machine}`, level: "error" }); }
  });
}

function groupsFor(space) {
  const data = shared(groupKey(space));
  const available = new Set(space.tabs.map(tab => tab.id)), ids = new Set();
  const groups = [];
  for (const g of Array.isArray(data) ? data : []) {
    if (!Number.isSafeInteger(g?.id) || g.id < 0 || ids.has(g.id) ||
        typeof g.name !== "string" || !g.name.trim() || !Array.isArray(g.members)) continue;
    ids.add(g.id);
    groups.push({ id: g.id, name: g.name, folded: g.folded === true,
      members: g.members.filter(id => available.delete(id)) });
  }
  return groups;
}

function dialog(space, options) {
  openOverlay({ mod: "erik-conversations", kind: "dialog", width: 320, height: options.tab ? 300 : 146,
    props: { space: space.id, ...options } });
}

function chat(space, tab, report, connection) {
  const pane = report.byTab.get(tab.id);
  const program = presets.get(pane?.program?.key)?.role ?? pane?.program?.name ?? pane?.mod ?? "Terminal";
  const title = tab.named ? tab.name : `${tab.index}  ${tab.panes > 1 ? `${tab.panes} panes` : program}`;
  const row = h_flex().items_center().flex_none()
    .child(tile(`chat-${tab.id}`, title, signal(displayState(report.state(tab), connection)), tab.active,
      () => run("tab.select", { id: tab.id })).flex_1()
      .on_mouse_down("right", () => run("tab.rename", { id: tab.id })))
    .child(button(`move-${tab.id}`, "...", () => dialog(space, { tab: tab.id })).tooltip("Move to group"));
  const helpers = report.helpers.get(tab.id);
  if (!helpers?.length) return row;
  return v_flex().flex_none().gap(3).child(row)
    .children(helpers.map(({ child, depth, status, hasPane }) => {
      const name = child.name || child.template || child.program?.name || child.address;
      return button(`helper-${child.address}`, div().flex_1().min_w(0).truncate().child(name),
        () => run(hasPane ? "pane.focus" : "terminal.peek", { terminal: child.address }))
        .ml(12 * Math.min(depth, 5)).mr(6).h(36).border_l(2).border_color(colors().input)
        .tooltip(`Subagent: ${name} (${child.address})`).child(signal(displayState(status, connection)));
    }));
}

export default class Conversations extends View {
  init() {
    const p = props();
    if (p?.space && !p.tab) {
      this.input = InputState.new({ value: p.name ?? "", placeholder: "Group name" });
      this.input.on("submit", () => this.save());
      this.input.focus();
    }
  }

  save(target = null) {
    const p = props(), space = spaces().find(s => s.id === p.space);
    if (!space) return closeOverlay(p.overlay);
    const groups = groupsFor(space);
    if (p.tab) {
      if (!space.tabs.some(tab => tab.id === p.tab)) return closeOverlay(p.overlay);
      for (const g of groups) {
        g.members = g.members.filter(id => id !== p.tab);
        if (g.id === target) g.members.push(p.tab);
      }
    } else {
      const name = this.input.value().trim();
      if (!name) return;
      if (p.group == null) {
        const id = groups.reduce((next, g) => Math.max(next, g.id + 1), 0);
        groups.push({ id, name, members: [], folded: false });
      } else {
        const group = groups.find(g => g.id === p.group);
        if (group) group.name = name;
      }
    }
    setShared(groupKey(space), groups);
    closeOverlay(p.overlay);
  }

  render() {
    const t = colors(), all = spaces(), p = props();
    const space = all.find(s => p?.space ? s.id === p.space : s.active);
    if (p?.space) {
      const form = v_flex().size_full().p(14).gap(8).text_size(13).text_color(t.foreground);
      if (!space) return form.child("Workspace unavailable");
      if (p.tab) return form.id("targets").overflow_y_scrollbar().child("Move chat to")
        .child(button("standalone", "Standalone", () => this.save()))
        .children(groupsFor(space).map(g => button(`target-${g.id}`, g.name, () => this.save(g.id))));
      return form.child(p.group == null ? "New group" : "Rename group")
        .child(Input.new(this.input).h(34).px(8).rounded(6).bg(t.background))
        .child(h_flex().justify_end().child(button("cancel", "Cancel", () => closeOverlay(p.overlay)))
          .child(button("save", "Save", () => this.save(), true)));
    }
    if (props()?.part === "bar") {
      return h_flex().size_full().items_center().gap(4).px(8).text_size(13).border_b(1).border_color(t.border)
        .child(button("menu", "Menu", () => run("app.palette")))
        .child(button("chats", "Chats", () => run("layout.toggle", { id: "sidebar" })))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(space?.folder || space?.name || "Conversations"))
        .child(button("documents", "Documents", () => run("layout.toggle", { id: "documents" })))
        .child(button("settings", "Settings", () => run("app.settings")));
    }
    const column = v_flex().size_full().min_h(0).p(7).gap(5).text_size(13).text_color(t.foreground);
    const connections = new Map(machines().map(m => [m.name, m.layout]));
    const report = reports();
    if (p?.part === "rail") {
      return column.id("workspaces").overflow_y_scrollbar().bg(t.surface)
        .child(button("add-space", "+ Workspace", newSpace).h(38).tooltip("Open local folder"))
        .children(all.map(s => tile(`space-${s.id}`, s.name, attention(s.tabs, connections.get(s.machine), report),
          s.active, () => run("space.select", { id: s.id }))
          .tooltip(`${s.name}  ${s.machine ?? "Local"}  ${s.folder}`)
          .on_mouse_down("right", () => run("space.rename", { id: s.id }))));
    }
    if (!space) return column.child(button("open", "Open local folder", newSpace));
    const groups = groupsFor(space);
    const grouped = new Set(groups.flatMap(g => g.members));
    const connection = connections.get(space.machine);
    const row = tab => chat(space, tab, report, connection);
    const list = column.id(`chats-${space.id}`).overflow_y_scrollbar()
      .child(div().px(7).py(6).font_semibold().truncate().child(space.name))
      .child(h_flex().flex_none().gap(6)
        .child(button("new-chat", this.creating === space.id ? "Cancel" : "+ New chat", (_, cx) => {
          this.creating = this.creating === space.id ? null : space.id;
          cx.notify();
        }).h(38).flex_1().justify_center().bg(t.solid).text_color(t.solid_foreground).font_semibold())
        .child(button("new-group", "+ Group", () => dialog(space, {})).h(38)))
      .when(this.creating === space.id, el => {
        const choice = (key, label) => button(key, label, (_, cx) => {
          this.creating = null;
          cx.notify();
          if (key === "shell") return run("tab.new", { space: space.id });
          return launch(space, key, cx);
        }).h(36);
        return el.child(v_flex().flex_none().p(5).bg(t.background).rounded(8)
          .children(Array.from(presets, ([key, preset]) => choice(key, `${preset.role} / ${preset.name}`)))
          .child(choice("shell", "Terminal")));
      })
      .child(div().px(7).py(4).text_size(11).text_color(t.dim).child("Last report, not a live check"));
    for (const g of groups) {
      const tabs = space.tabs.filter(tab => g.members.includes(tab.id));
      list.child(h_flex().flex_none().items_center()
        .child(button(`fold-${g.id}`, g.folded ? ">" : "v", () => {
          g.folded = !g.folded;
          setShared(groupKey(space), groups);
        }).flex_1().min_w(0).child(div().flex_1().truncate().font_semibold().child(g.name)).child(String(tabs.length))
          .when(tabs.length > 0, el => el.child(attention(tabs, connection, report))))
        .child(button(`rename-${g.id}`, "Edit", () => dialog(space, { group: g.id, name: g.name }))));
      if (!g.folded) list.children(tabs.map(row));
    }
    return list.child(div().px(7).pt(8).text_size(11).text_color(t.dim).child("STANDALONE"))
      .children(space.tabs.filter(tab => !grouped.has(tab.id)).map(row));
  }
}
