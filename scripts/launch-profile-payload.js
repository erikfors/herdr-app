import assert from "node:assert/strict";
import { createStoredLaunchProfileService } from "../defaults/mods/erik-conversations/stored-profile-service.js";

const target = { machine: "fictional-durability-machine", workspace: "fictional-comet-project",
  sourceTab: null, preset: "copilot", folder: "C:\\Fictional\\not-persistable" };
const values = {
  "fictional.unrelated": { text: "keep the fictional comet" },
  "erik-conversations.launch-profiles.unpublished": { profile: { wholeProfile: true } },
  "erik-conversations.launch-profiles.v2": { schema: 2, future: "preserve exactly" },
};
const connectionIntent = { mcp: { enabled: [], disabled: ["fictional-opaque-mcp"] }, builtins: null,
  plugins: { enabled: [], disabled: [] } };
const host = {
  captureTarget: () => target,
  readRuntime: async () => ({ installed: true, identity: "fictional-runtime", revision: "1",
    argv: ["fictional-never-run"], flags: { model: true, reasoning: true, mode: true, mcpDisable: true }, source: "fictional" }),
  readCatalog: async () => ({ status: "ready", revision: "fictional-catalog", models: [
    { id: "fictional-comet-edited", provider: null, efforts: ["high"], available: true },
  ] }),
  readConnections: async () => ({
    mcp: { status: "ready", source: "fictional", scope: "launch", revision: "fictional-mcp-1", entries: [
      { id: "fictional-opaque-mcp", name: "fictional private server label", source: "user", enabled: true,
        restriction: "allowed", availability: "detected", connectivity: "unknown", control: "launch-only" },
    ] },
    plugins: { status: "empty", source: "fictional", scope: "inherited", revision: "fictional-plugins-1", entries: [] },
  }),
  verifyNativeCreation: async (snapshot, native) => snapshot.attemptId === "fictional-durable-attempt" &&
    native.tabId === "fictional-durable-tab",
  shared: key => values[key] ?? null,
  setShared: (key, value) => { values[key] = value; },
};
if (process.argv.includes("--verify")) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const actual = JSON.parse(input);
  Object.keys(values).forEach(key => assert.deepEqual(actual[key], values[key]));
  Object.assign(values, actual);
  const result = await createStoredLaunchProfileService(host).describeLaunchProfile(target);
  assert.equal(result.value.draft.model.id, "fictional-comet-edited");
  assert.equal(result.value.draft.reasoning, "high");
  assert.equal(result.value.draft.autopilot, false);
  assert.equal(result.value.provenance.model, "workspace");
  assert.equal(result.value.state.rememberModel, false);
  assert.deepEqual(result.value.draft.connections, connectionIntent);
  assert.equal(result.value.provenance.connections, "remembered");
  process.stdout.write("Fictional edit reopened through real profile operations.\n");
} else {
  const service = createStoredLaunchProfileService(host);
  const { value: description } = await service.describeLaunchProfile(target);
  const saved = await service.saveLaunchDefaults({ description, scope: "workspace",
    fields: { model: { id: "fictional-comet-edited", provider: null }, reasoning: "high", autopilot: false },
    expectedRevisions: description.state.revisions });
  assert.equal(saved.ok, true);
  const { value: refreshed } = await service.describeLaunchProfile(target);
  const prepared = await service.prepareProfileLaunch({ description: refreshed,
    draft: { ...refreshed.draft, connections: connectionIntent }, attemptId: "fictional-durable-attempt",
    order: refreshed.state.nextOrder, rememberModel: false });
  assert.equal(prepared.ok, true);
  const recorded = await service.recordSuccessfulProfileLaunch({ snapshot: prepared.value.snapshot, native: {
    source: "native-reconciliation", status: "created", attemptId: prepared.value.snapshot.attemptId,
    machine: target.machine, workspace: target.workspace, tabId: "fictional-durable-tab",
  } });
  assert.equal(recorded.ok, true);
  assert.ok(!JSON.stringify(values).includes("not-persistable"));
  assert.ok(!JSON.stringify(values).includes("fictional private server label"));
  assert.ok(!JSON.stringify(values).includes("connectionProvenance"));
  process.stdout.write(JSON.stringify(values));
}
