import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { spaces, panes, machines, terminals, shared, theme, openOverlay, closeOverlay } from "herdr";
import { createNativeLaunchProfileService } from "./profile-service.js";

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
    return "Captured chat no longer available.";
  const connection = machines().find(m => m.name === target.machine)?.layout;
  if (connection !== "ready") return connection === "loading" ? "Machine connecting; MCP metadata unavailable."
    : "Machine disconnected; MCP metadata unavailable.";
  if (!target.profile || JSON.stringify(captureChatProfile(target)) !== JSON.stringify(target.profile))
    return "Captured preset or terminal identity unavailable or changed; reopen the menu.";
  return null;
}

export function openChatMcp(mod, target) {
  return openOverlay({ mod, kind: "dialog", width: 480, height: 520, props: { chatMcp: target } });
}

export class ChatMcpPanel {
  constructor(options, cx, service) {
    this.options = options;
    this.target = JSON.parse(JSON.stringify(options.chatMcp));
    this.intent = new Map();
    this.order = 0;
    this.attemptId = `chat-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
        this.error = chatProfileUnavailable(this.target);
        if (!this.error && result.ok) {
          const target = result.value.target;
          if ((target.machine ?? null) !== this.target.machine || target.workspace !== this.target.space
              || target.sourceTab !== this.target.tab || target.preset !== this.target.profile.preset)
            this.error = "Profile description does not match the captured chat.";
          else this.description = result.value;
        } else if (!this.error) this.error = "Profile metadata unavailable; reopen the menu.";
      } catch { if (!this.closed) this.error = "Profile metadata failed; reopen the menu."; }
      if (!this.closed) cx.notify();
    });
  }

  close() { this.closed = true; }

  canSelect(row, mode) {
    return !this.closed && !this.validating && !chatProfileUnavailable(this.target)
      && this.description?.runtime.installed
      && this.description.capabilities.mcp.status === "ready"
      && row.control === "launch-only" && row.actions?.[mode] === true;
  }

  select(row, mode, cx) {
    if (!this.canSelect(row, mode)) return;
    if (this.intent.get(row.id) === mode) this.intent.delete(row.id);
    else this.intent.set(row.id, mode);
    this.validation = null;
    cx.notify();
  }

  validate(cx) {
    if (this.closed || this.validating || !this.description?.runtime.installed || !this.intent.size
        || chatProfileUnavailable(this.target)) return;
    const draft = { model: null, reasoning: null, autopilot: null, connections: {
      mcp: { enabled: [], disabled: [] }, builtins: null, plugins: { enabled: [], disabled: [] },
    } };
    for (const [id, mode] of this.intent) draft.connections.mcp[mode === "enable" ? "enabled" : "disabled"].push(id);
    this.validating = true;
    this.validation = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await this.service.prepareProfileLaunch({ description: this.description, draft,
          attemptId: this.attemptId, order: ++this.order });
        if (this.closed) return;
        this.validation = chatProfileUnavailable(this.target) ?? (result.ok
          ? "Validated transient next-launch draft: not saved and not applied. Close discards it; no launch is scheduled."
          : result.code === "stale-capabilities" || result.code.startsWith("stale-")
            ? "Validation failed: target, runtime or metadata changed. Reopen the menu."
            : "Validation failed: this request is unavailable or restricted. Use inheritance or reopen the menu.");
      } catch {
        if (!this.closed) this.validation = "Validation failed: profile service unavailable. Reopen the menu.";
      } finally {
        this.validating = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme(), description = this.description;
    const error = chatProfileUnavailable(this.target) ?? this.error;
    const panel = v_flex().id("chat-mcp").size_full().p(16).gap(10).overflow_y_scroll()
      .bg(t.popover).text_color(t.foreground).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (this.closed) return;
        if (e.key === "escape") closeOverlay(this.options.overlay);
        else if (e.key === "enter") this.validate(cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().child("MCP controls"))
      .child(div().child("Current-session effective state and connectivity: unknown. Live changes unavailable; no hot-change contract."))
      .child(div().child("Future launch: transient validation only. Drafts are not saved and not applied to this chat or its next launch."))
      .child(div().child("Click a selected request again to inherit. Validate checks this draft only; closing discards it."))
      .child(div().child("Plugins: changes unavailable; no isolated plugin switch. No installation or global configuration changes."));
    if (error) panel.child(div().child(error));
    else if (!description) panel.child(div().child("Loading configured metadata…"));
    else {
      if (!description.runtime.installed) panel.child(div().child("Preset runtime unavailable."));
      for (const [category, label] of [["mcp", "MCP"], ["plugins", "Plugins"]]) {
        const metadata = description.capabilities[category];
        panel.child(div().child(`${label} configured metadata: ${metadata.status}; scope: ${metadata.scope}.`));
        for (const row of metadata.entries) {
          panel.child(div().child(
            `${row.name}: Configured ${row.enabled === true ? "enabled" : row.enabled === false ? "disabled" : "unknown"}; current-session effective state: unknown; connectivity: unknown; source: ${row.source}; policy: ${row.restriction ?? "unknown"}.`));
          if (category === "mcp") {
            panel.child(div().child(`Transient next-launch request: ${this.intent.get(row.id) ?? "inherit"}.`));
            for (const mode of ["enable", "disable"]) {
              const available = this.canSelect(row, mode);
              panel.child(div().id(`mcp-${mode}-${row.id}`)
                .text_color(available ? t.foreground : t.dim)
                .when(available, el => el.cursor_pointer())
                .on_click((_, cx) => this.select(row, mode, cx))
                .child(`${mode === "enable" ? "Enable" : "Disable"} for transient next-launch validation${available ? "" : " — unavailable: runtime, configuration or policy does not permit this request"}`));
            }
          }
        }
      }
      panel.child(div().id("mcp-validate").on_click((_, cx) => this.validate(cx))
        .child(this.validating ? "Validating transient draft…" : "Validate transient next-launch draft"));
      if (this.validation) panel.child(div().child(this.validation));
    }
    return panel.child(div().id("mcp-cancel").cursor_pointer().on_click(() => {
      if (!this.closed) closeOverlay(this.options.overlay);
    }).child("Close; discard transient draft"));
  }
}
