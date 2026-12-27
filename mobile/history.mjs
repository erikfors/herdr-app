import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);

// hc exec transports JSON on stdin. The remote machine only sees sealed turns.
const store = `
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const request = JSON.parse(readFileSync(0, "utf8"));
const db = new DatabaseSync("pc-history.sqlite", { timeout: 5000 });
db.exec("CREATE TABLE IF NOT EXISTS history (source TEXT, id INTEGER, data TEXT NOT NULL, PRIMARY KEY(source,id))");
if (request.put) {
  db.prepare("INSERT OR REPLACE INTO history VALUES (?,?,?)").run(request.source, request.id, request.put);
  console.log(request.id);
} else {
  console.log(JSON.stringify(db.prepare("SELECT id,data FROM history WHERE source=? AND id>? ORDER BY id LIMIT 8")
    .all(request.source, request.after)));
}
db.close();
`;

export function azureStore(machine, key) {
  const source = createHash("sha256").update(key).digest("hex");
  return async request => {
    const task = run("hc.exe", ["exec", "--on", machine, "--cwd", "/home/herdr/.herdr-mobile",
      "--timeout", "20", "-i", "--", "./runtime/bin/node", "-e", store], {
      windowsHide: true, timeout: 25000, maxBuffer: 8 * 1024 * 1024,
    });
    task.child.stdin.on("error", () => task.child.kill());
    task.child.stdin.end(JSON.stringify({ source, ...request }));
    const result = JSON.parse((await task).stdout);
    if (request.put && result !== request.id) throw Error("Azure did not confirm the history write.");
    return result;
  };
}

export class History {
  constructor(db, key, exchange) {
    this.db = db;
    this.key = key;
    this.exchange = exchange;
    db.exec(`
      CREATE TABLE IF NOT EXISTS pending_history (id INTEGER PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS history_begin AFTER INSERT ON turns
        BEGIN INSERT OR IGNORE INTO pending_history VALUES (new.id); END;
      CREATE TRIGGER IF NOT EXISTS history_end AFTER UPDATE OF state ON turns
        BEGIN INSERT OR IGNORE INTO pending_history VALUES (new.id); END;
      CREATE TRIGGER IF NOT EXISTS history_resolved AFTER UPDATE OF waiting ON turns WHEN old.waiting = 1 AND new.waiting = 0
        BEGIN INSERT OR IGNORE INTO pending_history VALUES (new.id); END;
    `);
  }

  async flush() {
    const pending = this.db.prepare("SELECT turns.* FROM turns JOIN pending_history USING(id) ORDER BY id LIMIT 1");
    const sent = this.db.prepare(`DELETE FROM pending_history WHERE id=? AND EXISTS (
      SELECT 1 FROM turns WHERE id=pending_history.id AND state=? AND waiting IS ?)`);
    for (let row; (row = pending.get());) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", this.key, iv);
      cipher.setAAD(Buffer.from(String(row.id)));
      const data = Buffer.concat([iv, cipher.update(JSON.stringify(row)), cipher.final(), cipher.getAuthTag()]);
      await this.exchange({ id: row.id, put: data.toString("base64") });
      // A reply may have arrived while the in-progress turn was uploading.
      sent.run(row.id, row.state, row.waiting);
    }
  }

  async restore() {
    if (this.db.prepare("SELECT 1 FROM turns LIMIT 1").get()) throw Error("Restore needs an empty chat database.");
    const insert = this.db.prepare(`INSERT INTO turns
      (id,workspace,requestId,message,createdAt,state,reply,repliedAt,brief,waiting)
      VALUES ($id,$workspace,$requestId,$message,$createdAt,$state,$reply,$repliedAt,$brief,$waiting)`);
    let after = 0;
    this.db.exec("BEGIN");
    try {
      while (true) {
        const rows = await this.exchange({ after });
        if (!rows.length) break;
        for (const { id, data } of rows) {
          if (id !== after + 1) throw Error("Incomplete Azure history.");
          const bytes = Buffer.from(data, "base64");
          const cipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(0, 12));
          cipher.setAAD(Buffer.from(String(id)));
          cipher.setAuthTag(bytes.subarray(-16));
          const row = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]));
          if (row.state === "working") row.state = "error";
          insert.run(row);
          after = id;
        }
      }
      this.db.exec("DELETE FROM pending_history; COMMIT");
      return after;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
