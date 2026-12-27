import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createMobile } from "../server.mjs";
import { pcBuild, pcStatus } from "../status.mjs";

const host = "127.0.0.1";
const phone = "127.0.0.2";

function certificate(home) {
  const key = join(home, "pc.key");
  const cert = join(home, "pc.crt");
  execFileSync(join(process.env.ProgramFiles, "Git", "usr", "bin", "openssl.exe"), [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-days", "1", "-subj", "/CN=Test PC", "-addext", `subjectAltName=IP:${host}`,
    "-keyout", key, "-out", cert,
  ], { windowsHide: true, stdio: "pipe" });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function service(t, build, links) {
  const home = mkdtempSync(join(tmpdir(), "herdr-status-"));
  let app;
  t.after(async () => {
    await app?.close();
    rmSync(home, { recursive: true });
  });
  const tls = certificate(home);
  const workspaces = ["a", "b", "c"].map((id, i) => ({
    id, name: `Private ${id}`, folder: home, desktop: i < links ? { space: id } : undefined,
  }));
  app = createMobile({ home, workspaces, desktop: true, pc: { host, phone, tls, build } });
  await app.listen(0);
  const port = app.port;
  return { home, port, cert: tls.cert, status: () => pcStatus(host, tls.cert, port) };
}

test("the running PC reports its grants without pairing or reading edited configuration", async t => {
  const { home, port, cert, status } = await service(t, pcBuild(), 2);
  writeFileSync(join(home, "config.json"), '{"workspaces":[]}');
  assert.deepEqual(await status(), { listener: "Herdr PC", build: "current", links: 2 });
  const request = localAddress => new Promise((resolve, reject) => {
    get({ host, port, localAddress, ca: cert, agent: false, path: "/api/status" }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve([res.statusCode, JSON.parse(body)]));
    }).on("error", reject);
  });
  assert.deepEqual(await request(host), [200, { service: "herdr-pc", build: pcBuild(), links: 2 }]);
  assert.deepEqual(await request(phone), [401, { error: "Pair this device." }]);
});

test("zero links are distinct from a different build and an older service without status", async t => {
  const current = await service(t, pcBuild(), 0);
  assert.deepEqual(await current.status(), { listener: "Herdr PC", build: "current", links: 0 });
  const older = await service(t, "a".repeat(64), 1);
  assert.deepEqual(await older.status(), { listener: "Herdr PC", build: "different", links: 1 });
  const legacy = await service(t, undefined, 1);
  assert.deepEqual(await legacy.status(), { listener: "Herdr PC", build: "unknown", links: "unknown" });
});

test("an open port without the profile certificate does not identify the PC service", async t => {
  const { home, port } = await service(t, pcBuild(), 2);
  const other = certificate(home);
  assert.deepEqual(await pcStatus(host, other.cert, port), { listener: "unknown", build: "unknown", links: "unknown" });
});

test("a stopped PC has no known build or loaded links", async t => {
  let status;
  await t.test("start a service on an ephemeral port", async child => {
    ({ status } = await service(child, pcBuild(), 1));
    assert.equal((await status()).listener, "Herdr PC");
  });
  assert.deepEqual(await status(), { listener: "stopped", build: "unknown", links: "unknown" });
});

test("the status command never echoes a malformed profile or creates a database", t => {
  const root = mkdtempSync(join(tmpdir(), "herdr-status-cli-"));
  t.after(() => rmSync(root, { recursive: true }));
  const home = join(root, ".herdr-mobile", "pc");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.json"), "Private workspace and pairing code");
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "pc.mjs"), "status"], {
    env: { ...process.env, USERPROFILE: root }, encoding: "utf8", windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "Cannot read the PC profile. Listener: unknown\nBuild: unknown\nDesktop links: unknown");
  assert.deepEqual(readdirSync(home), ["config.json"]);
});
