# Launch profile service (#35, #34 and #33; integration verification pending)

No UI or dispatch is activated. Consumers import
`describeLaunchProfile` and `prepareProfileLaunch` from the Conversations mod's
`profile-service.js`. Its singleton composes the state reader and sole feature
writer with the native shared store; #34 owns connection discovery/intent.
Describe and prepare remain read-only: neither installs, creates a runtime
session or sends a prompt.

## Connections: metadata and isolated intent

The same captured-target helper runs only help/version, `mcp list --json`
and `plugin list --json` for connection discovery. Installed help must prove
each list command and session flag separately. CLI help describes listing
configured metadata from User, Workspace, Plugin and Builtin sources, not
connecting to servers. Hooks execute on session lifecycle events; extensions
start in sessions or on tool/canvas/command use. These list operations create
no session and invoke none of those extension surfaces.
Sources: installed Copilot 1.0.124 `mcp list --help`, `plugin list --help`,
`help hooks`, `help extensions`, `help mcp`; and the
[CLI MCP guide](https://docs.github.com/copilot/how-tos/copilot-cli/use-mcp-servers).
Actual bounded verification found three MCP entries (two builtin, one user)
and three plugins; no account/configuration values were printed.

Raw list output stays inside the bounded target helper. Only a whitelist of
safe names, opaque source/name hashes and configuration booleans leaves it.
No server command, arguments, URL, environment, plugin path or raw source
configuration is returned. Unknown/unsafe rows make the category unknown,
not empty. Malformed/failed categories do not erase another category's success.

`capabilities.mcp` and `.plugins` carry `{status,source,scope,revision,entries,counts}`.
Rows carry `{id,name,source,enabled,restriction,availability,connectivity,control,actions}`.
`enabled:null` means unknown configured state. `connectivity:"unknown"` and
`counts.healthy:null` are deliberate: listing and creation prove no health.
Counts distinguish detected, configuredEnabled, configuredDisabled and unknown;
unready category totals are null. Source is user/workspace/plugin/builtin/unknown.
Plugin rows are informational (`control:"unsupported"`), never session toggles.

Connection draft/snapshot shape:

```js
null // runtime inheritance, including independently remembered inheritance
// or
({
  mcp: { enabled: ["opaque-id"], disabled: ["another-opaque-id"] },
  builtins: null, // or "disabled": --disable-builtin-mcps
  plugins: { enabled: [], disabled: [] } // nonempty rejected: isolation unproven
})
```

Only IDs enter intent; preparation resolves exact detected names into literal
`--enable-mcp-server` / `--disable-mcp-server` arguments. Case-folded collisions
are rejected, even when the CLI might choose an exact match. Enable/disable
overlap and built-in enable/disable conflicts are errors. Existing connection
flags/config/plugin-directory presets require inheritance, not guessed merging.
`--additional-mcp-config` **augments** configuration: it is never generated as
an allowlist or used to implement selection. Broader config-directory presets
remain unchanged/unsupported for metadata customization.
For `--config-dir <value>` and `--config-dir=<value>`, model customization
is also unsupported: the catalog transport does not represent that alternate
account configuration. Inherited models, unchanged native presets and
help-proven default Autopilot remain available; no other runtime home is read.

Installed listing does not expose a managed-policy verdict. Actual rows retain
`restriction:"unknown"`. Installed Copilot 1.0.124 help explicitly documents
`--enable-mcp-server` as enabling a server **disabled in settings for this run
only; nothing is persisted**, not merely selecting a registry entry.
Detected launch-only rows may request enabling with that proven flag when policy
is unknown or allowed; `actions.enable` is offered for disabled/unknown configured
state, not already-enabled rows. The description and prepared snapshot expose
`connectionProvenance:{[opaqueId]:"requested-policy-unverified"}` for selected
unknown-policy requests (`requested-policy-allowed` when known allowed).
This is requested intent, not policy clearance or effective connectivity.

The [GitHub policy evaluation rules](https://docs.github.com/en/copilot/how-tos/administer-copilot/manage-mcp-usage/configure-enterprise-allowlist#evaluation-rules)
leave allowlist/denylist enforcement with the native client. Installed `help mcp`
also documents blocking on organization policy and fail-closed policy retrieval.
Preparation adds no permission, registry or policy override. Name-based disabling
and disabling built-ins likewise use only help-proven session flags.
Known required/blocked restrictions are rejected, not silently overridden;
unknown policy and `healthy:null` remain unknown after preparation.
No persistent MCP/plugin enable command,
config/home change, extension installation or live-session control exists here.
Changed target, agent/runtime identity or MCP revision invalidates old choices.
Stale remembered IDs remain visible with a field issue until explicitly changed.

## Metadata transport and bounded verification

The shipped `copilot-metadata.js` helper is passed as a literal argument to
target `exec("node", ["-e", script, request], {on, cwd, timeout:20000})`.
It uses only Node built-ins, not development `node_modules`. Node must already
exist on the target. Missing Node or an unsupported wrapper leaves unchanged
installed-preset launching available, with explicit customization unsupported.
Custom `.cmd`/`.ps1` wrappers are never assumed equivalent to a neighboring
Copilot executable. For the recognized local `pstack` PowerShell preset,
Herdr checks `--help` with the preset's own Node and Copilot `npm-loader.js`.
If `--mode` lists both `interactive` and `autopilot`, New chat adds the
selected mode inside the PowerShell command. The preset still owns the
profile, agent, model, reasoning and connections. Other wrappers inherit.
Linux musl/native package availability is unverified.
Explicit relative executables resolve against the captured launch folder;
a missing explicit executable stays unavailable instead of falling back to
PATH. Bare `copilot` commands retain PATH lookup.
No runtime home/environment replacement, credential reading or settings edit.
All target executions retain the captured machine and effective folder.

Source: [Microsoft SDK, revision
3132daea73787cd9eee78ef9cfe529db8263e1c4](https://github.com/microsoft/copilot-sdk/tree/3132daea73787cd9eee78ef9cfe529db8263e1c4).
`nodejs/src/client.ts` documents `listModels`, calls `models.list` without
creating a session, and starts an owned CLI using `--headless --stdio
--no-auto-update`. `verifyProtocolVersion` uses `connect`.
`nodejs/src/generated/rpc.ts` supplies `Model` identity/name/provider/policy and
per-model `supportedReasoningEfforts`; no static model list is used.
The [hook guide](https://github.com/microsoft/copilot-sdk/blob/3132daea73787cd9eee78ef9cfe529db8263e1c4/docs/features/hooks.md)
defines hooks at session creation/resume, prompt and tool lifecycle.
The [MCP guide](https://github.com/microsoft/copilot-sdk/blob/3132daea73787cd9eee78ef9cfe529db8263e1c4/docs/features/mcp.md)
attaches MCP servers to sessions, not model catalog reads.

The helper resolves the configured Copilot executable or the official npm
package's validated native entry (resolved without loading package code), never
a shell command string. It first obtains
`--no-auto-update --help` and `--no-auto-update --version`. Only documented
installed flags enable overrides. For a catalog read it starts its own headless
stdio process, sends only `connect` and `models.list`, requires SDK protocol 4,
rejects runtime callbacks, bounds time/output, and terminates only its child.
No `session.create`, `session.resume`, `session.send`, plugin, hook, install,
configuration or permission RPC is sent. Runtime stderr is discarded.
Authentication remains inside the installed runtime.

Runtime help is cached for at most 15 seconds, bounded to 64 exact
machine/workspace/source-tab/folder/preset/argv keys. Every reuse first checks
the resolved native path and file fingerprint on that target. Catalog reads
require that inspected identity and do not repeat help/version. Preparation
without an explicit model never refreshes the account catalog.

The profile modules and `profile-helpers.js` use same-directory ES imports
and no development dependencies. Node's `scripts\launch-profile-payload.js`
loads that graph directly for the manual persistence proof. For native import
checking, stage the Conversations mod's complete `*.js` module set in one
owned directory, then replace only its `main.js` with
`scripts\profile-native-check\main.js`. The native loader confines imports
to that directory; a partial copy or cross-directory import is not equivalent.

An authorized local metadata read of the shipped helper returned 23 catalog
entries, 21 with advertised reasoning arrays. Only success/count/readiness was
printed, never raw metadata or diagnostics. No inference/session was requested;
the owned headless process exited. Remote runtime support remains target-specific.
Fictional tests are not proof that the installed runtime implements this protocol,
returns the complete actual catalog, or refrains from startup side effects.
Installed extension help says eager extensions start with a session; manifest
extensions start on first tool/canvas/command use. None is requested here.
Native mod, visual behavior and native-creation correlation are separate,
still-open gates. A changed helper still needs its affected verification.

## Consumer contract (version 1)

`describeLaunchProfile({machine:null|string, workspace, sourceTab?, sourcePane?, preset?})`
defaults `preset` to saved Agent then `copilot` (Bob); `shell` means Terminal. Supply a stable
workspace and machine, not the current focus. `sourceTab` pins the workspace
owner's chat-folder override. Optional `sourcePane` is a pane ID from that exact
machine/workspace/tab, captured by the consumer before focus changes (for
example from the opening action's pane target); never substitute a current
pane from another target. The service verifies membership on every capture.
Without that ID it captures the globally focused pane only if it belongs to
the source tab, or the sole pane in that tab. An unfocused split tab without a
source ID or explicit workspace-owner folder fails `unavailable`, rather than
guessing the first pane or silently falling back to the workspace folder.

The workspace owner resolves explicit folders first; otherwise the captured
pane's live cwd supplies the effective `folder`, then the workspace folder if
that pane has no cwd (or the tab has no panes). Empty folder means the target
machine's home. Preparation reuses the captured pane identity regardless of
visible focus, tab selection or a sibling pane becoming focused. Actual
effective-folder changes fail `stale-target`; a removed/moved source pane
fails `unavailable`. When no pane is needed/available, captured `sourcePane`
is null and is not replaced by later focus. Pane IDs, like directories, are
transient context only: retain them with the original description/snapshot in
RAM, never in feature defaults, remembered choices or a serialized snapshot.

Every result is deeply frozen:

- `{ok:true, value}` or `{ok:false, code, message, field, remedy}`.
- Description value: `{target,runtime,capabilities,draft,state,provenance,
  connectionProvenance,issues}`.
  Keep the original description object with its service instance; preparation
  rejects reconstructed descriptions. No serialization or persistence of it.
- `target:{machine,workspace,sourceTab,sourcePane:null|string,preset,folder}`.
- `draft:{model:null|{id,provider:null|string},reasoning:null|string,
  autopilot:null|boolean,connections:null|object}`. Connection shape is above.
  Null means runtime inheritance, never disabled.
  Initial supported Autopilot for Bob and local Pstack is true unless the configured preset already
  supplies `--mode`, `--autopilot` or `--plan`; those inherit with preset
  provenance. Explicit false adds `--mode
  interactive`; true adds `--mode autopilot`. Configured arguments remain
  unchanged except that customized Copilot launches use the exact proven
  native executable instead of re-resolving a bare launcher. They also add the help-proven
  `--no-auto-update`, so startup uses the inspected installed runtime rather
  than replacing it with a downloaded update. Fully inherited presets are
  byte-for-byte unchanged. Existing conflicting flags require inheritance or an explicit
  preset edit elsewhere. Neither mode grants permissions.
- `capabilities.models:{status,source,scope,revision,models}`. Status is `ready`,
  `empty`, `unsupported`, `stale` or `failed`. Ready entries carry
  `{id,provider,label,efforts:null|string[],available,restriction}`.
  Null efforts means unknown; empty means no explicit efforts. Disabled/unknown
  policies remain visible but not selectable. Duplicate CLI IDs are ambiguous
  even across providers because the CLI cannot select a provider separately.
- `capabilities.autopilot` uses `{status,source,scope}`; connection categories
  extend that convention as described above.

The single injected `readState(target)` returns one copied value per read:

```js
{
  status: "missing", // #33: ready / malformed / newer (read-only)
  revisions: {
    modelDefaults: 0, connectionDefaults: 0,
    modelPreference: 0, connectionPreference: 0, intentDefaults: 0
  },
  rememberModel: true,
  nextOrder: 1,
  draft: {}, // saved layers/seeds for model/reasoning/autopilot/connections
  provenance: {}, // field -> runtime/default/app/workspace/remembered
  remembered: { model: {status:"missing"}, connections: {status:"missing"} }
}
```

The reader owns persistence schema validation and saved-layer/seed resolution,
not the UI. Unknown/newer scopes stay read-only. A stale remembered model must
remain in `draft.model` with remembered provenance/status, not disappear into
inheritance. The service surfaces an issue and rejects preparation until the
caller explicitly changes it. Connection intents use only opaque IDs and
supported inheritance/builtin markers; model and connection remembering are
independent.

`prepareProfileLaunch({description,draft,attemptId,order,rememberModel?})`
revalidates target, installed preset/runtime, catalog and revision fences. Caller
supplies unique nonempty attempt identity and positive monotonic order.
The optional model preference is staged; omission inherits the description.
Success value is `{argv,native,snapshot}`:

- `native:{space,folder,argv?}` is input for existing native `tab.new`, not a
  dispatch acknowledgment. Terminal omits `argv`. Pass arrays unchanged to
  native quoting; no shell concatenation or new quoting layer.
- `snapshot:{version:1,attemptId,order,target,intent,runtime,capabilities,
  revisions,rememberModel,connections,connectionProvenance}`. Connections is validated ID-only intent
  (or null inheritance), independently rememberable even when rememberModel is
  false. All are detached immutable copies; no post-await focus/state mutation
  retargets an attempt. No runtime/config bodies enter connection intent.
- The snapshot is **not persistable**: `connectionProvenance`, `runtime.argv`, `runtime.executable` and
  `target.folder` are transient native launch context. #33 must project only
  feature-owned non-secret intent, opaque connection IDs, preferences and
  revision/idempotence fences; never save the raw snapshot.
- #33 owns `saveLaunchDefaults`, `setRememberLastSetup` (model-only compatibility
  name) and `recordSuccessfulProfileLaunch`. Use the exact snapshot with #22's
  positive native correlation. Revision fences do not promise cross-process CAS.
  The service requires #22's native verification; it never manufactures native IDs.

Errors include `stale-target`, `stale-runtime`, `stale-state`,
`stale-capabilities`, `runtime-unavailable`, `preset-conflict`, `unsupported`,
`discovery-failed`, `no-models`, `model-unavailable`, `ambiguous-model`,
`model-required`, `incompatible`, `invalid-request`, `connection-unavailable`,
`ambiguous-connection`, `managed-policy`, `policy-unverified` and `unavailable`.

## Defaults and remembering (#33)

The same service exports all five operations. Keep descriptions and snapshots
with their creating service instance. `createStoredLaunchProfileService(host)`
is the non-GUI test seam: real exported operations with external discovery and
`shared`/`setShared` host effects, not a second file store.

- `saveLaunchDefaults({description,scope,fields?,reset?,expectedRevisions})`:
  scope is `app` (this machine/preset) or `workspace` (also this project).
  `fields` contains only explicitly saved `agent` (preset ID), model, reasoning,
  Autopilot or supported `connections` intent. To save an agent, describe that
  selected preset first; the saved ID must match its captured target. `reset`
  names fields to remove from that scope. Absent
  fields inherit app defaults; explicit null inherits the runtime. Model changes
  validate dependent saved effort. An unrelated save does not capture remembered
  model choices. A completed explicit save survives Cancel.
- `setRememberLastSetup({description,rememberModel,expectedRevisions})`:
  immediate explicit model/reasoning preference/reset only. It clears the old
  model seed, including on re-enable, without clearing connections. Main-form
  checkbox edits instead go into prepare's staged `rememberModel`.
- `recordSuccessfulProfileLaunch({snapshot,native})`: snapshot must be the exact
  object returned by this service's prepare. Native receipt is
  `{source:"native-reconciliation",status:"created",attemptId,machine,workspace,tabId}`.
  #22 must construct it only after positively correlating actual native creation;
  passing guessed focus/title/dispatch IDs with this shape is not proof.
  Supply #22's independent `verifyNativeCreation(snapshot,native)` adapter to
  `createNativeLaunchProfileService`; it must return true only for the native
  owner's positively reconciled identity. Missing/negative verification fails
  closed, even for a matching-looking receipt. The service also matches its
  attempt and target. Native tab identity is opaque. The default singleton
  cannot record until a consumer supplies this native-owned verification via
  its service factory; no correlation is fabricated here.
  Results distinguish `duplicate` from `recorded`, and report each category as
  `recorded`, `stale`, `out-of-order` or `unsupported`. A recording failure is
  `write-failed`; retrying storage never launches another chat.

App then workspace fields form saved defaults. Remembered model/reasoning and
connection intent seed a new draft separately; they do not form another
persistent-default layer. Explicit draft choices remain consumer-owned.
Model remembering defaults on. An eligible success with it off removes the old
model seed. Agent, project and Autopilot never become implicit launch memory.
Memory is scoped to machine/workspace/compatible preset; an unsupported remembered
model stays visible for an explicit correction rather than silently inheriting.
`state.nextOrder` is a persisted lower-bound hint, not an allocation. #22 owns
one synchronous in-process allocator shared by all concurrent drafts, scoped
to machine/workspace/preset. Allocate above both that hint and the last
in-process order; two drafts must never independently reuse the same hint.
When describe omits `preset`, explicit saved app then project Agent selection
seeds it, otherwise Bob (`copilot`). An explicit request preset wins. Agent null
explicitly uses Bob; reset inherits the lower selection. Agent selection uses
separate scope rows and never reinterprets another engine's model/connections.

### Record and fences

Only additive key `erik-conversations.launch-profiles.v1` is written to local
Herdr `shared.json`, even for remote targets:

```js
{schema:1, revision:0, apps:[], workspaces:[]}
```

Entries contain scope identities, explicit `fields`, category `revisions`,
and (workspace only) `rememberModel`, separate `modelSeed`/`connectionSeed`,
`modelOrder`/`connectionOrder`, a `lastOrder` attempt floor (including stale
completions), and at most 64 opaque attempt/tab/order receipts.
No directory, argv, executable, runtime configuration or raw prepared snapshot
is persistable. The reader strictly validates the record. Missing data gets
defaults; malformed or newer schema is preserved read-only.
Optional `agents` holds `{machine,workspace:null|string,agent?:null|string,revision}`
rows. Null workspace means app scope; absent agent is a reset tombstone.

The feature sequence assigns category revisions. Effective revisions are the
maximum app/workspace revision for `modelDefaults`, `connectionDefaults`,
`modelPreference`, `connectionPreference` and `intentDefaults`. The last fences
Autopilot/Agent edits without discarding model/connection seeds; selector-row
revisions also contribute to it. Deliberate
category saves invalidate its old seeds. Model preference changes fence model
memory only. Successful-launch recording checks each category independently,
then monotonic order; duplicate receipts do not write. Consumers must supply
unique attempt IDs and increasing orders for each target scope, across service
reloads. Service calls serialize locally; this is **not cross-process CAS**.

### #22 consumer handoff

Keep the allocator with the native lifecycle owner, not inside each form:

```js
const lastAllocated = new Map(); // shared across #22's concurrently open drafts
function allocateOrder(description) {
  const { machine, workspace, preset } = description.target;
  const key = JSON.stringify([machine, workspace, preset]);
  const order = Math.max(description.state.nextOrder, lastAllocated.get(key) ?? 0) + 1;
  lastAllocated.set(key, order);
  return order;
}
```

For two descriptions with `nextOrder:1`, this allocates 2 then 3, not 1 twice.
#22 also allocates unique attempt IDs. Keep the **original prepared snapshot**
with its creating service instance until positively reconciled native creation,
then pass it unchanged to that instance's recorder and native verifier. After a
reload, serialized/reconstructed snapshots are ineligible: describe and prepare
fresh for future attempts; do not reconstruct an old success or retry native
creation merely to record memory. New allocations still respect the persisted
hint. The revision dictionary is compared by exact field values/key set,
independently of property insertion order.

### Guarded durability and compatibility

Herdr owns atomic/asynchronous persistence. A successful `setShared` call means
accepted in memory, **not synchronous disk flush**; the API exposes no writer
acknowledgment. The verifier checks actual close/reopen using Rust `app_dir`,
`set_shared`, `finish_shared` and a fresh-process `shared` read of the actual
JS-operation payload, then describes it again in JS.
Separate processes first seed unrelated/unpublished/newer keys, then write only
the feature record (explicit edited defaults plus independently remembered
connection intent with model remembering off), then reopen and compare all keys.

Run `scripts\check-launch-profile-store.ps1 -ProfileRoot <fresh-absolute-fictional-profile>`.
It rejects Git ancestors (including ignored paths) and links before file access,
uses the real startup resolver, and checks unchanged Git state. Where a canonical
local guard is installed, also pass `-StorePathGuard <absolute-script>`; this
machine's verification invokes Brain's `Assert-StorePath.ps1`. The portable guard
is checked in; no other developer needs a personal Brain path. The profile must
be owned, fictional, fresh and outside every Git worktree. No GUI is opened.

The normal script suite executes only the actual guard function, not the native
restart proof. Windows verification requires PowerShell 7 (`pwsh`). On other
hosts, missing `pwsh` explicitly skips this check: the guard is not verified
there and its proof remains pending. An available but failing verifier fails
the test rather than claiming a guard pass.

No shipped-schema migration is introduced. Unpublished whole-profile records
and other keys remain untouched. Before a future migration, back up only feature
keys outside Git; verify fictional legacy/newer-schema cases. Rollback restores
only matching feature-owned schema/revision keys, preserving newer and unrelated
data, never a stale whole `shared.json`.
