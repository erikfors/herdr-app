import { test } from "node:test";
import assert from "node:assert/strict";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";
import { createLaunchProfileHost } from "../defaults/mods/erik-conversations/launch-profile-host.js";
import { metadataFixture } from "./launch-profile-metadata-fixture.js";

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

test("prepare compares revision values independently of host property order", async () => {
  let reordered = false, preference = 0;
  const service = createLaunchProfileService(host({ readState: async () => ({
    rememberModel: true,
    revisions: reordered ? { connectionPreference: preference, modelDefaults: 0 } :
      { modelDefaults: 0, connectionPreference: preference },
  }) }));
  const { value: description } = await service.describeLaunchProfile(target);
  reordered = true;
  const request = { description, draft: description.draft, attemptId: "ordered-revisions", order: 1 };
  assert.equal((await service.prepareProfileLaunch(request)).ok, true);
  preference = 1;
  assert.equal((await service.prepareProfileLaunch(request)).code, "stale-state");
});

test("Bob defaults to inherited model and default-on mode without changing the preset", async () => {
  const service = createLaunchProfileService(host());
  const described = await service.describeLaunchProfile({ workspace: "work", machine: "fictional" });
  assert.equal(described.ok, true);
  assert.deepEqual(described.value.draft, { model: null, reasoning: null, autopilot: true, connections: null });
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
    draft: { ...changed.value.draft, autopilot: true }, attemptId: "b", order: 2 })).code, "preset-conflict");
  assert.deepEqual((await service.prepareProfileLaunch({ description: changed.value,
    draft: { ...changed.value.draft, autopilot: null }, attemptId: "c", order: 3 })).value.argv,
  ["copilot", "--mode=plan"]);
});

test("native adapter keeps target execution and maps the complete SDK catalog without guessing effort", async () => {
  const calls = [];
  const adapter = createLaunchProfileHost({
    spaces: () => [{ id: "work", machine: "fictional", folder: "/fictional", tabs: [] }],
    machines: () => [{ name: "fictional", layout: "ready" }], panes: () => [],
    workspaceLaunchFolder: () => ({ folder: "/fictional" }),
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
    exec: async (command, args, options) => {
      calls.push({ command, args, options });
      const request = JSON.parse(args.at(-1));
      return { code: 0, stdout: JSON.stringify(request.operation === "inspect"
        ? { identity: "installed", revision: "v1", executable: "/proven/copilot",
          flags: { model: true, reasoning: true, mode: true } }
        : { identity: "installed", revision: "v1", models: [
          { id: "fiction-a", name: "Fiction A", supportedReasoningEfforts: ["low", "max"] },
          { id: "fiction-b", name: "Fiction B", policy: { state: "disabled" } },
          { id: "fiction-c", name: "Fiction C", capabilities: { supports: { reasoningEffort: true } } },
        ] }), stderr: "" };
    },
  });

  const service = createLaunchProfileService(adapter);
  const { value: description } = await service.describeLaunchProfile({ machine: "fictional", workspace: "work" });
  assert.deepEqual(description.capabilities.models.models.map(m => m.label), ["Fiction A", "Fiction B", "Fiction C"]);
  assert.equal(description.capabilities.models.models[1].available, false);
  assert.equal(description.capabilities.models.models[2].efforts, null);
  assert.ok(calls.every(call => call.command === "node" && call.options.on === "fictional"));
  assert.ok(calls.every(call => call.options.cwd === "/fictional" && call.options.timeout <= 20000));
});

test("saved state is pinned and snapshot revisions fence independent remember categories", async () => {
  const state = { status: "ready", revisions: { modelDefaults: 4, connectionDefaults: 7,
    modelPreference: 2, connectionPreference: 1 }, rememberModel: false,
    draft: { model: null, reasoning: null, autopilot: false },
    provenance: { autopilot: "workspace" }, remembered: { model: { status: "missing" },
      connections: { status: "ready", intent: { mcp: ["opaque-server"], plugins: [] } } } };
  const service = createLaunchProfileService(host({ readState: () => state }));
  const { value: description } = await service.describeLaunchProfile(target);
  const input = { description, draft: description.draft, attemptId: "unique", order: 6 };
  const { value: prepared } = await service.prepareProfileLaunch(input);
  assert.equal(prepared.snapshot.rememberModel, false);
  assert.deepEqual(prepared.snapshot.revisions, state.revisions);
  assert.equal(prepared.snapshot.order, 6);
  state.revisions.modelDefaults = 5;
  assert.equal(prepared.snapshot.revisions.modelDefaults, 4);
  assert.equal((await service.prepareProfileLaunch(input)).code, "stale-state");
});

test("profile flags never enter prompt/resume presets or an unsupported CLI effort", async () => {
  let installed = { ...runtime, argv: ["copilot", "-p", "a literal task"] };
  const service = createLaunchProfileService(host({ readRuntime: async () => installed }));
  let { value: description } = await service.describeLaunchProfile(target);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  assert.equal((await prepare(description.draft)).code, "preset-conflict");
  assert.deepEqual((await prepare({ ...description.draft, autopilot: null })).value.argv, installed.argv);
  installed = { ...runtime, reasoningValues: ["low"] };
  ({ value: description } = await service.describeLaunchProfile(target));
  assert.equal((await prepare({ model: { id: "fictional-a", provider: "fictional" },
    reasoning: "high", autopilot: false })).code, "unsupported");
});

test("customized native Copilot launches pin the inspected runtime without changing inherited presets", async () => {
  const service = createLaunchProfileService(host({ readRuntime: async () => ({
    ...runtime, source: "copilot-help", executable: "/proven/copilot", flags: { ...runtime.flags, noAutoUpdate: true },
  }) }));
  const { value: description } = await service.describeLaunchProfile(target);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  assert.deepEqual((await prepare(description.draft)).value.argv, ["/proven/copilot", "--mode", "autopilot", "--no-auto-update"]);
  assert.deepEqual((await prepare({ ...description.draft, autopilot: null })).value.argv, ["copilot"]);
});

test("category failure and no choices stay distinct from inheritance without leaking errors", async () => {
  let current = null;
  const service = createLaunchProfileService(host({ readCatalog: async () => {
    if (!current) throw Error("private diagnostic");
    return current;
  } }));
  let { value: description } = await service.describeLaunchProfile(target);
  assert.equal(description.capabilities.models.status, "failed");
  assert.ok(!JSON.stringify(description).includes("private diagnostic"));
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  assert.equal((await prepare(description.draft)).ok, true);
  const chosen = { ...description.draft, model: { id: "fictional-a", provider: "fictional" } };
  assert.equal((await prepare(chosen)).code, "discovery-failed");
  current = { ...catalog, status: "empty", models: [] };
  ({ value: description } = await service.describeLaunchProfile(target));
  assert.equal(description.capabilities.models.status, "empty");
  assert.equal((await prepare(chosen)).code, "no-models");
});

test("other installed engines and unavailable runtimes never receive Copilot flags", async () => {
  let other = { ...runtime, flags: {}, argv: ["other", "literal 'quotes'; $(no)"] };
  const service = createLaunchProfileService(host({ readRuntime: async () => other }));
  const { value: description } = await service.describeLaunchProfile(target);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  assert.equal(description.draft.autopilot, null);
  assert.deepEqual((await prepare(description.draft)).value.argv, other.argv);
  assert.equal((await prepare({ ...description.draft, autopilot: true })).code, "unsupported");
  other = { ...other, installed: false };
  assert.equal((await prepare(description.draft)).code, "runtime-unavailable");
});

test("a stale remembered model stays actionable and provider ambiguity never silently substitutes", async () => {
  let current = structuredClone(catalog);
  const service = createLaunchProfileService(host({
    readCatalog: async () => current,
    readState: () => ({ status: "ready", revisions: {}, rememberModel: true,
      draft: { model: { id: "missing", provider: "fictional" }, reasoning: null },
      provenance: { model: "remembered" }, remembered: { model: { status: "stale" } } }),
  }));
  let { value: description } = await service.describeLaunchProfile(target);
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  assert.equal(description.issues[0].code, "model-unavailable");
  assert.equal(description.draft.model.id, "missing");
  assert.equal((await prepare(description.draft)).code, "model-unavailable");
  current.models.push({ ...current.models[0], provider: "different" });
  ({ value: description } = await service.describeLaunchProfile(target));
  assert.equal((await prepare({ ...description.draft,
    model: { id: "fictional-a", provider: "fictional" } })).code, "ambiguous-model");
});

test("Terminal preparation omits argv and keeps the workspace path owner", async () => {
  const service = createLaunchProfileService(createLaunchProfileHost({
    spaces: () => [{ id: "work", machine: null, folder: "/fallback", tabs: [{ id: "chat", active: true }] }],
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => [{ tab: "chat", focused: true, cwd: "/live" }],
    workspaceLaunchFolder: (space, tab) => {
      assert.equal(space.id, "work"); assert.equal(tab, "chat"); return { folder: "/owned" };
    },
    knownAgents: () => { throw Error("Terminal does not discover agents"); },
    exec: () => { throw Error("Terminal does not execute metadata"); },
  }));
  const { value: description } = await service.describeLaunchProfile({ machine: null, workspace: "work", preset: "shell" });
  const { value: prepared } = await service.prepareProfileLaunch({ description,
    draft: description.draft, attemptId: "terminal", order: 1 });
  assert.deepEqual(prepared.argv, []);
  assert.deepEqual(prepared.native, { space: "work", folder: "/owned" });
});

test("captured source cwd survives visible focus changes but not source changes or removal", async () => {
  const allPanes = [
    { pane: "source-a", tab: "chat-a", focused: true, cwd: "/source-a" },
    { pane: "split-a", tab: "chat-a", focused: false, cwd: "/split-a" },
    { pane: "source-b", tab: "chat-b", focused: false, cwd: "/source-b" },
  ];
  const service = createLaunchProfileService(createLaunchProfileHost({
    spaces: () => [{ id: "work-a", machine: null, folder: "/workspace-a",
      tabs: [{ id: "chat-a", active: true }] },
    { id: "work-b", machine: null, folder: "/workspace-b", tabs: [{ id: "chat-b", active: true }] }],
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => allPanes,
    workspaceLaunchFolder: () => ({}),
  }));
  const { value: description } = await service.describeLaunchProfile({
    machine: null, workspace: "work-a", preset: "shell",
  });
  assert.equal(description.target.folder, "/source-a");
  allPanes[0].focused = false;
  allPanes[2].focused = true;
  const request = { description, draft: description.draft, attemptId: "focus-independent", order: 1 };
  const prepared = await service.prepareProfileLaunch(request);
  assert.equal(prepared.ok, true);
  assert.deepEqual(prepared.value.native, { space: "work-a", folder: "/source-a" });
  allPanes[0].cwd = "/changed-source-a";
  assert.equal((await service.prepareProfileLaunch(request)).code, "stale-target");
  allPanes[0].cwd = "/source-a";
  allPanes.shift();
  assert.equal((await service.prepareProfileLaunch(request)).ok, false);
});

test("unfocused descriptions use verified source panes and reject ambiguous fallback directories", async () => {
  const allPanes = [
    { pane: "split-a", tab: "chat-a", focused: false, cwd: "/split-a" },
    { pane: "source-a", tab: "chat-a", focused: false, cwd: "/source-a" },
    { pane: "source-b", tab: "chat-b", focused: true, cwd: "/source-b" },
  ];
  const service = createLaunchProfileService(createLaunchProfileHost({
    spaces: () => [{ id: "work-a", machine: null, folder: "/workspace-a",
      tabs: [{ id: "chat-a", active: true }] }],
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => allPanes,
    workspaceLaunchFolder: () => ({}),
  }));
  const request = { machine: null, workspace: "work-a", sourceTab: "chat-a", preset: "shell" };
  assert.equal((await service.describeLaunchProfile(request)).ok, false);
  assert.equal((await service.describeLaunchProfile({ ...request, sourcePane: "source-b" })).ok, false);
  assert.equal((await service.describeLaunchProfile({ ...request, sourcePane: null })).ok, false);
  const { value: description } = await service.describeLaunchProfile({ ...request, sourcePane: "source-a" });
  assert.equal(description.target.folder, "/source-a");
  assert.deepEqual((await service.prepareProfileLaunch({
    description, draft: description.draft, attemptId: "unfocused-source", order: 1,
  })).value.native, { space: "work-a", folder: "/source-a" });
  allPanes.shift();
  const unique = await service.describeLaunchProfile(request);
  assert.equal(unique.ok, true);
  assert.equal(unique.value.target.folder, "/source-a");
});

test("local Pstack starts Copilot in the selected mode inside its PowerShell command", async () => {
  const node = "C:\\Program Files\\nodejs\\node.exe", loader = "C:\\npm\\node_modules\\@github\\copilot\\npm-loader.js";
  const command = "$env:COPILOT_HOME = 'C:\\Profile'; $env:SKILL_CHAR_BUDGET = '60000'; " +
    "Remove-Item Env:\\COPILOT_SKILLS_DIRS -ErrorAction SilentlyContinue; " +
    "Remove-Item Env:\\COPILOT_AGENT_SESSION_ID -ErrorAction SilentlyContinue; " +
    `& '${node}' '${loader}' --no-auto-update --agent poteto --model fictional --reasoning-effort high --add-dir 'C:\\Profile'`;
  const shell = ["powershell.exe", "-NoLogo", "-NoProfile", "-NoExit", "-Command"];
  let run = [...shell, command], help = "      --mode <mode>\n          Set the initial agent mode [possible values: interactive, plan, autopilot]";
  const adapter = createLaunchProfileHost({
    knownAgents: async () => [{ key: "pstack", installed: true, run }],
    exec: async (file, args) => {
      assert.deepEqual([file, ...args], [node, loader, "--no-auto-update", "--help"]);
      return { code: 0, stdout: help };
    },
  });
  const local = { ...target, machine: null, preset: "pstack" };
  const service = createLaunchProfileService({ ...adapter, captureTarget: () => local });
  const describe = async () => (await service.describeLaunchProfile(local)).value;
  const description = await describe();
  assert.equal(description.capabilities.autopilot.status, "ready");
  assert.equal(description.draft.autopilot, true);
  const prepare = autopilot => service.prepareProfileLaunch({ description, draft: { ...description.draft, autopilot },
    attemptId: "pstack", order: 1 });
  assert.deepEqual((await prepare(true)).value.native.argv, [...shell, command + " --mode autopilot"]);
  assert.deepEqual((await prepare(false)).value.native.argv, [...shell, command + " --mode interactive"]);
  assert.deepEqual((await prepare(null)).value.native.argv, [...shell, command]);
  assert.equal((await adapter.readRuntime({ ...local, machine: "remote" })).flags.mode, undefined);
  run = [...shell, command + "; & 'other.exe'"];
  assert.equal((await describe()).capabilities.autopilot.status, "unsupported");
  assert.equal((await prepare(true)).code, "stale-runtime");
  run = [...shell, command];
  help = "      --mode <mode>\n          [possible values: interactive, plan]\n      --autopilot\n          Start in autopilot mode";
  assert.equal((await describe()).capabilities.autopilot.status, "unsupported");
});

test("configured command wrappers remain launchable without probing a different executable", async () => {
  let probes = 0;
  const adapter = createLaunchProfileHost({
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["C:\\custom\\copilot.cmd", "--configured"] }],
    exec: async () => { probes++; throw Error("not the configured wrapper"); },
  });
  const found = await adapter.readRuntime(target);
  assert.equal(probes, 0);
  assert.deepEqual(found.argv, ["C:\\custom\\copilot.cmd", "--configured"]);
  assert.equal(found.flags.model, undefined);
});

test("unchanged configured modes inherit the preset rather than conflict with default Autopilot", async () => {
  for (const flags of [["--mode=plan"], ["--mode", "interactive"], ["--autopilot"], ["--plan"]]) {
    const installed = { ...runtime, argv: ["copilot", ...flags] };
    const service = createLaunchProfileService(host({ readRuntime: async () => installed }));
    const { value: description } = await service.describeLaunchProfile(target);
    assert.equal(description.draft.autopilot, null);
    assert.equal(description.provenance.autopilot, "preset");
    const prepared = await service.prepareProfileLaunch({ description, draft: description.draft,
      attemptId: "unchanged", order: 1 });
    assert.deepEqual(prepared.value.argv, installed.argv);
  }
});

test("inherited prepare avoids catalog refresh and reuses only identity-checked target-scoped runtime metadata", async () => {
  const operations = [];
  let identity = "binary-a";
  const adapter = createLaunchProfileHost({
    spaces: () => [{ id: "work", machine: "fictional", folder: "/fictional", tabs: [] }],
    machines: () => [{ name: "fictional", layout: "ready" }], panes: () => [],
    workspaceLaunchFolder: () => ({ folder: "/fictional" }),
    knownAgents: async () => [{ key: "copilot", installed: true, run: ["copilot"] }],
    exec: async (command, args) => {
      const request = JSON.parse(args.at(-1));
      operations.push(request.operation);
      return { code: 0, stdout: JSON.stringify({ identity, revision: "v1", executable: "/proven/copilot",
        flags: { model: true, reasoning: true, mode: true, noAutoUpdate: true },
        models: [{ id: "fiction-a", name: "Fiction A" }] }), stderr: "" };
    },
  });
  const service = createLaunchProfileService(adapter);
  const { value: description } = await service.describeLaunchProfile({ machine: "fictional", workspace: "work" });
  const prepare = draft => service.prepareProfileLaunch({ description, draft, attemptId: "a", order: 1 });
  const prepared = await prepare(description.draft);
  assert.equal(prepared.ok, true);
  assert.deepEqual(operations, ["inspect", "catalog", "fingerprint"]);
  assert.equal(prepared.value.argv[0], "/proven/copilot");
  assert.equal((await prepare({ ...description.draft, autopilot: null })).value.argv[0], "copilot");
  identity = "replacement";
  assert.equal((await prepare(description.draft)).code, "stale-runtime");
});

for (const [platform, command] of [["win32", ".\\copilot.exe"], ["linux", "./copilot"]]) {
  test(`explicit relative ${platform} Copilot pins the captured cwd binary for default Autopilot`, async () => {
    const f = metadataFixture({ platform, command });
    const described = await f.describe();
    assert.equal(described.ok, true);
    const description = described.value;
    assert.equal(description.draft.autopilot, true);
    const prepared = await f.service.prepareProfileLaunch({ description, draft: description.draft,
      attemptId: "relative-autopilot", order: 1 });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.value.argv,
      [f.localBinary, "--mode", "autopilot", "--no-auto-update"]);
    assert.ok(f.launches.every(launch => launch.file === f.localBinary));
  });

  test(`missing explicit relative ${platform} Copilot never falls back to PATH`, async () => {
    const f = metadataFixture({ platform, command, localInstalled: false });
    const { value: description } = await f.describe();
    const prepared = await f.service.prepareProfileLaunch({ description, draft: description.draft,
      attemptId: "missing-relative", order: 1 });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.value.argv, [command]);
    assert.notEqual(description.capabilities.models.status, "ready");
    assert.equal(f.launches.length, 0);
  });

  test(`bare ${platform} Copilot retains PATH lookup rather than selecting a cwd binary`, async () => {
    const f = metadataFixture({ platform });
    const { value: description } = await f.describe();
    const prepared = await f.service.prepareProfileLaunch({ description, draft: description.draft,
      attemptId: "bare-command", order: 1 });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.value.argv,
      [f.pathBinary, "--mode", "autopilot", "--no-auto-update"]);
    assert.ok(f.launches.every(launch => launch.file === f.pathBinary));
  });
}

for (const presetArgs of [["--config-dir", "fictional-alternate"], ["--config-dir=fictional-alternate"]]) {
  const form = presetArgs.length === 2 ? "value" : "equals";
  test(`alternate config ${form} cannot customize a model from the default account catalog`, async () => {
    const f = metadataFixture({ presetArgs });
    const { value: description } = await f.describe();
    const prepared = await f.service.prepareProfileLaunch({ description,
      draft: { ...description.draft, model: { id: "fictional-model", provider: null }, reasoning: "high" },
      attemptId: "alternate-model", order: 1 });
    assert.equal(prepared.ok, false, "an unrepresented account context must fail closed");
    assert.notEqual(description.capabilities.models.status, "ready");
    assert.deepEqual(description.capabilities.models.models, []);
    assert.ok(f.launches.every(launch => !launch.args.includes("--headless")),
      "do not query a different config's model catalog");
  });

  test(`alternate config ${form} keeps unchanged native preset launch available`, async () => {
    const f = metadataFixture({ presetArgs });
    const { value: description } = await f.describe();
    assert.equal(description.draft.autopilot, true);
    const defaultLaunch = await f.service.prepareProfileLaunch({ description, draft: description.draft,
      attemptId: "alternate-autopilot", order: 1 });
    assert.equal(defaultLaunch.ok, true);
    assert.deepEqual(defaultLaunch.value.argv,
      [f.pathBinary, ...presetArgs, "--mode", "autopilot", "--no-auto-update"]);
    const prepared = await f.service.prepareProfileLaunch({ description,
      draft: { ...description.draft, autopilot: null }, attemptId: "alternate-inherited", order: 2 });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.value.argv, f.argv);
    assert.ok(f.launches.every(launch => !launch.args.includes("--headless")));
  });
}
