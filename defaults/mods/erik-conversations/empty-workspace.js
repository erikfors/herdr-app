import { panes, spaces, run } from "herdr";

// A workspace needs at least one tab, or the app closes it. An empty workspace keeps one
// tab holding only this mod (no terminal); the chat list never shows it as a chat.
const MOD = "erik-conversations";

export function keepWorkspaceEmpty(space) {
  run("tab.new", { space: space.id, mod: MOD, props: { emptyWorkspace: true }, focus: false });
}

export function isEmptyPlaceholder(tab) {
  const own = panes().filter(p => p.tab === tab.id);
  return own.length > 0 && own.every(p => p.terminal == null && p.mod === MOD);
}

export const chatTabs = space => space.tabs.filter(tab => !isEmptyPlaceholder(tab));

// Launch observer: a chat New chat just created ends its workspace's empty state.
export function closeEmptyPlaceholders(launch) {
  const space = spaces().find(s => s.id === launch.workspaceId && (s.machine ?? null) === (launch.machine ?? null));
  if (!space?.tabs.some(tab => tab.id === launch.tab)) return;
  for (const tab of space.tabs)
    if (tab.id !== launch.tab && isEmptyPlaceholder(tab)) run("tab.close", { id: tab.id, confirmed: true });
}
