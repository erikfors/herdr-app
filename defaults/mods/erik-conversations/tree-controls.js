import { exec, terminals, panes, spaces, machines, run } from "herdr";

export function createTreeRuntime(host = { exec, terminals, panes, spaces, machines, run }) {
  let normalize = address => address;
  const json = async (args, timeout) => {
    const response = await host.exec("hc", args, { timeout: Math.max(1, Math.min(timeout, 3000)) });
    if (response.code !== 0) throw new Error(response.stderr || `Core ${args[0]} failed.`);
    return JSON.parse(response.stdout);
  };
  return {
    now: host.now ?? Date.now,
    pause: host.pause,
    closeTab: typeof host.run === "function" ? target => host.run("tab.close", { id: target.tab, confirmed: true }) : undefined,
    async snapshot(timeout = 3000) {
      const [status, mapping, list] = await Promise.all([
        json(["server", "status", "--json"], timeout), json(["machine", "ls", "--json"], timeout),
        json(["ls", "--all", "--json"], timeout),
      ]);
      if (!status.core?.id || !Array.isArray(mapping.machines) || !Array.isArray(list.terminals)) {
        throw new Error("Unsupported core discovery response.");
      }
      const gaps = [], local = [status.core.id, status.core.name];
      normalize = address => {
        if (typeof address !== "string" || !address.includes("/")) return address;
        const [prefix, ...parts] = address.split("/");
        if (parts.length !== 1) return address;
        if (local.includes(prefix)) return parts[0];
        const aliases = mapping.machines.filter(m => m.name === prefix || m.id === prefix);
        const matches = aliases.length ? aliases : mapping.machines.filter(m => m.host === prefix);
        if (matches.length === 1) return `${matches[0].name}/${parts[0]}`;
        gaps.push(`Unresolved parent machine: ${prefix}.`);
        return address;
      };
      const live = new Map(host.terminals().map(t => [t.address, t]));
      const rows = list.terminals.map(t => {
        const address = normalize(t.address);
        const normalized = live.get(address);
        return { ...t, address, parent: normalize(normalized ? normalized.parent : t.parent) };
      });
      const identities = { $local: status.core.id };
      for (const m of mapping.machines) {
        identities[m.name] = m.id;
        if (!["connected", "online"].includes(m.state)) gaps.push(`Machine ${m.name} unavailable; ancestry coverage unknown.`);
      }
      if (list.hidden_finished !== 0) gaps.push("Core omitted retained ancestors.");
      for (const row of rows) {
        if (row.parent && !rows.some(t => t.address === row.parent)) gaps.push(`Missing retained ancestor: ${row.parent}.`);
      }
      return { terminals: rows, identities, gaps: [...new Set(gaps)],
        panes: host.panes(), spaces: host.spaces(), machines: host.machines() };
    },
    async command(operation, address, timeout = 3000) {
      if (!["get", "interrupt", "kill"].includes(operation) || !/^(?:[^/]+\/)?t[0-9a-z]+$/.test(address)) {
        throw new Error("Explicit core terminal address required.");
      }
      const args = [operation, address, "--json"];
      if (operation === "interrupt") args.push("--timeout", String(Math.max(1, Math.min(timeout, 3000)) / 1000));
      const response = await json(args, timeout);
      if (operation === "interrupt") {
        if (!["stopped", "exited", "still_working", "unknown"].includes(response.outcome)) {
          throw new Error("Unsupported core interrupt result.");
        }
        return response;
      }
      if (normalize(response.address) !== address) throw new Error("Core returned another terminal.");
      return { ...response, address, parent: normalize(response.parent) };
    },
  };
}

export async function controlChatTree(action, target, options = {}, runtime = createTreeRuntime()) {
  const result = { action, target, cancelled: false, complete: false, observedComplete: false,
    members: [], survivors: [], unknown: [], failures: [], gaps: [] };
  if (action !== "stop" && !options.confirmed) return { ...result, cancelled: true };
  const now = runtime.now ?? Date.now;
  const deadline = now() + Math.max(1, Math.min(options.budgetMs ?? 20000, 20000));
  const remaining = () => Math.max(0, deadline - now());
  const expired = () => {
    if (remaining()) return false;
    if (!result.gaps.includes("Tree control deadline reached.")) result.gaps.push("Tree control deadline reached.");
    return true;
  };
  let snapshot;
  try { snapshot = await runtime.snapshot(remaining()); } catch (error) {
    result.gaps.push(String(error));
    return result;
  }
  if (expired()) return result;
  result.gaps.push(...(snapshot.gaps ?? []));
  const duplicate = () => {
    const seen = new Set();
    for (const t of snapshot.terminals) {
      if (seen.has(t.address)) {
        if (!result.gaps.includes("Duplicate core address; ancestry is ambiguous.")) {
          result.gaps.push("Duplicate core address; ancestry is ambiguous.");
        }
        return true;
      }
      seen.add(t.address);
    }
    return false;
  };
  if (duplicate()) return result;
  const space = snapshot.spaces.find(s => s.id === target.space && (s.machine ?? null) === target.machine);
  const owned = snapshot.panes.filter(p => p.tab === target.tab && p.terminal).map(p => p.terminal);
  const roots = new Set(action === "close" ? target.terminals : options.root ? [options.root] : []);
  if (!["stop", "force", "close"].includes(action) || action !== "close" && (!options.root || !target.terminals.includes(options.root))
    || [...roots].some(a => !snapshot.terminals.some(t => t.address === a) || !owned.includes(a)
      || target.created?.[a] != null && target.created[a] !== snapshot.terminals.find(t => t.address === a)?.created_ms)
    || !space?.tabs.some(t => t.id === target.tab)
    || owned.some(a => !target.terminals.includes(a))
    || snapshot.machines.find(m => m.name === target.machine)?.layout !== "ready") {
    result.gaps.push("Captured chat/root is stale, ambiguous or disconnected.");
    return result;
  }
  const ledger = new Map();
  const identities = { ...snapshot.identities };
  let rootControlled = false;
  const safe = address => {
    const name = address.includes("/") ? address.split("/")[0] : null;
    const key = name ?? "$local";
    const currentSpace = snapshot.spaces.find(s => s.id === target.space && (s.machine ?? null) === target.machine);
    const currentTab = currentSpace?.tabs.some(t => t.id === target.tab);
    const currentPanes = snapshot.panes.filter(p => p.tab === target.tab && p.terminal);
    const membership = currentPanes.every(p => target.terminals.includes(p.terminal)
      || action === "close" && provenDescendant(p.terminal));
    if (action === "close" && !membership && !result.gaps.includes("Captured chat membership changed: uncaptured independent root.")) {
      result.gaps.push("Captured chat membership changed: uncaptured independent root.");
    }
    const captured = currentTab && membership
      && (action === "close" || rootControlled || currentPanes.some(p => p.terminal === options.root));
    if (!captured && !(rootControlled && !currentTab && currentPanes.length === 0)) {
      if (!result.gaps.includes("Captured chat ownership changed.")) result.gaps.push("Captured chat ownership changed.");
      return false;
    }
    return snapshot.machines.find(m => m.name === name)?.layout === "ready"
      && Boolean(identities[key]) && identities[key] === snapshot.identities[key]
      && (!target.identities || target.identities[key] === identities[key]);
  };
  const add = address => {
    if (ledger.has(address)) return;
    if (ledger.size >= 256) {
      if (!result.gaps.includes("Tree exceeds 256 observed members.")) result.gaps.push("Tree exceeds 256 observed members.");
      return;
    }
    const row = snapshot.terminals.find(t => t.address === address);
    if (!row) return;
    ledger.set(address, { ...row, outcome: "unknown" });
    for (const child of snapshot.terminals) if (child.parent === address) add(child.address);
  };
  for (const root of roots) add(root);
  const sameCreation = (member, current) => {
    const captured = target.created?.[member.address] ?? member.created_ms;
    if (current && (current.address !== member.address || captured != null && current.created_ms !== captured)) {
      member.identityChanged = true;
      member.error = "Captured terminal creation identity changed.";
      const gap = `${member.address}: ${member.error}`;
      if (!result.gaps.includes(gap)) result.gaps.push(gap);
    }
    return !member.identityChanged;
  };
  const provenDescendant = address => {
    const seen = new Set();
    while (!seen.has(address)) {
      seen.add(address);
      const current = snapshot.terminals.find(t => t.address === address);
      const captured = ledger.get(address);
      if (captured) return sameCreation(captured, current);
      if (!current?.parent) return false;
      address = current.parent;
    }
    return false;
  };
  const attempted = new Set();
  for (let wave = 0; wave < 4; wave++) {
    if (expired()) break;
    for (const member of [...ledger.values()]) {
      if (expired()) break;
      if (attempted.has(member.address)) continue;
      try {
        snapshot = await runtime.snapshot(remaining());
        if (expired()) break;
        if (duplicate()) break;
        if (!safe(member.address)) {
          member.error = "Machine disconnected or identity changed.";
          attempted.add(member.address);
          continue;
        }
        let current = snapshot.terminals.find(t => t.address === member.address);
        if (!current) current = await runtime.command("get", member.address, remaining());
        if (expired()) break;
        if (!sameCreation(member, current)) { attempted.add(member.address); continue; }
        if (roots.has(member.address) && current?.state === "finished") rootControlled = true;
        if (current?.state === "live" || current?.state === "running") {
          const response = await runtime.command(action === "stop" ? "interrupt" : "kill", member.address, remaining());
          member.operation = action === "stop" ? "interrupt" : "kill";
          member.evidence = response;
          if (roots.has(member.address)) rootControlled = true;
        }
      } catch (error) {
        member.error = String(error);
        result.failures.push({ address: member.address, error: member.error });
      }
      attempted.add(member.address);
    }
    if (expired()) break;
    if (duplicate()) break;
    try { snapshot = await runtime.snapshot(remaining()); } catch (error) {
      result.gaps.push(String(error));
      break;
    }
    if (expired()) break;
    result.gaps.push(...(snapshot.gaps ?? []).filter(g => !result.gaps.includes(g)));
    const size = ledger.size;
    for (const row of snapshot.terminals) if (ledger.has(row.parent) && provenDescendant(row.address)) add(row.address);
    for (const member of ledger.values()) {
      if (expired()) { member.outcome = "unknown"; continue; }
      let current;
      try {
        if (safe(member.address)) {
          current = snapshot.terminals.find(t => t.address === member.address);
          if (!current) current = await runtime.command("get", member.address, remaining());
        }
      } catch (error) { member.error = String(error); }
      if (expired()) { member.outcome = "unknown"; continue; }
      member.observed = current ?? null;
      if (!sameCreation(member, current)) { member.outcome = "unknown"; continue; }
      const status = typeof current?.status === "string" ? current.status : current?.status?.state;
      const uncertain = ["spawn_pending", "holder_lost", "stopped_by_restart", "server_stop"].includes(current?.reason);
      member.outcome = uncertain || !attempted.has(member.address) && current?.state !== "finished" ? "unknown"
        : current?.state === "finished" ? "stopped"
        : action === "stop" && current?.state === "live" && ["idle", "done", "blocked", "error"].includes(status)
          ? "stopped" : current?.state === "live" ? "survivor" : "unknown";
    }
    if (ledger.size === size) break;
  }
  result.members = [...ledger.values()];
  result.unknown = result.members.filter(m => m.outcome === "unknown").map(m => m.address);
  result.survivors = result.members.filter(m => m.outcome === "survivor").map(m => m.address);
  result.observedComplete = (result.members.length > 0 || action === "close") && result.unknown.length === 0 && result.survivors.length === 0;
  result.observedAt = now();
  result.complete = result.observedComplete && result.gaps.length === 0 && result.failures.length === 0;
  const inScope = new Set(ledger.keys());
  const knownBeforeStructure = new Set(snapshot.terminals.map(t => t.address));
  if (action === "close" && result.complete) {
    let queued = false;
    for (let poll = 0; poll < 20 && !expired(); poll++) {
      const key = target.machine ?? "$local";
      if (snapshot.machines.find(m => m.name === target.machine)?.layout !== "ready"
        || snapshot.identities[key] !== identities[key]) {
        result.gaps.push("Machine identity/connection changed during cleanup.");
        break;
      }
      if (duplicate()) break;
      const replaced = [...ledger.values()].filter(member =>
        !sameCreation(member, snapshot.terminals.find(t => t.address === member.address)));
      if (replaced.length) {
        for (const member of replaced) member.outcome = "unknown";
        result.unknown = result.members.filter(m => m.outcome === "unknown").map(m => m.address);
        result.observedComplete = false;
        break;
      }
      const before = ledger.size;
      for (const row of snapshot.terminals) if (ledger.has(row.parent) && !ledger.has(row.address)
        && provenDescendant(row.address)) add(row.address);
      if (ledger.size !== before) {
        result.members = [...ledger.values()];
        result.unknown = result.members.filter(m => m.outcome === "unknown").map(m => m.address);
        for (const member of result.members) inScope.add(member.address);
        result.observedComplete = false;
        result.gaps.push("New descendants appeared during structural reconciliation; tree is incomplete.");
        break;
      }
      const unattributed = snapshot.terminals.filter(t => !knownBeforeStructure.has(t.address) && !ledger.has(t.address));
      if (unattributed.length) {
        result.unknown.push(...unattributed.map(t => t.address));
        result.observedComplete = false;
        result.gaps.push("New terminal membership cannot be proved during structural reconciliation; no extra tree was controlled.");
        break;
      }
      const hasTab = snapshot.spaces.some(s => s.id === target.space && (s.machine ?? null) === target.machine
        && s.tabs.some(t => t.id === target.tab));
      const left = snapshot.panes.filter(p => inScope.has(p.terminal));
      if (!hasTab && !left.length) break;
      const rootPanes = snapshot.panes.filter(p => p.tab === target.tab);
      if (rootPanes.some(p => p.terminal && !inScope.has(p.terminal))) {
        result.gaps.push("New root appeared during structural reconciliation; root tab left open.");
        result.unknown = [...new Set([...result.unknown,
          ...rootPanes.filter(p => p.terminal && !inScope.has(p.terminal)).map(p => p.terminal)])];
        result.observedComplete = false;
        break;
      }
      if (hasTab && !rootPanes.some(p => p.terminal) && !queued) {
        if (!runtime.closeTab) { result.gaps.push("Runtime cannot close the remaining confirmed root tab."); break; }
        try { await runtime.closeTab(target); queued = true; } catch (error) {
          result.failures.push({ address: target.tab, error: String(error) });
          break;
        }
      }
      await runtime.pause?.(Math.min(200, remaining()));
      if (expired()) break;
      try { snapshot = await runtime.snapshot(remaining()); } catch (error) {
        result.gaps.push(String(error)); break;
      }
      result.gaps.push(...(snapshot.gaps ?? []).filter(g => !result.gaps.includes(g)));
    }
  }
  const remainingPanes = snapshot.panes.filter(p => inScope.has(p.terminal) || action === "close" && p.tab === target.tab);
  result.remainingPanes = remainingPanes.map(p => p.pane ?? p.id ?? p.terminal ?? "unknown");
  result.remainingTabs = [...new Set(remainingPanes.map(p => p.tab))];
  if (action === "close") {
    expired();
    result.structuralComplete = result.remainingPanes.length === 0
      && !snapshot.spaces.some(s => s.id === target.space && s.tabs.some(t => t.id === target.tab));
    result.complete = result.observedComplete && result.structuralComplete && result.gaps.length === 0 && result.failures.length === 0;
    if (!result.structuralComplete) result.gaps.push("Native automatic cleanup has not removed every scoped pane and the root tab.");
    if (snapshot.spaces.some(s => s.id === target.space && s.tabs.some(t => t.id === target.tab))
      && !result.remainingTabs.includes(target.tab)) result.remainingTabs.push(target.tab);
  }
  result.observedAt = now();
  return result;
}
