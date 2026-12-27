import { createHash, randomBytes } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const hash = value => createHash("sha256").update(value).digest("hex");
const lifetime = 30 * 24 * 60 * 60;
const pairingFile = home => join(home, "pairing.json");

export function pair(home) {
  const code = randomBytes(12).toString("hex");
  writeFileSync(pairingFile(home), JSON.stringify({ hash: hash(code), until: Date.now() + 600000 }), { mode: 0o600 });
  return code;
}

export class Devices {
  constructor(home, db) {
    this.home = home;
    this.db = db;
    db.prepare("DELETE FROM devices WHERE expires <= ?").run(Date.now());
  }

  connect(code) {
    if (typeof code !== "string") return null;
    const file = pairingFile(this.home);
    let stored;
    try { stored = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
    if (stored.until <= Date.now() || hash(code.trim()) !== stored.hash) return null;
    unlinkSync(file);
    const token = randomBytes(32).toString("hex");
    this.db.prepare("INSERT INTO devices(id, expires) VALUES (?, ?)").run(hash(token), Date.now() + lifetime * 1000);
    return token;
  }

  cookie(token, secure) {
    return `herdr=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? lifetime : 0}${secure ? "; Secure" : ""}`;
  }

  identify(cookie) {
    const token = /(?:^|;\s*)herdr=([0-9a-f]{64})(?:;|$)/.exec(cookie)?.[1];
    return token && this.active(hash(token));
  }

  active(device) {
    return this.db.prepare("SELECT id FROM devices WHERE id = ? AND expires > ?").get(device, Date.now())?.id;
  }

  disconnect(device) {
    this.db.prepare("DELETE FROM devices WHERE id = ?").run(device);
  }
}
