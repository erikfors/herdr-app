import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

function status(turn) {
  if (!turn) return "idle";
  if (turn.state !== "done") return turn.state;
  return turn.waiting ? "waiting" : "idle";
}

export class Chats {
  constructor(home) {
    this.db = new DatabaseSync(join(home, "mobile.sqlite"));
    this.db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, requestId TEXT NOT NULL,
        message TEXT NOT NULL, createdAt INTEGER NOT NULL, state TEXT NOT NULL,
        reply TEXT, repliedAt INTEGER, brief TEXT, waiting INTEGER,
        UNIQUE(workspace, requestId)
      );
      CREATE INDEX IF NOT EXISTS thread ON turns(workspace, id);
      CREATE UNIQUE INDEX IF NOT EXISTS active ON turns(workspace) WHERE state = 'working';
      UPDATE turns SET state = 'error' WHERE state = 'working';
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS completion_start (
        device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, through INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS start_completion_alerts AFTER INSERT ON devices BEGIN
        INSERT INTO completion_start VALUES (new.id, (SELECT coalesce(max(id), 0) FROM turns));
      END;
      CREATE TABLE IF NOT EXISTS desktop_links (
        workspace TEXT PRIMARY KEY, identity TEXT NOT NULL, since INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS desktop_offsets (
        workspace TEXT REFERENCES desktop_links(workspace) ON DELETE CASCADE,
        session TEXT, position INTEGER NOT NULL, PRIMARY KEY(workspace, session)
      );
      CREATE TABLE IF NOT EXISTS seen (
        device TEXT REFERENCES devices(id) ON DELETE CASCADE, workspace TEXT, through INTEGER,
        PRIMARY KEY(device, workspace)
      );
    `);
  }

  syncLinks(workspaces) {
    const links = new Map(workspaces.map(({ id, desktop, folder }) =>
      [id, JSON.stringify([desktop.space, folder, desktop.copilotHome, desktop.appHome])]));
    for (const { workspace, identity } of this.db.prepare("SELECT * FROM desktop_links").all()) {
      if (links.get(workspace) === identity) links.delete(workspace);
      else this.db.prepare("DELETE FROM desktop_links WHERE workspace = ?").run(workspace);
    }
    for (const [id, identity] of links)
      this.db.prepare("INSERT INTO desktop_links VALUES (?, ?, ?)").run(id, identity, Date.now());
  }

  decisions(device) {
    return this.db.prepare(`SELECT t.workspace AS id, t.id AS turn, t.requestId LIKE 'desktop:finished:%' AS finished FROM turns t
      LEFT JOIN seen s ON s.workspace = t.workspace AND s.device = ?
      WHERE t.id > coalesce(s.through, 0) AND ((finished AND
        t.id > coalesce((SELECT through FROM completion_start WHERE device = ?), 0)) OR (t.waiting = 1 AND
        (t.requestId LIKE 'desktop:blocked:%' OR t.id = (SELECT max(id) FROM turns
          WHERE workspace = t.workspace AND requestId NOT LIKE 'desktop:finished:%'))))
      ORDER BY t.id`).all(device, device).map(({ id, turn, finished }) => finished ? { id, turn, kind: "finished" } : { id, turn });
  }

  resolveBlockers(workspace, terminal) {
    this.db.prepare(`UPDATE turns SET waiting = 0 WHERE workspace = ? AND waiting = 1 AND instr(requestId, ?) = 1`)
      .run(workspace, `desktop:blocked:${terminal}:`);
  }

  notice(workspace, event, reply, waiting = event.startsWith("blocked:"), work = "Desktop update") {
    if (this.db.prepare("SELECT 1 FROM turns WHERE workspace = ? AND state = 'working'").get(workspace)) return false;
    const now = Date.now();
    return this.db.prepare(`INSERT INTO turns(workspace, requestId, message, createdAt, state, reply, repliedAt, waiting)
      VALUES (?, ?, ?, ?, 'done', ?, ?, ?) ON CONFLICT(workspace, requestId) DO NOTHING RETURNING id`)
      .get(workspace, `desktop:${event}`, work || "Desktop update", now, reply, now, Number(waiting))?.id;
  }

  summary({ id, name }, device) {
    const last = this.db.prepare(`SELECT * FROM turns WHERE workspace = ? ORDER BY id DESC LIMIT 1`).get(id);
    const { unread } = this.db.prepare(`SELECT count(*) AS unread FROM turns
      WHERE workspace = ? AND state = 'done' AND id > coalesce(
        (SELECT through FROM seen WHERE device = ? AND workspace = ?), 0)`).get(id, device, id);
    return { id, name, status: status(last), unread, updatedAt: last?.repliedAt ?? last?.createdAt ?? null,
      preview: (last?.reply ?? last?.message ?? "").slice(0, 160) };
  }

  read(workspace, device, through) {
    this.db.prepare(`INSERT INTO seen(device, workspace, through)
      SELECT ?, workspace, id FROM turns WHERE workspace = ? AND id = ? AND state = 'done'
      ON CONFLICT(device, workspace) DO UPDATE SET through = max(through, excluded.through)`)
      .run(device, workspace, through);
  }

  thread({ id, name }, before) {
    const rows = this.db.prepare(`SELECT id, requestId, message, reply, createdAt, repliedAt, state
      FROM turns WHERE workspace = ? AND id < ? ORDER BY id DESC LIMIT 31`).all(id, before);
    const latest = this.db.prepare("SELECT state, waiting FROM turns WHERE workspace = ? ORDER BY id DESC LIMIT 1").get(id);
    return { id, name, status: status(latest), turns: rows.slice(0, 30).reverse(), more: rows.length > 30 };
  }

  begin(workspace, requestId, message) {
    const prior = this.db.prepare("SELECT id, message FROM turns WHERE workspace = ? AND requestId = ?")
      .get(workspace, requestId);
    if (prior) return prior.message === message ? { id: prior.id, duplicate: true } : null;
    const row = this.db.prepare(`INSERT INTO turns(workspace, requestId, message, createdAt, state)
      VALUES (?, ?, ?, ?, 'working') ON CONFLICT DO NOTHING RETURNING id`)
      .get(workspace, requestId, message, Date.now());
    return row;
  }

  async answer(workspace, id, message, ask) {
    try {
      const prior = this.db.prepare(`SELECT message, reply, brief, repliedAt FROM turns
        WHERE workspace = ? AND state = 'done' AND requestId NOT LIKE 'desktop:%' ORDER BY id DESC LIMIT 6`).all(workspace.id);
      const brief = prior[0]?.brief ?? "";
      const recent = [];
      let remaining = 8000;
      for (const { message, reply, repliedAt } of prior) {
        const exchange = { message, reply, at: new Date(repliedAt).toISOString() };
        remaining -= JSON.stringify(exchange).length;
        if (remaining < 0) break;
        recent.unshift(exchange);
      }
      const answer = await ask(workspace, { message, brief, recent });
      if (typeof answer.reply !== "string" || !answer.reply.trim()) throw Error("Missing reply");
      const next = typeof answer.brief === "string" && answer.brief.trim() && answer.brief.length <= 2400
        ? answer.brief : brief;
      const waiting = answer.needsDecision === true || /\?\s*$/.test(answer.reply);
      this.db.prepare(`UPDATE turns SET reply = ?, repliedAt = ?, state = 'done', brief = ?, waiting = ? WHERE id = ?`)
        .run(answer.reply, Date.now(), next, Number(waiting), id);
    } catch {
      this.db.prepare("UPDATE turns SET state = 'error' WHERE id = ?").run(id);
    }
  }
}
