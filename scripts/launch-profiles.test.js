import { test } from "node:test";
import assert from "node:assert/strict";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";

const target = { machine: "fictional", workspace: "work", sourceTab: "chat", preset: "copilot",
  folder: "C:\\Fictional work\\O'Brien;$(literal)" };
const runtime = { identity: "copilot-1", revision: "v1", installed: true, argv: ["copilot"],
  flags: { model: true, reasoning: true, mode: true }, source: "fictional-help" };
const catalog = { status: "ready", revision: "catalog-1", source: "fictional-models.list",
  models: [{ id: "fictional-a", label: "Fictional A", provider: "fictional",
    efforts: ["low", "high"], available: true }] };
const host = overrides => ({
  captureTarget: () => structuredClone(target),
  readRuntime: async () => structuredClone(runtime),
  readCatalog: async () => structuredClone(catalog),
  ...overrides,
});

test("Bob defaults to inherited model and default-on mode without changing the preset", async () => {
  const service = createLaunchProfileService(host());
  const described = await service.describeLaunchProfile({ workspace: "work", machine: "fictional" });
  assert.equal(described.ok, true);
  assert.deepEqual(described.value.draft, { model: null, reasoning: null, autopilot: true });
  const prepared = await service.prepareProfileLaunch({ description: described.value,
    draft: described.value.draft, attemptId: "attempt-1", order: 1 });
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.value.argv, ["copilot", "--mode", "autopilot"]);
  assert.equal(prepared.value.native.folder, target.folder);
  assert.equal(prepared.value.snapshot.attemptId, "attempt-1");
  assert.ok(Object.isFrozen(prepared.value.snapshot.target));
});
