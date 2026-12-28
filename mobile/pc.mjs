import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { createMobile } from "./server.mjs";
import { pair } from "./devices.mjs";
import { History, azureStore } from "./history.mjs";
import { appDirectory, spaces } from "./desktop.mjs";
import { pcBuild, pcStatus } from "./status.mjs";

function folderId(folder) {
  return createHash("sha256").update(win32.normalize(folder).toLowerCase()).digest("hex").slice(0, 24);
}

export function workspacesFrom(terminals) {
  const spaces = new Map();
  const names = new Set();
  for (const { address, where, cwd } of terminals) {
    if (!/^t[a-z0-9]+$/.test(address) || !where?.endsWith(" / Terminal") || !/^[a-z]:\\/i.test(cwd)) continue;
    const name = where.slice(0, -" / Terminal".length).trim();
    const folder = win32.normalize(cwd);
    const id = folderId(folder);
    if (!name || names.has(name) || spaces.has(id)) throw Error(`Ambiguous workspace: ${where}`);
    names.add(name);
    spaces.set(id, { id, name, folder });
  }
  if (!spaces.size) throw Error("No local workspace Terminal tabs found in this Herdr session.");
  return [...spaces.values()];
}

export async function liveWorkspaces(workspaces, getSpaces = spaces) {
  const linked = new Map(workspaces.filter(w => w.desktop).map(w => [w.desktop.space, w]));
  const homes = new Set([...linked.values()].map(w => appDirectory(w.desktop)));
  if (homes.size > 1) throw Error("Workspace sync needs a single Herdr app home.");
  const [layout, shared] = await Promise.all([
    getSpaces(),
    readFile(join([...homes][0] ?? appDirectory(), "shared.json"), "utf8").then(JSON.parse),
  ]);
  const folders = new Map(workspaces.map(w => [folderId(w.folder), w]));
  const visible = new Map();
  for (const space of layout) {
    if (space.machine != null || !space.id || space.id.includes("/")) continue;
    const record = shared[`erik-conversations.workspace.${JSON.stringify([null, space.id])}`];
    if (record?.hidden === true) continue;
    const folder = record?.root === undefined ? space.folder : record.root;
    if (typeof folder !== "string" || !/^[a-z]:\\/i.test(folder)) continue;
    const id = folderId(folder);
    const saved = linked.get(space.id) ?? folders.get(id);
    if (saved && folderId(saved.folder) !== id) continue;
    if (saved?.desktop && saved.desktop.space !== space.id) continue;
    if (!saved && workspaces.some(w => w.id === id)) continue;
    const name = space.name?.trim() || win32.basename(folder);
    if (!name || visible.has(id)) continue;
    const workspace = saved ? { ...saved, name } : { id, name, folder: win32.normalize(folder) };
    if ((await stat(workspace.folder).catch(() => null))?.isDirectory()) visible.set(id, workspace);
  }
  return [...visible.values()];
}

function privateIP(ip) {
  if (!isIPv4(ip) || !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip))
    throw Error("Both devices need a Tailscale IPv4 address.");
  return ip;
}

const home = join(homedir(), ".herdr-mobile", "pc");
const file = name => join(home, name);
const read = name => readFileSync(file(name));
const run = (program, args) => execFileSync(program, args, { encoding: "utf8", windowsHide: true, timeout: 15000 });

function setup(phoneName, machine) {
  if (!process.env.HC_SESSION || !phoneName || !machine)
    throw Error("Set HC_SESSION and supply the Tailscale phone name and Azure machine name.");
  const network = JSON.parse(run("tailscale.exe", ["status", "--json"]));
  const peers = Object.values(network.Peer).filter(p => p.OS === "android" && p.HostName === phoneName);
  if (peers.length !== 1) throw Error("Expected one matching Android device on Tailscale.");
  const host = privateIP(network.Self.TailscaleIPs[0]);
  const phone = privateIP(peers[0].TailscaleIPs[0]);
  const workspaces = workspacesFrom(JSON.parse(run("hc.exe", ["ls"])).terminals);
  if (existsSync(home))
    throw Error("PC already configured. Keep the original keys and edit config.json instead.");
  mkdirSync(home, { recursive: true });
  const sid = run("whoami.exe", ["/user", "/fo", "csv", "/nh"]).match(/S-1-[\d-]+/i)?.[0];
  if (!sid) throw Error("Cannot identify the Windows account.");
  run("icacls.exe", [home, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"]);
  run(join(process.env.ProgramFiles, "Git", "usr", "bin", "openssl.exe"), ["req", "-x509", "-newkey",
    "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "730", "-subj", "/CN=Herdr PC",
    "-addext", `subjectAltName=IP:${host}`, "-addext", "extendedKeyUsage=serverAuth",
    "-keyout", file("pc.key"), "-out", file("pc.crt")]);
  writeFileSync(file("history.key"), randomBytes(32), { flag: "wx" });
  writeFileSync(file("config.json"), JSON.stringify({
    session: process.env.HC_SESSION, host, phone, machine, workspaces,
  }, null, 2), { flag: "wx" });
  console.log(`Configured ${workspaces.length} local workspaces. Review ${file("config.json")} before starting.`);
}

function profile() {
  const config = JSON.parse(read("config.json"));
  const { session } = config;
  if (!/^[\w-]+$/.test(session ?? "")) throw Error("Check the configured HC_SESSION.");
  process.env.HC_SESSION = session;
  for (const name of ["HC_SOCKET", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE"]) delete process.env[name];
  return config;
}

async function start(restore, live = false) {
  const { session, machine, host, phone, workspaces } = profile();
  const key = read("history.key");
  if (key.length !== 32) throw Error("Expected the original PC history key.");
  const exchange = azureStore(machine, key);
  const origin = `https://${privateIP(host)}:4318`;
  const pc = { host, phone: privateIP(phone), build: pcBuild(), tls: { cert: read("pc.crt"), key: read("pc.key") } };
  const syncWorkspaces = live ? () => liveWorkspaces(workspaces) : undefined;
  const app = createMobile({ home, workspaces, origin, pc, desktop: true, syncWorkspaces });
  const history = new History(app.db, key, exchange);
  if (restore || !app.db.prepare("SELECT 1 FROM turns LIMIT 1").get()) {
    const count = await history.restore();
    if (restore) {
      app.db.close();
      console.log(`Restored ${count} turns.`);
      return;
    }
  }
  console.log(`Herdr PC: ${await app.listen(4318)} (${session}, ${live ? "live" : workspaces.length} workspaces)`);
  async function sync() {
    try {
      await history.flush();
      setTimeout(sync, 3000).unref();
    } catch {
      console.error(`History queued on PC. Check hc machine ls for ${machine}. Retrying in one minute.`);
      setTimeout(sync, 60000).unref();
    }
  }
  await sync();
}

if (import.meta.main) {
  switch (process.argv[2]) {
    case "setup": setup(process.argv[3], process.argv[4]); break;
    case "status": {
      try {
        const host = privateIP(JSON.parse(read("config.json")).host);
        const { listener, build, links } = await pcStatus(host, read("pc.crt"));
        console.log(`Listener: ${listener}\nBuild: ${build}\nDesktop links: ${links}`);
      } catch {
        console.error("Cannot read the PC profile. Listener: unknown\nBuild: unknown\nDesktop links: unknown");
        process.exitCode = 1;
      }
      break;
    }
    case "pair": console.log(`One-time pairing code (10 minutes): ${pair(home)}`); break;
    case "spaces":
      profile();
      for (const space of await spaces()) console.log(JSON.stringify({ name: space.name, space: space.id }));
      break;
    case "serve": await start(false, process.argv[3] === "--sync-workspaces"); break;
    case "restore": await start(true); break;
    default: throw Error("Use setup, status, spaces, serve, pair or restore.");
  }
}
