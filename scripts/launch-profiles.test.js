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

test("explicit model and effort are validated against the complete refreshed catalog", async () => {
  const many = structuredClone(catalog);
  many.models.push({ id: "fictional-b; $(literal) 'quoted'", label: "Fictional B", provider: "other",
    efforts: ["max"], available: true });
  let current = many;
  const service = createLaunchProfileService(host({ readCatalog: async () => current }));
  const { value: description } = await service.describeLaunchProfile(target);
  assert.deepEqual(description.capabilities.models.models.map(m => m.label), ["Fictional A", "Fictional B"]);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 2 });
  const chosen = { model: { id: many.models[1].id, provider: "other" }, reasoning: "max", autopilot: false };
  assert.deepEqual((await prepare(chosen)).value.argv,
    ["copilot", "--model", many.models[1].id, "--reasoning-effort", "max", "--mode", "interactive"]);
  assert.equal((await prepare({ ...chosen, reasoning: "high" })).code, "incompatible");
  assert.equal((await prepare({ ...chosen, model: null })).code, "model-required");
  current = { ...many, models: [many.models[0]] };
  assert.equal((await prepare(chosen)).code, "model-unavailable");
});

test("prepare rejects stale targets, runtime changes and conflicting preset flags", async () => {
  let now = structuredClone(target), installed = structuredClone(runtime);
  const service = createLaunchProfileService(host({
    captureTarget: () => structuredClone(now), readRuntime: async () => structuredClone(installed),
  }));
  const { value: description } = await service.describeLaunchProfile(target);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  now.folder = "C:\\elsewhere";
  assert.equal((await prepare(description.draft)).code, "stale-target");
  now = structuredClone(target);
  installed.identity = "replacement";
  assert.equal((await prepare(description.draft)).code, "stale-runtime");
  installed = { ...runtime, argv: ["copilot", "--mode=plan"] };
  const changed = await service.describeLaunchProfile(target);
  assert.equal((await service.prepareProfileLaunch({ description: changed.value,
    draft: changed.value.draft, attemptId: "b", order: 2 })).code, "preset-conflict");
  assert.deepEqual((await service.prepareProfileLaunch({ description: changed.value,
    draft: { ...changed.value.draft, autopilot: null }, attemptId: "c", order: 3 })).value.argv,
  ["copilot", "--mode=plan"]);
});

