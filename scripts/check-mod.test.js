import { test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

test("an authoring check writes editor files and keeps script logs opt-in", () => {
  const home = mkdtempSync(join(tmpdir(), "herdr-author-"));
  const mod = join(home, "example");
  try {
    mkdirSync(mod);
    writeFileSync(join(mod, "main.js"), `
      import { View, div } from "gpui-kit";
      export default class Example extends View {
        init() { console.log("probe output"); console.warn("probe warning"); }
        render() { return div(); }
      }`);
    const check = (...args) => spawnSync(join(import.meta.dir, "../target/debug/herdr-app.exe"), ["check", mod, ...args], {
      encoding: "utf8",
      env: { ...process.env, HC_SESSION: basename(home), HERDR_APP_HOME: home, XDG_DATA_HOME: home,
        APPDATA: home, LOCALAPPDATA: home, HOME: home, USERPROFILE: home },
    });
    const normal = check();
    assert.equal(normal.status, 0, normal.stderr);
    assert.doesNotMatch(normal.stdout + normal.stderr, /probe output/);
    assert.match(normal.stderr, /probe warning/);
    assert.match(readFileSync(join(mod, "gpui-kit.d.ts"), "utf8"), /declare module/);
    assert.match(readFileSync(join(mod, "jsconfig.json"), "utf8"), /compilerOptions/);
    const verbose = check("--print-log");
    assert.equal(verbose.status, 0, verbose.stderr);
    assert.match(verbose.stdout, /probe output/);
    assert.doesNotMatch(verbose.stdout, /probe warning/);
    assert.match(verbose.stderr, /probe warning/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

function snapshot(dir) {
  return Object.fromEntries(readdirSync(dir).map(name => {
    const path = join(dir, name);
    return [name, statSync(path).isDirectory() ? snapshot(path) : readFileSync(path)];
  }));
}

test("scripted checks isolate the mod and home and only publish a successful result", () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-script-"));
  const mod = join(root, "test mod");
  const temp = join(root, "temp");
  const env = { ...process.env, TMP: temp, TEMP: temp, HERDR_APP_HOME: root };
  function check(...args) {
    const before = snapshot(root);
    const result = spawnSync(process.execPath, [join(import.meta.dir, "check-mod.js"), mod, ...args],
      { env, encoding: "utf8" });
    assert.deepEqual(snapshot(root), before);
    return result;
  }
  try {
    mkdirSync(temp);
    mkdirSync(join(mod, "lib"), { recursive: true });
    writeFileSync(join(mod, "lib", "answer.js"), "export const answer = 42;");
    const entry = join(mod, "main.js");
    const log = 'console.log("HERDR_RESULT=" + answer);';
    const probe = (output, render = "return div();") => `
      import { View, div } from "gpui-kit";
      import { appHome } from "herdr";
      import { answer } from "./lib/answer.js";
      export default class Probe extends View {
        init() {
          if (!appHome().includes("herdr-check-")) throw new Error("wrong home");
          console.log("other output");
          ${output}
        }
        render() { ${render} }
      }`;
    writeFileSync(entry, probe(log));
    const clean = check("--result");
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout.trim(), "HERDR_RESULT=42");
    assert.doesNotMatch(clean.stderr, /HERDR_RESULT/);

    writeFileSync(join(mod, "gpui-kit.d.ts"), "personal types");
    writeFileSync(join(mod, "jsconfig.json"), "{}");
    writeFileSync(join(mod, "lib", "answer.js"), "export const answer = 99;");
    const edited = check("--result");
    assert.equal(edited.status, 0, edited.stderr);
    assert.equal(edited.stdout.trim(), "HERDR_RESULT=99");

    const plain = check();
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /check passed:/);

    for (const output of ['console.warn("HERDR_RESULT=wrong")', 'console.log("HERDR_RESULT=")', log + log]) {
      writeFileSync(entry, probe(output));
      const missing = check("--result");
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /Expected one nonempty HERDR_RESULT=/);
      assert.equal(missing.stdout, "");
    }

    writeFileSync(entry, probe(log, 'throw new Error("bad render");'));
    const invalid = check("--result");
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /bad render/);
    assert.equal(invalid.stdout, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
