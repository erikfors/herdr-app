import * as desktop from "./desktop.mjs";
import { Decisions } from "./decisions.mjs";
import { sameScope } from "./permissions.mjs";

const decision = reply => ({ reply, needsDecision: true });
const permissionLabel = row => ({ manual: "manual approval", broad: "preapproved, PC confirmation required" }
  [row.permissions?.mode] ?? "permissions unknown");
const label = row => `${row.title} (${row.agent}, ${row.status === "unavailable" && row.activity
  ? `${row.activity.state}, status only` : row.status}${row.session ? ", " + permissionLabel(row) : ""})`;
const list = rows => rows.map((row, i) => `${i + 1}. ${label(row)}`).join("\n");
const tokens = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const consequential = /\b(?:deploy|publish|merge|delete|erase|drop|destroy|purchase|spend|pay|force[- ]?push|grant access|change permissions|production|send (?:an? )?email)\b/i;
const blocker = /\b(?:blocker\s*:|(?:blocked by|need your (?:approval|decision|input)|permission denied|cannot proceed)\b)/i;
const clarify = rows => decision("Which chat? Reply with the full title or number.\n" + list(rows));
const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

function matches(row, query) {
  const words = tokens(`${row.title} ${row.topic} ${row.agent} ${row.agent === "copilot" ? "Bob" : ""} ${row.status}`);
  return tokens(query).every(word => words.includes(word));
}

function workTopic(text) {
  const request = text.replace(/^(?:(?:please|(?:can|could|would) (?:you|we))\s+)+/i, "")
    .replace(/^(what|how|where)['’]s\b/i, "$1 is").replace(/[?!.]+$/, "");
  const subject = request.match(/^(?:what is (?:blocking|holding up|going on with)|where are we (?:on|with)|(?:how|where) (?:is|are)|what about|how about)\s+(.+)$/i)?.[1]
    ?? request.match(/^(?:any |what is the )?(?:updates?|news|progress|status) (?:on|for|of)\s+(.+)$/i)?.[1]
    ?? request.match(/^(?:finish|fix|continue|resume|complete|deploy|publish|merge)\s+(.+)$/i)?.[1]
    ?? request.match(/^(?:is|are)\s+(.+?)\s+(?:ready|done|finished|blocked|working|fixed)(?: yet)?$/i)?.[1];
  if (!subject || /^(?:it|this|that|them|those|things|we|you|now|everything|the rest)\b/i.test(subject)) return;
  const words = tokens(subject.replace(/\s+(?:going|coming along|doing|looking|at|yet|now|please)$/i, "").replace(/^the\s+/i, ""));
  if (words.length) return words;
}

function about(row, words) {
  const topic = tokens(`${row.title} ${row.topic ?? ""}`);
  return words.every(word => topic.includes(word));
}

function whichWork(rows) {
  const names = rows.map(row => row.topic && rows.some(other => other !== row && other.title === row.title)
    ? `${row.title} (${row.topic})` : row.title);
  return decision(`Which part do you mean: ${new Intl.ListFormat("en", { type: "disjunction" }).format(names)}?`);
}

function reminder(text, previous) {
  const match = /\b(?:tell me|let me know|notify me|ping me) when (?:(.+?)\s+)?(?:(?:is |has )?(?:done|finished|ready)|finishes|completes)[.!?]*$/i.exec(text);
  if (!match) return;
  const prefix = text.slice(0, match.index).trim();
  const number = /^(?:(?:number|chat)\s+|#)?(\d+)\b(?:[.:,]|\s+[^,]*,)?$/i.exec(prefix);
  if (!number && prefix && !/^(?:please|can you|could you)$/i.test(prefix)) {
    const named = /\b(?:with|to) (.+?) chat\b/i.exec(prefix);
    if (!named || !previous || tokens(named[1]).filter(word => about(previous, [word])).length < 2) return;
  }
  const subject = (match[1] ?? "").replace(/['’]s$/i, "").replace(/^the /i, "");
  return { kind: "watch", number: number && Number(number[1]),
    topic: /^(?:it|is|this|that|they|that chat)$/i.test(subject) ? [] : tokens(subject) };
}

const terminalKey = row => JSON.stringify([row.space, row.tab, row.activity.address, row.activity.created]);

function report(row, notify) {
  const { title, activity } = row;
  if (activity.state === "done") return { reply: `${title} finished its turn.` };
  if (activity.state === "blocked") return decision(`${title} needs your input on the PC.`);
  if (activity.state === "working") return { reply: `${title} is still working.` +
    (notify ? " I'll notify you when it finishes." : "") };
  return { reply: `${title} is ${activity.state}.` };
}

function intent(text) {
  const switchChat = /^switch to (?:chat )?#?(\d+)[.!]?$/i.exec(text);
  if (switchChat) return { kind: "select", number: Number(switchChat[1]) };
  if (/\b(?:can|could|would) you (?:directly )?(?:(?:talk|speak) (?:directly )?(?:to|with)|contact|message|reach) (?:it|them|that (?:chat|agent|one))(?: directly)?(?: now)?[?.!]*$/i.test(text))
    return { kind: "check", previous: true };
  text = text.replace(/^(?:(?:(?:can|could|would) you|i (?:want|need|would like) you to|please)\s+)+/i, "");
  const selection = /^(?:chat\s+)?#?(\d+)[.,:]?\s+(?:post (?:in|on|to)|send(?: to)?|tell|ask|message) (?:it|them|that chat)[,:]?\s+(.+)$/is.exec(text);
  if (selection) return { kind: "number", number: Number(selection[1]), body: selection[2] };
  const numbered = /^(?:in|on|tell|ask|message|post (?:in|on|to)|send (?:a )?message to) (?:the )?(\d+(?:st|nd|rd|th)?|[a-z]+) (?:one|chat|agent)\b[,:]?\s+(.+)$/is.exec(text);
  if (numbered) {
    const number = Number.parseInt(numbered[1], 10) || ordinals.indexOf(numbered[1].toLowerCase()) + 1;
    const body = numbered[2].replace(/^(?:tell|ask|message) (?:it|them) /i, "");
    if (number && (!/^(in|on) /i.test(text) || body !== numbered[2]))
      return { kind: "number", number, body };
  }
  const post = /^(?:post (?:on|in|to)|send (?:a )?message to) (?:the )?([^:\n]+):\s*(.+)$/is.exec(text);
  if (post) return { kind: "send", query: post[1].replace(/\s+(?:agent|chat)$/i, ""), body: post[2] };
  if (/^(?:is (?:it|that chat) live(?: now)?[?,. ]+(?:(?:can|could|would) you )?)?(?:post|send) (?:it|that|(?:the|that|my) message)(?: now| again)?[?.!]*$/i.test(text) ||
      /\bpost (?:on|in|to)\b.*\b(?:chats?|agents?)\b/i.test(text)) return { kind: "refresh" };
  if (/^(?:list|show|find|which|what)\b/i.test(text) && /\b(?:chats?|agents?)\b/i.test(text)) {
    const query = text.replace(/\b(?:list|show|find|which|what|me|are|my|the|all|desktop|chats?|agents?|working on|about|for|in this workspace)\b/gi, "");
    return { kind: "list", query };
  }
  const address = /^(?:ask|tell|have|message|ping|contact|send|delegate|let|get)\s+/i;
  if (!address.test(text) || /^(?:tell|ask|let|get) me\b/i.test(text)) return;
  const rest = text.replace(address, "");
  if (/^(?:a |an )?(?:new|fresh) (?:agent|delegation)\b/i.test(rest) ||
      /^delegate\b/i.test(text) && !/\b(?:agent|chat|that one)\b/i.test(rest)) return { kind: "lead" };
  if (/^(?:(?:that|the same|that same|this|previous|last) (?:one|agent|chat)|(?:it|them) again)\b/i.test(rest))
    return { kind: "follow" };
  const direct = /^(?:ask|tell|message) (?:it|them)[,:]?\s+(.+)$/is.exec(text);
  if (direct) return { kind: "follow", body: direct[1] };
  if (/^(?:have|get|send|let|delegate)\b/i.test(text) && !/\b(?:agent|chat|bob|copilot)\b/i.test(rest)) return;
  const query = rest.replace(/^the /i, "")
    .split(/\s+(?:what(?:'s|’s)?|why|when|where|whether|how|if|to|finish|complete|fix|continue|report|check|send|do|is|can|please)\b|[:,?]/i)[0]
    .replace(/\b(?:desktop|agent|chat|working on|handling|about|named|called|on)\b/gi, " ").trim();
  return { kind: "send", query };
}

function proposal(reply) {
  try {
    const value = JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    if (["question", "action", "recommendation", "tradeoff"].every(key =>
      typeof value[key] === "string" && value[key].trim() && value[key].length <= 1200)) return value;
  } catch {}
}

export class Coordinator {
  constructor(db, ask, transport = desktop) {
    this.db = db;
    this.ask = ask;
    this.transport = transport;
    this.decisions = new Decisions(db);
    this.approved = new Map();
    this.observed = new Map();
    db.exec(`CREATE TABLE IF NOT EXISTS desktop_focus (
      workspace TEXT, device TEXT, updated INTEGER NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(workspace, device));
      CREATE TABLE IF NOT EXISTS desktop_watches (
        workspace TEXT, terminal TEXT, turn INTEGER NOT NULL, PRIMARY KEY(workspace, terminal));
      CREATE TABLE IF NOT EXISTS desktop_receipts (
        workspace TEXT, terminal TEXT, tracking TEXT NOT NULL, PRIMARY KEY(workspace, terminal),
        FOREIGN KEY(workspace, terminal) REFERENCES desktop_watches ON DELETE CASCADE);
      CREATE TRIGGER IF NOT EXISTS forget_desktop_target AFTER DELETE ON desktop_links BEGIN
        DELETE FROM desktop_watches WHERE workspace = old.workspace;
        DELETE FROM desktop_focus WHERE workspace = old.workspace;
        DELETE FROM pending_decisions WHERE workspace = old.workspace;
      END`);
  }

  focus(id, device) {
    return JSON.parse(this.db.prepare(`SELECT value FROM desktop_focus
      WHERE workspace = ? AND device = ? AND updated > ?`).get(id, device, Date.now() - 86400000)?.value ?? "null");
  }

  async watch(workspace, target, device, receipt) {
    const key = terminalKey(target);
    if (!receipt && target.status === "busy" && target.session && this.transport.running)
      receipt = await this.transport.running(workspace, target).catch(() => null);
    const turn = target.activity.turn;
    const prior = this.db.prepare("SELECT turn FROM desktop_watches WHERE workspace = ? AND terminal = ?")
      .get(workspace.id, key);
    if (prior?.turn !== turn)
      this.db.prepare("INSERT OR REPLACE INTO desktop_watches VALUES (?, ?, ?)").run(workspace.id, key, turn);
    if (receipt) this.db.prepare(`INSERT INTO desktop_receipts VALUES (?, ?, ?)
      ON CONFLICT(workspace, terminal) DO UPDATE SET tracking = excluded.tracking WHERE ?`)
      .run(workspace.id, key, JSON.stringify({ target, device, receipt }), Number(!!receipt.marker));
  }

  async answer(workspace, input, device, turn) {
    const { id } = workspace;
    const text = input.message.trim();
    let request = intent(text);
    if (!workspace.desktop) {
      if (request?.kind === "lead") return this.ask(workspace, input);
      if ((request?.kind === "follow" && !request.body) || request?.kind === "number" || (request && /\b(?:desktop|chats?)\b/i.test(text)))
        return decision(`Desktop access is off for ${workspace.name}. Enable this workspace on the PC? ` +
          "I recommend linking only this workspace. It lets paired devices list chats and message verified Copilot agents.");
      return this.ask(workspace, input);
    }
    const choice = this.decisions.take(id, device, text);
    if (choice?.reply) return choice;
    const focus = this.focus(id, device);
    const remember = value => this.db.prepare("INSERT OR REPLACE INTO desktop_focus VALUES (?, ?, ?, ?)")
      .run(id, device, Date.now(), JSON.stringify(value));
    if (/^back to (?:the )?(?:workspace )?lead[.!]?$/i.test(text)) {
      remember(null);
      return { reply: "You're back with the workspace lead." };
    }
    if (request?.kind === "lead") {
      remember(null);
      return this.ask(workspace, { ...input, pcLead: true });
    }
    let target = choice?.approved?.target;
    let action = choice?.approved?.action ?? request?.body ?? text;
    const listed = focus?.listed ?? focus?.options;
    if (!choice && !request) {
      request = reminder(text, focus?.watch);
      if (focus?.watch && /^(?:what about now|how about now|is it (?:done|finished|ready)(?: yet)?|any updates?)[?.!]*$/i.test(text))
        request = { kind: "status" };
    }
    if (request?.kind === "number" || request?.kind === "select") target = listed?.[request.number - 1];
    if (request?.kind === "select") {
      action = null;
      if (!target) request = { kind: "check" };
    }
    if (!choice && !request && listed && !focus.target) {
      if (focus.options && /^(cancel|neither|none|no)$/i.test(text)) {
        remember(null);
        return { reply: "Cancelled. Nothing sent." };
      }
      const detail = focus.work && tokens(text.replace(/^the\s+|\s+one[.!]?$/gi, ""));
      const selected = listed.filter((row, i) => row.title.toLowerCase() === text.toLowerCase() || String(i + 1) === text ||
        (detail?.length && about(row, detail)));
      if (selected.length === 1) {
        target = selected[0];
        action = focus.action;
      } else if (focus.work) return whichWork(listed);
      else if (focus.options || selected.length) return clarify(listed);
    }
    if (!target && !request) {
      if (focus?.watch && !focus.target)
        return { reply: `${focus.watch.title} is status only. Nothing sent. Say "Back to lead" to talk to the workspace lead.` };
      const topic = focus?.selected ? null : workTopic(text);
      if (topic) request = { kind: "work", topic };
      else if (focus?.target) request = { kind: "follow" };
    }
    if (!target && !request) {
      if (/\b(?:that|same|previous|last) (?:one|chat|agent)\b/i.test(text))
        return decision("Which chat and message? I recommend naming the chat so I don't contact the wrong person.");
      const answer = await this.ask(workspace, { ...input, pcLead: true });
      if (answer.desktop !== "check") return answer;
      request = { kind: "check" };
    }
    let rows;
    try { rows = await this.transport.directory(workspace); }
    catch {
      return decision("I couldn't verify this desktop workspace. Check its PC link? I recommend reconnecting rather than starting a second chat.");
    }
    if (request?.kind === "watch" || request?.kind === "status") {
      const prior = request.number != null ? listed?.[request.number - 1] : focus?.watch ?? focus?.target;
      let found;
      if (request.topic?.length) found = rows.filter(row => about(row, request.topic));
      else if (prior) found = rows.filter(row => row.space === prior.space && row.tab === prior.tab &&
        (prior.activity ? row.activity && terminalKey(row) === terminalKey(prior) : row.title === prior.title));
      else found = request.number == null && rows.length === 1 ? rows : [];
      if (found.length !== 1) {
        remember({ listed: rows });
        return decision(`Which chat should I check? Reply with its number and "tell me when it's done".\n${list(rows)}`);
      }
      const row = found[0];
      if (!row.activity) return { reply: `I can't see ${row.title}'s current status on the PC.` };
      const notify = request.kind === "watch" && ["working", "blocked"].includes(row.activity.state);
      if (notify) await this.watch(workspace, row, device);
      const verified = desktop.sameChat(request.number != null ? prior : focus?.target, row);
      remember({ listed, watch: row, target: verified ? row : undefined,
        selected: verified && desktop.sameChat(focus?.target, row) && focus.selected });
      return report(row, notify);
    }
    if (request?.kind === "work") {
      const found = rows.filter(row => about(row, request.topic));
      if (found.length > 1) {
        remember({ options: found, action, work: true });
        return whichWork(found);
      }
      if (focus?.target && about(focus.target, request.topic) && !desktop.sameChat(focus.target, found[0])) {
        remember(null);
        return decision(`The owner of ${request.topic.join(" ")} changed. Nothing sent. Please confirm who's handling it now.`);
      }
      target = found[0] ?? focus?.target;
      if (!target) {
        remember(null);
        const answer = await this.ask(workspace, { ...input, pcLead: true });
        if (answer.desktop !== "check") return answer;
        return decision("Which part of the project do you mean? I couldn't identify who's working on it.");
      }
    }
    if (request?.kind === "check") {
      target = request.previous && focus?.target;
      if (!target) {
        remember({ listed: rows });
        if (!rows.length) return { reply: "There are no desktop chats in this workspace." };
        const status = rows.some(row => row.status === "live")
          ? "I can message a live desktop chat." : "No desktop chat is ready for a message right now.";
        return { reply: `${status} ${clarify(rows).reply}` };
      }
      action = null;
    }
    if (request?.kind === "list" || request?.kind === "refresh") {
      const found = request.kind === "list" ? rows.filter(row => matches(row, request.query)) : rows;
      remember({ listed: found });
      if (!found.length) return { reply: "No matching desktop chats." };
      if (request.kind === "refresh") return decision("Nothing sent. Use a live chat number and repeat the message, " +
        'for example "Tell the first chat hello".\n' + list(found));
      return { reply: list(found) };
    }
    if (request?.kind === "follow") target = focus?.target;
    if (!target && (request?.kind === "number" || request?.kind === "follow")) {
      if (!rows.length) return { reply: "No desktop chats here. Nothing sent." };
      remember({ options: rows, action });
      const reason = request.kind === "number" ? "I don't have that number from a recent list on this phone."
        : "I have no verified recent agent.";
      return decision(`Nothing sent. ${reason}\nMessage: ${action}\n${clarify(rows).reply}`);
    }
    if (!target) {
      const found = request?.query && tokens(request.query).length ? rows.filter(row => matches(row, request.query)) : [];
      if (found.length !== 1) {
        remember(found.length ? { options: found, action } : null);
        return found.length ? clarify(found) : decision(
          "Which desktop chat? I couldn't identify one. I recommend listing chats first. A new delegation won't have the original context.");
      }
      target = found[0];
    }
    const current = rows.find(row => desktop.sameChat(target, row));
    if (!current || ((choice?.approved || !request || request.kind === "number" || request.kind === "select") && current.turn !== target.turn)) {
      remember(null);
      if (target.reason === "multiple" || rows.some(row => row.tab === target.tab && row.reason === "multiple"))
        return decision(`${target.title} has multiple Copilot sessions open in one terminal. Nothing sent. ` +
          "I recommend keeping only the intended session open in that terminal, then listing chats again. Otherwise I could reach the wrong agent.");
      if (!target.session) return decision(`${label(target)} isn't a verified live agent. Reopen it on the PC? ` +
        "I recommend keeping its context. A new delegation starts separately.");
      return decision(`${target.title} changed. Nothing sent. Check the chat on the PC before trying again?`);
    }
    if (request?.kind !== "follow" && request?.kind !== "check") remember(null);
    const { title } = current;
    if (current.status === "blocked") return this.blocked(workspace, current);
    const busy = current.status === "busy";
    if (busy && current.activity?.state !== "working") return { reply: `${title} is busy. Nothing sent or queued.` };
    if (!busy && current.status !== "live") return decision(`${title} is unavailable. Check it on the PC? Nothing sent.`);
    if (!action) {
      remember({ target: current, listed, selected: true });
      if (busy) {
        await this.watch(workspace, current, device);
        return { reply: `${title} is busy. Type a correction now or wait for the result. Say "Back to lead" to leave this chat.` };
      }
      return { reply: `Yes. I can message ${title}. Just type your replies. Say "Back to lead" to leave this chat.` };
    }

    const permission = current.permissions;
    const link = this.db.prepare("SELECT since FROM desktop_links WHERE workspace = ?");
    const since = link.get(id)?.since;
    const slot = JSON.stringify([id, since, current.tab]);
    const prior = this.approved.get(slot);
    if (!desktop.sameChat(current, prior) || !sameScope(permission, prior?.permissions)) this.approved.delete(slot);
    if (!permission?.scope || !["manual", "broad"].includes(permission.mode))
      return decision(`${title}: permissions unknown. Nothing sent. Check Copilot's permission mode on the PC.`);
    if (choice && !sameScope(target.permissions, permission))
      return decision(`${title}: permissions changed. Nothing sent. Review the task again.`);
    if (!choice && consequential.test(action)) {
      return this.decisions.request(id, device, turn, { target: current, action,
        recommendation: "Confirm the scope with the agent first.", tradeoff: "Waiting delays the work but avoids an irreversible change." });
    }
    if (permission.mode === "broad" && !this.approved.has(slot)) {
      const proposed = structuredClone(current);
      const allowed = await this.transport.confirmOnDesktop?.(workspace, proposed).catch(() => false);
      if (allowed !== true) return decision(`${title} has preapproved tools. The PC did not approve messaging. Nothing sent.`);
      const fresh = await this.transport.directory(workspace).catch(() => []);
      const checked = fresh.find(row => desktop.sameChat(proposed, row));
      if (!checked || link.get(id)?.since !== since || checked.turn !== proposed.turn || checked.status !== proposed.status ||
          !sameScope(checked.permissions, proposed.permissions))
        return decision(`${title} or its permissions changed. Nothing sent.`);
      this.approved.set(slot, proposed);
    }
    let result;
    try { result = await this.transport.deliver(workspace, current, action); }
    catch { result = { status: "uncertain" }; }
    if (result.status === "draft") return decision(`${title} may have a draft. Finish it on the PC? I left it untouched rather than risk overwriting it.`);
    if (result.status === "changed") {
      this.approved.delete(slot);
      return decision(`${title} changed before delivery. Nothing sent. Check the chat on the PC?`);
    }
    if (result.status === "blocked") return this.blocked(workspace, result.target);
    if (result.status !== "answered" && result.status !== "sent") return decision(`I can't confirm an answer from ${title}. Check the desktop chat? ` +
      "I recommend checking before retrying. Another send could duplicate the work.");
    remember({ target: result.target, selected: focus?.selected && desktop.sameChat(focus.target, result.target),
      listed: listed?.map(row => desktop.sameChat(row, result.target) ? result.target : row) });
    if (result.status === "sent") {
      await this.watch(workspace, result.target, device, result.receipt);
      return { reply: `Sent to ${title}.` };
    }
    const next = proposal(result.reply);
    if (next) return this.decisions.request(id, device, turn, { ...next, target: result.target });
    const reply = `${title}: ${result.reply}`;
    if (blocker.test(result.reply))
      return decision(`${reply}\nReview this with the agent? I recommend resolving the blocker first so work doesn't proceed on an assumption.`);
    return { reply, brief: `${input.brief}\n${reply.slice(0, 500)}`.trim().slice(-2000) };
  }

  postAnswer(chats, row, event, reply, tracking, work) {
    const next = proposal(reply);
    const waiting = !!next || blocker.test(reply) || /\?\s*$/.test(reply);
    const kind = waiting ? "decision" : "finished";
    const id = chats.notice(row.workspace, `${kind}:${event}`, `${row.title}: ${reply}`, waiting, work);
    if (id && next && tracking?.receipt.marker) {
      const target = { ...tracking.target, turn: row.activity.turn, status: "live" };
      const prompt = this.decisions.request(row.workspace, tracking.device, id, { ...next, target });
      this.db.prepare("UPDATE turns SET reply = ? WHERE id = ?").run(prompt.reply, id);
    }
    return id;
  }

  async collect(chats, linked, row, item, watch, directories) {
    const { workspace, activity } = row;
    const key = terminalKey(row);
    const since = this.db.prepare("SELECT since FROM desktop_links WHERE workspace = ?");
    const link = since.get(workspace);
    if (!link || linked?.desktop?.space !== row.space) return;
    const version = JSON.stringify([link.since, activity.turn, activity.since]);
    const prior = this.observed.get(key);
    if (!item && prior?.version === version && await prior.unchanged().catch(() => false)) return;
    if (!directories.has(workspace))
      directories.set(workspace, await this.transport.directory(linked, false).catch(() => null));
    const directory = directories.get(workspace);
    if (!directory) return;
    const target = directory.find(t => t.session && t.status === "live" &&
      t.activity && terminalKey(t) === key && t.turn === activity.turn);
    if (!target) return "status";
    const position = this.db.prepare("SELECT position FROM desktop_offsets WHERE workspace = ? AND session = ?")
      .get(workspace, target.session)?.position ?? 0;
    const batch = await this.transport.finals(linked, target, position).catch(() => null);
    if (!batch || since.get(workspace)?.since !== link.since ||
        watch.get(workspace, key)?.tracking !== item?.tracking) return;
    const tracking = item?.tracking && JSON.parse(item.tracking);
    let matched = false;
    for (const answer of batch.answers) {
      const receipt = tracking?.receipt;
      const requested = tracking && desktop.sameChat(tracking.target, target) &&
        (receipt.marker ? answer.markers.includes(receipt.marker) : receipt.active?.origin === answer.origin);
      if (!(answer.at >= link.since)) continue;
      const id = this.postAnswer(chats, row, `${target.session}:${answer.origin}`, answer.reply,
        requested ? tracking : null, answer.work);
      if (id === false) return;
      if (requested || (!tracking && id)) matched = true;
    }
    if (batch.partial) return;
    this.db.prepare("INSERT OR REPLACE INTO desktop_offsets VALUES (?, ?, ?)").run(workspace, target.session, batch.next);
    if (item && matched)
      this.db.prepare("DELETE FROM desktop_watches WHERE workspace = ? AND terminal = ?").run(workspace, key);
    if (batch.unchanged) this.observed.set(key, { version, unchanged: batch.unchanged });
    if (!matched) return "status";
  }

  async observe(chats, rows, registry) {
    const watch = this.db.prepare(`SELECT turn, tracking FROM desktop_watches LEFT JOIN desktop_receipts
      USING(workspace, terminal) WHERE workspace = ? AND terminal = ?`);
    const directories = new Map();
    const active = new Set(rows.map(terminalKey));
    for (const key of this.observed.keys()) if (!active.has(key)) this.observed.delete(key);
    for (const row of rows) {
      const { workspace, activity } = row;
      const key = terminalKey(row);
      if (activity.state === "blocked") {
        chats.notice(workspace, `blocked:${key}:${activity.turn}:${activity.since ?? ""}`, report(row).reply);
        continue;
      }
      chats.resolveBlockers(workspace, key);
      const item = watch.get(workspace, key);
      const tracking = item && JSON.parse(item.tracking);
      const expectsAnswer = tracking && (!this.transport.finals || tracking.receipt.marker);
      if (this.transport.finals) {
        if (!["idle", "done"].includes(activity.state)) continue;
        const result = await this.collect(chats, registry.get(workspace), row, item, watch, directories);
        if (result !== "status" || !item || (!expectsAnswer && activity.state !== "done")) continue;
        const current = watch.get(workspace, key);
        if (current?.turn !== item.turn || current.tracking !== item.tracking) continue;
      }
      if (!item || activity.turn < item.turn || activity.turn === item.turn && activity.state === "working") continue;
      if (expectsAnswer && activity.turn === item.turn && ["idle", "done"].includes(activity.state)) continue;
      let reply;
      if (!this.transport.finals && tracking && activity.turn === item.turn + 1 && ["done", "idle"].includes(activity.state)) {
        reply = await this.transport.completion(registry.get(workspace), tracking.target, tracking.receipt).catch(() => null);
        if (watch.get(workspace, key)?.tracking !== item.tracking) continue;
      }
      const event = `${key}:${item.turn}`;
      if (expectsAnswer && !reply) {
        const error = `${row.title}: I couldn't verify the result. Check the desktop chat before retrying.`;
        if (chats.notice(workspace, `error:${event}`, error, true) === false) continue;
      } else if (reply) {
        if (this.postAnswer(chats, row, event, reply, tracking) === false) continue;
      } else if (activity.state === "done" && activity.turn <= item.turn + 1 &&
          chats.notice(workspace, `finished:${event}`, report(row).reply) === false) continue;
      this.db.prepare("DELETE FROM desktop_watches WHERE workspace = ? AND terminal = ?").run(workspace, key);
    }
  }

  async blocked(workspace, target) {
    const action = await this.transport.blocker?.(workspace, target).catch(() => null);
    return decision(`${target.title} (${target.agent}) is blocked${action ? `: ${action}` : " on the desktop."}\n` +
      "Review the request on the PC? I recommend checking the exact action there. Waiting delays work, but a phone reply cannot grant CLI permission.");
  }
}
