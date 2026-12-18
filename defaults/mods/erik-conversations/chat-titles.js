import { spaces, panes, agents, terminals, machines, shared, setShared } from "herdr";
import { registerChatLaunchObserver, hasLaunchProfileAdapter, chatLaunchTitle } from "./chat-launcher.js";

let enabled = false;
const observations = new Map();
const titleKey = (space, tab) => `erik-conversations.chat-title.v1.${JSON.stringify([space.machine ?? null, space.id, tab.id])}`;
const active = () => enabled && hasLaunchProfileAdapter();
const ready = space => machines().some(m => m.name === (space.machine ?? null) && m.layout === "ready");

// Explicit composition only, after the selected Copilot build's title support is verified.
export function configureChatTitles(value) { enabled = value === true; observations.clear(); }

function origin(space, tab) {
  const candidates = panes().filter(p => p.tab === tab.id);
  if (candidates.length !== 1) return null;
  const pane = candidates[0];
  if (typeof pane.pane !== "string" || !pane.pane || pane.pane.length > 512 ||
      typeof pane.terminal !== "string" || !pane.terminal || pane.terminal.length > 512 ||
      pane.program?.key !== "copilot") return null;
  const live = terminals().filter(t => t.address === pane.terminal);
  const reported = agents().filter(a => a.tab === tab.id);
  if (live.length !== 1 || reported.length !== 1) return null;
  const terminal = live[0], agent = reported[0];
  if (!Array.isArray(terminal.argv) || typeof terminal.argv[0] !== "string") return null;
  const executable = terminal.argv[0].split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
  if (terminal.state !== "live" || !Number.isSafeInteger(terminal.pid) || terminal.pid <= 0 ||
      !["copilot", "github-copilot"].includes(executable) || terminal.program?.key !== "copilot" ||
      (terminal.foreground != null && terminal.foreground.pid !== terminal.pid) ||
      agent.address !== pane.terminal || agent.pane !== pane.pane || agent.space !== space.id ||
      agent.program?.key !== "copilot") return null;
  const title = typeof terminal.title === "string" && terminal.title.length <= 512 &&
    pane.title === terminal.title && agent.title === terminal.title ? terminal.title : null;
  return { pane: pane.pane, terminal: pane.terminal, pid: terminal.pid, title };
}

function usefulTitle(value, source) {
  const title = value.trim();
  if (!title || title.length > 160 || /[\u0000-\u001f\u007f-\u009f]/.test(value) ||
      /^(?:[a-z]:[\\/]|[/\\~])/i.test(title) || title === source.terminal ||
      /^[^\s@]+@[^\s@]+$/.test(title) ||
      /^(?:ssh(?:\s+|:\/\/)\S+|(?:[\w.-]+@)?[\w.-]+:[~\\/].*)$/i.test(title) ||
      /^[\w-]+(?:\.[\w-]+)+\.?$/.test(title) ||
      /chat pending /i.test(title) || /^Workspace [a-z0-9]+-[a-z0-9]{8}$/i.test(title) ||
      /^(?:(?:github[ -])?copilot(?: cli)?|working|thinking|idle|ready|loading|terminal|shell|chat)(?:\.{3}|…)?$/i.test(title)) return null;
  return title;
}

function savedReceipt(space, tab) {
  const value = shared(titleKey(space, tab));
  const id = v => typeof v === "string" && v.length > 0 && v.length <= 512;
  if (value?.schemaVersion !== 1 || value.machine !== (space.machine ?? null) ||
      value.workspaceId !== space.id || value.tab !== tab.id || !id(value.token) ||
      !value.token.startsWith("Chat pending ") || !id(value.pane) || !id(value.terminal) ||
      !Number.isSafeInteger(value.pid) || value.pid <= 0 || typeof value.manual !== "boolean" ||
      (value.retired !== undefined && typeof value.retired !== "boolean") ||
      typeof value.initialTitle !== "string" || value.initialTitle.length > 512 ||
      (value.title !== null && (typeof value.title !== "string" || usefulTitle(value.title, value) !== value.title))) return null;
  return value;
}

registerChatLaunchObserver(launch => {
  if (!active() || launch.title !== "" || launch.agentKey !== "copilot" ||
      !Array.isArray(launch.beforeTerminals) || launch.beforeTerminals.length > 512 ||
      !launch.beforeTerminals.every(id => typeof id === "string" && id.length > 0 && id.length <= 512)) return;
  const space = spaces().find(s => s.id === launch.workspaceId && (s.machine ?? null) === launch.machine);
  const tab = space?.tabs.find(t => t.id === launch.tab);
  if (!tab || !ready(space) || !tab.named || tab.name !== launch.token) return;
  const source = origin(space, tab), key = titleKey(space, tab);
  if (!source || source.title === null || launch.beforeTerminals.includes(source.terminal) || shared(key) != null) return;
  setShared(key, { schemaVersion: 1, machine: launch.machine, workspaceId: space.id,
    tab: tab.id, token: launch.token, pane: source.pane, terminal: source.terminal,
    pid: source.pid, initialTitle: source.title, title: null, manual: false });
  observations.set(key, source.title);
});

export function reconcileChatTitles() {
  if (!active()) return;
  const present = new Set();
  for (const space of spaces()) {
    for (const tab of space.tabs) {
      const key = titleKey(space, tab), receipt = savedReceipt(space, tab);
      if (!receipt || receipt.manual || receipt.retired) continue;
      present.add(key);
      if (!ready(space)) {
        if (observations.has(key)) observations.set(key, null);
        continue;
      }
      if (tab.named && tab.name !== receipt.token) {
        setShared(key, { ...receipt, manual: true });
        observations.delete(key);
        continue;
      }
      const source = origin(space, tab);
      if (!source) {
        // Clear freshness without forgetting that this mount verified the origin.
        if (observations.has(key)) observations.set(key, null);
        continue;
      }
      if (source.pane !== receipt.pane || source.terminal !== receipt.terminal || source.pid !== receipt.pid) {
        if (observations.has(key)) setShared(key, { ...receipt, retired: true });
        observations.delete(key);
        continue;
      }
      if (source.title === null) continue;
      if (receipt.title) { observations.set(key, source.title); continue; }
      const previous = observations.get(key);
      observations.set(key, source.title);
      const title = usefulTitle(source.title, source);
      if (tab.named || previous == null || source.title === previous || source.title === receipt.initialTitle ||
          title === null) continue;
      setShared(key, { ...receipt, title });
    }
  }
  for (const key of observations.keys()) if (!present.has(key)) {
    const receipt = shared(key);
    if (receipt?.schemaVersion === 1 && !receipt.manual && !receipt.retired) observations.set(key, null);
    else observations.delete(key);
  }
}

export function chatDisplayTitle(space, tab) {
  const fallback = tab.panes > 1 ? `${tab.index}  ${tab.panes} panes` : `Chat ${tab.index}`;
  const pending = chatLaunchTitle(space, tab);
  if (pending !== null) return pending;
  if (tab.named) return tab.name;
  if (!active() || !ready(space)) return fallback;
  const receipt = savedReceipt(space, tab), source = origin(space, tab);
  return receipt && !receipt.manual && !receipt.retired && source &&
    source.pane === receipt.pane && source.terminal === receipt.terminal && source.pid === receipt.pid ?
    receipt.title ?? fallback : fallback;
}
