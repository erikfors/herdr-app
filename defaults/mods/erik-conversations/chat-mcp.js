import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, panes, machines, terminals, shared, theme, openOverlay, closeOverlay } from "herdr";
import { createNativeLaunchProfileService } from "./profile-service.js";
import { uiWindow, uiFooter, uiButton, uiError, uiLabel } from "./ui.js";

export function captureChatProfile(target) {
  const current = panes().filter(p => p.tab === target.tab && p.terminal);
  const keys = [...new Set(current.map(p => p.program?.key))];
  const native = keys.length === 1 && typeof keys[0] === "string"
    && !["shell", "program", "agent"].includes(keys[0]) ? keys[0] : null;
  const extra = shared(`erik-conversations.shortcuts.${target.space}`);
  const choices = ["copilot", "hermes", ...(Array.isArray(extra) ? extra.map(item => item?.key) : [])];
  const bound = [...new Set(choices)].filter(key => typeof key === "string" && key
    && shared(`erik-conversations.direct.${JSON.stringify([target.space, key])}`)?.id === target.tab);
  if (bound.length > 1 || native && bound.length === 1 && bound[0] !== native) return null;
  if (!native && (keys.length !== 1 || bound.length !== 1)) return null;
  const rows = terminals();
  if (!current.length || current.length !== target.terminals.length
      || new Set(target.terminals).size !== target.terminals.length
      || current.some(p => !target.terminals.includes(p.terminal))
      || target.terminals.some(address => {
        const matches = rows.filter(t => (t.address ?? t.terminal) === address);
        return matches.length !== 1 || !Number.isFinite(matches[0].created_ms)
          || target.created?.[address] !== matches[0].created_ms;
      })) return null;
  return { preset: native ?? bound[0], keys, bound };
}

export function chatProfileUnavailable(target) {
  const matches = spaces().filter(s => s.id === target.space && (s.machine ?? null) === target.machine);
  if (matches.length !== 1 || !matches[0].tabs.some(tab => tab.id === target.tab))
    return "This chat is already gone.";
  const connection = machines().find(m => m.name === target.machine)?.layout;
  if (connection !== "ready") return connection === "loading" ? "Its machine is connecting." : "Its machine is offline.";
  if (!target.profile || JSON.stringify(captureChatProfile(target)) !== JSON.stringify(target.profile))
    return "Only for agent chats; this one's agent is unknown or changed.";
  return null;
}

export function openChatMcp(mod, target) {
  return openOverlay({ mod, kind: "dialog", frame: "none", width: 340, height: 380, props: { chatMcp: target } });
}

const unreadable = "Couldn't read this chat's MCP servers.";

// A read-only list of the chat's MCP servers and plugins.
export class ChatMcpPanel {
  constructor(options, cx, service) {
    this.options = options;
    this.target = JSON.parse(JSON.stringify(options.chatMcp));
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.error = chatProfileUnavailable(this.target);
    if (this.error) return;
    this.service = service ?? createNativeLaunchProfileService();
    cx.spawn(async cx => {
      try {
        const result = await this.service.describeLaunchProfile({ machine: this.target.machine,
          workspace: this.target.space, sourceTab: this.target.tab, preset: this.target.profile.preset });
        if (this.closed) return;
        const target = result.ok ? result.value.target : null;
        const matches = target && (target.machine ?? null) === this.target.machine && target.workspace === this.target.space
          && target.sourceTab === this.target.tab && target.preset === this.target.profile.preset;
        this.error = chatProfileUnavailable(this.target)
          ?? (matches && result.value.capabilities?.mcp?.status === "ready" ? null : unreadable);
        if (!this.error) this.description = result.value;
      } catch { if (!this.closed) this.error = unreadable; }
      if (!this.closed) cx.notify();
    });
  }

  close() { this.closed = true; }

  dismiss() { if (!this.closed) closeOverlay(this.options.overlay); }

  render(cx) {
    const t = theme();
    const error = chatProfileUnavailable(this.target) ?? this.error;
    const row = entry => h_flex().h(28).gap(8).items_center()
      .when(Boolean(entry.source), el => el.tooltip(`From ${entry.source}`))
      .child(div().flex_1().min_w(0).truncate().child(entry.name ?? entry.id))
      .when(typeof entry.enabled === "boolean", el => el.child(div().px(8).rounded_full().text_size(12)
        .bg(entry.enabled ? t.accent : t.border)
        .text_color(entry.enabled ? t.accent_foreground ?? t.background : t.foreground)
        .child(entry.enabled ? "On" : "Off")));
    const panel = uiWindow("chat-mcp", "MCP servers").size_full().track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (!["escape", "enter"].includes(e.key)) return;
        this.dismiss();
        cx.stop_propagation();
      });
    if (error) panel.child(uiError(error)).child(div().flex_1());
    else if (!this.description) panel.child(uiLabel("Loading…")).child(div().flex_1());
    else {
      const { mcp, plugins } = this.description.capabilities;
      const list = v_flex().flex_1().min_h(0).overflow_y_scrollbar().gap(2);
      if (!mcp.entries.length) list.child(uiLabel("No MCP servers."));
      list.children(mcp.entries.map(row));
      if (plugins?.status === "ready" && plugins.entries.length) {
        list.child(div().pt(8).text_size(12).font_semibold().text_color(t.muted).child("Plugins"))
          .children(plugins.entries.map(row));
      }
      panel.child(list).child(uiLabel("Change these for new chats in Advanced settings."));
    }
    return panel.child(uiFooter(null, uiButton("mcp-done", "Done", () => this.dismiss(), "primary")));
  }
}
