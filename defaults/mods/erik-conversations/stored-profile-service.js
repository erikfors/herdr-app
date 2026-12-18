import { createLaunchProfileService } from "./launch-profiles.js";
import { createLaunchProfileStore, defaultFields, profileFailure } from "./launch-profile-storage.js";

export function createStoredLaunchProfileService(host) {
  const store = createLaunchProfileStore(host);
  const producer = createLaunchProfileService({ ...host, readState: store.readState });
  const snapshots = new WeakSet();
  let queue = Promise.resolve();
  const serialize = operation => request => {
    const run = queue.then(() => operation(request)).catch(() => profileFailure("unavailable"));
    queue = run.then(() => undefined);
    return run;
  };
  async function saveLaunchDefaults({ description, scope, fields = {}, reset = [], expectedRevisions }) {
    if (!["app", "workspace"].includes(scope) || !description || !fields || typeof fields !== "object" ||
        Array.isArray(fields) || !Array.isArray(reset) ||
        [...Object.keys(fields), ...reset].some(key => !defaultFields.includes(key)) ||
        reset.some(key => Object.hasOwn(fields, key)) || !expectedRevisions)
      return profileFailure("invalid-request");
    const draft = { ...description.draft, model: null, reasoning: null, autopilot: null, ...fields };
    if ([...Object.keys(fields), ...reset].some(key => ["model", "reasoning"].includes(key))) {
      const defaults = store.defaultsAfter(description.target, scope, fields, reset);
      draft.model = defaults.model ?? null;
      draft.reasoning = defaults.reasoning ?? null;
    }
    const checked = await producer.prepareProfileLaunch({ description, draft, attemptId: "validate-defaults", order: 1 });
    if (!checked.ok) return checked;
    return store.save(description.target, scope, fields, reset, expectedRevisions);
  }
  async function prepareProfileLaunch(request) {
    const result = await producer.prepareProfileLaunch(request);
    if (result.ok) snapshots.add(result.value.snapshot);
    return result;
  }
  async function setRememberLastSetup({ description, rememberModel, expectedRevisions }) {
    if (!description || typeof rememberModel !== "boolean" || !expectedRevisions)
      return profileFailure("invalid-request", "rememberModel");
    const checked = await producer.prepareProfileLaunch({ description,
      draft: { ...description.draft, model: null, reasoning: null, autopilot: null },
      attemptId: "validate-preference", order: 1 });
    if (!checked.ok) return checked;
    return store.setRemember(description.target, rememberModel, expectedRevisions);
  }
  function recordSuccessfulProfileLaunch({ snapshot, native }) {
    if (!snapshots.has(snapshot) || native?.source !== "native-reconciliation" ||
        native.status !== "created" || native.attemptId !== snapshot.attemptId ||
        native.machine !== snapshot.target.machine || native.workspace !== snapshot.target.workspace ||
        typeof native.tabId !== "string" || !native.tabId)
      return profileFailure("invalid-success", "native");
    return store.recordSuccess(snapshot, native);
  }
  return { ...producer, prepareProfileLaunch, saveLaunchDefaults: serialize(saveLaunchDefaults),
    setRememberLastSetup: serialize(setRememberLastSetup),
    recordSuccessfulProfileLaunch: serialize(recordSuccessfulProfileLaunch) };
}
