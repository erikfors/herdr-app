import { spawnSync } from "node:child_process";
import { cpSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

const [folder, option, ...extra] = process.argv.slice(2);
if (!folder || (option !== undefined && option !== "--result") || extra.length) {
  console.error("Usage: bun scripts/check-mod.js <mod folder> [--result]");
  process.exit(2);
}

const checker = join(import.meta.dir, "../target/debug/herdr-app.exe");
const marker = "HERDR_RESULT=";
const source = realpathSync.native(folder);
const temp = realpathSync.native(tmpdir());
const pathToTemp = relative(source, temp);
if (!lstatSync(source).isDirectory()) throw new Error("Expected a mod folder.");
if (!isAbsolute(pathToTemp) && pathToTemp !== ".." && !pathToTemp.startsWith(".." + sep)) {
  throw new Error("Choose a temporary directory outside the mod folder.");
}
const home = mkdtempSync(join(temp, "herdr-check-"));
try {
  const copy = join(home, "mods", basename(source));
  cpSync(source, copy, {
    recursive: true,
    filter(path) {
      if (lstatSync(path).isSymbolicLink()) throw new Error(`Cannot check a linked mod file: ${path}`);
      return true;
    },
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HC|HERDR)_/i.test(key)));
  const { status, stdout, stderr, error } = spawnSync(checker, ["check", copy, ...(option ? ["--print-log"] : [])], {
    cwd: home,
    encoding: "utf8",
    env: {
      ...env, HERDR_APP_HOME: home, HC_SESSION: basename(home),
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
      XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, XDG_STATE_HOME: home,
    },
  });
  if (error) throw error;
  process.stderr.write(stderr);
  if (status !== 0) {
    process.exitCode = status ?? 1;
  } else if (option) {
    const results = stdout.split(/\r?\n/).filter(line => line.startsWith(marker));
    if (results.length !== 1 || !results[0].slice(marker.length).trim()) {
      console.error(`Expected one nonempty ${marker} line from console.log.`);
      process.exitCode = 1;
    } else {
      console.log(results[0]);
    }
  } else {
    console.log(`check passed: ${source}`);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
