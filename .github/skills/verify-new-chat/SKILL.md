---
name: verify-new-chat
description: "Check Herdr's New chat and Advanced settings windows in offline GPUI. Use for /verify-new-chat, 'test Apply and Start chat', or 'check keyboard focus after saving defaults'."
---

Run this command from the repository root in a Windows build environment:

```powershell
cargo test --locked -p herdr-app --bin herdr-app window::tests::new_chat_apply
```

Require four passes. Check the test names for both `enter` and `button`, with
and without `save`. Zero matches is a failure.

Each child gets a fresh app home and an offline core. It clicks the rendered
controls, changes Autopilot, applies the draft, then types `garden` without
clicking the title field. It presses Enter or clicks **Start chat**. The
test checks the title, project defaults, one recorded launch, and both
windows closing. It leaves repeat model discovery pending.

Keep the command output with the tested commit. The runner removes its
scratch home. Never send input to the desktop or start a real core or agent.
