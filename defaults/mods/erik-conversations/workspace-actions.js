import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { spaces, panes, machines, shared, setShared, run, openOverlay, closeOverlay, pickFolder, exec, home, window, settings, theme } from "herdr";
import { bindWorkspaceTerminal } from "./workspace-terminal.js";
import { spaceScope, machineReady } from "./shared-state.js";

const pendingKey = "erik-conversations.workspace-launches";
const workspaceKey = space => `erik-conversations.workspace.${spaceScope(space)}`;
const chatKey = (space, tab) => `erik-conversations.chat-folder.${JSON.stringify([space.machine ?? null, space.id, tab])}`;
const record = space => {
  const data = shared(workspaceKey(space));
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  return { hidden: data.hidden === true,
    ...(data.root === null || typeof data.root === "string" ? { root: data.root } : {}) };
};
const pending = () => {
  const value = shared(pendingKey);
  return Array.isArray(value) ? value.filter(p => p && typeof p.token === "string" &&
    p.token.startsWith("Workspace ") && (p.machine === null || (typeof p.machine === "string" && p.machine.length > 0)) &&
    (p.root === null || typeof p.root === "string")) : [];
};
const machineLabel = machine => machine ?? "This computer";
const launchFolder = (root, machine) => root || (machine ? "" : home());

export const workspaceHidden = space => record(space).hidden === true;
export const workspaceRoot = space => record(space).root === null ? "" : record(space).root ?? space.folder ?? "";

export function workspaceLaunchFolder(space, tab = space.tabs.find(t => t.active)?.id) {
  const override = tab && shared(chatKey(space, tab));
  if (typeof override === "string" && override) return { folder: override };
  const data = record(space);
  if (!("root" in data)) return {};
  return { folder: launchFolder(data.root, space.machine) };
}

export function setWorkspaceHidden(space, hidden) {
  setShared(workspaceKey(space), { ...record(space), hidden });
  if (hidden && space.active) {
    const next = spaces().find(s => s.id !== space.id && !workspaceHidden(s));
    if (next) run("space.select", { id: next.id });
  }
}

// space.new is asynchronous and run() does not return its IDs. Its first tab becomes the
// workspace's Terminal tab, so a new workspace starts with no chats.
export function reconcileWorkspaceLaunches() {
  const remaining = [];
  for (const launch of pending()) {
    const matches = spaces().filter(s => machineReady(s) && (s.machine ?? null) === launch.machine &&
      s.tabs.some(t => t.named && t.name === launch.token));
    if (matches.length !== 1) { remaining.push(launch); continue; }
    const space = matches[0], tab = space.tabs.find(t => t.name === launch.token);
    setShared(workspaceKey(space), { ...record(space), root: launch.root });
    bindWorkspaceTerminal(space, tab);
  }
  if (remaining.length !== pending().length) setShared(pendingKey, remaining);
}

export function openWorkspacePanel(mod, action, space = null, tab = null, at = null) {
  return openOverlay({ mod, kind: action === "menu" ? "popup" : "dialog",
    width: action === "menu" ? 236 : 480, ...(action === "menu" ? { at } : { height: action === "hidden" ? 400 : 480 }),
    props: { workspaceAction: action, space: space?.id, machine: space?.machine ?? null, tab } });
}

export async function validateWorkspaceFolder(folder, on) {
  if (!folder) return;
  if (/[\x00-\x1f\x7f]/.test(folder) || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(folder))
    throw new Error("Use an absolute folder path.");
  const windowsFolder = () => exec("powershell", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference = 'Stop'; if (-not (Test-Path -LiteralPath '" +
    folder.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&") + "' -PathType Container)) { exit 1 }"], { on, timeout: 15000 });
  let result;
  if (!on && window()?.platform === "windows" && !settings()?.wsl) result = await windowsFolder();
  else {
    try { result = await exec("sh", ["-c", 'test -d "$1"', "workspace-folder", folder], { on, timeout: 15000 }); }
    catch (error) {
      if (!on || !String(error).includes("cannot start sh: program not found")) throw error;
      result = await windowsFolder();
    }
  }
  if (result.code !== 0) throw new Error("Folder unavailable on this machine. Check the path and access.");
}

function button(id, text, action, primary = false) {
  const t = theme();
  return h_flex().id(id).h(32).px(10).items_center().rounded(6).cursor_pointer()
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .hover(s => s.opacity(0.85)).on_click(action).child(text);
}

export class WorkspacePanel {
  constructor(options, cx, mod) {
    this.options = { ...options, machine: options.machine ?? null };
    this.mod = mod;
    this.at = 0;
    this.handle = cx.focus_handle();
    const space = this.space();
    if (["new", "paths"].includes(options.workspaceAction)) {
      this.name = InputState.new({ value: "", placeholder: "Workspace name" });
      this.folder = InputState.new({ value: space ? workspaceRoot(space) : "", placeholder: "Optional absolute folder path" });
      const override = space && options.tab ? shared(chatKey(space, options.tab)) : null;
      this.chatFolder = InputState.new({ value: typeof override === "string" ? override : "",
        placeholder: "Inherit workspace default" });
      for (const input of [this.name, this.folder, this.chatFolder]) input.on("submit", (_e, cx) => this.save(cx));
      (options.workspaceAction === "new" ? this.name : this.folder).focus();
    } else this.handle.focus();
  }

  space() {
    return spaces().find(s => s.id === this.options.space && (s.machine ?? null) === this.options.machine);
  }

  close() {
    this.closed = true;
    for (const input of [this.name, this.folder, this.chatFolder]) input?.release();
  }

  items() {
    const space = this.space();
    if (!space) return [];
    const connected = machineReady(space);
    return [
      { label: "Rename", enabled: connected, action: () => run("space.rename", { id: space.id }) },
      { label: "Workspace path...", enabled: connected, action: () => openWorkspacePanel(this.mod, "paths", space) },
      { label: workspaceHidden(space) ? "Show workspace" : "Hide workspace", enabled: true,
        action: () => setWorkspaceHidden(space, !workspaceHidden(space)) },
      { label: "Remove workspace...", enabled: connected, danger: true, action: () => openOverlay({
        mod: "confirm", kind: "dialog", width: 460, height: 245, props: {
          title: `Remove ${space.name}?`,
          detail: "This stops all terminals in this workspace and removes it from Herdr on connected clients. Project files and saved agent history are not deleted.",
          command: { name: "space.close", args: { id: space.id, confirmed: true } },
        },
      }) },
    ];
  }

  choose(index) {
    const item = this.items()[index];
    if (!item?.enabled) return;
    closeOverlay(this.options.overlay);
    item.action();
  }

  machineChoices() {
    const layouts = new Map([[null, "unavailable"]]);
    for (const { name, layout } of machines()) layouts.set(name, layout);
    const selected = this.options.machine;
    if (!layouts.has(selected)) layouts.set(selected, "unavailable");
    const row = h_flex().flex_wrap().items_center().gap(6).flex_none().child("Machine");
    for (const [machine, layout] of layouts) {
      const label = machineLabel(machine) + (layout === "ready" ? "" : ` (${layout})`);
      row.child(button(machine === null ? "workspace-local" : `workspace-machine-${machine}`, label, (_, cx) => {
        if (this.closed || machine === this.options.machine) return;
        this.options = { ...this.options, machine };
        this.folder.set_value("");
        this.error = null;
        this.busy = false;
        cx.notify();
      }, machine === selected));
    }
    return row;
  }

  save(cx) {
    if (this.busy || this.closed) return;
    const target = this.options;
    const { workspaceAction, tab, machine } = target;
    const currentTarget = () => !this.closed && this.options === target;
    const space = this.space(), name = this.name.value().trim(), folder = this.folder.value().trim();
    const chatFolder = this.chatFolder.value().trim();
    if (workspaceAction === "new" && !name) { this.error = "Enter a workspace name."; cx.notify(); return; }
    if (workspaceAction === "paths" && (!space || !machineReady(space) || (tab && !space.tabs.some(t => t.id === tab)))) {
      this.error = "Workspace or chat unavailable. Reconnect and try again."; cx.notify(); return;
    }
    if (workspaceAction === "new" && !machineReady(target)) {
      this.error = `${machineLabel(machine)} is not connected.`; cx.notify(); return;
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    return cx.spawn(async cx => {
      try {
        await validateWorkspaceFolder(folder, machine);
        if (tab && chatFolder !== folder) await validateWorkspaceFolder(chatFolder, machine);
        if (!currentTarget()) return;
        if (workspaceAction === "new") {
          if (!machineReady(target)) throw new Error(`${machineLabel(machine)} disconnected.`);
          if (folder !== this.folder.value().trim() || name !== this.name.value().trim())
            throw new Error("The name or folder changed. Check the details and try again.");
          const token = `Workspace ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          setShared(pendingKey, [...pending(), { token, root: folder || null, machine }]);
          run("space.new", { name, folder: launchFolder(folder, machine), machine: machine ?? "", tab: token });
        } else {
          const current = this.space();
          if (!current || !machineReady(current) || (tab && !current.tabs.some(t => t.id === tab)))
            throw new Error("Workspace or chat changed while checking the folder.");
          setShared(workspaceKey(current), { ...record(current), root: folder || null });
          if (tab) setShared(chatKey(current, tab), chatFolder || null);
        }
        closeOverlay(this.options.overlay);
      } catch (error) {
        if (currentTarget()) this.error = String(error.message ?? error);
      } finally {
        if (currentTarget()) { this.busy = false; cx.notify(); }
      }
    });
  }

  browse(input, cx) {
    const target = this.options;
    if (this.closed || this.busy || target.machine !== null) return;
    const original = input.value();
    const current = () => !this.closed && !this.busy && this.options === target && input.value() === original;
    cx.spawn(async cx => {
      try {
        const path = await pickFolder({ prompt: "Choose workspace folder" });
        if (path && current()) input.set_value(path);
      } catch {
        if (current()) this.error = "Could not open folder picker. Enter the absolute path instead.";
      }
      if (!this.closed) cx.notify();
    });
  }

  render(cx) {
    const t = theme(), action = this.options.workspaceAction;
    if (action === "menu") {
      const items = this.items();
      return v_flex().id("workspace-menu").w_full().p(5).gap(2).bg(t.popover).text_size(12.8)
        .track_focus(this.handle).on_key_down((e, cx) => {
          if (e.key === "escape") closeOverlay(this.options.overlay);
          else if (items.length && (e.key === "down" || e.key === "up")) this.at = (this.at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
          else if (e.key === "enter") this.choose(this.at);
          else return;
          cx.stop_propagation(); cx.notify();
        })
        .when(!items.length, el => el.child("Workspace unavailable"))
        .children(items.map((item, index) => v_flex()
          .when(item.danger, el => el.child(div().h(1).my(4).mx(6).bg(t.border)))
          .child(h_flex().id(`workspace-action-${index}`).h(32).px(9).items_center().rounded(5)
            .text_color(!item.enabled ? t.dim : item.danger ? t.ansi1 : t.foreground)
            .when(index === this.at && item.enabled, el => el.bg(t.selected))
            .when(item.enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
            .on_click(() => this.choose(index)).child(item.label))));
    }
    const form = v_flex().id("workspace-form").size_full().p(18).gap(10).bg(t.popover).overflow_y_scrollbar()
      .text_size(13).text_color(t.foreground).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(this.options.overlay); cx.stop_propagation(); }
      });
    const title = action === "new" ? "Create workspace" : action === "hidden" ? "Hidden workspaces" : "Workspace and chat paths";
    form.child(div().text_size(16).font_semibold().child(title));
    if (action === "hidden") {
      const hidden = spaces().filter(workspaceHidden);
      form.child("Hidden on this desktop only. Sessions keep running.");
      return form.child(v_flex().flex_1().min_h(0).gap(6).overflow_y_scrollbar()
        .when(!hidden.length, el => el.child("No hidden workspaces"))
        .children(hidden.map(s => button(`restore-${s.id}`, `Show ${s.name}`, () => setWorkspaceHidden(s, false)))))
        .child(button("workspace-cancel", "Close", () => closeOverlay(this.options.overlay)));
    }
    const space = this.space();
    if (action !== "new" && !space) return form.child("Workspace unavailable");
    const field = (label, input) => v_flex().gap(5).child(label)
      .child(h_flex().gap(6).child(Input.new(input).flex_1().h(34).px(9).rounded(6).bg(t.background))
        .when(input !== this.name && !this.options.machine,
          el => el.child(button(input === this.folder ? "browse-workspace" : "browse-chat", "Browse...", (_, cx) => this.browse(input, cx)))));
    form.child(action === "new" ? this.machineChoices() : `${space.name} / ${machineLabel(space.machine)}`);
    if (action === "new") form.child(field("Name", this.name));
    form.child(field("Workspace default folder (optional)", this.folder));
    if (this.options.tab) form.child(field("New chats opened from this chat (optional override)", this.chatFolder));
    if (this.options.tab) {
      const folders = [...new Set(panes().filter(p => p.tab === this.options.tab).map(p => p.cwd).filter(Boolean))];
      form.child(div().text_size(12).text_color(t.muted).child(`Live folder (unchanged): ${folders.join(", ") || "not reported"}`));
    }
    form.child(div().text_size(12).text_color(t.muted)
      .child(action === "new" ? "Leave the folder blank to start in the selected machine's home folder." :
        "A blank workspace root uses this machine's home. A blank chat override inherits the workspace default. Existing sessions and their loaded instructions/tools do not move."));
    return form.when(Boolean(this.error), el => el.child(div().text_color(t.ansi1).child(this.error)))
      .child(div().flex_1()).child(h_flex().gap(8).justify_end()
        .child(button("workspace-cancel", "Cancel", () => closeOverlay(this.options.overlay)))
        .child(button("workspace-save", this.busy ? "Checking..." : action === "new" ? "Create" : "Save",
          (_, cx) => this.save(cx), true)));
  }
}
