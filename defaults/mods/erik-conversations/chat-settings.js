import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, openOverlay, closeOverlay, spaces, knownAgents } from "herdr";
import { uiButton, uiCheckbox, uiSwitch, uiDropdown, uiLabel, uiError, uiWindow, uiFooter } from "./ui.js";
import { formatProfileError } from "./profile-helpers.js";
import { ChatProfileDraft } from "./chat-profile-binding.js";

// UI-only projection boundary, NOT the producer's profile schema.
// The native launcher connects this projection to the canonical profile service.
// describe(captured, edits) returns presentation fields/options and warnings.
// saveProjectDefaults(captured, edits, fields) returns { ok, errors? }.
let boundSettingsProjection = null;
const editors = new Map();
let nextEditor = 0;
const clone = value => JSON.parse(JSON.stringify(value));
const writableGroups = (view, selected) => !view || view.defaults?.state === "unavailable" ? [] :
  view.defaults?.fields === undefined ? [...selected] :
    Array.isArray(view.defaults.fields) ? [...selected].filter(field => view.defaults.fields.includes(field)) : [];

export function configureChatSettings(binding) { boundSettingsProjection = binding ?? null; }
export function chatSettingsBinding() { return boundSettingsProjection; }

export class ChatSettingsDraft extends ChatProfileDraft {
  change(field, value, cx) {
    if (this.closed || this.loading) return;
    if (field === "agent" && value !== this.view?.agent?.value)
      this.edits = Object.hasOwn(this.edits, "rememberModel") ? { rememberModel: this.edits.rememberModel } : {};
    this.edits[field] = value;
    // Only another agent needs a new description; other picks redraw at once.
    if (field !== "agent" && this.ownerScoped && this.view && this.binding.reproject) {
      try {
        this.view = this.binding.reproject(this.captured, clone(this.edits), this);
        this.error = null;
        cx.notify();
        return;
      } catch { /* the setup expired: read it again below */ }
    }
    return cx.spawn(async cx => { await this.refresh(); cx.notify(); });
  }
  // Its Advanced settings window goes with it.
  close() {
    super.close();
    const overlay = editors.get(this.editorId)?.overlay;
    if (this.editorId) editors.delete(this.editorId);
    if (overlay) closeOverlay(overlay);
  }
}

export const advancedWidth = 400;

// Closes the setup's Advanced settings window, if one is open; its caller hears null.
export function closeChatSettings(draft) {
  const entry = draft.editorId ? editors.get(draft.editorId) : null;
  if (draft.editorId) editors.delete(draft.editorId);
  draft.editorId = null;
  if (!entry) return;
  entry.apply(null);
  if (entry.overlay) closeOverlay(entry.overlay);
}

// placement: { at } beside the New chat box, or {} to center it.
// apply always hears back once: the edited copy, or null.
export function openChatSettings(draft, recapture, apply, placement = {}) {
  if (draft.closed) { apply(null); return null; }
  closeChatSettings(draft);
  const id = `chat-settings-${++nextEditor}`;
  draft.editorId = id;
  editors.set(id, { draft, recapture, apply });
  openOverlay({ mod: "erik-conversations", kind: "window", frame: "none", width: advancedWidth,
    ...(placement?.at ? { at: placement.at } : {}), props: { chatSettings: id } });
  return id;
}

export class ChatSettingsEditor {
  constructor(options, cx) {
    this.options = options;
    this.entry = editors.get(options.chatSettings);
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (!this.entry) return;
    this.entry.overlay = options.overlay;
    this.draft = this.entry.draft.fork();
    this.fields = new Set(writableGroups(this.draft.view, ["agent", "autopilot", "connections"]));
    cx.spawn(async cx => {
      await Promise.all([this.refreshAgents(), this.draft.adopted ? null : this.draft.refreshOwner()]);
      if (!this.closed) cx.notify();
    });
  }
  async refreshAgents() {
    try { this.agents = await knownAgents({ on: this.draft.captured.context.machine }); }
    catch (error) { this.error = "Couldn't list the installed agents."; }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.draft?.close();
    this.entry?.apply(null);
    if (this.entry?.draft.editorId === this.options.chatSettings) this.entry.draft.editorId = null;
    editors.delete(this.options.chatSettings);
  }
  dismiss() { this.close(); closeOverlay(this.options.overlay); }
  changeProject(id, cx) {
    if (this.busy || this.draft.loading) return;
    try {
      const space = spaces().find(space => space.id === id);
      if (!space) throw new Error("That project is gone.");
      this.draft.captured = this.entry.recapture(space);
      this.draft.edits = { rememberModel: this.draft.edits.rememberModel };
      return cx.spawn(async cx => {
        await Promise.all([this.draft.refresh(), this.refreshAgents()]);
        cx.notify();
      });
    } catch (error) { this.error = String(error.message ?? error); cx.notify(); }
  }
  saveScope() {
    return JSON.stringify([this.draft.captured.context, this.draft.revision,
      this.draft.edits, [...this.fields].sort()]);
  }
  save(cx) { return cx.spawn(async cx => { await this.writeProjectDefaults(cx); }); }
  // Resolves when the save is over; cx.spawn hands back a task handle, not a promise.
  async writeProjectDefaults(cx) {
    if (this.closed || this.entry?.draft.closed || this.busy || this.draft.loading || this.draft.error || !this.draft.view) return;
    const fields = writableGroups(this.draft.view, this.fields);
    if (!fields.length) return;
    const scope = this.saveScope();
    this.busy = true; this.error = null; this.saved = false;
    cx.notify();
    try {
      if (!this.draft.binding.saveProjectDefaults) throw new Error("Saving defaults isn't available here.");
      const result = await this.draft.binding.saveProjectDefaults(this.draft.captured,
        clone(this.draft.edits), fields, this.draft);
      if (!result?.ok) throw new Error(result?.message
        ? formatProfileError(result)
        : result?.errors?.map(e => `${e.field ? `${e.field}: ` : ""}${e.message}`).join("\n") || "Project defaults were not saved.");
      // Saved defaults change what the setup was read from.
      this.draft.stale = true;
      if (!this.closed && scope === this.saveScope()) this.saved = scope;
    } catch (error) { if (!this.closed) this.error = String(error.message ?? error); }
    finally { this.busy = false; if (!this.closed) cx.notify(); }
  }
  apply(cx) {
    const draft = this.draft;
    if (this.closed || this.busy || draft.loading || draft.error || !draft.view) return;
    if (!this.saveDefaults || !writableGroups(draft.view, this.fields).length) {
      this.entry.apply(draft);
      return this.dismiss();
    }
    return cx.spawn(async cx => {
      await this.writeProjectDefaults(cx);
      if (this.closed || this.error || !this.saved) return;
      this.entry.apply(draft);
      this.dismiss();
    });
  }
  // MCP servers, built-ins included, as On/Off switches. Plugins are not offered:
  // Copilot can only turn a plugin on or off for every chat, not for one.
  connections(form, enabled, change) {
    const t = theme(), view = this.draft.view;
    const category = view?.connections?.mcp;
    if (!category) return;
    const head = h_flex().items_center().justify_between().child(uiLabel("MCP servers"));
    const changed = (category.items ?? []).some(item => item.value !== null);
    if (category.inheritSupported && changed)
      head.child(uiButton("advanced-connections-inherit", "Reset", cx => change("connections", null, cx), "link", enabled)
        .tooltip("Start with the agent's own MCP setup."));
    const list = v_flex().id("advanced-connections").gap(2)
      .when(Boolean(category.message) && category.state === "ready", el => el.tooltip(category.message))
      .max_h(220).overflow_y_scrollbar().px(10).py(4).rounded(6).border_1().border_color(t.border).bg(t.input ?? t.background);
    if (category.state !== "ready")
      list.child(div().id("advanced-mcp-state").h(26).flex().items_center().text_size(12).text_color(t.muted)
        .truncate().tooltip(category.message ?? category.state ?? "unavailable").child("MCP servers unavailable"));
    else if (!(category.items ?? []).length)
      list.child(div().h(26).flex().items_center().text_size(12).text_color(t.muted).child("No MCP servers."));
    for (const item of category.items ?? []) {
      const tip = [item.source && item.source !== "unknown" && `From ${item.source}`, item.message].filter(Boolean).join(" · ");
      const on = item.selected === true;
      const next = item.options?.find(option => option.id === (on ? "disabled" : "enabled"));
      list.child(uiSwitch(`advanced-mcp-${item.id}`, item.name, on,
        (_value, cx) => change("connections", next.intent, cx), enabled && Boolean(next) && !next.disabled)
        .when(Boolean(tip || next?.message), el => el.tooltip(next?.disabled && next.message ? next.message : tip)));
    }
    form.child(v_flex().gap(6).child(head).child(list));
  }
  render(cx) {
    const t = theme();
    const form = uiWindow("chat-settings-editor", "Advanced settings").w(advancedWidth)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && !this.busy) { this.dismiss(); cx.stop_propagation(); }
      });
    if (!this.entry || this.entry.draft.closed) return form.child(uiError("This window is out of date. Open Advanced settings again."))
      .child(uiFooter(null, uiButton("advanced-cancel", "Close", () => this.dismiss())));
    const draft = this.draft, view = draft.view, enabled = !this.busy && !draft.loading;
    const change = (field, value, cx) => { if (enabled) return draft.change(field, value, cx); };
    form.child(h_flex().gap(10).items_start()
      .child(uiDropdown(this, "advanced-agent", "Agent", {
        label: view?.agent?.label,
        options: [...(this.agents ?? []).filter(a => a.installed && a.key !== "shell")
          .map(a => ({ id: a.key, label: a.name ?? a.key })), { id: "shell", label: "Terminal" }],
      }, draft.edits.agent ?? view?.agent?.value, (value, cx) => change("agent", value, cx), enabled))
      .child(uiDropdown(this, "advanced-project", "Project", {
        options: spaces().map(s => ({ id: s.id, label: s.name ?? s.id })),
      }, draft.captured.context.workspaceId, (value, cx) => this.changeProject(value, cx), enabled)));
    const autopilot = draft.edits.autopilot ?? view?.autopilot?.value;
    form.child(uiSwitch("advanced-autopilot", "Autopilot", autopilot === true,
      (value, cx) => change("autopilot", value, cx), enabled && view?.autopilot?.supported === true)
      .tooltip(view?.autopilot?.supported === true ? "Lets the agent keep going without asking each step."
        : view?.autopilot?.message ?? "This agent has no autopilot."));
    this.connections(form, enabled, change);
    const notes = view?.warnings ?? [];
    if (notes.length) form.child(div().id("advanced-notes").text_size(12).text_color(t.muted).truncate()
      .tooltip(notes.join("\n")).child(notes.length === 1 ? notes[0] : `${notes.length} notes (hover to read)`));
    const error = draft.error ?? this.error;
    if (error) form.child(h_flex().gap(8).items_center().child(div().flex_1().min_w(0).child(uiError(error)))
      .when(Boolean(draft.error), el => el.child(uiButton("advanced-retry", "Retry", cx =>
        cx.spawn(async cx => { await draft.refresh(); cx.notify(); }), "link", enabled))));
    const writable = writableGroups(view, this.fields);
    const saveTip = writable.length ? `Also save ${writable.join(", ")} as defaults for ${draft.captured.name}.`
      : view?.defaults?.message ?? "Defaults can't be saved for this project.";
    form.child(uiCheckbox("advanced-save", "Save as project defaults", this.saveDefaults === true, (value, cx) => {
      this.saveDefaults = value; cx.notify();
    }, enabled && !draft.error && writable.length > 0).tooltip(saveTip));
    return form.child(uiFooter(null,
      uiButton("advanced-cancel", "Cancel", () => this.dismiss(), "secondary", !this.busy),
      uiButton("advanced-apply", this.busy ? "Saving…" : "Apply", cx => this.apply(cx), "primary",
        enabled && !draft.error && Boolean(view))));
  }
}
