---
name: verify-documents
description: "Check the Windows Documents panel, WebView2 rendering, and document.open replies. Use for /verify-documents, 'test the Documents panel', 'verify document.open', or 'check preview focus'."
---

# Verify Documents

1. Run `just test` from the repository root. Require the `WebView2 Documents`
   group to pass every test listed in `scripts\ci.ps1` for that group.
   Check `target\ci\WebView2 Documents.log` for failures. An unavailable
   WebView2 runtime is not a pass.
2. Only when a visible trial is authorized, run
   `pwsh -NoProfile -File .\scripts\test-documents.ps1` from the same checkout.
   Use the debug binary built by `just test`. The script opens a muted window
   with a disposable app home and core session. Leave the trial window focused.
   Never send input to the desktop or substitute a running session.
   Add `-SecondMonitor` to open the window on the non-primary display. It
   writes only the scratch home's `window.json` and checks the window's
   monitor, bounds and DPI at the start and the end.
3. Report the hidden checks and the visible trial separately. The hidden checks
   cover HTML interaction, SVG and PDF pixels, command replies, native panel
   bounds and focus in a hidden window. Only the visible trial checks focus
   in a foreground window. Distinguish these two cases in both runs:
   - A background request replies `queued: true` without opening a panel in
     the active chat. Confirm the preview appears when you first select the
     requesting chat. The reply alone does not prove the preview appeared.
   - Once the preview appears, switch away and back. It must stay closed.
