import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, openOverlay, panes, spaces, terminals, theme, window } from "herdr";
import { copilotTaskSource } from "./chat-titles.js";
import { machineReady } from "./shared-state.js";
import { uiButton, uiFooter, uiLabel, uiWindow } from "./ui.js";

function sources() {
  const space = spaces().find(s => s.active);
  if (!space || space.machine != null || !machineReady(space)) return [];
  const tabs = new Set(space.tabs.map(tab => tab.id));
  const local = new Map(panes().filter(p => tabs.has(p.tab) && p.program?.key === "copilot").map(p => [p.terminal, p]));
  const result = [];
  for (const terminal of terminals()) {
    const pane = local.get(terminal.address);
    if (!pane) continue;
    const source = copilotTaskSource(terminal);
    if (source) result.push({ ...source, space: space.id, tab: pane.tab, pane: pane.pane });
  }
  return result;
}

async function read(sources) {
  const file = `${appHome()}\\mods\\erik-conversations\\copilot-tasks.cjs`;
  const result = await exec("node", [file, JSON.stringify(sources)], { timeout: 12000 });
  if (result.code !== 0) return [];
  return JSON.parse(result.stdout);
}

export class CopilotChats {
  constructor(cx) {
    this.cache = new Map();
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  refresh(cx) {
    if (this.busy || !window()?.visible) return;
    const active = sources();
    if (!active.length) {
      this.cache.clear();
      return;
    }
    this.busy = true;
    cx.spawn(async cx => {
      const next = new Map();
      try {
        const results = await read(active.map(source => ({ ...source, stamp: this.cache.get(JSON.stringify(source))?.stamp })));
        for (const source of active) {
          const item = results.find(r => r.address === source.address);
          if (!item) continue;
          const key = JSON.stringify(source);
          next.set(key, item.tasks ? item : this.cache.get(key));
        }
      } catch {
        // Node or a verified local Copilot session may not be available.
      } finally {
        this.busy = false;
        this.cache = next;
        cx.notify();
      }
    });
  }

  rows(cx) {
    const rows = new Map();
    if (!window()?.visible) return rows;
    const active = sources();
    const identity = JSON.stringify(active);
    if (!this.busy && identity !== this.identity) {
      this.identity = identity;
      this.refresh(cx);
    }
    for (const source of active) {
      const entry = this.cache.get(JSON.stringify(source));
      if (!entry) continue;
      if (!rows.has(source.tab)) rows.set(source.tab, []);
      for (const task of entry.tasks) {
        const target = { source: JSON.stringify(source), session: entry.session, selected: task.id };
        rows.get(source.tab).push({ task, target });
      }
    }
    return rows;
  }
}

export function openCopilotChat(target) {
  openOverlay({ mod: "erik-conversations", kind: "dialog", frame: "none",
    width: 620, height: 460, props: { copilotTask: target } });
}

export class CopilotTranscript {
  constructor(options, cx) {
    this.options = options;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.refresh(cx);
    cx.timer.every(10000, cx => {
      if (window()?.visible) this.refresh(cx);
    });
  }

  source() {
    return sources().find(source => JSON.stringify(source) === this.options.copilotTask.source);
  }

  refresh(cx) {
    const source = this.source();
    if (this.busy || !source) return;
    this.busy = true;
    const { session, selected } = this.options.copilotTask;
    cx.spawn(async cx => {
      try {
        const [result] = await read([{ ...source, session, selected, stamp: this.stamp }]);
        if (result && result.stamp === this.stamp && this.task) return;
        this.task = result?.session === session && result.tasks?.id === selected ? result.tasks : null;
        this.stamp = this.task ? result.stamp : null;
      } catch {
        this.task = null;
        this.stamp = null;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(labels) {
    const task = this.source() && this.task;
    const back = () => closeOverlay(this.options.overlay);
    const content = v_flex().id("task-messages").flex_1().min_h(0).overflow_y_scrollbar().gap(12);
    if (!task) content.child(uiLabel(this.busy ? "Loading..." : "This subagent is no longer available."));
    else {
      for (const [i, { role, text }] of task.messages.entries())
        content.child(v_flex().id(`task-message-${i}`).flex_none().gap(4).child(uiLabel(role))
          .child(div().text_color(theme().foreground).child(text)));
      if (!task.messages.length) content.child(uiLabel(task.status === "working" ? "Working..." : "No messages recorded."));
    }
    return uiWindow("copilot-task", task?.name || "Subagent chat").size_full().track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); back(); }
      })
      .child(content)
      .child(uiFooter(uiLabel(task ? `${labels[task.status]}  /  Read only` : "Read only"), uiButton("task-back", "Back", back, "primary")));
  }
}
