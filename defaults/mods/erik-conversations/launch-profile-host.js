import { copilotMetadataScript } from "./copilot-metadata.js";
import { safeConnectionName, unavailableConnections } from "./launch-connections.js";
import { hasConnectionPreset, hasPresetFlag, pstackLoader } from "./profile-helpers.js";

const text = value => typeof value === "string" && value.length > 0 && value.length < 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);
const unavailable = (status, source, models = []) => ({ status, source, scope: "target-account", revision: null, models });

export function createLaunchProfileHost(host) {
  const runtimeCache = new Map();
  const now = host.now ?? Date.now;
  async function output(target, file, args) {
    const result = await host.exec(file, args,
      { on: target.machine, cwd: target.folder || undefined, timeout: 20000 });
    if (result.code !== 0 || result.stdout.length > 4 * 1024 * 1024) throw Error("metadata unavailable");
    return result.stdout;
  }
  async function metadata(target, command, operation, expected = {}) {
    const request = JSON.stringify({ command, operation, ...expected });
    return JSON.parse(await output(target, "node", ["-e", copilotMetadataScript, request]));
  }
  return {
    readState: host.readState,
    captureTarget(request) {
      const matches = host.spaces().filter(space => space.id === request.workspace &&
        (space.machine ?? null) === (request.machine ?? null));
      if (matches.length !== 1 || !host.machines().some(m => m.name === (request.machine ?? null) && m.layout === "ready"))
        throw Error("target unavailable");
      const space = matches[0];
      const sourceTab = request.sourceTab ?? space.tabs.find(tab => tab.active)?.id ?? null;
      if (sourceTab && !space.tabs.some(tab => tab.id === sourceTab)) throw Error("tab unavailable");
      const folder = host.workspaceLaunchFolder(space, sourceTab);
      const panes = host.panes().filter(p => p.tab === sourceTab);
      // focused is global; recapture must follow the original pane, not today's focus.
      const sources = request.sourcePane != null ? panes.filter(p => p.pane === request.sourcePane) :
        request.sourcePane === null ? [] : panes.filter(p => p.focused);
      if (request.sourcePane === undefined && sources.length === 0 && panes.length === 1)
        sources.push(panes[0]);
      if (sources.length > 1 || (request.sourcePane != null && sources.length !== 1) ||
          (sources.length === 0 && panes.length > 0 && folder.folder == null))
        throw Error("source pane unavailable or ambiguous");
      const source = sources[0];
      return { machine: space.machine ?? null, workspace: space.id, sourceTab, sourcePane: source?.pane ?? null,
        preset: request.preset ?? "copilot", folder: folder.folder ?? source?.cwd ?? space.folder };
    },
    async readRuntime(target) {
      if (target.preset === "shell")
        return { identity: "shell", revision: "shell", installed: true, argv: [], flags: {}, source: "native-terminal" };
      const matches = (await host.knownAgents({ on: target.machine })).filter(p => p.key === target.preset);
      if (matches.length !== 1 || !matches[0].installed)
        return { identity: null, revision: null, installed: false, argv: [], flags: {}, source: "knownAgents" };
      if (!Array.isArray(matches[0].run) || !matches[0].run.length || !matches[0].run.every(text))
        throw Error("invalid preset");
      const argv = [...matches[0].run];
      const base = { identity: JSON.stringify(argv), revision: null, installed: true, argv, flags: {}, source: "knownAgents" };
      try {
        if (target.preset === "pstack" && target.machine === null) {
          const paths = pstackLoader(argv);
          if (!paths) return base;
          const help = await output(target, paths.node, [paths.loader, "--no-auto-update", "--help"]);
          const mode = help.split(/\r?\n(?=[ \t]*-)/).find(section => /^[ \t]*--mode(?:\s|$)/.test(section));
          const values = /\[possible values:\s*([^\]]+)\]/.exec(mode)?.[1].split(",").map(value => value.trim()) ?? [];
          if (!values.includes("interactive") || !values.includes("autopilot")) return base;
          return { ...base, flags: { mode: true }, source: "pstack-help" };
        }
        // Wrappers/subcommands are still launchable, but their Copilot compatibility is unproven.
        if (target.preset !== "copilot" || !/^copilot(?:\.exe)?$/i.test(argv[0].split(/[\\/]/).at(-1)) ||
            (argv.length > 1 && !argv[1].startsWith("-")))
          return base;
        const key = JSON.stringify([target.machine, target.workspace, target.sourceTab, target.folder, target.preset, argv]);
        const cached = runtimeCache.get(key), time = now();
        if (cached && time >= cached.at && time - cached.at < 15000) {
          const current = await metadata(target, argv[0], "fingerprint");
          if (current.identity === cached.runtime.identity && current.executable === cached.runtime.executable)
            return cached.runtime;
        }
        const discovered = await metadata(target, argv[0], "inspect");
        if (!text(discovered.identity) || !text(discovered.revision) || !text(discovered.executable)) return base;
        const runtime = { ...base, identity: discovered.identity, executable: discovered.executable, revision: discovered.revision,
          flags: { model: discovered.flags?.model === true, reasoning: discovered.flags?.reasoning === true,
            mode: discovered.flags?.mode === true, noAutoUpdate: discovered.flags?.noAutoUpdate === true,
            ...Object.fromEntries(["mcpEnable", "mcpDisable", "builtinDisable", "mcpList", "pluginList"]
              .map(flag => [flag, discovered.flags?.[flag] === true])) },
          ...(Array.isArray(discovered.reasoningValues) && discovered.reasoningValues.every(text)
            ? { reasoningValues: discovered.reasoningValues } : {}), source: "copilot-help" };
        if (runtimeCache.size >= 64 && !runtimeCache.has(key)) runtimeCache.delete(runtimeCache.keys().next().value);
        runtimeCache.set(key, { at: time, runtime });
        return runtime;
      } catch { return base; }
    },
    async readConnections(target, runtime) {
      if (runtime.source !== "copilot-help" || (!runtime.flags.mcpList && !runtime.flags.pluginList))
        return unavailableConnections();
      if (hasConnectionPreset(runtime.argv))
        return unavailableConnections();
      try {
        const result = await metadata(target, runtime.argv[0], "connections",
          { expectedIdentity: runtime.identity, expectedRevision: runtime.revision,
            mcpList: runtime.flags.mcpList, pluginList: runtime.flags.pluginList,
            mcpEnable: runtime.flags.mcpEnable, mcpDisable: runtime.flags.mcpDisable });
        if (result.identity !== runtime.identity || result.revision !== runtime.revision)
          return unavailableConnections("stale");
        return Object.fromEntries(["mcp", "plugins"].map(category => {
          try {
            const value = result.connections?.[category];
            if (!value || !["ready", "empty", "unknown", "failed", "unsupported"].includes(value.status) ||
                !Array.isArray(value.entries) || value.entries.length > 512) throw Error("invalid metadata");
            const entries = value.entries.map(row => {
              if (!text(row.id) || !/^[\w:.-]+$/.test(row.id) || !safeConnectionName(row.name) ||
                  !["user", "workspace", "plugin", "builtin", "unknown"].includes(row.source))
                throw Error("invalid identity");
              const restriction = ["allowed", "blocked", "required"].includes(row.restriction) ? row.restriction : "unknown";
              const selectable = row.source !== "unknown" && !["blocked", "required"].includes(restriction);
              return { id: row.id, name: row.name, source: row.source,
                enabled: [true, false].includes(row.enabled) ? row.enabled : null,
                restriction, availability: row.source === "unknown" ? "unknown" : "detected",
                connectivity: "unknown",
                control: category === "mcp" && (runtime.flags.mcpEnable || runtime.flags.mcpDisable) ? "launch-only" : "unsupported",
                actions: { enable: category === "mcp" && selectable && runtime.flags.mcpEnable === true && row.enabled !== true,
                  disable: category === "mcp" && selectable && runtime.flags.mcpDisable === true } };
            });
            return [category, { status: value.status, source: category === "mcp" ? "copilot-mcp-list" : "copilot-plugin-list",
              scope: category === "mcp" ? "launch" : "inherited", revision: text(value.revision) ? value.revision : null, entries }];
          } catch { return [category, unavailableConnections("failed")[category]]; }
        }));
      } catch { return unavailableConnections("failed"); }
    },
    async readCatalog(target, runtime) {
      if (runtime.source !== "copilot-help") return unavailable("unsupported", "knownAgents");
      if (hasPresetFlag(runtime.argv, ["--config-dir"])) return unavailable("unsupported", "preset-config");
      const result = await metadata(target, runtime.argv[0], "catalog",
        { expectedIdentity: runtime.identity, expectedRevision: runtime.revision });
      if (result.identity !== runtime.identity || result.revision !== runtime.revision)
        return unavailable("stale", "copilot-models.list");
      if (!Array.isArray(result.models)) throw Error("invalid catalog");
      const models = result.models.map(model => {
        if (!text(model.id) || model.id.startsWith("-") || !text(model.name) ||
            (model.provider != null && !text(model.provider))) throw Error("invalid model");
        const supplied = model.supportedReasoningEfforts;
        if (supplied != null && (!Array.isArray(supplied) || !supplied.every(text))) throw Error("invalid efforts");
        const policy = model.policy?.state ?? "unconfigured";
        return { id: model.id, provider: model.provider ?? null, label: model.name,
          efforts: supplied ?? (model.reasoning === true || model.capabilities?.supports?.reasoningEffort === true ? null : []),
          available: policy === "enabled" || policy === "unconfigured", restriction: policy };
      });
      return { status: models.length ? "ready" : "empty", source: "copilot-models.list",
        scope: "target-account", revision: JSON.stringify(models), models };
    },
  };
}
