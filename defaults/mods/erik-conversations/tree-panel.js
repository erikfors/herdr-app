import { div } from "gpui-kit";
import { openOverlay, closeOverlay } from "herdr";
import { chatMembers, chatControlPrompt, controlChat } from "./tree-controls.js";
import { uiWindow, uiFooter, uiButton, uiError } from "./ui.js";

export function openTreeControl(mod, action, target) {
  return openOverlay({ mod, kind: "dialog", frame: "none", width: 340, height: 160,
    props: { treeControl: { action, target } } });
}

// One short confirm for Close, Stop and Force stop.
export class ChatTreePanel {
  constructor(options, cx) {
    this.options = options;
    this.action = options.treeControl.action;
    this.target = options.treeControl.target;
    this.prompt = chatControlPrompt(this.action, chatMembers(this.target.tab).subagents.length);
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() { this.closed = true; }

  dismiss() { if (!this.busy) closeOverlay(this.options.overlay); }

  execute(cx) {
    if (this.closed || this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      this.error = await controlChat(this.action, this.target, ms => new Promise(done => cx.timer.after(ms, done)));
      this.busy = false;
      if (this.error) cx.notify();
      else closeOverlay(this.options.overlay);
    });
  }

  render(cx) {
    return uiWindow("tree-control", this.prompt.title).size_full()
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "escape") this.dismiss();
        else if (e.key === "enter") this.execute(cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().child(this.prompt.body))
      .when(Boolean(this.error), el => el.child(uiError(this.error)))
      .child(div().flex_1())
      .child(uiFooter(null,
        uiButton("tree-cancel", "Cancel", () => this.dismiss(), "secondary", !this.busy),
        uiButton("tree-execute", this.prompt.button, cx => this.execute(cx), "primary", !this.busy)));
  }
}
