import { exec, terminals, panes, spaces, machines, run, shared, setShared } from "herdr";
import { ensureWorkspaceTerminal } from "./workspace-terminal.js";

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// A chat is its tab's terminals plus every live descendant reached through parent links.
export function chatMembers(tab) {
  const live = terminals().filter(t => t.state !== "finished");
  const roots = [...new Set(panes().filter(p => p.tab === tab && p.terminal).map(p => p.terminal))]
    .filter(address => live.some(t => t.address === address));
  const depth = new Map(roots.map(address => [address, 0]));
  for (let changed = true; changed;) {
    changed = false;
    for (const t of live) if (!depth.has(t.address) && depth.has(t.parent)) {
      depth.set(t.address, depth.get(t.parent) + 1); changed = true;
    }
  }
  const subagents = [...depth.keys()].filter(address => !roots.includes(address));
  // Children first, so nothing outlives its parent being stopped.
  const ordered = [...depth.keys()].sort((a, b) => depth.get(b) - depth.get(a));
  return { roots, subagents, ordered };
}

export function chatControlPrompt(action, subagents) {
  const helpers = subagents ? ` and its ${plural(subagents, "subagent")}` : "";
  if (action === "stop") return { title: "Stop chat?", body: `Interrupts the chat${helpers}.`, button: "Stop" };
  if (action === "force") return { title: "Force stop chat?",
    body: `Ends the chat${helpers} now. The chat may close.`, button: "Force stop" };
  return { title: "Close chat?", body: `Ends the chat${helpers}.`, button: "Close" };
}

const findSpace = target => spaces().find(s => s.id === target.space && (s.machine ?? null) === (target.machine ?? null));

function blocked(target) {
  const space = findSpace(target);
  if (!space?.tabs?.some(t => t.id === target.tab)) return "This chat is already gone.";
  const machine = machines().find(m => (m.name ?? null) === (space.machine ?? null));
  if (machine && machine.layout !== "ready") return "Its machine is offline.";
  return null;
}

// Tabs the user closed on purpose; an agent shortcut whose chat is among them starts fresh.
const closedKey = "erik-conversations.closed-tabs";
export function closedOnPurpose(id) {
  const closed = shared(closedKey);
  return Array.isArray(closed) && closed.includes(id);
}

// Returns null when done, or one short line saying what went wrong.
// pause(ms) waits; tab.new only adds its tab a moment after it is asked.
export async function controlChat(action, target, pause) {
  const reason = blocked(target);
  if (reason) return reason;
  const { roots, ordered } = chatMembers(target.tab);
  if (action === "stop") {
    let failed = 0;
    for (const address of ordered) {
      try {
        const response = await exec("hc", ["interrupt", address, "--json", "--timeout", "3"], { timeout: 5000 });
        if (response?.code !== 0) failed++;
      } catch { failed++; }
    }
    return failed ? `Couldn't stop ${failed} of ${ordered.length}.` : null;
  }
  // Herdr closes a workspace with its last tab (a forced chat's tab goes when its terminal
  // ends), so a workspace without its Terminal tab gets it first.
  const tabCount = () => findSpace(target)?.tabs?.length ?? 0;
  if (tabCount() === 1) {
    ensureWorkspaceTerminal(findSpace(target));
    for (let waited = 0; tabCount() < 2 && waited < 5000; waited += 100) await pause(100);
    if (tabCount() < 2) return `Couldn't keep the workspace open, so the chat ${action === "close" ? "stays" : "keeps running"}.`;
  }
  const closed = shared(closedKey);
  setShared(closedKey, [...(Array.isArray(closed) ? closed.filter(id => id !== target.tab) : []), target.tab].slice(-50));
  const kill = action === "force" ? ordered : ordered.filter(address => !roots.includes(address));
  for (const address of kill) run("terminal.kill", { terminal: address });
  if (action === "close") run("tab.close", { id: target.tab, confirmed: true });
  return null;
}
