import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Chats } from "../chats.mjs";
import { workspacesFrom } from "../pc.mjs";
import { History } from "../history.mjs";

test("use the workspace terminal, not another chat's cwd or a remote machine", () => {
  const local = { address: "t1", where: "Maps / Terminal", cwd: "C:\\Maps" };
  const workspaces = workspacesFrom([
    { address: "t2", where: "Maps / Planning", cwd: "C:\\Other" },
    { address: "cloud/t1", where: "Remote / Terminal", cwd: "/home/remote" },
    local,
  ]);
  assert.deepEqual(workspaces.map(({ name, folder }) => [name, folder]), [["Maps", "C:\\Maps"]]);
  assert.equal(workspacesFrom([{ ...local, address: "t7", where: "Atlas / Terminal" }])[0].id, workspaces[0].id);
  assert.throws(() => workspacesFrom([local, { ...local, cwd: "C:\\Other" }]), /ambiguous/i);
});

test("an Azure outage and PC restart do not lose a reply or re-run a task", async t => {
  const home = mkdtempSync(join(tmpdir(), "herdr-pc-"));
  let chats = new Chats(home);
  t.after(() => {
    chats.db.close();
    rmSync(home, { recursive: true });
  });
  const key = Buffer.alloc(32, 7);
  const cloud = new Map();
  let online = true;
  const exchange = async request => {
    if (!online) throw Error("offline");
    assert.ok(!JSON.stringify(request).includes("Pinecone"));
    if (request.put) cloud.set(request.id, request.put);
    else return [...cloud].filter(([id]) => id > request.after).map(([id, data]) => ({ id, data }));
  };
  const workspace = { id: "maps", name: "Maps" };
  const history = new History(chats.db, key, exchange);
  const { id } = chats.begin("maps", "request-A", "Remember Pinecone");
  await history.flush();
  online = false;
  await chats.answer(workspace, id, "Remember Pinecone", () => ({ reply: "Saved", brief: "Pinecone" }));
  await assert.rejects(history.flush(), /offline/);
  chats.db.close();
  chats = new Chats(home);
  online = true;
  await new History(chats.db, key, exchange).flush();
  chats.db.close();
  chats = new Chats(mkdtempSync(join(home, "restored-")));
  const restored = new History(chats.db, key, exchange);
  await restored.restore();
  const thread = chats.thread(workspace, 100);
  assert.equal(thread.turns[0].reply, "Saved");
  assert.equal(chats.begin("maps", "request-A", "Remember Pinecone").duplicate, true);
  const next = chats.begin("maps", "request-B", "Recall");
  await chats.answer(workspace, next.id, "Recall", (_, input) => ({ reply: input.brief }));
  assert.equal(chats.thread(workspace, 100).turns[1].reply, "Pinecone");
  await assert.rejects(restored.restore(), /empty/);
});

test("a reply arriving during upload replaces the pending turn, and a modified backup cannot be restored", async t => {
  const home = mkdtempSync(join(tmpdir(), "herdr-upload-"));
  const chats = new Chats(home);
  const recovered = new Chats(mkdtempSync(join(home, "restore-")));
  t.after(() => {
    chats.db.close();
    recovered.db.close();
    rmSync(home, { recursive: true });
  });
  const key = Buffer.alloc(32, 9);
  const sent = [];
  const workspace = { id: "maps", name: "Maps" };
  const history = new History(chats.db, key, async ({ id, put }) => {
    sent.push({ id, data: put });
    if (sent.length === 1) await chats.answer(workspace, id, "Check", () => ({ reply: "Finished" }));
  });
  chats.begin("maps", "request-A", "Check");
  await history.flush();
  const latest = sent.at(-1);
  const backup = new History(recovered.db, key, async ({ after }) => after ? [] : [latest]);
  const original = latest.data;
  latest.data = original.slice(4);
  await assert.rejects(backup.restore());
  latest.data = original;
  await backup.restore();
  assert.equal(recovered.thread(workspace, 100).turns[0].reply, "Finished");
});
