# Herdr

Herdr is a desktop app for terminals and coding agents. Keep work in spaces, see which agents need you, and leave terminals running when you close the window.

## Install

This is Erik's personal Windows build of Herdr. Build and install it from this checkout (see [Build from source](#build-from-source)).
Herdr appears in the Start menu and `%LOCALAPPDATA%\Programs\herdr-app` is added to your user PATH.
It needs [herdr-core](https://github.com/herdrdev/herdr-core); the app can help install or update a core it cannot use.

Uninstall from **Settings → Apps → Installed apps**.
Your settings, mods, and herdr-core are kept (to remove herdr-core too, close your terminals and delete `%LOCALAPPDATA%\Programs\herdr-core`).

## Find your work

A **space** holds work on one machine, usually in one repo. Each space has **tabs**. Split a tab into **panes** to put terminals or mod panels beside each other.

An unnamed space follows its first terminal's folder. Name a space or tab when you want a label that stays.
New tabs start in the focused terminal's folder.

The agents sidebar brings agents from your spaces into one list, including workers started by another agent.
Agents that report status show as:

- **Working:** still busy.
- **Blocked:** waiting for you.
- **Done:** finished while you were looking elsewhere.
- **Idle:** not working, or a finished agent you have looked at.

Click an agent to see it. A worker without a pane opens in **peek**, over your tab. Keep it as a tab if you want it beside your other work.
Ctrl-click a live terminal address in terminal text to peek at it.
An address such as `t7` means a terminal on the same machine as the terminal showing it. `vps/t7` names one on another machine.

The window arranges terminals. The core runs them.
Closing the window leaves them running; closing a pane or tab ends its terminals.
After a reboot or core crash, kept panes come back in their last folders.
A program that tells the terminal how to resume it ([OSC 7577](https://www.superlogical.com/rex/docs/build/program-resume), pi does) starts again there; other panes get a fresh shell.

## Work on another machine

Add an SSH machine from Settings → Machines or the sidebar's Add machine action.
Pick a host from your SSH config or type how SSH reaches it.
Spaces on that machine run their terminals there, not on your computer.

Each machine keeps its spaces, tabs and splits in its core. Connected screens share that structure and the live terminals, but keep their own focus and zoom.
Remote work keeps running when your local window closes or your laptop sleeps, as long as the remote machine and core stay up.
[SSH helpers after a connection timeout](docs/connection-helpers.md) covers what a timed-out connection leaves running on Windows, and a workaround for your own wrapper.

## Use it from your phone

The Herdr phone app reaches herdr-core on this computer over SSH.
When `%LOCALAPPDATA%\HerdrConversations` holds your profile, the Start menu and desktop shortcuts open Herdr in the `erik-conversations` core session, with the profile's state, config and core.
The same launcher has an SSH entry that starts or joins that session with the same profile.
In cmd.exe, the default shell of Windows OpenSSH, it reads:

```cmd
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Programs\herdr-app\launch-profile.ps1" -ProfileRoot "%LOCALAPPDATA%\HerdrConversations" -Session erik-conversations -Connect
```

A client that lets you set the command it runs over SSH can use this entry. Then either side can start the session first.

A plain client runs `hc connect --session erik-conversations` itself.
While the profile's core runs, it joins the session and sees the same spaces, layout and terminals.
It can't start the session with the profile. If it starts the session first, herdr-core keeps a separate session with the default state folder `%LOCALAPPDATA%\herdr-core\erik-conversations`, the default `%APPDATA%\herdr-core\config.toml` and the `hc` on PATH.
The desktop launcher and the SSH entry then refuse to join that core and say why.
Stop it with `hc server stop` while `HC_SESSION=erik-conversations`, then open Herdr again. Its folder stays where it is.
With a plain client, open Herdr on this computer before you connect from the phone.

`scripts\check-session-startup.ps1 -Core <herdr-core folder>` checks all of this with copies of that core in a scratch profile and disposable sessions: both startup orders, the profile's state, config and core, the refusal of a plain client's core, and an unrelated session.

## Make it yours

Open the command palette to find an action by name, or open Settings to change fonts, colors, sounds and other preferences.
Settings > Look also adjusts terminal line height, cell width and scroll speed. All default to 100%; layouts can override them with `terminal_line_height` (0.8–2), `terminal_cell_width` (0.8–2) and `terminal_scroll_speed` (0.1–5).
The built-in layouts are Conversations, Workspaces and Terminals.
A **layout** arranges the window. **Mods** are small JavaScript programs that draw its panels, menus and dialogs.

Duplicate a shipped layout or mod before changing its structure or code. Your copies stay yours; Herdr updates the shipped ones on start.
Save a personal layout, mod or key file and the window reloads it.
A broken edit keeps the last good version and reports the error.

Ctrl+Shift+P shows every command and its key. Change any key in `keys.json`; see [the keys section](defaults/AGENTS.md#keys-keysjson) of the mod guide for the format, including JSON objects for named, typed command arguments.

Ctrl+A stays with the shell; bind `terminal.select_all` in `keys.json` if desired.

[Layouts and mods](docs/mods.md) · [Commands](docs/commands.md)

## Updates and security

Herdr does not update itself; install a new build to update it.

Mods are trusted code, not sandboxed extensions. Read [security](docs/security.md) before installing someone else's mod.

## For agents

```sh
herdr-app --skill
```

This prints the agent guide for driving the window. The herdr-core skill points agents here.
Use herdr-core for running and coordinating programs; use the app to change what you see.

```sh
herdr-app ls
herdr-app status
herdr-app commands
```

The first two inspect the open window. The command list also works without one.
See the [command reference](docs/commands.md) for arguments.

## Build from source

Use the MSVC build tools, Rust 1.95.0, Zig 0.16.0, libclang, Bun 1.4.4,
PowerShell 7 and Git for Windows. Clone with submodules.

```powershell
just build
just test
just install
```

Install [just](https://github.com/casey/just) to use these recipes.
`just test` builds once and runs every test group in parallel; it is the check
a change must pass (there is no hosted CI).
`just release` builds the locked release without installing it.
`just install` builds a release and installs it to `%LOCALAPPDATA%\Programs\herdr-app`.
It records the source revision, branch and any uncommitted changes in
`herdr-app.build.json` next to the executable, and `herdr-app --version` prints them.
Before it replaces an installed build, it lists the changes the new build adds and
the ones it may drop, counting cherry-picked and squashed changes as kept. It asks
first when the new build may drop changes or the installed one cannot be verified.
Only `y` or `yes`, in any letter case, installs; any other answer, or none, cancels
and leaves the installed build and its shortcuts as they were.
An open Herdr window keeps running the build it started with, even after an earlier
install replaced that build on disk. The install compares against that build too,
reporting `revision unknown` when it has no readable record, and says which build
still runs.
Quit and reopen Herdr to use the new build.

Script tests and documentation checks also need [Bun](https://bun.sh): `just docs-check` checks generated pages and CLI examples; `just docs-generate` refreshes the reference pages.

### Use local build tools

If your tools aren't on `PATH`, save a JSON file outside the checkout.
Use absolute paths and omit any defaults you don't need.

```json
{
  "Path": ["C:/tools/rust/bin", "C:/tools/zig"],
  "LIBCLANG_PATH": "C:/tools/clang/bin",
  "CARGO_HOME": "C:/cache/cargo",
  "ZIG_GLOBAL_CACHE_DIR": "C:/cache/zig"
}
```

Set `$env:HERDR_BUILD_ENV` to the file's full path in the shell that runs
`just` or Git. For example, `$env:HERDR_BUILD_ENV = 'C:\tools\herdr.json'`.
The build, release, test and install recipes use these defaults only in
their child processes. Existing environment variables and tools on `PATH`
take precedence. The pre-push hook runs the same `just test` recipe.

### Limit local checks

Set `$env:HERDR_CHECK_CPUS = '4'` before `just test` or a push to run the
check and its children at below-normal priority on four logical processors.
Rust tests then run four test threads unless `RUST_TEST_THREADS` is already set.
Choose a positive count within the caller's processor allocation.
Run `Remove-Item Env:HERDR_CHECK_CPUS` to restore the default.
You can also run `./scripts/run-check.ps1` followed by a command and its arguments.

Keep the worktree's `target` directory through the push. If you set
`CARGO_TARGET_DIR`, use the same persistent directory for both commands.
Cargo rebuilds changed sources. The hook always runs the full suite.

### Check the merge before it lands

The pre-push hook tests a branch head. After another change lands on `master`,
run `just preflight <branch>` to test the merge itself. It fetches the live
`master` from `origin` and leaves your branches and worktrees as they are.
It checks out the merge in a disposable worktree under `%LOCALAPPDATA%\Temp\hpf`
and runs `just test` there, so Cargo builds from an empty `target`. Then it
prints the base, head, merged tree and check summary. A conflict stops it before
the check. If `master` or the branch moves before it finishes, it rejects the
result as stale. Each run keeps its logs in its own folder under
`target\preflight`. A stopped run leaves its locked worktree in place, and later
runs name it so you can check it and remove it yourself. It never approves,
merges or pushes. Name another target branch with `just preflight <branch> <target>`.
