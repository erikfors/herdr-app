import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, panes, machines, terminals, run, theme, shared, setShared, openOverlay, closeOverlay } from "herdr";
import { markUnread } from "./unread.js";
import { openTreeControl } from "./tree-panel.js";
import { captureChatProfile, chatProfileUnavailable, openChatMcp } from "./chat-mcp.js";

// The Edit chat and group-name dialogs, shared with the sidebar.
export const editDialogSize = { width: 340, height: 400 };
export const nameDialogSize = { width: 340, height: 196 };

export const groupKey = space => `erik-conversations.v1.${space.id}`;

// What the chat's actions act on, captured when they're offered.
export function chatTarget(space, tab) {
  const roots = panes().filter(p => p.tab === tab.id && p.terminal).map(p => p.terminal);
  const created = Object.fromEntries(terminals().filter(t => roots.includes(t.address ?? t.terminal)
    && Number.isFinite(t.created_ms)).map(t => [t.address ?? t.terminal, t.created_ms]));
  const target = { machine: space.machine ?? null, space: space.id, tab: tab.id,
    terminals: roots, ...(Object.keys(created).length ? { created } : {}) };
  const profile = captureChatProfile(target);
  if (profile) target.profile = profile;
  return target;
}

export function openChatMenu(mod, target, at) {
  return openOverlay({ mod, kind: "popup", frame: "none", width: 236, at,
    props: { chatMenu: target } });
}

export class ChatMenu {
  constructor(options, cx, mod, report) {
    this.options = options;
    this.target = options.chatMenu;
    this.mod = mod;
    this.report = report;
    this.at = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() { this.closed = true; }

  items() {
    const target = this.target;
    const space = spaces().find(s => s.id === target.space && (s.machine ?? null) === target.machine);
    if (target.group != null) {
      const groups = space && shared(groupKey(space));
      const enabled = Array.isArray(groups) && groups.some(g => g?.id === target.group);
      return [{ id: "delete-group", label: "Delete group", enabled,
        reason: enabled ? null : "Group no longer available",
        action: () => setShared(groupKey(space), groups.filter(g => g?.id !== target.group)) }];
    }
    const tab = space?.tabs.find(t => t.id === target.tab);
    const exists = Boolean(tab);
    const connection = machines().find(m => m.name === target.machine)?.layout;
    const ready = connection === "ready";
    const reason = !exists ? "Chat no longer available" : connection === "loading" ? "Machine connecting. Wait to rename."
      : !ready ? "Machine disconnected. Reconnect to rename." : null;
    const current = panes().filter(p => p.tab === target.tab && p.terminal);
    const rooted = current.some(p => target.terminals.includes(p.terminal))
      && current.every(p => target.terminals.includes(p.terminal));
    const controlReason = reason?.replace("rename", "control") ?? (!rooted ? "Captured agent root no longer available." : null);
    const profileReason = chatProfileUnavailable(target);
    return [
      { id: "rename", label: "Rename", enabled: exists && ready, reason,
        action: () => run("tab.rename", { id: target.tab }) },
      { id: "edit", label: "Edit chat…", enabled: exists, reason: !exists ? reason : null,
        action: () => openOverlay({ mod: this.mod, kind: "dialog", frame: "none", ...editDialogSize,
          props: { space: target.space, machine: target.machine, tab: target.tab } }) },
      { id: "group", label: "New tab…", enabled: exists && ready,
        reason: reason?.replace("rename", "make a tab"),
        action: () => openOverlay({ mod: this.mod, kind: "dialog", frame: "none", ...nameDialogSize,
          props: { space: target.space, machine: target.machine, tab: target.tab, newGroup: true } }) },
      ...(exists && ready && this.report().state(tab) === "idle" ? [
        { id: "unread", label: "Mark unread", enabled: true, action: () => markUnread(space, tab) },
      ] : []),
      { id: "mcp", label: "MCP servers…", group: 1, enabled: !profileReason, reason: profileReason,
        action: () => openChatMcp(this.mod, target) },
      { id: "stop", label: "Stop…", group: 2, enabled: exists && ready && rooted, reason: controlReason,
        action: () => openTreeControl(this.mod, "stop", target) },
      { id: "force", label: "Force stop…", group: 2, enabled: exists && ready && rooted, reason: controlReason,
        action: () => openTreeControl(this.mod, "force", target) },
      { id: "close", label: "Close…", group: 3, enabled: exists && ready, reason: reason?.replace("rename", "close"),
        action: () => openTreeControl(this.mod, "close", target) },
    ];
  }

  choose(id) {
    if (this.closed) return;
    const item = this.items().find(item => item.id === id);
    if (!item?.enabled) return;
    closeOverlay(this.options.overlay);
    item.action();
  }

  // Windows 11 context menu metrics: 4px inset, 30px rows, hairline separators.
  render(cx) {
    const t = theme(), items = this.items();
    this.at ??= items.find(item => item.enabled)?.id;
    const menu = v_flex().id("chat-menu").w_full().p(4).bg(t.popover).rounded(8).border_1().border_color(t.border).shadow_lg()
      .text_size(13).role("menu").accessibility_label(this.target.group != null ? "Group" : "Chat")
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (this.closed) return;
        if (e.key === "escape") closeOverlay(this.options.overlay);
        else if (e.key === "down" || e.key === "up") {
          const enabled = items.filter(item => item.enabled).map(item => item.id);
          const at = enabled.indexOf(this.at);
          this.at = at < 0 ? (e.key === "down" ? enabled[0] : enabled.at(-1))
            : enabled[(at + (e.key === "down" ? 1 : enabled.length - 1)) % enabled.length];
        } else if (e.key === "enter" || e.key === "space") this.choose(this.at);
        else return;
        cx.stop_propagation(); cx.notify();
      });
    let group = 0;
    for (const item of items) {
      if ((item.group ?? 0) !== group) {
        group = item.group ?? 0;
        menu.child(div().mx(-4).my(4).h(1).bg(t.border));
      }
      menu.child(h_flex().id(`chat-action-${item.id}`).h(30).px(12).items_center().rounded(4)
        .role("menu_item").accessibility_label(item.label)
        .text_color(item.enabled ? t.foreground : t.muted)
        .when(item.id === this.at && item.enabled, el => el.bg(t.hover))
        .when(item.enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
        .when(Boolean(item.reason), el => el.tooltip(item.reason))
        .on_click(() => this.choose(item.id)).child(item.label));
    }
    return menu;
  }
}
