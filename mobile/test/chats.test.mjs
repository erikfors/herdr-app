import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Chats } from "../chats.mjs";
import { parseAnswer } from "../lead.mjs";

const maps = { id: "maps", name: "Maps" };

test("restart preserves the brief and older messages without replaying an interrupted task", async t => {
  const home = mkdtempSync(join(tmpdir(), "herdr-history-"));
  let chats = new Chats(home);
  t.after(() => {
    chats.db.close();
    rmSync(home, { recursive: true });
  });
  for (let i = 0; i < 31; i++) {
    const message = i ? `Update ${i}` : "Keep maps offline.";
    const { id } = chats.begin(maps.id, `request-${i}`, message);
    await chats.answer(maps, id, message, () => i ? { reply: "On track." } :
      parseAnswer('```json\n{"reply":"Agreed.","brief":"Offline maps."}\n```'));
  }
  const unfinished = chats.begin(maps.id, "unfinished", "Start work");
  chats.db.close();
  chats = new Chats(home);
  const page = chats.thread(maps, Number.MAX_SAFE_INTEGER);
  assert.equal(page.status, "error");
  assert.equal(page.more, true);
  assert.equal(page.turns.at(-1).reply, null);
  assert.equal(chats.thread(maps, page.turns[0].id).turns[0].message, "Keep maps offline.");
  assert.deepEqual(chats.begin(maps.id, "unfinished", "Start work"), { id: unfinished.id, duplicate: true });
  const resumed = chats.begin(maps.id, "resumed", "What is next?");
  let received;
  await chats.answer(maps, resumed.id, "What is next?", (_, input) => {
    received = input;
    return parseAnswer("Check the downloads.");
  });
  assert.equal(received.brief, "Offline maps.");
  assert.deepEqual(received.recent.map(t => t.message), ["Update 25", "Update 26", "Update 27", "Update 28", "Update 29", "Update 30"]);
  assert.equal(chats.thread(maps, Number.MAX_SAFE_INTEGER).turns.at(-1).reply, "Check the downloads.");
});

test("a broken reply cannot leak a private brief into the transcript", () => {
  assert.throws(() => parseAnswer('{"brief":"private","reply":'), SyntaxError);
});
