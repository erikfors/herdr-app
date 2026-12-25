export const launchProfileKey = "erik-conversations.launch-profiles.v1";
const copy = value => JSON.parse(JSON.stringify(value));
const sameRevisions = (a, b) => b && typeof b === "object" && !Array.isArray(b) &&
  Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);
const empty = () => ({ schema: 1, revision: 0, apps: [], workspaces: [] });
const revisions = () => ({ modelDefaults: 0, connectionDefaults: 0, intentDefaults: 0,
  modelPreference: 0, connectionPreference: 0 });
const matches = (entry, target, workspace = false) => entry.machine === target.machine &&
  entry.preset === target.preset && (!workspace || entry.workspace === target.workspace);
const modelFields = ["model", "reasoning"];
const connectionFields = ["connections"];
export const defaultFields = [...modelFields, "autopilot", ...connectionFields, "agent"];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const keysOnly = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const text = value => typeof value === "string" && value.length > 0 && value.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const ids = value => Array.isArray(value) && value.length <= 1024 &&
  value.every(text) && new Set(value).size === value.length;
const switches = value => keysOnly(value, ["enabled", "disabled"]) && ids(value.enabled) &&
  ids(value.disabled) && !value.enabled.some(id => value.disabled.includes(id));
const connections = value => value === null || (keysOnly(value, ["mcp", "builtins", "plugins"]) &&
  switches(value.mcp) && switches(value.plugins) && [null, "disabled"].includes(value.builtins));
const model = value => value === null || (keysOnly(value, ["id", "provider"]) &&
  text(value.id) && (value.provider === null || text(value.provider)));
const validFields = fields => keysOnly(fields, defaultFields.filter(key => key !== "agent")) &&
  Object.entries(fields).every(([key, value]) =>
  key === "model" ? model(value) : key === "reasoning" ? value === null || text(value) :
    key === "autopilot" ? [null, true, false].includes(value) : connections(value));
function validRecord(record) {
  if (!keysOnly(record, ["schema", "revision", "apps", "workspaces", "agents"]) ||
      record.schema !== 1 || !natural(record.revision) ||
      !Array.isArray(record.apps) || !Array.isArray(record.workspaces)) return false;
  if (record.agents !== undefined) {
    if (!Array.isArray(record.agents)) return false;
    const seen = new Set();
    for (const entry of record.agents) {
      if (!keysOnly(entry, ["machine", "workspace", "agent", "revision"]) ||
          !(entry.machine === null || text(entry.machine)) ||
          !(entry.workspace === null || text(entry.workspace)) ||
          !(entry.agent === undefined || entry.agent === null || text(entry.agent)) ||
          !natural(entry.revision) || entry.revision > record.revision) return false;
      const key = JSON.stringify([entry.machine, entry.workspace]);
      if (seen.has(key)) return false;
      seen.add(key);
    }
  }
  for (const [entries, workspace] of [[record.apps, false], [record.workspaces, true]]) {
    const seen = new Set();
    for (const entry of entries) {
      if (!keysOnly(entry, ["machine", "preset", "fields", "revisions", ...(workspace
        ? ["workspace", "rememberModel", "modelSeed", "connectionSeed", "modelOrder", "connectionOrder", "lastOrder", "receipts"] : [])]) ||
          !(entry.machine === null || text(entry.machine)) || !text(entry.preset) ||
          (workspace && !text(entry.workspace)) || !validFields(entry.fields) ||
          !keysOnly(entry.revisions, Object.keys(revisions())) ||
          !Object.keys(revisions()).every(key => natural(entry.revisions[key]) && entry.revisions[key] <= record.revision))
        return false;
      const key = JSON.stringify([entry.machine, entry.preset, workspace ? entry.workspace : null]);
      if (seen.has(key)) return false;
      seen.add(key);
      if (entry.rememberModel !== undefined && typeof entry.rememberModel !== "boolean") return false;
      for (const key of ["modelOrder", "connectionOrder", "lastOrder"])
        if (entry[key] !== undefined && !natural(entry[key])) return false;
      if (entry.modelSeed !== undefined && (!keysOnly(entry.modelSeed, ["defaults", "intent"]) ||
          !natural(entry.modelSeed.defaults) || entry.modelSeed.defaults > record.revision ||
          !keysOnly(entry.modelSeed.intent, modelFields) ||
          !model(entry.modelSeed.intent.model) ||
          !(entry.modelSeed.intent.reasoning === null || text(entry.modelSeed.intent.reasoning)))) return false;
      if (entry.connectionSeed !== undefined && (!keysOnly(entry.connectionSeed, ["defaults", "intent"]) ||
          !natural(entry.connectionSeed.defaults) || entry.connectionSeed.defaults > record.revision ||
          !connections(entry.connectionSeed.intent))) return false;
      if (entry.receipts !== undefined && (!Array.isArray(entry.receipts) || entry.receipts.length > 64 ||
          !entry.receipts.every(receipt => keysOnly(receipt, ["attemptId", "tabId", "order"]) &&
            text(receipt.attemptId) && text(receipt.tabId) && natural(receipt.order)))) return false;
    }
  }
  return true;
}
export const profileFailure = (code, field = "defaults") => ({ ok: false, code, field,
  message: code === "write-failed" ? "Setup could not be saved." : "Refresh setup before saving.",
  remedy: "Refresh setup." });

export function createLaunchProfileStore(host) {
  function load() {
    const record = host.shared(launchProfileKey);
    if (record == null) return { status: "missing", record: empty() };
    if (Number.isSafeInteger(record.schema) && record.schema > 1) return { status: "newer" };
    if (!validRecord(record))
      return { status: "malformed" };
    return { status: "ready", record: copy(record) };
  }
  function stateFor(record, target, status) {
    const app = record.apps.find(entry => matches(entry, target));
    const workspace = record.workspaces.find(entry => matches(entry, target, true));
    const rev = revisions(), draft = {}, provenance = {};
    for (const [layer, name] of [[app, "app"], [workspace, "workspace"]]) {
      for (const [key, value] of Object.entries(layer?.fields ?? {})) {
        draft[key] = copy(value);
        provenance[key] = name;
      }
      for (const key of Object.keys(rev)) rev[key] = Math.max(rev[key], layer?.revisions?.[key] ?? 0);
    }
    const selection = agentFor(record, target);
    rev.intentDefaults = Math.max(rev.intentDefaults, selection.revision);
    provenance.agent = selection.agent === target.preset ? selection.provenance : "draft";
    const remembered = { model: { status: "missing" }, connections: { status: "missing" } };
    if (workspace?.modelSeed && workspace.rememberModel !== false &&
        workspace.modelSeed.defaults === rev.modelDefaults) {
      Object.assign(draft, copy(workspace.modelSeed.intent));
      for (const key of modelFields) provenance[key] = "remembered";
      remembered.model = { status: "ready" };
    }
    if (workspace?.connectionSeed && workspace.connectionSeed.defaults === rev.connectionDefaults) {
      draft.connections = copy(workspace.connectionSeed.intent);
      provenance.connections = "remembered";
      remembered.connections = { status: "ready", intent: copy(workspace.connectionSeed.intent) };
    }
    return { status, revisions: rev, rememberModel: workspace?.rememberModel ?? true,
      nextOrder: Math.max(workspace?.modelOrder ?? 0, workspace?.connectionOrder ?? 0, workspace?.lastOrder ?? 0) + 1,
      draft, provenance, remembered };
  }
  function readState(target) {
    const { status, record } = load();
    return stateFor(record ?? empty(), target, status);
  }
  function agentFor(record, target) {
    let agent = "copilot", provenance = "default", revision = 0;
    for (const workspace of [null, target.workspace]) {
      const entry = (record.agents ?? []).find(item => item.machine === (target.machine ?? null) &&
        item.workspace === workspace);
      revision = Math.max(revision, entry?.revision ?? 0);
      if (entry && Object.hasOwn(entry, "agent")) {
        agent = entry.agent ?? "copilot";
        provenance = workspace === null ? "app" : "workspace";
      }
    }
    return { agent, provenance, revision };
  }
  function resolvePreset(target) { return agentFor(load().record ?? empty(), target).agent; }
  function defaultsAfter(target, scope, fields, reset) {
    const record = load().record ?? empty();
    const app = copy(record.apps.find(entry => matches(entry, target))?.fields ?? {});
    const workspace = copy(record.workspaces.find(entry => matches(entry, target, true))?.fields ?? {});
    const layer = scope === "app" ? app : workspace;
    for (const key of reset) delete layer[key];
    Object.assign(layer, copy(fields));
    return scope === "app" ? app : { ...app, ...workspace };
  }
  function update(target, expected, operation) {
    const loaded = load();
    if (!loaded.record) return profileFailure("read-only");
    const state = stateFor(loaded.record, target, loaded.status);
    if (expected && !sameRevisions(state.revisions, expected)) return profileFailure("stale-state");
    const record = loaded.record;
    const result = operation(record, state);
    if (result?.ok === false) return result;
    if (result?.skipWrite) return { ok: true, value: result.value };
    try { host.setShared(launchProfileKey, copy(record)); }
    catch { return profileFailure("write-failed"); }
    return { ok: true, value: result ?? { status: "saved" } };
  }
  function entryFor(record, target, scope) {
    const entries = scope === "app" ? record.apps : record.workspaces;
    let entry = entries.find(item => matches(item, target, scope !== "app"));
    if (!entry) {
      entry = { machine: target.machine, preset: target.preset,
        ...(scope === "app" ? {} : { workspace: target.workspace }), fields: {}, revisions: revisions() };
      entries.push(entry);
    }
    return entry;
  }
  function save(target, scope, fields, reset, expected) {
    return update(target, expected, record => {
      const entry = entryFor(record, target, scope);
      record.revision++;
      for (const key of reset) if (key !== "agent") delete entry.fields[key];
      for (const [key, value] of Object.entries(fields)) if (key !== "agent") entry.fields[key] = copy(value);
      if (Object.hasOwn(fields, "agent") || reset.includes("agent")) {
        record.agents ??= [];
        const workspace = scope === "app" ? null : target.workspace;
        let selector = record.agents.find(item => item.machine === target.machine && item.workspace === workspace);
        if (!selector) {
          selector = { machine: target.machine, workspace };
          record.agents.push(selector);
        }
        selector.revision = record.revision;
        if (Object.hasOwn(fields, "agent")) selector.agent = fields.agent;
        else delete selector.agent;
      }
      const changed = [...Object.keys(fields), ...reset];
      if (changed.some(key => modelFields.includes(key))) entry.revisions.modelDefaults = record.revision;
      if (changed.some(key => connectionFields.includes(key))) entry.revisions.connectionDefaults = record.revision;
      // Autopilot is explicit-default intent, never successful-launch memory.
      if (changed.includes("autopilot")) entry.revisions.intentDefaults = record.revision;
      return { status: "saved" };
    });
  }
  function setRemember(target, rememberModel, expected) {
    return update(target, expected, record => {
      const entry = entryFor(record, target, "workspace");
      entry.rememberModel = rememberModel;
      delete entry.modelSeed;
      entry.revisions.modelPreference = ++record.revision;
      return { status: "saved" };
    });
  }
  function recordSuccess(snapshot, native) {
    return update(snapshot.target, null, (record, state) => {
      const entry = entryFor(record, snapshot.target, "workspace");
      const previous = (entry.receipts ?? []).find(item => item.attemptId === snapshot.attemptId);
      if (previous) {
        if (previous.tabId !== native.tabId) return profileFailure("invalid-success", "native");
        return { skipWrite: true, value: { status: "duplicate" } };
      }
      entry.lastOrder = Math.max(entry.lastOrder ?? 0, snapshot.order);
      let model = "recorded";
      if (snapshot.runtime && !snapshot.runtime.flags?.model) model = "unsupported";
      else if (snapshot.revisions.modelDefaults !== state.revisions.modelDefaults ||
          snapshot.revisions.modelPreference !== state.revisions.modelPreference) model = "stale";
      else if (snapshot.order <= (entry.modelOrder ?? 0)) model = "out-of-order";
      if (model === "recorded") {
        if (snapshot.rememberModel !== state.rememberModel)
          entry.revisions.modelPreference = ++record.revision;
        entry.rememberModel = snapshot.rememberModel;
        entry.modelOrder = snapshot.order;
        if (snapshot.rememberModel) {
          entry.modelSeed = { defaults: snapshot.revisions.modelDefaults,
            intent: { model: copy(snapshot.intent.model), reasoning: snapshot.intent.reasoning } };
        } else {
          delete entry.modelSeed;
        }
      }
      entry.receipts = [...(entry.receipts ?? []), { attemptId: snapshot.attemptId, tabId: native.tabId,
        order: snapshot.order }].slice(-64);
      let connectionStatus = "recorded";
      if (!connections(snapshot.connections)) connectionStatus = "unsupported";
      else if (snapshot.revisions.connectionDefaults !== state.revisions.connectionDefaults ||
          snapshot.revisions.connectionPreference !== state.revisions.connectionPreference) connectionStatus = "stale";
      else if (snapshot.order <= (entry.connectionOrder ?? 0)) connectionStatus = "out-of-order";
      if (connectionStatus === "recorded") {
        entry.connectionOrder = snapshot.order;
        entry.connectionSeed = { defaults: snapshot.revisions.connectionDefaults, intent: copy(snapshot.connections) };
      }
      return { status: "recorded", model, connections: connectionStatus };
    });
  }
  return { readState, resolvePreset, defaultsAfter, save, setRemember, recordSuccess };
}
