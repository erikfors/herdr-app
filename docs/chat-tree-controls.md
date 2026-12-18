# Chat Close, Stop and Force stop

`defaults/mods/erik-conversations/tree-controls.js` acts on one chat: the
terminals in its tab plus every live descendant found through `terminals()`
parent links (subagents, wherever their panes are).

- **Close** ends the subagents (`terminal.kill`, children first), then
  `tab.close {id, confirmed: true}`. If it is the workspace's last tab, a
  fresh tab opens first so the workspace stays.
- **Stop** sends `hc interrupt <address>` to every member, children first.
- **Force stop** runs `terminal.kill` on every member, children first. The
  chat's own terminal ends too, so its tab may close.

Each asks once in a small dialog (`tree-panel.js`): a title, one line, Cancel
and the action. Esc cancels, Enter confirms. Nothing runs when the chat is
already gone or its machine is offline; the dialog says so in one line. Other
offline machines never block a chat.

Tests: `node --test scripts\conversations.test.js`.
