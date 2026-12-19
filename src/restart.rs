//! Opening the app again once this process has exited (`app.restart`, setup
//! switching away from WSL). Terminals keep running in the core meanwhile.

use std::process::Stdio;

#[cfg(windows)]
pub fn relaunch() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let exe = exe.to_string_lossy().replace('\'', "''");
    let script = format!("Wait-Process -Id {} -ErrorAction SilentlyContinue; Start-Process '{exe}'", std::process::id());
    let spawned = crate::spawn::command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    match spawned {
        Ok(_) => true,
        Err(e) => {
            tracing::warn!("restart: cannot reopen the app: {e}");
            false
        }
    }
}

#[cfg(unix)]
pub fn relaunch() -> bool {
    use std::os::unix::process::CommandExt;
    let Ok(exe) = std::env::current_exe() else { return false };
    // macOS: reopen Herdr.app/Contents/MacOS/Herdr as its bundle, so it starts as an app.
    let bundle = exe.canonicalize().ok().filter(|_| cfg!(target_os = "macos")).and_then(|exe| {
        let bundle = exe.parent()?.parent()?.parent()?;
        (bundle.extension()? == "app").then(|| bundle.to_path_buf())
    });
    let open = if bundle.is_some() { r#"open "$1""# } else { r#"exec "$1""# };
    let script = format!("while kill -0 \"$0\" 2>/dev/null; do sleep 0.1; done; {open}");
    let spawned = std::process::Command::new("sh")
        .arg("-c")
        .arg(script)
        .arg(std::process::id().to_string())
        .arg(bundle.unwrap_or(exe))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn();
    match spawned {
        Ok(_) => true,
        Err(e) => {
            tracing::warn!("restart: cannot reopen the app: {e}");
            false
        }
    }
}
