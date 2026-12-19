# Brain-backed Bob: desktop startup baseline

Research date: 2026-12-18.

Part of [Restore Brain-backed Bob in every new Herdr desktop chat](https://github.com/erikfors/herdr-app/issues/51).
Answers the baseline question in [Establish Bob startup requirements and compare the Herdr desktop launch path](https://github.com/erikfors/herdr-app/issues/52).

## Result

Herdr selecting Copilot under a Bob label is not sufficient evidence that the owner's existing Brain-backed experience has started. The documented Brain integration includes instruction discovery, skill discovery and lifecycle hooks, including prompt-time context delivery. These are separate things to verify. [1][2]

The reported regression is not reproduced or diagnosed. This report establishes the expected contract and the next evidence needed, not a repair or an activation claim.

## Verified facts and limits

| Observation | Evidence | What it does not establish |
|---|---|---|
| Bob is a Copilot launch choice and the New Chat default in the inspected source. | Herdr source inspection. [2][3] | Which build, configuration or launch path the owner's current desktop is using. |
| The launch path uses the installed program preset and native terminal dispatch. | Herdr source inspection. [2][4] | That the launched process discovers the intended Brain integration. |
| Brain's documented startup contract includes instructions, skills and lifecycle hooks. | Private first-party integration documentation, reviewed locally. [1] | That those components execute in a particular fresh Herdr chat. |
| Prompt-time context delivery, paused learning, disabled hooks and degraded context are distinct states. | Private first-party operational documentation, reviewed locally. [1] | That an intentional pause is a startup failure, or that partial context means every hook is absent. |
| The available conversation startup context reports a context-cap condition and omitted saved interaction preferences. | Sanitized observation from the current planning session. [5] | Why the cap is exceeded, whether this session was launched by the path under investigation, or whether every new Herdr chat has this condition. |
| A desktop process version was observed, but its correspondence to the inspected working source was not established. | Read-only process metadata inspection. [5] | That the installed app contains the source-level integration under discussion. |

Reading an instruction file or seeing a Bob label therefore cannot serve as the acceptance check. Equally, a degraded-context warning is evidence of incomplete supplied context, not proof that all of Brain failed to load. [1][2][5]

## Safe discovery boundary

No Brain status command was run. Its first-party recovery documentation describes maintenance behavior that can reconcile pending work and dispatch a review; it must not be assumed to be a passive read. No session hooks, model turns, installers, restoration, configuration edits or app restarts were performed for this research. [1][5]

The app checkout had unrelated changes. Research publication uses a separate worktree and branch; it does not publish or overwrite those changes. The report does not freeze the dirty working source into a reproducible installed-app candidate. [5]

## Smallest useful behavioral comparison

The next owner discussion should agree a bounded comparison before anyone runs it:

1. Define one harmless, synthetic fresh-chat request that exercises a documented Bob capability, not just recognition of the name Bob or repetition of instructions.
2. Compare a normal fresh Copilot/Bob launch with a new Herdr-created chat in the same explicitly approved disposable project. Record non-secret runtime, integration and app revisions and relevant configuration provenance without copying settings or credentials.
3. Check startup integration and prompt-time context delivery independently from instruction discovery. Record context omissions and intentional pause state separately from hook failure.
4. Observe only that synthetic request and explicitly scoped diagnostic signals. Do not query or create real personal memories, trigger review cadence deliberately, or run real project work to prove startup.
5. If either chat differs from the intended baseline, use that specific mismatch as the red-capable diagnostic signal. Only then rank and test causes.

This comparison is a proposal, not an already-run test. Fresh-session hooks may change state or dispatch work, and model inference may consume allowance. The owner must approve the actual bounded probe and its stateful effects. An isolated setup must preserve the startup mechanism being tested; a fictional configuration that bypasses it would not prove the real integration.

## Open owner decision

[Agree what proves Bob loads in a new Herdr chat and choose the repair route](https://github.com/erikfors/herdr-app/issues/53) remains open. It must settle the expected behavior, observable proof, deliberately selected non-Copilot runtimes, the permitted comparison, and repair ownership. No implementation or protected-integration change is authorized by this report.

## Sources

1. Private first-party Brain integration, foreground operations and recovery documentation, reviewed locally on the research date. Source contents, local paths and private repository links are intentionally not redistributed. The findings above are sanitized contract summaries, not independently public activation evidence.
2. [Conversations launch and Bob preset selection](https://github.com/erikfors/herdr-app/blob/21be5a7917818cf0e48007a59a3e23e7a98946fb/defaults/mods/erik-conversations/main.js).
3. [New Chat launcher](https://github.com/erikfors/herdr-app/blob/21be5a7917818cf0e48007a59a3e23e7a98946fb/defaults/mods/erik-conversations/chat-launcher.js).
4. [Shipped program presets](https://github.com/erikfors/herdr-app/blob/21be5a7917818cf0e48007a59a3e23e7a98946fb/defaults/programs.json).
5. Bounded local research observations from this planning session. Only non-sensitive conclusions are published here; no transcript, raw context, process inventory or personal data is included. Live startup behavior remains unverified.
