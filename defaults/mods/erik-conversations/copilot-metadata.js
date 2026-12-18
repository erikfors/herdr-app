import { connectionMetadata } from "./connection-metadata.js";

// Runs on the captured machine using Node built-ins; no development dependencies.
function metadataMain(readConnections) {
  const { spawn } = require("node:child_process");
  const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
  const hash = value => crypto.createHash("sha256").update(value).digest("hex");
  const request = JSON.parse(process.argv[1]);
  const limit = 4 * 1024 * 1024;
  const text = value => typeof value === "string" && value.length > 0 && value.length < 4096 &&
    !/[\x00-\x1f\x7f]/.test(value);
  let owned = null;
  const deadline = setTimeout(() => { owned?.kill(); process.exit(1); }, 15000);
  function resolve() {
    const command = request.command;
    if (!text(command) || !/^copilot(?:\.exe)?$/i.test(path.basename(command)))
      throw Error("unsupported");
    const explicit = command !== path.basename(command);
    const configured = explicit ? path.resolve(command) : null;
    const dirs = explicit ? [path.dirname(configured)] : (process.env.PATH || "").split(path.delimiter);
    for (const dir of dirs) {
      const native = explicit
        ? configured + (process.platform === "win32" && !path.extname(configured) ? ".exe" : "")
        : path.join(dir, process.platform === "win32" ? "copilot.exe" : "copilot");
      const resolved = fs.existsSync(native) ? fs.realpathSync(native) : null;
      if (explicit && !resolved) continue;
      if (resolved && !resolved.endsWith(".js")) return { file: resolved, prefix: [] };
      const pkg = resolved ? path.dirname(resolved) : path.join(dir, "node_modules", "@github", "copilot");
      const manifest = path.join(pkg, "package.json");
      if (!fs.existsSync(manifest)) continue;
      const data = JSON.parse(fs.readFileSync(manifest, "utf8"));
      if (data.name === "@github/copilot" && data.bin?.copilot === "npm-loader.js" &&
          (!resolved || path.basename(resolved) === "npm-loader.js")) {
        const file = require.resolve(`@github/copilot-${process.platform}-${process.arch}`, { paths: [pkg] });
        return { file: fs.realpathSync(file), prefix: [] };
      }
    }
    throw Error("unavailable");
  }
  function start(runtime, args) {
    owned = spawn(runtime.file, [...runtime.prefix, ...args], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    // Runtime diagnostics can contain private paths/configuration; never forward them.
    owned.stderr.resume();
    return owned;
  }
  async function output(runtime, args) {
    return new Promise((resolve, reject) => {
      const child = start(runtime, args);
      let out = "", size = 0;
      child.stdout.on("data", data => {
        size += data.length;
        if (size > limit) { child.kill(); reject(Error("limit")); }
        else out += data.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", code => code === 0 ? resolve(out) : reject(Error("failed")));
      child.stdin.end();
    });
  }
  async function catalog(runtime) {
    return new Promise((resolve, reject) => {
      const child = start(runtime, ["--headless", "--stdio", "--no-auto-update"]);
      let buffer = Buffer.alloc(0), total = 0, settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        child.stdin.end();
        child.kill();
        error ? reject(error) : resolve(value);
      };
      const send = message => {
        const body = JSON.stringify({ jsonrpc: "2.0", ...message });
        child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      };
      child.stdin.on("error", () => finish(Error("transport")));
      child.on("error", () => finish(Error("unavailable")));
      child.on("close", () => finish(Error("closed")));
      child.stdout.on("data", data => {
        try {
          total += data.length;
          if (total > limit) throw Error("limit");
          buffer = Buffer.concat([buffer, data]);
          for (;;) {
            const end = buffer.indexOf("\r\n\r\n");
            if (end < 0) break;
            const header = buffer.subarray(0, end).toString("ascii");
            const length = Number(/^Content-Length:\s*(\d+)$/im.exec(header)?.[1]);
            if (!Number.isSafeInteger(length) || length < 1 || length > limit) throw Error("framing");
            if (buffer.length < end + 4 + length) break;
            const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString("utf8"));
            buffer = buffer.subarray(end + 4 + length);
            if (message.method && message.id !== undefined) throw Error("unexpected callback");
            if (message.error) throw Error("discovery");
            if (message.id === 1) {
              if (message.result?.protocolVersion !== 4) throw Error("protocol");
              send({ id: 2, method: "models.list", params: {} });
            } else if (message.id === 2) {
              if (!Array.isArray(message.result?.models)) throw Error("catalog");
              finish(null, message.result.models);
            }
          }
        } catch { finish(Error("discovery")); }
      });
      send({ id: 1, method: "connect", params: {} });
    });
  }
  (async () => {
    const runtime = resolve();
    const executable = runtime.prefix[0] || runtime.file;
    const stat = fs.statSync(executable);
    const identity = hash(JSON.stringify([runtime, stat.size, stat.mtimeMs]));
    if (request.operation === "fingerprint") return { identity, executable };
    if (request.operation === "inspect") {
      const help = await output(runtime, ["--no-auto-update", "--help"]);
      const version = await output(runtime, ["--no-auto-update", "--version"]);
      const revision = hash(help + version);
      const section = name => {
        const lines = help.split("\n");
        const i = lines.findIndex(line => new RegExp("^\\s*" + name + "(?:\\s|$)").test(line));
        if (i < 0) return "";
        let j = i + 1;
        while (j < lines.length && !/^\s{0,6}--?\w/.test(lines[j])) j++;
        return lines.slice(i, j).join("\n");
      };
      const mode = section("--mode");
      const listHelp = async kind => {
        if (!new RegExp("^\\s*" + kind + "\\s", "m").test(help)) return false;
        try { return (await output(runtime, ["--no-auto-update", kind, "list", "--help"])).includes("--json"); }
        catch { return false; }
      };
      const reasoningValues = /\[possible values:\s*([^\]]+)\]/.exec(section("--reasoning-effort"))?.[1]
        .split(",").map(value => value.trim()) ?? [];
      return { identity, executable, revision, flags: { model: !!section("--model"),
        reasoning: reasoningValues.length > 0, mode: mode.includes("interactive") && mode.includes("autopilot"),
        noAutoUpdate: !!section("--no-auto-update"), mcpEnable: !!section("--enable-mcp-server"),
        mcpDisable: !!section("--disable-mcp-server"), builtinDisable: !!section("--disable-builtin-mcps"),
        mcpList: await listHelp("mcp"), pluginList: await listHelp("plugin") },
        reasoningValues };
    }
    if (request.operation === "connections") {
      if (request.expectedIdentity !== identity || !text(request.expectedRevision))
        return { identity, revision: null };
      return { identity, revision: request.expectedRevision, connections: await readConnections(runtime, output, request) };
    }
    if (request.operation !== "catalog") throw Error("operation");
    if (request.expectedIdentity !== identity || !text(request.expectedRevision))
      return { identity, executable, revision: null, models: [] };
    const models = (await catalog(runtime)).map(model => ({
      id: model.id, name: model.name, provider: model.provider?.id ?? null,
      policy: model.policy ? { state: model.policy.state } : null,
      reasoning: model.capabilities?.supports?.reasoningEffort,
      supportedReasoningEfforts: model.supportedReasoningEfforts ?? null,
    }));
    return { identity, executable, revision: request.expectedRevision, models };
  })().then(value => {
    clearTimeout(deadline);
    process.stdout.write(JSON.stringify(value));
  }).catch(() => {
    clearTimeout(deadline);
    owned?.kill();
    process.exitCode = 1;
  });
}

export const copilotMetadataScript = `(${metadataMain.toString()})(${connectionMetadata.toString()})`;
