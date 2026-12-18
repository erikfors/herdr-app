import { test } from "node:test";
import assert from "node:assert/strict";
import { createStoredLaunchProfileService } from "../defaults/mods/erik-conversations/stored-profile-service.js";

const target = { machine: "fictional", workspace: "work", sourceTab: null, preset: "copilot",
  folder: "C:\\Fictional\\never-persist-this" };
const runtime = { installed: true, identity: "fictional-runtime", revision: "1",
  argv: ["copilot"], flags: { model: true, reasoning: true, mode: true }, source: "fictional" };
const catalog = { status: "ready", revision: "catalog-1", models: [
  { id: "fictional-a", provider: null, efforts: ["low", "high"], available: true },
  { id: "fictional-b", provider: null, efforts: ["low"], available: true },
] };
function fixture(initial = {}) {
  const values = structuredClone(initial);
  let writes = 0, fail = false;
  const host = {
    captureTarget: request => ({ ...target, ...request }),
    readRuntime: async () => structuredClone(runtime),
    readCatalog: async () => structuredClone(catalog),
    shared: key => structuredClone(values[key] ?? null),
    setShared: (key, value) => {
      if (fail) throw Error("fictional write failure");
      writes++;
      values[key] = structuredClone(value);
    },
  };
  const service = createStoredLaunchProfileService(host);
  return { service, values, host, get writes() { return writes; }, fail: () => { fail = true; } };
}
const describe = (f, overrides = {}) => f.service.describeLaunchProfile({ ...target, ...overrides });

test("explicit defaults resolve app then workspace fields and survive a canceled draft", async () => {
  const f = fixture({ unrelated: { keep: true } });
  let { value: description } = await describe(f);
  assert.equal(description.state.rememberModel, true);
  assert.equal(f.writes, 0);
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "app",
    fields: { model: { id: "fictional-a", provider: null }, reasoning: "low" },
    expectedRevisions: description.state.revisions })).ok, true);
  ({ value: description } = await describe(f));
  assert.deepEqual(description.draft.model, { id: "fictional-a", provider: null });
  assert.equal(description.provenance.model, "app");
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { autopilot: false }, expectedRevisions: description.state.revisions })).ok, true);
  const reopened = createStoredLaunchProfileService(f.host);
  const next = await reopened.describeLaunchProfile(target);
  assert.equal(next.value.draft.autopilot, false);
  assert.equal(next.value.draft.reasoning, "low");
  assert.deepEqual(f.values.unrelated, { keep: true });
  assert.ok(!JSON.stringify(f.values).includes("never-persist-this"));
});
