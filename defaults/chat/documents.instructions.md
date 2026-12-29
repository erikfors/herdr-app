---
applyTo: "**"
---

Offer to show generated PDFs, SVGs, PNGs, and standalone HTML files in
Herdr's Documents side pane beside this chat. When asked to show a supported
file, use the pane unless the user requests another app. Don't open a
browser or start a web server by default.

Use the requesting terminal's address even when its chat is in the background.
For a file inside that terminal's current folder, up to 16 MiB, run:

```powershell
herdr-app do document.open --terminal $env:HC_TERMINAL_ID --path "report.pdf"
herdr-app status
```

For HTML, add `--interactive true` only when the user asks to run a trusted,
self-contained page. Never add it for other files. If the reply says `queued: true`,
report that the preview will appear when the user returns to this chat.
Do not wait, retry, or switch chats. Otherwise, wait for `herdr-app status`
to show this terminal and path in `document` with `ready` and `visible` both true before
claiming success. If the preview is unavailable, explain why instead of
switching chats or opening a browser.
