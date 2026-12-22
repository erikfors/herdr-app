# Measure chat CPU on Windows

See [the Windows measurements and repaint counts](results.md) for issue #91.

Use a clean checkout with the history of `1de72ca`, PowerShell 7 and a compatible `hc.exe` on PATH. The load guard uses the English Windows counter `Processor(_Total)\% Processor Time`. Keep the desktop quiet. The trial opens real scratch windows. It uses the app's control socket, not keyboard or pointer input.

## Run the trial

Run these commands at the repository root. Build first, then stop all builds and tests.

```powershell
cargo build --release --locked -p herdr-app --bin herdr-app
Copy-Item target/release/herdr-app.exe target/cpu-release.exe
pwsh -NoProfile -File scripts/chat-cpu/run.ps1 -App ./target/cpu-release.exe -Mode Smoke
pwsh -NoProfile -File scripts/chat-cpu/run.ps1 -App ./target/cpu-release.exe -Mode Measure
```

`Smoke` checks all three setups without recording CPU. `Measure` runs five rounds of 24-second samples. Each round uses these windows in the `erik-conversations` layout:

- One chat reports `idle`, then `working`. During the second sample it prints 230 numbered lines, one every 100 ms. The last second lets the window catch up. The chat returns to `idle` after verification.
- Five idle chats switch to four `working` and one `blocked`. They print no replies. Run this pair twice, once with each badge implementation. Odd rounds run the old badges first. Even rounds run the current badges first.

On a two-monitor system, pass `-SecondMonitor` to every command that launches a trial to open on the non-primary monitor. This option needs PowerShell 7.4 or later and a 96 DPI secondary display. It writes only the scratch home's `window.json`. It checks the trial window's owner, monitor, rectangle and DPI before and during measurement. If placement changes, discard the series and restart. The summary rejects mixed placements.

Every window has its own temporary home, core session and base terminal. The chats are local PowerShell jobs with profiles disabled. They send OSC 7501 reports, then wait on named events. No agent account is involved. The script stops the scratch window and its core. Temporary homes remain under the printed paths in `%TEMP%`.

The same executable runs both sides. The classic side replaces only `signal()` in the scratch Conversations mod with the version before #88. Both sides add a command to read `terminalRows` outside the samples. The command reports which mod ran. The script checks every nonblank line, every tab's reported state and the selected chat. It saves `status`, tab data and `shot` frames beside each result.

`Measure` and `Profile` require a quiet host with an empty processor queue and at most 12 percent CPU before each sample. The guard checks for known build processes and the PowerShell connection diagnostics before each window and during sampling. Pass `-ExcludeProcess <name>` to block another known job by process name. The trial also rejects a change to its process tree, more than one queued thread, average host CPU above 12 percent or a peak above 15 percent. The guard checks roughly once a second. It cannot detect every short job. Discard a run if you know it overlapped other work. No timing checks run in CI.

After a load spike the script discards the whole pair and retries in a fresh session, at most twice. Rejected attempts have no `result.json`. The summary refuses incomplete rounds.

To resume after a failure, pass the first missing pair and the remaining round count. For example, `-FirstRound 2 -StartAt classic -Rounds 4` resumes at the last pair of round two. Keep the same executable and `-Seconds` value. Pass the resulting directories together to `summary.ps1` as a PowerShell array.

Use the directory printed by `Measure` to summarize a complete run:

```powershell
./scripts/chat-cpu/summary.ps1 -Results <measurement-directory> | Format-Table
```

`result.json` records wall time, per-process CPU milliseconds and file hashes. The summary reports the median and range in CPU milliseconds per wall second. One fully occupied logical processor is 1,000 ms/s. Window means the GUI process. Core includes the server, `hc connect` and the core's terminal helpers. Jobs include the shells and console hosts. The script excludes its own process. A zero delta can mean the counter did not advance a full tick.

## Count repaints separately

Use a disposable checkout. The patch logs native events and must not be in the CPU build.

```powershell
git apply scripts/chat-cpu/paint.patch
if ($LASTEXITCODE) { throw 'Patch failed' }
try {
    cargo build --release --locked -p herdr-app --bin herdr-app
    if ($LASTEXITCODE) { throw 'Profile build failed' }
    Copy-Item target/release/herdr-app.exe target/cpu-profile.exe
} finally {
    git apply -R scripts/chat-cpu/paint.patch
}
pwsh -NoProfile -File scripts/chat-cpu/run.ps1 -App ./target/cpu-profile.exe -Mode Profile -Seconds 20
```

Rebuild before using `target/release/herdr-app.exe` again. `Profile` saves the event stream in `stderr.log`. Each sample's `counts` in `result.json` excludes setup and verification. Missing event keys mean zero. `window` counts root renders. `flush` counts output clock callbacks. `grid` counts terminal grid paints. `loop` counts timed view wakes. `dirty` and `cached` distinguish script views that need a rebuild from those that draw an existing snapshot. These are event counts, not GPU frame counts or CPU shares.
