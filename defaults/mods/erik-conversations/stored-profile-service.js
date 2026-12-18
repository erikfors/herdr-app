import { createLaunchProfileService } from "./launch-profiles.js";
import { createLaunchProfileStore, defaultFields, profileFailure } from "./launch-profile-storage.js";
const identity = value => typeof value === "string" && value.length > 0 && value.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);

export function createStoredLaunchProfileService(host) {
  const store = createLaunchProfileStore(host);
  const producer = createLaunchProfileService({ ...host, readState: store.readState });
  const snapshots = new WeakSet();
  const inherited = description => ({ model: null, reasoning: null, autopilot: null,
    ...(Object.hasOwn(description.draft, "connections") ? { connections: null } : {}) });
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
    const draft = { ...inherited(description), ...fields };
    if (Object.hasOwn(fields, "agent")) {
      if (!(fields.agent === null || identity(fields.agent)) ||
          (fields.agent ?? "copilot") !== description.target.preset)
        return profileFailure("invalid-request", "agent");
      delete draft.agent;
    }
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
    if (!identity(request?.attemptId)) return profileFailure("invalid-request", "attemptId");
    const result = await producer.prepareProfileLaunch(request);
    if (result.ok) snapshots.add(result.value.snapshot);
    return result;
  }
  async function setRememberLastSetup({ description, rememberModel, expectedRevisions }) {
    if (!description || typeof rememberModel !== "boolean" || !expectedRevisions)
      return profileFailure("invalid-request", "rememberModel");
    const checked = await producer.prepareProfileLaunch({ description,
      draft: inherited(description),
      attemptId: "validate-preference", order: 1 });
    if (!checked.ok) return checked;
    return store.setRemember(description.target, rememberModel, expectedRevisions);
  }
  function recordSuccessfulProfileLaunch({ snapshot, native }) {
    if (!snapshots.has(snapshot) || native?.source !== "native-reconciliation" ||
        native.status !== "created" || native.attemptId !== snapshot.attemptId ||
        native.machine !== snapshot.target.machine || native.workspace !== snapshot.target.workspace ||
        !identity(native.tabId))
      return profileFailure("invalid-success", "native");
    return store.recordSuccess(snapshot, native);
  }
  const describeLaunchProfile = request => producer.describeLaunchProfile({
    ...request, preset: request?.preset ?? store.resolvePreset(request ?? {}),
  });
  return { ...producer, describeLaunchProfile, prepareProfileLaunch, saveLaunchDefaults: serialize(saveLaunchDefaults),
    setRememberLastSetup: serialize(setRememberLastSetup),
    recordSuccessfulProfileLaunch: serialize(recordSuccessfulProfileLaunch) };
}
