// Presentation only: docs/launch-profiles.md at producer a2d33bd defines v1.
// The caller keeps its original description and service instance separately.
// This DTO is never passed to prepare, persisted, or used as launch authority.
const modelKey = model => model === null ? null : JSON.stringify([model.id, model.provider]);
// Copilot's "auto" routes to whatever the account picks, which is not a choice.
export const isAuto = model => typeof model?.id === "string" && model.id.toLowerCase() === "auto";
export const effortLabel = effort => typeof effort === "string" && effort
  ? effort[0].toUpperCase() + effort.slice(1) : effort;

// Models a chat can start with right now, in catalog order.
export function usableModels(description) {
  const { runtime, capabilities } = description;
  if (!runtime.installed || !runtime.flags.model || capabilities.models.status !== "ready") return [];
  const models = capabilities.models.models;
  return models.filter(model => !isAuto(model) && model.available === true &&
    models.filter(other => other.id === model.id).length === 1);
}

// The effort to start with on this model: the preferred one when it fits,
// otherwise medium, otherwise the model's first. Unknown efforts keep the preference.
export function fitReasoning(description, model, preferred) {
  const { runtime, capabilities } = description;
  if (model === null || !runtime.flags.reasoning) return preferred ?? null;
  const entry = capabilities.models.models.find(other => modelKey(other) === modelKey(model));
  if (!entry || !Array.isArray(entry.efforts)) return preferred ?? null;
  const efforts = entry.efforts.filter(effort => !runtime.reasoningValues || runtime.reasoningValues.includes(effort));
  return efforts.includes(preferred) ? preferred : efforts.includes("medium") ? "medium" : efforts[0] ?? null;
}

function connectionIntent(intent, kind, id, value) {
  const next = {
    mcp: { enabled: [...(intent?.mcp.enabled ?? [])], disabled: [...(intent?.mcp.disabled ?? [])] },
    builtins: intent?.builtins ?? null,
    plugins: { enabled: [...(intent?.plugins.enabled ?? [])], disabled: [...(intent?.plugins.disabled ?? [])] },
  };
  if (kind === "builtins") next.builtins = value;
  else {
    for (const mode of ["enabled", "disabled"]) next[kind][mode] = next[kind][mode].filter(other => other !== id);
    if (value !== null) next[kind][value].push(id);
  }
  return next;
}

function connectionView(kind, capability, intent, runtime, conflict) {
  const label = kind === "mcp" ? "MCP" : "Plugin";
  const known = ["ready", "empty"].includes(capability.status) && Array.isArray(capability.entries);
  const state = known ? "ready" : ["ready", "empty"].includes(capability.status) ? "unknown" : capability.status;
  const discoveryMessage = state === "unsupported" ? `${label} customization unsupported.` :
    state === "failed" ? `${label} discovery failed.` :
    state === "stale" ? `${label} discovery stale. Refresh setup.` : `${label} details unavailable.`;
  // Built-in MCPs come with the agent and have no per-chat switch worth offering.
  const entries = (capability.entries ?? []).filter(row => !(kind === "mcp" && row.source === "builtin"));
  const missing = [...new Set([...(intent?.[kind]?.enabled ?? []), ...(intent?.[kind]?.disabled ?? [])])]
    .filter(id => !(capability.entries ?? []).some(row => row.id === id));
  // Placeholders retain unusable requests, never discovered catalog entries.
  const rows = [...entries, ...missing.map(id => ({
    id, name: `${label} request ${id} (unavailable)`, source: "unknown", enabled: null,
    restriction: "unknown", availability: "unavailable", connectivity: "unknown", control: "unsupported",
  }))];
  const counts = {
    detected: known ? capability.counts?.detected ?? null : null,
    configuredEnabled: known ? capability.counts?.configuredEnabled ?? null : null,
    configuredDisabled: known ? capability.counts?.configuredDisabled ?? null : null,
    unknown: known ? capability.counts?.unknown ?? null : null, healthy: null,
  };
  if (Array.isArray(capability.entries) || missing.length) {
    const items = rows.map((row, index) => {
      const value = intent?.[kind]?.enabled.includes(row.id) ? "enabled" :
        intent?.[kind]?.disabled.includes(row.id) ? "disabled" : null;
      const selected = value === "enabled" ? true : value === "disabled" ||
        kind === "mcp" && row.source === "builtin" && intent?.builtins === "disabled" ? false : row.enabled;
      const restricted = ["blocked", "required"].includes(row.restriction);
      const ambiguous = rows.some((other, otherIndex) => otherIndex !== index &&
        (other.id === row.id || other.name.toLowerCase() === row.name.toLowerCase()));
      const locked = !runtime.installed ? "Preset unavailable." : conflict ??
        (restricted ? `Policy ${row.restriction}; session changes locked.` :
          !known ? discoveryMessage :
          row.control !== "launch-only" || row.availability !== "detected" ? "Session controls unsupported." :
          ambiguous ? "Ambiguous connection identity." : null);
      // On and Off; picking the configured state again clears the request.
      const options = kind === "mcp" ? [
        ...[["enabled", "enable"], ["disabled", "disable"]].map(([value, action]) => {
          const configured = value === "enabled" ? row.enabled === true : row.enabled === false;
          const message = locked ?? (row.actions?.[action] !== true && !configured ? "Session action unavailable." :
            value === "enabled" && row.source === "builtin" && intent?.builtins === "disabled"
              ? "Conflicts with the per-chat builtin disable request." : null);
          return { id: value, label: value === "enabled" ? "On" : "Off",
            intent: connectionIntent(intent, kind, row.id, configured ? null : value),
            disabled: message !== null, message: message ??
              (row.restriction === "unknown" ? "policy unverified; health unknown" : "not a health check") };
        }),
      ] : undefined;
      return {
        id: row.id, name: row.name, source: row.source, restriction: row.restriction, availability: row.availability,
        connectivity: row.connectivity, configured: row.enabled, selected, value,
        options, editable: options?.some(option => !option.disabled) ?? false,
        status: value === null ? kind === "mcp" && row.source === "builtin" && intent?.builtins === "disabled"
          ? "Disabled by per-chat builtin request"
          : `Inherited · configured ${row.enabled === null ? "unknown" : row.enabled ? "on" : "off"}` :
          `${value === "enabled" ? "Enable" : "Disable"} requested · policy ${row.restriction === "unknown" ? "unverified" : row.restriction}`,
        message: row.availability === "unavailable" ? "Selected request unavailable. Reset connections to clear." :
          restricted ? `Policy ${row.restriction}; session changes locked.` :
          kind === "plugins" ? "Plugin session controls unsupported." : null,
      };
    });
    const unverified = items.some(item => item.value !== null && item.restriction === "unknown");
    return { state, source: capability.source, scope: capability.scope, items,
      inheritSupported: kind === "mcp",
      counts,
      message: (!known ? discoveryMessage : kind === "plugins" ? "Plugin session controls unsupported; health unknown." :
        unverified ? "MCP requests: policy unverified; health unknown." :
          "MCP configured state and requested intent; health unknown.") +
        (missing.length ? " Selected requests unavailable; reset connections to clear." : ""),
    };
  }
  return { state, source: capability.source, scope: capability.scope, message: discoveryMessage,
    counts, inheritSupported: kind === "mcp" };
}

export function projectChatProfile(description, staged = {}) {
  const { target, runtime, capabilities, state, provenance } = description;
  const draft = staged.draft ?? description.draft;
  const connectionConflict = description.issues.find(issue => issue.field === "connections" && issue.code === "preset-conflict")?.message;
  const models = capabilities.models.models;
  const counts = new Map();
  for (const model of models) counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
  const options = models.filter(model => !isAuto(model)).map(model => {
    const message = !runtime.installed ? "Preset unavailable." :
      capabilities.models.status !== "ready" ? `Models ${capabilities.models.status}.` :
      !runtime.flags.model ? "Model customization unsupported." :
      model.available !== true ? model.restriction || "Availability unknown." :
      counts.get(model.id) > 1 ? "Ambiguous model ID." : null;
    return {
      id: modelKey(model),
      label: `${model.label}${model.provider === null ? "" : ` (${model.provider})`}`,
      intent: { id: model.id, provider: model.provider },
      disabled: message !== null, message,
    };
  });
  const selected = isAuto(draft.model) ? undefined : models.find(model => modelKey(model) === modelKey(draft.model));
  const selectedOption = options.find(option => option.id === modelKey(draft.model));
  const modelMessages = [];
  if (capabilities.models.status !== "ready")
    modelMessages.push(`Model discovery ${capabilities.models.status}. Retry to choose a model.`);
  if (draft.model !== null && (!selectedOption || selectedOption.disabled))
    modelMessages.push("Selected model is unavailable. Choose another model.");
  else if (options.some(option => option.disabled))
    modelMessages.push("Some model choices are unavailable or restricted.");
  const reasoning = (selected?.efforts ?? []).map(effort => {
    const disabled = !runtime.flags.reasoning || selectedOption?.disabled !== false ||
      Boolean(runtime.reasoningValues && !runtime.reasoningValues.includes(effort));
    return { id: effort, label: effortLabel(effort), disabled,
      message: disabled ? "Unsupported by the selected model or installed runtime." : null };
  });
  const reasoningState = !runtime.flags.reasoning ? "unsupported" :
    draft.model !== null && !selected ? "unavailable" :
    selected?.efforts === null ? "unknown" : "ready";
  const reasoningMessage = draft.reasoning !== null && !reasoning.some(option => option.id === draft.reasoning && !option.disabled)
    ? "Selected reasoning is unavailable. Choose a supported level." :
    reasoningState === "unknown" ? "Supported reasoning levels are unknown." :
    reasoningState === "unsupported" ? "Explicit reasoning is unsupported." :
    reasoningState === "unavailable" ? "Choose an available model for reasoning." :
    selected?.efforts.length === 0 ? "No explicit reasoning levels supported." : null;
  return {
    context: { machine: target.machine, workspace: target.workspace, sourceTab: target.sourceTab, preset: target.preset },
    agent: { value: target.preset, label: target.preset === "shell" ? "Terminal" : target.preset, editable: false },
    project: { value: target.workspace, label: target.workspace, editable: false },
    model: { state: capabilities.models.status, value: modelKey(draft.model),
      label: options.find(option => option.id === modelKey(draft.model))?.label ?? draft.model?.id ?? "Choose a model",
      options, provenance: provenance.model,
      message: modelMessages.join(" ") || null },
    reasoning: { state: reasoningState, value: draft.reasoning,
      label: draft.reasoning === null ? (reasoning.length ? "Choose a level" : "None") : effortLabel(draft.reasoning),
      options: reasoning, provenance: provenance.reasoning, message: reasoningMessage },
    autopilot: { supported: capabilities.autopilot.status === "ready" && runtime.installed,
      value: draft.autopilot, provenance: provenance.autopilot,
      message: capabilities.autopilot.status !== "ready" ? `Autopilot ${capabilities.autopilot.status}.` : null },
    rememberModel: staged.rememberModel ?? state.rememberModel,
    connections: {
      mcp: connectionView("mcp", capabilities.mcp, draft.connections, runtime, connectionConflict),
      plugins: connectionView("plugins", capabilities.plugins, draft.connections, runtime, connectionConflict),
    },
    defaults: { state: "unavailable", message: "Project defaults integration pending." },
    warnings: [...description.issues.map(issue => `${issue.field}: ${issue.message}`),
      ...(["malformed", "newer"].includes(state.status) ? ["Saved profile data is read-only."] : [])],
  };
}
