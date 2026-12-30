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

### Leave work running overnight

In **Conversations**, click **+ Create workspace**. Under **Machine**, choose
`herdr-azure` instead of **This computer**. Give the workspace a name and
enter an existing project folder on Azure. Leave the folder blank to start
in the remote account's home. Click **Create**.

Start the job in **Base** > **Terminal** or start an agent installed and
signed in on that machine. Check that the job has started before you put
the PC to sleep. Close the window, not the workspace or its terminal.
Open the same workspace when you reconnect.

The workspace rail shows the remote machine name. Herdr does not move
local files, sign-ins or running chats to Azure. If Tailscale SSH needs
you to sign in again, connect to the host in a terminal and follow the
sign-in prompt. Wait for Herdr to reconnect before you start.
The remote host and core must stay up. A restart can interrupt the job.
The Android app paired with your PC still needs the PC awake.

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

## Text a workspace from your phone

Herdr Mobile is a native Android app. Open **Chats** and tap a workspace to text its lead.
The lead can delegate work through Copilot CLI. It asks for your decision on blockers and
hard-to-reverse choices. It works on each message, not on a schedule.
Use PC mode for your desktop projects. Use the standalone setup below for a separate host.

### Use your PC and save history on Azure

Keep the PC awake and connect the PC and phone to Tailscale. Sign in to Copilot CLI
on the PC. Use Node 24.2 or later, Git for Windows, the Android tools below and a
connected `hc` machine. The existing `herdr-azure` machine has Node 24 at
`/home/herdr/.herdr-mobile/runtime/bin/node`. The PC uses `hc exec` over that link.
It does not need a Copilot login on Azure or the original Android app's SSH key.

Run setup once from the desktop session. Replace the phone and machine names as needed.

```powershell
cd mobile
$env:HC_SESSION = "erik-conversations"
node pc.mjs setup "Pixel 8 Pro" herdr-azure
```

Review `$HOME\.herdr-mobile\pc\config.json` before starting. Setup takes a snapshot
of local workspace **Terminal** tabs and their current folders. It excludes remote
terminals and chat-specific folders. Edit the list to add or remove projects.
Every paired device can request work in every listed folder with your PC account's
Copilot permissions. The phone starts a separate conversation per folder. It does
not import desktop transcripts or the standalone server's chats.

Build a personal APK and start the server:

```powershell
cd android
.\gradlew.bat "-PherdrPcCertificate=$HOME\.herdr-mobile\pc\pc.crt" assembleDebug
cd ..
node pc.mjs serve
```

Install `android\app\build\outputs\apk\debug\app-debug.apk`. The personal build
includes only the PC address and its public certificate. The server listens on
the PC's Tailscale address at port 4318 and accepts only the configured phone and
the PC itself. No public certificate, DNS change or USB tunnel is needed.
In a second terminal under `mobile`, run `node pc.mjs pair`. Enter the code on
the phone. After a PC reboot, start the service again with the same options.

### Check why the phone cannot reach desktop chats

From `mobile` on the PC, run `node pc.mjs status`. The command checks the
configured HTTPS listener against `pc.crt` and asks it for its build and
desktop link count. It does not change settings, restart the service, or
require a new pairing.

- `Listener: stopped` means the PC refused the connection. `unknown` means
  the command could not verify the service.
- `Build: different` means the service loaded different code than the
  `mobile` scripts in this checkout. Older services that cannot report a
  build show `unknown`.
- `Build: current` with `Desktop links: 0` means the service loaded no
  desktop links. See [Contact an existing desktop chat](#contact-an-existing-desktop-chat).
  The count includes all links loaded at startup, even for hidden workspaces.

### Keep Chats in sync with the PC

By default, `node pc.mjs serve` uses only the folders in `config.json`.
To follow the desktop instead, wait for active replies to finish. Stop only
the phone service and start it from `mobile` with this command:

```powershell
node pc.mjs serve --sync-workspaces
```

Use this option only if every paired device may run Copilot in **new local
project folders** too. It does not grant access to existing desktop chats.
You do not need to install another APK, pair again, or sign in again.

Open **Chats**. The list follows the PC's local workspaces as you create,
rename, hide, or restore them. Hidden workspaces keep their mobile history.
The service reads `shared.json` from the app home used by your desktop links.
Without links, set `HERDR_APP_HOME` if you use a separate desktop profile.
Remote workspaces, unassigned roots, and missing folders stay off the list.
A desktop link must still match both its space ID and folder. If you move
a project, review the link and folder in `config.json` before you restart.
The service never rewrites this file.

The PC queues writes in a local, unencrypted SQLite database. It copies encrypted
messages, replies and briefs to `pc-history.sqlite` on Azure. If Azure disconnects,
check `hc machine ls`. The PC retries queued writes once a minute. Keep a secure
backup of `history.key` and `config.json`. Without that key the Azure copy is
unreadable. To recover, run `node pc.mjs restore` with the server stopped, the
original key and configuration, and an empty local database. Pair the phone again.
Only synced turns return. Interrupted work never runs again automatically.

### Contact an existing desktop chat

PC mode keeps desktop access off until you link a workspace. This does not
require a new APK or pairing code. From `mobile`, run `node pc.mjs spaces`
to see local workspace names and IDs in the configured core session.
Check the ID against the workspace you want. Do not guess between duplicate names.

Before you opt in, review what the link allows. Every paired device can list the
workspace's chat titles and status, ask a verified local Copilot chat a question,
and delegate work to it. The PC service reads the core layout, terminal metadata,
Conversations titles, and Windows process and Copilot session metadata. It checks
the visible composer for a draft. It reads the current blocker or the new answer
from the matched session, not a screen transcript. Replies enter the existing
mobile history and encrypted backup. The agent keeps its own permissions.

To approve that access, add `"desktop": { "space": "s1" }` to the corresponding
**workspace entry** in `$HOME\.herdr-mobile\pc\config.json`. Replace `s1` with the
actual ID. Keep the workspace ID, folder, keys and pairing unchanged. For a separate
profile, put the absolute `appHome` and `copilotHome` paths inside `desktop`.
The service uses `HERDR_APP_HOME`, then `herdr-app` under `XDG_CONFIG_HOME`
or `~\.config`. It uses `COPILOT_HOME` or `~\.copilot` for session records.
Restart only the phone service when ready. Remove `desktop`
and restart that service to revoke the link.

In the workspace on your phone, ask about the work directly. For example,
"What's blocking login?" uses the title and topic to find the owner.
"Finish it" goes to the same person. "How's checkout going?" switches to
checkout. If login has two owners, you can clarify with "the API one".

You can also choose a destination explicitly:

1. Tap **Desktop chats** and tap a chat. On older builds, send
   "List desktop chats" and reply with a number.
   To message a listed chat, use its number on the same phone. For example,
   "2 post in it the test passed" sends "the test passed" to the second chat.
   You can also say "Post in the Login web chat: the test passed".
2. Send "Ask the chat working on login what's blocking it". If several match,
   reply with the full title or the number shown. A saved chat is not a live agent.
3. After you select or message a chat, type normally. "How's it going?" and
   "Have that same agent finish it" go to that session. The PC remembers it
   for up to a day on this device. A replacement cannot inherit the conversation.
4. Say "Switch to chat 2" to use a number from the last list, or "Back to lead"
   to return to the workspace lead. "List desktop chats" also clears the selection.

You can select a **busy** Copilot chat and send a correction such as
"Use blue instead". Copilot reads the correction before its next model
request. It does not interrupt a tool or undo work. "Sent" means the PC
submitted your message, not that the agent acted on it. You can send
another correction without waiting for the answer.

The PC posts new final answers from every verified Copilot chat in each
linked workspace, including tasks you start on the desktop. Linking does
not import old answers. A result names its chat and does not change where
your next reply goes. After a disconnect, open the workspace to read missed
answers. Keep the desktop session open until the PC has verified its answer.
The service cannot recover an answer from a closed or unverified session.
If a phone request ends without a verified answer, check the desktop chat
before retrying. The PC warns you instead of reporting success.

To follow a chat without messaging it, say "2 tell me when it is done" after listing chats.
You can also say "Let me know when the map editor finishes". The PC watches
the current turn without sending a message. Ask "What about now?" for its
status. A finished turn means the agent stopped working, not that the task
succeeded. A chat marked **status only** can report progress but cannot
receive messages.

"Can you talk to it?" checks availability without sending a message. If the
PC has no verified target, choose one by number or title. Then say "Tell it
the test passed" or "Ask it what's blocking login".

The service only sends to a single local Copilot pane in the configured folder
with a matching running process, session lock and blank prompt. Other providers,
split chats, unrelated sessions in one terminal and different folders are not
send targets. If a chat has a Double verifier, the PC checks both session
records before it accepts the parent. It never addresses the verifier.
If the listed chat changed, list the chats again before sending.
The PC never queues a correction for a later task or retries an uncertain send.

In a linked workspace, the PC lead can read project files, search and use
Copilot's `task` tool. Unlinked workspaces keep their existing lead permissions.
The service handles desktop routing without approving shell commands or writes.
The chat list shows Copilot's approval mode separately from the lead's.
Manual mode uses Copilot's approval rules. Assisted permissions and
preapproved tools can allow commands without a prompt. On first contact,
confirm messaging that session on the PC. If the Copilot profile has saved
rules in `permissions-config.json`, the PC asks even if
the rules apply to another folder. When a working chat hides its mode,
the PC needs a mode it already verified for that running session or a
recorded mode change. Otherwise, wait until the chat is idle.
The service checks the session and permission scope again before sending.
Refusal, a changed scope, a replacement, or a service restart invalidates
consent. If the PC cannot verify the mode, it sends nothing.
For a proposed message, use the exact `Approve` or `Deny` code on the requesting
device within ten minutes. Approval sends that message once. It does not approve
a tool. Review native permission and trust prompts in the named chat on the PC.
Do not send keys to those dialogs or enable unrestricted tool access.

### Build the Android app

Install Android Studio with SDK 35 and JDK 17 or 21. Set `ANDROID_HOME` to the
SDK directory and `JAVA_HOME` to the JDK. From the checkout, run:

```powershell
cd mobile\android
.\gradlew.bat assembleDebug
```

Copy `app\build\outputs\apk\debug\app-debug.apk` to your phone and open it to
install the debug build. It requires Android 8 or later. The APK does not include
your host address, pairing code, or project data.

### Set up the chat service

Use Node 24.2 or later and sign in to Copilot CLI on the host. Use a dedicated account
with access only to the projects and tools you want the lead to use. Every paired device
can read all configured chats and request work with that account's permissions.
The lead's instructions are not a permission boundary.
Check the host's Copilot permissions before you rely on unattended coding.
The server grants no extra tools. If a command needs approval, the lead can report
the blocker in chat, but a chat reply cannot grant a CLI permission.

Create a private folder at `$HOME\.herdr-mobile` outside your repositories.
Save `config.json` there. List each workspace with a stable ID and an existing absolute folder.
Don't reuse an ID for a different project. The ID selects its history.

```json
{
	"workspaces": [
		{ "id": "maps", "name": "Maps", "folder": "C:\\Projects\\Maps" }
	]
}
```

From this checkout, start the server:

```powershell
cd mobile
node server.mjs
```

Use a dedicated private HTTPS address. Set `"origin": "https://phone.example.com"`
alongside `workspaces` in `config.json`. Replace the example with your exact origin
without a trailing slash. Restart the server. Have the HTTPS proxy preserve the
original `Host` and `Origin` and forward to `127.0.0.1:4317`. Disable response
buffering for `/api/decisions`. Don't expose the port to the network.

To keep history on Azure, run the server there and set `HERDR_MOBILE_HOME` to
a private, persistent absolute directory for both commands. It holds `config.json`,
the temporary `pairing.json`, and `mobile.sqlite` with unencrypted chats and
project briefs. Local chats do not migrate to Azure automatically.
The server turns off Copilot account history sync with `--sync-session=off`.
Copilot still processes each message with the project brief and up to six recent
exchanges in a fresh run. If a run stops without a reply, check the work before you resend it.

### Pair the Android app

In a second terminal in `mobile`, run `node server.mjs pair`. In Herdr Mobile,
enter the private HTTPS address and the code. Tap **Pair device**. A code works
once for ten minutes. A new code replaces the previous one. Pairing lasts 30 days.
Tap **Unpair** to revoke that device.

Turn on **Decision alerts** in **Chats** and allow Android notifications.
Keep Tailscale connected to the PC. Android shows a quiet notification while
the app listens. Tap an alert to open the workspace. Unread alerts arrive
when the listener reconnects.

The PC alerts you to questions, blocked desktop chats, and each new unread
result in a linked workspace. Pairing a phone does not replay old completion
alerts. Turn off **Completion alerts** to keep
only requests for input. Handle desktop permission prompts on the PC.
Alerts keep chat text off the lock screen. Tap a result to open its answer.
If you deny notification permission, you can still read answers in **Chats**.
Older APKs label all alerts as decisions.

Run `npm test` in `mobile` separately from `just test`. For an emulator with a
debug APK, omit `origin`, run `adb reverse tcp:4317 tcp:4317`, and pair with
`http://127.0.0.1:4317`. Only the debug build allows HTTP on loopback.

To check desktop routing, run `npm run test:routing` in `mobile` on Windows.
Install `hc`, Copilot CLI, Android Studio, the SDK command-line tools, and
the Android 36.1 Google Play x86_64 image first. Leave port 5586 free.
The check creates a headless emulator, a loopback server, a temporary core,
and two Copilot profiles. It sends synthetic requests through native Chats,
checks both agents' delivery counts, and compares replies with their event logs.
It uses live Copilot requests for topic changes, follow-ups, and a correction
while an agent is working. Automated completion checks replay synthetic
events. A scripted PC decision refuses
and then allows a message to a preapproved agent limited to the view tool.
The check closes the Android app while a phone task and a desktop task
finish. It then reopens Chats and checks both replies. The lock-screen
check uses two fixture workspaces and real Android notifications.
The command takes no device, profile, or workspace arguments.

To check the APK end to end, install it on a fresh English Android emulator
named `HerdrScratch`. In `mobile`, run `npm run test:android -- emulator-5582`
with the serial from `adb devices`. The check starts a temporary chat server,
pairs the app, and opens a notification. Append `--copilot` to use the signed-in
host account for two synthetic messages instead of the test lead.
For a personal APK, stop the PC chat server first and append `--pc`. The test
uses the private HTTPS address with an isolated database and no USB forwarding.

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

Use the [PR merge checklist](docs/merge-checklist.md) before every squash
merge. Maintainers and Pstack use the same checks.

The pre-push hook tests a branch head. Run `just preflight <branch>` to
test the merge itself. It fetches the live
`master` from `origin` and leaves your branches and worktrees as they are.
It checks out the merge in a disposable worktree under `%LOCALAPPDATA%\Temp\hpf`
and runs `just test` there, so Cargo builds from an empty `target`. Then it
prints the base, head, merged tree and check summary. A conflict stops it before
the check. If `master` or the branch moves before it finishes, it rejects the
result as stale. Each run keeps its logs in its own folder under
`target\preflight`. A stopped run leaves its locked worktree in place, and later
runs name it so you can check it and remove it yourself. It never approves,
merges or pushes. Name another target branch with `just preflight <branch> <target>`.
