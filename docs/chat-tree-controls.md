# Recursive chat controls (#29)

`defaults/mods/erik-conversations/tree-controls.js` owns destructive ancestry.
The Conversations `reports()` traversal is for display, not control: pane-owning
children and their descendants must remain in the destructive scope.

The adapter uses `server status --json` for the permanent local core identity,
`machine ls --json` for remote identities, and `ls --all --json` for retained
ancestors. Parent references are qualified through those identities and the
app's normalized live parents. Visible, hidden and outliving children are not
excluded. Stop/Force stop require an explicit captured pane-terminal root.
They never use incidental focus. A machine identity change prevents control
of its replacement.

Stop uses explicit, status-aware `interrupt`; Force stop requires confirmation
and explicitly kills each live member. The warning must explain that panes
or the chat can disappear; there is no retained-transcript guarantee.
Four reconciliation waves, a 20-second total deadline and 256 observed members
bound the operation. Disappearing members require `get` evidence. New children
of previously observed members stay in scope. Results distinguish survivors,
unknowns, failures and discovery gaps from observed stopped members.

## Capability gates

**Close remains blocked before sending any lifecycle or layout command.**
Native `pane.close` accepts only a pane ID, and `tab.close` accepts no expected
membership/document version. They queue work without an awaited result.
Re-reading a mixed tab cannot atomically prevent another client replacing its
pane or adding unrelated work before native close executes. Last-pane/last-tab
delegation and unexposed `closable:false` also prevent reliable cleanup
diagnostics. The adapter must not attempt best-effort destructive cleanup or
claim the whole chat closed. No core/API expansion is part of this ticket.

Discovery is an observation, not an atomic tree freeze. Missing retained
ancestors, unresolved parent aliases, offline cores, unsupported responses,
deadline exhaustion and indefinitely spawning descendants remain incomplete.
There is no historical-ancestry query demonstrated for removed ancestors.
Even successful observed controls are not a guarantee against future work.

## Verification

Focused behavior tests:
`node --test scripts\chat-tree-controls.test.js scripts\chat-tree-panel.test.js`.
They use fictional snapshots and exercise cancellation, deep/outliving trees,
machine identity changes, graceful survivors, reconciliation and capability
gates. The installed core's built-in schema was inspected: InterruptResult's
`key` is the stop key (`esc`/`ctrl+c`), **not** a terminal identity.

The separate mounted panel verifies explicit root selection, Force-stop
confirmation, cancellation and visible per-member survivor results.
Mounted-menu integration and the shipped guide remain serialized behind the
coordinator's grouping/unread integration release.

`scripts\chat-tree-native.mjs <core.exe> <app.exe>` creates fresh sibling homes
outside every Git ancestor, clears inherited `HC_*` routing, and removes its
own home after stopping its own isolated core. First native proof passed:
four fake agents were interrupted, then all four were explicitly terminated;
an unrelated fifth agent remained working/live. The visible child carries a
space label, its deeper children outlive their parent, and a fictional mixed
tab preserves the unrelated pane. The adapter module passed native app
checking; Close sent no operation and reported its capability gate.
This is native **core** lifecycle evidence with fictional app structure,
not proof of mounted native app layout cleanup. Native structural app proof
remains blocked by the Close capability gap.
Use only fresh, muted app/core homes outside Git, clear inherited `HC_*`
routing, and never control live user sessions. This adapter checkpoint is
not completed acceptance for #29.
