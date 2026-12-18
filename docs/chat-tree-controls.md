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
Captured creation timestamps are checked against every refreshed pre-command
record, including explicit `get` results, and subsequent result reconciliation.
Replacements remain untouched/unknown rather than becoming the captured member.

Stop uses explicit, status-aware `interrupt`; Force stop requires confirmation
and explicitly kills each live member. The warning must explain that panes
or the chat can disappear; there is no retained-transcript guarantee.
Four reconciliation waves, a 20-second total deadline and 256 observed members
bound the operation. Disappearing members require `get` evidence. New children
of previously observed members stay in scope. Results distinguish survivors,
unknowns, failures and discovery gaps from observed stopped members.

## Capability gates

**Automatic native cleanup avoids conditional descendant pane removal.**
Close explicitly kills every captured whole-tab root and recursive descendant
by terminal identity. The native app removes exited/killed terminal panes with
its own membership checks, retaining unrelated terminal/mod panes in mixed
child tabs. A native isolated observer verified that behavior and the shared
document write on reopening the app after the kills.
The confirmed independent-root set stays fixed. New roots entering the tab
after confirmation are preserved and reported as a membership change; only
descendants proven through captured, unchanged ancestry extend the tree.

Core alone retains the layout document while the app is closed; the guide's
“even if Herdr was closed” behavior is reconciliation on reopening, not immediate
core-side document mutation. Native fixture timers must advance for the
app's periodic write to run.

No descendant `pane.close` or `tab.close` is issued. Once terminal cleanup has
left only mod panes in the **confirmed whole root tab**, the existing explicit
`tab.close {id,confirmed:true}` may remove that entire authorized tab.
Its queued acknowledgement is not success: the adapter observes disappearance.
The confirmed mod-only residual root tab also passed the real native
`tab.close` command boundary and persisted removal without losing mixed peers.
New root membership, unavailable layouts, remaining scoped panes/tabs and
unsupported root-close operations remain incomplete. No new core/API is needed
for the demonstrated automatic-cleanup path.

Discovery is an observation, not an atomic tree freeze. Missing retained
ancestors, unresolved parent aliases, offline cores, unsupported responses,
deadline exhaustion and indefinitely spawning descendants remain incomplete.
There is no historical-ancestry query demonstrated for removed ancestors.
Even successful observed controls are not a guarantee against future work.
Post-close descendants, changed machine identity/connection, and newly observed
terminals with unproven membership remain incomplete. Unattributed new roots
are never guessed into a destructive tree; this can conservatively report
incomplete when an unrelated terminal is created during structural cleanup.

## Verification

Focused behavior tests:
`node --test scripts\conversations.test.js scripts\chat-tree-controls.test.js scripts\chat-tree-panel.test.js`.
They use fictional snapshots and exercise cancellation, deep/outliving trees,
machine identity changes, graceful survivors, reconciliation and capability
gates. The installed core's built-in schema was inspected: InterruptResult's
`key` is the stop key (`esc`/`ctrl+c`), **not** a terminal identity.

The separate mounted panel verifies explicit root selection, Force-stop
confirmation, cancellation and visible per-member survivor results.
Mounted-menu integration preserves the reviewed unread/grouping behavior.
The shipped guide describes distinct Stop, Force stop and confirmed whole-tab
Close, with incomplete results rather than a silent fallback.
Menu capture retains reported root creation timestamps, so a reused address
after a core reset cannot replace that captured root during confirmation.
Missing creation metadata is not claimed as an atomic core-generation guard;
subsequent snapshots still pin qualified core/machine identities.

`scripts\chat-tree-native.mjs <core.exe> <app.exe>` creates fresh sibling homes
outside every Git ancestor, clears inherited `HC_*` routing, and removes its
own home after stopping its own isolated core. First native proof passed:
four fake agents were interrupted, then all four were explicitly terminated;
an unrelated fifth agent remained working/live. The visible child carries a
space label, its deeper children outlive their parent, and a fictional mixed
tab preserves the unrelated pane. The adapter module passed native app
checking. The additional `--layout-proof <freshly-built-test.exe>` mode stores
a real native document, then reopens a muted GPUI native test window. It verified
root-tab removal, preservation of an unrelated terminal and a mod in a mixed
child tab, and persistence of the cleaned document.
The widened fixture passed: a fresh active Close ended both independent
roots and their recursive descendants (five members), removed the root tab
and visible child pane through the native app, persisted that layout, and
retained the unrelated terminal/mod panes. The previous broad Close gate is
superseded by this observed path.
The complete production Conversations mod also passed native app checking,
including menu/main glue, unread and grouping imports.
Use only fresh, muted app/core homes outside Git, clear inherited `HC_*`
routing, and never control live user sessions. This candidate awaits the
coordinator's combined suite and independent acceptance review for #29.
