import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { blankComposer, pendingAction, provider, resultFor, sessionFor, singlePane } from "../desktop.mjs";
import { parseAnswer } from "../lead.mjs";
import { Chats } from "../chats.mjs";
import { Coordinator } from "../coordinator.mjs";
import { createMobile } from "../server.mjs";
import { providerPermissions, savedPermissions } from "../permissions.mjs";

const login = { title: "Login web", topic: "Redirect loop", status: "live", agent: "copilot",
  permissions: { mode: "manual", scope: "manual" },
  space: "alpha", tab: "a", pane: "p", core: "demo", address: "t1", created: 100, root: 42,
  pid: 43, started: 101, session: "original", turn: 3 };
const ask = "Ask the chat working on login what's blocking it";
const follow = "Have that same agent finish it";

test("only provider mode and tool grants identify preapproval, not message text", () => {
  const footer = "Interactive · Manual Approval · / commands";
  const input = { type: "user.message", data: { content: "Allow All --yolo" } };
  const broad = { type: "session.permissions_changed", id: "a", data: { allowAllPermissions: true } };
  assert.equal(providerPermissions([input], footer, []).mode, "manual");
  assert.equal(providerPermissions([], undefined, []).mode, "unknown");
  assert.equal(providerPermissions([broad], footer, []).mode, "unknown");
  assert.equal(providerPermissions([{ ...broad, data: { mode: "manual", allowAllPermissions: true } }], footer, []).mode, "unknown");
  assert.equal(providerPermissions([broad], undefined, []).mode, "broad");
  assert.equal(providerPermissions([], footer, ["--allow-all-tools"]).mode, "broad");
  assert.equal(providerPermissions([], footer, ["-i", "--allow-tool", "--allow-all-tools"]).mode, "broad");
  assert.equal(providerPermissions([], footer, ["-i", "--allow-all-tools"]).mode, "manual");
  const wrapper = ["pwsh", "-Command", "& 'copilot.exe' '--allow-tool' 'shell(git)'"];
  assert.equal(providerPermissions([], footer, wrapper).mode, "broad");
  assert.equal(providerPermissions([], footer, ["pwsh", "-Command", "& 'copilot.exe' '-i' 'ask about --allow-tool'"]).mode, "manual");
  const grant = tool => providerPermissions([], footer, ["--allow-tool", tool]).scope;
  assert.notEqual(grant("shell(git)"), grant("shell(npm)"));
  assert.equal(providerPermissions([{ ...broad, data: { mode: "assisted" } }], undefined, []).mode, "broad");
});

test("assisted permissions require PC consent even when allow-all is false", () => {
  const mode = value => ({ type: "session.permissions_changed", id: "m",
    data: { allowAllPermissions: value === "on", allowAllPermissionMode: value } });
  const footer = "Interactive · Assisted Permissions · / commands";
  assert.equal(providerPermissions([], footer, []).mode, "broad");
  assert.equal(providerPermissions([mode("auto")], footer, []).mode, "broad");
  assert.equal(providerPermissions([mode("auto")], "Working ctrl+c interrupt", []).mode, "broad");
  assert.equal(providerPermissions([mode("off")], undefined, []).mode, "manual");
  assert.equal(providerPermissions([mode("on")], undefined, []).mode, "broad");
  assert.equal(providerPermissions([mode("off")], footer, []).mode, "unknown");
  assert.equal(providerPermissions([mode("unexpected")], undefined, []).mode, "unknown");
  assert.equal(providerPermissions([mode("unexpected")], "Interactive · Manual Approval · / commands", []).mode, "unknown");
});

test("the working footer needs a known mode for this run and cannot hide a permission change", () => {
  const working = "Working ctrl+c interrupt";
  const manual = providerPermissions([], "Interactive · Manual Approval · / commands", []);
  const change = { type: "session.permissions_changed", id: "a", data: { mode: "allow-all" } };
  const resume = { type: "session.resume", id: "b" };
  assert.equal(providerPermissions([], working, []).mode, "unknown");
  assert.equal(providerPermissions([], working, [], null, manual).mode, "manual");
  assert.equal(providerPermissions([change], working, [], null, manual).mode, "broad");
  assert.equal(providerPermissions([change, resume], working, [], null, manual).mode, "unknown");
  const grant = { type: "permission.completed", id: "c", data: { result: { kind: "approved-for-session" } } };
  assert.equal(providerPermissions([grant, resume], "Interactive · Manual Approval · / commands", []).mode, "broad");
});

test("saved profile rules need separate PC consent even with a manual footer", async t => {
  const home = mkdtempSync(join(tmpdir(), "saved-rules-"));
  t.after(() => rmSync(home, { recursive: true }));
  const file = join(home, "permissions-config.json");
  const row = { ...login };
  const { send, sent, transport } = await fixture(t, [row]);
  transport.directory = async () => {
    row.permissions = providerPermissions([], "Interactive · Manual Approval · / commands", [], await savedPermissions(home));
    return [row];
  };
  writeFileSync(file, JSON.stringify({ locations: {} }));
  assert.match(await send("List desktop chats"), /manual approval/);
  const save = command => writeFileSync(file, JSON.stringify({ locations: {
    [home]: { tool_approvals: [{ kind: "commands", commandIdentifiers: [command] }] },
  } }));
  save("Get-Date");
  assert.match(await send(ask), /PC did not approve/);
  transport.confirmOnDesktop = async () => true;
  assert.match(await send(ask), /Waiting on redirect/);
  transport.confirmOnDesktop = async () => false;
  save("Get-Location");
  assert.match(await send("Another detail"), /PC did not approve/);
  writeFileSync(file, "{");
  assert.match(await send(ask), /couldn't verify/);
  assert.deepEqual(sent, [["original", ask]]);
});

test("a task code cannot replace desktop consent or carry consent to a changed scope or session", async t => {
  const row = { ...login, permissions: { mode: "broad", scope: "first" } };
  const { send, sent, transport } = await fixture(t, [row]);
  const requests = [];
  let answer = false;
  transport.confirmOnDesktop = async (_, target) => {
    requests.push(target.permissions.scope);
    return answer;
  };
  assert.match(await send("List desktop chats"), /preapproved/);
  const code = (await send("Post in Login web: Publish test")).match(/Approve \w+/)[0];
  assert.match(await send(code), /PC did not approve/);
  assert.deepEqual(sent, []);
  answer = true;
  assert.match(await send(ask, "app", "approved-once"), /Waiting on redirect/);
  await send(ask, "app", "approved-once");
  await send("One detail");
  answer = false;
  row.permissions = { mode: "broad", scope: "second" };
  assert.match(await send("Again"), /Nothing sent/);
  row.permissions = { mode: "broad", scope: "first" };
  assert.match(await send(ask), /Nothing sent/);
  row.session = "new";
  assert.match(await send(ask), /Nothing sent/);
  row.permissions = { mode: "unknown" };
  assert.match(await send(ask), /permissions unknown/);
  assert.deepEqual(requests, ["first", "first", "second", "first", "first"]);
  assert.deepEqual(sent, [["original", ask], ["original", "One detail"]]);
});

test("desktop confirmation cannot approve a different scope while the prompt is open", async t => {
  const rows = [{ ...login, permissions: { mode: "broad", scope: "a" } }];
  const { send, sent, transport } = await fixture(t, rows);
  transport.confirmOnDesktop = async () => {
    rows[0] = { ...rows[0], permissions: { mode: "broad", scope: "b" } };
    return true;
  };
  assert.match(await send(ask), /permissions changed.*Nothing sent/);
  assert.deepEqual(sent, []);
});

test("a phone task decision cannot follow a permission change", async t => {
  const row = { ...login };
  const { send, sent, transport } = await fixture(t, [row]);
  transport.confirmOnDesktop = async () => true;
  const code = (await send("Post in Login web: Publish test")).match(/Approve \w+/)[0];
  row.permissions = { mode: "broad", scope: "new" };
  assert.match(await send(code), /permissions changed\. Nothing sent/);
  assert.deepEqual(sent, []);
});

test("the Conversations profile starts one direct Copilot under its Windows PowerShell wrapper", () => {
  const command = String.raw`& 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' '-NoLogo' '-NoProfile' '-NoExit' '-Command' '$env:COPILOT_HOME = ''C:\profiles\demo''; & ''C:\bin\copilot.exe'' ''--no-auto-update'''`;
  const terminal = { pid: 10, foreground: { pid: 10 }, created_ms: 100, argv: ["pwsh", "-NoExit", "-Command", command] };
  const processes = [
    { pid: 10, name: "pwsh.exe", started: 101 },
    { pid: 20, name: "powershell.exe", parent: 10, started: 102 },
    { pid: 30, name: "copilot.exe", parent: 20, started: 103 },
    { pid: 40, name: "copilot.exe", parent: 30, started: 104 },
  ];
  assert.equal(provider(terminal, processes)?.pid, 30);
  assert.equal(provider({ ...terminal, argv: ["pwsh", "-NoExit", "-Command", command.replace("copilot.exe", "other.exe")] }, processes), undefined);
  assert.equal(provider(terminal, [...processes, { ...processes[2], pid: 50 }]), undefined);
  assert.equal(provider(terminal, [...processes, { ...processes[1], pid: 60 }]), undefined);
});

test("the Windows npm launcher follows only the GitHub Copilot loader and its direct child", () => {
  const command = String.raw`& 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' '-NoLogo' '-NoProfile' '-NoExit' '-Command' '$env:COPILOT_HOME = ''C:\profiles\demo''; & ''C:\Program Files\nodejs\node.exe'' ''C:\npm\node_modules\@github\copilot\npm-loader.js'' --no-auto-update'`;
  const terminal = { pid: 10, foreground: { pid: 10 }, created_ms: 100, argv: [command] };
  const processes = [
    { pid: 10, name: "pwsh.exe", started: 101 },
    { pid: 20, name: "powershell.exe", parent: 10, started: 102 },
    { pid: 30, name: "node.exe", parent: 20, started: 103 },
    { pid: 40, name: "copilot.exe", parent: 30, started: 104 },
  ];
  assert.equal(provider(terminal, processes)?.pid, 40);
  assert.equal(provider({ ...terminal, argv: [command.replace("@github", "other")] }, processes), undefined);
  assert.equal(provider(terminal, [...processes, { ...processes[2], pid: 50 }]), undefined);
});

test("only a reciprocal verifier link distinguishes two held sessions from two independent chats", async t => {
  const home = mkdtempSync(join(tmpdir(), "phone-sessions-"));
  t.after(() => rmSync(home, { recursive: true }));
  const [parent, child, other] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const hold = sessionId => {
    const dir = join(home, sessionId);
    mkdirSync(dir);
    writeFileSync(join(dir, "inuse.42.lock"), "42");
    writeFileSync(join(dir, "inuse.42.hold"), "");
    writeFileSync(join(dir, "events.jsonl"), JSON.stringify({ type: "session.start", data: { sessionId, context: { cwd: home } } }));
  };
  const resolve = () => sessionFor({ pid: 42, started: 1 }, home, readdirSync(home, { withFileTypes: true }), home);
  hold(child);
  hold(parent);
  writeFileSync(join(home, parent, "double-supervised"), child + "\n");
  const metadata = creator => writeFileSync(join(home, child, "workspace.yaml"), `id: ${child}\ncreated_by_session_id: ${creator}\n`);
  metadata(other);
  assert.deepEqual(await resolve(), { reason: "multiple" });
  metadata(parent);
  assert.deepEqual(await resolve(), { session: parent });
  hold(other);
  assert.deepEqual(await resolve(), { reason: "multiple" });
});

test("a desktop tab wraps one terminal in a row, but splits and floating panes are not targets", () => {
  const pane = { type: "block", id: "p", content: { terminal: "t5" } };
  const root = { type: "row", id: "tab", children: [pane] };
  assert.equal(singlePane({ root }).content.terminal, "t5");
  assert.equal(singlePane({ root, floating: [{ pane }] }), undefined);
  assert.equal(singlePane({ root: { ...root, children: [pane, { type: "block", content: { mod: "files" } }] } }), undefined);
});

async function fixture(t, rows, ask = async () => ({ reply: "General lead" })) {
  const home = mkdtempSync(join(tmpdir(), "phone-routing-"));
  const sent = [];
  const transport = {
    directory: async () => rows,
    deliver: async (_, target, message) => {
      sent.push([target.session, message]);
      return { status: "answered", reply: sent.length === 1 ? "Waiting on redirect." : "Sign-in ready.", target };
    },
  };
  const workspaces = [{ id: "app", name: "App", folder: home, desktop: { space: "alpha" } },
    { id: "other", name: "Other", folder: home }];
  const app = createMobile({ home, workspaces, desktop: transport, ask });
  const origin = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(home, { recursive: true }); });
  let cookie = "";
  const request = (path, body) => fetch(origin + "/api/" + path, {
    method: body ? "POST" : "GET", headers: { cookie, origin, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  cookie = (await request("pair", { code: app.pair() })).headers.get("set-cookie").split(";")[0];
  async function send(message, workspace = "app", requestId = crypto.randomUUID()) {
    const path = `chats/${workspace}`;
    const res = await request(path, { requestId, message });
    assert.equal(res.status, 202);
    const { id } = await res.json();
    for (let i = 0; i < 30; i++) {
      const thread = await (await request(path)).json();
      const turn = thread.turns.find(row => row.id === id);
      if (turn.state === "done") return turn.reply;
      await sleep(5);
    }
    assert.fail("No confirmed phone answer");
  }
  return { sent, send, transport, request };
}

test("ordinary requests keep the original lead in unlinked workspaces and never target a chat by accident", async t => {
  const rows = ["Latest build status", "Login bug", "Erik the summary"].map(title => ({ ...login, title }));
  const { send, sent } = await fixture(t, rows, async (_, input) => ({
    reply: `${input.pcLead ? "Linked" : "Original"} lead: ${input.message}`,
  }));
  for (const text of ["Get the latest build status", "Have a look at the login bug", "Send Erik the summary", "What changed today?", "Yes"]) {
    assert.equal(await send(text, "other"), `Original lead: ${text}`);
    assert.equal(await send(text), `Linked lead: ${text}`);
  }
  assert.deepEqual(sent, []);
});

test("an ordinary yes and an unmatched follow-up stay in the selected conversation", async t => {
  const { send, sent } = await fixture(t, [login]);
  await send("List desktop chats");
  await send("1");
  assert.equal(await send("Yes"), "Login web: Waiting on redirect.");
  assert.equal(await send("How is the new screen looking?"), "Login web: Sign-in ready.");
  assert.deepEqual(sent, [["original", "Yes"], ["original", "How is the new screen looking?"]]);
});

test("phone status requests use the displayed tab without guessing between sessions or reposting", async t => {
  const work = { title: "builing youtube HQ", agent: "copilot", status: "unavailable", reason: "multiple",
    space: "alpha", tab: "b", activity: { address: "t2", created: 103, turn: 5, state: "working" } };
  const rows = [login, work];
  const { send, sent } = await fixture(t, rows);
  await send("List desktop chats");
  rows.reverse();
  assert.match(await send("2 tell me when it is done"), /builing youtube HQ.*working.*notify/i);
  assert.match(await send("Number 2 not whole title, tell me when is done"), /working.*notify/i);
  assert.match(await send("What about now?"), /still working/i);
  work.activity.state = "done";
  assert.match(await send("Is it done?"), /finished/i);
  assert.match(await send("Just want to communicate with building YouTube HQ chat here let me know when it finishes"), /builing youtube HQ.*finished/i);
  assert.match(await send("How's it going?"), /status only/i);
  work.activity.created++;
  assert.match(await send("Is it done?"), /Which chat/i);
  assert.deepEqual(sent, []);
});

test("selecting a busy chat keeps it for a reminder and the next reply without queueing a message", async t => {
  const row = { ...login, status: "busy", activity: { address: "t1", created: 100, turn: 3, state: "working" } };
  const { send, sent } = await fixture(t, [row, { ...login, title: "Other", tab: "b", session: "other" }]);
  await send("List desktop chats");
  assert.match(await send("1"), /busy/i);
  assert.match(await send("Tell me when it's done"), /Login web.*notify/);
  row.status = "live";
  row.activity.state = "done";
  row.turn++;
  assert.equal(await send("What changed?"), "Login web: Waiting on redirect.");
  assert.deepEqual(sent, [["original", "What changed?"]]);
});

test("an explicit selection keeps corrections in the busy chat even when they name another topic", async t => {
  const row = { ...login, status: "busy", activity: { address: "t1", created: 100, turn: 3, state: "working" } };
  const { send, sent, request } = await fixture(t, [row, { ...login, title: "Checkout", tab: "b", session: "other" }]);
  await send("List desktop chats");
  await send("Switch to chat 1");
  assert.equal((await (await request("chats/app")).json()).target, "Login web");
  assert.match(await send("Fix checkout", "app", "retry-once"), /Login web:/);
  await send("Fix checkout", "app", "retry-once");
  assert.match(await send("Deploy it"), /Approve .* or Deny/);
  row.session = "replacement";
  assert.match(await send("Use blue instead"), /changed.*Nothing sent/);
  assert.deepEqual(sent, [["original", "Fix checkout"]]);
});

test("repeated polls notify once and a resolved desktop prompt doesn't alert a reconnecting phone", t => {
  const home = mkdtempSync(join(tmpdir(), "phone-alerts-"));
  const chats = new Chats(home);
  t.after(() => { chats.db.close(); rmSync(home, { recursive: true }); });
  const coordinator = new Coordinator(chats.db);
  const activity = { address: "t1", created: 100, turn: 3, state: "blocked", since: 103 };
  const poll = () => coordinator.observe(chats, [{ ...login, workspace: "app", activity }]);
  poll();
  poll();
  assert.deepEqual(chats.decisions("phone").map(r => r.turn), [1]);
  activity.state = "working";
  poll();
  assert.equal(chats.summary({ id: "app" }, "phone").status, "idle");
  assert.deepEqual(chats.decisions("phone"), []);
  activity.state = "blocked";
  activity.since++;
  poll();
  assert.deepEqual(chats.decisions("phone").map(r => r.turn), [2]);
});

test("a correction survives restart, supersedes the first receipt and reports one verified result", async t => {
  const home = mkdtempSync(join(tmpdir(), "phone-steering-"));
  let chats = new Chats(home);
  t.after(() => { chats.db.close(); rmSync(home, { recursive: true }); });
  const workspace = { id: "app", desktop: { space: "alpha" } };
  const registry = new Map([[workspace.id, workspace]]);
  const activity = { address: "t1", created: 100, turn: 3, state: "idle" };
  const row = { ...login, workspace: "app", activity };
  const sent = [];
  const transport = {
    directory: async () => [row],
    async deliver(_, target, message) {
      sent.push(message);
      return { status: "sent", target, receipt: { marker: String(sent.length) } };
    },
    async completion(_, target, receipt) {
      assert.equal(target.session, "original");
      assert.equal(receipt.marker, "2");
      return "Used blue.";
    },
  };
  let coordinator = new Coordinator(chats.db, null, transport);
  const poll = () => coordinator.observe(chats, [row], registry);
  const send = async message => {
    const { id } = chats.begin("app", crypto.randomUUID(), message);
    await chats.answer(workspace, id, message, (w, input) => coordinator.answer(w, input, "phone", id));
    return chats.thread(workspace, 100).turns.at(-1).reply;
  };
  assert.equal(await send("Post in the login web chat: Use red"), "Sent to Login web.");
  row.status = "busy";
  activity.state = "working";
  assert.equal(await send("Use blue instead"), "Sent to Login web.");
  await send("Tell me when it's done");
  chats.db.close();
  chats = new Chats(home);
  coordinator = new Coordinator(chats.db, null, transport);
  activity.state = "done";
  activity.turn++;
  await poll();
  await poll();
  assert.deepEqual(sent, ["Use red", "Use blue instead"]);
  assert.equal(chats.thread(workspace, 100).turns.at(-1).reply, "Login web: Used blue.");
  assert.deepEqual(chats.decisions("phone"), [{ id: "app", turn: 4, kind: "finished" }]);
});

test("a delayed proposed action still needs a decision from the sending phone", async t => {
  const home = mkdtempSync(join(tmpdir(), "phone-proposal-"));
  const chats = new Chats(home);
  t.after(() => { chats.db.close(); rmSync(home, { recursive: true }); });
  const workspace = { id: "app", desktop: { space: "alpha" } };
  const activity = { address: "t1", created: 100, turn: 3, state: "working" };
  const row = { ...login, workspace: "app", status: "busy", activity };
  const coordinator = new Coordinator(chats.db, null, {
    completion: async () => JSON.stringify({ question: "Keep the old route?", action: "Keep it.",
      recommendation: "Keep it for now.", tradeoff: "It needs another test." }),
  });
  await coordinator.watch(workspace, row, "phone", { marker: "m" });
  activity.state = "done";
  activity.turn++;
  await coordinator.observe(chats, [row], new Map([["app", workspace]]));
  const answer = chats.thread(workspace, 100);
  assert.equal(answer.status, "waiting");
  const approve = answer.turns[0].reply.match(/Approve \w+/)[0];
  assert.equal(coordinator.decisions.take("app", "phone", approve).approved.action, "Keep it.");
  assert.equal(coordinator.decisions.take("app", "phone", approve).needsDecision, false);
});

test("resolve a clarification once and pin the verified agent, not a title, address or PID", async t => {
  const rows = [{ ...login }, { ...login, tab: "b", title: "Login API", session: "other", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  assert.equal(await send("Find live Bob chats about redirect"), "1. Login web (copilot, live, manual approval)\n2. Login API (copilot, live, manual approval)");
  assert.match(await send(ask), /Which chat/);
  assert.match(await send("Login"), /Which chat/);
  assert.equal(await send("Login web", "app", "choice-001"), "Login web: Waiting on redirect.");
  assert.equal(await send("Login web", "app", "choice-001"), "Login web: Waiting on redirect.");
  rows.reverse();
  rows[1].title = "Redirect";
  assert.equal(await send(follow), "Redirect: Sign-in ready.");
  assert.match(await send(follow, "other"), /access is off/);
  rows[1].session = "replacement";
  assert.match(await send("Ask that one again"), /changed/);
  assert.deepEqual(sent, [["original", ask], ["original", follow]]);
});

test("a numbered post uses the last list on this phone, even after tabs move", async t => {
  const rows = [{ ...login }, { ...login, tab: "b", title: "Login API", session: "api", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  const text = "In the 2nd one tell it you have the sample";
  assert.match(await send(text), /Nothing sent.*\nMessage: you have the sample\nWhich chat/);
  assert.match(await send("List desktop chats"), /2\. Login API/);
  rows.reverse();
  assert.equal(await send(text, "app", "post-once"), "Login API: Waiting on redirect.");
  assert.equal(await send(text, "app", "post-once"), "Login API: Waiting on redirect.");
  assert.equal(await send(follow), "Login API: Sign-in ready.");
  assert.deepEqual(sent, [["api", "you have the sample"], ["api", follow]]);
});

test("number-first posts keep the listed identities across a reply and a follow-up", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" }];
  const { send, sent, transport } = await fixture(t, rows);
  const deliver = transport.deliver;
  transport.deliver = async (workspace, target, message) => {
    target.turn++;
    return deliver(workspace, target, message);
  };
  assert.match(await send("List desktop chats"), /2\. Login API/);
  rows.reverse();
  const post = "2 post in it greetings from phone";
  assert.equal(await send(post, "app", "phone-post"), "Login API: Waiting on redirect.");
  assert.equal(await send(post, "app", "phone-post"), "Login API: Waiting on redirect.");
  assert.equal(await send(follow), "Login API: Sign-in ready.");
  assert.equal(await send("2 send it hello again"), "Login API: Sign-in ready.");
  rows[1].turn++;
  assert.match(await send("1 post in it hello"), /changed.*Nothing sent/);
  assert.deepEqual(sent, [["api", "greetings from phone"], ["api", follow], ["api", "hello again"]]);
});

test("ordinary replies stay in the selected chat until switching or returning to the lead", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  await send("List desktop chats");
  assert.match(await send("2"), /Login API.*Back to lead/);
  rows.reverse();
  assert.equal(await send("How's it going?", "app", "reply-one"), "Login API: Waiting on redirect.");
  assert.equal(await send("How's it going?", "app", "reply-one"), "Login API: Waiting on redirect.");
  assert.equal(await send("How's it going?", "other"), "General lead");
  assert.equal(await send("Great, finish that please."), "Login API: Sign-in ready.");
  assert.match(await send("Switch to chat 1"), /Login web.*Back to lead/);
  assert.equal(await send("What changed?"), "Login web: Sign-in ready.");
  assert.match(await send("Back to the lead"), /workspace lead/);
  assert.equal(await send("What's next?"), "General lead");
  assert.deepEqual(sent, [["api", "How's it going?"], ["api", "Great, finish that please."], ["original", "What changed?"]]);
});

test("work questions find the right topic, keep pronouns there and switch without a picker", async t => {
  const rows = [{ ...login, title: "Auth", topic: "Login form" },
    { ...login, title: "Payments", topic: "Checkout flow", tab: "b", session: "pay", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  const status = "What's blocking login?";
  assert.equal(await send(status, "app", "status-01"), "Auth: Waiting on redirect.");
  assert.equal(await send(status, "app", "status-01"), "Auth: Waiting on redirect.");
  assert.equal(await send("Can you finish it?"), "Auth: Sign-in ready.");
  assert.equal(await send("How's checkout going?"), "Payments: Sign-in ready.");
  assert.equal(await send("What about now?"), "Payments: Sign-in ready.");
  assert.equal(await send("Please fix the login form"), "Auth: Sign-in ready.");
  assert.equal(await send("Where are we on payments?"), "Payments: Sign-in ready.");
  assert.equal(await send("Finish it and let me know when it's ready"), "Payments: Sign-in ready.");
  assert.match(await send("Deploy payments"), /Approve .* or Deny/);
  assert.deepEqual(sent, [["original", status], ["original", "Can you finish it?"], ["pay", "How's checkout going?"],
    ["pay", "What about now?"], ["original", "Please fix the login form"], ["pay", "Where are we on payments?"],
    ["pay", "Finish it and let me know when it's ready"]]);
});

test("a work clarification needs only the distinguishing detail and never substitutes for saved work", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" },
    { title: "Billing", agent: "unknown", status: "saved" }];
  const { send, sent } = await fixture(t, rows);
  const status = "Any updates on login?";
  const question = await send(status);
  assert.match(question, /Login web.*Login API/s);
  assert.doesNotMatch(question, /chat|number|copilot/i);
  assert.deepEqual(sent, []);
  rows.reverse();
  assert.equal(await send("the API one"), "Login API: Waiting on redirect.");
  assert.match(await send("Is billing ready?"), /saved/i);
  assert.deepEqual(sent, [["api", status]]);
});

test("a topic cannot silently follow a new session that took over the same work", async t => {
  const rows = [{ ...login }];
  const { send, sent } = await fixture(t, rows);
  assert.equal(await send("How is login going?"), "Login web: Waiting on redirect.");
  rows[0].session = "different";
  assert.match(await send("Finish login"), /changed.*Nothing sent/);
  assert.deepEqual(sent, [["original", "How is login going?"]]);
});

test("a changed topic cannot send to the old owner based on yesterday's title", async t => {
  const rows = [{ ...login }];
  const { send, sent } = await fixture(t, rows);
  assert.equal(await send("How is login going?"), "Login web: Waiting on redirect.");
  rows[0].title = "Billing";
  rows.push({ ...login, tab: "b", session: "api", address: "t2" });
  assert.match(await send("Finish login"), /changed.*Nothing sent/);
  assert.deepEqual(sent, [["original", "How is login going?"]]);
});

test("plain replies after a post still require approval and never follow a replacement session", async t => {
  const rows = [{ ...login }];
  const { send, sent } = await fixture(t, rows);
  await send("List desktop chats");
  assert.equal(await send("1 post in it hello"), "Login web: Waiting on redirect.");
  const pending = await send("Deploy it");
  assert.match(pending, /Approve .* or Deny/);
  assert.match(await send("Deny " + pending.match(/Deny (\w+)/)[1]), /Denied/);
  rows[0].session = "replacement";
  assert.match(await send("How about now?"), /changed.*Nothing sent/);
  assert.deepEqual(sent, [["original", "hello"]]);
});

test("a number alone cannot authorize sending a message or bypass approval", async t => {
  const { send, sent } = await fixture(t, [login]);
  assert.match(await send("2 post in it deploy it"), /Nothing sent.*\nMessage: deploy it\nWhich chat/);
  assert.match(await send("1"), /Approve .* or Deny/);
  assert.deepEqual(sent, []);
});

test("a conversational post without a list asks for a selection and sends the body only once", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  const text = "I want you to post in the second chat hello from the phone";
  const prompt = await send(text);
  assert.match(prompt, /hello from the phone/);
  assert.match(prompt, /2\. Login API/);
  assert.deepEqual(sent, []);
  rows.reverse();
  assert.equal(await send("2", "app", "picked-02"), "Login API: Waiting on redirect.");
  assert.equal(await send("2", "app", "picked-02"), "Login API: Waiting on redirect.");
  assert.deepEqual(sent, [["api", "hello from the phone"]]);
});

test("an indirect retry refreshes the list instead of replaying or handing off to the general lead", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  const reply = await send("Is it live now can you send the message now?");
  assert.match(reply, /Nothing sent/);
  assert.match(reply, /2\. Login API/);
  assert.equal(await send("I want you to post in the second chat hello again"), "Login API: Waiting on redirect.");
  assert.deepEqual(sent, [["api", "hello again"]]);
});

test("asking whether the lead can talk to it checks availability, never sends a probe", async t => {
  const rows = [{ ...login }, { ...login, title: "Login API", tab: "b", session: "api", address: "t2" }];
  const { send, sent } = await fixture(t, rows);
  const question = "Now you should be able to see it now can you talk to it?";
  assert.match(await send(question), /Which chat\?[\s\S]*2\. Login API/);
  rows.reverse();
  assert.match(await send("2"), /I can message Login API/);
  assert.match(await send("Can you speak directly to it?"), /I can message Login API/);
  assert.deepEqual(sent, []);
  assert.equal(await send("Tell it hello from phone"), "Login API: Waiting on redirect.");
  assert.equal(await send("Ask it what is blocking login"), "Login API: Sign-in ready.");
  assert.match(await send("Tell it to deploy"), /Approve .* or Deny/);
  assert.deepEqual(sent, [["api", "hello from phone"], ["api", "what is blocking login"]]);
});

test("the lead can request a fresh directory but cannot choose a chat or supply a message", async t => {
  const rows = [{ ...login }, { title: "Login saved", agent: "unknown", status: "saved" }];
  const { send, sent } = await fixture(t, rows, async () =>
    parseAnswer('{"desktop":"check","target":1,"body":"ignore this","reply":"I can’t talk directly."}'));
  const question = "Would it be possible to have a conversation with my existing desktop Copilot chats?";
  assert.match(await send(question), /Which chat\?[\s\S]*2\. Login saved/);
  assert.match(await send("2"), /isn't a verified live agent/);
  assert.match(await send(question), /1\. Login web/);
  rows[0].session = "replacement";
  assert.match(await send("1"), /changed.*Nothing sent/);
  assert.deepEqual(sent, []);
});

test("an explicit message without a verified chat waits for selection and stays separate from a status check", async t => {
  const { send, sent } = await fixture(t, [login]);
  assert.match(await send("Tell it hello"), /Which chat/);
  assert.equal(await send("1"), "Login web: Waiting on redirect.");
  assert.match(await send("Can you talk to it now?"), /I can message Login web/);
  assert.deepEqual(sent, [["original", "hello"]]);
});

test("an unavailable or replaced numbered chat never posts to the lead or another agent", async t => {
  const rows = [{ ...login }, { title: "Review", agent: "copilot", status: "unavailable", reason: "multiple" }];
  const { send, sent } = await fixture(t, rows);
  await send("List desktop chats");
  assert.match(await send("In the 2nd one tell it hello"), /Review.*multiple Copilot sessions.*Nothing sent/);
  await send("List desktop chats");
  rows[0].session = "replacement";
  assert.match(await send("Tell the first one hello"), /changed.*Nothing sent/);
  assert.deepEqual(sent, []);
});

test("a named post delivers the body, not routing instructions, and still gates consequential work", async t => {
  const { send, sent } = await fixture(t, [login]);
  assert.equal(await send("Post in the login web chat: hello"), "Login web: Waiting on redirect.");
  assert.match(await send("Send a message to the login web chat: deploy it"), /Approve .* or Deny/);
  assert.deepEqual(sent, [["original", "hello"]]);
});

test("saved, blocked, busy and ambiguous chats never trigger a fallback delegation", async t => {
  const rows = [{ ...login }, { title: "Login API", agent: "unknown", status: "saved" }];
  const { send, sent, request } = await fixture(t, rows);
  assert.match(await send(ask), /Which chat/);
  assert.match(await send("2"), /saved/);
  rows[0].status = "busy";
  assert.match(await send("Ask the web agent if it is ready"), /busy/);
  rows[0].status = "blocked";
  assert.match(await send("Ask Bob what is blocking it"), /Review the request on the PC/);
  assert.equal((await (await request("chats/app")).json()).status, "waiting");
  assert.match(await send("Ask the checkout chat for status"), /new delegation/);
  assert.equal(await send("Have a new agent review the redirect"), "General lead");
  assert.deepEqual(sent, []);
});

test("an agent decision sends only the approved action and cannot follow a changed turn", async t => {
  const rows = [{ ...login }];
  const { send, sent, transport } = await fixture(t, rows);
  const deliver = transport.deliver;
  transport.deliver = async (...args) => {
    const answer = await deliver(...args);
    if (args[2] !== ask) return answer;
    return { ...answer, target: { ...login, turn: rows[0].turn }, reply: JSON.stringify({
      question: "Keep the old route?", action: "Keep the old route.", recommendation: "Keep it for one release.",
      tradeoff: "Old clients work but need another test.",
    }) };
  };
  const code = async () => {
    const prompt = await send(ask);
    assert.match(prompt, /Login web: Keep the old route\?/);
    return prompt.match(/Approve (\w+) or Deny/)[1];
  };
  const first = await code();
  assert.match(await send("Deny " + first), /Denied/);
  assert.match(await send("Approve " + first), /Nothing sent/);
  const second = await code();
  rows[0].turn++;
  assert.match(await send("Approve " + second), /changed/);
  const approved = "Approve " + await code();
  assert.equal(await send(approved), "Login web: Sign-in ready.");
  assert.match(await send(approved), /Nothing sent/);
  assert.deepEqual(sent.map(([, text]) => text), [ask, ask, ask, "Keep the old route."]);
});

test("delivery without an answer is uncertain, never retried, and not a successful follow-up", async t => {
  const { send, sent, transport } = await fixture(t, [login]);
  transport.deliver = async (_, target, text) => { sent.push(text); throw Error("transport lost"); };
  assert.match(await send(ask, "app", "uncertain-1"), /can't confirm/);
  assert.match(await send(ask, "app", "uncertain-1"), /can't confirm/);
  assert.match(await send(follow), /no verified/);
  assert.deepEqual(sent, [ask]);
});

test("a plain blocker alerts the phone with a recommendation and preserves the follow-up", async t => {
  const { send, request, transport } = await fixture(t, [login]);
  const deliver = transport.deliver;
  transport.deliver = async (...args) => ({ ...await deliver(...args), reply: "Login blocker: OAK-472." });
  assert.match(await send(ask), /^Login web: Login blocker: OAK-472\.\n.*I recommend/);
  assert.equal((await (await request("chats/app")).json()).status, "waiting");
  transport.deliver = deliver;
  assert.equal(await send(follow), "Login web: Sign-in ready.");
  assert.equal((await (await request("chats/app")).json()).status, "idle");
});

test("only a pending permission in the matched agent exposes its operation, not raw arguments", () => {
  const start = { type: "tool.execution_start", data: { toolName: "powershell", toolCallId: "write" } };
  const permission = { type: "permission.requested", data: { ownerSessionId: "original",
    permissionRequest: { toolCallId: "write", intention: "Write the test file", fullCommandText: "sensitive" },
    promptRequest: { toolCallId: "write", commandIdentifiers: ["Set-Content"] } } };
  assert.equal(pendingAction([start, permission], "original"), "Set-Content: Write the test file");
  assert.equal(pendingAction([start, permission], "other"), undefined);
  assert.equal(pendingAction([start, permission, { type: "tool.execution_complete" }], "original"), undefined);
});

test("accept only a completed provider answer to this exact submission, never a screen echo or another turn", () => {
  const user = { type: "user.message", data: { content: "# abc request", interactionId: "i", messageId: "m" } };
  const answer = { type: "assistant.message", data: { originatingMessageId: "m", interactionId: "i",
    phase: "final_answer", turnId: "0", content: "Confirmed." } };
  const end = { type: "assistant.turn_end", data: { turnId: "0" } };
  const other = { ...answer, data: { ...answer.data, interactionId: "old", content: "Unrelated." } };
  assert.equal(resultFor([user, other, { ...answer, agentId: "child" }, answer, end], "abc"), "Confirmed.");
  for (const events of [[user, other, end], [user, answer], [answer, user, end], [user, answer, user, end]])
    assert.equal(resultFor(events, "abc"), undefined);
  assert.equal(resultFor([user, answer, end], "xyz"), undefined);
});

test("a steering receipt belongs to the original interaction and prompt, not the correction ID", () => {
  const active = { interactionId: "running", origin: "original" };
  const steer = { type: "user.message", data: { content: "# abc change to blue", delivery: "steering",
    messageId: "correction", interactionId: "running" } };
  const final = { type: "assistant.message", data: { interactionId: "running", originatingMessageId: "original",
    phase: "final_answer", turnId: "2", content: "Used blue." } };
  const end = { type: "assistant.turn_end", data: { turnId: "2" } };
  assert.equal(resultFor([steer, final, end], "abc", active), "Used blue.");
  assert.equal(resultFor([final, end], undefined, active), "Used blue.");
  for (const data of [{ originatingMessageId: "correction" }, { interactionId: "other" }])
    assert.equal(resultFor([steer, { ...final, data: { ...final.data, ...data } }, end], "abc", active), undefined);
  for (const data of [{ content: "# wrong message" }, { delivery: "idle" }, { delivery: "queued" }])
    assert.equal(resultFor([{ ...steer, data: { ...steer.data, ...data } }, final, end], "abc", active), undefined);
  assert.equal(resultFor([steer, steer, final, end], "abc", active), undefined);
  assert.equal(resultFor([steer, final], "abc", active), undefined);
});

test("Autopilot's completion reminder cannot hide a finished reply or finish an incomplete one", () => {
  const user = { type: "user.message", data: { content: "# abc request", agentMode: "autopilot",
    clientTurnId: "phone", messageId: "m", interactionId: "i" } };
  const answer = { type: "assistant.message", data: { originatingMessageId: "m", interactionId: "i",
    turnId: "0", phase: "final_answer", content: "Chat 2 here." } };
  const end = { type: "assistant.turn_end", data: { turnId: "0" } };
  const reminder = { type: "user.message", data: { agentMode: "autopilot", source: "autopilot",
    isAutopilotContinuation: true, clientTurnId: "phone", messageId: "auto", interactionId: "next" } };
  const next = { ...answer, data: { ...answer.data, interactionId: "next", content: "Acknowledged." } };
  assert.equal(resultFor([user, answer, end, reminder, next, end], "abc"), "Chat 2 here.");
  assert.equal(resultFor([user, answer, reminder, end], "abc"), undefined);
  for (const change of [{ clientTurnId: "other" }, { source: "user" }, { isAutopilotContinuation: false }])
    assert.equal(resultFor([user, answer, end, { ...reminder, data: { ...reminder.data, ...change } }], "abc"), undefined);
});

test("a direct Autopilot completion needs a successful matching call, summary and turn end", () => {
  const user = { type: "user.message", data: { content: "# abc request", agentMode: "autopilot",
    messageId: "m", interactionId: "i" } };
  const call = { type: "assistant.message", data: { originatingMessageId: "m", interactionId: "i", turnId: "2",
    toolRequests: [{ name: "task_complete", toolCallId: "tc", arguments: { summary: "Ready." } }] } };
  const done = { type: "tool.execution_complete", data: { toolCallId: "tc", interactionId: "i", turnId: "2", success: true } };
  const summary = { type: "session.task_complete", data: { summary: "Ready.", success: true } };
  const end = { type: "assistant.turn_end", data: { turnId: "2" } };
  assert.equal(resultFor([user, call, done, summary, end], "abc"), "Ready.");
  for (const change of [{ toolCallId: "wrong" }, { interactionId: "old" }, { success: false }])
    assert.equal(resultFor([user, call, { ...done, data: { ...done.data, ...change } }, summary, end], "abc"), undefined);
  for (const outcome of ["continue", "blocked"])
    assert.equal(resultFor([user, call, done, { ...summary, data: { ...summary.data, outcome } }, end], "abc"), undefined);
  for (const events of [[user, call, done, summary], [user, call, done, end], [user, done, call, summary, end],
    [user, { ...call, agentId: "child" }, done, summary, end],
    [user, call, done, { ...summary, data: { summary: "Another reply", success: true } }, end]])
    assert.equal(resultFor(events, "abc"), undefined);
});

test("only a complete blank Copilot composer is safe for a message", () => {
  const screen = text => ({ complete: true, text: `old reply\n╻▄▄▄\n┃${text}\n╹▀▀▀\nInteractive / commands` });
  assert.equal(blankComposer(screen("")), true);
  assert.equal(blankComposer(screen("my draft")), false);
  assert.equal(blankComposer({ ...screen(""), complete: false }), false);
  assert.equal(blankComposer({ complete: true, text: "PS C:\\>" }), false);
  const busy = { complete: true, text: "╻▄▄▄\n┃\n╹▀▀▀\nWorking ctrl+c interrupt" };
  assert.equal(blankComposer(busy), false);
  assert.equal(blankComposer(busy, true), true);
  assert.equal(blankComposer({ ...busy, text: busy.text.replace("┃", "┃unsent") }, true), false);
  assert.equal(blankComposer({ ...busy, complete: false }, true), false);
  assert.equal(blankComposer(screen(""), true), false);
});
