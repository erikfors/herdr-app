---
name: verify-documents
description: "Check the Windows Documents panel, WebView2 rendering, and document.open replies. Use for any Documents UI change, /verify-documents, 'test the Documents panel', 'verify document.open', or 'check preview focus'."
---

# Verify Documents

1. For changes to the Documents UI, including focus, layout, or how the panel
   opens and closes, plan a visible trial from the start. If you need permission
   to open the isolated window, ask up front. Run the hidden checks meanwhile.
2. Run `just test` from the repository root. Require the `WebView2 Documents`
   group to pass both tests. Check `target\ci\WebView2 Documents.log` for
   failures. An unavailable WebView2 runtime is not a pass.
3. For UI changes, run the visible trial once authorized. From the same checkout, run
   `pwsh -NoProfile -File .\scripts\test-documents.ps1`.
   Use the debug binary built by `just test`. The script opens a muted window
   with a disposable app home and core session. Leave the trial window focused.
   Never send input to the desktop or substitute a running session.
   Add `-SecondMonitor` to open the window on the non-primary display. It
   writes only the scratch home's `window.json` and checks the window's
   monitor, bounds and DPI at the start and the end.
4. Inspect the changed behavior in the trial window. If the script doesn't
   exercise it, extend the trial or report the gap. Don't claim the UI passed
   if the window trial was blocked or skipped.
5. Report the two results separately. The hidden checks cover HTML interaction,
   SVG and PDF pixels, and command replies. The visible trial checks the native
   panel, keyboard focus, and switching to another chat and back, which must
   leave the preview closed. A successful command alone does
   not prove a document appeared.
