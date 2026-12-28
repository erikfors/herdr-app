import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createMobile } from "../server.mjs";
import { android } from "./device.mjs";

const [, , serial, avd] = process.argv;
assert.match(avd ?? "", /^HerdrRouting_[a-f0-9]{32}$/);
const { adb, shell, start, input, tap, pair, find, dump } = await android(serial, avd);
const root = mkdtempSync(join(tmpdir(), "herdr-alerts-"));
const workspaces = ["Maps", "Calendar"].map(name => ({
  id: name.toLowerCase(), name, folder: root, desktop: { space: name },
}));
const rows = workspaces.map(({ id, name }, i) => ({
  workspace: id, space: name, title: `${name} editor`, tab: id, session: `test-${i}`, status: "live",
  turn: 0, activity: { address: `t${i}`, created: 10, turn: 0, state: "idle" }, answers: [],
}));
const desktop = {
  activity: async () => rows,
  directory: async w => rows.filter(r => r.workspace === w.id),
  finals: async (_, row) => ({ answers: row.answers, next: 0 }),
};
const service = () => createMobile({ home: root, workspaces, desktop, ask: () => assert.fail("Unexpected message") });
let app = service();
const origin = await app.listen(0);
const socket = `tcp:${app.port}`;
const pkg = "app.herdr.mobile";
const message = "A desktop chat finished its turn.";
function finish(i, reply) {
  const row = rows[i];
  row.activity.turn = ++row.turn;
  row.activity.state = "done";
  row.answers.push({ at: Date.now(), origin: String(row.turn), reply, markers: [] });
}
async function notifications() {
  const text = await shell("dumpsys", "notification", "--noredact");
  assert.doesNotMatch(text, /Cobalt|Juniper|Indigo|Saffron/);
  return text.split("\n").filter(line => line.includes(`NotificationRecord(`) &&
    line.includes(`pkg=${pkg} `) && line.includes("id=2 ") && line.includes("channel=")).sort();
}
async function expectAlerts(count) {
  let active;
  for (let i = 0; i < 20; i++) {
    active = await notifications();
    if (active.length === count) return active;
    await sleep(750);
  }
  assert.equal(active.length, count, JSON.stringify(active));
}
async function lock() {
  await input("keyevent", "KEYCODE_HOME");
  assert.doesNotMatch(await shell("dumpsys", "window", "windows"), /mCurrentFocus=.*app\.herdr\.mobile/);
  await shell("locksettings", "set-disabled", "false");
  await shell("settings", "put", "secure", "lock_screen_lock_after_timeout", "0");
  await input("keyevent", "KEYCODE_SLEEP");
  await sleep(2000);
  assert.match(await shell("dumpsys", "power"), /mWakefulness=Asleep/);
  assert.match(await shell("dumpsys", "window", "policy"), /\bshowing=true\b/);
}
async function unlock() {
  await input("keyevent", "KEYCODE_WAKEUP");
  await shell("wm", "dismiss-keyguard");
  for (let i = 0; i < 20; i++) {
    if (/\bshowing=false\b/.test(await shell("dumpsys", "window", "policy"))) return;
    await sleep(300);
  }
  assert.fail("Keyguard still showing");
}
async function openAlert(text) {
  await shell("cmd", "statusbar", "expand-notifications");
  await find(text);
  const shade = await adb("exec-out", "cat", dump);
  if (shade.includes('resource-id="com.android.systemui:id/notification_text"') &&
      shade.includes('text="2" resource-id="android:id/expand_button_number"')) await tap("2");
  await tap(text);
  await find("Message");
}
let forwarded = false;
try {
  await adb("reverse", "--no-rebind", socket, socket);
  forwarded = true;
  await pair(origin, app.pair());
  await tap("Decision alerts");
  await tap("Allow");
  await find("Completion alerts");
  await lock();
  finish(0, "Cobalt.");
  finish(1, "Juniper!");
  const active = await expectAlerts(2);
  for (const id of ["maps", "calendar"])
    assert.ok(active.some(line => line.includes(`tag=${id}:`) && line.includes("channel=completions")));
  const port = app.port;
  await app.close();
  app = service();
  await app.listen(port);
  await sleep(5000);
  assert.deepEqual(await notifications(), active);
  assert.match(await shell("dumpsys", "window", "policy"), /\bshowing=true\b/);
  await unlock();
  const opened = new Set();
  for (let i = 0; i < 2; i++) {
    await openAlert(message);
    await find(/^(Maps editor: Cobalt\.|Calendar editor: Juniper!)$/);
    const xml = await adb("exec-out", "cat", dump);
    const name = xml.includes("Cobalt.") ? "Maps" : "Calendar";
    assert.ok(xml.includes(`text="${name}"`));
    opened.add(name);
    await expectAlerts(1 - i);
  }
  assert.equal(opened.size, 2);
  console.log("Native Android, fixture completions: two private alerts while locked, unchanged across reconnect. Both taps opened their answers.");
  await tap("Chats");
  await tap("Completion alerts");
  await input("keyevent", "KEYCODE_HOME");
  finish(0, "Indigo.");
  finish(1, "Proceed?");
  const [decision] = await expectAlerts(1);
  assert.match(decision, /channel=decisions/);
  await openAlert("A workspace needs your decision.");
  await find("Calendar editor: Proceed?");
  await tap("Chats");
  await tap("Maps");
  await find("Maps editor: Indigo.");
  await tap("Chats");
  await tap("Completion alerts");
  await expectAlerts(0);
  await shell("pm", "revoke", pkg, "android.permission.POST_NOTIFICATIONS");
  assert.match(await shell("dumpsys", "package", pkg), /POST_NOTIFICATIONS: granted=false/);
  await start();
  await find("Maps");
  await lock();
  finish(0, "Saffron 1.");
  finish(1, "Saffron 2.");
  await sleep(9000);
  assert.equal(app.db.prepare("SELECT count(*) AS n FROM turns WHERE reply LIKE '%Saffron%'").get().n, 2);
  await expectAlerts(0);
  await unlock();
  await start();
  for (const [i, { name }] of workspaces.entries()) {
    await tap(name);
    await find(`${name} editor: Saffron ${i + 1}.`);
    await tap("Chats");
  }
  await shell("am", "start", "-W", "-n", `${pkg}/.MainActivity`, "--es", "chat", "maps", "--el", "turn", "999999");
  await find("Maps editor: Saffron 1.");
  console.log("Native Android: completion mute preserved decisions. Denied permission kept both answers in Chats.");
} finally {
  if (forwarded) await adb("reverse", "--remove", socket);
  await app.close();
  rmSync(root, { recursive: true });
}
