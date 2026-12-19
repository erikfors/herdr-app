import { shared, setShared, run, machines, spaces } from "herdr";

// Every workspace keeps one Terminal tab, shown above its chats and never counted as one.
// Herdr closes a workspace with its last tab, so closing every chat leaves the workspace open.
const key = space => `erik-conversations.workspace-terminal.${JSON.stringify([space.machine ?? null, space.id])}`;
const WAIT = 10000, ATTEMPTS = 3, PAUSE = 60000;
let enabled = false;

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

// Opens the Terminal tab when it is missing (new, or its shell exited). tab.new returns no ID,
// so a unique temporary name binds it on a later render. After a few silent attempts it pauses
// for a minute before trying again.
export function ensureWorkspaceTerminal(space) {
  if (!space || workspaceTerminal(space)) return;
  if (!machines().some(m => m.name === (space.machine ?? null) && m.layout === "ready")) return;
  const pending = record(space).pending;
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
