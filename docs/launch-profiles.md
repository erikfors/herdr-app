# Launch profile producer (#35; incomplete)

No UI, storage or dispatch is activated. Consumers import
`describeLaunchProfile` and `prepareProfileLaunch` from the Conversations mod's
`profile-service.js`. `createNativeLaunchProfileService({readState})` is the
single storage integration seam for #33; #34 owns connection discovery/intent.
Neither operation writes, installs, creates a runtime session or sends a prompt.

## Metadata transport and bounded verification

The shipped `copilot-metadata.js` helper is passed as a literal argument to
target `exec("node", ["-e", script, request], {on, cwd, timeout:20000})`.
It uses only Node built-ins, not development `node_modules`. Node must already
exist on the target. Missing Node or an unsupported wrapper leaves unchanged
installed-preset launching available, with explicit customization unsupported.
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
package's validated launcher, never a shell command string. It first obtains
`--no-auto-update --help` and `--no-auto-update --version`. Only documented
installed flags enable overrides. For a catalog read it starts its own headless
stdio process, sends only `connect` and `models.list`, requires SDK protocol 4,
rejects runtime callbacks, bounds time/output, and terminates only its child.
No `session.create`, `session.resume`, `session.send`, plugin, hook, install,
configuration or permission RPC is sent. Runtime stderr is discarded.
Authentication remains inside the installed runtime.

The planned authorized live proof is the same shipped helper's catalog operation,
printing **only** success/count/readiness, never raw metadata or diagnostics.
Fictional tests are not proof that the installed runtime implements this protocol,
returns the complete actual catalog, or refrains from startup side effects.
Until observed/proven, actual discovery acceptance stays open. Native mod,
visual behavior and native-creation correlation are separate, still-open gates.
