# Launch profile producer (#35 and #34; integration incomplete)

No UI, storage or dispatch is activated. Consumers import
`describeLaunchProfile` and `prepareProfileLaunch` from the Conversations mod's
`profile-service.js`. `createNativeLaunchProfileService({readState})` is the
single storage integration seam for #33; #34 owns connection discovery/intent.
Neither operation writes, installs, creates a runtime session or sends a prompt.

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
Copilot executable. Linux musl/native package availability is unverified.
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

`describeLaunchProfile({machine:null|string, workspace, sourceTab?, preset?})`
defaults `preset` to `copilot` (Bob); `shell` means Terminal. Supply a stable
workspace and machine, not the current focus. `sourceTab` pins the workspace
owner's chat-folder override. The workspace owner resolves paths; the service
captures explicit effective `folder`, falling back to that tab's focused pane
cwd then workspace folder, matching native `folder_for`. Empty folder means the
target machine's home.

Every result is deeply frozen:

- `{ok:true, value}` or `{ok:false, code, message, field, remedy}`.
- Description value: `{target,runtime,capabilities,draft,state,provenance,
  connectionProvenance,issues}`.
  Keep the original description object with its service instance; preparation
  rejects reconstructed descriptions. No serialization or persistence of it.
- `target:{machine,workspace,sourceTab,preset,folder}`.
- `draft:{model:null|{id,provider:null|string},reasoning:null|string,
  autopilot:null|boolean,connections:null|object}`. Connection shape is above.
  Null means runtime inheritance, never disabled.
  Initial supported Bob Autopilot is true unless the configured preset already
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
    modelPreference: 0, connectionPreference: 0
  },
  rememberModel: true,
  draft: {}, // #33 resolves saved layers/seeds into model/reasoning/autopilot
  provenance: {}, // field -> runtime/default/app/workspace/remembered
  remembered: { model: {status:"missing"}, connections: {status:"missing"} }
}
```

The reader owns persistence schema validation and saved-layer/seed resolution,
not the UI. Unknown/newer scopes stay read-only. A stale remembered model must
remain in `draft.model` with remembered provenance/status, not disappear into
inheritance. The service surfaces an issue and rejects preparation until the
caller explicitly changes it. Connection intents use only opaque ID arrays;
this ticket neither applies nor implicitly remembers connections.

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
- The snapshot is **not persistable**: `runtime.argv`, `runtime.executable` and
  `target.folder` are transient native launch context. #33 must project only
  feature-owned non-secret intent, opaque connection IDs, preferences and
  revision/idempotence fences; never save the raw snapshot.
- #33 owns `saveLaunchDefaults`, `setRememberLastSetup` (model-only compatibility
  name) and `recordSuccessfulProfileLaunch`. Use the exact snapshot with #22's
  positive native correlation. Revision fences do not promise cross-process CAS.
  This producer does not implement success recording or manufacture native IDs.

Errors include `stale-target`, `stale-runtime`, `stale-state`,
`stale-capabilities`, `runtime-unavailable`, `preset-conflict`, `unsupported`,
`discovery-failed`, `no-models`, `model-unavailable`, `ambiguous-model`,
`model-required`, `incompatible`, `invalid-request`, `connection-unavailable`,
`ambiguous-connection`, `managed-policy`, `policy-unverified` and `unavailable`.
