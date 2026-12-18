// Presentation only: docs/launch-profiles.md at producer a2d33bd defines v1.
// The caller keeps its original description and service instance separately.
// This DTO is never passed to prepare, persisted, or used as launch authority.
const modelKey = model => model === null ? null : JSON.stringify([model.id, model.provider]);
const inherited = () => ({ id: null, label: "Inherit runtime", intent: null, disabled: false });

function connectionView(kind, capability, intent) {
  const label = kind === "mcp" ? "MCP" : "Plugin";
  const known = ["ready", "empty"].includes(capability.status) && Array.isArray(capability.entries);
  if (known) {
    const items = capability.entries.map(row => {
      const value = intent?.[kind]?.enabled.includes(row.id) ? "enabled" :
        intent?.[kind]?.disabled.includes(row.id) ? "disabled" : null;
      const selected = value === "enabled" ? true : value === "disabled" ||
        kind === "mcp" && row.source === "builtin" && intent?.builtins === "disabled" ? false : row.enabled;
      const restricted = ["blocked", "required"].includes(row.restriction);
      return {
        id: row.id, name: row.name, source: row.source, restriction: row.restriction,
        connectivity: row.connectivity, configured: row.enabled, selected, value,
        editable: kind === "mcp" && row.control === "launch-only" && !restricted &&
          (row.actions?.enable === true || row.actions?.disable === true),
        status: value === null ? `Inherited · configured ${selected === null ? "unknown" : selected ? "on" : "off"}` :
          `${value === "enabled" ? "Enable" : "Disable"} requested · policy ${row.restriction === "unknown" ? "unverified" : row.restriction}`,
        message: restricted ? `Policy ${row.restriction}; session changes locked.` :
          kind === "plugins" ? "Plugin session controls unsupported." : null,
      };
    });
    const unverified = items.some(item => item.value !== null && item.restriction === "unknown");
    return { state: "ready", source: capability.source, scope: capability.scope, items,
      counts: {
        detected: capability.counts?.detected ?? null,
        configuredEnabled: capability.counts?.configuredEnabled ?? null,
        configuredDisabled: capability.counts?.configuredDisabled ?? null,
        unknown: capability.counts?.unknown ?? null, healthy: null,
      },
      message: kind === "plugins" ? "Plugin session controls unsupported; health unknown." :
        unverified ? "MCP requests: policy unverified; health unknown." :
          "MCP configured state and requested intent; health unknown.",
    };
  }
  const state = ["ready", "empty"].includes(capability.status) ? "unknown" : capability.status;
  const message = state === "unsupported" ? `${label} customization unsupported.` :
    state === "failed" ? `${label} discovery failed.` :
    state === "stale" ? `${label} discovery stale. Refresh setup.` :
    `${label} details unavailable.`;
  return { state, source: capability.source, scope: capability.scope, message };
}

export function projectChatProfile(description, staged = {}) {
  const { target, runtime, capabilities, state, provenance } = description;
  const draft = staged.draft ?? description.draft;
  const models = capabilities.models.models;
  const counts = new Map();
  for (const model of models) counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
  const options = [inherited(), ...models.map(model => {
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
  })];
  const selected = models.find(model => modelKey(model) === modelKey(draft.model));
  const selectedOption = options.find(option => option.id === modelKey(draft.model));
  const modelMessages = [];
  if (capabilities.models.status !== "ready")
    modelMessages.push(`Model discovery ${capabilities.models.status}. Inherit runtime or retry discovery.`);
  if (draft.model !== null && (!selectedOption || selectedOption.disabled))
    modelMessages.push("Selected model is unavailable. Choose a model or inherit runtime.");
  else if (options.some(option => option.disabled))
    modelMessages.push("Some model choices are unavailable or restricted.");
  const reasoning = [inherited(), ...(selected?.efforts ?? []).map(effort => {
    const disabled = !runtime.flags.reasoning || selectedOption.disabled ||
      Boolean(runtime.reasoningValues && !runtime.reasoningValues.includes(effort));
    return { id: effort, label: effort, disabled,
      message: disabled ? "Unsupported by the selected model or installed runtime." : null };
  })];
  const reasoningState = !runtime.flags.reasoning ? "unsupported" :
    draft.model !== null && !selected ? "unavailable" :
    selected?.efforts === null ? "unknown" : "ready";
  const reasoningMessage = draft.reasoning !== null && !reasoning.some(option => option.id === draft.reasoning && !option.disabled)
    ? "Selected reasoning is unavailable. Choose a supported level or inherit runtime." :
    reasoningState === "unknown" ? "Supported reasoning levels are unknown." :
    reasoningState === "unsupported" ? "Explicit reasoning is unsupported." :
    reasoningState === "unavailable" ? "Choose an available model for reasoning." :
    selected?.efforts.length === 0 ? "No explicit reasoning levels supported." : null;
  return {
    context: { machine: target.machine, workspace: target.workspace, sourceTab: target.sourceTab, preset: target.preset },
    agent: { value: target.preset, label: target.preset === "shell" ? "Terminal" : target.preset, editable: false },
    project: { value: target.workspace, label: target.workspace, editable: false },
    model: { state: capabilities.models.status, value: modelKey(draft.model),
      label: options.find(option => option.id === modelKey(draft.model))?.label ?? draft.model?.id,
      options, provenance: provenance.model,
      message: modelMessages.join(" ") || null },
    reasoning: { state: reasoningState, value: draft.reasoning, label: draft.reasoning ?? "Inherit runtime",
      options: reasoning, provenance: provenance.reasoning, message: reasoningMessage },
    autopilot: { supported: capabilities.autopilot.status === "ready" && runtime.installed,
      value: draft.autopilot, provenance: provenance.autopilot,
      message: capabilities.autopilot.status !== "ready" ? `Autopilot ${capabilities.autopilot.status}.` : null },
    rememberModel: staged.rememberModel ?? state.rememberModel,
    connections: {
      mcp: connectionView("mcp", capabilities.mcp, draft.connections),
      plugins: connectionView("plugins", capabilities.plugins, draft.connections),
    },
    defaults: { state: "unavailable", message: "Project defaults integration pending." },
    warnings: [...description.issues.map(issue => `${issue.field}: ${issue.message}`),
      ...(["malformed", "newer"].includes(state.status) ? ["Saved profile data is read-only."] : [])],
  };
}
