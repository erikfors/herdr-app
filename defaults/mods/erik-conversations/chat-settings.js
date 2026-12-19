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
    this.edits[field] = value;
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

// placement: { at } beside the New chat box, or {} to center it.
export function openChatSettings(draft, recapture, apply, placement = {}) {
  if (draft.editorId || draft.closed) return draft.editorId;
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
      await Promise.all([this.refreshAgents(), this.draft.refreshOwner()]);
      if (!this.closed) cx.notify();
    });
  }
  async refreshAgents() {
    this.agents = [];
    try { this.agents = await knownAgents({ on: this.draft.captured.context.machine }); }
    catch (error) { this.error = "Couldn't list the installed agents."; }
  }
  close() {
    this.draft?.close();
    this.entry?.apply(null);
    if (this.entry?.draft.editorId === this.options.chatSettings) this.entry.draft.editorId = null;
    editors.delete(this.options.chatSettings);
    this.closed = true;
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
  connections(form, enabled, change) {
    const t = theme(), draft = this.draft, view = draft.view;
    const categories = Object.entries(view?.connections ?? {});
    if (!categories.length) return;
    const head = h_flex().items_center().justify_between().child(uiLabel("Connections"));
    if (categories.some(([, c]) => c.inheritSupported))
      head.child(uiButton("advanced-connections-inherit", "Use defaults", cx => change("connections", null, cx), "link", enabled)
        .tooltip("Start with the agent's own MCP and plugin setup."));
    const notes = categories.map(([, category]) => category.state === "ready" ? category.message : null).filter(Boolean);
    const list = v_flex().id("advanced-connections").gap(2)
      .when(notes.length > 0, el => el.tooltip(notes.join("\n"))).max_h(220).overflow_y_scrollbar()
      .p(6).rounded(6).border_1().border_color(t.border).bg(t.input ?? t.background);
    for (const [kind, category] of categories) {
      const name = kind === "mcp" ? "MCP servers" : "Plugins";
      if (category.state === "ready" && categories.length > 1)
        list.child(div().px(4).pt(4).text_size(11).text_color(t.muted).child(name));
      if (category.state !== "ready")
        list.child(div().id(`advanced-${kind}-state`).px(4).h(26).flex().items_center().text_size(12).text_color(t.muted)
          .truncate().tooltip(category.message ?? category.state ?? "unavailable").child(`${name} unavailable`));
      if (category.builtins)
        list.child(uiDropdown(this, "advanced-builtins", "Built-in MCPs", category.builtins, category.builtins.value,
          (value, cx) => change("connections", category.builtins.options.find(option => option.id === value).intent, cx), enabled, true));
      for (const item of category.items ?? []) {
        const tip = [item.source && item.source !== "unknown" && `From ${item.source}`, item.status, item.message].filter(Boolean).join(" · ");
        if (item.options) {
          list.child(uiDropdown(this, `advanced-${kind}-${item.id}`, item.name, { ...item, message: tip || undefined }, item.value,
            (value, cx) => change("connections", item.options.find(option => option.id === value).intent, cx), enabled, true));
          continue;
        }
        const selected = draft.edits.connections?.[kind]?.[item.id] ?? item.selected;
        list.child(uiCheckbox(`advanced-${kind}-${item.id}`, selected == null ? `${item.name} (unknown)` : item.name,
          selected === true, (_value, cx) => change("connections", { ...draft.edits.connections, [kind]: {
            ...draft.edits.connections?.[kind], [item.id]: !selected,
          } }, cx), enabled && item.editable === true).when(Boolean(tip), el => el.tooltip(tip)));
      }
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
