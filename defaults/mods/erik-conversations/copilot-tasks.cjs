const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline");

function processes() {
  const script = `Get-CimInstance Win32_Process -Filter "Name='copilot.exe' OR Name='node.exe' OR Name='pwsh.exe' OR Name='powershell.exe'" -Property ProcessId,ParentProcessId,Name,CreationDate |
    ForEach-Object { @{pid=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name.ToLower(); started=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()} } |
    ConvertTo-Json -AsArray -Compress`;
  return JSON.parse(execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 5000 }) || "[]");
}

// A shell can host several unrelated processes. Follow only the launcher's direct chain.
function provider(source, all) {
  let current = all.find(p => p.pid === source.pid);
  if (!current || Math.abs(current.started - source.created) > 5000) return;
  const chain = [current.pid];
  const next = names => {
    const children = all.filter(p => p.parent === current.pid && p.started >= current.started && names.includes(p.name));
    if (children.length !== 1) return;
    current = children[0];
    chain.push(current.pid);
    return true;
  };
  if (source.wrapper && !next(["powershell.exe"])) return;
  if (["pwsh.exe", "powershell.exe"].includes(current.name) && !next(["node.exe", "copilot.exe"])) return;
  if (current.name === "node.exe" && !next(["copilot.exe"])) return;
  if (current.name === "copilot.exe" && chain.includes(source.foreground)) return current;
}

function sessionFor(process, root, dirs) {
  const held = [];
  for (const dir of dirs) {
    if (!dir.isDirectory() || !/^[\da-f-]{36}$/i.test(dir.name)) continue;
    const folder = path.join(root, dir.name);
    const lock = path.join(folder, `inuse.${process.pid}.lock`);
    if (!fs.existsSync(lock) || fs.statSync(lock).birthtimeMs < process.started ||
        fs.readFileSync(lock, "utf8").trim() !== String(process.pid) ||
        !fs.existsSync(path.join(folder, `inuse.${process.pid}.hold`))) continue;
    held.push(dir.name);
  }
  if (held.length === 1) return held[0];
  if (held.length !== 2) return;
  const parents = held.filter((id, i) => {
    const marker = path.join(root, id, "double-supervised");
    const child = held[1 - i];
    if (!fs.existsSync(marker) || fs.readFileSync(marker, "utf8").trim() !== child) return false;
    const metadata = fs.readFileSync(path.join(root, child, "workspace.yaml"), "utf8").split(/\r?\n/);
    return metadata.includes(`id: ${child}`) && metadata.includes(`created_by_session_id: ${id}`);
  });
  if (parents.length === 1) return parents[0];
}

const title = value => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 160) : "";

async function readTasks(file, session, cwd, selected) {
  const calls = new Map(), tasks = new Map(), messages = [];
  const input = fs.createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let first = true;
  try {
    for await (const line of lines) {
      if (!first && !line.includes('"subagent.') && !line.includes('"tool.execution_start"') &&
          !line.includes('"user.message"') && !(selected && line.includes('"assistant.message"'))) continue;
      let event;
      try { event = JSON.parse(line); } catch { if (first) return; continue; }
      const { type, agentId, data } = event;
      if (first) {
        if (type !== "session.start" || data.sessionId !== session || typeof data.context?.cwd !== "string" ||
            path.win32.normalize(data.context.cwd).toLowerCase() !== path.win32.normalize(cwd).toLowerCase()) return;
        first = false;
      } else if (type === "tool.execution_start" && data.toolName === "task") {
        calls.set(data.toolCallId, title(data.arguments?.description) || title(data.arguments?.name));
      } else if (typeof agentId === "string" && agentId && type === "subagent.started") {
        const name = calls.get(data.toolCallId) || title(data.agentDisplayName) || title(data.agentName);
        tasks.set(agentId, { id: agentId, name: name || "Subagent", status: "working" });
      } else if (tasks.has(agentId) && (type === "subagent.completed" || type === "subagent.failed")) {
        tasks.get(agentId).status = data.cancelled ? "stopped" : type === "subagent.failed" ? "error" : "done";
      } else if (tasks.has(agentId) && type === "user.message" && data.source === `agent-${session}`) {
        tasks.get(agentId).status = "working";
        if (agentId === selected) append("Parent chat", data.content);
      } else if (agentId === selected && tasks.has(agentId) && type === "assistant.message" &&
          (!data.phase || data.phase === "commentary" || data.phase === "final_answer")) {
        append("Subagent", data.content);
      }
    }
  } finally { input.destroy(); }
  if (first) return;
  if (!selected) return [...tasks.values()];
  const task = tasks.get(selected);
  if (task) return { ...task, messages };

  function append(role, content) {
    if (typeof content !== "string" || !content.trim()) return;
    const text = content.trim();
    messages.push({ role, text: text.length > 16000 ? text.slice(0, 16000) + "..." : text });
    if (messages.length > 20) messages.shift();
  }
}

async function inspect(sources, all) {
  const folders = new Map(), results = [];
  for (const source of sources) {
    const agent = provider(source, all);
    if (!agent) continue;
    try {
      const root = path.join(source.home || process.env.COPILOT_HOME || path.join(require("node:os").homedir(), ".copilot"), "session-state");
      if (!folders.has(root)) folders.set(root, fs.readdirSync(root, { withFileTypes: true }));
      const dirs = folders.get(root);
      const session = sessionFor(agent, root, dirs);
      if (!session || source.selected && source.session !== session) continue;
      const file = path.join(root, session, "events.jsonl");
      const stat = fs.statSync(file);
      const stamp = `${session}:${stat.size}:${stat.mtimeMs}`;
      if (source.stamp === stamp) {
        results.push({ address: source.address, session, stamp });
        continue;
      }
      const tasks = await readTasks(file, session, source.cwd, source.selected);
      if (tasks && sessionFor(agent, root, fs.readdirSync(root, { withFileTypes: true })) === session)
        results.push({ address: source.address, session, stamp, tasks });
    } catch {
      // A closing session can remove its lock between listing and reading.
    }
  }
  return results;
}

if (require.main === module)
  inspect(JSON.parse(process.argv[2]), processes()).then(result => process.stdout.write(JSON.stringify(result)));
module.exports = { inspect };
