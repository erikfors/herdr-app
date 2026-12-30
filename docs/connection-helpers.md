# SSH helpers after a connection timeout on Windows

Issue #75. Checked with herdr-core 0.1.23 and OpenSSH_for_Windows 9.5p2 on Windows 11 (build 26300).

## What happens

herdr-core's server process (`hc.exe serve`) starts the command that reaches a machine. That is ssh, or the program given to `hc machine add --via`.
If the command gives no answer within 20 seconds, the core ends that one process and tries again later.
Windows does not end a process's children with it, so whatever the command started keeps running:

- ssh.exe started by the core leaves its ProxyCommand running.
- A wrapper that starts ssh leaves both ssh and its ProxyCommand running.

The core retries an added machine on its own schedule. After each timeout it waits 0, 0.5, 1, 2, 4, 8 and then 16 seconds before the next attempt. 16 seconds is the longest wait measured, and the cap is unknown.
Every attempt that times out adds one more set of leftovers, and each set runs until it ends by itself.
Requests for the unreachable machine, such as `hc exec --on` or the app's layout reads, fail at once and start no attempts.
`hc machine rm` does not end the leftovers, and `hc server stop` waits until they end.
When the machine answers again, the next attempt connects, and the leftovers keep running.

The app owns neither this timeout nor these processes. The app has the core open a machine connection with `hc machine add`, and each of those callers waits longer than the core's 20 seconds:

- The Connect button in the spaces sidebars (`defaults/mods/spaces/main.js`, `defaults/mods/sheet-side/spaces.js`) and the Add machine dialog (`defaults/mods/machine-add/main.js`) use the mod API's `hc()`. It stops the `hc` client after 30 seconds (`EXEC_LIMIT` in `src/mods.rs`).
- The herd's SSH setup (`defaults/mods/machine-add/herd.js`) adds its temporary machine with a 35 second limit.

Shorter limits apply to calls that don't add a machine:

- The other calls in `herd.js` default to 15 seconds. One is `hc machine rm --ssh`, which only forgets the machine.
- The app's layout reads and writes on a machine wait 10 seconds (`src/mirror_sync.rs`). A layout read for an unreachable machine failed at once when tested.

Ending an `hc` client would not end the server's children anyway.
The fix belongs in herdr-core. It should start the connection command in a Job Object that ends its processes when the job closes, as `crates/herdr-shell/src/process.rs` does for mod processes.

## Reproduce it

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\diagnose-connection-helpers.ps1 -Core "$env:LOCALAPPDATA\Programs\herdr-core"
```

The diagnostic is opt-in.
It copies that core into a scratch profile under `%LOCALAPPDATA%\Temp\hcd` and uses disposable sessions.
It runs the real ssh.exe with a scratch config whose ProxyCommand waits and never connects anywhere, so it never reaches a running core, your SSH config or the network.
It drops the link to a machine reached through a PowerShell wrapper, lets the core retry while ssh hangs, then lets the machine answer again.
It reports what the timed-out attempts left, whether the machine recovered and how long a server stop took.
Then it ends everything it started and checks that nothing is left.

One run:

```
wrapper:
  the core tried 5 times while ssh hung, 20.0, 20.5, 21.0, 22.0 s apart; at most 4 ssh ran at once
  after 4 attempts timed out: 5 ssh and 5 proxies running
  ok: the machine recovers once it answers again
  after recovery: 5 ssh and 5 proxies running
  server stop was still waiting after 30 s; it finished 4 ms after this diagnostic ended 10 ssh and proxy processes (True)
  ok: nothing this scenario started is left running
direct:
  add 1 gave up after 22.3 s; 0 ssh and 1 proxies running
  add 2 gave up after 22.1 s; 0 ssh and 2 proxies running
  server stop was still waiting after 30 s; it finished 4 ms after this diagnostic ended 2 ssh and proxy processes (True)
  ok: nothing this scenario started is left running
```

## Run a connection command without leaving helpers behind

For a new machine, wrap the connection command with `scripts\connect.ps1`.
Use Windows PowerShell (`powershell.exe`). In tests with the Microsoft Store build of `pwsh.exe`, helpers survived the timeout.
This example uses Tailscale SSH.
Replace `user@machine` and `work` with your destination and a new machine name.

```powershell
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$launcher = (Resolve-Path .\scripts\connect.ps1).Path
$tailscale = (Get-Command tailscale.exe -CommandType Application | Select-Object -First 1).Source
$via = "`"$powershell`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$launcher`" `"$tailscale`" ssh user@machine"
hc machine add --via $via --name work
```

Keep `connect.ps1` and `connection-job.ps1` together at a stable path.
The core saves the command, not the scripts. This does not change existing machines or end earlier attempts.
The launcher passes the remote command as one argument and leaves the connection's input and output streams untouched.
The diagnostic's `launcher` run checks timeout cleanup and recovery without contacting a remote machine.

## Use your own PowerShell wrapper

If you reach a machine through a PowerShell wrapper of your own, dot-source `scripts\connection-job.ps1` at its top:

```powershell
. "C:\path\to\herdr-app\scripts\connection-job.ps1"
```

The wrapper then runs in a Job Object that Windows closes when the wrapper ends, so everything the wrapper starts after that line ends with it.
Processes outside the wrapper's tree are not in the job, so other connections and sessions are untouched.
Anything the wrapper starts that should outlive it ends too, so start long-lived helpers outside the wrapper.
The core still retries on its own schedule, but each attempt now leaves nothing behind, so at most one connection runs at a time.
To use it with ssh alone, put ssh behind such a wrapper.

The diagnostic's `job` run uses the same wrapper with this line. The machine's core runs outside the wrapper in both runs, and the job leaves it running:

```
job:
  the core tried 5 times while ssh hung, 20.3, 20.5, 21.0, 22.0 s apart; at most 1 ssh ran at once
  ok: at most one ssh runs at a time
  ok: timed-out attempts leave nothing behind
  ok: the machine recovers once it answers again
  after recovery: 0 ssh and 0 proxies running
  the machine's own core, started outside the wrapper, still runs: True
  ok: processes outside the wrapper's tree keep running
  server stop took 18 ms
  ok: nothing this scenario started is left running
```

[Back to Herdr](../README.md)
