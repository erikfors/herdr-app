export const unavailableConnections = (status = "unsupported") => Object.fromEntries(
  ["mcp", "plugins"].map(category => [category, { status, source: null, scope: "inherited", revision: null, entries: [] }]));

export async function describeConnections(host, target, runtime) {
  let result;
  try { result = host.readConnections ? await host.readConnections(target, runtime) : unavailableConnections(); }
  catch { result = unavailableConnections("failed"); }
  return Object.fromEntries(["mcp", "plugins"].map(category => {
    const value = result[category] ?? unavailableConnections("failed")[category];
    const entries = value.entries ?? [];
    return [category, { ...value, entries, counts: {
      detected: ["ready", "empty"].includes(value.status) ? entries.length : null,
      configuredEnabled: ["ready", "empty"].includes(value.status) ? entries.filter(e => e.enabled === true).length : null,
      configuredDisabled: ["ready", "empty"].includes(value.status) ? entries.filter(e => e.enabled === false).length : null,
      unknown: ["ready", "empty"].includes(value.status) ? entries.filter(e => e.enabled === null).length : null,
      healthy: null,
    } }];
  }));
}

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const safeConnectionName = value => typeof value === "string" && value.length > 0 &&
  value.length <= 256 && !/^[-\s]|[\x00-\x1f\x7f]|:\/\/|[\\/\r\n]/.test(value);
const pair = value => exact(value, ["enabled", "disabled"]) &&
  [value.enabled, value.disabled].every(ids => Array.isArray(ids) && ids.length <= 512 &&
    ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 256) && new Set(ids).size === ids.length) &&
  !value.enabled.some(id => value.disabled.includes(id));

export async function prepareConnections(host, target, runtime, capabilities, intent) {
  const fail = (code, message, remedy = "Refresh connections or use runtime inheritance.") =>
    ({ ok: false, code, field: "connections", message, remedy });
  if (intent == null) return { ok: true, argv: [], intent: null, provenance: {} };
  if (!exact(intent, ["mcp", "builtins", "plugins"]) || !pair(intent.mcp) || !pair(intent.plugins) ||
      ![null, "disabled"].includes(intent.builtins))
    return fail("invalid-request", "Invalid connection intent.");
  if (intent.plugins.enabled.length || intent.plugins.disabled.length)
    return fail("unsupported", "Plugins have no proven isolated launch switch.");
  const anyMcp = intent.mcp.enabled.length || intent.mcp.disabled.length || intent.builtins !== null;
  if (!anyMcp) return { ok: true, argv: [], intent, provenance: {} };
  if (runtime.argv.slice(1).some(arg => ["--enable-mcp-server", "--disable-mcp-server", "--disable-builtin-mcps",
    "--additional-mcp-config", "--plugin-dir", "--config-dir"].some(flag => arg === flag || arg.startsWith(flag + "="))))
    return fail("preset-conflict", "Preset already configures connections.", "Use inherited connections or edit the preset elsewhere.");
  const current = await describeConnections(host, target, runtime);
  if (!["ready", "empty"].includes(current.mcp.status))
    return fail("discovery-failed", "Connection discovery is unavailable.");
  if (current.mcp.revision !== capabilities.mcp.revision)
    return fail("stale-capabilities", "Connections changed.");
  const argv = [];
  const provenance = [];
  for (const [mode, ids] of Object.entries(intent.mcp)) {
    if (ids.length && !runtime.flags[mode === "enabled" ? "mcpEnable" : "mcpDisable"])
      return fail("unsupported", "This runtime has no proven session switch.");
    for (const id of ids) {
      const matches = current.mcp.entries.filter(row => row.id === id);
      if (matches.length !== 1) return fail("connection-unavailable", "Choose a detected connection.");
      const row = matches[0];
      if (!safeConnectionName(row.name)) return fail("unsupported", "Connection name cannot be safely selected.");
      if (current.mcp.entries.filter(other => other.name.toLowerCase() === row.name.toLowerCase()).length !== 1)
        return fail("ambiguous-connection", "Connection name is ambiguous.");
      if (row.availability !== "detected" || row.control !== "launch-only")
        return fail("unsupported", "This connection is not launch-controllable.");
      if (row.restriction === "blocked" || row.restriction === "required")
        return fail("managed-policy", "Managed policy restricts this connection.", "Use runtime inheritance; ask your administrator.");
      if (!["allowed", "unknown"].includes(row.restriction))
        return fail("policy-unverified", "Connection policy metadata is invalid.");
      if (mode === "enabled" && intent.builtins === "disabled" && row.source === "builtin")
        return fail("incompatible", "Built-in enable conflicts with disabling built-ins.");
      argv.push(mode === "enabled" ? "--enable-mcp-server" : "--disable-mcp-server", row.name);
      provenance.push([id, row.restriction === "unknown" ? "requested-policy-unverified" : "requested-policy-allowed"]);
    }
  }
  if (intent.builtins === "disabled") {
    if (!runtime.flags.builtinDisable) return fail("unsupported", "Built-in session control is unavailable.");
    if (current.mcp.entries.some(row => row.source === "builtin" && row.restriction === "required"))
      return fail("managed-policy", "Managed policy requires a built-in connection.");
    argv.push("--disable-builtin-mcps");
  }
  return { ok: true, argv, intent, provenance: Object.fromEntries(provenance) };
}
