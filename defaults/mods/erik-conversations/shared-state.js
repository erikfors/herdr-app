import { machines, shared, setShared } from "herdr";

// Small records this mod keeps in Herdr's shared store, and the checks they share.

// A workspace's key suffix: its machine and ID.
export const spaceScope = space => JSON.stringify([space.machine ?? null, space.id]);

export const machineReady = space => machines().some(m => m.name === (space.machine ?? null) && m.layout === "ready");

// Tabs the user closed on purpose; an agent shortcut whose chat is among them starts fresh.
const closedKey = "erik-conversations.closed-tabs";
export function closedOnPurpose(id) {
  const closed = shared(closedKey);
  return Array.isArray(closed) && closed.includes(id);
}
export function rememberClosed(id) {
  const closed = shared(closedKey);
  setShared(closedKey, [...(Array.isArray(closed) ? closed.filter(t => t !== id) : []), id].slice(-50));
}

// The model and reasoning each agent last started a chat with, across projects.
const lastPickKey = "erik-conversations.last-model.v1";
const validPick = pick => typeof pick?.model?.id === "string" &&
  (pick.model.provider === null || typeof pick.model.provider === "string") &&
  (pick.reasoning === null || typeof pick.reasoning === "string");
export const lastPick = {
  read(preset) {
    const pick = shared(lastPickKey)?.[preset];
    return validPick(pick) ? pick : null;
  },
  write(preset, pick) {
    const all = shared(lastPickKey);
    setShared(lastPickKey, { ...(all && typeof all === "object" && !Array.isArray(all) ? all : {}),
      [preset]: { model: { id: pick.model.id, provider: pick.model.provider ?? null }, reasoning: pick.reasoning ?? null } });
  },
};
