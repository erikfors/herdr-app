import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createMobile } from "../server.mjs";
import { liveWorkspaces } from "../pc.mjs";

const serial = process.argv[2];
assert.match(serial ?? "", /^emulator-\d+$/, "Pass the HerdrScratch emulator serial");
const run = promisify(execFile);
const adb = async (...args) => (await run(join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
  ["-s", serial, ...args], { timeout: 20000, maxBuffer: 4_000_000 })).stdout.trim();
assert.equal((await adb("emu", "avd", "name")).split("\n")[0].trim(), "HerdrScratch");
assert.equal(await adb("shell", "getprop", "ro.kernel.qemu"), "1");
const shell = (...args) => adb("shell", ...args);
const input = (...args) => shell("input", ...args);
const component = "app.herdr.mobile/.MainActivity";
const start = () => shell("am", "start", "-W", "-n", component);
const dump = "/data/local/tmp/herdr-ui.xml";

async function find(label, timeout = 15000) {
  const end = Date.now() + timeout;
  do {
    await shell("uiautomator", "dump", dump);
    const xml = await adb("exec-out", "cat", dump);
    const node = xml.match(/<node [^>]*>/g)?.find(tag => label instanceof RegExp
      ? label.test(tag.match(/\btext="([^"]*)"/)?.[1] ?? "")
      : tag.includes(`text="${label}"`) || tag.includes(`text="${label.toUpperCase()}"`));
    if (node) {
      const [, left, top, right, bottom] = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number);
      return [String(Math.floor((left + right) / 2)), String(Math.floor((top + bottom) / 2))];
    }
    await sleep(300);
  } while (Date.now() < end);
  throw new Error(`Not visible on ${serial}: ${label}`);
}

const tap = async label => input("tap", ...await find(label));
async function type(label, text) {
  await tap(label);
  await input("text", text.replaceAll(" ", "%s"));
}

const root = mkdtempSync(join(tmpdir(), "herdr-android-"));
const real = process.argv.includes("--copilot");
const pcHome = join(homedir(), ".herdr-mobile", "pc");
const pcFile = name => readFileSync(join(pcHome, name));
const pc = process.argv.includes("--pc") ? {
  host: JSON.parse(pcFile("config.json")).host,
  tls: { cert: pcFile("pc.crt"), key: pcFile("pc.key") },
} : undefined;
const workspaces = ["Maps", "Calendar"].map(name => {
  const folder = join(root, name);
  mkdirSync(folder);
  return { id: name.toLowerCase(), name, folder };
});
const layout = workspaces.map(({ id, name, folder }) => ({ id, name, folder }));
const activity = { address: "t7", created: 100, turn: 1, state: "working" };
const editor = { workspace: "maps", space: "maps", title: "Map editor", tab: "editor", activity };
const delivered = [];
function hideMaps(hidden) {
  writeFileSync(join(root, "shared.json"), JSON.stringify({
    'erik-conversations.workspace.[null,"maps"]': { hidden },
  }));
}
if (!real) {
  workspaces[0].desktop = { space: "maps", appHome: root };
  hideMaps(false);
}
const options = {
  home: join(root, "private"), workspaces, pc, origin: pc && `https://${pc.host}:4318`,
  desktop: real ? false : {
    activity: async () => [editor],
    directory: async () => [{
      ...editor, agent: "copilot", session: "editor-session", turn: activity.turn,
      status: activity.state === "working" ? "busy" : "live",
    }],
    async deliver(workspace, target, message) {
      delivered.push([workspace.id, target.session, message]);
      return { status: "sent", target, receipt: { marker: "m", start: 0 } };
    },
    async completion(workspace, target, receipt) {
      if (workspace.id === "maps" && target.session === "editor-session" && receipt.marker === "m" &&
          receipt.start === 0 && activity.state === "done") return "Used blue.";
    },
  },
  syncWorkspaces: real ? undefined : () => liveWorkspaces(workspaces, async () => layout),
  ask: real ? undefined : async (_, { message }) => {
    await sleep(800);
    if (message === "Keep Friday") return { reply: "Friday confirmed" };
    if (message === "Release date") return { reply: "Keep Friday?" };
    throw Error("Unexpected message");
  },
};
let app = createMobile(options);
const url = await app.listen(pc ? 4318 : 0);
const port = `tcp:${app.port}`;
let forwarded = false;
try {
  if (!pc) {
    await adb("reverse", "--no-rebind", port, port);
    forwarded = true;
  }
  await start();
  if (pc) await find(url);
  else await type("Server address", url);
  await type("Pairing code", app.pair());
  await input("keyevent", "KEYCODE_BACK");
  await tap("Pair device");
  await find("Maps");
  if (!real) {
    const folder = join(root, "Atlas");
    mkdirSync(folder);
    layout.push({ id: "atlas", name: "Atlas", folder });
    hideMaps(true);
    await find("Atlas");
    assert.doesNotMatch(await adb("exec-out", "cat", dump), /text="Maps"/);
    hideMaps(false);
    await find("Maps");
    console.log("Chats showed Atlas, hid Maps and restored Maps without reopening.");
  }
  await tap("Decision alerts");
  if (Number(await shell("getprop", "ro.build.version.sdk")) >= 33 &&
      !(await shell("dumpsys", "package", "app.herdr.mobile")).includes("POST_NOTIFICATIONS: granted=true")) {
    await tap("Allow");
  }
  await tap("Calendar");
  await type("Message", "Private draft");
  await tap("Chats");
  await find("Draft: Private draft");
  await tap("Maps");
  await type("Message", real
    ? "Synthetic test no tools remember Pinecone and mark waiting for my decision and reply exactly Approve"
    : "Release date");
  await tap("Send");
  await input("keyevent", "KEYCODE_HOME");
  await shell("cmd", "statusbar", "expand-notifications");
  await find("A workspace needs your decision.", real ? 120000 : 20000);
  await tap("A workspace needs your decision.");
  await find(real ? "Approve" : "Keep Friday?");
  await find("Waiting for input");
  await type("Message", real
    ? "Cancel launch no decision left no tools reply only with the remembered name"
    : "Keep Friday");
  await tap("Send");
  await find(real ? "Pinecone" : "Friday confirmed", real ? 120000 : 15000);
  await find("Ready");
  if (!real) {
    await input("keyevent", "KEYCODE_HOME");
    activity.state = "blocked";
    await shell("cmd", "statusbar", "expand-notifications");
    await tap("A workspace needs your decision.");
    await find("Map editor needs your input on the PC.");
    console.log("Android received a desktop blocker without a phone prompt.");
    activity.state = "working";
    await type("Message", "Tell me when it is done");
    await tap("Send");
    await find("Map editor is still working. I'll notify you when it finishes.");
    await input("keyevent", "KEYCODE_HOME");
    const previousPort = app.port;
    await app.close();
    activity.state = "done";
    activity.turn++;
    app = createMobile(options);
    await app.listen(previousPort);
    await shell("cmd", "statusbar", "expand-notifications");
    await tap("A desktop chat finished its turn.");
    await find("Map editor finished its turn.");
    await find("Ready");
    console.log("Android reconnected after a service restart and opened the requested finish.");
    activity.state = "working";
    await type("Message", "Use blue");
    await tap("Desktop chats");
    await tap(/^1\. Map editor\b.*busy/i);
    await find("Map editor");
    await find("Back to lead");
    await find("Use blue");
    await tap("Send");
    await find("Sent to Map editor.");
    assert.deepEqual(delivered, [["maps", "editor-session", "Use blue"]]);
    await tap("Back to lead");
    await find("Desktop chats");
    await input("keyevent", "KEYCODE_HOME");
    activity.state = "done";
    activity.turn++;
    await shell("cmd", "statusbar", "expand-notifications");
    const finish = await find("A desktop chat finished its turn.");
    assert.doesNotMatch(await adb("exec-out", "cat", dump), /Map editor|Use blue|Used blue/);
    await input("tap", ...finish);
    await find("Map editor: Used blue.");
    console.log("Android kept the draft, steered a busy chat and opened its answer from a private alert.");
  }
  await tap("Chats");
  await tap("Calendar");
  await find("Private draft");
  await tap("Chats");
  await tap("Unpair");
  await tap("Unpair");
  await find("Pair device");
  console.log(`Native Android pairing, chats, drafts, decision notification, tap, reply and unpair passed (${real ? "Copilot" : "fixture"}).`);
} finally {
  if (forwarded) await adb("reverse", "--remove", port);
  await app.close();
  rmSync(root, { recursive: true });
}
