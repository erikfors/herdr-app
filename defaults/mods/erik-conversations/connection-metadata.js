// Serialized into the existing target helper; only built-ins and metadata list commands.
export async function connectionMetadata(runtime, output, request) {
  const { createHash } = require("node:crypto");
  const id = (category, source, name) => category + ":" +
    createHash("sha256").update(JSON.stringify([source, name])).digest("hex");
  const nameSafe = value => typeof value === "string" && value.length > 0 && value.length <= 256 &&
    !/^[-\s]|[\x00-\x1f\x7f]|:\/\/|[\\/]/.test(value);
  async function category(kind, supported) {
    const source = kind === "mcp" ? "copilot-mcp-list" : "copilot-plugin-list";
    const base = { source, scope: kind === "mcp" ? "launch" : "inherited", revision: null, entries: [] };
    if (!supported) return { ...base, status: "unsupported" };
    try {
      const raw = JSON.parse(await output(runtime, ["--no-auto-update", kind === "mcp" ? "mcp" : "plugin", "list", "--json"]));
      if (kind === "mcp" && (!raw.mcpServers || typeof raw.mcpServers !== "object" || Array.isArray(raw.mcpServers)))
        throw Error("shape");
      if (kind !== "mcp" && !Array.isArray(raw)) throw Error("shape");
      const rows = kind === "mcp" ? Object.entries(raw.mcpServers) : raw.map(row => [row?.name, row]);
      if (rows.length > 512) throw Error("limit");
      let unknown = false;
      const entries = rows.flatMap(([name, row]) => {
        if (!nameSafe(name) || !row || typeof row !== "object") { unknown = true; return []; }
        const origin = kind === "mcp"
          ? ["user", "workspace", "plugin", "builtin"].includes(row.source) ? row.source : "unknown"
          : "plugin";
        const identitySource = kind === "mcp" ? origin
          : nameSafe(row.marketplace) ? row.marketplace : "unknown-marketplace";
        return [{ id: id(kind, identitySource, name), name, source: origin,
          enabled: typeof row.enabled === "boolean" ? row.enabled : null,
          restriction: "unknown", availability: origin === "unknown" ? "unknown" : "detected",
          connectivity: "unknown",
          control: kind === "mcp" && (request.mcpEnable || request.mcpDisable) ? "launch-only" : "unsupported",
          actions: { enable: kind === "mcp" && origin !== "unknown" && request.mcpEnable === true && row.enabled !== true,
            disable: kind === "mcp" && request.mcpDisable === true },
        }];
      });
      return { ...base, status: unknown ? "unknown" : entries.length ? "ready" : "empty", entries,
        revision: createHash("sha256").update(JSON.stringify(entries)).digest("hex") };
    } catch { return { ...base, status: "failed" }; }
  }
  return { mcp: await category("mcp", request.mcpList), plugins: await category("plugins", request.pluginList) };
}
