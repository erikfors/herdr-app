# Herdr app

Erik's personal, Windows-only build of the Herdr 2 desktop app
(`herdr-app`): a native GPUI client of
[herdr-core](https://github.com/herdrdev/herdr-core). It is a fork of
`herdrdev/herdr-app` with release, update, telemetry, macOS and Linux code
removed. Take upstream changes only by cherry-picking specific commits
(see `docs/conversations.md`, "Updating the fork"); never merge upstream
wholesale.

## Keep the core small

The app's core (the model, machine layout documents, commands, and shared
mod APIs) stays small; everything else is mods. Put a feature in the core
only if the app itself acts on it, only the app can see it, or mods cannot
do it correctly. Otherwise it belongs in a mod, even at the price of some
repetition. Don't break Erik's installed data (`~/.config/herdr-app`,
layouts, mod storage) without saying so.

`herdr-app --skill` prints the window manual in `src/SKILL.md`.
Keep it current when changing agent-facing behavior.

## The guide agents read

`defaults/AGENTS.md` is written into `~/.config/herdr-app` on every start:
it's how agents learn what the app can do. A change to what the user or
agents can do (a command, a setting, a layout or mod feature, a file)
updates it in the same commit. `cargo test` checks that it names every
command and settings.json key; the rest is on you. Keep it a map with
rules and short examples: the `.d.ts` files are generated and are the
full API.

## What ships in the box

`defaults/` is built into the app: mods, `layouts/*.json` and `keys.json`.
Shipped layouts and mods are replaced on start; edited versions are moved
to personal copies (`<name>-edited`). Layout clicks are kept separately.
`keys.json` is installed when missing; files matching an earlier shipped
original byte-for-byte are upgraded to the current defaults. Edited keys
files are never replaced. Keep earlier originals in `src/keys/shipped/`
when changing defaults.

Erik's own layouts and mods (`erik-*`) live in `defaults/`: the repo is the
source of truth. Change them there and reinstall; never edit the installed
copies under the app home, or the next start moves them aside as
`<name>-edited`.

## Windows only

This build targets Windows. Don't add macOS or Linux code paths. WSL and
remote Linux machines are still supported as places to run herdr-core.

## Herdr Mobile

Erik uses the native Android app in `mobile/android` for workspace chat.
He opens **Chats** and taps a workspace. A browser shortcut or terminal
helper is not a substitute. For changes to onboarding, spell out what he
would need to install, open, pair, or sign into again.

The phone already pairs with the PC over private HTTPS on Tailscale.
The PC uses its Copilot login and the `erik-conversations` core session.
The existing `herdr-azure` machine stores encrypted history over the `hc`
connection. It doesn't need a Copilot login. The original Herdr Android
client uses a separate SSH connection.

Before proposing another deployment or repeating setup, check the PC
profile, the running service, and `hc machine ls`. Preserve the existing
pairing. See [PC setup](README.md#use-your-pc-and-save-history-on-azure).

## Building and testing

When Erik asks to build Herdr, run `just install`. `just build` alone is not enough.
Check that the installed `herdr-app --version` reports the requested commit.
Leave quitting and reopening Herdr to Erik.

`just build`, `just test`, `just check` (the tests). There is no hosted CI:
`just test` (`scripts/ci.ps1`) is the check. It builds once, then runs every
group in parallel (app and shell unit tests, each integration test, the Bun
script tests, the docs check, the installer and preflight tests), then the
few tests that measure real time on their own, and prints a summary with the
commit it tested; logs stay in `target/ci/`. A warm run takes under a minute,
a first build in a new worktree about five more.
It needs `just`, cargo (Rust 1.95), Bun 1.4.4, PowerShell 7 and Git for
Windows, plus the WebView2 runtime for the hidden Documents checks.
It adds Git's `sh` to PATH itself and fails if a tool is missing
rather than skipping tests. A test that measures real time goes in `$alone`
in `scripts/ci.ps1`. `tests/shot_pixels.rs` opens a real window, so it never
runs there. For the opt-in Documents window trial, see
`.github/skills/verify-documents/SKILL.md`.
`just hooks` makes every `git push` from the clone run `just test` first; it
refuses uncommitted changes or pushing a commit that isn't checked out.
`just preflight <branch>` runs `just test` on the branch merged into the live
`master`, in a disposable worktree outside the clone, and rejects the result if
either ref moves meanwhile; it never approves, merges or pushes.
A failure is a bug to fix or track, never a baseline.
`just install` builds and installs the desktop app into
`%LOCALAPPDATA%\Programs\herdr-app` and the Start menu; quit and reopen
Herdr to use the new build. It first compares the installed build with the new
one and asks before replacing a build it may drop changes from or cannot
verify. Only `y` or `yes`, in any letter case, installs; any other answer, or
none, cancels and changes nothing. `herdr-app --version` prints the source
revision the installed executable was built from; a window opened before the
install still runs its older build, which `just install` compares against and
names.

Never run a bare `target/*/herdr-app` (no arguments) without
`HERDR_APP_HOME` pointing at a scratch home: it opens a second window on
the real setup. Subcommands and `--help` only talk. Never fake input on a
real display. Never stop, signal, or restart the running app or core; use
an isolated app home and core session for testing.

## Contributing

For a merge review, follow the [PR merge checklist](docs/merge-checklist.md).
Pstack must report the evidence and blockers without taking any merge action.

Work on a branch and open a pull request to `master` in
`erikfors/herdr-app`. `just test` must pass on the commit you push (say so,
with its summary line, in the pull request) and Erik approves; merges are
squashed.
Commit messages: lowercase conventional commits, single line, no AI
co-author lines.

## Agent skills

### Issue tracker

GitHub issues in `erikfors/herdr-app` only (always `--repo erikfors/herdr-app`; never tag or reference `herdrdev/herdr-app`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
