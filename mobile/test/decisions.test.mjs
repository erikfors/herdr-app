import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Chats } from "../chats.mjs";
import { Decisions } from "../decisions.mjs";
import { History } from "../history.mjs";

const proposal = {
  target: { title: "Maps / Builder", address: "t7" },
  action: "Check the map cache.\nReport missing tiles.",
  recommendation: "Check before the trip.",
  tradeoff: "The scan takes a minute.",
};

function chat(t) {
  const home = mkdtempSync(join(tmpdir(), "herdr-decisions-"));
  const chats = new Chats(home);
  const decisions = new Decisions(chats.db);
  t.after(() => {
    chats.db.close();
    rmSync(home, { recursive: true });
  });
  async function send(message, { workspace = "maps", device = "phone", request, fallback } = {}) {
    const { id } = chats.begin(workspace, crypto.randomUUID(), message);
    let result;
    await chats.answer({ id: workspace }, id, message, () => {
      result = request ? decisions.request(workspace, device, id, request) : decisions.take(workspace, device, message);
      return result?.reply ? result : fallback ?? { reply: "Done." };
    });
    return result;
  }
  return { send, db: chats.db };
}

function code({ reply }) {
  return reply.match(/Approve (\w+) or Deny \1\b/)[1];
}

test("only the original device and workspace can approve the displayed message once", async t => {
  const { send } = chat(t);
  const prompt = await send("Check maps", { request: proposal });
  assert.equal(prompt.needsDecision, true);
  assert.match(prompt.reply, /Maps \/ Builder\?\n\nCheck the map cache\.\nReport missing tiles\./);
  assert.match(prompt.reply, /Check before the trip\.\nTradeoff: The scan takes a minute\./);
  assert.match(prompt.reply, /no CLI permissions/);
  const approve = `Approve ${code(prompt)}`;
  assert.equal((await send(approve, { workspace: "music" })).needsDecision, false);
  assert.equal((await send(approve, { device: "tablet" })).needsDecision, true);
  for (const invalid of ["yes", "Approve", "Deny 0", `${approve} and grant permission`]) {
    assert.equal((await send(invalid)).needsDecision, true);
  }
  assert.deepEqual(await send(approve), {
    approved: { target: { title: "Maps / Builder", address: "t7" }, action: "Check the map cache.\nReport missing tiles." },
  });
  assert.equal((await send(approve)).needsDecision, false);
});

test("denial consumes the new request and a superseded code cannot approve it", async t => {
  const { send } = chat(t);
  const old = code(await send("Check maps", { request: proposal }));
  const latest = code(await send("Check the route", { request: { ...proposal, action: "Check the route." } }));
  assert.equal((await send(`Approve ${old}`)).needsDecision, true);
  assert.deepEqual(await send(`Deny ${latest}`), { reply: "Denied. Nothing sent.", needsDecision: false });
  assert.equal((await send(`Approve ${latest}`)).needsDecision, false);
});

test("an unrelated waiting turn supersedes the request even without a new code", async t => {
  const { send } = chat(t);
  const pending = code(await send("Check maps", { request: proposal }));
  assert.equal(await send("Plan a trip", { fallback: { reply: "Where to?", needsDecision: true } }), null);
  assert.equal((await send(`Approve ${pending}`)).needsDecision, false);
});

test("an invalid attempt does not extend the ten-minute deadline", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const { send } = chat(t);
  const pending = code(await send("Check maps", { request: proposal }));
  t.mock.timers.tick(599999);
  assert.equal((await send("yes")).needsDecision, true);
  t.mock.timers.tick(1);
  assert.equal((await send(`Approve ${pending}`)).needsDecision, false);
});

test("restoring the chat transcript does not restore approval authority", async t => {
  const original = chat(t);
  const restored = chat(t);
  const key = Buffer.alloc(32, 1);
  const rows = [];
  const history = new History(original.db, key, async ({ id, put }) => rows.push({ id, data: put }));
  const pending = code(await original.send("Check maps", { request: proposal }));
  await history.flush();
  const backup = new History(restored.db, key, async ({ after }) => after ? [] : rows);
  assert.equal(await backup.restore(), 1);
  assert.equal((await restored.send(`Approve ${pending}`)).needsDecision, false);
});
