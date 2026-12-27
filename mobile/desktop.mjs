import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

const run = promisify(execFile);
const local = address => /^t[a-z0-9]+$/.test(address);
const samePath = (a, b) => typeof a === "string" && win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
const unique = rows => rows.length === 1 ? rows[0] : null;
const short = value => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) ? value.trim().slice(0, 160) : "";

async function core(method, params, timeout = 10000) {
  const task = run("hc.exe", ["connect"], { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 });
  task.child.stdin.on("error", () => task.child.kill());
  task.child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  const response = JSON.parse((await task).stdout);
  if (response.id !== 1 || response.error) throw Error("Desktop request failed.");
  return response.result;
}

export async function spaces() {
  return (await core("doc.get", { name: "herdr-app" })).value?.spaces ?? [];
}

// The foreground can stay pwsh even after Copilot exits. Follow only the known
// launcher chain, never search through an agent's descendants.
async function processes() {
  const script = `Get-CimInstance Win32_Process -Filter "Name='copilot.exe' OR Name='node.exe' OR Name='pwsh.exe' OR Name='powershell.exe'" -Property ProcessId,ParentProcessId,Name,CreationDate |
    ForEach-Object { @{pid=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name.ToLower(); started=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()} } |
    ConvertTo-Json -AsArray -Compress`;
  const { stdout } = await run("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { timeout: 8000, windowsHide: true });
  return JSON.parse(stdout || "[]");
}

export function provider(t, all) {
  const root = all.find(p => p.pid === t.pid);
  if (!root || !t.foreground || !Number.isSafeInteger(t.created_ms) ||
      Math.abs(root.started - t.created_ms) > 5000) return;
  const children = p => all.filter(c => c.parent === p.pid && c.started >= p.started);
  const candidates = [root];
  if (["pwsh.exe", "powershell.exe"].includes(root.name)) {
    const command = t.argv.at(-1);
    if (/^& '(?:[^']*[\\/])?copilot(?:\.(?:exe|ps1|cmd))?'(?: |$)/i.test(command)) {
      candidates.push(...children(root));
    } else {
      const wrapper = /^& '[a-z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe' '-NoLogo' '-NoProfile' '-NoExit' '-Command' '\$env:COPILOT_HOME = ''[^']+''; /i;
      if (root.name !== "pwsh.exe" || !wrapper.test(command)) return;
      const shell = unique(children(root));
      if (shell?.name !== "powershell.exe") return;
      const launcher = unique(children(shell));
      const npm = /; & ''[a-z]:\\[^']+\\node\.exe'' ''[a-z]:\\[^']+\\node_modules\\@github\\copilot\\npm-loader\.js'' /i;
      if (launcher?.name === "node.exe" && npm.test(command)) candidates.push(launcher);
      else if (launcher?.name === "copilot.exe" && /; & ''[a-z]:\\[^']+\\copilot\.exe'' /i.test(command)) candidates.push(launcher);
      else return;
    }
  }
  for (const p of candidates.filter(p => p.name === "node.exe")) candidates.push(...children(p));
  const agent = unique(candidates.filter(p => p.name === "copilot.exe"));
  if (agent && [root.pid, agent.pid, agent.parent].includes(t.foreground.pid)) return agent;
}

export async function sessionFor(agent, home, dirs, folder) {
  if (!agent) return;
  const held = [];
  for (const dir of dirs) {
    if (!dir.isDirectory() || !/^[\da-f-]{36}$/i.test(dir.name)) continue;
    const path = join(home, dir.name);
    const lock = join(path, `inuse.${agent.pid}.lock`);
    try {
      if ((await stat(lock)).birthtimeMs < agent.started || (await readFile(lock, "utf8")).trim() !== String(agent.pid)) continue;
      await stat(join(path, `inuse.${agent.pid}.hold`));
      held.push(dir.name);
      if (held.length > 2) return { reason: "multiple" };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const matches = [];
  for (const session of held) {
    const path = join(home, session);
    try {
      const file = await open(join(path, "events.jsonl"));
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(16384), 0, 16384, 0);
        const event = JSON.parse(buffer.toString("utf8", 0, bytesRead).split("\n")[0]);
        if (event.type !== "session.start" || event.data.sessionId !== session || !samePath(event.data.context?.cwd, folder)) continue;
        if (held.length === 1) return { session };
        const child = held.find(id => id !== session);
        if ((await readFile(join(path, "double-supervised"), "utf8")).trim() !== child) continue;
        const metadata = (await readFile(join(home, child, "workspace.yaml"), "utf8")).split(/\r?\n/);
        if (metadata.includes(`id: ${child}`) && metadata.includes(`created_by_session_id: ${session}`))
          matches.push(session);
      } finally { await file.close(); }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (held.length > 1) return matches.length === 1 ? { session: matches[0] } : { reason: "multiple" };
}

export function singlePane(tab) {
  if (tab.floating?.length) return;
  let node = tab.root;
  while (node?.type === "row" || node?.type === "column") node = unique(node.children);
  if (node?.type === "block" && node.content?.terminal) return node;
}

function describe(space, tab, index, pane, terminal, shared) {
  const key = JSON.stringify([null, space, tab.id]);
  const name = shared[`erik-conversations.chat-name.v1.${key}`];
  const receipt = shared[`erik-conversations.chat-title.v1.${key}`];
  const native = short(tab.name);
  const requested = name?.schemaVersion === 1 && name.token === native && short(name.title);
  const topic = short(terminal?.title).replace(/\s+[-\u2013\u2014|]\s+(?:GitHub )?Copilot(?: CLI)?$/i, "");
  const saved = pane && receipt?.schemaVersion === 1 && receipt.token === native && !receipt.retired && !receipt.manual &&
    receipt.workspaceId === space && receipt.tab === tab.id && receipt.machine === null &&
    receipt.pane === pane.id && receipt.terminal === pane.content.terminal &&
    (!terminal || receipt.pid === terminal.pid) && short(receipt.title);
  const title = (native.startsWith("Chat pending ") ? requested || saved : native) || topic || `Chat ${index + 1}`;
  return { title, topic, agent: short(terminal?.status?.app) || "unknown" };
}

export function sameChat(a, b) {
  return !!a?.session && !!b && ["core", "space", "tab", "pane", "address", "created", "root", "pid", "started", "session"]
    .every(key => a[key] === b[key]);
}

function sessionHome(desktop) {
  return join(desktop.copilotHome ?? process.env.COPILOT_HOME ?? join(homedir(), ".copilot"), "session-state");
}

export function appDirectory(desktop = {}) {
  return desktop.appHome ?? process.env.HERDR_APP_HOME ??
    join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr-app");
}

async function sharedState(home) {
  return readFile(join(home, "shared.json"), "utf8")
    .then(JSON.parse, error => { if (error.code === "ENOENT") return {}; throw error; });
}

function tabs({ desktop, folder }, layout, list, shared) {
  const space = unique(layout.filter(s => s.id === desktop.space));
  if (!space || space.machine != null) return;
  const base = shared[`erik-conversations.workspace-terminal.${JSON.stringify([null, space.id])}`]?.tab;
  const rows = [];
  for (const [index, tab] of space.tabs.entries()) {
    if (tab.id === base || tab.name === "Terminal") continue;
    const pane = singlePane(tab);
    const address = pane?.content.terminal;
    const candidates = local(address) ? list.terminals.filter(t => t.address === address) : [];
    const t = unique(candidates.filter(t => t.labels?.["herdr.space"] === space.id && t.labels["herdr.tab"] === tab.id));
    const row = { ...describe(space.id, tab, index, pane, t, shared), space: space.id, tab: tab.id,
      status: local(address) && !candidates.length ? "saved" : "unavailable" };
    const entry = { row };
    rows.push(entry);
    if (!t || candidates.length !== 1 || t.parent || t.state !== "live" || !t.reported || t.status?.app !== "copilot" ||
        !samePath(t.cwd, folder) || !pane.id || !tab.id ||
        !Number.isSafeInteger(t.turn) || !Number.isSafeInteger(t.created_ms) ||
        !unique(space.tabs.filter(other => other.id === tab.id))) continue;
    row.activity = { address, created: t.created_ms, turn: t.turn, state: t.status.state, since: t.status_ms };
    Object.assign(entry, { pane, terminal: t });
  }
  return rows;
}

export async function activity(workspaces) {
  const homes = new Map(workspaces.map(w => [appDirectory(w.desktop), null]));
  const [layout, list] = await Promise.all([
    spaces(), core("terminal.list", {}),
    ...[...homes.keys()].map(async home => homes.set(home, await sharedState(home))),
  ]);
  return workspaces.flatMap(w => {
    const rows = tabs(w, layout, list, homes.get(appDirectory(w.desktop))) ?? [];
    return rows.filter(({ row }) => row.activity).map(({ row }) => ({ ...row, workspace: w.id }));
  });
}

export async function directory(workspace) {
  const { desktop, folder } = workspace;
  const home = sessionHome(desktop);
  const [layout, hello, list, all, dirs, shared] = await Promise.all([
    spaces(), core("hello", {}), core("terminal.list", { labels: { "herdr.space": desktop.space } }),
    processes(), readdir(home, { withFileTypes: true }), sharedState(appDirectory(desktop)),
  ]);
  const rows = tabs(workspace, layout, list, shared);
  if (!rows || !hello.core?.id) throw Error("Workspace not connected.");
  for (const { row, pane, terminal: t } of rows) {
    if (!t) continue;
    const agent = provider(t, all);
    const identity = await sessionFor(agent, home, dirs, folder);
    if (!identity?.session) {
      if (identity?.reason) row.reason = identity.reason;
      continue;
    }
    Object.assign(row, { core: hello.core.id, pane: pane.id, address: t.address, created: t.created_ms,
      root: t.pid, pid: agent.pid, started: agent.started, session: identity.session, turn: t.turn,
      status: ({ idle: "live", done: "live", working: "busy", blocked: "blocked" })[t.status.state] ?? "unavailable" });
  }
  return rows.map(({ row }) => row);
}

export function blankComposer(screen) {
  return screen.complete && /^╻▄+[ \t]*\r?\n┃[ \t]*\r?\n╹▀+[ \t]*\r?\n[^\n]*\/ commands\b[^\n]*$/u.test(
    screen.text.trimEnd().slice(screen.text.lastIndexOf("╻")));
}

function submission(events, marker) {
  const [sent, ...later] = events.filter(e => e.type === "user.message" && !e.agentId);
  if (!sent?.data.content?.startsWith(`# ${marker} `) || !sent.data.messageId || !sent.data.interactionId) return;
  // Autopilot records its completion reminder as another user message in the same client turn.
  if (later.every(({ data }) => sent.data.agentMode === "autopilot" && sent.data.clientTurnId &&
      data.clientTurnId === sent.data.clientTurnId && data.source === "autopilot" &&
      data.isAutopilotContinuation === true && data.agentMode === "autopilot")) return sent;
}

export function resultFor(events, marker) {
  const sent = submission(events, marker);
  if (!sent) return;
  const stream = events.slice(events.indexOf(sent)).filter(e => !e.agentId);
  const starts = stream.flatMap((e, i) => e.type === "user.message" ? [i] : []);
  for (const [index, start] of starts.entries()) {
    const turn = stream.slice(start, starts[index + 1]);
    const { interactionId } = turn[0].data;
    if (!interactionId) return;
    const messages = turn.filter(e => e.type === "assistant.message" && !e.data.parentToolCallId &&
      e.data.originatingMessageId === sent.data.messageId && e.data.interactionId === interactionId);
    const finals = messages.filter(e => !e.data.toolRequests?.length && e.data.phase === "final_answer");
    const answer = finals.length ? unique(finals) : unique(messages.filter(e =>
      sent.data.agentMode === "autopilot" && e.data.toolRequests?.some(r => r.name === "task_complete")));
    if (!answer) {
      if (finals.length) return;
      continue;
    }
    const { turnId, toolRequests } = answer.data;
    const tail = turn.slice(turn.indexOf(answer) + 1);
    const end = tail.findIndex(e => e.type === "assistant.turn_end" && e.data.turnId === turnId);
    if (end < 0) return;
    if (finals.length) return answer.data.content?.trim();
    const call = unique(toolRequests.filter(r => r.name === "task_complete"));
    if (!call?.toolCallId || typeof call.arguments?.summary !== "string") return;
    const done = tail.findIndex(e => e.type === "tool.execution_complete" && e.data.success === true &&
      e.data.toolCallId === call.toolCallId && e.data.turnId === turnId && e.data.interactionId === interactionId);
    if (done >= 0 && tail.slice(done + 1, end).some(e => e.type === "session.task_complete" &&
        e.data.success === true && e.data.summary === call.arguments.summary)) return call.arguments.summary.trim();
  }
}

async function appended(file, start) {
  const length = (await file.stat()).size - start;
  if (length < 0 || length > 4 * 1024 * 1024) throw Error("Cannot verify this turn.");
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, start);
  return buffer.toString("utf8", 0, bytesRead).split("\n").slice(0, -1).filter(Boolean).map(line => JSON.parse(line));
}

export function pendingAction(events, session) {
  const last = events.findLast(e => ["tool.execution_start", "tool.execution_complete", "user.message",
    "assistant.turn_end", "permission.requested", "permission.completed", "permission.resolved"].includes(e.type));
  if (!last || last.agentId) return;
  if (last.type === "permission.requested") {
    const { ownerSessionId, permissionRequest: request, promptRequest } = last.data;
    if (ownerSessionId !== session || !request?.toolCallId || request.toolCallId !== promptRequest?.toolCallId) return;
    const tool = events.findLast(e => e.type === "tool.execution_start" && e.data.toolCallId === request.toolCallId);
    if (!tool || tool.agentId) return;
    // Raw command lines can contain credentials. Leave them in the desktop dialog.
    const operation = promptRequest.commandIdentifiers?.map(short).filter(Boolean).join(", ") || short(tool.data.toolName);
    const intention = short(request.intention) || short(promptRequest.intention) || short(tool.data.arguments?.description);
    return [operation, intention].filter(Boolean).join(": ");
  }
  if (last.type !== "tool.execution_start") return;
  const { toolName, arguments: args, toolTitle } = last.data;
  if (toolName === "ask_user") return short(args.message);
  return short(args?.description) || short(toolTitle) || short(toolName);
}

export async function blocker(workspace, target) {
  const current = (await directory(workspace)).find(row => sameChat(row, target));
  if (current?.status !== "blocked" || current.turn !== target.turn) return;
  const file = await open(join(sessionHome(workspace.desktop), target.session, "events.jsonl"));
  try {
    const size = (await file.stat()).size;
    const length = Math.min(size, 65536);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    const events = buffer.toString("utf8", 0, bytesRead).split("\n").slice(size > length ? 1 : 0, -1)
      .filter(Boolean).map(line => JSON.parse(line));
    return pendingAction(events, target.session);
  } finally { await file.close(); }
}

export async function deliver(workspace, target, message) {
  const terminal = target.address;
  const current = unique((await directory(workspace)).filter(row => sameChat(target, row)));
  if (current?.status !== "live" || current.turn !== target.turn) return { status: "changed" };
  const path = join(sessionHome(workspace.desktop), target.session);
  const file = await open(join(path, "events.jsonl"));
  try {
    const start = (await file.stat()).size;
    const agent = provider(await core("terminal.get", { terminal }), await processes());
    if (agent?.pid !== target.pid || agent.started !== target.started) return { status: "changed" };
    const screen = await core("terminal.read", { terminal, lines: 0 });
    if (!blankComposer(screen)) return { status: "draft" };
    const t = await core("terminal.get", { terminal });
    if (t.state !== "live" || t.status?.app !== "copilot" || !["idle", "done"].includes(t.status.state) ||
        !t.reported || t.pid !== target.root || ![target.root, target.pid, agent.parent].includes(t.foreground?.pid) ||
        t.created_ms !== target.created || t.turn !== target.turn || t.labels?.["herdr.space"] !== target.space ||
        t.labels["herdr.tab"] !== target.tab || t.address !== terminal) return { status: "changed" };
    if ((await readFile(join(path, `inuse.${agent.pid}.lock`), "utf8")).trim() !== String(agent.pid))
      return { status: "changed" };
    const marker = `herdr-phone-${randomUUID()}`;
    const text = `# ${marker} One request from the workspace lead for you. Do not forward, delegate or contact other agents. ` +
      `Keep existing permissions. Pause for a blocker or consequential decision. Give a short final answer without logs or secrets. ` +
      `For a blocker start with "Blocker:" and name the missing input. ` +
      `For a decision return only JSON with string fields question, action, recommendation, tradeoff. ` +
      `The user's request is ${JSON.stringify(message).replace(/[\u007f-\u009f\u2028\u2029]/g, " ")}`;
    // "done" is idle with an unseen answer. hc only accepts "idle" or "working" for if.
    const sent = await core("terminal.send", { terminal, text, wait: true, timeout: 120,
      ...(t.status.state === "idle" && { if: "idle" }) }, 195000);
    if (sent.turn !== target.turn || sent.wait?.terminal !== terminal) return { status: "uncertain" };
    let wait = sent.wait;
    if (wait.reason === "not_started") {
      // A slow provider can record the submission after hc's start deadline.
      for (let i = 0; i < 20; i++) {
        if (submission(await appended(file, start), marker)) break;
        await sleep(500);
      }
      wait = await core("terminal.wait", { terminal, timeout: 120 }, 125000);
    }
    for (let checks = 0; wait.reason === "timeout" && checks < 4; checks++)
      wait = await core("terminal.wait", { terminal, timeout: 120 }, 125000);
    const after = unique((await directory(workspace)).filter(row => sameChat(target, row)));
    if (!after || after.turn !== sent.turn + 1) return { status: "uncertain" };
    if (!["live", "blocked"].includes(after.status)) return { status: "uncertain" };
    for (let attempt = 0; attempt < 10; attempt++) {
      const events = await appended(file, start);
      if (after.status === "blocked" && submission(events, marker)) return { status: "blocked", target: after };
      const reply = resultFor(events, marker);
      if (reply) return { status: "answered", reply, target: after };
      await sleep(150);
    }
    return { status: "uncertain" };
  } finally { await file.close(); }
}
