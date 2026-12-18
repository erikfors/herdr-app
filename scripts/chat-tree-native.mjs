import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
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
  const start = (name, parent, visible = false) => {
    const args = ["run", "--bg", "--no-notify", "--name", name,
      ...(parent ? ["--parent", parent, "--outlive-parent"] : ["--no-parent"]),
      ...(visible ? ["--label", "herdr.space=fictional-other-space"] : []),
      process.execPath, agent];
    const terminal = hc(args);
    assert.match(terminal.address, /^t[0-9a-z]+$/);
    owned.add(terminal.address);
    return terminal.address;
  };
  const root = start("fictional-tree-root");
  const visible = start("fictional-tree-visible", root, true);
  const hidden = start("fictional-tree-hidden", visible);
  const outliving = start("fictional-tree-outliving", hidden);
  const unrelated = start("fictional-tree-unrelated");
  const paneRows = [
    { pane: "fictional-p1", tab: "fictional-root", terminal: root },
    { pane: "fictional-p2", tab: "fictional-mixed", terminal: visible },
    { pane: "fictional-p3", tab: "fictional-mixed", terminal: unrelated },
  ];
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
  const target = { machine: null, space: "fictional-space", tab: "fictional-root", terminals: [root] };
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
  const close = await controlChatTree("close", target, { confirmed: true }, runtime);
  assert.equal(close.complete, false);
  assert.match(close.gaps.join(" "), /atomic.*membership/);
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
  console.log(JSON.stringify({ stopped: stopped.members.length, forced: forced.members.length,
    unrelatedPreserved: true, nativeModCheck: true, closeBlocked: true, structuralAppProof: "pending" }));
} finally {
  if (started) invoke(core, ["server", "stop", "--json"]);
  process.chdir(parent);
  rmSync(name, { recursive: true, force: true });
  process.chdir(repo);
}
