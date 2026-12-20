import { shared, setShared, machines, run } from "herdr";

const unreadKey = "erik-conversations.unread.v1";
const identity = (space, tab) => JSON.stringify([space.machine ?? null, space.id, tab.id]);
const reminders = () => {
  const value = shared(unreadKey);
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
};

export const isUnread = (space, tab) => reminders()[identity(space, tab)] === true;

export function markUnread(space, tab) {
  setShared(unreadKey, { ...reminders(), [identity(space, tab)]: true });
}

export function openUnreadChat(space, tab) {
  const data = reminders(), key = identity(space, tab);
  if (data[key] === true) {
    delete data[key];
    setShared(unreadKey, data);
  }
  return run("tab.select", { id: tab.id });
}

export function reconcileUnread(all) {
  const data = reminders();
  const keys = Object.keys(data);
  if (!keys.length) return;
  const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name ?? null));
  let changed = false;
  for (const key of keys) {
    let id;
    try { id = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(id) || id.length !== 3 || !ready.has(id[0])) continue;
    const space = all.find(s => (s.machine ?? null) === id[0] && s.id === id[1]);
    if (!space?.tabs.some(t => t.id === id[2])) {
      delete data[key];
      changed = true;
    }
  }
  if (changed) setShared(unreadKey, data);
}
