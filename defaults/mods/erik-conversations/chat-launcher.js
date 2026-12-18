import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, machines, knownAgents, run, theme, home } from "herdr";
import { workspaceLaunchFolder, workspaceRoot, validateWorkspaceFolder } from "./workspace-actions.js";

let profileAdapter = null;

// The profile lane installs its implemented adapter here; no local substitute.
export function configureChatLauncher(adapter) { profileAdapter = adapter; }

function button(id, label, action) {
  const t = theme();
  return h_flex().id(id).h(32).px(8).items_center().rounded(6).cursor_pointer()
    .hover(s => s.bg(t.hover)).on_click(action).child(label);
}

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
    this.folderLabel = "folder" in resolved && resolved.folder !== workspaceRoot(space)
      ? "Chat override or unassigned-root fallback" : "Workspace inheritance";
    this.title = InputState.new({ value: "", placeholder: "Optional chat title" });
    this.path = InputState.new({ value: this.folder, placeholder: "Inherit captured folder" });
    this.agentKey = "copilot";
    this.remember = true;
    this.state = "loading";
    this.choices = [];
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
    return form.child(`Remember my last setup: ${this.remember ? "On" : "Off"}`)
      .child("Remember changes pending profile contract")
      .child(this.state === "loading" ? "Checking setup..." : "Review setup")
      .child(button("chat-cancel", "Cancel", () => { this.close(); cx.notify(); }));
  }
}
