import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, machines, knownAgents, run, theme } from "herdr";
import { workspaceLaunchFolder, workspaceRoot, validateWorkspaceFolder } from "./workspace-actions.js";

let profileAdapter = null;

// The profile lane installs its implemented adapter here; no local substitute.
export function configureChatLauncher(adapter) { profileAdapter = adapter; }

function button(id, label, action) {
  const t = theme();
  return h_flex().id(id).h(32).px(8).items_center().rounded(6).cursor_pointer()
    .hover(s => s.bg(t.hover)).on_click(action).child(label);
}

const copy = value => JSON.parse(JSON.stringify(value));
const ready = context => machines().some(m => m.name === context.machine && m.layout === "ready");

export class ChatLauncher {
  constructor(space, cx) {
    this.context = { machine: space.machine ?? null, workspaceId: space.id };
    this.source = space.tabs.find(t => t.active)?.id ?? null;
    this.workspaceName = space.name ?? space.id;
    this.adapter = profileAdapter;
    const resolved = workspaceLaunchFolder(space, this.source);
    this.folder = "folder" in resolved ? resolved.folder :
      panes().find(p => p.tab === this.source && p.focused)?.cwd ||
      panes().find(p => p.tab === this.source)?.cwd || space.folder || "";
    this.explicitFolder = "folder" in resolved || Boolean(this.folder);
    const root = workspaceLaunchFolder(space, null);
    this.folderLabel = "folder" in resolved && resolved.folder !== root.folder ? "Chat override" :
      !("folder" in root) ? "Legacy workspace inheritance" :
      workspaceRoot(space) ? "Workspace root" : "Unassigned root — machine home fallback";
    this.title = InputState.new({ value: "", placeholder: "Optional chat title" });
    this.path = InputState.new({ value: this.folder, placeholder: "Inherit captured folder" });
    this.agentKey = "copilot";
    this.remember = true;
    this.state = "loading";
    this.choices = [];
    for (const input of [this.title, this.path]) input.on("submit", (_e, cx) => this.submit(cx));
    cx.spawn(async cx => {
      try {
        this.choices = await knownAgents({ on: this.context.machine });
        if (this.adapter) {
          const result = await this.adapter.describeLaunchProfile(this.context, {});
          if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
          this.description = result.value;
          this.agentKey = result.value.effective.agentKey;
          this.remember = result.value.rememberLastSetup;
        }
        this.state = "editing";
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

  submit(cx) {
    if (this.closed || this.state !== "editing") return;
    this.state = "validating";
    this.error = null;
    const title = this.title.value().trim(), folder = this.path.value().trim() || this.folder;
    const key = this.agentKey, remember = this.remember;
    return cx.spawn(async cx => {
      try {
        this.target();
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
        await validateWorkspaceFolder(folder, this.context.machine);
        if (this.closed) return;
        const target = this.target();
        const source = target.tabs.find(t => t.id === this.source);
        const focus = target.active === true && (this.source === null || source?.active === true);
        this.launch = {
          token: `Chat pending ${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          title, snapshot: prepared?.snapshot, before: new Set(target.tabs.map(t => t.id)),
        };
        this.state = "dispatched";
        run("tab.new", { space: this.context.workspaceId, ...(prepared ? { argv: prepared.argv } : {}),
          ...(folder || this.explicitFolder ? { folder } : {}),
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
    if (this.state !== "dispatched" || !ready(this.context)) return;
    const space = spaces().find(s => s.id === this.context.workspaceId && (s.machine ?? null) === this.context.machine);
    const matches = space?.tabs.filter(t => !this.launch.before.has(t.id) && t.named && t.name === this.launch.token) ?? [];
    if (matches.length !== 1) return;
    const tab = matches[0];
    this.state = "created";
    run("tab.rename", { id: tab.id, name: this.launch.title });
    if (!this.launch.snapshot) return;
    cx.spawn(async cx => {
      try {
        const result = await this.adapter.recordSuccessfulProfileLaunch(this.context, {
          launchId: JSON.stringify([this.context.machine, this.context.workspaceId, tab.id, this.launch.token]),
          snapshot: this.launch.snapshot,
        });
        if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
      } catch (error) {
        this.error = `Chat created; setup was not remembered: ${error.message ?? error}. Do not launch again.`;
      }
      if (!this.closed) cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const form = v_flex().flex_none().p(10).gap(7).rounded(8).bg(t.background)
      .child(`New chat in ${this.workspaceName}`)
      .child(`Machine: ${this.context.machine ?? "Local"}`)
      .child(`${this.folderLabel}`)
      .child(`Effective folder: ${this.folder || "Machine home fallback"}`)
      .child("Title (optional)")
      .child(Input.new(this.title).h(32))
      .child(`Profile: ${this.agentKey}`)
      .child(button("chat-details", this.expanded ? "Less" : "More options", () => {
        this.expanded = !this.expanded; cx.notify();
      }));
    if (this.expanded) {
      form.child("Folder for this chat").child(Input.new(this.path).id("chat-folder").h(32));
      for (const agent of this.choices) form.child(button(agent.key, `${agent.name ?? agent.key}${agent.installed ? "" : " (unavailable)"}`,
        () => { this.agentKey = agent.key; cx.notify(); }));
      form.child(button("shell", "Terminal", () => { this.agentKey = "shell"; cx.notify(); }));
    }
    if (!this.adapter) form.child("Profile integration pending. Agent launch unavailable.");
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
