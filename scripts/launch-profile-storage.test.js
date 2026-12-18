import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createStoredLaunchProfileService } from "../defaults/mods/erik-conversations/stored-profile-service.js";
import { launchProfileKey } from "../defaults/mods/erik-conversations/launch-profile-storage.js";

const target = { machine: "fictional", workspace: "work", sourceTab: null, preset: "copilot",
  folder: "C:\\Fictional\\never-persist-this" };
const runtime = { installed: true, identity: "fictional-runtime", revision: "1",
  argv: ["copilot"], flags: { model: true, reasoning: true, mode: true,
    mcpEnable: true, mcpDisable: true, builtinDisable: true }, source: "fictional" };
const catalog = { status: "ready", revision: "catalog-1", models: [
  { id: "fictional-a", provider: null, efforts: ["low", "high"], available: true },
  { id: "fictional-b", provider: null, efforts: ["low"], available: true },
] };
const connectionCatalog = {
  mcp: { status: "ready", source: "fictional", scope: "launch", revision: "mcp-1", entries: [
    { id: "opaque-a", name: "fictional alpha server", source: "user", enabled: false,
      restriction: "unknown", availability: "detected", connectivity: "unknown", control: "launch-only" },
    { id: "opaque-b", name: "fictional beta server", source: "workspace", enabled: true,
      restriction: "allowed", availability: "detected", connectivity: "unknown", control: "launch-only" },
  ] },
  plugins: { status: "empty", source: "fictional", scope: "inherited", revision: "plugins-1", entries: [] },
};
const connectionIntent = (enabled = [], disabled = []) => ({ mcp: { enabled, disabled }, builtins: null,
  plugins: { enabled: [], disabled: [] } });
function fixture(initial = {}) {
  const values = structuredClone(initial);
  let writes = 0, fail = false, nativeVerified = true, currentCatalog = structuredClone(catalog),
    currentConnections = structuredClone(connectionCatalog);
  const host = {
    captureTarget: request => ({ ...target, ...request }),
    readRuntime: async () => structuredClone(runtime),
    readCatalog: async () => structuredClone(currentCatalog),
    readConnections: async () => structuredClone(currentConnections),
    verifyNativeCreation: async () => nativeVerified,
    shared: key => structuredClone(values[key] ?? null),
    setShared: (key, value) => {
      if (fail) throw Error("fictional write failure");
      writes++;
      values[key] = structuredClone(value);
    },
  };
  const service = createStoredLaunchProfileService(host);
  return { service, values, host, get writes() { return writes; }, fail: () => { fail = true; },
    catalog: value => { currentCatalog = value; }, nativeVerified: value => { nativeVerified = value; },
    connections: value => { currentConnections = value; } };
}
const describe = (f, overrides = {}) => f.service.describeLaunchProfile({ ...target, ...overrides });
async function prepare(f, order, changes = {}, rememberModel, overrides = {}) {
  const { value: description } = await describe(f, overrides);
  return f.service.prepareProfileLaunch({ description, draft: { ...description.draft, ...changes },
    attemptId: `fictional-attempt-${order}`, order, rememberModel });
}
const created = snapshot => ({ source: "native-reconciliation", status: "created",
  attemptId: snapshot.attemptId, machine: snapshot.target.machine, workspace: snapshot.target.workspace,
  tabId: `fictional-tab-${snapshot.order}` });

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

test("only exact prepared native success remembers model, while staged off clears it permanently", async () => {
  const f = fixture();
  const chosen = { model: { id: "fictional-a", provider: null }, reasoning: "high", autopilot: false };
  const first = await prepare(f, 1, chosen);
  assert.equal(first.ok, true);
  const snapshot = first.value.snapshot;
  assert.equal((await f.service.recordSuccessfulProfileLaunch({
    snapshot: structuredClone(snapshot), native: created(snapshot) })).code, "invalid-success");
  assert.equal((await f.service.recordSuccessfulProfileLaunch({
    snapshot, native: { ...created(snapshot), status: "uncertain" } })).code, "invalid-success");
  assert.equal(f.writes, 0);
  assert.equal((await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) })).ok, true);
  let described = (await describe(f)).value;
  assert.deepEqual(described.draft.model, chosen.model);
  assert.equal(described.draft.reasoning, "high");
  assert.equal(described.draft.autopilot, true);
  assert.equal(described.provenance.model, "remembered");
  const off = (await prepare(f, 2, {}, false)).value.snapshot;
  assert.equal((await describe(f)).value.state.rememberModel, true);
  await f.service.recordSuccessfulProfileLaunch({ snapshot: off, native: created(off) });
  described = (await describe(f)).value;
  assert.equal(described.state.rememberModel, false);
  assert.equal(described.draft.model, null);
  assert.equal((await f.service.setRememberLastSetup({ description: described, rememberModel: true,
    expectedRevisions: described.state.revisions })).ok, true);
  described = (await describe(f)).value;
  assert.equal(described.state.rememberModel, true);
  assert.equal(described.draft.model, null);
  assert.ok(!JSON.stringify(f.values).includes("fictional-runtime"));
  assert.ok(!JSON.stringify(f.values).includes("never-persist-this"));
});

test("duplicate and late success cannot overwrite newer memory or a deliberate default", async () => {
  const f = fixture();
  const earlier = (await prepare(f, 1, { model: { id: "fictional-a", provider: null } })).value.snapshot;
  const later = (await prepare(f, 2, { model: { id: "fictional-b", provider: null } })).value.snapshot;
  const record = snapshot => f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) });
  assert.equal((await record(later)).value.model, "recorded");
  assert.equal((await record(earlier)).value.model, "out-of-order");
  const writes = f.writes;
  assert.equal((await record(later)).value.status, "duplicate");
  assert.equal(f.writes, writes);
  assert.equal((await describe(f)).value.draft.model.id, "fictional-b");
  const pending = (await prepare(f, 3)).value.snapshot;
  const { value: description } = await describe(f);
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-a", provider: null }, reasoning: "low" },
    expectedRevisions: description.state.revisions });
  assert.equal((await record(pending)).value.model, "stale");
  assert.equal((await describe(f)).value.draft.model.id, "fictional-a");
});

test("malformed and future records remain untouched; failed writes cannot record a launch", async () => {
  for (const [record, status] of [
    [{ schema: 2, future: { keep: true } }, "newer"],
    [{ schema: 1, revision: 0, apps: [{}], workspaces: [] }, "malformed"],
    [{ schema: 1, revision: 0, apps: [], workspaces: [], unexpected: "preserve" }, "malformed"],
  ]) {
    const f = fixture({ [launchProfileKey]: record });
    const { value: description } = await describe(f);
    assert.equal(description.state.status, status);
    const result = await f.service.saveLaunchDefaults({ description, scope: "workspace",
      fields: { autopilot: false }, expectedRevisions: description.state.revisions });
    assert.equal(result.code, "read-only");
    assert.deepEqual(f.values[launchProfileKey], record);
    assert.equal(f.writes, 0);
  }
  const f = fixture();
  const { value: { snapshot } } = await prepare(f, 1);
  f.fail();
  assert.equal((await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) })).code, "write-failed");
  assert.equal((await describe(f)).value.state.remembered.model.status, "missing");
  assert.equal(f.writes, 0);
});

test("stale remembered models stay visible but cannot block an unrelated save or disabling memory", async () => {
  const f = fixture();
  const snapshot = (await prepare(f, 1, { model: { id: "fictional-a", provider: null } })).value.snapshot;
  await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) });
  f.catalog({ status: "ready", revision: "changed", models: [] });
  let { value: description } = await describe(f);
  assert.equal(description.draft.model.id, "fictional-a");
  assert.equal(description.issues[0].code, "model-unavailable");
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { autopilot: false }, expectedRevisions: description.state.revisions })).ok, true);
  ({ value: description } = await describe(f));
  assert.equal(description.draft.model.id, "fictional-a");
  assert.equal((await f.service.setRememberLastSetup({ description, rememberModel: false,
    expectedRevisions: description.state.revisions })).ok, true);
  assert.equal((await describe(f)).value.draft.model, null);
});

test("partial model saves validate dependent saved effort, while resets restore lower-layer inheritance", async () => {
  const f = fixture();
  let { value: description } = await describe(f);
  await f.service.saveLaunchDefaults({ description, scope: "app",
    fields: { model: { id: "fictional-a", provider: null }, reasoning: "high" },
    expectedRevisions: description.state.revisions });
  ({ value: description } = await describe(f));
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-b", provider: null } },
    expectedRevisions: description.state.revisions })).code, "incompatible");
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: null, reasoning: null },
    expectedRevisions: description.state.revisions })).ok, true);
  ({ value: description } = await describe(f));
  assert.equal(description.draft.model, null);
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    reset: ["model", "reasoning"], expectedRevisions: description.state.revisions })).ok, true);
  assert.equal((await describe(f)).value.draft.model.id, "fictional-a");
  for (const scope of [{ machine: "other" }, { workspace: "other" }, { preset: "other" }]) {
    const isolated = (await describe(f, scope)).value;
    assert.equal(isolated.state.remembered.model.status, "missing");
    if (scope.workspace) assert.equal(isolated.draft.model.id, "fictional-a");
    else assert.equal(isolated.draft.model, null);
  }
});

test("connection inheritance remembers independently when model memory is off and its fence goes stale", async () => {
  const f = fixture();
  const { value: { snapshot } } = await prepare(f, 1, {}, false);
  let { value: description } = await describe(f);
  await f.service.setRememberLastSetup({ description, rememberModel: false,
    expectedRevisions: description.state.revisions });
  const result = await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) });
  assert.equal(result.value.model, "stale");
  assert.equal(result.value.connections, "recorded");
  description = (await describe(f)).value;
  assert.equal(description.state.remembered.model.status, "missing");
  assert.equal(description.state.remembered.connections.status, "ready");
  assert.equal(description.state.remembered.connections.intent, null);
});

test("explicit saved Agent seeds selection but neither memory nor reset resurrects an old agent", async () => {
  const f = fixture();
  let { value: description } = await describe(f, { preset: "shell" });
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { agent: "shell" }, expectedRevisions: description.state.revisions })).ok, true);
  const request = { machine: target.machine, workspace: target.workspace, sourceTab: null, folder: target.folder };
  description = (await f.service.describeLaunchProfile(request)).value;
  assert.equal(description.target.preset, "shell");
  assert.equal(description.provenance.agent, "workspace");
  assert.equal((await describe(f, { preset: "copilot" })).value.target.preset, "copilot");
  assert.equal((await describe(f, { workspace: "different" })).value.target.preset, "copilot");
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    reset: ["agent"], expectedRevisions: description.state.revisions })).ok, true);
  assert.equal((await f.service.describeLaunchProfile(request)).value.target.preset, "copilot");
  assert.equal((await describe(f)).value.state.remembered.model.status, "missing");
});

test("queued explicit saves capture their fields before awaiting validation", async () => {
  const f = fixture();
  const { value: description } = await describe(f);
  const fields = { autopilot: false };
  const saving = f.service.saveLaunchDefaults({ description, scope: "workspace", fields,
    expectedRevisions: description.state.revisions });
  fields.autopilot = true;
  const result = await saving;
  assert.equal(result.ok, true);
  assert.equal((await describe(f)).value.draft.autopilot, false);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.value));
});

test("a matching-looking native receipt still needs the native owner's positive reconciliation", async () => {
  const f = fixture();
  const { value: { snapshot } } = await prepare(f, 1);
  f.nativeVerified(false);
  assert.equal((await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) })).code, "invalid-success");
  assert.equal(f.writes, 0);
  f.nativeVerified(true);
  assert.equal((await f.service.recordSuccessfulProfileLaunch({ snapshot, native: created(snapshot) })).value.model, "recorded");
});

test("opaque connection choices remember with model off and remembered inheritance cancels a saved override", async () => {
  const f = fixture();
  const selected = connectionIntent(["opaque-a"], ["opaque-b"]);
  const first = await prepare(f, 1, { connections: selected }, false);
  assert.equal(first.ok, true);
  assert.equal(first.value.snapshot.connectionProvenance["opaque-a"], "requested-policy-unverified");
  await f.service.recordSuccessfulProfileLaunch({ snapshot: first.value.snapshot, native: created(first.value.snapshot) });
  let { value: description } = await describe(f);
  assert.equal(description.state.rememberModel, false);
  assert.deepEqual(description.draft.connections, selected);
  assert.equal(description.provenance.connections, "remembered");
  assert.ok(!JSON.stringify(f.values).includes('"fictional alpha server"'));
  assert.ok(!JSON.stringify(f.values).includes("requested-policy-unverified"));
  for (const scope of [{ machine: "other" }, { workspace: "other" }, { preset: "other" }])
    assert.equal((await describe(f, scope)).value.draft.connections, null);
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { connections: connectionIntent([], ["opaque-b"]) }, expectedRevisions: description.state.revisions });
  assert.deepEqual((await describe(f)).value.draft.connections, connectionIntent([], ["opaque-b"]));
  const inherited = (await prepare(f, 2, { connections: null }, false)).value.snapshot;
  await f.service.recordSuccessfulProfileLaunch({ snapshot: inherited, native: created(inherited) });
  description = (await describe(f)).value;
  assert.equal(description.draft.connections, null);
  assert.equal(description.state.remembered.connections.intent, null);
});

test("category saves skip stale memory independently and retain the attempt-order floor after restart", async () => {
  const f = fixture();
  const first = (await prepare(f, 1, { model: { id: "fictional-b", provider: null } })).value.snapshot;
  let { value: description } = await describe(f);
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { connections: connectionIntent([], ["opaque-a"]) }, expectedRevisions: description.state.revisions });
  const result = await f.service.recordSuccessfulProfileLaunch({ snapshot: first, native: created(first) });
  assert.equal(result.value.model, "recorded");
  assert.equal(result.value.connections, "stale");
  const pending = (await prepare(f, 10)).value.snapshot;
  ({ value: description } = await describe(f));
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-a", provider: null } }, expectedRevisions: description.state.revisions });
  ({ value: description } = await describe(f));
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { connections: null }, expectedRevisions: description.state.revisions });
  const skipped = await f.service.recordSuccessfulProfileLaunch({ snapshot: pending, native: created(pending) });
  assert.equal(skipped.value.model, "stale");
  assert.equal(skipped.value.connections, "stale");
  const reopened = await createStoredLaunchProfileService(f.host).describeLaunchProfile(target);
  assert.equal(reopened.value.state.nextOrder, 11);
  assert.equal(reopened.value.draft.model.id, "fictional-a");
  assert.equal(reopened.value.draft.connections, null);
});

test("connection reset validates the inherited saved intent without blocking unrelated settings", async () => {
  const f = fixture();
  let { value: description } = await describe(f);
  await f.service.saveLaunchDefaults({ description, scope: "app",
    fields: { connections: connectionIntent(["opaque-a"]) }, expectedRevisions: description.state.revisions });
  ({ value: description } = await describe(f));
  await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { connections: null }, expectedRevisions: description.state.revisions });
  const changed = structuredClone(connectionCatalog);
  changed.mcp.entries.shift();
  f.connections(changed);
  ({ value: description } = await describe(f));
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    reset: ["connections"], expectedRevisions: description.state.revisions })).code, "connection-unavailable");
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { autopilot: false }, expectedRevisions: description.state.revisions })).ok, true);
  assert.equal((await describe(f)).value.draft.connections, null);
});

test("reordered expected revision fields save and prepare without a false stale conflict", async () => {
  const f = fixture();
  const { value: description } = await describe(f);
  const reordered = Object.fromEntries(Object.entries(description.state.revisions).reverse());
  const saved = await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { autopilot: false }, expectedRevisions: reordered });
  assert.equal(saved.ok, true);
  const prepared = await prepare(f, 1);
  assert.equal(prepared.ok, true);
  assert.equal(prepared.value.snapshot.intent.autopilot, false);
  assert.equal((await f.service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { autopilot: true }, expectedRevisions: reordered })).code, "stale-state");
});

test("checked-in store guard accepts fictional outside-Git paths and rejects ignored checkout paths", t => {
  const repo = fileURLToPath(new URL("../", import.meta.url));
  const outside = resolve(repo, "..", "herdr-profile-guard-fictional", "app-home", "shared.json");
  const inside = join(repo, "target", "fictional-profile-guard", "shared.json");
  const ignored = spawnSync("git", ["check-ignore", "--quiet", inside], { cwd: repo, encoding: "utf8" });
  assert.equal(ignored.status, 0, ignored.stderr);
  const command = `
    $ErrorActionPreference = 'Stop'
    if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 verifier required; guard not verified.' }
    $tokens = $null; $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile(
      $env:HERDR_PROFILE_GUARD_SOURCE, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw 'Store proof script must parse.' }
    $guards = @($ast.FindAll({
      param($node)
      $node -is [Management.Automation.Language.FunctionDefinitionAst] -and
        $node.Name -eq 'Assert-OutsideGit'
    }, $true))
    if ($guards.Count -ne 1) { throw 'Expected one checked-in store path guard.' }
    # Load only the actual guard definition, never the ignored native restart proof.
    . ([scriptblock]::Create($guards[0].Extent.Text))
    Assert-OutsideGit $env:HERDR_PROFILE_GUARD_OUTSIDE
    try { Assert-OutsideGit $env:HERDR_PROFILE_GUARD_INSIDE }
    catch {
      if ($_.Exception.Message -ne 'Fictional stores must be outside Git, even when ignored.') { throw }
      Write-Output 'outside accepted; ignored checkout rejected'
      exit 0
    }
    throw 'Ignored checkout store was accepted.'
  `;
  const result = spawnSync("pwsh", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
    cwd: repo, encoding: "utf8", windowsHide: true, timeout: 20000,
    env: { ...process.env,
      HERDR_PROFILE_GUARD_SOURCE: join(repo, "scripts", "check-launch-profile-store.ps1"),
      HERDR_PROFILE_GUARD_OUTSIDE: outside, HERDR_PROFILE_GUARD_INSIDE: inside },
  });
  if (result.error?.code === "ENOENT" && process.platform !== "win32") {
    t.skip("PowerShell verifier unavailable; guard not verified");
    return;
  }
  assert.equal(result.error, undefined, process.platform === "win32"
    ? "PowerShell 7 verifier unavailable on Windows; guard not verified."
    : "PowerShell verifier could not start; guard not verified.");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "outside accepted; ignored checkout rejected");
});
