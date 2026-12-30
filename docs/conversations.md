# Conversations on Windows

Fork baseline: `11ca88ff7f968cf7bb6503b9707893ebb7b53bef`, Ghostty
`291fd050b9e9c293c8adb6a140742649b7e42d3a`. The UI uses the locked
mod API. The Rust change registers the layout and selects it on first use.

Build the fork with `just build` (Rust 1.95.0 MSVC, Zig 0.16.0 and
the locked Ghostty submodule). Use a new PowerShell window, a compatible
`hc` on PATH and **new** directories for a muted trial:

```powershell
$trial = Join-Path $env:TEMP ("conversations-" + [guid]::NewGuid().ToString("N"))
$env:HERDR_APP_HOME = Join-Path $trial "app"
$env:XDG_STATE_HOME = Join-Path $trial "state"
$env:XDG_CONFIG_HOME = Join-Path $trial "config"
$env:HC_SESSION = "cv" + [guid]::NewGuid().ToString("N").Substring(0,10)
"HC_SOCKET","HC_TERMINAL_ID","HC_TERMINAL_SOCKET","HC_SCOPE" | ForEach-Object {
    Remove-Item "Env:$_" -ErrorAction SilentlyContinue
}
$env:HERDR_APP_NO_SOUND = "1"
$app = (Resolve-Path .\target\debug\herdr-app.exe).Path
Start-Process $app
```

Keep this shell for commands. Fresh homes start in Conversations. For an
existing home, select Conversations in Settings or use
`& $app do layout.switch --name erik-conversations`. It doesn't close terminals.
Isolation separates Herdr state, not agent accounts or permissions.

### Try the UI without compiling Rust

With a compatible Windows app and `hc` already available, use the trial
environment above, replacing the `$app` assignment with the full path of
the existing executable. Start it once, finish welcome and keep that
isolated window open. From the fork root in the same PowerShell, use
these **fresh trial only** steps. They create personal copies, not edits
to installed defaults:

```powershell
$mod = Join-Path $env:HERDR_APP_HOME "mods\erik-conversations"
$layout = Join-Path $env:HERDR_APP_HOME "layouts\erik-conversations.json"
if ((Test-Path $mod) -or (Test-Path $layout)) { throw "Use a fresh trial home" }
Copy-Item .\defaults\mods\erik-conversations $mod -Recurse
Copy-Item .\defaults\layouts\erik-conversations.json $layout
& $app check $mod
& $app do layout.switch --name erik-conversations
```

This uses the installed version of Files: on stock 0.1.21 it remembers
the preview while open, not across restarts. The fork build includes the
opt-in restore behavior and automatic fresh-home selection.

### Controls

Use **+ Create workspace** to choose **This computer** (the default) or a
registered machine. Switching machines clears the folder. Enter a name and
an optional absolute path on the selected machine. **Browse** only opens
local folders. Leave the folder blank to start in that machine's home.
If the selected machine disconnects, creation stops instead of running locally.
To leave a job running overnight, start it on the remote machine and close
only the desktop window. Reopen the same workspace to check the job.

Every workspace has a collapsible **Base** tab above its chats. It holds the
workspace's terminal, which is never counted as a chat and can't be closed, and
each agent you open from **Agents**, which can be closed or dragged to another tab. A new
workspace starts with only it, and closing a workspace's last chat leaves it instead of opening another
chat. If its shell exits while chats remain, the terminal opens again; exiting
it when it is the workspace's only tab still closes the workspace.
Right-click a workspace for a pointer-anchored menu without selecting it:
Rename, Workspace path, Hide or Remove. Hide keeps sessions running.
Herdr Mobile follows this desktop's visibility only when the PC service
runs with `--sync-workspaces`. **Hidden workspaces** shows
the count and attention reports; open it to restore workspaces after a restart.
Remove uses Herdr's confirmation dialog, stops that workspace's terminals and
removes it across connected clients. It never deletes project files or saved
agent history.

**Workspace path** in the top bar, or **Workspace and chat paths** under
**Edit chat**, edits the default for future launches. A chat's optional override
applies to new chats launched from that chat; leaving it blank inherits the
workspace default. The current live folder is displayed separately. Paths must
be absolute directories accessible on the workspace's machine; remote paths
are checked remotely, not with the local picker. Clearing a workspace root
makes future launches start at that machine's home. These controls never send
`cd`, restart a live agent or reload its instructions, model or MCP servers.
Existing workspaces retain native folder-following behavior until a root is
explicitly saved.

**+ New chat** retains its working Bob/Copilot, Clanker/Hermes and Terminal choices
while no profile adapter is connected. It snapshots the source workspace/folder
when opened and does not steal focus after asynchronous agent checks. This legacy
route creates ordinary native tabs without draft names or launch-state writes.
Inherited folder arguments remain omitted, preserving native follow/home fallback
even if the captured path disappears. Explicit roots/overrides remain explicit.
If the native inherited context has changed or cannot be verified (for example,
an inactive split with different pane folders), creation is safely gated: reopen
New chat from the intended context. It never silently pins a different path.

**+ New chat** opens a small window beside the chat list (never on top of it):
Title, Agent and project, Model, Reasoning, Remember model, one line of
connection counts (names on hover), then Advanced settings, Cancel and Start
chat. **Advanced settings** opens as its own small window beside it (over it
when there is no room, never over the chat list), on the first click. Esc or clicking + New chat again closes them.

Right-click a chat for a Windows-style menu: Rename, Edit chat…, New tab…,
Mark unread | MCP servers… | Stop…, Force stop… | Close…. Greyed items explain
why on hover. **Close**, **Stop** and **Force stop** ask once in a small dialog
and act on the chat and its subagents; see `docs/chat-tree-controls.md`.
**MCP servers…** lists the chat's MCP servers and plugins with On/Off.
The sidebar also takes the mod commands `erik-conversations.new-chat`,
`.advanced`, `.chat-menu`, `.close-chat`, `.stop-chat`, `.force-stop-chat`
and `.mcp`, acting on the selected chat (bindable to keys, and used for tests).

The setup window uses the canonical profile adapter and follows the
[current owner requirements](https://github.com/erikfors/herdr-app/issues/15#issuecomment-7826068480):
optional title first, then a read-only agent/project row with the existing project
on the right. Setup has **no working-folder fields or controls**; captured workspace
inheritance remains internal and existing path management stays outside setup.
Cancel before dispatch creates nothing. A launch targets
the original workspace even after focus moves; it does not select over newer focus.
An unresolved dispatch is not retried automatically, including after reload.
Unnamed chats return to the neutral chat label unless the separately gated
display-title policy below is explicitly composed.

`native-chat-launch.js` connects the shared profile service and UI binding at
Conversations initialization. Setup uses supplied argv, defaults, provenance and
runtime settings. The legacy v0 lifecycle remains an isolated compatibility seam.

The merged producer source at `1ddc7cd21f58038b618455e64cb0c922ebc38de8`
supplies all five profile operations,
independent model/connection memory and stable source-pane capture; the historical
global-focus capture and missing #33/#34 implementation gates are resolved.
Its reviewed repair includes `profile-helpers.js`; keep the complete same-directory
JavaScript graph when staging fixtures. Relative-executable and alternate-config
catalog behavior follow `docs/launch-profiles.md`, not a consumer-side resolver.
The native consumer retains its captured folder policy: explicit workspace/chat
folders are validated and passed; inherited folders stay omitted after a drift
check, preserving native follow/home fallback. Preparation still verifies the
original source context; a prepared/captured folder mismatch requires reopening
setup, including after a discovery refresh. Correlation names remain immutable native names;
additive `erik-conversations.chat-name.v1.*` records supply requested/neutral
display labels, with native manual names taking precedence. This avoids a queued
cleanup rename racing a manual rename. Remembrance requires the original prepared
snapshot plus positively correlated new tab and live terminal identities.
No resolver, core API or permission bypass is added.
The menu's MCP servers… list is read-only; changes for new chats go through
Advanced settings.
The conditional native-input proposal is on
[#15](https://github.com/erikfors/herdr-app/issues/15#issuecomment-7828718984);
it is not implemented and is separate from the shared validation freeze.

The `settingsBinding` option on `configureChatLauncher` supplies a
UI projection, not a second profile contract. `describe(captured, edits)` returns
presentation fields (`value`, `label`, `state`, `options`), connection categories
(`state`, `items`, `message`) and visible warnings. Each connection item describes
its selected intent, source, status, editability and restriction message.
`saveProjectDefaults(captured, edits, fields)` handles an explicit save and returns
the agreed success/error envelope. The
projection never discovers models, builds argv or writes profile state itself.
Native composition enables dispatch explicitly; projection-only fixtures remain
unable to launch.
The older v0 lifecycle fixture path remains separate.

`createChatProfileBinding(service)` in `chat-profile-binding.js` is the opt-in
canonical v1 bridge, not another engine, editor or store. It has no native imports
or dispatch. Each open draft/editor privately retains its original service
description; stale, failed, superseded and closed owners cannot authorize new
preparations or saves. The initial request omits preset so saved Agent selection
can seed it. Model UI keys map through supplied option intents, never parsed IDs;
explicit null reasoning, Autopilot and connection inheritance remain null.

The bridge's `describe(captured, edits, owner?)` supplies the existing projection.
`prepareLaunch(captured, edits, owner?)` returns the producer's original prepared
value unchanged, including Terminal's omitted native argv. The native consumer
applies the inherited-versus-explicit folder policy above. One synchronous allocator shared by bridge instances stays above
both persisted `nextOrder` and the last process allocation per machine/project/preset.
The caller retains that prepared snapshot with its creating bridge in RAM.
`recordSuccessfulProfileLaunch` delegates unchanged to that service; only the
native owner can supply verified creation. Reconstructed/reloaded proof is rejected.
This bridge does not dispatch, replay or persist a launch snapshot.

`saveProjectDefaults(captured, edits, groups, owner?)` saves only selected supported
groups through the canonical writer; model/reasoning remain opt-in.
`setRememberLastSetup(captured, boolean, owner?)` is an explicit immediate preference
operation, not a checkbox callback. Main-form Remember remains staged until verified
success. Canonical field/message/remedy errors remain actionable.
The optional owner arguments are UI-only, not a producer schema or retention API.
Tagged UI drafts seed saved Remember=false only after an accepted refresh and do
not replace an existing staged choice. The single editor obtains its own accepted
description before writes; Apply refreshes the parent instead of treating a cloned
view as authority. `defaults.fields` is rechecked at save time; an empty list denies
saves, while an absent list retains legacy fixture behavior.

`chat-profile-view.js` is the one pure v1 presentation projection:
`projectChatProfile(description, { draft?, rememberModel? })`. It consumes the
canonical contract at producer `a2d33bd0a1ec72d584093f95efcdea1a30f6ce6b`
(`docs/launch-profiles.md` there), not a v0 fixture schema. Optional `draft` is a
complete staged v1 intent; the projection does not resolve saved layers or merge
profile defaults. Model choice IDs are UI-only serialized identity pairs;
each option's `intent` is the corresponding canonical `{id, provider}` or null.
The eventual binding must map selections through those source options, retain
the original producer description with its service instance separately, and
never pass a cloned view DTO to preparation. Native folder, executable and argv
are excluded from the returned view.

All source-provided model/effort choices remain visible, with restricted,
ambiguous or runtime-unsupported choices unavailable for selection. Null means
runtime inheritance; unknown effort metadata is not an empty supported list.
Discovery failures and stale selections remain visible rather than silently
substituting a model. These are display affordances, not replacement validation:
the producer alone decides whether an actual prepared launch is valid.
Connection categories consume #34's safe entries, opaque IDs and supplied counts.
Configured state and staged enable/disable requests are distinct from policy
clearance and connectivity: unknown policy stays unknown, and health stays null.
The summary counts selected intent and detected entries, flags partial unknowns,
and discloses all detected names/statuses on hover, focus and accessibility labels.
Plugins are not shown in setup (Copilot can only switch a plugin for every chat,
not one); built-in MCPs such as github-mcp-server are listed like any other and
switched by name. Known blocked/required MCP restrictions stay locked.
Failed or incomplete metadata never becomes an empty or healthy catalog.
Advanced shows each listed MCP as an On/Off switch using the source action
permissions; switching back to its configured state drops that request, and
requests for undetected or plugin entries are dropped before launch so
they can never block Start. Each choice's `intent`
is a detached canonical ID-only connection intent; the presentation binding
receives it as `edits.connections`, independently of Remember model. Choice
inheritance removes only that row's override; **Reset**
stages canonical null for the whole connection selection. Conflicting builtin
requests, ambiguous identities and source-reported preset conflicts remain
unavailable; final preparation validation still belongs to the producer.
Unavailable selected IDs remain explicit, labeled unavailable placeholders rather
than invented discoveries. Inherit-only row choices and the global null reset stay
reachable through Advanced even after failed/unsupported discovery; resetting
does not claim the catalog recovered. Model and Reasoning offer no Default or Auto:
setup picks the project's saved default model, else the agent's last-started
model and reasoning (`erik-conversations.last-model.v1`, recorded on every start
and preferred over a per-project remembered pick), else the first available
model with Medium reasoning when offered, and Start always passes that model
explicitly so administrator-managed overrides cannot replace it. Model and
reasoning picks reproject the loaded description without re-reading the agent.
Nothing is cleared merely by opening setup. Start sends only the connection
requests a launch can honor (detected MCPs, built-ins included) and skips the rest
instead of failing; the stored intent is unchanged.
Project-default saving stays unavailable until the real #33 writer binding is connected.
No service import, native binding, persistence operation or production activation
is added by this projection; its current tests use only canonical fictional inputs.

The compact title-first renderer uses current theme tokens and supplied model/
reasoning options. **Remember model** stages model/reasoning intent only.
MCP/plugin summaries count selected intent, not live health; unknown discovery
stays unknown. Names are available on hover, keyboard focus and accessibility labels.

`chat-settings.js` owns the one reusable separate **Advanced settings** dialog.
Its in-memory handoff is tied to the originating draft; it is not a shared-state
store. It edits installed agents, existing projects, supported Autopilot and
editable connection intent. Selecting a project explicitly recaptures native
source/folder context through the existing launcher; moving focus never does.
Apply replaces only that chat draft. Cancel/close discards unsaved edits.
Save project defaults explicitly identifies saved field groups; model/reasoning
is unchecked initially. A successful save is not undone by a later Cancel.
Actual validation, revision fences, remembered categories and durable saves remain
the sole producer's responsibility; fixture callbacks do not prove them.
The legacy `openAdvancedSettings` hook remains available to the old v0 fixture path.

A2's structure, actual-theme styling and compact controls are accepted. Optional
details stay hidden while discovery/restriction/error messages remain visible.
Native visual layout, focus traversal and light/dark proof remain outstanding.
Source publication does not install or activate this UI in a personal setup.
Draft inheritance uses the same captured-context guard and native omission semantics
as the legacy route. Only explicit saved workspace/chat paths undergo mandatory path validation;
an inherited directory disappearing is left to native safe home fallback.

The launcher owns only additive `erik-conversations.chat-launch.v1.*` shared-state
records, scoped by machine/workspace and then correlated native tab identity.
They retain only attempt/correlation/native identities, requested title and status,
never raw profile snapshots, argv, executable or launch folder. The original service
and exact prepared snapshot remain in RAM for that attempt's success operation.
Recognized older draft records drop raw snapshots without treating them as proof.
After a proof-losing reload, only adequate native correlation can confirm creation:
both model and connection remembrance are skipped, staged preferences are not applied,
and one short toast says so. Reload never reprepares or automatically retries a launch.
Feature persistence and order validation belong to #33; no snapshot is manufactured.
Unknown records are preserved and block new attempts rather than being overwritten.
A temporary native name is correlation,
not manual title ownership; after a unique match it becomes the requested title
or the neutral native label. Manual names observed afterwards are preserved.
Correlation cleanup checks the observed native name; the display-only title policy
adds no atomic rename guarantee.
Profile keys remain exclusively owned by the profile adapter.

The mount suite uses fictional in-memory shared-state fixtures. Native `check`
only proves initial module loading/rendering; it does not prove asynchronous native
creation, file save/close/reopen, adapter idempotence or real runtime support.
Before rollout, isolated external-home store-path-guard/reopen evidence and native
two-workspace lifecycle proof remain required. No production store was inspected.
Rollback removes only launcher-owned keys after backing them up outside Git;
it leaves profile/workspace/direct keys, native tabs and unrelated/newer data intact.

### Automatic chat titles

`chat-titles.js` is enabled in production composition by `configureChatTitles(true)`
in `native-chat-launch.js`. It is a mod-internal seam, not a shared API or a runtime
setting. A Copilot chat started with an empty name shows "Chat N" until Copilot
publishes a session title, then shows that title.

Enrollment starts at the launcher's unique new-tab token match and stays armed for
up to 120 seconds while the Copilot process starts and reports. It needs an empty
requested name and the Copilot or local Pstack preset. Arming waits until there is exactly one
terminal pane, one matching workspace/tab/pane/address agent report, and one live
raw terminal, all identifying Copilot. The terminal argv must identify `copilot` or
`github-copilot` (with an optional `.exe`, `.cmd`, `.bat` or `.ps1`) and provide a
positive PID. The app's own Windows wrapper, `pwsh -NoExit -Command "& '<copilot>' ..."`
(how agents start inside the interactive shell), counts when the command it runs is Copilot.
For local `pstack`, the inner PowerShell command must set the profile and skill
budget, clear the two inherited Copilot variables, then run Node with GitHub
Copilot's `npm-loader.js` and the preset flags. New chat may append
`--mode autopilot` or `--mode interactive` to that command. A preset name
alone is not proof.
A foreground process with another PID is accepted only when it is
Copilot itself (Windows' npm shim runs `node .../@github/copilot/npm-loader.js`);
any other foreground program is rejected. The terminal must be absent from the
bounded pre-dispatch snapshot (at most 512 identities). Renaming the tab or closing
it while armed cancels enrollment.

Copilot first sets the title to the raw prompt, then within seconds to a generated
session title, both suffixed with ` - GitHub Copilot`. The sidebar strips the suffix.
While the terminal reports zero completed turns, the title is a preview. The
first eligible title after that, or the first eligible title if the core omits
the turn count, stays fixed across later turns and reloads. Generic
program/status strings, terminal addresses, paths, user@host/SSH/host labels,
correlation markers, control characters and overlong text are ineligible, so a
generic title never replaces a real one. Native `tab.named` always wins (except the
launcher's own pending token, which keeps showing the automatic title); observing a
manual name retires automatic ownership, including after clearing that name. The
title policy issues no `tab.rename`, focus, launch, profile or runtime-setting
command.

Each bounded receipt lives at
`erik-conversations.chat-title.v1.[machine,workspaceId,tabId]` in the existing local
resolved shared store, separate from profile/workspace keys. It retains only
identity/provenance, the initial title, an optional 160-character display title,
and manual/retirement flags, never argv or terminal text. Later launches do not
replace earlier chats' records. Restoration validates the full scope and current
original pane/address/PID; uncertain or unknown/newer records remain untouched.
An observed different origin/process retires that receipt; a missing origin (the
process exited or metadata is temporarily absent) keeps the last title. Process
identity is not an authenticated conversation ID: PID reuse cannot be proved away
by these snapshots. Under the PowerShell wrapper the PID is the shell's (the core
reports that shell as the foreground while Copilot runs), so a Copilot restarted by
hand in the same tab counts as the same origin. It cannot replace a saved title.

Verified against Copilot CLI 1.0.129 in an isolated herdr core: the terminal title
went `GitHub Copilot` → `<prompt> - GitHub Copilot` → `Plan Cat Birthday Party -
GitHub Copilot` about three seconds after the first prompt, and stayed stable across
later prompts. The core reported the npm shim PID with a separate `node.exe`
foreground. The real-mod mount tests replay these shapes with fictional events.

Before any file-backed verification, resolve a fictional home outside Git through
the real `src\mods.rs::app_dir` path and run Brain's
`scripts\Assert-StorePath.ps1 -Path <absolute-shared-path>` **before opening it**. Reject checkout-local paths
even when ignored. Back up feature-owned records outside Git; rollback removes or
restores only known schema-1 `erik-conversations.chat-title.v1.*` records, preserving
unknown/newer records, profile/workspace keys and every native name/session.
No live store, account, agent or GUI probe is authorized by this source.

Click the subagent count below a chat to expand or collapse its status
rows. This does not select the chat. Click a live child terminal to focus
its pane or show it in the parent's pane. Click the parent chat to return.

Local Copilot tasks open in a read-only window. **Back** closes it.
The sidebar uses Node.js and PowerShell 7 to match each live launcher to
its Copilot session lock and working folder. It skips ambiguous matches.
The list refreshes every ten seconds while the window is visible. Only
opening a task loads its messages from `events.jsonl`. The window shows
the last 20 messages, up to 16,000 characters each, without tool output
or reasoning. Remote chats show only live children reported by core.

**+ Tab** creates a colored tab by name.
**Edit chat** (or Shift-click a chat) renames or moves it, including back to
no tab. Native space and tab order determine row order
within each section, and dragging changes them: drag a workspace on the rail
to reorder it within its machine; drag a chat to the top or bottom edge of
another chat to place it there (beside a chat in a tab joins that tab), onto
the middle of a loose chat to name a new tab holding both, onto a tab
header to join it, or onto empty list space to take it out of its tab. Drag a tab
header onto another to reorder tabs. While you drag, the item's name follows the
pointer. Agents in Base keep the window's tab order, so dragging one beside another
moves it. A folded tab is a stack: the lead chat and its counts on one line (press
it to unfold) with two edges peeking below. Base's Terminal is never counted or shown
in its stack; a folded Base with no agents is just its header. Each workspace keeps
one Terminal: a workspace made with Ctrl+Shift+N adopts its first shell tab instead
of opening another, an older unbound "Terminal" is adopted, and idle spare "Terminal"
tabs close. Once a chat has started, its tab takes the chat's title in place of its
"Chat pending" placeholder, so every view shows a real name. Use **Menu** for native commands; Ctrl+Shift+B
toggles Chats. Drag the divider after opening **Documents**.

The bottom strip belongs to the native terminal. The CLI positions its
own prompt. Light green grid and a faint green wash = working, yellow pulse = blocked,
blue = unseen completion or marked unread, red = error. Counts summarize chats, not
processes. Idle and unreported chats (plain terminals) are unmarked;
disconnected sessions show Offline or Connecting. If a New chat, Advanced settings,
MCP servers or Stop window fails to draw, it shows the error with a Close button, and
a setup error inside New chat closes with its ×.

Drag the divider between **Workspaces** and **Agents** up or down.
Conversations and My Workspaces each remember their own split.

**Agents** opens a direct conversation in the current workspace. The
shortcut selects the same native tab by ID even after a rename, rather than
restarting its program. Direct chats open in the workspace's Base tab,
labelled with their agent. Closing one lets its shortcut start a fresh chat.
**Saved chat** means Herdr cannot confirm the matching program in a live
terminal. Selecting it shows the existing tab, even if only a shell remains.
If a launch is pending after a reload, Herdr waits for the original tab.
If the tab is missing or the launch remains unresolved, check Chats first.
**Add agent shortcut** pins another installed preset, not a profile or permission.

## Updating the fork

`origin` is the personal fork; there is no `upstream` remote. To take a
specific change from herdrdev, fetch it by URL and cherry-pick it on a
branch from the fork:
`git fetch https://github.com/herdrdev/herdr-app.git master` then
`git cherry-pick <commit>`. Never merge upstream wholesale: this fork
removed release, update, telemetry, macOS and Linux code. Never update by
editing installed copies. Stock binaries can remove layouts no longer
shipped; use separate homes.

Run `just check` with Bun installed and `& $app check` on each changed
mod folder. In the same trial home before and after rebuilding, compare
`& $app ls` and `& $app status`. Use two spaces and several tabs, rename
and fold a tab, move a chat, and check a waiting report on an inactive
space. Toggle and resize Documents, select a text file and switch spaces.
Reopen against the same trial core: check order, selection, folds, preview
and terminal addresses. Test a missing file and stock fallback. A restored
tab or reused address is not proof of a resumed agent: verify live process
continuity separately. Core loss can restore a shell instead.

Workspace controls live in `workspace-actions.js`; `main.js` only mounts its
panels, filters the rail and supplies launch folders. New launchers must spread
`workspaceLaunchFolder(space, sourceTabId)` into `tab.new` (omitting the tab
uses the active chat). New workspaces bind their root metadata by a unique
initial-tab token when native IDs arrive; reloads reconcile without relaunching.
Herdr closes a workspace with its last tab, so each workspace keeps a shell tab
named Terminal (`workspace-terminal.js`), bound in shared
`erik-conversations.workspace-terminal.[machine,space]`. A new workspace binds
its initial tab; otherwise the view opens one with `tab.new` under a unique
pending name and binds it on a later render (three tries ten seconds apart,
then a minute's pause). Lists, counts and chat commands skip it, so a chat whose terminal ends
cannot take the workspace with it; Close and Force stop on a workspace's only
tab add it first.
Hide/root keys include machine and stable workspace ID. Chat overrides also
include stable tab ID. Keep the `erik-conversations.*` storage namespace when
cloning the mod so existing bindings and visibility choices survive.
