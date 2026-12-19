//! The badge on the app's icon, which mods set with `setBadge`. Windows keeps
//! no badge for now; the call is accepted and does nothing.

/// Shows `text` on the app icon; `None` or blank clears it. Runs on the UI thread.
pub fn set(_text: Option<&str>) {}
