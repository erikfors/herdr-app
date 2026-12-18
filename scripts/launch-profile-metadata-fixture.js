import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { posix, win32 } from "node:path";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { createLaunchProfileHost } from "../defaults/mods/erik-conversations/launch-profile-host.js";
import { createLaunchProfileService } from "../defaults/mods/erik-conversations/launch-profiles.js";

// Only OS effects are fictional: execute the shipped helper, host and service.
export function metadataFixture({ platform = "win32", command = "copilot", presetArgs = [],
  localInstalled = true } = {}) {
  const path = platform === "win32" ? win32 : posix;
  const cwd = platform === "win32" ? "C:\\fictional\\workspace" : "/fictional/workspace";
  const pathDir = platform === "win32" ? "C:\\fictional\\bin" : "/fictional/bin";
  const filename = platform === "win32" ? "copilot.exe" : "copilot";
  const localBinary = path.join(cwd, filename), pathBinary = path.join(pathDir, filename);
  const binaries = new Set([pathBinary, ...(localInstalled ? [localBinary] : [])]);
  const launches = [];
  const help = [
    "  --model <model>",
    "  --reasoning-effort <effort> [possible values: low, high]",
    "  --mode <mode> [possible values: interactive, autopilot]",
    "  --no-auto-update",
  ].join("\n");
  function spawn(file, args) {
    assert.ok(binaries.has(file), "only fictional binaries may be inspected");
    launches.push({ file, args: [...args] });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    const respond = message => queueMicrotask(() => {
      const body = JSON.stringify({ jsonrpc: "2.0", ...message });
      child.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    });
    child.stdin = new Writable({
      write(frame, encoding, done) {
        const message = JSON.parse(frame.toString().split("\r\n\r\n")[1]);
        if (message.method === "connect") respond({ id: message.id, result: { protocolVersion: 4 } });
        else if (message.method === "models.list") respond({ id: message.id, result: { models: [
          { id: "fictional-model", name: "Fictional model", supportedReasoningEfforts: ["low", "high"] },
        ] } });
        else throw Error("unexpected fictional SDK method");
        done();
      },
      final(done) {
        if (!args.includes("--headless")) queueMicrotask(() => {
          child.stdout.write(args.includes("--help") ? help : "fictional-version");
          child.emit("close", 0);
        });
        done();
      },
    });
    return child;
  }
  const argv = [command, ...presetArgs];
  const service = createLaunchProfileService(createLaunchProfileHost({
    spaces: () => [{ id: "fictional-work", machine: "fictional", folder: cwd, tabs: [] }],
    machines: () => [{ name: "fictional", layout: "ready" }],
    panes: () => [],
    workspaceLaunchFolder: () => ({ folder: cwd }),
    knownAgents: async () => [{ key: "copilot", installed: true, run: [...argv] }],
    exec: async (program, args, options) => {
      assert.equal(program, "node");
      assert.equal(options.on, "fictional");
      assert.equal(options.cwd, cwd);
      return new Promise(resolve => {
        const process = {
          argv: ["node", args.at(-1)], platform, arch: "x64", env: { PATH: pathDir },
          cwd: () => cwd,
          stdout: { write: stdout => resolve({ code: 0, stdout, stderr: "" }) },
          set exitCode(code) { resolve({ code, stdout: "", stderr: "" }); },
          exit: code => resolve({ code, stdout: "", stderr: "" }),
        };
        runInNewContext(args[1], {
          process, Buffer, setTimeout, clearTimeout,
          require: name => {
            if (name === "node:child_process") return { spawn };
            if (name === "node:path") return {
              ...path, resolve: (...parts) => path.resolve(cwd, ...parts),
            };
            if (name === "node:crypto") return { createHash };
            if (name === "node:fs") return {
              existsSync: file => binaries.has(path.resolve(cwd, file)),
              realpathSync: file => path.resolve(cwd, file),
              statSync: file => {
                assert.ok(binaries.has(file));
                return { size: 100, mtimeMs: 1 };
              },
            };
            throw Error(`unexpected helper dependency: ${name}`);
          },
        });
      });
    },
  }));
  return { service, launches, argv, localBinary, pathBinary,
    describe: () => service.describeLaunchProfile({ machine: "fictional", workspace: "fictional-work" }) };
}
