import { test } from "node:test";
import assert from "node:assert/strict";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";
import { createLaunchProfileHost } from "../defaults/mods/erik-conversations/launch-profile-host.js";

const target = { machine: "fictional", workspace: "work", sourceTab: "chat", preset: "copilot", folder: "C:\\Fictional" };
const runtime = { installed: true, identity: "runtime-1", revision: "v1", argv: ["copilot"],
  flags: { mcpEnable: true, mcpDisable: true, builtinDisable: true }, source: "fixture" };
const entry = (id, name, source, enabled = null, restriction = "unknown") =>
  ({ id, name, source, enabled, restriction, availability: "detected", connectivity: "unknown", control: "launch-only" });
const connections = () => ({
  mcp: { status: "ready", source: "copilot-mcp-list", scope: "launch", revision: "mcp-1",
    entries: [entry("opaque-user", "user-server", "user", true),
      entry("opaque-plugin", "plugin-server", "plugin", null), entry("opaque-builtin", "github-mcp-server", "builtin", false)] },
  plugins: { status: "ready", source: "copilot-plugin-list", scope: "inherited", revision: "plugins-1",
    entries: [{ id: "opaque-addon", name: "fictional-addon", source: "plugin", enabled: true,
      restriction: "unknown", availability: "detected", connectivity: "unknown", control: "unsupported" }] },
});

test("target metadata projects mixed sources and preserves category-specific failures without exposing configuration", async () => {
  const calls = [];
  const detected = connections();
  detected.plugins = { status: "failed", source: "copilot-plugin-list", scope: "inherited", revision: null, entries: [] };
  const adapter = createLaunchProfileHost({
    exec: async (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: JSON.stringify({ identity: "runtime-1", revision: "v1", connections: detected }) };
    },
  });
  const found = await adapter.readConnections(target, { ...runtime, source: "copilot-help",
    flags: { ...runtime.flags, mcpList: true, pluginList: true } });
  assert.deepEqual(found.mcp.entries.map(row => row.source), ["user", "plugin", "builtin"]);
  assert.equal(found.plugins.status, "failed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "node");
  assert.equal(calls[0].options.on, "fictional");
  assert.equal(calls[0].options.cwd, target.folder);
  assert.equal(JSON.parse(calls[0].args.at(-1)).operation, "connections");
  const service = createLaunchProfileService(host({ readConnections: async () => found }));
  const { value: description } = await service.describeLaunchProfile(target);
  assert.equal(description.capabilities.plugins.counts.detected, null);
  assert.equal((await prepare(service, description, intent([], ["opaque-user"]))).ok, true);
});
const host = overrides => ({
  captureTarget: () => structuredClone(target), readRuntime: async () => structuredClone(runtime),
  readCatalog: async () => ({ status: "unsupported", models: [] }),
  readConnections: async () => connections(), ...overrides,
});
const intent = (enabled = [], disabled = []) => ({ mcp: { enabled, disabled }, builtins: null,
  plugins: { enabled: [], disabled: [] } });
const prepare = (service, description, selected) => service.prepareProfileLaunch({ description,
  draft: { ...description.draft, connections: selected }, attemptId: "attempt", order: 1 });

test("description distinguishes detected configuration, unknown state and selected intent from connectivity", async () => {
  const service = createLaunchProfileService(host());
  const { value: description } = await service.describeLaunchProfile(target);
  assert.equal(description.draft.connections, null);
  assert.equal(description.capabilities.mcp.entries.length, 3);
  assert.deepEqual(description.capabilities.mcp.counts,
    { detected: 3, configuredEnabled: 1, configuredDisabled: 1, unknown: 1, healthy: null });
  assert.equal(description.capabilities.plugins.entries[0].control, "unsupported");
  assert.ok(description.capabilities.mcp.entries.every(row => row.connectivity === "unknown"));
  const inherited = await prepare(service, description, null);
  assert.equal(inherited.ok, true);
  assert.deepEqual(inherited.value.argv, ["copilot"]);
  assert.equal(inherited.value.snapshot.connections, null);
});

test("isolated intent uses only discovered literal names and pins an immutable ID-only snapshot", async () => {
  const found = connections();
  found.mcp.entries[0] = entry("opaque-literal", "quotes'; $(literal)", "user", false, "allowed");
  const service = createLaunchProfileService(host({ readConnections: async () => found }));
  const { value: description } = await service.describeLaunchProfile(target);
  const selected = intent(["opaque-literal"], ["opaque-plugin"]);
  const result = await prepare(service, description, selected);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.argv,
    ["copilot", "--enable-mcp-server", "quotes'; $(literal)", "--disable-mcp-server", "plugin-server"]);
  assert.deepEqual(result.value.snapshot.connections, selected);
  assert.ok(Object.isFrozen(result.value.snapshot.connections.mcp.enabled));
  selected.mcp.enabled.length = 0;
  assert.deepEqual(result.value.snapshot.connections.mcp.enabled, ["opaque-literal"]);
  assert.ok(!JSON.stringify(result.value.snapshot.connections).includes("quotes'; $(literal)"));
});

test("stale remembered connections remain visible until explicitly changed or inherited", async () => {
  const saved = intent([], ["missing-opaque"]);
  const service = createLaunchProfileService(host({ readState: async () => ({
    status: "ready", revisions: {}, rememberModel: false, draft: { connections: saved },
    provenance: { connections: "remembered" }, remembered: { connections: { status: "stale" } },
  }) }));
  const { value: description } = await service.describeLaunchProfile(target);
  assert.deepEqual(description.draft.connections, saved);
  assert.equal(description.issues[0].code, "connection-unavailable");
  assert.equal(description.provenance.connections, "remembered");
  assert.equal((await prepare(service, description, saved)).code, "connection-unavailable");
  const inherited = await prepare(service, description, null);
  assert.equal(inherited.ok, true);
  assert.equal(inherited.value.snapshot.connections, null);
  assert.equal(inherited.value.snapshot.rememberModel, false);
});

test("malformed plugin metadata cannot erase a successfully discovered MCP category", async () => {
  const found = connections();
  found.plugins.entries[0].name = "https://not-a-safe-label.invalid";
  const adapter = createLaunchProfileHost({ exec: async () => ({ code: 0,
    stdout: JSON.stringify({ identity: "runtime-1", revision: "v1", connections: found }) }) });
  const described = await adapter.readConnections(target, { ...runtime, source: "copilot-help",
    flags: { ...runtime.flags, mcpList: true, pluginList: true } });
  assert.equal(described.mcp.status, "ready");
  assert.equal(described.mcp.entries.length, 3);
  assert.equal(described.plugins.status, "failed");
  assert.deepEqual(described.plugins.entries, []);
});
