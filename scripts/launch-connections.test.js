import { test } from "node:test";
import assert from "node:assert/strict";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";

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
