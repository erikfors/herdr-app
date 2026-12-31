import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { props, spaces, panes, machines, agents, terminals, theme, run, notify, shared, setShared, openOverlay, closeOverlay, knownAgents, nextCommand } from "herdr";
import { WorkspacePanel, workspaceHidden, workspaceRoot, workspaceLaunchFolder, reconcileWorkspaceLaunches, openWorkspacePanel, setWorkspaceHidden } from "./workspace-actions.js";
import { ChatMenu, openChatMenu, chatTarget, groupKey, editDialogSize, nameDialogSize } from "./chat-menu.js";
import { ChatTreePanel, openTreeControl } from "./tree-panel.js";
import { ChatMcpPanel, openChatMcp } from "./chat-mcp.js";
import { isUnread, openUnreadChat, reconcileUnread } from "./unread.js";
import { ChatLauncher, reconcileChatLaunches, settleChatPlaceholders, hasLaunchProfileAdapter, captureChatLaunchContext, chatLaunchFolderArgs, chatLaunchFocus, openNewChat, newChatEntry, currentNewChat } from "./chat-launcher.js";
import { reconcileChatTitles, chatDisplayTitle } from "./chat-titles.js";
import { CopilotChats, CopilotTranscript, openCopilotChat } from "./copilot-chats.js";
import { ChatSettingsEditor } from "./chat-settings.js";
import { initializeNativeChatLauncher } from "./native-chat-launch.js";
import { uiWindow, uiButton, uiSection, uiFooter, uiError } from "./ui.js";
import { closedOnPurpose, machineReady } from "./shared-state.js";
import { DragDrop, zone } from "./chat-drag.js";
import { chatTabs, workspaceTerminal, ensureWorkspaceTerminals } from "./workspace-terminal.js";

const workspaceMod = { mod: "erik-conversations" };
const colors = () => /** @type {Record<string, `#${string}`>} */ (theme());
const priority = states => ["blocked", "error", "done", "working", "idle"].find(s => states.includes(s));
const seenKey = (tab, child) => `erik-conversations.seen.${JSON.stringify([tab, child.address])}`;

function childStatus(tab, child, reported) {
  if (child.status === "error") return "error";
  if (reported != null) return reported;
  if (!["done", "idle"].includes(child.status) || !Number.isSafeInteger(child.turn)) return child.status;
  const label = child.labels?.["herdr.seen"];
  const seen = /^\d+$/.test(label) ? Number(label) : shared(seenKey(tab, child));
  if (typeof seen !== "number" || !Number.isSafeInteger(seen)) return child.status;
  return child.turn > seen ? "done" : "idle";
}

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
  const all = panes();
  const listed = new Set(all.map(p => p.terminal));
  const seen = new Set();
  function descend(owner, parent, depth) {
    const { tab } = owner;
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child.address)) continue;
      seen.add(child.address);
      const hasPane = listed.has(child.address);
      const status = childStatus(tab, child, reported.get(child.address));
      if (!helpers.has(tab)) helpers.set(tab, []);
      helpers.get(tab).push({ child, depth, status, hasPane, owner });
      if (!hasPane) {
        add(tab, child.address);
        descend(owner, child.address, depth + 1);
      }
    }
  }
  for (const pane of all) {
    if (pane.terminal) {
      add(pane.tab, pane.terminal);
      const root = live.get(pane.terminal);
      if (root) descend({ ...pane, created: root.created_ms }, pane.terminal, 1);
    }
  }
  return {
    helpers,
    running(tab, key) {
      return all.some(p => p.tab === tab.id && live.has(p.terminal) && p.program?.key === key);
    },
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

const labels = { blocked: "Awaiting input", error: "Error", working: "Working", done: "Done", stopped: "Stopped",
  offline: "Offline", loading: "Connecting", unread: "Unread" };

// A chat with no agent report (a plain terminal, or an agent that has not spoken yet) shows nothing.
function displayState(state, connection) {
  if (connection !== "ready") return connection === "loading" ? "loading" : "offline";
  return state ?? "idle";
}

function signal(state, count = null) {
  const t = colors();
  const color = { blocked: t.blocked, error: t.ansi1, working: t.working, done: t.done }[state] ?? t.muted;
  const item = h_flex().flex_none().items_center().gap(4).text_size(12).text_color(color);
  const label = labels[state];
  if (!label) return item;
  item.tooltip(count ? `${label}: ${count}` : label);
  if (state === "working") {
    const grid = v_flex().gap(1);
    for (let i = 0; i < 3; i++) {
      const row = h_flex().gap(1);
      for (let j = 0; j < 3; j++) {
        row.child(svg("mods/erik-conversations/working-cell.svg").size(count ? 3 : 5).text_color(color)
          .loop("opacity", { from: 0.16, to: 1, period: 650 + ((i * 3 + j) * 7 % 9) * 125 }));
      }
      grid.child(row);
    }
    item.child(grid);
  } else if (state === "blocked") {
    item.child(svg("mods/erik-conversations/blocked.svg").size(count ? 13 : 17).text_color(color)
      .loop("opacity", { from: 0.45, to: 1, period: 1800 }));
  } else if (state === "unread") {
    item.child(div().size(7).rounded_full().bg(t.accent));
  } else if (state === "done" || state === "error") {
    item.child(state === "done" ? "\u2713" : "\u00d7");
  } else return item.child(label);
  return count ? item.child(String(count)) : item;
}

function attention(space, tabs, connection, report) {
  const row = h_flex().items_center().flex_wrap().gap(7);
  const unread = new Set(tabs.filter(tab => isUnread(space, tab)).map(tab => tab.id)).size;
  if (unread) row.child(signal("unread", unread));
  if (connection !== "ready") return row.child(signal(displayState(null, connection)));
  const states = tabs.map(report.state);
  for (const state of ["blocked", "error", "working", "done"]) {
    const count = states.filter(s => s === state).length;
    if (count) row.child(signal(state, count));
  }
  return row;
}

function railSection(id, title) {
  return v_flex().id(id).flex_1().min_h(0).gap(8).overflow_y_scrollbar()
    .child(div().text_size(12).font_semibold().text_color(colors().muted).child(title));
}

function tile(id, title, status, active, action) {
  const t = colors();
  return v_flex().id(id).min_h(64).py(10).flex_none().min_w(0).px(12).gap(5).justify_center().rounded(9)
    .border_color(active ? t.accent : t.border).when(active, el => el.border_2()).when(!active, el => el.border_1())
    .bg(active ? t.selected : t.background)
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

const newSpace = () => openWorkspacePanel(workspaceMod.mod, "new");

/** @type {Array<`#${string}`>} */
const palette = ["#bc9afa", "#f894b6", "#84c9ff", "#59d8b9", "#f5b579", "#b1cf80"];

/** @returns {`#${string}`} */
function mix(base, ink, weight) {
  if (!base || !ink) return base;
  const rgb = [1, 3, 5].map(i => {
    const a = parseInt(base.slice(i, i + 2), 16), b = parseInt(ink.slice(i, i + 2), 16);
    return Math.round(a + (b - a) * weight).toString(16).padStart(2, "0");
  });
  return `#${rgb.join("")}`;
}
const presets = new Map([["copilot", { role: "Bob", name: "Copilot", tint: 2 }], ["hermes", { role: "Clanker", name: "Hermes", tint: 0 }]]);
const shortcutKey = space => `erik-conversations.shortcuts.${space.id}`;
const directKey = (space, key) => `erik-conversations.direct.${JSON.stringify([space.id, key])}`;

function shortcuts(space) {
  const choices = new Map(presets);
  const extra = shared(shortcutKey(space));
  for (const item of Array.isArray(extra) ? extra : []) {
    if (typeof item?.key === "string" && typeof item.name === "string" && !choices.has(item.key))
      choices.set(item.key, { role: item.name, name: item.name, tint: 3 });
  }
  return choices;
}

function directState(space, key) {
  const record = shared(directKey(space, key));
  // Older homes stored a bare tab ID or an untagged pending launch.
  const value = typeof record === "string" ? { id: record } : record;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") {
    const tab = space.tabs.find(tab => tab.id === value.id);
    if (!tab && closedOnPurpose(value.id)) return { kind: "empty", tab: null };
    return { kind: tab ? "bound" : "missing", tab };
  }
  if (value && typeof value === "object" && "name" in value && "until" in value &&
      typeof value.name === "string" && value.name.startsWith("Direct ") && typeof value.until === "number") {
    const matches = space.tabs.filter(tab => tab.named && tab.name === value.name);
    return { kind: "pending", tab: matches.length === 1 ? matches[0] : null, until: value.until };
  }
  return { kind: "empty", tab: null };
}

const directTab = (space, key) => directState(space, key).tab;

// tab.new returns no ID. Resolve its unique temporary name on the next space update.
function reconcile(space, key) {
  const state = directState(space, key);
  if (state.kind === "pending" && state.tab) {
    setShared(directKey(space, key), { kind: "bound", id: state.tab.id });
    run("tab.rename", { id: state.tab.id, name: "Direct" });
  }
  return state;
}

function startDirect(space, key, argv, folder) {
  const binding = directKey(space, key);
  const name = `Direct ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  setShared(binding, { kind: "pending", name, until: Date.now() + 10000 });
  run("tab.new", { space: space.id, argv, name, ...folder });
}

function launch(space, key, cx, direct = false, captured = null) {
  const choice = shortcuts(space).get(key);
  const folder = captured?.folder ?? workspaceLaunchFolder(space);
  if (direct) {
    const state = reconcile(space, key);
    if (state.tab) return openUnreadChat(space, state.tab);
    if (state.kind !== "empty") {
      notify({ title: state.until > Date.now() ? "Waiting for the direct chat" : "Direct chat unavailable. Check Chats before starting another.", level: "warning" });
      return;
    }
  }
  return cx.spawn(async cx => {
    const machine = space.machine ?? "this computer";
    try {
      const available = key === "shell" ? [] : await knownAgents({ on: space.machine });
      const preset = key === "shell" ? { installed: true } : available.find(a => a.key === key);
      if (!preset?.installed) {
        notify({ title: `${choice.name} not found on ${machine}`, level: "warning" });
        return;
      }
      const current = spaces().find(s => s.id === space.id && (s.machine ?? null) === (space.machine ?? null) && (!direct || s.active));
      if (!direct && (!current || !machines().some(m => m.name === (space.machine ?? null) && m.layout === "ready")))
        throw new Error("Target workspace or machine unavailable. No chat was started.");
      if (current) {
        if (direct) {
          const state = reconcile(current, key);
          if (!machines().some(m => m.name === current.machine && m.layout === "ready")) return;
          if (state.tab) return openUnreadChat(current, state.tab);
          if (state.kind === "empty") startDirect(current, key, preset.run, folder);
          return;
        }
        if (captured.source && !current.tabs.some(t => t.id === captured.source))
          throw new Error("Source chat no longer exists. Reopen New chat from the intended workspace.");
        run("tab.new", { space: space.id, ...(preset.run ? { argv: preset.run } : {}),
          ...chatLaunchFolderArgs(captured, current), focus: chatLaunchFocus(captured, current) });
      }
    } catch (error) { notify({ title: direct ? `Cannot check agents on ${machine}` : String(error.message ?? error), level: "error" }); }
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
      tint: Number.isInteger(g.tint) && palette[g.tint] ? g.tint : g.id % palette.length,
      members: g.members.filter(id => available.delete(id)) });
  }
  return groups;
}

// Edit chat (a tab without newGroup) is taller: it lists every group to move to.
const chatDialogSize = options => options.tab && !options.newGroup ? editDialogSize : nameDialogSize;

function dialog(space, options) {
  openOverlay({ mod: "erik-conversations", kind: "dialog", frame: "none", ...chatDialogSize(options),
    props: { space: space.id, machine: space.machine ?? null, ...options } });
}

// Insertion line (before/after) or outline (onto) for the row under a drag.
function dropMark(el, over) {
  const t = colors();
  if (!over) return el;
  if (over.zone === "onto") return el.border_color(t.accent).bg(mix(t.background, t.accent, 0.3));
  return el.relative().child(div().absolute().left(0).right(0).h(3).rounded(2).bg(t.accent)
    .when(over.zone === "before", line => line.top(-5)).when(over.zone === "after", line => line.bottom(-5)));
}

// Puts the chats in one tab (none for null) and takes them out of every other.
function assignTab(groups, ids, target) {
  for (const g of groups) {
    g.members = g.members.filter(id => !ids.includes(id));
    if (g === target) g.members.push(...ids);
  }
}

// Moves a chat just before or after another in the window's tab strip.
function moveBeside(space, id, other, after) {
  const order = space.tabs.map(tab => tab.id).filter(t => t !== id), at = order.indexOf(other);
  if (at >= 0) run("tab.move", { id, index: at + (after ? 2 : 1) });
}

const helperName = child => child.name || child.template || child.program?.name || child.address;

function liveHelper(space, { owner, child }) {
  if (!machineReady(space) || !spaces().some(s => s.active && s.id === space.id &&
      (s.machine ?? null) === (space.machine ?? null) && s.tabs.some(t => t.id === owner.tab))) return;
  return reports().helpers.get(owner.tab)?.find(h => h.owner.pane === owner.pane &&
    h.owner.terminal === owner.terminal && h.owner.created === owner.created &&
    h.child.address === child.address && h.child.created_ms === child.created_ms);
}

function openHelper(space, helper) {
  const current = liveHelper(space, helper);
  if (!current) return;
  const { child, owner, hasPane } = current;
  if (hasPane) return run("pane.focus", { terminal: child.address });
  if (!owner.pane || helper.hasPane) return;
  run("terminal.show", { pane: owner.pane, terminal: child.address });
  if (Number.isSafeInteger(child.turn) && !/^\d+$/.test(child.labels?.["herdr.seen"]))
    setShared(seenKey(owner.tab, child), child.turn);
}

function helperRow(space, helper, connection, selected) {
  const { child, task, depth = 1 } = helper;
  const name = task ? task.name : helperName(child);
  const id = task ? `task-${task.id}` : `helper-${child.address}`;
  const status = task ? task.status : helper.status;
  const t = colors(), state = displayState(status, connection);
  const label = state === "blocked" ? "Blocked" : labels[state] ?? "Idle";
  const tone = { working: t.working, done: t.done, error: t.ansi1, blocked: t.blocked }[state] ?? t.muted;
  const icon = h_flex().size(14).flex_none().items_center().justify_center().text_color(tone);
  if (state === "working") {
    const grid = v_flex().gap(2);
    for (let i = 0; i < 2; i++) grid.child(h_flex().gap(2)
      .child(div().size(4).rounded(1).bg(tone).opacity(i ? 0.55 : 1))
      .child(div().size(4).rounded(1).bg(tone).opacity(i ? 1 : 0.55)));
    icon.child(grid);
  } else if (state === "done") icon.child(svg("mods/erik-conversations/check.svg").size(13).text_color(tone));
  else icon.child(div().size(6).rounded_full().bg(tone));
  return h_flex().id(id).relative().h(30).flex_none().min_w(0)
    .ml(26 + 12 * Math.min(depth - 1, 4)).px(9).gap(8).items_center().rounded(6)
    .when(selected, el => el.bg(t.selected).border_2().border_color(t.accent))
    .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(task ? `Copilot: ${name}` : `Subagent: ${name} (${child.address})`)
    .on_click(() => task ? openCopilotChat(helper.target) : openHelper(space, helper))
    .child(div().absolute().left(-6).top(-4).w(11).h(19).border_l(1).border_b(1).rounded_bl(6).border_color(t.input))
    .child(icon).child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(name))
    .child(div().flex_none().text_size(11).text_color(tone).child(label));
}

function chat(space, tab, title, report, connection, expanded, dnd = null, role = null) {
  const t = colors(), core = report.helpers.get(tab.id) ?? [];
  const helpers = core.concat(report.tasks.get(tab.id) ?? []);
  const open = expanded.has(tab.id);
  const selected = core.find(h => h.owner.focused && h.owner.shown === h.child.address);
  const active = tab.active && !selected;
  const state = displayState(report.state(tab), connection);
  const unread = isUnread(space, tab);
  // A chat marked unread reads like a finished one, so it gets the done blue.
  const tone = { blocked: t.blocked, done: t.done, error: t.ansi1, working: t.working }[state] ?? (unread ? t.done : null);
  const wash = tone ? mix(t.background, tone, state === "working" ? 0.12 : 0.4) : t.selected;
  const edit = () => dialog(space, { tab: tab.id });
  const row = h_flex().id(`chat-${tab.id}`).items_center().flex_none().min_w(0).h(64).gap(10).px(12)
    .rounded(9).bg(wash).border_color(active || selected && !open ? t.accent : t.border)
    .when(active, el => el.border_2()).when(!active, el => el.border_1())
    .cursor_pointer().hover(s => s.border_color(t.accent)).tooltip(title)
    .on_click(e => {
      if (e.modifiers?.shift) return edit();
      for (const helper of core) {
        if (helper.owner.shown !== helper.child.address) continue;
        const current = liveHelper(space, helper);
        if (current && current.owner.shown === current.child.address)
          run("terminal.show", { pane: current.owner.pane });
      }
      return openUnreadChat(space, tab);
    })
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      openChatMenu(workspaceMod.mod, chatTarget(space, tab), e.position);
    })
    .when(Boolean(dnd), el => dnd.source(el, "chat", tab.id, e => ({ kind: "chat", id: tab.id, zone: zone(e) })))
    .when(state !== "idle", el => el.child(signal(state)))
    .when(unread, el => el.child(signal("unread")))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .when(typeof role === "string", el => el.child(div().truncate().text_size(11).text_color(t.muted).child(role)))
      .child(div().truncate().text_size(14).font_semibold().child(title)));
  if (!helpers.length) return row;
  const count = `${helpers.length} subagent${helpers.length === 1 ? "" : "s"}`;
  const working = helpers.filter(h => (h.task ?? h).status === "working" && connection === "ready").length;
  const hint = selected ? helperName(selected.child) : working ? `${working} working` : "";
  const toggle = h_flex().id(`children-${tab.id}`).h(28).ml(8).mt(3).px(8).gap(6).items_center()
    .flex_none().min_w(0).rounded(6).text_size(12).text_color(t.accent).cursor_pointer().hover(s => s.bg(t.hover))
    .tooltip(`${open ? "Hide" : "Show"} ${count} for ${title}`)
    .on_click((_, cx) => {
      cx.stop_propagation();
      if (!expanded.delete(tab.id)) expanded.add(tab.id);
      cx.notify();
    })
    .child(open ? "\u25be" : "\u25b8").child(div().flex_none().font_semibold().child(count))
    .when(!open && !!hint, el => el.child(div().flex_1().min_w(0).truncate().text_right()
      .text_size(11).text_color(selected ? t.foreground : t.muted).child(hint)));
  return v_flex().flex_none().min_w(0).child(row).child(toggle)
    .when(open, el => el.children(helpers.map(h => helperRow(space, h, connection, h === selected))));
}

export default class Conversations extends View {
  init(_props, cx) {
    initializeNativeChatLauncher();
    this.expanded = new Set();
    this.dnd = new DragDrop();
    const p = props();
    if (p?.copilotTask) {
      this.transcript = new CopilotTranscript(p, cx);
      return;
    }
    if (p?.newChat) {
      const entry = newChatEntry(p.newChat, p.overlay);
      // A window left from an earlier run has no captured context: close it.
      if (entry) this.chatLauncher = new ChatLauncher(entry, cx, p.overlay);
      else if (p.overlay) closeOverlay(p.overlay);
      return;
    }
    if (p?.chatMcp) {
      this.mcpPanel = new ChatMcpPanel(p, cx);
      return;
    }
    if (p?.treeControl) {
      this.treePanel = new ChatTreePanel(p, cx);
      return;
    }
    if (p?.chatMenu) {
      this.chatMenu = new ChatMenu(p, cx, workspaceMod.mod, reports);
      return;
    }
    if (p?.chatSettings) {
      this.chatSettingsEditor = new ChatSettingsEditor(p, cx);
      return;
    }
    if (p?.workspaceAction) {
      this.workspacePanel = new WorkspacePanel(p, cx, workspaceMod.mod);
      return;
    }
    if (p?.space && (!p.tab || p.newGroup)) {
      this.input = InputState.new({ value: p.name ?? "", placeholder: "Tab name" });
      this.input.on("submit", () => this.save());
      this.input.focus();
    }
    // Only the chat list copy listens, so each command runs once.
    if (!p?.space && !p?.part && !p?.overlay) {
      this.copilot = new CopilotChats(cx);
      this.listen(cx);
    }
  }

  listen(cx) {
    cx.spawn(async cx => {
      while (!this.closed) {
        let command;
        try { command = await nextCommand(); } catch { return; }
        if (this.closed) return;
        try { this.command(command, cx); } catch { /* One bad command must not stop the loop. */ }
      }
    });
  }

  command(command, cx) {
    const space = spaces().find(s => s.active);
    if (command === "new-chat" && space) return this.newChat(space, cx);
    if (command === "advanced") return currentNewChat()?.openAdvanced(cx);
    const tab = space && chatTabs(space).find(t => t.active);
    if (!tab) return;
    if (command === "chat-menu") return openChatMenu(workspaceMod.mod, chatTarget(space, tab), "pointer");
    if (command === "mcp") return openChatMcp(workspaceMod.mod, chatTarget(space, tab));
    const action = { "close-chat": "close", "stop-chat": "stop", "force-stop-chat": "force" }[command];
    if (action) return openTreeControl(workspaceMod.mod, action, chatTarget(space, tab));
  }

  newChat(space, cx) {
    if (!hasLaunchProfileAdapter()) {
      this.creating = this.creating ? null : captureChatLaunchContext(space);
      return cx.notify();
    }
    openNewChat(workspaceMod.mod, space);
  }

  close() {
    this.closed = true;
    this.workspacePanel?.close();
    this.chatMenu?.close();
    this.treePanel?.close();
    this.mcpPanel?.close();
    this.chatLauncher?.close();
    this.chatSettingsEditor?.close();
  }

  release(cx, all, space) {
    const drag = this.dnd.end(cx);
    if (!drag) return;
    const over = drag.over;
    if (drag.kind === "space") {
      const order = all.map(s => s.id).filter(id => id !== drag.id), at = order.indexOf(over.id);
      if (at >= 0) run("space.move", { id: drag.id, index: at + (over.zone === "after" ? 2 : 1) });
      return;
    }
    if (!space) return;
    const groups = groupsFor(space);
    if (drag.kind === "group") {
      const from = groups.findIndex(g => g.id === drag.id);
      if (from < 0) return;
      const [moved] = groups.splice(from, 1), at = groups.findIndex(g => g.id === over.id);
      if (at < 0) return;
      groups.splice(at + (over.zone === "after" ? 1 : 0), 0, moved);
      return setShared(groupKey(space), groups);
    }
    if (!space.tabs.some(tab => tab.id === drag.id)) return;
    const owner = id => groups.find(g => g.members.includes(id)) ?? null;
    const place = group => {
      assignTab(groups, [drag.id], group);
      setShared(groupKey(space), groups);
    };
    if (over.kind === "loose") return owner(drag.id) && place(null);
    if (over.kind === "group") {
      const group = groups.find(g => g.id === over.id);
      return group && group !== owner(drag.id) && place(group);
    }
    const group = owner(over.id);
    if (over.zone === "onto" && !group) return dialog(space, { tab: drag.id, newGroup: true, with: over.id });
    if (group !== owner(drag.id)) place(group);
    moveBeside(space, drag.id, over.id, over.zone !== "before");
  }

  availableShortcuts(space, cx) {
    return cx.spawn(async cx => {
      try {
        const available = await knownAgents({ on: space.machine });
        const current = shortcuts(space);
        this.picker = { space: space.id, items: available.filter(a => a.installed && !current.has(a.key)) };
        cx.notify();
      } catch { notify({ title: "Cannot check installed presets", level: "error" }); }
    });
  }

  workspaces(all, connections, report) {
    return railSection("workspaces", "WORKSPACES")
      .children(all.filter(s => !workspaceHidden(s)).map(s => this.dnd.source(tile(`space-${s.id}`, s.name, attention(s, chatTabs(s), connections.get(s.machine), report),
        s.active, () => run("space.select", { id: s.id })), "space", s.id, e => ({ kind: "space", id: s.id, zone: zone(e, false) }))
        .tooltip(`${s.name}  ${s.machine ?? "Local"}  ${workspaceRoot(s) || "No assigned root"}`)
        .on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          openWorkspacePanel(workspaceMod.mod, "menu", s, null, e.position);
        })))
      .child(button("add-space", "+ Create workspace", newSpace).h(38).tooltip("Name and optional folder"))
      .when(all.some(workspaceHidden), el => el.child(button("hidden-spaces",
        `Hidden workspaces (${all.filter(workspaceHidden).length})`, () => openWorkspacePanel(workspaceMod.mod, "hidden"))
        .tooltip("Hidden on this desktop. Sessions keep running.")
        .children(all.filter(workspaceHidden).map(s => attention(s, chatTabs(s), connections.get(s.machine), report)))))
      .on_window_mouse_up("left", (_e, cx) => this.release(cx, all, null)).on_mouse_move(this.dnd.backdrop());
  }

  agentShortcuts(column, all, space, connections, report) {
    for (const s of all) {
      if (connections.get(s.machine) !== "ready") continue;
      for (const key of shortcuts(s).keys()) reconcile(s, key);
    }
    if (!space) return column;
    const t = colors();
    const agents = railSection("agents", "AGENTS")
      .when(props()?.part === "rail", el => el.border_t(1).border_color(t.border).pt(12));
    for (const [key, preset] of shortcuts(space)) {
      const state = directState(space, key), target = state.tab;
      const ready = connections.get(space.machine) === "ready";
      const saved = target && !report.running(target, key);
      const subtitle = !ready ? "Not connected" : saved ? "Saved chat" : state.kind === "missing" ? "Tab missing"
        : state.kind === "pending" ? "Launch pending" : presets.has(key) ? preset.name : key;
      agents.child(tile(`agent-${key}`, preset.role, div().text_size(12).text_color(mix(t.foreground, palette[preset.tint], 0.65))
        .child(subtitle), target?.active, (_, cx) => {
          if (ready) return launch(space, key, cx, true);
        }).tooltip(target && ready ? "Show direct chat" : subtitle));
    }
    if (this.picker?.space === space.id) {
      const items = this.picker.items;
      if (!items.length) agents.child("No more installed presets");
      for (const { key, name } of items) {
        agents.child(button(`pin-${key}`, name, () => {
          const pinned = Array.from(shortcuts(space), ([key, p]) => ({ key, name: p.name }))
            .filter(p => !presets.has(p.key));
          this.picker = null;
          setShared(shortcutKey(space), [...pinned, { key, name }]);
        }));
      }
      agents.child(button("cancel-pin", "Cancel", (_, cx) => { this.picker = null; cx.notify(); }));
    } else agents.child(button("add-agent", "+ Add agent shortcut", (_, cx) => this.availableShortcuts(space, cx)));
    return column.child(agents);
  }

  // A window whose drawing fails still says why and can be closed: frameless
  // windows draw their own close, so the host's error panel would trap the user.
  failSafe(id, title, draw, close = () => closeOverlay(props()?.overlay)) {
    try { return draw(); }
    catch (error) {
      return uiWindow(id, title).w(420).child(uiError(`Something went wrong: ${error?.message ?? error}`))
        .child(uiFooter(null, uiButton(`${id}-close`, "Close", cx => close(cx))));
    }
  }

  save(target = null) {
    if (this.closed) return;
    const p = props(), space = spaces().find(s => s.id === p.space &&
      (!("machine" in p) || (s.machine ?? null) === p.machine));
    if (!space) return closeOverlay(p.overlay);
    if (p.tab && !machineReady(space))
      return closeOverlay(p.overlay);
    const groups = groupsFor(space);
    if (p.tab) {
      if (!space.tabs.some(tab => tab.id === p.tab)) return closeOverlay(p.overlay);
      // A chat dropped on another chat makes a group of both.
      const partner = p.newGroup && typeof p.with === "string" && p.with !== p.tab &&
        space.tabs.some(tab => tab.id === p.with) ? p.with : null;
      if (p.newGroup) {
        const name = this.input.value().trim();
        if (!name) return;
        const id = groups.reduce((next, g) => Math.max(next, g.id + 1), 0);
        groups.push({ id, name, members: [], folded: false, tint: Math.floor(Math.random() * palette.length) });
        target = id;
      } else if (target != null && !groups.some(g => g.id === target)) return closeOverlay(p.overlay);
      assignTab(groups, partner ? [partner, p.tab] : [p.tab], groups.find(g => g.id === target) ?? null);
      if (partner) moveBeside(space, p.tab, partner, true);
    } else {
      const name = this.input.value().trim();
      if (!name) return;
      if (p.group == null) {
        const id = groups.reduce((next, g) => Math.max(next, g.id + 1), 0);
        const tint = Math.floor(Math.random() * palette.length);
        groups.push({ id, name, members: [], folded: false, tint });
      } else {
        const group = groups.find(g => g.id === p.group);
        if (group) group.name = name;
      }
    }
    setShared(groupKey(space), groups);
    closeOverlay(p.overlay);
  }

  render(cx) {
    if (this.transcript) return this.transcript.render(labels);
    if (this.chatLauncher) {
      reconcileChatLaunches(cx, spaces());
      this.chatLauncher.reconcile();
      return this.failSafe("chat-failed", "New chat", () => this.chatLauncher.render(cx), cx => this.chatLauncher.dismiss(cx));
    }
    if (this.mcpPanel) return this.failSafe("mcp-failed", "MCP servers", () => this.mcpPanel.render(cx));
    if (this.treePanel) return this.failSafe("tree-failed", "Chat", () => this.treePanel.render(cx));
    if (this.chatMenu) return this.chatMenu.render(cx);
    if (this.chatSettingsEditor)
      return this.failSafe("settings-failed", "Advanced settings", () => this.chatSettingsEditor.render(cx));
    const all = spaces();
    reconcileChatLaunches(cx, all);
    const titles = reconcileChatTitles(all);
    if (this.workspacePanel) return this.workspacePanel.render(cx);
    reconcileWorkspaceLaunches();
    const t = colors(), p = props();
    // Only the list may send cleanup commands, never the bar, rail or dialogs.
    if (!p?.space && !p?.part && !p?.overlay) {
      settleChatPlaceholders(all);
      ensureWorkspaceTerminals(all);
    }
    reconcileUnread(all);
    const space = all.find(s => p?.space ? s.id === p.space &&
      (!("machine" in p) || (s.machine ?? null) === p.machine) : s.active);
    const titleOf = tab => chatDisplayTitle(space, tab, titles);
    if (p?.space) {
      const close = () => closeOverlay(p.overlay);
      if (!space) return uiWindow("chat-dialog", "Edit chat").size_full().child("Workspace unavailable")
        .child(uiFooter(null, uiButton("cancel", "Close", close)));
      if (p.tab && !p.newGroup) {
        const groups = groupsFor(space), current = groups.find(g => g.members.includes(p.tab))?.id ?? null;
        const tab = space.tabs.find(tab => tab.id === p.tab);
        const target = (id, label, chosen, action, tint = null) => h_flex().id(id).flex_none().h(32).px(10).gap(8)
          .items_center().rounded(6).cursor_pointer().text_size(13)
          .when(chosen, el => el.bg(t.selected).font_semibold()).hover(s => s.bg(t.hover)).on_click(action)
          .child(div().size(9).flex_none().rounded_full().when(tint != null, el => el.bg(tint))
            .when(tint == null, el => el.border_1().border_color(t.muted)))
          .child(div().flex_1().min_w(0).truncate().child(label))
          .when(chosen, el => el.child(div().text_color(t.accent).child("\u2713")));
        return uiWindow("chat-dialog", tab ? `Edit ${titleOf(tab)}` : "Edit chat").size_full()
          .child(h_flex().gap(8)
            .child(uiButton("rename-chat", "Rename", () => { close(); run("tab.rename", { id: p.tab }); }))
            .child(uiButton("chat-paths", "Paths\u2026", () => {
              close();
              openWorkspacePanel(workspaceMod.mod, "paths", space, p.tab);
            })))
          .child(uiSection("MOVE TO", v_flex().id("targets").max_h(190).gap(2).overflow_y_scrollbar()
            .child(target("standalone", "No tab", current == null, () => this.save()))
            .children(groups.map(g => target(`target-${g.id}`, g.name, current === g.id, () => this.save(g.id), palette[g.tint])))))
          .child(div().flex_1())
          .child(uiFooter(null, uiButton("cancel", "Close", close)));
      }
      const title = p.newGroup || p.group == null ? "New Tab" : "Rename Tab";
      return uiWindow("chat-dialog", title).size_full()
        .child(Input.new(this.input).h(34).px(8).rounded(6).border_1().border_color(t.border).bg(t.background))
        .child(div().flex_1())
        .child(uiFooter(null, uiButton("cancel", "Cancel", close), uiButton("save", "Save", () => this.save(), "primary")));
    }
    if (p?.part === "bar") {
      return h_flex().size_full().items_center().gap(4).px(8).text_size(13).border_b(1).border_color(t.border)
        .child(button("menu", "Menu", () => run("app.palette")))
        .child(button("chats", "Chats", () => run("layout.toggle", { id: "sidebar" })))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(space?.name || "Conversations"))
        .when(Boolean(space), el => el.child(button("workspace-path", "Workspace path", () =>
          openWorkspacePanel(workspaceMod.mod, "paths", space, space.tabs.find(t => t.active)?.id))))
        .when(Boolean(space && workspaceHidden(space)), el => el.child(button("show-workspace", "Show workspace",
          () => setWorkspaceHidden(space, false))))
        .children((space ? chatTabs(space) : []).filter(tab => tab.active).map(tab =>
          button(`move-${tab.id}`, "Edit chat", () => dialog(space, { tab: tab.id }))))
        .child(button("documents", "Documents", () => run("layout.toggle", { id: "documents" })))
        .child(button("settings", "Settings", () => run("app.settings")));
    }
    const column = v_flex().size_full().min_h(0).p(10).gap(10).bg(t.surface).text_size(13).text_color(t.foreground);
    const connections = new Map(machines().map(m => [m.name, m.layout]));
    const report = reports();
    if (p?.part === "agents") return this.agentShortcuts(column, all, space, connections, report);
    if (p?.part === "workspaces" || p?.part === "rail") {
      column.child(this.workspaces(all, connections, report));
      if (p.part === "rail") this.agentShortcuts(column, all, space, connections, report);
      return this.dnd.frame("drag-rail", column, () => this.ghost(all, space, titleOf));
    }
    if (!space) return column.child(button("open", "Create workspace", newSpace));
    const groups = groupsFor(space);
    const grouped = new Set(groups.flatMap(g => g.members));
    const connection = connections.get(space.machine);
    report.tasks = this.copilot?.rows(cx) ?? new Map();
    const row = (tab, role = null) => dropMark(chat(space, tab, titleOf(tab), report, connection, this.expanded, this.dnd, role),
      this.dnd.over("chat", tab.id));
    const list = column.id(`chats-${space.id}`).overflow_y_scrollbar()
      .on_window_mouse_up("left", (_e, cx) => this.release(cx, all, space))
      .on_mouse_move(this.dnd.backdrop("loose"))
      .child(div().px(7).py(6).font_semibold().truncate().child("Chats"))
      .child(h_flex().flex_none().gap(6)
        .child(button("new-chat", this.creating ? "Cancel" : "+ New chat", (_, cx) => this.newChat(space, cx))
          .h(38).flex_1().justify_center().bg(t.solid).text_color(t.solid_foreground).font_semibold())
        .child(button("new-group", "+ Tab", () => dialog(space, {})).h(38)))
      .when(Boolean(this.creating), el => {
        const choice = (key, label) => button(key, label, (_, cx) => {
          if (!this.creating) return;
          const captured = this.creating;
          this.creating = null;
          cx.notify();
          return launch({ id: captured.context.workspaceId, machine: captured.context.machine }, key, cx, false, captured);
        }).h(36);
        return el.child(v_flex().flex_none().p(5).bg(t.background).rounded(8)
          .child(`New chat in ${this.creating.name}`)
          .children(Array.from(presets, ([key, preset]) => choice(key, `${preset.role} / ${preset.name}`)))
          .child(choice("shell", "Terminal")));
      });
    // The workspace's Base tab: its terminal (never closed) and the agents opened here (closable).
    const terminal = workspaceTerminal(space), roles = new Map();
    for (const [key, preset] of shortcuts(space)) {
      const tab = directTab(space, key);
      if (!tab || grouped.has(tab.id)) continue;
      grouped.add(tab.id);
      const live = connection === "ready" && report.running(tab, key);
      roles.set(tab.id, live ? preset.role : `${preset.role} (saved)`);
    }
    /** @type {Array<{id: string | number, name: string, members: string[], tint: number, folded: boolean, foldKey?: string}>} */
    const wrappers = [...groups];
    if (terminal || roles.size) {
      // The key keeps its first name so folds already saved still apply.
      const foldKey = `erik-conversations.fold.${space.id}.terminal`;
      // Agents follow the window's tab order, so dragging one beside another moves it.
      const order = id => space.tabs.findIndex(tab => tab.id === id);
      wrappers.unshift({ id: "base", name: "Base", tint: 3, folded: shared(foldKey) === true, foldKey,
        members: [...(terminal ? [terminal.id] : []), ...[...roles.keys()].sort((a, b) => order(a) - order(b))] });
    }
    const terminalRow = tab => button("workspace-terminal", ">_  Terminal", () => openUnreadChat(space, tab))
      .h(36).px(12).text_size(13).text_color(tab.active ? t.foreground : t.muted)
      .when(tab.active, el => el.bg(t.selected))
      .tooltip("This workspace's terminal. It stays open when every chat is closed.");
    for (const g of wrappers) {
      const tabs = g.id === "base" ? g.members.map(id => space.tabs.find(tab => tab.id === id)).filter(Boolean)
        : space.tabs.filter(tab => g.members.includes(tab.id));
      // Base's Terminal is not a chat: it is never counted or shown in the folded stack.
      const chats = tabs.filter(tab => tab !== terminal);
      const edge = palette[g.tint], tint = mix(t.background, edge, 0.21);
      const target = this.dnd.over("group", g.id);
      const over = e => ({ kind: "group", id: g.id, zone: this.dnd.current?.kind === "group" ? zone(e, false) : "onto" });
      const wrapper = v_flex().id(`group-${g.id}`).flex_none().border_l(4).border_b(3).rounded_l(10).border_color(edge)
        .when(!g.foldKey, el => el.on_mouse_move(this.dnd.hover(over)));
      const fold = () => {
        g.folded = !g.folded;
        if (g.foldKey) setShared(g.foldKey, g.folded);
        else setShared(groupKey(space), groups);
      };
      wrapper.child(dropMark(h_flex().id(`group-head-${g.id}`).flex_none().items_center().rounded_t(7).bg(tint).h(42).px(4), target)
        .when(!g.foldKey, el => this.dnd.source(el, "group", g.id, over).on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          openChatMenu(workspaceMod.mod, { machine: space.machine ?? null, space: space.id, group: g.id }, e.position);
        }))
        .child(button(`fold-${g.id}`, g.folded ? ">" : "v", fold)
          .flex_1().min_w(0).text_color(mix(t.foreground, edge, 0.54)).child(div().flex_1().truncate().font_semibold().child(g.name))
          .when(chats.length > 0, el => el.child(div().px(6).rounded(5).text_size(12).bg(mix(tint, "#000000", 0.2))
            .child(String(chats.length)))))
        .when(!g.foldKey, el => el.child(button(`rename-${g.id}`, "Edit", () => dialog(space, { group: g.id, name: g.name })))));
      if (g.folded) {
        // Folded: one line with the lead chat and the Tab's counts; a press unfolds it.
        const focus = chats.find(tab => tab.active) ?? chats[0];
        if (focus || g.id !== "base") wrapper.child(h_flex().id(`stack-${g.id}`).w_full().px(11).pt(7).pb(9).gap(8).items_center().cursor_pointer()
          .text_size(12).text_color(mix(t.foreground, t.background, 0.15)).on_click(fold)
          .child(div().flex_1().min_w(0).truncate().child(focus ? titleOf(focus) : "Empty Tab"))
          .child(attention(space, chats, connection, report).flex_none().flex_nowrap()));
        // Two thinner edges peek out below, like chats stacked under it.
        list.child(v_flex().flex_none().child(wrapper)
          .child(div().mx(5).mt(2).h(2).rounded(2).bg(mix(t.background, edge, 0.72)))
          .child(div().mx(11).mt(2).h(2).rounded(2).bg(mix(t.background, edge, 0.45))));
        continue;
      }
      const items = v_flex().flex_none().gap(7).p(8);
      if (tabs.length) items.child(attention(space, tabs, connection, report));
      items.children(tabs.map(tab => tab === terminal ? terminalRow(tab) : row(tab, roles.get(tab.id))));
      wrapper.child(items);
      list.child(wrapper);
    }
    list.children(chatTabs(space).filter(tab => !grouped.has(tab.id)).map(tab => row(tab)))
      .child(div().id("chats-empty").flex_1().on_mouse_down("left", (e, cx) => {
        if (e.click_count === 2 && !this.creating && !currentNewChat()) this.newChat(space, cx);
      }));
    return this.dnd.frame(`drag-chats-${space.id}`, list, () => this.ghost(all, space, titleOf));
  }

  // The dragged chat, Tab or workspace's name, drawn beside the pointer.
  ghost(all, space, titleOf) {
    const t = colors(), { kind, id } = this.dnd.current;
    const tab = kind === "chat" ? space?.tabs.find(tab => tab.id === id) : null;
    const label = kind === "space" ? all.find(s => s.id === id)?.name
      : kind === "group" ? space && groupsFor(space).find(g => g.id === id)?.name
      : tab && titleOf(tab);
    return h_flex().h(34).max_w(260).px(12).items_center().rounded(8).border_1().border_color(t.accent)
      .bg(mix(t.background, t.accent, 0.35)).text_color(t.foreground).text_size(13).font_semibold().opacity(0.95)
      .accessibility_label(`Moving ${label ?? ""}`).child(div().truncate().child(label ?? ""));
  }
}
