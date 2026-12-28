import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Chats } from "./chats.mjs";
import { Devices, pair } from "./devices.mjs";
import { copilot } from "./lead.mjs";
import { Coordinator } from "./coordinator.mjs";

async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 65536) return null;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  return null;
}

export function createMobile({ home, workspaces, origin, ask = copilot, pc, desktop = false, syncWorkspaces }) {
  if (!isAbsolute(home)) throw Error("Set an absolute mobile home outside the checkout.");
  if (origin !== undefined && (typeof origin !== "string" || !origin.startsWith("https://") || new URL(origin).origin !== origin))
    throw Error("Use an HTTPS origin without a path for phone access.");
  let registry = new Map();
  const linked = new Set();
  for (const workspace of workspaces) {
    const { id, name, folder } = workspace;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || registry.has(id) ||
        typeof name !== "string" || !name.trim() || !isAbsolute(folder) || (!syncWorkspaces && !statSync(folder).isDirectory()))
      throw Error("Each workspace needs a unique ID, name and absolute project directory.");
    if (desktop && workspace.desktop !== undefined) {
      const { space, appHome, copilotHome } = workspace.desktop ?? {};
      if (typeof space !== "string" || !space || space.includes("/") || linked.has(space) ||
          [appHome, copilotHome].some(path => path !== undefined && !isAbsolute(path)))
        throw Error("Each desktop link needs a unique local space and absolute profile paths.");
      linked.add(space);
    }
    registry.set(id, workspace);
  }
  if (!registry.size) throw Error("Configure at least one workspace.");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const chats = new Chats(home);
  chats.syncLinks(workspaces.filter(w => desktop && w.desktop));
  const devices = new Devices(home, chats.db);
  const coordinator = linked.size ? new Coordinator(chats.db, ask, desktop === true ? undefined : desktop) : null;
  const active = new Set();
  const streams = new Map();
  let refreshing;
  let site;
  let monitor;

  function sendDecisions(res, stream) {
    if (!devices.active(stream.device)) return res.end();
    const decisions = chats.decisions(stream.device).filter(({ id }) => registry.has(id));
    const snapshot = JSON.stringify(decisions);
    if (stream.last !== snapshot) {
      stream.last = snapshot;
      if (!res.write(snapshot + "\n")) res.destroy();
    }
  }

  function refreshDecisions() {
    for (const [res, stream] of streams) sendDecisions(res, stream);
  }

  async function refreshRegistry() {
    const current = await syncWorkspaces();
    chats.syncLinks(current.filter(w => desktop && w.desktop));
    registry = new Map(current.map(w => [w.id, w]));
    refreshDecisions();
  }

  function refresh() {
    return refreshing ??= refreshRegistry().finally(() => { refreshing = undefined; });
  }

  async function observeDesktop() {
    if (!chats.db.prepare("SELECT 1 FROM devices WHERE expires > ? LIMIT 1").get(Date.now())) return;
    if (syncWorkspaces) await refresh();
    const workspaces = [...registry.values()].filter(w => w.desktop);
    if (!workspaces.length) return;
    const rows = await coordinator.transport.activity(workspaces);
    await coordinator.observe(chats, rows.filter(row => registry.get(row.workspace)?.desktop?.space === row.space), registry);
    refreshDecisions();
  }

  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const json = (status, result = {}) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    };
    const fail = (status, error) => json(status, { error });
    const post = req.method === "POST";
    if (req.headers.host !== new URL(site).host || (post && req.headers.origin !== site))
      return fail(403, "Use the configured Herdr address.");
    if (!post && req.method !== "GET") return fail(405, "Unsupported method.");
    if (!req.url.startsWith("/") || req.url.startsWith("//")) return fail(400, "Invalid path.");
    const { pathname, searchParams } = new URL(req.url, site);
    if (!post && pathname === "/api/status" && pc?.build && req.socket.remoteAddress === pc.host)
      return json(200, { service: "herdr-pc", build: pc.build, links: linked.size });
    const body = post ? await jsonBody(req) : null;
    if (post && !body) return fail(400, "Expected a small JSON message.");
    if (post && pathname === "/api/pair") {
      const token = devices.connect(body.code);
      if (!token) return fail(401, "The code is wrong or expired. Get a new code on the host.");
      res.setHeader("Set-Cookie", devices.cookie(token, !!origin));
      return json(200);
    }
    const device = devices.identify(req.headers.cookie);
    if (!device) return fail(401, "Pair this device.");
    if (post && pathname === "/api/logout") {
      devices.disconnect(device);
      refreshDecisions();
      res.setHeader("Set-Cookie", devices.cookie("", !!origin));
      return json(200);
    }
    if (syncWorkspaces) {
      try {
        await refresh();
      } catch {
        return fail(503, "Could not refresh PC workspaces.");
      }
      if (!devices.active(device)) return fail(401, "Pair this device.");
    }
    if (!post && pathname === "/api/decisions") {
      res.writeHead(200, { "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
      const stream = { device };
      streams.set(res, stream);
      const heartbeat = setInterval(() => {
        if (!devices.active(device)) res.end();
        else if (!res.write("\n")) res.destroy();
      }, 25000);
      res.on("close", () => {
        clearInterval(heartbeat);
        streams.delete(res);
      });
      return sendDecisions(res, stream);
    }
    if (!post && pathname === "/api/chats") {
      const list = [...registry.values()].map(w => chats.summary(w, device));
      return json(200, { chats: list.sort((a, b) => b.updatedAt - a.updatedAt) });
    }
    const match = /^\/api\/chats\/([\w-]+)(\/read)?$/.exec(pathname);
    const workspace = registry.get(match?.[1]);
    if (!workspace) return fail(404, "Workspace not found.");
    if (match[2]) {
      if (!post || !Number.isSafeInteger(body.through)) return fail(400, "Expected the last visible reply.");
      chats.read(workspace.id, device, body.through);
      refreshDecisions();
      return json(200);
    }
    if (!post) {
      const before = Number(searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
      if (!Number.isSafeInteger(before) || before < 1) return fail(400, "Invalid page.");
      const thread = chats.thread(workspace, before);
      if (coordinator && workspace.desktop) {
        thread.desktop = true;
        thread.target = coordinator.focus(workspace.id, device)?.target?.title;
      }
      return json(200, thread);
    }
    const { requestId, message } = body;
    if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId) ||
        typeof message !== "string" || !message.trim() || message.length > 8000)
      return fail(400, "Send a message of up to 8,000 characters.");
    const turn = chats.begin(workspace.id, requestId, message);
    if (!turn) return fail(409, "Check the current reply before sending another message.");
    if (!turn.duplicate) {
      refreshDecisions();
      const respond = coordinator ? (w, input) => coordinator.answer(w, input, device, turn.id) : ask;
      const job = chats.answer(workspace, turn.id, message, respond)
        .then(refreshDecisions)
        .catch(() => console.error("Could not save the result of a workspace turn."))
        .finally(() => active.delete(job));
      active.add(job);
    }
    json(202, { id: turn.id });
  }

  const respond = (req, res) => handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Could not complete the request. Check the chat before retrying." }));
  });
  const server = pc ? createHttpsServer(pc.tls, respond) : createServer(respond);
  if (pc) {
    server.prependListener("connection", socket => {
      if (socket.remoteAddress !== pc.phone && socket.remoteAddress !== pc.host) socket.destroy();
    });
  }
  return {
    db: chats.db,
    pair: () => pair(home),
    get port() { return server.address().port; },
    listen(port) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Expected a TCP port.");
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, pc?.host ?? "127.0.0.1", () => {
          site = origin || `http://127.0.0.1:${server.address().port}`;
          if (coordinator?.transport.activity) {
            let polling;
            monitor = setInterval(() => {
              if (polling) return;
              polling = observeDesktop().catch(() => console.error("Could not check desktop alerts. Retrying."))
                .finally(() => { active.delete(polling); polling = undefined; });
              active.add(polling);
            }, 4000);
          }
          resolve(site);
        });
      });
    },
    async close() {
      clearInterval(monitor);
      for (const res of streams.keys()) res.end();
      await new Promise(resolve => server.close(resolve));
      await Promise.all(active);
      chats.db.close();
    },
  };
}

if (import.meta.main) {
  const home = process.env.HERDR_MOBILE_HOME || join(homedir(), ".herdr-mobile");
  if (!isAbsolute(home)) throw Error("Set an absolute mobile home outside the checkout.");
  if (process.argv[2] === "pair") {
    console.log(`One-time pairing code (10 minutes): ${pair(home)}`);
  } else {
    const config = join(home, "config.json");
    const { workspaces, origin, port = 4317 } = JSON.parse(readFileSync(config, "utf8"));
    const app = createMobile({ home, workspaces, origin });
    console.log(`Herdr Mobile: ${await app.listen(port)}`);
    console.log("Run node server.mjs pair on the host to pair a device.");
  }
}
