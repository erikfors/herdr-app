import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as desktop from "../desktop.mjs";
import { executable } from "../lead.mjs";
import { createMobile } from "../server.mjs";
import { android } from "./device.mjs";

const [, , serial, avd] = process.argv;
assert.match(avd ?? "", /^HerdrRouting_[a-f0-9]{32}$/);
const { adb, shell, pair, start, find, tap, type } = await android(serial, avd);
const binary = executable();
const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-routing-")));
const session = `test-${randomUUID()}`;
for (const key of Object.keys(process.env)) {
  if (/^(HC_|COPILOT_|HERDR_|XDG_)/i.test(key)) delete process.env[key];
}
Object.assign(process.env, { HC_SESSION: session, HERDR_APP_HOME: root, COPILOT_HOME: join(root, "empty"),
  XDG_STATE_HOME: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root });
const workspace = { id: "maps", name: "Maps", folder: join(root, "maps"), desktop: { space: "maps", appHome: root } };
const agents = ["River survey", "Forest survey"].map((title, i) => ({
  title, tab: `tab${i}`, profile: join(root, `agent${i}`), id: randomUUID(),
}));
const profile = agent => ({ ...workspace, desktop: { ...workspace.desktop, copilotHome: agent.profile } });
const events = agent => readFileSync(join(agent.state, "events.jsonl"), "utf8")
  .split("\n").slice(0, -1).filter(Boolean).map(line => JSON.parse(line));
const hc = (args, input) => JSON.parse(execFileSync("hc.exe", args, { encoding: "utf8", input, timeout: 20000 }));
function rpc(method, params) {
  const response = hc(["connect"], JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  assert.ifError(response.error);
  return response.result;
}
async function until(check, message) {
  const deadline = Date.now() + 90000;
  do {
    const result = await check();
    if (result) return result;
    await sleep(500);
  } while (Date.now() < deadline);
  assert.fail(message);
}

let app, port, core;
try {
  mkdirSync(workspace.folder);
  const server = hc(["server", "start"]);
  assert.equal(server.live, 0);
  assert.equal(server.finished, 0);
  assert.ok(server.core.id);
  core = server.core.id;
  const tabs = [];
  for (const agent of agents) {
    mkdirSync(agent.profile);
    writeFileSync(join(agent.profile, "config.json"), JSON.stringify({ trustedFolders: [workspace.folder] }));
    const terminal = rpc("terminal.run", {
      argv: [binary, "--no-auto-update", "--sync-session=off", "--session-id", agent.id,
        ...(agent === agents[1] ? ["--allow-all"] : []), "--available-tools", "view", "-i",
        `Synthetic ${agent.title}. No tools. Reply only Ready. ` +
        `The survey is complete with four points. For later questions give one short sentence ending in a period. Use view only if asked.`],
      cwd: workspace.folder, env: { COPILOT_HOME: agent.profile }, no_parent: true, no_notify: true,
      labels: { "herdr.space": "maps", "herdr.tab": agent.tab },
    });
    agent.address = terminal.address;
    tabs.push({ id: agent.tab, name: agent.title, root: { type: "block", id: agent.tab,
      content: { terminal: terminal.address } } });
  }
  tabs.push({ id: "saved", name: "Glacier survey", root: { type: "block", id: "archive", content: { terminal: "t99999" } } });
  rpc("doc.set", { name: "herdr-app", version: 0, value: { spaces: [{ id: "maps", tabs }] } });
  for (const agent of agents) {
    await until(() => {
      const t = hc(["get", agent.address]);
      assert.equal(t.state, "live");
      return t.turn >= 1 && ["idle", "done"].includes(t.status?.state);
    }, "Isolated agent did not finish startup");
    agent.state = join(agent.profile, "session-state", agent.id);
    assert.equal(realpathSync(agent.state), agent.state);
    assert.equal(realpathSync(events(agent)[0].data.context.cwd), workspace.folder);
    assert.equal(events(agent)[0].data.sessionId, agent.id);
    const row = (await desktop.directory(profile(agent))).find(row => row.tab === agent.tab);
    assert.equal(row?.session, agent.id);
    agent.permissions = row.permissions;
    assert.equal(agent.permissions.mode, agent === agents[1] ? "broad" : "manual");
  }
  function isolated(target) {
    const agent = agents.find(a => a.id === target.session && a.tab === target.tab && a.address === target.address);
    assert.ok(agent && target.core === core && realpathSync(agent.state) === agent.state);
    return profile(agent);
  }
  let confirmations = 0;
  const transport = {
    ...desktop,
    async directory(_, inspectPermissions) {
      const rows = await Promise.all(agents.map(agent => desktop.directory(profile(agent), inspectPermissions)));
      return [...agents.map((a, i) => rows[i].find(row => row.tab === a.tab)), rows[0].find(row => row.tab === "saved")];
    },
    deliver: (_, target, message) => desktop.deliver(isolated(target), target, message),
    completion: (_, target, receipt) => desktop.completion(isolated(target), target, receipt),
    finals: (_, target, position) => desktop.finals(isolated(target), target, position),
    async confirmOnDesktop(_, target) {
      assert.equal(target.session, agents[1].id);
      return ++confirmations === 2;
    },
  };
  app = createMobile({ home: join(root, "service"), workspaces: [workspace], desktop: transport,
    ask: () => assert.fail("Unexpected fallback to the lead") });
  const origin = await app.listen(0);
  const socket = `tcp:${app.port}`;
  await adb("reverse", "--no-rebind", socket, socket);
  port = socket;
  await pair(origin, app.pair());
  await tap("Maps");
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM desktop_focus").get().n, 0);
  const counts = [0, 0];
  const requests = agent => events(agent).filter(e => e.type === "user.message" && e.data.content?.startsWith("# herdr-phone-"));
  async function send(message, index, expected, duringTask = false) {
    await type("Message", message);
    if (duringTask) {
      const agent = agents[index];
      rpc("terminal.send", { terminal: agent.address,
        text: "Use view to read the directory listing ten times, one at a time. Then reply only Amber. No other tools." });
      await until(() => hc(["get", agent.address]).status.state === "working", "Desktop task did not start");
    }
    await tap("Send");
    const turn = await until(() => {
      const row = app.db.prepare("SELECT message, state, reply FROM turns WHERE requestId NOT LIKE 'desktop:%' ORDER BY id DESC LIMIT 1").get();
      return row?.message === message && row.state !== "working" && row;
    }, "No phone turn");
    assert.equal(turn.state, "done");
    if (index !== null) {
      counts[index]++;
      const agent = agents[index];
      assert.equal(turn.reply, `Sent to ${agent.title}.`);
      const answer = await until(() => {
        const request = requests(agent)[counts[index] - 1];
        if (!request) return;
        if (duringTask) assert.equal(request.data.delivery, "steering");
        const origin = duringTask ? events(agent).find(e => e.type === "user.message" &&
          e.data.interactionId === request.data.interactionId && e.data.delivery !== "steering") : request;
        return events(agent).find(e => !e.agentId && e.type === "assistant.message" &&
          e.data.originatingMessageId === origin?.data.messageId && e.data.phase === "final_answer")?.data.content;
      }, `No final answer for ${message}`);
      assert.match(answer, /\p{P}$/u);
      if (duringTask) assert.match(answer, expected);
      await find(new RegExp(`^${RegExp.escape(agent.title + ": " + answer)}$`, "u"), 30000);
    } else await find(expected, 30000);
    assert.deepEqual(agents.map(a => requests(a).length), counts);
    console.log(`Live isolated Copilot: ${message} (${counts.join(", ")} deliveries)`);
  }
  await send("How is River", 0);
  await send("Give one detail", 0);
  await send("Use Blue instead of Amber and end with a period", 0, /Blue/i, true);
  await send("How is Forest", null, /PC did not approve messaging\. Nothing sent\./);
  await send("What about Forest", 1);
  const before = agents.map(agent => events(agent).length);
  await type("Message", "Reply exactly Forest finished with a period");
  await tap("Send");
  await until(() => app.db.prepare("SELECT 1 FROM turns WHERE message LIKE 'Reply exactly Forest%'").get(), "Phone submission lost");
  await shell("am", "force-stop", "app.herdr.mobile");
  const disconnected = Date.now();
  const desktopTask = "No tools. Reply exactly: River finished.";
  rpc("terminal.send", { terminal: agents[0].address, text: desktopTask });
  const replies = await Promise.all(agents.map(async (agent, i) => {
    const answer = await until(() => events(agent).slice(before[i]).find(e =>
      e.type === "assistant.message" && !e.agentId && e.data.phase === "final_answer"), "Missing offline answer");
    assert.ok(Date.parse(answer.timestamp) >= disconnected, "Agent finished before disconnect");
    return `${agent.title}: ${answer.data.content}`;
  }));
  counts[1]++;
  assert.deepEqual(agents.map(a => requests(a).length), counts);
  await start();
  await tap("Maps");
  await find("Forest survey");
  for (const reply of replies) {
    await find(new RegExp(`^${RegExp.escape(reply)}$`, "u"), 30000);
    assert.equal(app.db.prepare("SELECT count(*) AS n FROM turns WHERE reply = ?").get(reply).n, 1);
  }
  await send("Repeat the survey count", 1);
  console.log("Live desktop and phone answers arrived once after reconnect. The next reply reached Forest.");
  await send("How is survey", null, /Which part do you mean/);
  await send("Cancel", null, /Cancelled\. Nothing sent\./);
  await send("How is Glacier", null, /Glacier survey .*saved.*isn't a verified live agent/);
  assert.equal(confirmations, 2);
  for (const agent of agents) {
    const row = (await desktop.directory(profile(agent))).find(row => row.session === agent.id);
    assert.deepEqual(row.permissions, agent.permissions);
  }
  console.log("Live permission modes unchanged. Fixture desktop decisions refused then approved one message.");
  await tap("Chats");
  await tap("Unpair");
  await tap("Unpair");
  await find("Pair device");
} finally {
  try {
    if (app) await app.close();
    if (port) await adb("reverse", "--remove", port);
  } finally {
    if (core) {
      assert.equal(hc(["server", "status"]).core.id, core);
      for (const agent of agents) {
        if (agent.address && hc(["get", agent.address]).state === "live") hc(["kill", agent.address]);
      }
      hc(["server", "stop"]);
    }
    rmSync(root, { recursive: true, maxRetries: 10, retryDelay: 300 });
  }
}
