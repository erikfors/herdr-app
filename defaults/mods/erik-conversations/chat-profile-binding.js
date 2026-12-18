import { projectChatProfile } from "./chat-profile-view.js";

const owns = (value, key) => Object.hasOwn(value, key);
const lastAllocated = new Map();
let nextAttempt = 0;
const failure = (code, field, message, remedy = null) => ({ ok: false, code, field, message, remedy });
const asError = result => Object.assign(new Error(
  `${result.field ? `${result.field}: ` : ""}${result.message}${result.remedy ? ` ${result.remedy}` : ""}`),
{ code: result.code, field: result.field, remedy: result.remedy, result });

function stagedDraft(entry, edits) {
  const draft = { ...entry.description.draft };
  if (owns(edits, "agent") && (edits.agent ?? "copilot") !== entry.description.target.preset)
    throw asError(failure("stale-target", "agent", "Refresh the selected agent before continuing."));
  if (owns(edits, "model")) {
    if (!entry.modelIntents.has(edits.model))
      throw asError(failure("invalid-request", "model", "Choose a supplied model or inherit runtime."));
    draft.model = entry.modelIntents.get(edits.model);
  }
  for (const field of ["reasoning", "autopilot", "connections"])
    if (owns(edits, field)) draft[field] = edits[field];
  return draft;
}

function allocate(description) {
  const { machine, workspace, preset } = description.target;
  const key = JSON.stringify([machine, workspace, preset]);
  const floor = Math.max(description.state.nextOrder, lastAllocated.get(key) ?? 0);
  if (!Number.isSafeInteger(floor) || floor < 0 || floor >= Number.MAX_SAFE_INTEGER)
    throw asError(failure("invalid-request", "order", "Launch order is unavailable."));
  const order = floor + 1;
  lastAllocated.set(key, order);
  return { order, attemptId: `chat-${Date.now().toString(36)}-${++nextAttempt}-${Math.random().toString(36).slice(2)}` };
}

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
  const sessions = new WeakMap(), revisions = new WeakMap();
  function current(captured, owner) {
    const entry = sessions.get(owner);
    if (!entry || entry.captured !== captured || owner.closed)
      throw asError(failure("unavailable", "target", "Refresh an open setup before continuing."));
    return entry;
  }
  return {
    protocol: "launch-profile-v1",
    async describe(captured, edits = {}, owner = captured) {
      if (owner.closed) throw asError(failure("unavailable", "target", "Setup expired."));
      const revision = (revisions.get(owner) ?? 0) + 1, previous = sessions.get(owner);
      revisions.set(owner, revision);
      sessions.delete(owner);
      const request = { machine: captured.context.machine, workspace: captured.context.workspaceId,
        sourceTab: captured.source };
      if (captured.focus?.space === request.workspace && captured.focus?.tab === captured.source &&
          typeof captured.focus.pane === "string") request.sourcePane = captured.focus.pane;
      if (owns(edits, "agent")) request.preset = edits.agent ?? "copilot";
      const result = await service.describeLaunchProfile(request);
      if (owner.closed || revisions.get(owner) !== revision)
        throw asError(failure("unavailable", "target", "Setup refresh was superseded or expired."));
      if (!result.ok) throw asError(result);
      const description = result.value;
      if (description.target.machine !== request.machine || description.target.workspace !== request.workspace ||
          description.target.sourceTab !== captured.source)
        throw asError(failure("stale-target", "target", "Source context changed. Reopen setup."));
      const base = projectChatProfile(description);
      const modelIntents = new Map(previous?.captured === captured &&
        previous.description.target.preset === description.target.preset
        ? previous.modelIntents : []);
      for (const option of base.model.options)
        modelIntents.set(option.id, option.intent === null ? null : { ...option.intent });
      const entry = { captured, description, modelIntents };
      const view = projectChatProfile(description, { draft: stagedDraft(entry, edits),
        ...(owns(edits, "rememberModel") ? { rememberModel: edits.rememberModel } : {}) });
      const fields = writableFields(description);
      view.defaults = { state: fields.length ? "ready" : "unavailable", fields,
        message: fields.length ? null : "Project defaults are read-only or unsupported." };
      sessions.set(owner, entry);
      return view;
    },
    async prepareLaunch(captured, edits = {}, owner = captured) {
      try {
        const entry = current(captured, owner);
        const draft = stagedDraft(entry, edits);
        const identity = allocate(entry.description);
        return service.prepareProfileLaunch({ description: entry.description, draft, ...identity,
          ...(owns(edits, "rememberModel") ? { rememberModel: edits.rememberModel } : {}) });
      } catch (error) {
        return error.result ?? failure("invalid-request", "draft", "Setup could not be prepared.");
      }
    },
    async saveProjectDefaults(captured, edits, groups, owner = captured) {
      try {
        const entry = current(captured, owner), allowed = writableFields(entry.description);
        if (!Array.isArray(groups) || !groups.length)
          return failure("invalid-request", "fields", "Select a supported defaults group.");
        const unsupported = groups.find(group => !allowed.includes(group));
        if (unsupported) return failure("unsupported", unsupported, "This defaults group is unavailable.");
        const selected = Object.fromEntries(Object.entries(edits).filter(([field]) =>
          field === "agent" || groups.includes(field) || field === "reasoning" && groups.includes("model")));
        const draft = stagedDraft(entry, selected), fields = {};
        for (const group of groups) {
          if (group === "agent") fields.agent = entry.description.target.preset;
          else fields[group] = draft[group];
          if (group === "model") fields.reasoning = draft.reasoning;
        }
        return service.saveLaunchDefaults({ description: entry.description, scope: "workspace", fields,
          expectedRevisions: entry.description.state.revisions });
      } catch (error) {
        return error.result ?? failure("invalid-request", "fields", "Project defaults could not be saved.");
      }
    },
    async setRememberLastSetup(captured, rememberModel, owner = captured) {
      try {
        const { description } = current(captured, owner);
        return service.setRememberLastSetup({ description, rememberModel,
          expectedRevisions: description.state.revisions });
      } catch (error) {
        return error.result ?? failure("invalid-request", "rememberModel", "Model preference could not be saved.");
      }
    },
    recordSuccessfulProfileLaunch: request => service.recordSuccessfulProfileLaunch(request),
  };
}
