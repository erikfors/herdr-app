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
