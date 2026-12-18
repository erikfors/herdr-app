import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, copyFileSync, cpSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const core = process.argv[2], app = process.argv[3];
assert.ok(core && app && existsSync(core) && existsSync(app), "Pass explicit existing core and app executables.");
const parent = realpathSync(dirname(repo));
for (let p = parent;; p = dirname(p)) {
  assert.equal(existsSync(join(p, ".git")), false, "Fixture homes must be outside all Git ancestors.");
  if (p === parse(p).root) break;
}
const name = `herdr-tree-29-fictional-${randomUUID()}`, home = join(parent, name);
assert.equal(existsSync(home), false);
process.chdir(parent);
mkdirSync(name);
process.chdir(home);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^HC_/i.test(key)) delete env[key];
Object.assign(env, {
  HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), XDG_CONFIG_HOME: join(home, "config"),
  HERDR_APP_HOME: join(home, "app"), HC_SESSION: `tree29-${randomUUID()}`,
  HERDR_APP_NO_SOUND: "1", HERDR_APP_NO_UPDATE: "1", HERDR_TELEMETRY: "0",
});
const invoke = (exe, args, timeout = 10000) => {
  const r = spawnSync(exe, args, { env, cwd: home, windowsHide: true, encoding: "utf8", timeout });
  if (r.error || r.status !== 0) console.error(JSON.stringify({ fixtureCommand: args[0], pid: r.pid, stdout: r.stdout, stderr: r.stderr }));
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const hc = args => JSON.parse(invoke(core, [...args, "--json"]));
const source = readFileSync(join(repo, "defaults", "mods", "erik-conversations", "tree-controls.js"), "utf8");
const names = [...source.matchAll(/^export (?:async )?(?:function|class|const) (\w+)/gm)].map(m => m[1]);
const { createTreeRuntime, controlChatTree } = new Function(source.replace(/^import .*;$/gm, "")
  .replace(/^export /gm, "") + `\nreturn {${names.join(",")}};`)();
const owned = new Set(), controlCalls = [];
const layoutProof = process.argv.includes("--layout-proof");
let rpc;
function connectRpc() {
  const child = spawn(core, ["connect", "--session", env.HC_SESSION], { env, cwd: home, windowsHide: true });
  const pending = new Map();
  let buffer = "", next = 0;
  child.stdout.on("data", data => {
    buffer += data;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      let response;
      try { response = JSON.parse(line); } catch { continue; }
      const entry = pending.get(response.id);
      if (!entry) continue;
      pending.delete(response.id); clearTimeout(entry.timer);
      if (response.error) entry.reject(new Error(JSON.stringify(response.error)));
      else entry.resolve(response.result);
    }
  });
  child.stderr.on("data", () => {});
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Isolated RPC ${method} timed out.`)); }, 3000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return { call, async close() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise(resolve => child.once("close", resolve));
    child.stdin.end(); child.kill(); await closed;
  } };
}
let started = false;
try {
  invoke(core, ["server", "start", "--json"]);
  started = true;
  assert.ok(hc(["server", "status"]).core.id);
  assert.deepEqual(hc(["ls", "--all"]).terminals, [], "Fresh isolated core must contain no existing terminals.");
  writeFileSync("fake-agent.cjs", `const report = state => process.stdout.write("\\x1b]7501;state=" +
state + ":app=fictional-tree29\\x1b\\\\");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", data => { if (data.includes(27) || data.includes(3)) report("idle"); });
report("working"); setInterval(() => {}, 1000);`);
  const agent = join(home, "fake-agent.cjs");
  const start = (name, parent, visible = false, tab) => {
    const args = ["run", "--bg", "--no-notify", "--name", name,
      ...(parent ? ["--parent", parent, "--outlive-parent"] : ["--no-parent"]),
      ...(visible ? ["--label", "herdr.space=fictional-other-space"] : []),
      ...(tab ? ["--keep", "--label", "herdr.space=fictional-space", "--label", `herdr.tab=${tab}`] : []),
      process.execPath, agent];
    const terminal = hc(args);
    assert.match(terminal.address, /^t[0-9a-z]+$/);
    owned.add(terminal.address);
    return terminal.address;
  };
  const root = start("fictional-tree-root", null, false, layoutProof ? "fictional-root" : undefined);
  const visible = start("fictional-tree-visible", root, true, layoutProof ? "fictional-mixed" : undefined);
  const hidden = start("fictional-tree-hidden", visible);
  const outliving = start("fictional-tree-outliving", hidden);
  const unrelated = start("fictional-tree-unrelated", null, false, layoutProof ? "fictional-mixed" : undefined);
  const independent = layoutProof ? start("fictional-tree-independent", null, false, "fictional-root") : null;
  let nativeLayout;
  if (layoutProof) {
    rpc = connectRpc();
    const hello = await rpc.call("hello", {});
    assert.ok(hello.methods.includes("doc.set"));
    const pane = (id, terminal) => ({ id, type: "block", content: { terminal } });
    nativeLayout = { spaces: [{ id: "fictional-space", name: "Fictional", folder: "", tabs: [
      { id: "fictional-root", name: "Root", root: { id: "root-row", type: "row", children: [
        pane("fictional-p1", root), pane("fictional-independent", independent),
      ] } },
      { id: "fictional-mixed", name: "Mixed", root: { id: "mixed-row", type: "row", children: [
        pane("fictional-p2", visible), pane("fictional-p3", unrelated),
        { id: "fictional-mod", type: "block", content: { mod: "fictional-readonly" } },
      ] } },
    ] }] };
    const document = await rpc.call("doc.get", { name: "herdr-app" });
    await rpc.call("doc.set", { name: "herdr-app", version: document.version, value: nativeLayout });
    assert.deepEqual((await rpc.call("doc.get", { name: "herdr-app" })).value, nativeLayout);
  }
  const paneRows = [
    { pane: "fictional-p1", tab: "fictional-root", terminal: root },
    { pane: "fictional-p2", tab: "fictional-mixed", terminal: visible },
    { pane: "fictional-p3", tab: "fictional-mixed", terminal: unrelated },
  ];
  if (independent) paneRows.push({ pane: "fictional-independent", tab: "fictional-root", terminal: independent });
  const runtime = createTreeRuntime({
    exec: async (_, args, options) => {
      if (["interrupt", "kill", "get"].includes(args[0])) {
        assert.ok(owned.has(args[1]), "Native proof may control only its own freshly created fake agents.");
        if (args[0] !== "get") controlCalls.push([args[0], args[1]]);
      }
      return { code: 0, stdout: invoke(core, args, options.timeout), stderr: "" };
    },
    terminals: () => [], panes: () => paneRows,
    spaces: () => [{ id: "fictional-space", machine: null, tabs: [{ id: "fictional-root" }, { id: "fictional-mixed" }] }],
    machines: () => [{ name: null, layout: "ready" }],
  });
  const target = { machine: null, space: "fictional-space", tab: "fictional-root", terminals: independent ? [root, independent] : [root] };
  for (const address of owned) {
    let row;
    for (let i = 0; i < 15; i++) {
      row = hc(["get", address]);
      if (row.status?.state === "working") break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(row.status?.state, "working", `Fake agent ${address} must report working before control.`);
  }
  const stopped = await controlChatTree("stop", target, { root }, runtime);
  assert.equal(stopped.complete, true, JSON.stringify(stopped));
  assert.deepEqual(controlCalls, [root, visible, hidden, outliving].map(a => ["interrupt", a]));
  assert.equal(hc(["get", unrelated]).status.state, "working");
  controlCalls.length = 0;
  const forced = await controlChatTree("force", target, { root, confirmed: true }, runtime);
  assert.equal(forced.complete, true, JSON.stringify(forced));
  for (const address of [root, visible, hidden, outliving]) assert.equal(hc(["get", address]).state, "finished");
  assert.equal(hc(["get", unrelated]).state, "live");
  let close;
  if (layoutProof) {
    const observer = process.argv[process.argv.indexOf("--layout-proof") + 1];
    assert.ok(observer && existsSync(observer), "Layout proof requires the freshly built native observer test executable.");
    const nodes = value => {
      const result = [];
      const walk = node => { if (!node) return; result.push(node); for (const child of node.children ?? []) walk(child); };
      for (const space of value?.spaces ?? []) for (const tab of space.tabs) walk(tab.root);
      return result;
    };
    const closedAppLayout = (await rpc.call("doc.get", { name: "herdr-app" })).value;
    assert.ok(nodes(closedAppLayout).some(n => n.content?.terminal === root), "Core keeps the document; app reconciles it on reopen.");
    hc(["kill", independent]);
    const closeRoot = start("fictional-tree-close-root", null, false, "fictional-root");
    const closeVisible = start("fictional-tree-close-visible", closeRoot, true, "fictional-mixed");
    const closeHidden = start("fictional-tree-close-hidden", closeVisible);
    const closeOutliving = start("fictional-tree-close-outliving", closeHidden);
    const closeIndependent = start("fictional-tree-close-other", null, false, "fictional-root");
    const closing = [closeRoot, closeVisible, closeHidden, closeOutliving, closeIndependent];
    for (const address of closing) {
      let row;
      for (let i = 0; i < 15; i++) {
        row = hc(["get", address]);
        if (row.status?.state === "working") break;
        await new Promise(r => setTimeout(r, 100));
      }
      assert.equal(row.status?.state, "working");
    }
    const pane = (id, terminal) => ({ id, type: "block", content: { terminal } });
    const current = await rpc.call("doc.get", { name: "herdr-app" });
    await rpc.call("doc.set", { name: "herdr-app", version: current.version, value: { spaces: [
      { id: "fictional-space", name: "Fictional", folder: "", tabs: [
        { id: "fictional-root", name: "Close roots", root: { id: "root-row", type: "row", children: [
          pane("fictional-p1", closeRoot), pane("fictional-independent", closeIndependent),
        ] } },
        { id: "fictional-mixed", name: "Mixed", root: { id: "mixed-row", type: "row", children: [
          pane("fictional-p2", closeVisible), pane("fictional-p3", unrelated),
          { id: "fictional-mod", type: "block", content: { mod: "fictional-readonly" } },
        ] } },
      ] },
    ] } });
    Object.assign(env, { HERDR_TREE_NATIVE_CORE: core, HERDR_TREE_UNRELATED: unrelated,
      HERDR_TEST_WINDOW: "native_tree_close_observer" });
    const original = runtime.snapshot;
    let observed = false;
    runtime.snapshot = async timeout => {
      const snapshot = await original(timeout);
      if (!observed && closing.every(address => snapshot.terminals.find(t => t.address === address)?.state === "finished")) {
        assert.match(invoke(observer, ["--exact", "window::tests::native_tree_close_observer", "--nocapture", "--test-threads=1"], 30000), /1 passed/);
        observed = true;
      }
      const value = (await rpc.call("doc.get", { name: "herdr-app" })).value;
      const panes = [], walk = (node, tab) => {
        if (node.content) panes.push({ pane: node.id, tab, terminal: node.content.terminal ?? null });
        for (const child of node.children ?? []) walk(child, tab);
      };
      for (const space of value.spaces) for (const tab of space.tabs) walk(tab.root, tab.id);
      return { ...snapshot, panes, spaces: value.spaces.map(s => ({ ...s, machine: null })) };
    };
    controlCalls.length = 0;
    close = await controlChatTree("close", { ...target, terminals: [closeRoot, closeIndependent] }, { confirmed: true }, runtime);
    assert.equal(close.complete, true, JSON.stringify(close));
    assert.equal(close.members.length, 5);
    assert.deepEqual(controlCalls, closing.map(address => ["kill", address]));
    for (const address of closing) assert.equal(hc(["get", address]).state, "finished");
    const cleaned = (await rpc.call("doc.get", { name: "herdr-app" })).value;
    assert.ok(!nodes(cleaned).some(n => n.content?.terminal === closeRoot || n.content?.terminal === closeVisible));
    assert.ok(nodes(cleaned).some(n => n.id === "fictional-p3" && n.content?.terminal === unrelated));
    assert.ok(nodes(cleaned).some(n => n.id === "fictional-mod" && n.content?.mod === "fictional-readonly"));
    assert.ok(!cleaned.spaces.some(s => s.tabs.some(t => t.id === "fictional-root")));
    assert.ok(cleaned.spaces.some(s => s.tabs.some(t => t.id === "fictional-mixed")));
    const currentDocument = await rpc.call("doc.get", { name: "herdr-app" });
    currentDocument.value.spaces[0].tabs.push({ id: "fictional-root", name: "Confirmed mod-only root",
      root: { id: "fictional-root-mod", type: "block", content: { mod: "fictional-readonly" } } });
    await rpc.call("doc.set", { name: "herdr-app", version: currentDocument.version, value: currentDocument.value });
    runtime.closeTab = async captured => {
      assert.equal(captured.tab, "fictional-root");
      env.HERDR_TEST_WINDOW = "native_tree_root_tab_close";
      assert.match(invoke(observer, ["--exact", "window::tests::native_tree_root_tab_close", "--nocapture", "--test-threads=1"], 30000), /1 passed/);
    };
    const modOnly = await controlChatTree("close", { ...target, terminals: [] }, { confirmed: true }, runtime);
    assert.equal(modOnly.complete, true, JSON.stringify(modOnly));
    assert.equal(modOnly.structuralComplete, true);
    console.log(JSON.stringify({ nativeAutomaticPaneCleanup: true, rootTabRemoved: true,
      mixedTerminalPreserved: true, mixedModPreserved: true, confirmedResidualRootClose: true, appWasClosed: true }));
  }
  if (!layoutProof) {
    close = await controlChatTree("close", target, { confirmed: true }, runtime);
    assert.equal(close.complete, false, "Fictional static panes are not proof of native structural cleanup.");
  }
  assert.ok(controlCalls.every(([, address]) => address !== unrelated));
  mkdirSync("native-mod");
  copyFileSync(join(repo, "defaults", "mods", "erik-conversations", "tree-controls.js"), "native-mod\\tree-controls.js");
  copyFileSync(join(repo, "defaults", "mods", "erik-conversations", "tree-panel.js"), "native-mod\\tree-panel.js");
  writeFileSync("native-mod\\mod.json", '{"name":"Fictional tree proof"}');
  writeFileSync("native-mod\\main.js", `import {View,div} from "gpui-kit";
import {controlChatTree} from "./tree-controls.js";
import {ChatTreePanel} from "./tree-panel.js";
export default class extends View { render() { return div().child("Fictional tree boundary loaded"); } }`);
  invoke(app, ["check", join(home, "native-mod")], 30000);
  cpSync(join(repo, "defaults", "mods", "erik-conversations"), "conversations-mod", { recursive: true });
  invoke(app, ["check", join(home, "conversations-mod")], 30000);
  console.log(JSON.stringify({ stopped: stopped.members.length, forced: forced.members.length,
    closed: close.members.length, unrelatedPreserved: true, nativeModCheck: true, productionConversationsModCheck: true,
    structuralAppProof: layoutProof ? "verified" : "not requested" }));
} catch (error) {
  console.error(`Isolated tree proof failed: ${error.message}`);
  throw error;
} finally {
  if (started) for (const address of owned) {
    if (hc(["get", address]).state !== "finished") hc(["kill", address]);
  }
  await rpc?.close();
  if (started) invoke(core, ["server", "stop", "--json"]);
  process.chdir(parent);
  rmSync(name, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  process.chdir(repo);
}
