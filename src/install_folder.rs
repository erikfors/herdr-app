//! Windows can't rename a folder that is a process's working directory, and a
//! launcher or shortcut may start the app in its own folder. Leave it before
//! the core and terminals inherit it, or the installer couldn't replace it.

pub fn leave() {
    if !cfg!(windows) {
        return;
    }
    let Some(root) = install_root() else { return };
    if let Ok(cwd) = std::env::current_dir()
        && cwd.canonicalize().is_ok_and(|cwd| cwd.starts_with(&root))
        && let Some(home) = std::env::home_dir()
        && let Err(e) = std::env::set_current_dir(&home)
    {
        tracing::warn!("cannot leave the install folder for {}: {e}", home.display());
    }
}

/// The release folder holds the binary and its icon; cargo's target/ doesn't.
fn install_root() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let dir = exe.parent()?;
    dir.join("herdr-app.svg").is_file().then(|| dir.to_path_buf())
}
