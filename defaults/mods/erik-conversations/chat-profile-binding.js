import { projectChatProfile, usableModels, fitReasoning, isAuto } from "./chat-profile-view.js";
import { formatProfileError } from "./profile-helpers.js";

const owns = (value, key) => Object.hasOwn(value, key);
const clone = value => JSON.parse(JSON.stringify(value));
const lastAllocated = new Map();
let nextAttempt = 0;
const failure = (code, field, message, remedy = null) => ({ ok: false, code, field, message, remedy });
const asError = result => Object.assign(new Error(formatProfileError(result)),
{ code: result.code, field: result.field, remedy: result.remedy, result });

const sameModel = (a, b) => a?.id === b?.id && (a?.provider ?? null) === (b?.provider ?? null);

// The last model picked anywhere, when this agent can start with it now.
function lastModel(description, last) {
  if (!last?.model) return null;
  const pool = usableModels(description);
  const model = pool.find(m => sameModel(m, last.model)) ?? pool.find(m => m.id === last.model.id);
  return model ? { id: model.id, provider: model.provider } : null;
}

// Always a concrete model, so the agent never falls back to one the account substitutes.
function firstModel(description) {
  const model = usableModels(description)[0];
  return model ? { id: model.id, provider: model.provider } : null;
}

// Only switches a launch can honor: detected MCPs (built-ins too, by name) that
// differ from their configured state. Anything else would stop the chat starting.
function sanitizeConnections(description, intent) {
  if (intent == null) return null;
  const mcp = description.capabilities.mcp;
  if (!["ready", "empty"].includes(mcp.status) || !Array.isArray(mcp.entries)) return null;
  const keep = mode => (intent.mcp?.[mode] ?? []).filter(id => {
    const row = mcp.entries.find(other => other.id === id);
    return row && row.availability === "detected" && row.control === "launch-only" &&
      !["blocked", "required"].includes(row.restriction) && row.enabled !== (mode === "enabled");
  });
  const enabled = keep("enabled"), disabled = keep("disabled");
  return enabled.length || disabled.length
    ? { mcp: { enabled, disabled }, builtins: null, plugins: { enabled: [], disabled: [] } } : null;
}

// launch: only what a launch can honor; views and saved defaults keep the full intent.
function stagedDraft(entry, edits, { launch = false } = {}) {
  const description = entry.description;
  const draft = { ...description.draft };
  if (owns(edits, "agent") && (edits.agent ?? "copilot") !== description.target.preset)
    throw asError(failure("stale-target", "agent", "Refresh the selected agent before continuing."));
  if (owns(edits, "model")) {
    if (!entry.modelIntents.has(edits.model))
      throw asError(failure("invalid-request", "model", "Choose a supplied model."));
    draft.model = entry.modelIntents.get(edits.model);
  }
  for (const field of ["reasoning", "autopilot", "connections"])
    if (owns(edits, field)) draft[field] = edits[field];
  if (!owns(edits, "model")) {
    // The last pick beats a per-project memory, never a saved project default.
    const fallback = draft.model === null || isAuto(draft.model)
      ? lastModel(description, entry.last) ?? firstModel(description)
      : description.provenance?.model === "remembered" ? lastModel(description, entry.last) : null;
    if (fallback && !sameModel(draft.model, fallback)) {
      if (!owns(edits, "reasoning")) draft.reasoning = null;
      draft.model = fallback;
    }
  }
  if (draft.model !== null)
    draft.reasoning = fitReasoning(description, draft.model, draft.reasoning ?? entry.last?.reasoning ?? null);
  if (launch) {
    if (!description.runtime.flags.model) draft.model = null;
    if (draft.model === null || !description.runtime.flags.reasoning) draft.reasoning = null;
    if (!description.runtime.flags.mode) draft.autopilot = null;
    if (owns(draft, "connections") && description.capabilities.mcp)
      draft.connections = sanitizeConnections(description, draft.connections);
  }
  return draft;
}

function viewFor(entry, edits) {
  const view = projectChatProfile(entry.description, { draft: stagedDraft(entry, edits),
    ...(owns(edits, "rememberModel") ? { rememberModel: edits.rememberModel } : {}) });
  const fields = writableFields(entry.description);
  view.defaults = { state: fields.length ? "ready" : "unavailable", fields,
    message: fields.length ? null : "Project defaults are read-only or unsupported." };
  return view;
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

export async function describeLegacyChatProfile(adapter, context) {
  const result = await adapter.describeLaunchProfile(context, {});
  if (!result.ok) throw new Error(result.errors.map(e => e.message).join("\n"));
  const value = result.value;
  if (value?.schemaVersion !== 1 || typeof value.effective?.agentKey !== "string")
    throw new Error("Unsupported launch-profile description. Expected contract v0 / schema 1.");
  return { description: value, agentKey: value.effective.agentKey };
}

export class ChatProfileDraft {
  constructor(captured, binding) {
    this.captured = captured;
    this.binding = binding;
    this.ownerScoped = binding.protocol === "launch-profile-v1";
    this.edits = this.ownerScoped ? {} : { rememberModel: true };
    this.view = null;
    this.revision = 0;
  }
  async initialize(adapter) {
    const selection = await this.refresh();
    return !this.ownerScoped && adapter
      ? describeLegacyChatProfile(adapter, this.captured.context) : selection;
  }
  async refresh(savedDraft) {
    const revision = ++this.revision;
    this.loading = true;
    this.error = null;
    try {
      const view = await this.binding.describe(this.captured, clone(this.edits), this, savedDraft);
      if (revision !== this.revision || this.closed) return {};
      this.view = view;
      if (this.ownerScoped && !owns(this.edits, "rememberModel"))
        this.edits.rememberModel = view.rememberModel;
      return this.ownerScoped
        ? { agentKey: view.agent.value, rememberModel: this.edits.rememberModel } : {};
    } catch (error) {
      if (revision === this.revision && !this.closed) {
        this.view = null;
        this.error = String(error.message ?? error);
      }
      return {};
    } finally { if (revision === this.revision) this.loading = false; }
  }
  // A copy that shares this setup's description, so it is ready at once.
  fork() {
    const draft = new this.constructor(this.captured, this.binding);
    draft.edits = clone(this.edits);
    draft.view = clone(this.view);
    draft.adopted = this.ownerScoped && Boolean(this.view) && this.binding.adopt?.(this, draft) === true;
    if (this.ownerScoped && !draft.adopted) draft.loading = true;
    return draft;
  }
  refreshOwner() {
    return this.ownerScoped ? this.refresh() : Promise.resolve({});
  }
  async apply(draft) {
    this.captured = draft.captured;
    this.edits = clone(draft.edits);
    this.view = clone(draft.view);
    if (this.ownerScoped && draft.stale) return this.refresh(draft);
    if (this.ownerScoped && this.view && this.binding.adopt?.(draft, this)) {
      ++this.revision;
      this.loading = false;
      this.error = null;
      return { rememberModel: this.edits.rememberModel, agentKey: this.view.agent.value };
    }
    return { rememberModel: this.edits.rememberModel, ...await this.refreshOwner() };
  }
  close() { this.closed = true; ++this.revision; }
}

// lastPick: optional { read(preset), write(preset, { model, reasoning }) } that
// remembers the model and reasoning last started with, across projects.
export function createChatProfileBinding(service, { lastPick = null } = {}) {
  const sessions = new WeakMap(), revisions = new WeakMap();
  function current(captured, owner) {
    const entry = sessions.get(owner);
    if (!entry || entry.captured !== captured || owner.closed)
      throw asError(failure("unavailable", "target", "Refresh an open setup before continuing."));
    return entry;
  }
  return {
    protocol: "launch-profile-v1",
    async describe(captured, edits = {}, owner = captured, savedDraft) {
      if (owner.closed) throw asError(failure("unavailable", "target", "Setup expired."));
      const revision = (revisions.get(owner) ?? 0) + 1, previous = sessions.get(owner);
      revisions.set(owner, revision);
      sessions.delete(owner);
      const request = { machine: captured.context.machine, workspace: captured.context.workspaceId,
        sourceTab: captured.source };
      if (captured.focus?.space === request.workspace && captured.focus?.tab === captured.source &&
          typeof captured.focus.pane === "string") request.sourcePane = captured.focus.pane;
      if (owns(edits, "agent")) request.preset = edits.agent ?? "copilot";
      if (savedDraft) request.afterSave = sessions.get(savedDraft)?.description;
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
      let last = null;
      try { last = lastPick?.read(description.target.preset) ?? null; } catch { last = null; }
      const entry = { captured, description, modelIntents, last };
      const view = viewFor(entry, edits);
      sessions.set(owner, entry);
      return view;
    },
    // A new view of the same description after a model, reasoning or
    // connection pick: no agent queries, so it is instant.
    reproject(captured, edits = {}, owner = captured) {
      return viewFor(current(captured, owner), edits);
    },
    // Lets a copy of a setup (Advanced settings) use the setup's description
    // instead of reading the agent again.
    adopt(from, to) {
      const entry = sessions.get(from);
      if (!entry || to.closed || entry.captured !== to.captured) return false;
      sessions.set(to, entry);
      return true;
    },
    async prepareLaunch(captured, edits = {}, owner = captured) {
      try {
        const entry = current(captured, owner);
        const draft = stagedDraft(entry, edits, { launch: true });
        const identity = allocate(entry.description);
        const result = await service.prepareProfileLaunch({ description: entry.description, draft, ...identity,
          ...(owns(edits, "rememberModel") ? { rememberModel: edits.rememberModel } : {}) });
        if (result?.ok && draft.model !== null) {
          try { lastPick?.write(entry.description.target.preset, { model: draft.model, reasoning: draft.reasoning }); }
          catch {}
        }
        return result;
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
