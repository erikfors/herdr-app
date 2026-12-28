import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { get } from "node:https";
import { join } from "node:path";

export function pcBuild() {
  const hash = createHash("sha256");
  for (const name of readdirSync(import.meta.dirname).filter(name => name.endsWith(".mjs")).sort()) {
    const source = readFileSync(join(import.meta.dirname, name), "utf8").replaceAll("\r\n", "\n");
    hash.update(name).update("\0").update(source).update("\0");
  }
  return hash.digest("hex");
}

export async function pcStatus(host, cert, port = 4318) {
  const unknown = { listener: "unknown", build: "unknown", links: "unknown" };
  try {
    const response = await new Promise((resolve, reject) => {
      get({
        host, port, path: "/api/status", ca: cert, rejectUnauthorized: true,
        agent: false, signal: AbortSignal.timeout(3000),
      }, resolve).on("error", reject);
    });
    let body = "";
    for await (const chunk of response) {
      body += chunk;
      if (body.length > 1024) return unknown;
    }
    const data = JSON.parse(body);
    if (response.statusCode === 401 && data?.error === "Pair this device.")
      return { ...unknown, listener: "Herdr PC" };
    if (response.statusCode !== 200 || data?.service !== "herdr-pc") return unknown;
    const identified = typeof data.build === "string" && /^[0-9a-f]{64}$/.test(data.build);
    return {
      listener: "Herdr PC",
      build: identified ? (data.build === pcBuild() ? "current" : "different") : "unknown",
      links: Number.isSafeInteger(data.links) && data.links >= 0 ? data.links : "unknown",
    };
  } catch (error) {
    return error.code === "ECONNREFUSED" ? { ...unknown, listener: "stopped" } : unknown;
  }
}
