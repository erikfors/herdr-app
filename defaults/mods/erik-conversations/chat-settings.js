import { h_flex, v_flex, Checkbox } from "gpui-base";
import { theme, openOverlay, closeOverlay, spaces, knownAgents } from "herdr";

// UI-only projection boundary, NOT the producer's profile schema.
// The canonical bridge remains opt-in; production dispatch is disconnected.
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

export function settingsButton(id, label, action, cx, enabled = true) {
  const t = theme();
  return h_flex().id(id).h(28).px(7).gap(4).items_center().rounded(5)
    .text_color(enabled ? t.foreground : t.muted)
    .role("button").accessibility_label(label).tab_index(0).on_key_down((e, cx) => {
      if (enabled && ["enter", "space"].includes(e.key)) { action(cx); cx.stop_propagation(); }
    })
    .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
    .on_click((_e, cx) => { if (enabled) return action(cx); }).child(label);
}

export function settingsToggle(id, label, checked, action, enabled = true) {
  const t = theme();
  return h_flex().items_center().child(Checkbox.new(id).h(28).px(7).rounded(5).checked(checked).disabled(!enabled)
    .text_color(enabled ? t.foreground : t.muted).tab_index(0).accessibility_label(label)
    .on_change(action).child(`${checked ? "☑" : "☐"} ${label}`));
}

export function settingsChoice(owner, id, label, field, value, change, cx) {
  const box = v_flex().gap(2).min_w(0);
  const enabled = field?.state !== "loading" && field?.disabled !== true &&
    Boolean(field?.options?.some(option => option.disabled !== true));
  box.child(settingsButton(id, `${label}: ${field?.options?.find(o => o.id === value)?.label ?? field?.label ?? "unavailable"}`,
    cx => { owner.picker = owner.picker === id ? null : id; cx.notify(); }, cx, enabled)
    .tooltip(field?.provenance ?? field?.message ?? label));
  if (owner.picker === id && enabled) field.options.forEach((option, index) =>
    box.child(settingsButton(`${id}-option-${index}`, `${option.label}${option.message ? ` · ${option.message}` : ""}`, cx => {
      owner.picker = null; return change(option.id, cx);
    }, cx, option.disabled !== true)));
  if (field?.message) box.child(field.message);
  else if (field?.state && field.state !== "ready") box.child(`${label}: ${field.state}`);
  return box;
}

export function connectionSummary(kind, category, handle, cx) {
  const t = theme();
  const label = kind === "mcp" ? "MCPs" : "Plugins";
  const known = category?.state === "ready" && Array.isArray(category.items);
  const unknown = known && category.items.some(item => typeof item.selected !== "boolean");
  const selected = known ? category.items.filter(item => item.selected) : [];
  const names = known || category?.items?.length ? category.items.filter(item => category.counts || item.selected || typeof item.selected !== "boolean")
    .map(item => category.counts ? `${item.name} (${item.status})` :
      `${item.name}${typeof item.selected !== "boolean" ? " (unknown)" : ""}`).join(", ") || "None selected" :
    category?.message ?? "Discovery unavailable";
  const count = known && category.counts
    ? `${selected.length} selected${unknown ? " + unknown" : ""} · ${category.counts.detected ?? "unknown"} detected`
    : unknown ? "unknown" : known ? `${selected.length} selected` : category?.state ?? "unavailable";
  return v_flex().id(`chat-summary-${kind}`).min_w(0).h(28).px(7).rounded(5).overflow_hidden()
    .role("button").tab_index(0).track_focus(handle).cursor_pointer()
    .hover(style => style.bg(t.hover)).focus(style => style.h_auto().bg(t.hover))
    .on_click(() => handle.focus())
    .on_key_down((e, cx) => {
      if (["enter", "space"].includes(e.key)) { handle.focus(); cx.stop_propagation(); }
    })
    .tooltip(`${names}. Configured state / requested per-chat intent; not policy clearance or a live health check.`)
    .accessibility_label(`${label}: ${names}. Configured state / requested per-chat intent; not policy clearance or a live health check.`)
    .child(h_flex().h(28).flex_none().items_center()
      .child(`${label}: ${count}`))
    .child(names);
}

export class ChatSettingsDraft {
  constructor(captured, binding) {
    this.captured = captured;
    this.binding = binding;
    this.edits = binding.protocol === "launch-profile-v1" ? {} : { rememberModel: true };
    this.view = null;
    this.revision = 0;
  }
  async refresh() {
    const revision = ++this.revision;
    this.loading = true;
    this.error = null;
    try {
      const view = await this.binding.describe(this.captured, clone(this.edits), this);
      if (revision !== this.revision || this.closed) return;
      this.view = view;
      if (this.binding.protocol === "launch-profile-v1" && !Object.hasOwn(this.edits, "rememberModel"))
        this.edits.rememberModel = view.rememberModel;
    } catch (error) {
      if (revision === this.revision && !this.closed) {
        this.view = null;
        this.error = String(error.message ?? error);
      }
    } finally { if (revision === this.revision) this.loading = false; }
  }
  change(field, value, cx) {
    if (this.closed || this.loading) return;
    this.edits[field] = value;
    return cx.spawn(async cx => { await this.refresh(); cx.notify(); });
  }
  close() {
    this.closed = true; ++this.revision;
    if (this.editorId) editors.delete(this.editorId);
  }
}

export function openChatSettings(draft, recapture, apply) {
  if (draft.editorId || draft.closed) return draft.editorId;
  const id = `chat-settings-${++nextEditor}`;
  draft.editorId = id;
  editors.set(id, { draft, recapture, apply });
  openOverlay({ mod: "erik-conversations", kind: "dialog", width: 440, height: 520,
    props: { chatSettings: id } });
  return id;
}

export class ChatSettingsEditor {
  constructor(options, cx) {
    this.options = options;
    this.entry = editors.get(options.chatSettings);
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (!this.entry) return;
    this.draft = new ChatSettingsDraft(this.entry.draft.captured, this.entry.draft.binding);
    this.draft.edits = clone(this.entry.draft.edits);
    this.draft.view = clone(this.entry.draft.view);
    this.fields = new Set(writableGroups(this.draft.view, ["agent", "autopilot", "connections"]));
    const canonical = this.draft.binding.protocol === "launch-profile-v1";
    if (canonical) this.draft.loading = true;
    cx.spawn(async cx => {
      await Promise.all([this.refreshAgents(), ...(canonical ? [this.draft.refresh()] : [])]);
      if (!this.closed) cx.notify();
    });
  }
  async refreshAgents() {
    this.agents = [];
    try { this.agents = await knownAgents({ on: this.draft.captured.context.machine }); }
    catch (error) { this.error = `Agent discovery failed: ${error.message ?? error}`; }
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
      if (!space) throw new Error("Project unavailable.");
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
  save(cx) {
    if (this.closed || this.entry?.draft.closed || this.busy || this.draft.loading || this.draft.error || !this.draft.view) return;
    const fields = writableGroups(this.draft.view, this.fields);
    if (!fields.length) return;
    const scope = this.saveScope();
    this.busy = true; this.error = null; this.saved = false;
    return cx.spawn(async cx => {
      try {
        if (!this.draft.binding.saveProjectDefaults) throw new Error("Project defaults integration pending.");
        const result = await this.draft.binding.saveProjectDefaults(this.draft.captured,
          clone(this.draft.edits), fields, this.draft);
        if (!result?.ok) throw new Error(result?.message
          ? `${result.field ? `${result.field}: ` : ""}${result.message}${result.remedy ? ` ${result.remedy}` : ""}`
          : result?.errors?.map(e => `${e.field ? `${e.field}: ` : ""}${e.message}`).join("\n") || "Project defaults were not saved.");
        if (!this.closed && scope === this.saveScope()) this.saved = scope;
      } catch (error) { if (!this.closed) this.error = String(error.message ?? error); }
      finally { this.busy = false; if (!this.closed) cx.notify(); }
    });
  }
  render(cx) {
    const t = theme();
    const form = v_flex().id("chat-settings-editor").size_full().p(10).gap(6).bg(t.popover)
      .text_size(13).text_color(t.foreground).overflow_y_scrollbar().track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && !this.busy) { this.dismiss(); cx.stop_propagation(); }
      }).child("Advanced settings");
    if (!this.entry || this.entry.draft.closed) return form.child("Settings draft expired. Reopen Advanced settings.");
    const draft = this.draft, view = draft.view, enabled = !this.busy && !draft.loading;
    const saveEnabled = enabled && !draft.error && writableGroups(view, this.fields).length > 0;
    const change = (field, value, cx) => { if (enabled) return draft.change(field, value, cx); };
    form.child(settingsChoice(this, "advanced-agent", "Agent", {
      state: enabled ? "ready" : "loading",
      options: [...(this.agents ?? []).filter(a => a.installed && a.key !== "shell")
        .map(a => ({ id: a.key, label: a.name ?? a.key })), { id: "shell", label: "Terminal" }],
    }, draft.edits.agent ?? view?.agent?.value, (value, cx) => change("agent", value, cx), cx));
    form.child(settingsChoice(this, "advanced-project", "Project", {
      state: enabled ? "ready" : "loading", options: spaces().map(s => ({ id: s.id, label: s.name ?? s.id })),
    }, draft.captured.context.workspaceId, (value, cx) => this.changeProject(value, cx), cx));
    const autopilot = draft.edits.autopilot ?? view?.autopilot?.value;
    form.child(settingsToggle("advanced-autopilot", `Autopilot: ${autopilot === true ? "On" : autopilot === false ? "Off" : autopilot === null ? "Inherited" : "unknown"}`,
      autopilot === true, (value, cx) => draft.change("autopilot", value, cx),
      enabled && view?.autopilot?.supported === true).tooltip("Native mode; does not bypass permission policy."));
    if (view?.autopilot?.supported !== true) form.child(view?.autopilot?.message ?? "Autopilot unsupported or unavailable.");
    form.child(settingsButton("advanced-connections", "Change connections", cx => {
      this.connectionsOpen = !this.connectionsOpen; cx.notify();
    }, cx, enabled));
    for (const [kind, category] of Object.entries(view?.connections ?? {})) {
      if (category.message || category.state !== "ready") form.child(`${kind}: ${category.message ?? category.state}`);
      if (this.connectionsOpen && category.inheritSupported)
        form.child(settingsButton("advanced-connections-inherit", "Inherit runtime connections", cx =>
          change("connections", null, cx), cx, enabled));
      if (this.connectionsOpen && category.builtins)
        form.child(settingsChoice(this, "advanced-builtins", "Built-in MCPs", category.builtins,
          category.builtins.value, (value, cx) =>
            change("connections", category.builtins.options.find(option => option.id === value).intent, cx), cx));
      for (const item of category.items ?? []) {
        if (item.message || item.editable !== true && item.status)
          form.child(`${item.name}: ${item.message ?? item.status}`);
        if (!this.connectionsOpen) continue;
        if (item.options) {
          form.child(settingsChoice(this, `advanced-${kind}-${item.id}`, `${item.name} · ${item.source}`, item,
            item.value, (value, cx) => change("connections", item.options.find(option => option.id === value).intent, cx), cx));
          continue;
        }
        const selected = draft.edits.connections?.[kind]?.[item.id] ?? item.selected;
        form.child(settingsButton(`advanced-${kind}-${item.id}`,
          `${item.name} · ${item.source ?? "unknown source"} · ${selected == null ? "unknown" : selected ? "selected" : "not selected"}${item.status ? ` · ${item.status}` : ""}`,
          cx => change("connections", { ...draft.edits.connections, [kind]: {
            ...draft.edits.connections?.[kind], [item.id]: !selected,
          } }, cx), cx, enabled && item.editable === true));
      }
    }
    for (const warning of view?.warnings ?? []) form.child(warning);
    if (draft.error || this.error) form.child(draft.error ?? this.error);
    if (draft.error) form.child(settingsButton("advanced-retry", "Retry discovery", cx =>
      cx.spawn(async cx => { await draft.refresh(); cx.notify(); }), cx, enabled));
    form.child(`Save defaults for project: ${draft.captured.name}`);
    if (view?.defaults?.message) form.child(view.defaults.message);
    for (const [field, label] of [["agent", "Agent"], ["autopilot", "Autopilot"], ["connections", "Connections"], ["model", "Model and reasoning"]]) {
      const supported = writableGroups(view, [field]).length > 0;
      form.child(settingsToggle(`advanced-save-${field}`, label, supported && this.fields.has(field), (value, cx) => {
        if (value) this.fields.add(field); else this.fields.delete(field);
        cx.notify();
      }, enabled && !draft.error && supported));
    }
    if (this.saved && this.saved === this.saveScope())
      form.child("Project defaults saved. Cancel will not undo this save.");
    return form.child(settingsButton("advanced-save", this.busy ? "Saving…" : "Save project defaults", cx => this.save(cx), cx, saveEnabled))
      .child(h_flex().gap(6)
        .child(settingsButton("advanced-cancel", "Cancel", () => this.dismiss(), cx, !this.busy))
        .child(settingsButton("advanced-apply", "Apply to this chat", () => {
          if (draft.error || !draft.view) return;
          this.entry.apply(draft);
          this.dismiss();
        }, cx, enabled)));
  }
}
