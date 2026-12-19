import { panes, run } from "herdr";

// A workspace needs at least one tab, or the app closes it. A workspace keeps one tab
// holding only this mod (no terminal) once it has been empty; the chat list never shows
// it, and it stays after new chats start so their ending never closes the workspace.
const MOD = "erik-conversations";

export function keepWorkspaceEmpty(space) {
  run("tab.new", { space: space.id, mod: MOD, props: { emptyWorkspace: true }, focus: false });
}

export function isEmptyPlaceholder(tab) {
  const own = panes().filter(p => p.tab === tab.id);
  return own.length > 0 && own.every(p => p.terminal == null && p.mod === MOD);
}

export const chatTabs = space => space.tabs.filter(tab => !isEmptyPlaceholder(tab));
