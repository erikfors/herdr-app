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

function copilotLauncher(argv) {
  if (!Array.isArray(argv) || typeof argv[0] !== "string") return null;
  const executable = argv[0].split(/[\\/]/).pop().toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, "");
  if (["copilot", "github-copilot"].includes(executable)) return "copilot";
  if (executable === "node" && typeof argv[1] === "string" && /[\\/]@github[\\/]+copilot[\\/]/i.test(argv[1])) return "copilot";
  if (["pwsh", "powershell"].includes(executable)) {
    const flags = argv.slice(1, -1).join(" ");
    if (flags === "-NoExit -Command" || flags === "-NoLogo -NoExit -Command")
      return copilotLauncher(powershellWords(argv.at(-1)));
    if (argv.length === 6 && flags === "-NoLogo -NoProfile -NoExit -Command" && pstackLoader(argv[5])) return "pstack";
  }
  return null;
}

function pstackLoader(line) {
  if (typeof line !== "string" || /[\r\n\u2018-\u201b]/.test(line)) return false;
  const [home, budget, skills, session, command, extra] = line.split("; ");
  if (!command || extra !== undefined || !/^\$env:COPILOT_HOME = '[a-z]:\\[^']+'$/i.test(home) ||
      !/^\$env:SKILL_CHAR_BUDGET = '\d+'$/.test(budget) ||
      skills !== "Remove-Item Env:\\COPILOT_SKILLS_DIRS -ErrorAction SilentlyContinue" ||
      session !== "Remove-Item Env:\\COPILOT_AGENT_SESSION_ID -ErrorAction SilentlyContinue") return false;
  const loader = /^& '[a-z]:\\[^']+\\node\.exe' '[a-z]:\\[^']+\\node_modules\\@github\\copilot\\npm-loader\.js' /i.exec(command);
  return loader !== null && /^--no-auto-update --agent [\w.-]+ --model [\w.-]+ --reasoning-effort \w+ --add-dir '[a-z]:\\[^']+'$/i
    .test(command.slice(loader[0].length));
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

function uniqueBy(rows, field) {
  const index = new Map();
  for (const row of rows) {
    const key = row[field];
    index.set(key, index.has(key) ? null : row);
  }
  return index;
}

function titleSources() {
  return { panes: uniqueBy(panes(), "tab"), agents: uniqueBy(agents(), "tab"),
    terminals: uniqueBy(terminals(), "address") };
}

function origin(space, tab, sources) {
  const pane = sources.panes.get(tab.id);
  if (!pane || typeof pane.pane !== "string" || !pane.pane || pane.pane.length > 512 ||
      typeof pane.terminal !== "string" || !pane.terminal || pane.terminal.length > 512 ||
      pane.program?.key !== "copilot") return null;
  const terminal = sources.terminals.get(pane.terminal), agent = sources.agents.get(tab.id);
  const launcher = copilotLauncher(terminal?.argv);
  if (!agent || terminal?.state !== "live" || !Number.isSafeInteger(terminal.pid) || terminal.pid <= 0 ||
      !launcher || terminal.program?.key !== "copilot" ||
      agent.address !== pane.terminal || agent.pane !== pane.pane || agent.space !== space.id ||
      agent.program?.key !== "copilot") return null;
  const foreground = terminal.foreground;
  if (foreground != null && foreground.pid !== terminal.pid &&
      ![launcher, "copilot"].includes(copilotLauncher(foreground.argv))) return null;
  const title = typeof terminal.title === "string" && terminal.title.length <= 512 &&
    pane.title === terminal.title && agent.title === terminal.title ? terminal.title : null;
  return { pane: pane.pane, terminal: pane.terminal, pid: terminal.pid, launcher, title, preview: terminal.turn === 0 };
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

function savedReceipt(space, tab, key) {
  const value = shared(key);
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
  const supported = launch.agentKey === "copilot" || (launch.agentKey === "pstack" && launch.machine === null);
  if (!active() || launch.title !== "" || !supported ||
      !Array.isArray(launch.beforeTerminals) || launch.beforeTerminals.length > 512 ||
      !launch.beforeTerminals.every(id => typeof id === "string" && id.length > 0 && id.length <= 512)) return;
  const key = titleKey({ machine: launch.machine, id: launch.workspaceId }, { id: launch.tab });
  arming.set(key, { launch, until: Date.now() + armWindowMs });
  arm(key, spaces(), titleSources);
});

// Enrolls a new untitled chat once its own Copilot terminal reports, which can
// take a moment after the tab appears.
function arm(key, all, sources) {
  const { launch, until } = arming.get(key);
  const space = all.find(s => s.id === launch.workspaceId && (s.machine ?? null) === launch.machine);
  const tab = space?.tabs.find(t => t.id === launch.tab);
  if (shared(key) != null || Date.now() > until || (space && !tab) ||
      tab && tab.named && tab.name !== launch.token) return void arming.delete(key);
  if (!tab || !machineReady(space)) return;
  const source = origin(space, tab, sources());
  if (!source) return;
  arming.delete(key);
  if (source.launcher !== launch.agentKey || launch.beforeTerminals.includes(source.terminal)) return;
  setShared(key, { schemaVersion: 1, machine: launch.machine, workspaceId: space.id,
    tab: tab.id, token: launch.token, pane: source.pane, terminal: source.terminal,
    pid: source.pid, initialTitle: source.title ?? "", title: source.preview ? null : sessionTitle(source), manual: false });
  verified.add(key);
}

export function reconcileChatTitles(all) {
  const titles = new Map();
  if (!active()) return titles;
  let snapshot;
  const sources = () => snapshot ??= titleSources();
  for (const key of arming.keys()) arm(key, all, sources);
  for (const space of all) {
    if (!machineReady(space)) continue;
    for (const tab of space.tabs) {
      const key = titleKey(space, tab), receipt = savedReceipt(space, tab, key);
      if (!receipt || receipt.manual || receipt.retired) continue;
      if (tab.named && tab.name !== receipt.token) {
        setShared(key, { ...receipt, manual: true });
        verified.delete(key);
        continue;
      }
      const source = origin(space, tab, sources());
      if (!source) {
        if (receipt.title) titles.set(tab, receipt.title);
        continue;
      }
      if (!sameOrigin(source, receipt)) {
        // Only a process this mount saw can be called replaced; a cold restore stays uncertain.
        if (verified.has(key)) setShared(key, { ...receipt, retired: true });
        verified.delete(key);
        continue;
      }
      verified.add(key);
      const title = receipt.title ?? sessionTitle(source);
      if (!source.preview && title !== receipt.title) setShared(key, { ...receipt, title });
      if (title) titles.set(tab, title);
    }
  }
  return titles;
}

export function chatDisplayTitle(space, tab, titles) {
  return titles.get(tab) ?? chatLaunchTitle(space, tab) ??
    (tab.named ? tab.name : tab.panes > 1 ? `${tab.index}  ${tab.panes} panes` : `Chat ${tab.index}`);
}
