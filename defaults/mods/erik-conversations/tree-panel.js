import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, openOverlay, closeOverlay } from "herdr";
import { createTreeRuntime, controlChatTree } from "./tree-controls.js";

export function openTreeControl(mod, action, target) {
  return openOverlay({ mod, kind: "dialog", width: 440, height: 440,
    props: { treeControl: { action, target } } });
}

export function treeResultSummary(result) {
  return `${result.complete ? result.action === "close" ? "Closed observed" : "Stopped observed" : "Incomplete"} tree: ${result.members.length} members. `
    + `Survivors: ${result.survivors.join(", ") || "none"}. Unknown: ${result.unknown.join(", ") || "none"}. `
    + `Failures: ${result.failures.map(f => f.address).join(", ") || "none"}. `
    + `Remaining panes: ${(result.remainingPanes ?? []).join(", ") || "none"}. `
    + `Remaining tabs: ${(result.remainingTabs ?? []).join(", ") || "none"}. ${result.gaps.join(" ")}`;
}

export class ChatTreePanel {
  constructor(options, cx, report = () => {}, runtime = createTreeRuntime()) {
    this.options = options;
    this.action = options.treeControl.action;
    this.target = options.treeControl.target;
    this.runtime = runtime;
    if (!runtime.pause && cx.timer?.after) runtime.pause = ms => new Promise(resolve => cx.timer.after(ms, resolve));
    this.report = report;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.roots = [];
    cx.spawn(async cx => {
      try {
        const snapshot = await runtime.snapshot(3000);
        if (this.closed) return;
        this.target = { ...this.target, identities: { ...snapshot.identities } };
        const all = new Map(snapshot.terminals.map(t => [t.address, t]));
        this.roots = this.target.terminals.filter(address => {
          const visited = new Set([address]);
          let parent = all.get(address)?.parent;
          while (parent && !visited.has(parent)) {
            if (this.target.terminals.includes(parent)) return false;
            visited.add(parent); parent = all.get(parent)?.parent;
          }
          return all.has(address);
        });
        if (!this.roots.length) this.roots = this.target.terminals.filter(a => all.has(a));
        this.counts = new Map();
        for (const root of this.roots) {
          const members = new Set([root]);
          let changed = true;
          while (changed) {
            changed = false;
            for (const t of all.values()) if (members.has(t.parent) && !members.has(t.address)) {
              members.add(t.address); changed = true;
            }
          }
          this.counts.set(root, members.size);
        }
        if (this.roots.length === 1) this.root = this.roots[0];
        this.gaps = snapshot.gaps;
        this.loaded = true;
      } catch (error) { this.error = String(error); }
      cx.notify();
    });
  }

  close() { this.closed = true; }

  execute(cx) {
    if (this.closed || this.started || !this.loaded || this.action !== "close" && !this.root) return;
    this.started = true;
    cx.notify();
    cx.spawn(async cx => {
      this.result = await controlChatTree(this.action, this.target,
        { root: this.root, confirmed: this.action !== "stop" }, this.runtime);
      this.report(this.result);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    return v_flex().id("tree-control").p(16).gap(12).bg(t.popover).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (this.closed) return;
        if (e.key === "escape") { if (!this.started || this.result) closeOverlay(this.options.overlay); }
        else if ((e.key === "down" || e.key === "up") && !this.started && this.roots.length) {
          const at = this.roots.indexOf(this.root);
          this.root = this.roots[(at + (e.key === "down" ? 1 : this.roots.length - 1)) % this.roots.length];
        } else if (e.key === "enter" || e.key === "space") this.execute(cx);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(div().child(this.action === "force" ? "Force stop" : this.action === "close" ? "Close chat" : "Stop"))
      .child(div().child(this.action === "close"
        ? "Close covers the whole clicked tab, every independent root and all recursive descendants. Active work will end; panes and the chat may disappear. No retained transcript guarantee."
        : "Choose an agent root. This includes every recursive descendant, visible, hidden or outliving, not unrelated roots."))
      .when(this.action === "force", el => el.child(div().child(
        "Force stop ends programs. Terminal panes or the chat may disappear. There is no retained transcript guarantee.")))
      .children(this.roots.map(root => div().id(`tree-root-${root}`).cursor_pointer()
        .on_click((_, cx) => { if (!this.closed && !this.started) { this.root = root; cx.notify(); } })
        .child(root)))
      .when(Boolean(this.root), el => el.child(div().child(
        `${this.root}: ${this.counts?.get(this.root) ?? "unknown"} observed members in the recursive scope.`)))
      .when(Boolean(this.error), el => el.child(div().child(this.error)))
      .children((this.gaps ?? []).map(gap => div().child(gap)))
      .when(Boolean(this.result), el => el.child(div().child(treeResultSummary(this.result)))
        .children(this.result.members.map(m => div().child(`${m.address}: ${m.outcome}${m.error ? ` (${m.error})` : ""}`))))
      .child(h_flex().gap(10)
        .child(div().id("tree-cancel").cursor_pointer().on_click(() => {
          if (!this.started || this.result) closeOverlay(this.options.overlay);
        }).child(this.started && !this.result ? "Controlling…" : "Cancel"))
        .child(div().id("tree-execute").on_click((_, cx) => this.execute(cx))
          .child(this.result ? "Tree result above" : this.started ? "Controlling observed tree…" : this.action === "close" ? "Confirm close whole tab"
            : this.action === "force" ? "Confirm force stop" : "Stop selected tree")));
  }
}
