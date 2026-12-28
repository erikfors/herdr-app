import { randomBytes } from "node:crypto";

const pending = `workspace = $workspace AND expires > $now AND turn = (
  SELECT CASE WHEN state = 'done' AND waiting = 1 THEN id END
  FROM turns WHERE workspace = $workspace AND state <> 'working'
    AND (requestId NOT LIKE 'desktop:%' OR requestId LIKE 'desktop:decision:%')
  ORDER BY id DESC LIMIT 1
)`;

export class Decisions {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS pending_decisions (
      workspace TEXT PRIMARY KEY, device TEXT NOT NULL, turn INTEGER NOT NULL,
      code TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL
    )`);
  }

  request(workspace, device, turn, { target, action, recommendation, tradeoff, question }) {
    const code = randomBytes(4).toString("hex").toUpperCase();
    this.db.prepare(`INSERT OR REPLACE INTO pending_decisions
      (workspace, device, turn, code, expires, payload) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(workspace, device, turn, code, Date.now() + 600000, JSON.stringify({ target, action }));
    return {
      reply: (question ? `${target.title}: ${question}\n\nMessage to send:\n` : `Send this message to ${target.title}?\n\n`) +
        `${action}\n\nRecommendation: ${recommendation}\n` +
        `Tradeoff: ${tradeoff}\n\nApprove ${code} or Deny ${code} within 10 minutes. ` +
        "Approval only sends this message. It grants no CLI permissions.",
      needsDecision: true,
    };
  }

  take(workspace, device, message) {
    const text = message.trim();
    if (!/^(?:approve|deny)\b|^yes[.!]?$/i.test(text)) return null;
    const args = { workspace, now: Date.now() };
    if (/^yes[.!]?$/i.test(text) && !this.db.prepare(`SELECT 1 FROM pending_decisions
      WHERE workspace = ? AND turn = (SELECT max(id) FROM turns WHERE workspace = ?
        AND state <> 'working' AND (requestId NOT LIKE 'desktop:%' OR requestId LIKE 'desktop:decision:%'))`).get(workspace, workspace)) return null;
    const command = /^(approve|deny)[ \t]+([a-f0-9]+)$/i.exec(text);
    if (command) {
      const row = this.db.prepare(`DELETE FROM pending_decisions
        WHERE ${pending} AND device = $device AND code = $code RETURNING payload`)
        .get({ ...args, device, code: command[2].toUpperCase() });
      if (row) {
        if (command[1].toLowerCase() === "deny") return { reply: "Denied. Nothing sent.", needsDecision: false };
        return { approved: JSON.parse(row.payload) };
      }
    }

    // The retry prompt becomes the latest waiting turn without renewing the code.
    const retry = this.db.prepare(`UPDATE pending_decisions
      SET turn = (SELECT max(id) FROM turns WHERE workspace = $workspace) WHERE ${pending}`).run(args);
    return retry.changes
      ? { reply: "Nothing sent. Use the latest Approve or Deny code on the original device.", needsDecision: true }
      : { reply: "Nothing sent. The decision expired or is no longer pending.", needsDecision: false };
  }
}
