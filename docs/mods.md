# Layouts and mods

You can change the whole window, not just its colors. Layouts arrange it; mods draw the panels inside it.

Read the [layout and mod guide](../defaults/AGENTS.md). This is the same guide Herdr writes into your app home on every start, so people and agents work from one source of truth.
It covers layouts, settings, keys, overlays, mod code and the app API.

For live folder updates, `watchFolder(path)` returns an awaitable promise with
`cancel()`. Keep the promise and cancel it when the folder is no longer shown;
it resolves with `[]` and releases that call without stopping other mods' watches.

The generated `herdr.d.ts` and `gpui-kit.d.ts` beside your installed guide describe the full API for your version.

Start with Settings for fonts, colors and sounds.
For deeper changes, duplicate a shipped layout or mod from the command palette, then edit the copy.
Shipped files update on start; personal copies do not.
A mod can add its own entries to the command palette with a `palette` list in its `mod.json`.
Save to reload. Check for errors, even when the old screen still looks fine.

```sh
herdr-app check ~/.config/herdr-app/mods/my-panel
herdr-app status
```

The check loads a mod and renders it once. It does not replace looking at the result in the window.
It can generate `gpui-kit.d.ts` and `jsconfig.json` in the mod folder for your editor.
Add `--print-log` to see `console.log` and `console.info` on stdout. Warnings still go to stderr.

## Check a mod without changing its source

In the source checkout, run `just build` first. The script copies your current files
to a fresh app home and removes the copy and home after the check.

```sh
bun scripts/check-mod.js defaults/mods/toast
```

To return a result, log one line such as `console.log("HERDR_RESULT=" + JSON.stringify(value))`
and run `bun scripts/check-mod.js <mod folder> --result`. On success, stdout contains
only the marked line. An invalid mod or a missing, empty, or duplicate result fails the check.
Run `bun test scripts/check-mod.test.js` on a Windows desktop to test this path.

The copy is not a sandbox. Mods can run programs, read files and use the network. Only check code you trust.
See [security](security.md).

[Back to Herdr](../README.md)
