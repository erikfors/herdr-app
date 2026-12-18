import { createLaunchProfileService } from "./launch-profiles.js";
import { createLaunchProfileStore, defaultFields, profileFailure } from "./launch-profile-storage.js";

export function createStoredLaunchProfileService(host) {
  const store = createLaunchProfileStore(host);
  const producer = createLaunchProfileService({ ...host, readState: store.readState });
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
    const draft = { ...description.draft, ...fields };
    const checked = await producer.prepareProfileLaunch({ description, draft, attemptId: "validate-defaults", order: 1 });
    if (!checked.ok) return checked;
    return store.save(description.target, scope, fields, reset, expectedRevisions);
  }
  return { ...producer, saveLaunchDefaults: serialize(saveLaunchDefaults) };
}
