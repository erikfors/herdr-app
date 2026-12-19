import { shared, setShared, run, spaces, panes, agents } from "herdr";
import { spaceScope, machineReady } from "./shared-state.js";

// Every workspace keeps one Terminal tab, shown above its chats and never counted as one.
// Herdr closes a workspace with its last tab, so closing every chat leaves the workspace open.
const key = space => `erik-conversations.workspace-terminal.${spaceScope(space)}`;
const WAIT = 10000, ATTEMPTS = 3, PAUSE = 60000;
let enabled = false;
const closing = new Set();

// Production composition turns on keeping every workspace's Terminal open; tests opt in.
export function configureWorkspaceTerminals(value) { enabled = value === true; }

export function ensureWorkspaceTerminals() {
  if (enabled) for (const space of spaces()) ensureWorkspaceTerminal(space);
}

function record(space) {
  const value = shared(key(space));
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function workspaceTerminal(space) {
  const id = record(space).tab;
  return typeof id === "string" ? space.tabs.find(tab => tab.id === id) ?? null : null;
}

export const isWorkspaceTerminal = (space, tab) => record(space).tab === tab.id;

export const chatTabs = space => space.tabs.filter(tab => !isWorkspaceTerminal(space, tab));

export function bindWorkspaceTerminal(space, tab) {
  setShared(key(space), { tab: tab.id });
  run("tab.rename", { id: tab.id, name: "Terminal" });
}

// A tab running nothing but its shell: safe to adopt as the Terminal, or to close as a spare one.
function plainShell(tab) {
  const own = panes().filter(p => p.tab === tab.id);
  return own.length === 1 && own[0].program?.key === "shell" && !agents().some(a => a.tab === tab.id);
}

// Opens the Terminal tab when it is missing (new, or its shell exited). tab.new returns no ID,
// so a unique temporary name binds it on a later render. After a few silent attempts it pauses
// for a minute before trying again. A workspace made elsewhere (Ctrl+Shift+N) already has a
// plain shell tab, and older workspaces may have an unbound "Terminal": those are adopted.
export function ensureWorkspaceTerminal(space) {
  if (!space || !machineReady(space)) return;
  const bound = workspaceTerminal(space);
  if (bound) {
    // An idle spare "Terminal" left by an older version would show as a chat. The list keeps the
    // tab for a few redraws after the close, and closing a gone tab fails loudly: close it once.
    for (const tab of space.tabs)
      if (tab !== bound && tab.named && tab.name === "Terminal" && !closing.has(tab.id) && plainShell(tab)) {
        closing.add(tab.id);
        run("tab.close", { id: tab.id, confirmed: true });
      }
    return;
  }
  const pending = record(space).pending;
  if (!pending) {
    const only = space.tabs.length === 1 && !space.tabs[0].named ? space.tabs[0] : null;
    const adopt = space.tabs.find(tab => tab.named && tab.name === "Terminal" && plainShell(tab)) ??
      (only && plainShell(only) ? only : null);
    if (adopt) return bindWorkspaceTerminal(space, adopt);
    // A brand-new workspace's first tab reports its shell a moment later.
    if (only && !panes().some(p => p.tab === only.id)) return;
  }
  if (pending && typeof pending.token === "string") {
    const tab = space.tabs.find(t => t.named && t.name === pending.token);
    if (tab) return bindWorkspaceTerminal(space, tab);
    if (Date.now() < pending.until) return;
  }
  let attempts = Number.isSafeInteger(pending?.attempts) ? pending.attempts : 0;
  if (attempts >= ATTEMPTS) {
    if (Date.now() < pending.until + PAUSE) return;
    attempts = 0;
  }
  const token = `Terminal pending ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  setShared(key(space), { pending: { token, until: Date.now() + WAIT, attempts: attempts + 1 } });
  run("tab.new", { space: space.id, name: token, focus: false });
}
