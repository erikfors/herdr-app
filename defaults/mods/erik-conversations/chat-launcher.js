import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, machines, knownAgents, run, theme, shared, setShared, focused } from "herdr";
import { workspaceLaunchFolder, workspaceRoot, validateWorkspaceFolder } from "./workspace-actions.js";

let profileAdapter = null;

// The profile lane installs its implemented adapter here; no local substitute.
export function configureChatLauncher(adapter) { profileAdapter = adapter; }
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

export function chatLaunchFolderArgs(captured, target, override = "") {
  if (override) return { folder: override };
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

const copy = value => JSON.parse(JSON.stringify(value));
const ready = context => machines().some(m => m.name === context.machine && m.layout === "ready");
const launchKey = context => `erik-conversations.chat-launch.v1.${JSON.stringify([context.machine, context.workspaceId])}`;
const saving = new Set();
function profileDescription(result) {
  if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
  const value = result.value;
  if (value?.schemaVersion !== 1 || typeof value.effective?.agentKey !== "string" ||
      typeof value.rememberLastSetup !== "boolean")
    throw new Error("Unsupported launch-profile description. Expected contract v0 / schema 1.");
  return value;
}

function pendingLaunch(context) {
  const value = shared(launchKey(context));
  if (value == null) return null;
  if (value.schemaVersion !== 1 || typeof value.token !== "string" || !value.token.startsWith("Chat pending ") ||
      typeof value.title !== "string" || !Array.isArray(value.before) || !value.before.every(id => typeof id === "string") ||
      !["pending", "created", "completed", "remember-failed"].includes(value.status) ||
      (value.status !== "pending" && typeof value.tab !== "string"))
    throw new Error("Unrecognized pending launch state. It was not overwritten; inspect it before starting another chat.");
  return value;
}

export function chatLaunchTitle(space, tab) {
  if (!profileAdapter) return null;
  try {
    const launch = pendingLaunch({ machine: space.machine ?? null, workspaceId: space.id });
    if (launch?.tab === tab.id && tab.named && tab.name === launch.token)
      return launch.title || `Chat ${tab.index}`;
  } catch { /* Unknown bookkeeping must not hide an existing manual title. */ }
  return null;
}

export function reconcileChatLaunches(cx) {
  if (!profileAdapter) return;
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
    }
    const tab = space.tabs.find(t => t.id === launch.tab);
    if (!tab) continue;
    if (tab.named && tab.name === launch.token) run("tab.rename", { id: tab.id, name: launch.title });
    if (!launch.snapshot) {
      setShared(launchKey(context), { ...launch, status: "completed" });
      continue;
    }
    const identity = JSON.stringify([context.machine, context.workspaceId, tab.id, launch.token]);
    if (!profileAdapter || saving.has(identity)) continue;
    saving.add(identity);
    cx.spawn(async cx => {
      try {
        const result = await profileAdapter.recordSuccessfulProfileLaunch(context, {
          launchId: identity, snapshot: copy(launch.snapshot),
        });
        if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
        setShared(launchKey(context), { ...launch, status: "completed" });
      } catch (error) {
        setShared(launchKey(context), { ...launch, status: "remember-failed",
          error: `Chat created; setup was not remembered: ${error.message ?? error}. Do not launch again.` });
      } finally { saving.delete(identity); cx.notify(); }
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
    const resolved = this.captured.folder;
    this.folder = "folder" in resolved ? resolved.folder : this.captured.inheritedFolder ?? "";
    const root = workspaceLaunchFolder(space, null);
    this.folderLabel = "folder" in resolved && resolved.folder !== root.folder ? "Chat override" :
      !("folder" in root) ? "Legacy workspace inheritance" :
      workspaceRoot(space) ? "Workspace root (or matching chat override)" : "Unassigned root — machine home fallback";
    this.title = InputState.new({ value: "", placeholder: "Optional chat title" });
    this.path = InputState.new({ value: "", placeholder: "Inherit captured folder" });
    this.agentKey = "copilot";
    this.remember = true;
    this.state = "loading";
    this.choices = [];
    for (const input of [this.title, this.path]) input.on("submit", (_e, cx) => this.submit(cx));
    cx.spawn(async cx => {
      try {
        this.choices = await knownAgents({ on: this.context.machine });
        if (this.adapter) {
          this.description = profileDescription(await this.adapter.describeLaunchProfile(this.context, {}));
          this.agentKey = this.description.effective.agentKey;
          this.remember = this.description.rememberLastSetup;
        }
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
    this.title.release();
    this.path.release();
  }

  target() {
    const space = spaces().find(s => s.id === this.context.workspaceId &&
      (s.machine ?? null) === this.context.machine);
    if (!space || !ready(this.context)) throw new Error("Target workspace or machine unavailable.");
    if (this.source && !space.tabs.some(t => t.id === this.source))
      throw new Error("Source chat no longer exists. Reopen New chat from the intended workspace.");
    return space;
  }

  chooseAgent(key, cx) {
    if (this.closed || this.state !== "editing") return;
    this.agentKey = key;
    this.error = null;
    if (key === "shell" || !this.adapter) { cx.notify(); return; }
    this.description = null;
    this.state = "loading";
    return cx.spawn(async cx => {
      try {
        this.choices = await knownAgents({ on: this.context.machine });
        const description = profileDescription(await this.adapter.describeLaunchProfile(this.context, { agentKey: key }));
        if (description.effective.agentKey !== key) throw new Error("Profile adapter changed the selected agent. Review setup again.");
        this.description = description;
      } catch (error) { this.error = String(error.message ?? error); }
      this.state = "editing";
      if (!this.closed) cx.notify();
    });
  }

  submit(cx) {
    if (this.closed || this.state !== "editing") return;
    this.state = "validating";
    this.error = null;
    const title = this.title.value().trim(), folderOverride = this.path.value().trim();
    const key = this.agentKey, remember = this.remember;
    return cx.spawn(async cx => {
      try {
        this.target();
        const pending = pendingLaunch(this.context);
        if (pending && ["pending", "created"].includes(pending.status))
          throw new Error("Creation pending — do not retry. Native confirmation required.");
        if (this.description && remember !== this.description.rememberLastSetup)
          throw new Error("Remember preference changes await the profile contract. Restore the inherited choice to launch.");
        let prepared = null;
        if (key !== "shell") {
          if (!this.choices.some(agent => agent.key === key && agent.installed))
            throw new Error("Selected agent is not installed on the target machine.");
          if (!this.adapter || !this.description) throw new Error("Profile integration pending. Agent launch unavailable.");
          const result = await this.adapter.prepareProfileLaunch(this.context, { agentKey: key });
          if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
          prepared = result.value;
          if (prepared.schemaVersion !== 1 || !Array.isArray(prepared.argv) || !prepared.argv.length ||
              !prepared.argv.every(arg => typeof arg === "string") || !prepared.snapshot)
            throw new Error("Profile adapter returned an invalid prepared launch.");
          prepared = copy(prepared);
        }
        const requested = folderOverride ? { folder: folderOverride } : this.captured.folder;
        if ("folder" in requested) await validateWorkspaceFolder(requested.folder, this.context.machine);
        if (this.closed) return;
        const target = this.target();
        const outstanding = pendingLaunch(this.context);
        if (outstanding && ["pending", "created"].includes(outstanding.status))
          throw new Error("Creation pending — do not retry. Native confirmation required.");
        const folder = chatLaunchFolderArgs(this.captured, target, folderOverride);
        const focus = chatLaunchFocus(this.captured, target);
        this.launch = {
          schemaVersion: 1, status: "pending",
          token: `Chat pending ${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          title, snapshot: prepared?.snapshot ?? null, before: target.tabs.map(t => t.id),
        };
        setShared(launchKey(this.context), this.launch);
        this.state = "dispatched";
        run("tab.new", { space: this.context.workspaceId, ...(prepared ? { argv: prepared.argv } : {}),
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
    if (launch && ["completed", "remember-failed"].includes(launch.status)) {
      this.state = "created";
      this.error = launch.error ?? null;
    }
  }

  render(cx) {
    const t = theme();
    const unavailableFolder = !("folder" in this.captured.folder) && this.captured.inheritedFolder === null;
    const form = v_flex().flex_none().p(10).gap(7).rounded(8).bg(t.background)
      .child(`New chat in ${this.workspaceName}`)
      .child(`Machine: ${this.context.machine ?? "Local"}`)
      .child(`${this.folderLabel}`)
      .child(`Effective folder: ${unavailableFolder ? "Unavailable — inherited source pane is ambiguous" : this.folder || "Machine home fallback"}`)
      .child("Title (optional)")
      .child(Input.new(this.title).h(32))
      .child(`Profile: ${this.agentKey}`)
      .child(button("chat-details", this.expanded ? "Less" : "More options", () => {
        this.expanded = !this.expanded; cx.notify();
      }));
    if (this.expanded) {
      form.child("Folder for this chat").child(Input.new(this.path).id("chat-folder").h(32));
      if (this.description) form.child(`Saved defaults: ${JSON.stringify(this.description.savedDefaults ?? {})}`)
        .child(`Remembered draft seed: ${JSON.stringify(this.description.rememberedSelection ?? null)}`)
        .child(`Profile provenance (v0 preview): ${JSON.stringify(this.description.provenance ?? {})}`);
      for (const agent of this.choices) form.child(button(agent.key, `${agent.name ??
        ({ copilot: "Bob / Copilot", hermes: "Clanker / Hermes" }[agent.key] ?? agent.key)}${agent.installed ? "" : " (unavailable)"}`,
        () => this.chooseAgent(agent.key, cx)));
      form.child(button("shell", "Terminal", () => this.chooseAgent("shell", cx)));
    }
    if (!this.adapter) form.child("Profile integration pending. Agent launch unavailable.");
    if (this.agentKey === "shell") form.child("Terminal setup remembering awaits the profile contract.");
    if (this.error) form.child(this.error);
    return form.child(button("chat-remember", `Remember my last setup: ${this.remember ? "On" : "Off"}`, () => {
      if (this.state !== "editing") return;
      this.remember = !this.remember; cx.notify();
    }))
      .child("Remember changes pending profile contract")
      .child(this.state === "loading" ? "Checking setup..." : this.state === "validating" ? "Validating..." :
        this.state === "dispatched" ? "Creation pending — do not retry. Native confirmation required." :
        this.state === "created" ? "Chat created" : "Review setup")
      .child(button("chat-submit", "Start chat", () => this.submit(cx)))
      .child(button("chat-cancel", "Cancel", () => { this.close(); cx.notify(); }));
  }
}
