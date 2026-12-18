import { projectChatProfile } from "./chat-profile-view.js";

const owns = (value, key) => Object.hasOwn(value, key);
const failure = (code, field, message, remedy = null) => ({ ok: false, code, field, message, remedy });
const asError = result => Object.assign(new Error(
  `${result.field ? `${result.field}: ` : ""}${result.message}${result.remedy ? ` ${result.remedy}` : ""}`),
{ code: result.code, field: result.field, remedy: result.remedy });

function writableFields(description) {
  const { runtime, capabilities, state } = description;
  if (!runtime.installed || ["malformed", "newer"].includes(state.status)) return [];
  return ["agent",
    ...(capabilities.autopilot.status === "ready" ? ["autopilot"] : []),
    ...(["ready", "empty"].includes(capabilities.mcp.status) &&
      (runtime.flags.mcpEnable || runtime.flags.mcpDisable || runtime.flags.builtinDisable) ? ["connections"] : []),
    ...(runtime.flags.model ? ["model"] : []),
  ];
}

export function createChatProfileBinding(service) {
  const sessions = new WeakMap();
  return {
    protocol: "launch-profile-v1",
    async describe(captured, edits = {}, owner = captured) {
      const request = { machine: captured.context.machine, workspace: captured.context.workspaceId,
        sourceTab: captured.source };
      if (captured.focus?.space === request.workspace && captured.focus?.tab === captured.source &&
          typeof captured.focus.pane === "string") request.sourcePane = captured.focus.pane;
      if (owns(edits, "agent")) request.preset = edits.agent ?? "copilot";
      const result = await service.describeLaunchProfile(request);
      if (!result.ok) throw asError(result);
      const description = result.value;
      if (description.target.machine !== request.machine || description.target.workspace !== request.workspace ||
          description.target.sourceTab !== captured.source)
        throw asError(failure("stale-target", "target", "Source context changed. Reopen setup."));
      const view = projectChatProfile(description);
      const fields = writableFields(description);
      view.defaults = { state: fields.length ? "ready" : "unavailable", fields,
        message: fields.length ? null : "Project defaults are read-only or unsupported." };
      sessions.set(owner, { captured, description, view });
      return view;
    },
  };
}
