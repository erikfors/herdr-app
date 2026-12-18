const copy = value => JSON.parse(JSON.stringify(value));
const freeze = value => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const success = value => freeze({ ok: true, value: copy(value) });

export function createLaunchProfileService(host) {
  async function describeLaunchProfile(request) {
    const target = host.captureTarget(request);
    const runtime = await host.readRuntime(target);
    const capabilities = await host.readCatalog(target, runtime);
    return success({ target, runtime, capabilities,
      draft: { model: null, reasoning: null, autopilot: runtime.flags.mode ? true : null } });
  }

  async function prepareProfileLaunch({ description, draft, attemptId, order }) {
    const argv = [...description.runtime.argv];
    if (draft.autopilot !== null)
      argv.push("--mode", draft.autopilot ? "autopilot" : "interactive");
    const snapshot = { attemptId, order, target: description.target, intent: draft };
    return success({ argv, native: { space: description.target.workspace, folder: description.target.folder, argv },
      snapshot });
  }
  return { describeLaunchProfile, prepareProfileLaunch };
}
