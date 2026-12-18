import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, terminals, machines, knownAgents, run, theme, shared, setShared, focused } from "herdr";
import { workspaceLaunchFolder, validateWorkspaceFolder } from "./workspace-actions.js";
import { configureChatSettings, chatSettingsBinding, ChatSettingsDraft, settingsButton, settingsToggle, settingsChoice, connectionSummary, openChatSettings } from "./chat-settings.js";
import { describeLegacyChatProfile } from "./chat-profile-binding.js";
import { formatProfileError } from "./profile-helpers.js";

let profileAdapter = null;
let dispatchNativeProfiles = false;
let advancedSettingsOpener = null;
const launchObservers = new Set();

export function registerChatLaunchObserver(listener) { launchObservers.add(listener); }

// The profile lane installs its implemented adapter here; no local substitute.
export function configureChatLauncher(adapter, options = {}) {
  profileAdapter = adapter;
  dispatchNativeProfiles = options.nativeDispatch === true;
  advancedSettingsOpener = typeof options.openAdvancedSettings === "function" ? options.openAdvancedSettings : null;
  configureChatSettings(options.settingsBinding);
}
export function hasLaunchProfileAdapter() { return profileAdapter !== null; }

function inheritedFolder(space) {
  const tab = space.tabs.find(t => t.active)?.id;
  const candidates = panes().filter(p => p.tab === tab);
  const selected = candidates.find(p => p.focused);
  if (selected) return selected.cwd ?? space.folder ?? "";
  const folders = new Set(candidates.map(p => p.cwd ?? space.folder ?? ""));
  return folders.size > 1 ? null : folders.values().next().value ?? space.folder ?? "";
}

export function captureChatLaunchContext(space) {
  const source = space.tabs.find(t => t.active)?.id ?? null, focus = focused();
  return Object.freeze({
    context: Object.freeze({ machine: space.machine ?? null, workspaceId: space.id }),
    source, focus: focus && Object.freeze({ ...focus }), name: space.name ?? space.id,
    folder: Object.freeze({ ...workspaceLaunchFolder(space, source) }),
    inheritedFolder: inheritedFolder(space),
  });
}

export function chatLaunchFolderArgs(captured, target) {
  if ("folder" in captured.folder) return { ...captured.folder };
  if (captured.inheritedFolder === null || inheritedFolder(target) !== captured.inheritedFolder)
    throw new Error("Inherited launch folder changed or cannot be verified. Reopen New chat; no chat was started.");
  // Omitting folder retains native follow/home fallback, including disappearance after dispatch.
  return {};
}

export function chatLaunchFocus(captured, target) {
  const now = focused();
  return target.active === true && (captured.source === null || target.tabs.some(t => t.id === captured.source && t.active)) &&
    (!captured.focus || ["space", "tab", "pane", "terminal", "shown", "agent"].every(key => captured.focus[key] === now?.[key]));
}

function button(id, label, action) {
  const t = theme();
  return h_flex().id(id).h(32).px(8).items_center().rounded(6).cursor_pointer()
    .hover(s => s.bg(t.hover)).on_click(action).child(label);
}

const ready = context => machines().some(m => m.name === context.machine && m.layout === "ready");
const launchKey = context => `erik-conversations.chat-launch.v1.${JSON.stringify([context.machine, context.workspaceId])}`;
const saving = new Set();
// The original service and prepared snapshot are transient proof, never shared state.
const launchProofs = new Map();
const nativeReceipts = new WeakMap();
const proofKey = (context, token) => JSON.stringify([context.machine, context.workspaceId, token]);
const nameKey = (context, tab) => `erik-conversations.chat-name.v1.${JSON.stringify([context.machine, context.workspaceId, tab])}`;
const remembranceFailure = "Chat created; profile remembrance failed. Staged preferences may not have been applied. Do not launch again.";
const proofLoss = "Chat created, but launch proof was lost after reload. Model and connection remembrance were skipped; staged preferences were not applied. Do not launch again.";
const ledgerFields = new Set(["schemaVersion", "status", "token", "title", "agentKey",
  "beforeTerminals", "before", "tab", "requiresProof", "error", "snapshot", "canonical"]);
function terminalBaseline() {
  const ids = [...new Set([...terminals().map(t => t.address), ...panes().map(p => p.terminal).filter(Boolean)])];
  return ids.length <= 512 && ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 512) ? ids : null;
}

export function verifyNativeProfileLaunch(snapshot, native) {
  const proof = nativeReceipts.get(snapshot);
  if (!proof || JSON.stringify(proof.native) !== JSON.stringify(native) ||
      !ready({ machine: snapshot.target.machine })) return false;
  const space = spaces().find(s => s.id === native.workspace && (s.machine ?? null) === native.machine);
  return Boolean(space?.tabs.some(t => t.id === native.tabId) &&
    panes().some(p => p.tab === native.tabId && p.terminal === proof.terminal) &&
    terminals().some(t => t.address === proof.terminal && t.created_ms === proof.created &&
      ["live", "running"].includes(t.state)));
}

function pendingLaunch(context) {
  const value = shared(launchKey(context));
  if (value == null) return null;
  if (value.schemaVersion !== 1 || typeof value.token !== "string" || !value.token.startsWith("Chat pending ") ||
      typeof value.title !== "string" || !Array.isArray(value.before) || !value.before.every(id => typeof id === "string") ||
      Object.keys(value).some(key => !ledgerFields.has(key)) ||
      (value.canonical !== undefined && typeof value.canonical !== "boolean") ||
      (value.requiresProof !== undefined && typeof value.requiresProof !== "boolean") ||
      (value.agentKey != null && typeof value.agentKey !== "string") ||
      (value.beforeTerminals != null && (!Array.isArray(value.beforeTerminals) ||
        !value.beforeTerminals.every(id => typeof id === "string"))) ||
      !["pending", "created", "completed", "remember-failed", "proof-lost"].includes(value.status) ||
      (value.status !== "pending" && typeof value.tab !== "string"))
    throw new Error("Unrecognized pending launch state. It was not overwritten; inspect it before starting another chat.");
  const safe = {
    schemaVersion: 1, status: value.status, token: value.token, title: value.title, before: value.before,
    requiresProof: value.requiresProof ?? Boolean(value.snapshot),
  };
  if (typeof value.tab === "string") safe.tab = value.tab;
  if (value.canonical !== undefined) safe.canonical = value.canonical;
  if (value.agentKey != null) safe.agentKey = value.agentKey;
  if (value.beforeTerminals != null) safe.beforeTerminals = value.beforeTerminals;
  if (value.status === "remember-failed") safe.error = remembranceFailure;
  if (value.status === "proof-lost") safe.error = proofLoss;
  if (JSON.stringify(value) !== JSON.stringify(safe)) setShared(launchKey(context), safe);
  return safe;
}

export function chatLaunchTitle(space, tab) {
  if (!profileAdapter) return null;
  const context = { machine: space.machine ?? null, workspaceId: space.id };
  const name = shared(nameKey(context, tab.id));
  if (name?.schemaVersion === 1 && typeof name.token === "string" && name.token.startsWith("Chat pending ") &&
      typeof name.title === "string" && tab.named && tab.name === name.token)
    return name.title || `Chat ${tab.index}`;
  try {
    const launch = pendingLaunch(context);
    if (launch?.tab === tab.id && tab.named && tab.name === launch.token)
      return launch.title || `Chat ${tab.index}`;
  } catch { /* Unknown bookkeeping must not hide an existing manual title. */ }
  return null;
}

export function chatLaunchWarning(space) {
  if (!profileAdapter && !launchProofs.size) return null;
  try {
    return pendingLaunch({ machine: space.machine ?? null, workspaceId: space.id })?.error ?? null;
  } catch { return null; }
}

export function reconcileChatLaunches(cx) {
  if (!profileAdapter && !launchProofs.size) return;
  for (const space of spaces()) {
    const context = { machine: space.machine ?? null, workspaceId: space.id };
    if (!ready(context)) continue;
    let launch;
    try { launch = pendingLaunch(context); } catch { continue; }
    if (!launch || !["pending", "created"].includes(launch.status)) continue;
    if (launch.status === "pending") {
      const matches = space.tabs.filter(t => !launch.before.includes(t.id) && t.named && t.name === launch.token);
      if (matches.length !== 1) continue;
      launch = { ...launch, status: "created", tab: matches[0].id };
      setShared(launchKey(context), launch);
      // This boundary proves a new tab, not its terminal or runtime.
      const receipt = Object.freeze({ ...context, tab: launch.tab, token: launch.token,
        title: launch.title, agentKey: launch.agentKey ?? null,
        beforeTerminals: Array.isArray(launch.beforeTerminals) ? Object.freeze([...launch.beforeTerminals]) : null });
      for (const listener of launchObservers) {
        try { listener(receipt); } catch { /* Optional display observers cannot fail a launch. */ }
      }
    }
    const tab = space.tabs.find(t => t.id === launch.tab);
    if (!tab) continue;
    const key = proofKey(context, launch.token), proof = launchProofs.get(key);
    if (launch.canonical) {
      // Keep native correlation immutable; a queued rename could overwrite a later manual name.
      if (shared(nameKey(context, tab.id)) == null)
        setShared(nameKey(context, tab.id), { schemaVersion: 1, token: launch.token, title: launch.title });
    } else if (tab.named && tab.name === launch.token) run("tab.rename", { id: tab.id, name: launch.title });
    if (!launch.requiresProof) {
      setShared(launchKey(context), { ...launch, status: "completed" });
      continue;
    }
    const identity = JSON.stringify([context.machine, context.workspaceId, tab.id, launch.token]);
    if (!proof) {
      setShared(launchKey(context), { ...launch, status: "proof-lost", error: proofLoss });
      continue;
    }
    let native;
    if (proof.canonical) {
      const candidates = panes().filter(p => p.tab === tab.id && p.terminal &&
        !launch.beforeTerminals?.includes(p.terminal));
      if (candidates.length !== 1) continue;
      const terminal = terminals().find(t => t.address === candidates[0].terminal &&
        ["live", "running"].includes(t.state) && Number.isSafeInteger(t.created_ms));
      if (!terminal) continue;
      native = { source: "native-reconciliation", status: "created",
        attemptId: proof.snapshot.attemptId, machine: context.machine,
        workspace: context.workspaceId, tabId: tab.id };
      nativeReceipts.set(proof.snapshot, { native, terminal: terminal.address, created: terminal.created_ms });
    }
    if (saving.has(identity)) continue;
    saving.add(identity);
    cx.spawn(async cx => {
      try {
        const result = await (proof.canonical
          ? proof.adapter.recordSuccessfulProfileLaunch({ snapshot: proof.snapshot, native })
          : proof.adapter.recordSuccessfulProfileLaunch(context, { launchId: identity, snapshot: proof.snapshot }));
        if (!result.ok) throw new Error(remembranceFailure);
        setShared(launchKey(context), { ...launch, status: "completed" });
      } catch {
        setShared(launchKey(context), { ...launch, status: "remember-failed",
          error: remembranceFailure });
      } finally {
        nativeReceipts.delete(proof.snapshot);
        saving.delete(identity); launchProofs.delete(key); cx.notify();
      }
    });
  }
}

export class ChatLauncher {
  constructor(space, cx) {
    this.captured = captureChatLaunchContext(space);
    this.context = this.captured.context;
    this.source = this.captured.source;
    this.workspaceName = space.name ?? space.id;
    this.adapter = profileAdapter;
    this.nativeDispatch = dispatchNativeProfiles;
    this.advancedSettingsOpener = advancedSettingsOpener;
    this.title = InputState.new({ value: "", placeholder: "Optional chat title" });
    this.agentKey = "copilot";
    this.rememberModel = true;
    const binding = chatSettingsBinding();
    if (binding) this.settings = new ChatSettingsDraft(this.captured, binding);
    this.summaryHandles = { mcp: cx.focus_handle(), plugins: cx.focus_handle() };
    this.state = "loading";
    this.choices = [];
    this.title.on("submit", (_e, cx) => this.submit(cx));
    cx.spawn(async cx => {
      try {
        this.choices = await knownAgents({ on: this.context.machine });
        const selection = this.settings ? await this.settings.initialize(this.adapter) :
          this.adapter ? await describeLegacyChatProfile(this.adapter, this.context) : {};
        if (!this.closed) Object.assign(this, selection);
        const launch = pendingLaunch(this.context);
        this.launch = launch;
        this.error = launch?.error ?? null;
        this.state = launch && ["pending", "created"].includes(launch.status) ? "dispatched" : "editing";
      } catch (error) {
        this.error = String(error.message ?? error);
        this.state = "editing";
      }
      if (!this.closed) cx.notify();
    });
  }

  close() {
    this.closed = true;
    this.finishSettings?.(null);
    this.title.release();
    this.settings?.close();
  }

  async refreshSettings() {
    const selection = await this.settings.refresh();
    if (!this.closed) Object.assign(this, selection);
  }

  target() {
    const space = spaces().find(s => s.id === this.context.workspaceId &&
      (s.machine ?? null) === this.context.machine);
    if (!space || !ready(this.context)) throw new Error("Target workspace or machine unavailable.");
    if (this.source && !space.tabs.some(t => t.id === this.source))
      throw new Error("Source chat no longer exists. Reopen New chat from the intended workspace.");
    return space;
  }

  openAdvanced(cx) {
    if (this.closed || this.state !== "editing" || this.openingAdvanced) return;
    if (this.settings && !this.settings.loading && this.settings.view) {
      this.openingAdvanced = true;
      return cx.spawn(async cx => {
        try {
          // Only the result crosses views; this task retains ownership of redraws.
          const draft = await new Promise(resolve => {
            this.finishSettings = resolve;
            openChatSettings(this.settings, captureChatLaunchContext, resolve);
          });
          if (!draft || this.closed || this.state !== "editing") return;
          this.captured = draft.captured;
          this.context = this.captured.context;
          this.source = this.captured.source;
          this.workspaceName = this.captured.name;
          const selection = await this.settings.apply(draft);
          if (!this.closed) Object.assign(this, selection);
          if (!this.closed) cx.notify();
        } finally {
          this.finishSettings = null;
          this.openingAdvanced = false;
        }
      });
    }
    if (!this.advancedSettingsOpener) {
      this.error = "Advanced settings unavailable: the separate editor is not connected.";
      cx.notify();
      return;
    }
    this.openingAdvanced = true;
    return cx.spawn(async cx => {
      try { await this.advancedSettingsOpener(this.context); }
      catch (error) { this.error = `Advanced settings unavailable: ${error.message ?? error}`; }
      finally {
        this.openingAdvanced = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  submit(cx) {
    if (this.closed || this.state !== "editing") return;
    this.state = "validating";
    this.error = null;
    const title = this.title.value().trim();
    const key = this.agentKey, rememberModel = this.rememberModel;
    return cx.spawn(async cx => {
      try {
        if (this.settings && !this.nativeDispatch) throw new Error("Settings launch integration pending. No chat was started.");
        this.target();
        const pending = pendingLaunch(this.context);
        if (pending && ["pending", "created"].includes(pending.status))
          throw new Error("Creation pending — do not retry. Native confirmation required.");
        if (!this.settings && !rememberModel)
          throw new Error("Model-only Remember changes await the revised profile contract. Connections remember independently; no chat was started.");
        let prepared = null;
        if (this.settings) {
          if (this.settings.loading || this.settings.error || !this.settings.view)
            throw new Error(this.settings.error ?? "Wait for setup discovery before starting a chat.");
          const result = await this.settings.binding.prepareLaunch(this.captured,
            { ...this.settings.edits, rememberModel }, this.settings);
          if (!result.ok) throw new Error(formatProfileError(result));
          prepared = result.value;
          if (prepared.snapshot?.version !== 1 || prepared.native?.space !== this.context.workspaceId ||
              !Array.isArray(prepared.argv) || !prepared.argv.every(arg => typeof arg === "string"))
            throw new Error("Profile adapter returned an invalid prepared launch.");
          const capturedFolder = "folder" in this.captured.folder
            ? this.captured.folder.folder : this.captured.inheritedFolder;
          if (prepared.native.folder !== capturedFolder)
            throw new Error("Launch folder changed. Reopen New chat; no chat was started.");
        } else if (key !== "shell") {
          if (!this.choices.some(agent => agent.key === key && agent.installed))
            throw new Error("Selected agent is not installed on the target machine.");
          if (!this.adapter || !this.description) throw new Error("Profile integration pending. Agent launch unavailable.");
          const result = await this.adapter.prepareProfileLaunch(this.context, { agentKey: key });
          if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
          prepared = result.value;
          if (prepared.schemaVersion !== 1 || !Array.isArray(prepared.argv) || !prepared.argv.length ||
              !prepared.argv.every(arg => typeof arg === "string") || !prepared.snapshot)
            throw new Error("Profile adapter returned an invalid prepared launch.");
        }
        const requested = this.captured.folder;
        if ("folder" in requested) await validateWorkspaceFolder(requested.folder, this.context.machine);
        if (this.closed) return;
        const target = this.target();
        const outstanding = pendingLaunch(this.context);
        if (outstanding && ["pending", "created"].includes(outstanding.status))
          throw new Error("Creation pending — do not retry. Native confirmation required.");
        const folder = chatLaunchFolderArgs(this.captured, target);
        const focus = chatLaunchFocus(this.captured, target);
        const beforeTerminals = terminalBaseline();
        if (this.settings && beforeTerminals === null)
          throw new Error("Terminal identities are unavailable. No chat was started.");
        this.launch = {
          schemaVersion: 1, status: "pending",
          token: `Chat pending ${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          title, agentKey: key, beforeTerminals,
          requiresProof: prepared !== null, before: target.tabs.map(t => t.id),
          ...(this.settings ? { canonical: true } : {}),
        };
        setShared(launchKey(this.context), this.launch);
        if (prepared) launchProofs.set(proofKey(this.context, this.launch.token),
          { adapter: this.settings?.binding ?? this.adapter, snapshot: prepared.snapshot, canonical: Boolean(this.settings) });
        this.state = "dispatched";
        run("tab.new", { space: this.context.workspaceId, ...(prepared?.argv.length ? { argv: prepared.argv } : {}),
          ...folder,
          name: this.launch.token, focus });
      } catch (error) {
        this.error = String(error.message ?? error);
        // A thrown dispatch may still have reached the native host.
        if (this.state !== "dispatched") this.state = "editing";
      }
      if (!this.closed) cx.notify();
    });
  }

  reconcile(cx) {
    if (this.state !== "dispatched") return;
    const launch = pendingLaunch(this.context);
    if (launch && ["completed", "remember-failed", "proof-lost"].includes(launch.status)) {
      this.state = "created";
      this.error = launch.error ?? null;
    }
  }

  render(cx) {
    const t = theme();
    if (this.settings) return this.renderSettings(cx);
    const agent = this.choices.find(choice => choice.key === this.agentKey);
    const form = v_flex().flex_none().p(10).gap(7).rounded(8).bg(t.background)
      .child("Title (optional)")
      .child(Input.new(this.title).h(32))
      .child(h_flex().items_center().justify_between().gap(8)
        .tooltip(`Machine: ${this.context.machine ?? "Local"}`)
        .child(`Agent: ${agent?.name ?? this.agentKey}`)
        .child(`Project: ${this.workspaceName}`))
      .child(h_flex().items_center().flex_wrap().gap(8)
        .child("Model: unavailable — account catalog pending")
        .child("Reasoning: unavailable — model capabilities pending")
        .child(button("chat-remember-model", `Remember model: ${this.rememberModel ? "On" : "Off"}`, (_e, cx) => {
          if (this.state !== "editing") return;
          this.rememberModel = !this.rememberModel; cx.notify();
        }).tooltip("Remember this model and dependent reasoning only. Connections remember independently by default through the profile engine; revised persistence contract pending.")))
      .child(h_flex().items_center().gap(8)
        .child("Connected MCPs: unavailable")
        .child("Plugins: unavailable")
        .tooltip("Connected names unavailable until the revised profile summary contract is finalized. Connections remember independently by default through the profile engine."));
    if (!this.adapter) form.child("Profile integration pending. Agent launch unavailable.");
    if (this.agentKey === "shell") form.child("Terminal setup remembering awaits the profile contract.");
    if (this.error) form.child(this.error);
    return form.child("Model controls and independent connection remembrance await the revised profile contract.")
      .child(this.state === "loading" ? "Checking setup..." : this.state === "validating" ? "Validating..." :
        this.state === "dispatched" ? "Creation pending — do not retry. Native confirmation required." :
        this.state === "created" ? "Chat created" : "Review setup")
      .child(h_flex().items_center().justify_between().gap(8)
        .child(button("chat-advanced-settings", "Advanced settings", (_e, cx) => this.openAdvanced(cx))
          .tooltip(this.advancedSettingsOpener ? "Open the separate settings editor" : "Separate editor unavailable — integration pending"))
        .child(h_flex().items_center().gap(8)
          .child(button("chat-cancel", "Cancel", (_e, cx) => { this.close(); cx.notify(); }))
          .child(button("chat-submit", "Start chat", (_e, cx) => this.submit(cx)))));
  }

  renderSettings(cx) {
    const t = theme(), draft = this.settings, view = draft.view;
    const editing = this.state === "editing" && !draft.loading;
    const form = v_flex().id("chat-setup").flex_none().max_w(440).p(8).gap(5).rounded(6)
      .bg(t.background).text_color(t.foreground).text_size(13).overflow_y_scrollbar()
      .child("Title (optional)").child(Input.new(this.title).h(34))
      .child(h_flex().justify_between().gap(8)
        .child(`Agent: ${view?.agent?.label ?? this.choices.find(a => a.key === this.agentKey)?.name ?? this.agentKey}`)
        .child(`Project: ${this.workspaceName}`))
      .child(h_flex().flex_wrap().gap(5)
        .child(settingsChoice(draft, "chat-model", "Model", editing ? view?.model : null,
          draft.edits.model ?? view?.model?.value, (value, cx) => draft.change("model", value, cx), cx))
        .child(settingsChoice(draft, "chat-reasoning", "Reasoning", editing ? view?.reasoning : null,
          draft.edits.reasoning ?? view?.reasoning?.value, (value, cx) => draft.change("reasoning", value, cx), cx))
        .child(settingsToggle("chat-remember-model", "Remember model", this.rememberModel, (value, cx) => {
          this.rememberModel = value;
          draft.edits.rememberModel = this.rememberModel; cx.notify();
        }, editing).tooltip("Model and reasoning only. Connections remember independently after confirmed creation.")))
      .child(h_flex().flex_wrap().gap(5)
        .child(connectionSummary("mcp", view?.connections?.mcp, this.summaryHandles.mcp, cx))
        .child(connectionSummary("plugins", view?.connections?.plugins, this.summaryHandles.plugins, cx)));
    for (const category of Object.values(view?.connections ?? {}))
      if (category.message) form.child(category.message);
    for (const warning of view?.warnings ?? []) form.child(warning);
    if (draft.error || this.error) form.child(draft.error ?? this.error);
    if (draft.error || [view?.model, view?.reasoning, ...Object.values(view?.connections ?? {})]
      .some(field => field?.state && !["ready", "unsupported"].includes(field.state)))
      form.child(settingsButton("chat-settings-retry", "Retry discovery", cx =>
        cx.spawn(async cx => { await this.refreshSettings(); if (!this.closed) cx.notify(); }), cx, editing));
    if (draft.loading) form.child("Checking setup…");
    form.child(!this.nativeDispatch ? "Settings launch integration pending. No chat was started." :
      this.state === "dispatched" ? "Creation pending - do not retry. Waiting for native confirmation." :
      this.state === "created" ? "Chat created" : this.state === "validating" ? "Validating..." : "Review setup");
    return form.child(h_flex().flex_wrap().gap(5).justify_between()
      .child(settingsButton("chat-advanced-settings", "Advanced settings", cx => this.openAdvanced(cx), cx, editing))
      .child(settingsButton("chat-cancel", "Cancel", cx => { this.close(); cx.notify(); }, cx))
      .child(settingsButton("chat-submit", "Start chat", cx => this.submit(cx), cx, editing)));
  }
}
