export const launchProfileKey = "erik-conversations.launch-profiles.v1";
const copy = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const empty = () => ({ schema: 1, revision: 0, apps: [], workspaces: [] });
const revisions = () => ({ modelDefaults: 0, connectionDefaults: 0, intentDefaults: 0,
  modelPreference: 0, connectionPreference: 0 });
const matches = (entry, target, workspace = false) => entry.machine === target.machine &&
  entry.preset === target.preset && (!workspace || entry.workspace === target.workspace);
const modelFields = ["model", "reasoning"];
const connectionFields = ["connections"];
export const defaultFields = [...modelFields, "autopilot", ...connectionFields];
export const profileFailure = (code, field = "defaults") => ({ ok: false, code, field,
  message: code === "write-failed" ? "Setup could not be saved." : "Refresh setup before saving.",
  remedy: "Refresh setup." });

export function createLaunchProfileStore(host) {
  function load() {
    const record = host.shared(launchProfileKey);
    if (record == null) return { status: "missing", record: empty() };
    if (Number.isSafeInteger(record.schema) && record.schema > 1) return { status: "newer" };
    if (record.schema !== 1 || !Number.isSafeInteger(record.revision) || record.revision < 0 ||
        !Array.isArray(record.apps) || !Array.isArray(record.workspaces))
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
    const remembered = { model: { status: "missing" }, connections: { status: "missing" } };
    if (workspace?.modelSeed && workspace.rememberModel !== false &&
        workspace.modelSeed.defaults === rev.modelDefaults) {
      Object.assign(draft, copy(workspace.modelSeed.intent));
      for (const key of modelFields) provenance[key] = "remembered";
      remembered.model = { status: "ready" };
    }
    return { status, revisions: rev, rememberModel: workspace?.rememberModel ?? true,
      draft, provenance, remembered };
  }
  function readState(target) {
    const { status, record } = load();
    return stateFor(record ?? empty(), target, status);
  }
  function update(target, expected, operation) {
    const loaded = load();
    if (!loaded.record) return profileFailure("read-only");
    const state = stateFor(loaded.record, target, loaded.status);
    if (expected && !same(state.revisions, expected)) return profileFailure("stale-state");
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
      for (const key of reset) delete entry.fields[key];
      Object.assign(entry.fields, copy(fields));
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
      let model = "recorded";
      if (snapshot.revisions.modelDefaults !== state.revisions.modelDefaults ||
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
      return { status: "recorded", model, connections: "unsupported" };
    });
  }
  return { readState, save, setRemember, recordSuccess };
}
