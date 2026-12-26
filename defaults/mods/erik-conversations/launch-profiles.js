import { describeConnections, prepareConnections } from "./launch-connections.js";
import { deepFreeze as freeze, hasPresetFlag as hasFlag } from "./profile-helpers.js";

const copy = value => JSON.parse(JSON.stringify(value));
const success = value => freeze({ ok: true, value: copy(value) });
const failure = (code, field, message, remedy = "Refresh setup.") =>
  freeze({ ok: false, code, field, message, remedy });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameRevisions = (a, b) => Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(key => Object.hasOwn(b, key) && a[key] === b[key]);
export function createLaunchProfileService(host) {
  const descriptions = new WeakSet();
  const emptyState = () => ({ status: "missing", revisions: { modelDefaults: 0, connectionDefaults: 0,
    modelPreference: 0, connectionPreference: 0 }, rememberModel: true,
    remembered: { model: { status: "missing" }, connections: { status: "missing" } } });
  const readState = async target => copy(host.readState ? await host.readState(target) : emptyState());
  const readCatalog = async (target, runtime) => {
    try { return copy(await host.readCatalog(target, runtime)); }
    catch { return { status: "failed", source: null, revision: null, scope: "target-account", models: [] }; }
  };
  const guard = operation => async request => {
    try { return await operation(request); }
    catch { return failure("unavailable", "target", "Setup unavailable."); }
  };
  async function describeLaunchProfile({ afterSave, ...request }) {
    const target = copy(host.captureTarget(request));
    const state = await readState(target);
    // A host call started as Advanced closes loses its owner. Save and launch both recheck the runtime.
    const reuse = descriptions.has(afterSave) && same(target, afterSave.target);
    const runtime = reuse ? afterSave.runtime : copy(await host.readRuntime(target));
    const models = reuse ? afterSave.capabilities.models : await readCatalog(target, runtime);
    const connections = reuse ? { mcp: afterSave.capabilities.mcp, plugins: afterSave.capabilities.plugins }
      : await describeConnections(host, target, runtime);
    if (!same(host.captureTarget(target), target)) return failure("stale-target", "target", "Target changed.");
    const presetMode = hasFlag(runtime.argv, ["--mode", "--autopilot", "--plan"]);
    const draft = { model: null, reasoning: null, autopilot: runtime.flags.mode && !presetMode ? true : null, connections: null,
      ...state.draft };
    const issues = [];
    if (draft.model && (models.status !== "ready" || !models.models.some(model =>
      same({ id: model.id, provider: model.provider }, draft.model) && model.available)))
      issues.push({ code: "model-unavailable", field: "model", message: "Choose an available model." });
    const connectionCheck = await prepareConnections({ readConnections: async () => connections },
      target, runtime, connections, draft.connections);
    if (!connectionCheck.ok) issues.push(connectionCheck);
    const result = success({ target, runtime, capabilities: { models,
      autopilot: { status: runtime.flags.mode ? "ready" : "unsupported", source: runtime.source, scope: "launch" },
      ...connections },
      draft, state, connectionProvenance: connectionCheck.ok ? connectionCheck.provenance : {},
      provenance: { model: "runtime", reasoning: "runtime", connections: "runtime",
        autopilot: presetMode ? "preset" : runtime.flags.mode ? "default" : "runtime", ...state.provenance }, issues });
    descriptions.add(result.value);
    return result;
  }

  async function prepareProfileLaunch({ description, draft, attemptId, order, rememberModel }) {
    if (!descriptions.has(description) || typeof attemptId !== "string" || !attemptId ||
        !Number.isSafeInteger(order) || order < 1 || !draft ||
        ![null, true, false].includes(draft.autopilot) ||
        !(draft.model === null || (typeof draft.model?.id === "string" &&
          (draft.model.provider === null || typeof draft.model.provider === "string"))) ||
        !(draft.reasoning === null || typeof draft.reasoning === "string") ||
        (rememberModel !== undefined && typeof rememberModel !== "boolean"))
      return failure("invalid-request", "draft", "Invalid setup.");
    draft = copy(draft);
    if (Object.keys(draft).some(key => !["model", "reasoning", "autopilot", "connections"].includes(key)))
      return failure("unsupported", "draft", "Setting unavailable.");
    if (!same(host.captureTarget(description.target), description.target))
      return failure("stale-target", "target", "Target changed.");
    const state = await readState(description.target);
    if (!sameRevisions(state.revisions, description.state.revisions))
      return failure("stale-state", "defaults", "Defaults changed.");
    const runtime = copy(await host.readRuntime(description.target));
    if (!runtime.installed) return failure("runtime-unavailable", "agent", "Preset unavailable.");
    if (!same(runtime, description.runtime))
      return failure("stale-runtime", "agent", "Runtime changed.");
    const connections = await prepareConnections(host, description.target, runtime, description.capabilities, draft.connections);
    if (!connections.ok) return freeze(connections);
    const models = draft.model !== null ? await readCatalog(description.target, runtime) : null;
    const argv = [...description.runtime.argv];
    if ((draft.model !== null && hasFlag(argv, ["--model"])) ||
        (draft.reasoning !== null && hasFlag(argv, ["--reasoning-effort"])) ||
        (draft.autopilot !== null && hasFlag(argv, ["--mode", "--autopilot", "--plan"])) ||
        ((draft.model !== null || draft.reasoning !== null || draft.autopilot !== null || connections.argv.length > 0) && (argv.includes("--") ||
          hasFlag(argv, ["--prompt", "-p", "--interactive", "-i", "--resume", "-r", "--continue",
            "--connect", "--acp", "--headless", "--stdio", "--decision"]))))
      return failure("preset-conflict", "agent", "Preset already sets this option.", "Use inherited settings.");
    if ((draft.model !== null && !runtime.flags.model) ||
        (draft.reasoning !== null && !runtime.flags.reasoning) ||
        (draft.reasoning !== null && runtime.reasoningValues && !runtime.reasoningValues.includes(draft.reasoning)) ||
        (draft.autopilot !== null && !runtime.flags.mode))
      return failure("unsupported", "agent", "Override unavailable.", "Use inherited settings.");
    if (draft.model !== null) {
      if (models.status !== "ready")
        return failure(models.status === "empty" ? "no-models" : "discovery-failed", "model", "Models unavailable.");
      const matches = models.models.filter(m => m.id === draft.model.id && m.provider === draft.model.provider);
      if (matches.length !== 1 || !matches[0].available)
        return failure("model-unavailable", "model", "Choose an available model.");
      if (models.models.filter(m => m.id === draft.model.id).length !== 1)
        return failure("ambiguous-model", "model", "Model identity is ambiguous.");
      if (draft.reasoning !== null && !matches[0].efforts?.includes(draft.reasoning))
        return failure("incompatible", "reasoning", "Choose a supported effort.");
      if (models.revision !== description.capabilities.models.revision)
        return failure("stale-capabilities", "model", "Models changed.");
      argv.push("--model", draft.model.id);
    } else if (draft.reasoning !== null) {
      return failure("model-required", "reasoning", "Choose a model first.");
    }
    if (draft.reasoning !== null) argv.push("--reasoning-effort", draft.reasoning);
    if (draft.autopilot !== null) {
      const mode = draft.autopilot ? "autopilot" : "interactive";
      if (runtime.source === "pstack-help") argv[argv.length - 1] += ` --mode ${mode}`;
      else argv.push("--mode", mode);
    }
    argv.push(...connections.argv);
    if (runtime.source === "copilot-help" &&
        (draft.model !== null || draft.reasoning !== null || draft.autopilot !== null || connections.argv.length > 0)) {
      if (!runtime.flags.noAutoUpdate || typeof runtime.executable !== "string" || !runtime.executable)
        return failure("unsupported", "agent", "Runtime pin unavailable.");
      argv[0] = runtime.executable;
      if (!hasFlag(argv, ["--no-auto-update"])) argv.push("--no-auto-update");
    }
    if (!same(host.captureTarget(description.target), description.target))
      return failure("stale-target", "target", "Target changed.");
    if (!sameRevisions((await readState(description.target)).revisions, state.revisions))
      return failure("stale-state", "defaults", "Defaults changed.");
    const snapshot = { version: 1, attemptId, order, target: description.target, intent: draft,
      runtime, capabilities: description.capabilities, revisions: description.state.revisions,
      rememberModel: rememberModel ?? description.state.rememberModel, connections: connections.intent,
      connectionProvenance: connections.provenance };
    return success({ argv, native: { space: description.target.workspace, folder: description.target.folder,
      ...(argv.length ? { argv } : {}) },
      snapshot });
  }
  return { describeLaunchProfile: guard(describeLaunchProfile), prepareProfileLaunch: guard(prepareProfileLaunch) };
}
