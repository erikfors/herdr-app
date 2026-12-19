import { spaces, panes, agents, terminals, shared, setShared } from "herdr";
import { machineReady } from "./shared-state.js";
import { registerChatLaunchObserver, hasLaunchProfileAdapter, chatLaunchTitle } from "./chat-launcher.js";

let enabled = false;
// Receipts whose origin this mount has seen, so a later different process retires them.
const verified = new Set();
// Untitled Copilot launches still waiting for their terminal to report.
const arming = new Map();
const armWindowMs = 120000;
const titleKey = (space, tab) => `erik-conversations.chat-title.v1.${JSON.stringify([space.machine ?? null, space.id, tab.id])}`;
const active = () => enabled && hasLaunchProfileAdapter();
const sameOrigin = (source, receipt) => source.pane === receipt.pane &&
  source.terminal === receipt.terminal && source.pid === receipt.pid;

// Every Conversations view init re-enables titles; only a real change resets launches still arming.
export function configureChatTitles(value) {
  if (enabled === (value === true)) return;
  enabled = value === true; verified.clear(); arming.clear();
}

// Copilot itself, (on Windows) the node process its npm shim starts, or the app's own
// PowerShell wrapper `pwsh -NoExit -Command "& 'copilot' ..."` around either.
function copilotCommand(argv) {
  if (!Array.isArray(argv) || typeof argv[0] !== "string") return false;
  const executable = argv[0].split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
  if (["copilot", "github-copilot"].includes(executable)) return true;
  if (["pwsh", "powershell"].includes(executable)) {
    const flags = argv.slice(1, -1);
    const words = powershellWords(argv.at(-1));
    return (flags.join(" ") === "-NoExit -Command" || flags.join(" ") === "-NoLogo -NoExit -Command") &&
      words !== null && copilotCommand(words);
  }
  return executable === "node" && typeof argv[1] === "string" && /[\\/]@github[\\/]+copilot[\\/]/i.test(argv[1]);
}

// The words back from the app's `powershell_line` (`& 'a' 'it''s'`), or null for any other command.
function powershellWords(line) {
  if (typeof line !== "string" || !line.startsWith("& ")) return null;
  const quotes = "'\u2018\u2019\u201a\u201b", words = [];
  for (let i = 2; i < line.length;) {
    if (line[i] === " ") { i++; continue; }
    if (!quotes.includes(line[i])) return null;
    let word = "";
    for (i++; i < line.length; i++) {
      if (!quotes.includes(line[i])) { word += line[i]; continue; }
      if (quotes.includes(line[i + 1])) { word += line[++i]; continue; }
      break;
    }
    if (i >= line.length) return null;
    words.push(word); i++;
  }
  return words.length ? words : null;
}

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
  if (terminal.state !== "live" || !Number.isSafeInteger(terminal.pid) || terminal.pid <= 0 ||
      !copilotCommand(terminal.argv) || terminal.program?.key !== "copilot" ||
      (terminal.foreground != null && terminal.foreground.pid !== terminal.pid && !copilotCommand(terminal.foreground.argv)) ||
      agent.address !== pane.terminal || agent.pane !== pane.pane || agent.space !== space.id ||
      agent.program?.key !== "copilot") return null;
  const title = typeof terminal.title === "string" && terminal.title.length <= 512 &&
    pane.title === terminal.title && agent.title === terminal.title ? terminal.title : null;
  return { pane: pane.pane, terminal: pane.terminal, pid: terminal.pid, title };
}

// Copilot titles the terminal "<session title> - GitHub Copilot" once a prompt is in.
function sessionTitle(source) {
  if (source.title === null) return null;
  return usefulTitle(source.title.replace(/\s+[-\u2013\u2014|]\s+(?:GitHub\s+)?Copilot(?:\s+CLI)?\s*$/i, ""), source);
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
  const key = titleKey({ machine: launch.machine, id: launch.workspaceId }, { id: launch.tab });
  arming.set(key, { launch, until: Date.now() + armWindowMs });
  arm(key);
});

// Enrolls a new untitled chat once its own Copilot terminal reports, which can
// take a moment after the tab appears.
function arm(key) {
  const { launch, until } = arming.get(key);
  const space = spaces().find(s => s.id === launch.workspaceId && (s.machine ?? null) === launch.machine);
  const tab = space?.tabs.find(t => t.id === launch.tab);
  if (shared(key) != null || Date.now() > until || (space && !tab) ||
      tab && tab.named && tab.name !== launch.token) return void arming.delete(key);
  if (!tab || !machineReady(space)) return;
  const source = origin(space, tab);
  if (!source) return;
  arming.delete(key);
  if (launch.beforeTerminals.includes(source.terminal)) return;
  setShared(key, { schemaVersion: 1, machine: launch.machine, workspaceId: space.id,
    tab: tab.id, token: launch.token, pane: source.pane, terminal: source.terminal,
    pid: source.pid, initialTitle: source.title ?? "", title: sessionTitle(source), manual: false });
  verified.add(key);
}

export function reconcileChatTitles() {
  if (!active()) return;
  for (const key of [...arming.keys()]) arm(key);
  for (const space of spaces()) {
    if (!machineReady(space)) continue;
    for (const tab of space.tabs) {
      const key = titleKey(space, tab), receipt = savedReceipt(space, tab);
      if (!receipt || receipt.manual || receipt.retired) continue;
      if (tab.named && tab.name !== receipt.token) {
        setShared(key, { ...receipt, manual: true });
        verified.delete(key);
        continue;
      }
      const source = origin(space, tab);
      if (!source) continue;
      if (!sameOrigin(source, receipt)) {
        // Only a process this mount saw can be called replaced; a cold restore stays uncertain.
        if (verified.has(key)) setShared(key, { ...receipt, retired: true });
        verified.delete(key);
        continue;
      }
      verified.add(key);
      const title = sessionTitle(source);
      if (title !== null && title !== receipt.title) setShared(key, { ...receipt, title });
    }
  }
}

function automaticTitle(space, tab) {
  if (!active() || !machineReady(space)) return null;
  const receipt = savedReceipt(space, tab);
  if (!receipt?.title || receipt.manual || receipt.retired || tab.named && tab.name !== receipt.token) return null;
  const source = origin(space, tab);
  return !source || sameOrigin(source, receipt) ? receipt.title : null;
}

export function chatDisplayTitle(space, tab) {
  const fallback = tab.panes > 1 ? `${tab.index}  ${tab.panes} panes` : `Chat ${tab.index}`;
  const automatic = automaticTitle(space, tab);
  if (automatic !== null) return automatic;
  const pending = chatLaunchTitle(space, tab);
  if (pending !== null) return pending;
  return tab.named ? tab.name : fallback;
}
