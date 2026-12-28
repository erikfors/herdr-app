import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function android(serial, name) {
  assert.match(serial ?? "", /^emulator-\d+$/, "Pass the dedicated emulator serial");
  const adb = async (...args) => (await run(join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
    ["-s", serial, ...args], { timeout: 20000, maxBuffer: 4_000_000 })).stdout.trim();
  assert.equal((await adb("emu", "avd", "name")).split("\n")[0].trim(), name);
  assert.equal(await adb("shell", "getprop", "ro.kernel.qemu"), "1");
  const shell = (...args) => adb("shell", ...args);
  const input = (...args) => shell("input", ...args);
  const start = () => shell("am", "start", "-W", "-n", "app.herdr.mobile/.MainActivity");
  const dump = "/data/local/tmp/herdr-ui.xml";

  async function find(label, timeout = 30000) {
    const end = Date.now() + timeout;
    do {
      try {
        await shell("uiautomator", "dump", dump);
      } catch (error) {
        if (error.code !== 137) throw error;
        await sleep(1000);
        continue;
      }
      const xml = await adb("exec-out", "cat", dump);
      const node = xml.match(/<node [^>]*>/g)?.find(tag => {
        const text = (tag.match(/\btext="([^"]*)"/)?.[1] ?? "").replaceAll("&quot;", '"')
          .replaceAll("&apos;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">")
          .replaceAll("&#10;", "\n").replaceAll("&amp;", "&");
        return label instanceof RegExp ? label.test(text) : text === label || text === label.toUpperCase();
      });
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
    await sleep(700);
    const expected = label === "Pairing code" ? new RegExp(`^\\u2022{${text.length}}$`) : text;
    for (let attempt = 0; ; attempt++) {
      for (const part of text.match(/.{1,6}/g)) await input("text", part.replaceAll(" ", "%s"));
      try {
        await find(expected, 5000);
        return;
      } catch (error) {
        if (attempt === 2 || !error.message.startsWith("Not visible")) throw error;
        await input("keyevent", "KEYCODE_MOVE_END", ...Array(text.length).fill("KEYCODE_DEL"));
      }
    }
  }
  async function pair(origin, code) {
    await input("keyevent", "KEYCODE_WAKEUP");
    await shell("wm", "dismiss-keyguard");
    await start();
    await type("Server address", origin);
    await type("Pairing code", code);
    await input("keyevent", "KEYCODE_BACK");
    await tap("Pair device");
  }
  return { adb, shell, input, start, dump, find, tap, type, pair };
}
