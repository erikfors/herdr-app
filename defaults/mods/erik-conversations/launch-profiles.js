const copy = value => JSON.parse(JSON.stringify(value));
const freeze = value => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
const success = value => freeze({ ok: true, value: copy(value) });
const failure = (code, field, message, remedy = "Refresh setup.") =>
  freeze({ ok: false, code, field, message, remedy });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hasFlag = (argv, names) => argv.slice(1).some(arg => names.some(name =>
  arg === name || arg.startsWith(name + "=")));

export function createLaunchProfileService(host) {
  async function describeLaunchProfile(request) {
    const target = host.captureTarget(request);
    const runtime = await host.readRuntime(target);
    const models = await host.readCatalog(target, runtime);
    return success({ target, runtime, capabilities: { models },
      draft: { model: null, reasoning: null, autopilot: runtime.flags.mode ? true : null } });
  }

  async function prepareProfileLaunch({ description, draft, attemptId, order }) {
    if (!same(host.captureTarget(description.target), description.target))
      return failure("stale-target", "target", "Target changed.");
    const runtime = await host.readRuntime(description.target);
    if (!runtime.installed) return failure("runtime-unavailable", "agent", "Preset unavailable.");
    if (!same(runtime, description.runtime))
      return failure("stale-runtime", "agent", "Runtime changed.");
    const models = await host.readCatalog(description.target, description.runtime);
    const argv = [...description.runtime.argv];
    if ((draft.model !== null && hasFlag(argv, ["--model"])) ||
        (draft.reasoning !== null && hasFlag(argv, ["--reasoning-effort"])) ||
        (draft.autopilot !== null && hasFlag(argv, ["--mode", "--autopilot", "--plan"])) ||
        (argv.includes("--") && Object.values(draft).some(value => value !== null)))
      return failure("preset-conflict", "agent", "Preset already sets this option.", "Use inherited settings.");
    if ((draft.model !== null && !runtime.flags.model) ||
        (draft.reasoning !== null && !runtime.flags.reasoning) ||
        (draft.autopilot !== null && !runtime.flags.mode))
      return failure("unsupported", "agent", "Override unavailable.", "Use inherited settings.");
    if (draft.model !== null) {
      if (models.status !== "ready") return failure("discovery-failed", "model", "Models unavailable.");
      const matches = models.models.filter(m => m.id === draft.model.id && m.provider === draft.model.provider);
      if (matches.length !== 1 || !matches[0].available)
        return failure("model-unavailable", "model", "Choose an available model.");
      if (draft.reasoning !== null && !matches[0].efforts.includes(draft.reasoning))
        return failure("incompatible", "reasoning", "Choose a supported effort.");
      argv.push("--model", draft.model.id);
    } else if (draft.reasoning !== null) {
      return failure("model-required", "reasoning", "Choose a model first.");
    }
    if (draft.reasoning !== null) argv.push("--reasoning-effort", draft.reasoning);
    if (draft.autopilot !== null)
      argv.push("--mode", draft.autopilot ? "autopilot" : "interactive");
    if (!same(host.captureTarget(description.target), description.target))
      return failure("stale-target", "target", "Target changed.");
    const snapshot = { attemptId, order, target: description.target, intent: draft };
    return success({ argv, native: { space: description.target.workspace, folder: description.target.folder, argv },
      snapshot });
  }
  return { describeLaunchProfile, prepareProfileLaunch };
}
