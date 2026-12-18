import { copilotMetadataScript } from "./copilot-metadata.js";

const text = value => typeof value === "string" && value.length > 0 && value.length < 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);
const unavailable = (status, source, models = []) => ({ status, source, scope: "target-account", revision: null, models });

export function createLaunchProfileHost(host) {
  async function metadata(target, command, operation) {
    const result = await host.exec("node", ["-e", copilotMetadataScript, JSON.stringify({ command, operation })],
      { on: target.machine, cwd: target.folder || undefined, timeout: 20000 });
    if (result.code !== 0 || result.stdout.length > 4 * 1024 * 1024) throw Error("metadata unavailable");
    return JSON.parse(result.stdout);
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
      const focused = host.panes().find(p => p.tab === sourceTab && p.focused);
      return { machine: space.machine ?? null, workspace: space.id, sourceTab,
        preset: request.preset ?? "copilot", folder: folder.folder ?? focused?.cwd ?? space.folder };
    },
    async readRuntime(target) {
      if (target.preset === "shell")
        return { identity: "shell", revision: "shell", installed: true, argv: [], flags: {}, source: "native-terminal" };
      const matches = (await host.knownAgents({ on: target.machine })).filter(p => p.key === target.preset);
      if (matches.length !== 1 || !matches[0].installed)
        return { identity: null, revision: null, installed: false, argv: [], flags: {}, source: "knownAgents" };
      const argv = matches[0].run;
      if (!Array.isArray(argv) || !argv.length || !argv.every(text)) throw Error("invalid preset");
      const base = { identity: JSON.stringify(argv), revision: null, installed: true, argv, flags: {}, source: "knownAgents" };
      // Wrappers/subcommands are still launchable, but their Copilot compatibility is unproven.
      if (target.preset !== "copilot" || !/^copilot(?:\.exe)?$/i.test(argv[0].split(/[\\/]/).at(-1)) ||
          (argv.length > 1 && !argv[1].startsWith("-")))
        return base;
      try {
        const discovered = await metadata(target, argv[0], "inspect");
        if (!text(discovered.identity) || !text(discovered.revision)) return base;
        return { ...base, identity: discovered.identity, revision: discovered.revision,
          flags: { model: discovered.flags?.model === true, reasoning: discovered.flags?.reasoning === true,
            mode: discovered.flags?.mode === true, noAutoUpdate: discovered.flags?.noAutoUpdate === true },
          ...(Array.isArray(discovered.reasoningValues) && discovered.reasoningValues.every(text)
            ? { reasoningValues: discovered.reasoningValues } : {}), source: "copilot-help" };
      } catch { return base; }
    },
    async readCatalog(target, runtime) {
      if (runtime.source !== "copilot-help") return unavailable("unsupported", "knownAgents");
      const result = await metadata(target, runtime.argv[0], "catalog");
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
