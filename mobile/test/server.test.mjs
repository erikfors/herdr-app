import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { createMobile } from "../server.mjs";
import { liveWorkspaces } from "../pc.mjs";

async function fixture(t, ask = async () => ({ reply: "Ready." }), options = {}) {
  const home = mkdtempSync(join(tmpdir(), "herdr-mobile-"));
  const workspaces = ["maps", "calendar"].map(id => ({ id, name: id, folder: tmpdir() }));
  const app = createMobile({ home, workspaces, ask, ...options });
  const url = await app.listen(0);
  t.after(async () => {
    await app.close();
    rmSync(home, { recursive: true });
  });
  const request = (path, body, cookie, origin = url) => fetch(url + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, cookie: cookie ?? "", "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const code = app.pair();
  const response = await request("pair", { code });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const send = (path, body) => request(path, body, cookie);
  const get = async path => (await send(path)).json();
  return { app, request, cookie, code, send, get };
}

test("PC Chats follows new, hidden and restored workspaces without changing history or desktop access", async t => {
  const appHome = mkdtempSync(join(tmpdir(), "herdr-layout-"));
  t.after(() => rmSync(appHome, { recursive: true }));
  const folder = join(appHome, "Maps");
  const next = join(appHome, "Calendar");
  mkdirSync(folder);
  mkdirSync(next);
  const workspaces = [{ id: "original", name: "Maps", folder, desktop: { space: "s1", appHome } }];
  const layout = [{ id: "s1", name: "Maps", folder }];
  const hide = hidden => writeFileSync(join(appHome, "shared.json"),
    JSON.stringify({ 'erik-conversations.workspace.[null,"s1"]': { hidden } }));
  hide(false);
  const { get, send } = await fixture(t, w => ({ reply: w.desktop ? "Linked" : "Separate" }), {
    workspaces, desktop: true, syncWorkspaces: () => liveWorkspaces(workspaces, async () => layout),
  });
  const names = async () => (await get("chats")).chats.map(c => c.name);
  const message = () => ({ requestId: crypto.randomUUID(), message: "Hello" });
  assert.deepEqual(await names(), ["Maps"]);
  assert.equal((await send("chats/original", message())).status, 202);
  layout.push({ id: "s2", name: "Calendar", folder: next });
  hide(true);
  assert.deepEqual(await names(), ["Calendar"]);
  const { id } = (await get("chats")).chats[0];
  assert.equal((await send(`chats/${id}`, message())).status, 202);
  assert.equal((await get(`chats/${id}`)).turns[0].reply, "Separate");
  layout.pop();
  assert.deepEqual(await names(), []);
  assert.equal((await send(`chats/${id}`, message())).status, 404);
  layout[0].name = "Atlas";
  hide(false);
  assert.deepEqual(await names(), ["Atlas"]);
  assert.equal((await get("chats/original")).turns[0].reply, "Linked");
  layout[0].folder = next;
  assert.equal((await send("chats/original", message())).status, 404);
  writeFileSync(join(appHome, "shared.json"), "{");
  assert.equal((await send("chats")).status, 503);
  layout[0].folder = folder;
  hide(false);
  assert.deepEqual(await names(), ["Atlas"]);
});

test("pairing is single-use, origin checked, and revocable", async t => {
  const { app, request, cookie, code, send } = await fixture(t);
  assert.equal((await request("chats")).status, 401);
  assert.equal((await request("pair", { code })).status, 401);
  assert.equal((await request("logout", {}, cookie, "https://unrelated.example")).status, 403);
  assert.equal((await send("chats")).status, 200);
  assert.equal((await send("chats/unknown")).status, 404);
  assert.equal((await request("decisions")).status, 401);
  const replaced = app.pair();
  const expiring = app.pair();
  assert.equal((await request("pair", { code: replaced })).status, 401);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(600001);
  assert.equal((await request("pair", { code: expiring })).status, 401);
  assert.equal((await send("logout", {})).status, 200);
  assert.equal((await send("chats")).status, 401);
});

test("phone pairing requires the configured HTTPS host and sets a secure cookie", async t => {
  const home = mkdtempSync(join(tmpdir(), "herdr-host-"));
  const workspaces = [{ id: "maps", name: "Maps", folder: tmpdir() }];
  const origin = "https://phone.example";
  for (const invalid of ["http://phone.example", origin + "/chat", "https://user@phone.example"]) {
    assert.throws(() => createMobile({ home, workspaces, origin: invalid }), /HTTPS origin/);
  }
  const app = createMobile({ home, workspaces, origin });
  t.after(async () => {
    await app.close();
    rmSync(home, { recursive: true });
  });
  await app.listen(0);
  const code = app.pair();
  function pairOn(host, body = JSON.stringify({ code })) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        hostname: "127.0.0.1", port: app.port, method: "POST", path: "/api/pair",
        headers: { host, origin, "content-type": "application/json" },
      }, response => {
        response.resume();
        resolve(response);
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  assert.equal((await pairOn("other.example")).statusCode, 403);
  assert.equal((await pairOn("phone.example", "{")).statusCode, 400);
  const paired = await pairOn("phone.example");
  assert.equal(paired.statusCode, 200);
  assert.match(paired.headers["set-cookie"][0], /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
});

test("a retry cannot dispatch a second task, and a late read cannot hide a new decision", async t => {
  let finish;
  const calls = [];
  const { send, get } = await fixture(t, (workspace, input) => {
    calls.push([workspace.id, input.message]);
    return new Promise(resolve => { finish = resolve; });
  });
  const body = { requestId: crypto.randomUUID(), message: "Friday or Monday?" };
  const path = "chats/maps";
  assert.equal((await send(path, body)).status, 202);
  assert.equal((await send(path, body)).status, 202);
  assert.equal((await send(path, { ...body, message: "Something else" })).status, 409);
  assert.equal((await send(path, { ...body, requestId: crypto.randomUUID() })).status, 409);
  const pending = await get(path);
  assert.equal(pending.status, "working");
  await send(path + "/read", { through: pending.turns[0].id });
  finish({ reply: "Keep Friday?", needsDecision: true, brief: "Target Friday." });
  const result = await get("chats");
  assert.deepEqual(calls, [["maps", "Friday or Monday?"]]);
  assert.equal(result.chats[0].preview, "Keep Friday?");
  assert.equal(result.chats[0].unread, 1);
  assert.equal(result.chats[0].status, "waiting");
  assert.deepEqual((await get("chats/calendar")).turns, []);
  await send(path + "/read", { through: pending.turns[0].id });
  assert.equal((await get("chats")).chats[0].unread, 0);
  assert.equal((await get(path)).status, "waiting");
});

test("Android receives unread decisions, catches up after reconnect and stops on unpair", { timeout: 10000 }, async t => {
  const { send, app, request } = await fixture(t, async (_, { message }) =>
    ({ reply: "Private reply", needsDecision: message === "decide" }));
  const snapshots = response => createInterface({ input: Readable.fromWeb(response.body) })[Symbol.asyncIterator]();
  const events = snapshots(await send("decisions"));
  assert.equal((await events.next()).value, "[]");
  const submit = message => send("chats/maps", { requestId: crypto.randomUUID(), message });
  await submit("routine");
  await submit("decide");
  assert.deepEqual(JSON.parse((await events.next()).value), [{ id: "maps", turn: 2 }]);
  await send("chats/maps/read", { through: 2 });
  assert.equal((await events.next()).value, "[]");
  const other = await request("pair", { code: app.pair() });
  const cookie = other.headers.get("set-cookie").split(";")[0];
  const second = snapshots(await request("decisions", null, cookie));
  assert.deepEqual(JSON.parse((await second.next()).value), [{ id: "maps", turn: 2 }]);
  await submit("Approved");
  assert.equal((await second.next()).value, "[]");
  await send("logout", {});
  assert.equal((await events.next()).done, true);
  await request("logout", {}, cookie);
  assert.equal((await second.next()).done, true);
});

test("a plain question reaches the notification stream, but a normal answer doesn't", { timeout: 10000 }, async t => {
  const { send, get } = await fixture(t, async (_, { message }) => ({ reply: message === "Plan" ? "Which date should I use?" : "Friday confirmed." }));
  await send("chats/maps", { requestId: crypto.randomUUID(), message: "Plan" });
  assert.equal((await get("chats/maps")).status, "waiting");
  const events = createInterface({ input: Readable.fromWeb((await send("decisions")).body) })[Symbol.asyncIterator]();
  assert.deepEqual(JSON.parse((await events.next()).value), [{ id: "maps", turn: 1 }]);
  await send("chats/maps", { requestId: crypto.randomUUID(), message: "Friday" });
  assert.equal((await events.next()).value, "[]");
  assert.equal((await get("chats/maps")).status, "idle");
  await send("logout", {});
});

test("desktop blockers and requested finishes reach Android without another phone message", { timeout: 20000 }, async t => {
  const workspaces = [{ id: "maps", name: "Maps", folder: tmpdir(), desktop: { space: "alpha" } }];
  const activity = { address: "t2", created: 103, turn: 5, state: "working" };
  const row = { space: "alpha", tab: "b", title: "Map editor", agent: "copilot", status: "busy", activity };
  const desktop = { directory: async () => [row], activity: async () => [{ ...row, workspace: "maps" }] };
  const { send, get } = await fixture(t, undefined, { workspaces, desktop });
  const events = createInterface({ input: Readable.fromWeb((await send("decisions")).body) })[Symbol.asyncIterator]();
  assert.equal((await events.next()).value, "[]");
  await send("chats/maps", { requestId: crypto.randomUUID(), message: "Let me know when the map editor finishes" });
  assert.match((await get("chats/maps")).turns.at(-1).reply, /notify/i);
  activity.state = "blocked";
  assert.deepEqual(JSON.parse((await events.next()).value), [{ id: "maps", turn: 2 }]);
  assert.match((await get("chats/maps")).turns.at(-1).reply, /Map editor.*needs your input/);
  await send("chats/maps/read", { through: 2 });
  assert.equal((await events.next()).value, "[]");
  activity.state = "done";
  assert.deepEqual(JSON.parse((await events.next()).value), [{ id: "maps", turn: 3, kind: "finished" }]);
  assert.match((await get("chats/maps")).turns.at(-1).reply, /Map editor.*finished/);
  assert.equal((await get("chats/maps")).turns.length, 3);
  await send("logout", {});
});
