// Presentation only: docs/launch-profiles.md at producer fc6ab9f defines v1.
// The caller keeps its original description and service instance separately.
// This DTO is never passed to prepare, persisted, or used as launch authority.
const modelKey = model => model === null ? null : JSON.stringify([model.id, model.provider]);
const inherited = () => ({ id: null, label: "Inherit runtime", intent: null, disabled: false });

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
      message: options.some(option => option.disabled) ? "Some model choices are unavailable or restricted." : null },
    reasoning: { state: reasoningState, value: draft.reasoning, label: draft.reasoning ?? "Inherit runtime",
      options: reasoning, provenance: provenance.reasoning, message: reasoningMessage },
    autopilot: { supported: capabilities.autopilot.status === "ready" && runtime.installed,
      value: draft.autopilot, provenance: provenance.autopilot },
    rememberModel: staged.rememberModel ?? state.rememberModel,
    connections: {
      mcp: { state: capabilities.mcp.status },
      plugins: { state: capabilities.plugins.status },
    },
    warnings: description.issues.map(issue => `${issue.field}: ${issue.message}`),
  };
}
