// Presentation only: docs/launch-profiles.md at producer fc6ab9f defines v1.
// The caller keeps its original description and service instance separately.
// This DTO is never passed to prepare, persisted, or used as launch authority.
const modelKey = model => model === null ? null : JSON.stringify([model.id, model.provider]);
const inherited = () => ({ id: null, label: "Inherit runtime", intent: null });

export function projectChatProfile(description, staged = {}) {
  const { target, runtime, capabilities, state, provenance } = description;
  const draft = staged.draft ?? description.draft;
  const models = capabilities.models.models;
  const options = [inherited(), ...models.map(model => ({
    id: modelKey(model),
    label: `${model.label}${model.provider === null ? "" : ` (${model.provider})`}`,
    intent: { id: model.id, provider: model.provider },
  }))];
  const selected = models.find(model => modelKey(model) === modelKey(draft.model));
  const reasoning = [inherited(), ...(selected?.efforts ?? []).map(effort => ({ id: effort, label: effort }))];
  return {
    context: { machine: target.machine, workspace: target.workspace, sourceTab: target.sourceTab, preset: target.preset },
    agent: { value: target.preset, label: target.preset === "shell" ? "Terminal" : target.preset, editable: false },
    project: { value: target.workspace, label: target.workspace, editable: false },
    model: { state: capabilities.models.status, value: modelKey(draft.model),
      label: options.find(option => option.id === modelKey(draft.model))?.label ?? draft.model?.id,
      options, provenance: provenance.model },
    reasoning: { state: "ready", value: draft.reasoning, label: draft.reasoning ?? "Inherit runtime",
      options: reasoning, provenance: provenance.reasoning },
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
