import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, terminals, machines, knownAgents, run, theme, shared, setShared, focused, openOverlay, closeOverlay, layout, settings, notify } from "herdr";
import { workspaceLaunchFolder, validateWorkspaceFolder } from "./workspace-actions.js";
import { configureChatSettings, chatSettingsBinding, ChatSettingsDraft, openChatSettings, advancedWidth } from "./chat-settings.js";
import { uiButton, uiCheckbox, uiDropdown, uiLabel, uiError, uiWindow, uiFooter, uiSection } from "./ui.js";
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

const ready = context => machines().some(m => m.name === context.machine && m.layout === "ready");
const launchKey = context => `erik-conversations.chat-launch.v1.${JSON.stringify([context.machine, context.workspaceId])}`;
const saving = new Set();
// The original service and prepared snapshot are transient proof, never shared state.
const launchProofs = new Map();
const nativeReceipts = new WeakMap();
const proofKey = (context, token) => JSON.stringify([context.machine, context.workspaceId, token]);
const nameKey = (context, tab) => `erik-conversations.chat-name.v1.${JSON.stringify([context.machine, context.workspaceId, tab])}`;
const remembranceFailure = "Chat started, but its model choice wasn't saved.";
const proofLoss = "Chat started, but its setup wasn't saved after the restart.";
const warnOnce = title => { try { notify({ title, level: "warning" }); } catch { /* Toasts are best effort. */ } };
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

// A started chat's tab keeps its "Chat pending" placeholder only while the launch is in flight;
// after that it takes the chat's title (or none), so every view of the tab shows a real name.
// The list shows the old name for a few redraws after the rename, so each tab is renamed once.
const settled = new Set();
function settleChatNames(space, context, launch) {
  for (const tab of space.tabs) {
    if (!tab.named || !tab.name.startsWith("Chat pending ") || settled.has(tab.id)) continue;
    if (launch?.tab === tab.id && ["pending", "created"].includes(launch.status)) continue;
    const name = shared(nameKey(context, tab.id));
    if (name?.schemaVersion === 1 && name.token === tab.name && typeof name.title === "string") {
      settled.add(tab.id);
      run("tab.rename", { id: tab.id, name: name.title });
    }
  }
}

// The layout runs a copy of the mod in each of its blocks; only the list block calls this.
export function settleChatPlaceholders() {
  if (!profileAdapter && !launchProofs.size) return;
  for (const space of spaces()) {
    const context = { machine: space.machine ?? null, workspaceId: space.id };
    if (!ready(context)) continue;
    let launch;
    try { launch = pendingLaunch(context); } catch { launch = undefined; }
    settleChatNames(space, context, launch);
  }
}

export function reconcileChatLaunches(cx) {
  if (!profileAdapter && !launchProofs.size) return;
  for (const space of spaces()) {
    const context = { machine: space.machine ?? null, workspaceId: space.id };
    if (!ready(context)) continue;
    let launch;
    try { launch = pendingLaunch(context); } catch { launch = undefined; }
    if (launch === undefined) continue;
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
      warnOnce(proofLoss);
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
        warnOnce(remembranceFailure);
      } finally {
        nativeReceipts.delete(proof.snapshot);
        saving.delete(identity); launchProofs.delete(key); cx.notify();
      }
    });
  }
}

// Where the New chat window goes: right of the chat list, a little left of
// centre in the space that remains, so the list stays visible.
const launcherWidth = 460;
function listRight(node, mod) {
  if (!node || node.hidden) return null;
  if (node.type === "block")
    return node.content?.mod === mod && !node.content?.props?.part && Number.isFinite(node.size?.px) ? node.size.px : null;
  const children = (node.children ?? []).filter(child => !child.hidden);
  if (node.type !== "row") {
    for (const child of children) { const found = listRight(child, mod); if (found != null) return found; }
    return null;
  }
  let offset = 0;
  for (const child of children) {
    const found = listRight(child, mod);
    if (found != null) return offset + found;
    if (!Number.isFinite(child.size?.px)) return null;
    offset += child.size.px + (node.divider?.width ?? 0);
  }
  return null;
}

// Windows size to their content; these are their usual heights, for centring.
const launcherHeight = 360, advancedHeight = 600;
const centredY = (viewport, height, zoom) => Math.round(Math.max(16 * zoom, (viewport.height - height * zoom) / 2));

export function newChatPlacement(mod) {
  const zoom = settings()?.zoom ?? 1;
  const viewport = globalThis.window?.viewport_size?.();
  const right = listRight(layout(), mod);
  if (!viewport || right == null) return { width: launcherWidth };
  const left = right * zoom, free = viewport.width - left, width = launcherWidth * zoom;
  if (free < width + 32 * zoom) return { width: launcherWidth };
  return { width: launcherWidth, at: {
    x: Math.round(left + Math.max(24 * zoom, (free - width) * 0.4)),
    y: centredY(viewport, launcherHeight, zoom),
  } };
}

const launchers = new Map();
let openLauncher = null;

// Opening again while it is open closes it, like a toggle.
export function openNewChat(mod, space) {
  if (openLauncher && launchers.has(openLauncher)) {
    const overlay = launchers.get(openLauncher).overlay;
    launchers.delete(openLauncher);
    openLauncher = null;
    if (overlay) return closeOverlay(overlay);
  }
  const id = `new-chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const placement = newChatPlacement(mod);
  launchers.set(id, { captured: captureChatLaunchContext(space), overlay: null, placement, mod });
  openLauncher = id;
  return openOverlay({ mod, kind: "window", frame: "none", ...placement, props: { newChat: id } });
}

// Advanced settings goes right of the New chat box, else left of it, else over it;
// never over the chat list. Like the box, it centres on its usual height.
function advancedPlacement(placement, mod) {
  const viewport = globalThis.window?.viewport_size?.();
  const list = listRight(layout(), mod);
  if (!placement?.at || !viewport || list == null) return {};
  const zoom = settings()?.zoom ?? 1, gap = 12 * zoom, width = advancedWidth * zoom;
  const y = centredY(viewport, advancedHeight, zoom);
  const right = placement.at.x + launcherWidth * zoom + gap;
  if (right + width <= viewport.width) return { at: { x: Math.round(right), y } };
  const left = placement.at.x - gap - width;
  if (left >= list * zoom + gap) return { at: { x: Math.round(left), y } };
  return { at: { x: Math.round(Math.max(list * zoom + gap, viewport.width - width - gap)), y } };
}

export function newChatEntry(id, overlay) {
  const entry = launchers.get(id);
  if (entry) entry.overlay = overlay;
  return entry ?? null;
}

// The open New chat box, if any, so commands can reach it.
export function currentNewChat() {
  return openLauncher ? launchers.get(openLauncher)?.launcher ?? null : null;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
function connectionLine(view) {
  const parts = [], tips = [];
  for (const [kind, word, title] of [["mcp", "MCP", "MCPs"]]) {
    const category = view?.connections?.[kind];
    if (!category) continue;
    const items = Array.isArray(category.items) ? category.items : [];
    const ready = category.state === "ready" && Array.isArray(category.items);
    const on = items.filter(item => item.selected === true).length;
    const unknown = items.some(item => typeof item.selected !== "boolean");
    parts.push(!ready ? `${title} unavailable` : on === 0 && unknown ? `${title} unknown`
      : `${plural(on, word)}${unknown ? " + unknown" : ""}`);
    const names = items.map(item => `${item.name}${item.selected === true ? "" : item.selected === false ? " (off)" : " (unknown)"}${item.status ? ` · ${item.status}` : ""}`);
    tips.push([`${title}: ${names.join(", ") || (ready ? "none" : category.state ?? "unavailable")}`, category.message].filter(Boolean).join("\n"));
  }
  if (!parts.length) return { text: "Connections unavailable", tip: "Connections could not be read." };
  return { text: parts.join(" · "), tip: tips.join("\n") };
}

export class ChatLauncher {
  constructor(entry, cx, overlay = null) {
    this.captured = entry.captured;
    this.context = this.captured.context;
    this.source = this.captured.source;
    this.workspaceName = this.captured.name;
    this.overlay = overlay;
    entry.launcher = this;
    this.placement = entry.placement ?? {};
    this.mod = entry.mod;
    this.adapter = profileAdapter;
    this.nativeDispatch = dispatchNativeProfiles;
    this.advancedSettingsOpener = advancedSettingsOpener;
    this.title = InputState.new({ value: "", placeholder: "Chat title (optional)" });
    this.title.focus();
    this.agentKey = "copilot";
    this.rememberModel = true;
    const binding = chatSettingsBinding();
    if (binding) this.settings = new ChatSettingsDraft(this.captured, binding);
    this.state = "loading";
    this.choices = [];
    this.title.on("submit", (_e, cx) => this.submit(cx));
    cx.spawn(async cx => {
      const agents = Promise.resolve().then(() => knownAgents({ on: this.context.machine })).catch(() => []);
      // The setup is read while the agent list loads.
      const setup = this.settings ? this.settings.initialize(this.adapter) : null;
      this.choices = await agents;
      try {
        const selection = setup ? await setup :
          this.adapter ? await describeLegacyChatProfile(this.adapter, this.context) : {};
        if (!this.closed) Object.assign(this, selection);
        const launch = pendingLaunch(this.context);
        this.launch = launch;
        this.state = launch && ["pending", "created"].includes(launch.status) ? "dispatched" : "editing";
        if (this.state === "dispatched") this.error = "A chat is still starting. Try again in a moment.";
      } catch (error) {
        this.error = String(error.message ?? error);
        this.state = "editing";
      }
      if (!this.closed) cx.notify();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of launchers) if (entry.overlay === this.overlay) {
      launchers.delete(id);
      if (openLauncher === id) openLauncher = null;
    }
    this.finishSettings?.(null);
    this.title.release();
    this.settings?.close();
  }

  dismiss(cx) {
    const overlay = this.overlay;
    this.close();
    if (overlay) closeOverlay(overlay);
    cx?.notify();
  }

  async refreshSettings() {
    const selection = await this.settings.refresh();
    if (!this.closed) Object.assign(this, selection);
  }

  target() {
    const space = spaces().find(s => s.id === this.context.workspaceId &&
      (s.machine ?? null) === this.context.machine);
    if (!space || !ready(this.context)) throw new Error("This workspace isn't connected right now.");
    if (this.source && !space.tabs.some(t => t.id === this.source))
      throw new Error("The chat you started from was closed. Open New chat again.");
    return space;
  }

  openAdvanced(cx) {
    if (this.closed || this.state !== "editing") return;
    if (this.settings) {
      if (this.settings.loading) return;
      // Opening again replaces any earlier window, which then reports null.
      const opening = this.advancedOpening = (this.advancedOpening ?? 0) + 1;
      return cx.spawn(async cx => {
        // Only the result crosses views; this task retains ownership of redraws.
        const draft = await new Promise(resolve => {
          this.finishSettings = resolve;
          openChatSettings(this.settings, captureChatLaunchContext, resolve, advancedPlacement(this.placement, this.mod));
        });
        if (opening === this.advancedOpening) this.finishSettings = null;
        if (!draft || this.closed || this.state !== "editing") return;
        this.captured = draft.captured;
        this.context = this.captured.context;
        this.source = this.captured.source;
        this.workspaceName = this.captured.name;
        const applying = this.settings.apply(draft);
        cx.notify();
        const selection = await applying;
        if (!this.closed) Object.assign(this, selection);
        if (!this.closed) cx.notify();
      });
    }
    if (this.openingAdvanced) return;
    if (!this.advancedSettingsOpener) {
      this.error = "Advanced settings aren't available.";
      cx.notify();
      return;
    }
    this.openingAdvanced = true;
    return cx.spawn(async cx => {
      try { await this.advancedSettingsOpener(this.context); }
      catch (error) { this.error = `Advanced settings failed: ${error.message ?? error}`; }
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
        if (this.settings && !this.nativeDispatch) throw new Error("Starting chats isn't connected in this build.");
        this.target();
        const pending = pendingLaunch(this.context);
        if (pending && ["pending", "created"].includes(pending.status))
          throw new Error("A chat is still starting. Try again in a moment.");
        if (!this.settings && !rememberModel)
          throw new Error("Turning off Remember model isn't supported here.");
        let prepared = null;
        if (this.settings) {
          if (this.settings.loading || this.settings.error || !this.settings.view)
            throw new Error(this.settings.error ?? "Still loading. Try again in a moment.");
          let result = await this.settings.binding.prepareLaunch(this.captured,
            { ...this.settings.edits, rememberModel }, this.settings);
          // The setup went out of date (saved defaults, an agent update): read it again once.
          if (!result.ok && String(result.code).startsWith("stale-") && !this.closed) {
            await this.settings.refresh();
            if (this.settings.error || !this.settings.view) throw new Error(this.settings.error ?? formatProfileError(result));
            result = await this.settings.binding.prepareLaunch(this.captured,
              { ...this.settings.edits, rememberModel }, this.settings);
          }
          if (!result.ok) throw new Error(formatProfileError(result));
          prepared = result.value;
          if (prepared.snapshot?.version !== 1 || prepared.native?.space !== this.context.workspaceId ||
              !Array.isArray(prepared.argv) || !prepared.argv.every(arg => typeof arg === "string"))
            throw new Error("The chat setup came back invalid. No chat was started.");
          const capturedFolder = "folder" in this.captured.folder
            ? this.captured.folder.folder : this.captured.inheritedFolder;
          if (prepared.native.folder !== capturedFolder)
            throw new Error("The folder changed. Open New chat again.");
        } else if (key !== "shell") {
          if (!this.choices.some(agent => agent.key === key && agent.installed))
            throw new Error("That agent isn't installed on this machine.");
          if (!this.adapter || !this.description) throw new Error("Starting chats isn't connected in this build.");
          const result = await this.adapter.prepareProfileLaunch(this.context, { agentKey: key });
          if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
          prepared = result.value;
          if (prepared.schemaVersion !== 1 || !Array.isArray(prepared.argv) || !prepared.argv.length ||
              !prepared.argv.every(arg => typeof arg === "string") || !prepared.snapshot)
            throw new Error("The chat setup came back invalid. No chat was started.");
        }
        const requested = this.captured.folder;
        if ("folder" in requested) await validateWorkspaceFolder(requested.folder, this.context.machine);
        if (this.closed) return;
        const target = this.target();
        const outstanding = pendingLaunch(this.context);
        if (outstanding && ["pending", "created"].includes(outstanding.status))
          throw new Error("A chat is still starting. Try again in a moment.");
        const folder = chatLaunchFolderArgs(this.captured, target);
        const focus = chatLaunchFocus(this.captured, target);
        const beforeTerminals = terminalBaseline();
        if (this.settings && beforeTerminals === null)
          throw new Error("Couldn't read the open terminals. No chat was started.");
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
        this.dismiss();
        return;
      } catch (error) {
        this.error = String(error.message ?? error);
        // A thrown dispatch may still have reached the native host.
        if (this.state !== "dispatched") this.state = "editing";
      }
      if (!this.closed) cx.notify();
    });
  }

  reconcile() {
    if (this.state !== "dispatched") return;
    const launch = pendingLaunch(this.context);
    if (launch && ["completed", "remember-failed", "proof-lost"].includes(launch.status)) {
      this.state = "editing";
      this.error = null;
    }
  }

  render(cx) {
    const t = theme(), draft = this.settings, view = draft?.view;
    const editing = this.state === "editing" && !draft?.loading;
    const agentKey = view?.agent?.value ?? this.agentKey;
    const agent = agentKey === "shell" ? "Terminal" :
      this.choices.find(choice => choice.key === agentKey)?.name ?? view?.agent?.label ?? agentKey;
    const pair = (label, value) => v_flex().flex_1().min_w(0).gap(2).child(uiLabel(label))
      .child(div().truncate().child(value));
    const card = uiWindow("chat-setup", "New chat").w(launcherWidth)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.dismiss(cx); }
      })
      .child(Input.new(this.title).h(34).px(10).rounded(6).border_1().border_color(t.border).bg(t.input ?? t.background));
    const setup = uiSection(null, h_flex().gap(16).tooltip(`Machine: ${this.context.machine ?? "this computer"}`)
      .child(pair("Agent", agent)).child(pair("Project", this.workspaceName)),
    draft && h_flex().gap(10).items_start()
      .child(uiDropdown(draft, "chat-model", "Model", view?.model,
        view?.model?.value ?? draft.edits.model, (value, cx) => draft.change("model", value, cx), editing))
      .child(uiDropdown(draft, "chat-reasoning", "Reasoning", view?.reasoning,
        view?.reasoning?.value ?? draft.edits.reasoning, (value, cx) => draft.change("reasoning", value, cx), editing)));
    card.child(setup);
    card.child(h_flex().items_center().justify_between().gap(10)
      .child(uiCheckbox("chat-remember-model", "Remember model", this.rememberModel, (value, cx) => {
        if (this.state !== "editing") return;
        this.rememberModel = value;
        if (draft) draft.edits.rememberModel = value;
        cx.notify();
      }, this.state === "editing").tooltip("Use this model and reasoning next time."))
      .when(Boolean(draft), el => {
        const line = draft.loading && !view ? { text: "Loading…", tip: "Reading your setup" } : connectionLine(view);
        return el.child(div().id("chat-connections").text_size(12).text_color(t.muted).truncate()
          .tooltip(line.tip).child(line.text));
      }));
    const error = draft?.error ?? this.error;
    // A closed message stays closed until it goes away; the next one shows again.
    if (!error) this.dismissedError = null;
    if (error && error !== this.dismissedError) card.child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).child(uiError(error)))
      .when(Boolean(draft?.error), el => el.child(uiButton("chat-settings-retry", "Retry", cx => {
        this.dismissedError = null;
        return cx.spawn(async cx => { await this.refreshSettings(); if (!this.closed) cx.notify(); });
      }, "link")))
      .child(uiButton("chat-error-dismiss", "\u00d7", cx => { this.dismissedError = error; cx.notify(); }, "link")
        .tooltip("Close this message")));
    return card.child(uiFooter(
      uiButton("chat-advanced-settings", "Advanced settings", cx => this.openAdvanced(cx), "link",
        this.state === "editing" && Boolean(draft || this.advancedSettingsOpener)),
      uiButton("chat-cancel", "Cancel", cx => this.dismiss(cx)),
      uiButton("chat-submit", this.state === "validating" ? "Starting…" : "Start chat", cx => this.submit(cx), "primary", editing)));
  }
}
