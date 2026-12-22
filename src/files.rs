//! Watching the home folder for the files people and agents edit (settings,
//! keys, programs, themes, layouts, mods), so changes apply live without
//! looking at the disk on a timer. One OS watcher for all.

use notify::{RecursiveMode, Watcher as _};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// What changed, relative to the home folder.
pub type Changed = Vec<PathBuf>;

#[derive(Clone)]
pub struct FileEvents {
    pub changes: async_channel::Receiver<Changed>,
    root: PathBuf,
    revisions: Arc<Mutex<Revisions>>,
}

#[derive(Default)]
struct Revisions {
    next: u64,
    all: u64,
    roots: std::collections::BTreeMap<PathBuf, u64>,
}

impl Revisions {
    fn rescanned(&mut self) {
        self.next += 1;
        self.all = self.next;
    }

    fn edited(&mut self, name: &str) {
        self.next += 1;
        self.roots.insert(PathBuf::from("mods").join(name), self.next);
    }
}

impl FileEvents {
    #[cfg(test)]
    pub fn for_test(root: PathBuf) -> Self {
        let (_, changes) = async_channel::unbounded();
        Self { changes, root, revisions: Arc::new(Mutex::new(Revisions::default())) }
    }

    pub fn revision_provider(&self) -> impl Fn(&Path) -> Option<u64> + 'static {
        let base = self.root.clone();
        let revisions = self.revisions.clone();
        move |root| {
            let relative = root.strip_prefix(&base).ok()?;
            if relative.components().count() != 2 || !relative.starts_with("mods") {
                return None;
            }
            let mut revisions = revisions.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let all = revisions.all;
            Some((*revisions.roots.entry(relative.to_path_buf()).or_insert(all)).max(all))
        }
    }

    /// Mods whose files really changed get new code. The watcher alone does not
    /// decide this: an event for a mod whose files are unchanged (the startup
    /// install of shipped mods) would give copies loaded after it a separate
    /// module, while copies loaded before keep the first one.
    pub fn edited<'a>(&self, names: impl IntoIterator<Item = &'a String>) {
        let mut revisions = self.revisions.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        for name in names {
            revisions.edited(name);
        }
    }
}

fn record_event(revisions: &Mutex<Revisions>, base: &Path, event: notify::Result<notify::Event>) -> Changed {
    let (changed, rescan) = changes(base, event);
    if rescan {
        revisions.lock().unwrap_or_else(std::sync::PoisonError::into_inner).rescanned();
    }
    changed
}

fn changes(base: &Path, event: notify::Result<notify::Event>) -> (Changed, bool) {
    let Ok(event) = event else { return (Vec::new(), true) };
    if !event.need_rescan() && matches!(event.kind, notify::EventKind::Access(_)) {
        return (Vec::new(), false);
    }
    let rescan = event.need_rescan() || event.paths.iter().any(|path| {
        base.starts_with(path) || path.strip_prefix(base).is_ok_and(|relative| relative.starts_with("mods") && mod_of(relative).is_none())
    });
    let changed = event.paths.iter().filter_map(|path| path.strip_prefix(base).ok())
        .filter(|path| watched(path)).map(Path::to_path_buf).collect();
    (changed, rescan)
}

/// Starts watching `home`; None if the OS watcher can't start (the app then
/// polls as before).
pub fn watch(home: &Path, #[cfg(test)] executor: gpui::BackgroundExecutor) -> Option<FileEvents> {
    static WATCHER: OnceLock<std::sync::Mutex<notify::RecommendedWatcher>> = OnceLock::new();
    let (tx, rx) = async_channel::unbounded();
    #[cfg(test)]
    let tx = test_notifications(tx, executor);
    let root = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    let base = root.clone();
    let revisions = Arc::new(Mutex::new(Revisions::default()));
    let event_revisions = revisions.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let changed = record_event(&event_revisions, &base, event);
        if !changed.is_empty() {
            #[cfg(not(test))]
            let _ = tx.send_blocking(changed);
            #[cfg(test)]
            let _ = tx.send(changed);
        }
    })
    .map_err(|e| tracing::warn!("file watching unavailable ({e}); polling instead"))
    .ok()?;
    watcher.watch(&root, RecursiveMode::Recursive).map_err(|e| tracing::warn!("cannot watch {} ({e}); polling instead", root.display())).ok()?;
    WATCHER.set(std::sync::Mutex::new(watcher)).ok()?;
    Some(FileEvents { changes: rx, root, revisions })
}

// Native callbacks cannot wake GPUI's deterministic test scheduler directly.
#[cfg(test)]
fn test_notifications(tx: async_channel::Sender<Changed>, executor: gpui::BackgroundExecutor) -> std::sync::mpsc::Sender<Changed> {
    let (pending, events) = std::sync::mpsc::channel();
    let clock = executor.clone();
    executor.spawn(async move {
        while !tx.is_closed() {
            clock.timer(std::time::Duration::from_millis(10)).await;
            while let Ok(changed) = events.try_recv() {
                if tx.try_send(changed).is_err() { return; }
            }
        }
    }).detach();
    pending
}

/// The files that change what the app shows. The app's own state files
/// (view.json, shared.json, data/) change all the time and aren't.
fn watched(rel: &Path) -> bool {
    let mut parts = rel.components();
    let first = parts.next().and_then(|c| c.as_os_str().to_str()).unwrap_or_default();
    match first {
        "mods" => mod_file_counts(parts),
        "layouts" | "themes" => true,
        "settings.json" | "keys.json" | "programs.json" => parts.next().is_none(),
        _ => false,
    }
}

/// A change inside `mods/` that should reload a mod. The runtime writes its
/// typings and jsconfig into each mod on load, and editors drop hidden and
/// backup files: none of those are the mod's code.
fn mod_file_counts(rest: std::path::Components) -> bool {
    let mut rest = rest;
    let Some(name) = rest.next() else { return true };
    herdr_shell::application_file_counts(Path::new(name.as_os_str()))
        && herdr_shell::application_file_counts(rest.as_path())
}

/// Folders mods watch (`watchFolder`): one OS watcher each, shared by every
/// mod waiting on it. Bounded invalidations collect even while nobody waits.
struct Folder {
    _watcher: std::sync::mpsc::Sender<()>,
    generation: Arc<()>,
    waiters: Vec<async_channel::Sender<Vec<String>>>,
    pending: HashSet<String>,
}

static FOLDERS: OnceLock<std::sync::Mutex<std::collections::HashMap<PathBuf, Folder>>> = OnceLock::new();
/// Changes are batched this long (an editor's save is several events).
const BATCH: std::time::Duration = std::time::Duration::from_millis(150);
/// At most this many folders watched for mods at once.
const MAX_FOLDERS: usize = 64;
const MAX_PENDING: usize = 1024;

fn folders() -> std::sync::MutexGuard<'static, std::collections::HashMap<PathBuf, Folder>> {
    let registry = FOLDERS.get_or_init(Default::default);
    registry.lock().unwrap_or_else(|poisoned| {
        tracing::warn!("recovering poisoned folder watch registry");
        registry.clear_poison();
        poisoned.into_inner()
    })
}

/// The next changes under `path` (recursive), as absolute paths: at once if
/// some came since the last call, else when the next batch lands.
pub async fn next_change(path: String) -> Result<Vec<String>, String> {
    let host = crate::wsl::host_path_if_active(Path::new(&path))?;
    let root = host.canonicalize().map_err(|e| format!("{path}: {e}"))?;
    let guest = crate::wsl::active().is_some() && path.starts_with('/') && !path.starts_with("//");
    let pending = {
        let mut all = folders();
        if !all.contains_key(&root) {
            if all.len() >= MAX_FOLDERS {
                reclaim_idle(&mut all);
            }
            if all.len() >= MAX_FOLDERS {
                return Err(format!("already watching {MAX_FOLDERS} folders"));
            }
            let generation = Arc::new(());
            all.insert(root.clone(), Folder { _watcher: start_folder(&root, generation.clone())?, generation, waiters: Vec::new(), pending: HashSet::new() });
        }
        let f = all.get_mut(&root).unwrap();
        if f.pending.is_empty() {
            f.waiters.retain(|w| !w.is_closed());
            let (tx, rx) = async_channel::bounded(1);
            let sender = tx.downgrade();
            f.waiters.push(tx);
            Err((rx, sender))
        } else {
            Ok(f.pending.drain().collect())
        }
    };
    let paths = match pending {
        Ok(paths) => paths,
        Err((rx, sender)) => {
            let _waiting = FolderWait { root: root.clone(), sender };
            rx.recv().await.map_err(|_| "stopped watching".to_owned())?
        }
    };
    if !guest {
        return Ok(paths);
    }
    let mut changed = Vec::with_capacity(paths.len());
    for host in paths {
        let Ok(relative) = Path::new(&host).strip_prefix(&root) else {
            return Ok(vec![path]);
        };
        if relative.as_os_str().is_empty() {
            return Ok(vec![path]);
        }
        let relative = relative.to_string_lossy().replace('\\', "/");
        changed.push(format!("{}/{}", path.trim_end_matches('/'), relative));
    }
    Ok(changed)
}

/// Weak: when the folder's watcher fails and lets go of its waiters, this wait
/// must end with an error, not hang on a sender it keeps alive itself.
struct FolderWait {
    root: PathBuf,
    sender: async_channel::WeakSender<Vec<String>>,
}

impl Drop for FolderWait {
    fn drop(&mut self) {
        let Some(sender) = self.sender.upgrade() else { return };
        let mut all = folders();
        if let Some(folder) = all.get_mut(&self.root) {
            let pending = folder.waiters.iter().any(|waiter| waiter.same_channel(&sender));
            folder.waiters.retain(|waiter| !waiter.same_channel(&sender));
            if pending && folder.waiters.is_empty() {
                all.remove(&self.root);
            }
        }
    }
}

fn reclaim_idle(all: &mut std::collections::HashMap<PathBuf, Folder>) {
    all.retain(|_, folder| {
        folder.waiters.retain(|waiter| !waiter.is_closed());
        !folder.waiters.is_empty()
    });
}

fn watch_directories(root: &Path) -> Result<HashSet<PathBuf>, String> {
    Ok(HashSet::from([root.to_path_buf()]))
}

fn folder_watch_mode() -> RecursiveMode {
    // Windows recurses natively.
    RecursiveMode::Recursive
}

fn add_pending(pending: &mut HashSet<String>, root: &Path, paths: impl IntoIterator<Item = PathBuf>) {
    let root = root.to_string_lossy().into_owned();
    for path in paths {
        if pending.contains(&root) {
            break;
        }
        if pending.len() >= MAX_PENDING {
            // A root invalidation means refresh everything, not a partial path list.
            pending.clear();
            pending.insert(root.clone());
            break;
        }
        pending.insert(path.to_string_lossy().into_owned());
    }
}

fn collect_event(event: notify::Event, root: &Path, directories: &HashSet<PathBuf>, pending: &mut HashSet<String>, removed: &mut HashSet<PathBuf>) -> bool {
    if event.need_rescan() {
        pending.clear();
        pending.insert(root.to_string_lossy().into_owned());
        // With dropped events any directory may have been replaced.
        removed.extend(directories.iter().cloned());
        return true;
    }
    if matches!(event.kind, notify::EventKind::Remove(_) | notify::EventKind::Modify(notify::event::ModifyKind::Name(_))) {
        removed.extend(event.paths.iter().filter(|p| directories.contains(*p)).cloned());
    }
    let refresh = event.paths.iter().any(|p| {
        p.file_name().is_some_and(|n| n == ".gitignore" || n == "exclude")
            || (matches!(event.kind, notify::EventKind::Create(_)) && p.is_dir())
            || (matches!(event.kind, notify::EventKind::Remove(_)) && directories.contains(p))
    }) || matches!(event.kind, notify::EventKind::Modify(notify::event::ModifyKind::Name(_)));
    add_pending(pending, root, event.paths);
    refresh
}

fn start_folder(root: &Path, generation: Arc<()>) -> Result<std::sync::mpsc::Sender<()>, String> {
    let directories = watch_directories(root).inspect_err(|e| tracing::warn!("{e}"))?;
    let (tx, events) = std::sync::mpsc::sync_channel(1024);
    let overflow = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let lost = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.as_ref().is_ok_and(|e| !e.need_rescan() && matches!(e.kind, notify::EventKind::Access(_))) {
            return;
        }
        if tx.try_send(event).is_err() {
            lost.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    })
    .map_err(|e| format!("cannot watch: {e}"))?;
    for path in &directories {
        watcher.watch(path, folder_watch_mode()).map_err(|e| format!("cannot watch {}: {e}", path.display()))?;
    }
    let root = root.to_path_buf();
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        // The watcher lives as long as this worker.
        let _watcher = watcher;
        loop {
            if matches!(stopped.try_recv(), Err(std::sync::mpsc::TryRecvError::Disconnected)) {
                break;
            }
            let deadline = std::time::Instant::now() + BATCH;
            let mut pending = HashSet::new();
            while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
                match events.recv_timeout(left) {
                    Ok(Ok(event)) => {
                        collect_event(event, &root, &directories, &mut pending, &mut HashSet::new());
                    }
                    Ok(Err(_)) => {
                        pending.clear();
                        pending.insert(root.to_string_lossy().into_owned());
                    }
                    Err(_) => break,
                }
            }
            if overflow.swap(false, std::sync::atomic::Ordering::Relaxed) {
                pending.clear();
                pending.insert(root.to_string_lossy().into_owned());
            }
            if pending.is_empty() {
                continue;
            }
            if !deliver_pending(&root, &generation, pending) {
                break;
            }
        }
    });
    Ok(stop)
}

#[cfg(test)]
fn remove_folder(root: &Path, generation: &Arc<()>) {
    let mut all = folders();
    if all.get(root).is_some_and(|f| Arc::ptr_eq(&f.generation, generation)) {
        all.remove(root);
    }
}

fn deliver_pending(root: &Path, generation: &Arc<()>, pending: HashSet<String>) -> bool {
    let mut all = folders();
    let Some(f) = all.get_mut(root) else { return false };
    // A reclaimed path can already have a new watcher while the old worker exits.
    if !Arc::ptr_eq(&f.generation, generation) {
        return false;
    }
    add_pending(&mut f.pending, root, pending.into_iter().map(PathBuf::from));
    f.waiters.retain(|w| !w.is_closed());
    if !f.waiters.is_empty() {
        let batch: Vec<_> = f.pending.drain().collect();
        for w in f.waiters.drain(..) {
            let _ = w.try_send(batch.clone());
        }
    }
    true
}

/// Source file metadata, excluding generated editor helpers and directory mtimes.
pub type ModStamp = Option<std::collections::BTreeMap<PathBuf, (u64, Option<std::time::SystemTime>)>>;

pub fn mod_stamp(root: &Path) -> ModStamp {
    let mut stamp = std::collections::BTreeMap::new();
    let mut pending = vec![(root.to_path_buf(), 0)];
    let mut count = 0;
    while let Some((dir, depth)) = pending.pop() {
        for entry in std::fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            count += 1;
            if count > 4096 { return None; }
            let path = entry.path();
            let Ok(relative) = path.strip_prefix(root) else { continue };
            if !herdr_shell::application_file_counts(relative) { continue; }
            let meta = std::fs::metadata(&path).ok()?;
            if meta.is_dir() {
                if depth >= 8 { return None; }
                pending.push((path, depth + 1));
            } else if meta.is_file() {
                stamp.insert(relative.to_path_buf(), (meta.len(), meta.modified().ok()));
            }
        }
    }
    Some(stamp)
}

/// The mod a changed path belongs to (`mods/<name>/...`).
pub fn mod_of(rel: &Path) -> Option<String> {
    let mut parts = rel.components();
    (parts.next()?.as_os_str() == "mods").then_some(())?;
    parts.next()?.as_os_str().to_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_revisions_survive_closed_copies_and_rescan_invalidates_all() {
        let (_, changes) = async_channel::unbounded();
        let events = FileEvents {
            changes,
            root: PathBuf::from("/home/probe"),
            revisions: Default::default(),
        };
        let revision = events.revision_provider();
        let first = Path::new("/home/probe/mods/one");
        let other = Path::new("/home/probe/mods/other");
        assert_eq!(revision(first), Some(0));
        assert_eq!(revision(other), Some(0));
        events.edited([&"one".to_string()]);
        assert_eq!(revision(first), Some(1));
        assert_eq!(revision(other), Some(0));
        // No copy registration is needed for a root edited while closed.
        events.edited([&"closed".to_string()]);
        assert_eq!(revision(Path::new("/home/probe/mods/closed")), Some(2));
        let changed = record_event(&events.revisions, Path::new("/home/probe"),
            Ok(notify::Event::new(notify::EventKind::Any).set_flag(notify::event::Flag::Rescan)));
        assert!(revision(first).unwrap() > 2);
        assert!(revision(other).unwrap() > 2);
        assert!(changed.is_empty(), "a rescan must not request mod hot reloads");
        assert_eq!(revision(Path::new("/outside")), None);
    }

    #[test]
    fn a_mod_event_alone_keeps_the_code_copies_share() {
        let base = Path::new("/home/probe");
        let events = FileEvents::for_test(base.to_path_buf());
        let revision = events.revision_provider();
        let root = base.join("mods/one");
        assert_eq!(revision(&root), Some(0));
        let event = notify::Event::new(notify::EventKind::Any).add_path(base.join("mods/one/main.js"));
        assert_eq!(record_event(&events.revisions, base, Ok(event)), vec![PathBuf::from("mods/one/main.js")]);
        assert_eq!(revision(&root), Some(0), "the window decides whether the files changed");
    }

    #[test]
    fn unattributed_events_revalidate_code_without_reloading_mods() {
        let base = Path::new("/home/probe");
        let paths = vec![base.to_path_buf(), base.join("mods"), base.parent().unwrap().to_path_buf()];
        let mut events: Vec<notify::Result<notify::Event>> = paths.into_iter()
            .map(|path| Ok(notify::Event::new(notify::EventKind::Any).add_path(path))).collect();
        events.push(Err(notify::Error::generic("missed events")));
        events.push(Ok(notify::Event::new(notify::EventKind::Any).set_flag(notify::event::Flag::Rescan)));
        for event in events {
            let revisions = Mutex::new(Revisions::default());
            let changed = record_event(&revisions, base, event);
            assert!(revisions.lock().unwrap().all > 0);
            assert!(!changed.contains(&PathBuf::from("mods/one")));
            assert!(!changed.contains(&PathBuf::from("mods/two")));
        }
    }

    #[test]
    fn rescan_keeps_real_edits_without_reloading_other_mods() {
        let base = Path::new("/home/probe");
        let revisions = Mutex::new(Revisions::default());
        let event = notify::Event::new(notify::EventKind::Any)
            .set_flag(notify::event::Flag::Rescan)
            .add_path(base.join("mods/one/main.js"));
        let changed = record_event(&revisions, base, Ok(event));
        assert_eq!(changed, vec![PathBuf::from("mods/one/main.js")]);
        let mut revisions = revisions.into_inner().unwrap();
        assert!(revisions.all > 0);
        revisions.edited("one");
        assert!(revisions.roots[Path::new("mods/one")] > revisions.all);
        assert!(!revisions.roots.contains_key(Path::new("mods/two")));
    }

    #[test]
    fn revision_provider_does_not_keep_receiver_alive_and_recovers_poison() {
        let (tx, changes) = async_channel::unbounded();
        let events = FileEvents {
            changes,
            root: PathBuf::from("/home/probe"),
            revisions: Default::default(),
        };
        let revision = events.revision_provider();
        let state = events.revisions.clone();
        drop(events);
        assert!(tx.is_closed());
        assert!(std::panic::catch_unwind(|| {
            let _lock = state.lock().unwrap();
            panic!("poison revision state");
        }).is_err());
        assert_eq!(revision(Path::new("/home/probe/mods/one")), Some(0));
    }

    #[gpui::test]
    fn a_wait_ends_with_an_error_when_its_watcher_stops(cx: &mut gpui::TestAppContext) {
        let dir = std::env::temp_dir().join(format!("herdr-watch-stop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let result = std::sync::Arc::new(std::sync::Mutex::new(None));
        let received = result.clone();
        let path = dir.to_string_lossy().into_owned();
        cx.background_executor.spawn(async move {
            *received.lock().unwrap() = Some(next_change(path).await);
        }).detach();
        cx.run_until_parked();
        let (root, generation) = {
            let all = folders();
            let (root, folder) = all.iter().find(|(root, _)| root.ends_with(dir.file_name().unwrap())).expect("the wait registered its folder");
            (root.clone(), folder.generation.clone())
        };
        assert!(result.lock().unwrap().is_none(), "nothing changed yet");
        // What a failed native watcher does.
        remove_folder(&root, &generation);
        cx.run_until_parked();
        assert_eq!(*result.lock().unwrap(), Some(Err("stopped watching".to_owned())));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[gpui::test]
    fn native_notifications_reach_a_waiting_test_receiver(cx: &mut gpui::TestAppContext) {
        let (tx, rx) = async_channel::unbounded();
        let pending = test_notifications(tx, cx.background_executor.clone());
        let result = std::sync::Arc::new(std::sync::Mutex::new(None));
        let received = result.clone();
        cx.background_executor.spawn(async move {
            *received.lock().unwrap() = rx.recv().await.ok();
        }).detach();
        cx.run_until_parked();
        let paths = vec![PathBuf::from("settings.json")];
        let sent = paths.clone();
        std::thread::spawn(move || pending.send(sent).unwrap()).join().unwrap();
        cx.executor().advance_clock(std::time::Duration::from_millis(10));
        cx.run_until_parked();
        assert_eq!(*result.lock().unwrap(), Some(paths));
    }

    #[test]
    fn only_what_people_edit_counts() {
        assert!(watched(Path::new("settings.json")));
        assert!(watched(Path::new("mods/agents/main.js")));
        assert!(watched(Path::new("layouts/erik-conversations.json")));
        assert!(!watched(Path::new("view.json")));
        assert!(!watched(Path::new("shared.json")));
        assert!(!watched(Path::new("data/x")));
        assert_eq!(mod_of(Path::new("mods/agents/main.js")).as_deref(), Some("agents"));
    }

    #[test]
    fn files_the_runtime_or_an_editor_writes_into_a_mod_do_not_reload_it() {
        assert!(watched(Path::new("mods/probe")));
        assert!(watched(Path::new("mods/probe/ui.js")));
        assert!(watched(Path::new("mods/probe/target/output.js")));
        assert!(watched(Path::new("mods/probe/lib/jsconfig.json")));
        assert!(!watched(Path::new("mods/probe/jsconfig.json")));
        assert!(!watched(Path::new("mods/probe/gpui-kit.d.ts")));
        assert!(!watched(Path::new("mods/probe/.main.js.swp")));
        assert!(!watched(Path::new("mods/probe/.vscode/settings.json")));
        assert!(!watched(Path::new("mods/probe/main.js~")));
        assert!(!watched(Path::new("mods/probe/lib/gpui-kit.d.ts")));
        assert!(!watched(Path::new("mods/probe/node_modules/x/index.js")));
        assert!(!watched(Path::new("mods/probe/.git/HEAD")));
        assert!(watched(Path::new("mods/probe/mod.json")));
        assert_eq!(mod_of(Path::new("layouts/erik-conversations.json")), None);
    }

    #[test]
    fn pending_paths_deduplicate_and_overflow_to_a_root_invalidation() {
        let root = Path::new("/project");
        let mut pending = HashSet::new();
        add_pending(&mut pending, root, [root.join("same"), root.join("same")]);
        assert_eq!(pending.len(), 1);
        add_pending(&mut pending, root, (0..MAX_PENDING * 10).map(|i| root.join(i.to_string())));
        assert_eq!(pending, HashSet::from(["/project".to_owned()]));
    }

    fn test_repo(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("herdr-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        assert!(std::process::Command::new("git").arg("init").arg("-q").arg(&root).status().unwrap().success());
        root.canonicalize().unwrap()
    }

    // Backends may invalidate a parent rather than name every changed child.
    fn invalidates(changes: &[String], path: &Path) -> bool {
        changes.iter().any(|changed| path.starts_with(changed))
    }

    fn install_watch(root: &Path) {
        // These event tests need an idle watch that buffers between calls.
        let generation = Arc::new(());
        folders().insert(root.to_owned(), Folder {
            _watcher: start_folder(root, generation.clone()).unwrap(),
            generation, waiters: Vec::new(), pending: HashSet::new(),
        });
    }

    fn wait_for_change(root: &Path, path: &Path) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let changes = block_on_until(next_change(root.to_string_lossy().into_owned()), deadline).unwrap();
            if invalidates(&changes, path) {
                return;
            }
        }
    }

    #[test]
    fn cancelled_waits_release_quiet_folders_without_stopping_other_callers() {
        use std::task::{Context, Waker};
        let root = test_repo("cancel");
        let path = root.to_string_lossy().into_owned();
        let mut first = Box::pin(next_change(path.clone()));
        let mut second = Box::pin(next_change(path.clone()));
        let mut context = Context::from_waker(Waker::noop());
        assert!(first.as_mut().poll(&mut context).is_pending());
        assert!(second.as_mut().poll(&mut context).is_pending());
        drop(first);
        assert_eq!(folders().get(&root).unwrap().waiters.len(), 1);
        std::fs::write(root.join("changed"), "yes").unwrap();
        assert!(invalidates(&block_on(second).unwrap(), &root.join("changed")));
        folders().remove(&root);
        std::fs::remove_dir_all(root).unwrap();
        let root = test_repo("cancel-quiet");
        let path = root.to_string_lossy().into_owned();
        for _ in 0..75 {
            let mut wait = Box::pin(next_change(path.clone()));
            assert!(wait.as_mut().poll(&mut context).is_pending());
            drop(wait);
            assert!(!folders().contains_key(&root));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reclaiming_idle_folders_keeps_live_waiters_and_stops_idle_workers() {
        let mut all = std::collections::HashMap::new();
        let mut live = Vec::new();
        let mut workers = Vec::new();
        for i in 0..MAX_FOLDERS {
            let (stop, stopped) = std::sync::mpsc::channel();
            let (tx, rx) = async_channel::bounded(1);
            if i % 3 == 0 {
                drop(rx); // A mod copy closed or its host future was cancelled.
            } else if i % 3 == 1 {
                live.push(rx);
            } else {
                tx.try_send(vec!["changed".into()]).unwrap();
                drop(tx); // The batch was delivered; nothing awaits more changes.
                all.insert(PathBuf::from(i.to_string()), Folder {
                    _watcher: stop, generation: Arc::new(()), waiters: Vec::new(),
                    pending: HashSet::from(["another change".into()]),
                });
                workers.push(stopped);
                continue;
            }
            all.insert(PathBuf::from(i.to_string()), Folder {
                _watcher: stop, generation: Arc::new(()), waiters: vec![tx], pending: HashSet::new(),
            });
            workers.push(stopped);
        }
        reclaim_idle(&mut all);
        assert_eq!(all.len(), live.len());
        for (i, stopped) in workers.iter().enumerate() {
            assert_eq!(stopped.try_recv().unwrap_err(), if i % 3 == 1 {
                std::sync::mpsc::TryRecvError::Empty
            } else {
                std::sync::mpsc::TryRecvError::Disconnected
            });
        }
        // Genuine demand remains bounded; reclamation must not interrupt it.
        reclaim_idle(&mut all);
        assert_eq!(all.len(), live.len());
        drop(live);
        reclaim_idle(&mut all);
        assert!(all.is_empty());
    }

    #[test]
    fn retired_folder_workers_cannot_touch_replacements() {
        let root = test_repo("replacement");
        let retired = Arc::new(());
        let generation = Arc::new(());
        let (stop, _stopped) = std::sync::mpsc::channel();
        let (tx, rx) = async_channel::bounded(1);
        folders().insert(root.clone(), Folder {
            _watcher: stop, generation: generation.clone(), waiters: vec![tx], pending: HashSet::new(),
        });
        remove_folder(&root, &retired);
        assert!(!deliver_pending(&root, &retired, HashSet::from(["stale".into()])));
        assert!(rx.try_recv().is_err());
        assert!(deliver_pending(&root, &generation, HashSet::from(["fresh".into()])));
        assert_eq!(rx.try_recv().unwrap(), vec!["fresh".to_owned()]);
        remove_folder(&root, &generation);
        assert!(!folders().contains_key(&root));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn abandoned_waiters_do_not_leave_an_unbounded_queue() {
        let root = test_repo("overflow");
        install_watch(&root);
        // Inject worker batches: native backends may coalesce real writes, so a
        // filesystem flood cannot deterministically exercise queue overflow.
        let generation = folders().get(&root).unwrap().generation.clone();
        for i in 0..6000 {
            assert!(deliver_pending(&root, &generation, HashSet::from([root.join(format!("file-{i}")).to_string_lossy().into_owned()])));
        }
        let (pending, waiters) = {
            let all = folders();
            let folder = all.get(&root).unwrap();
            (folder.pending.clone(), folder.waiters.len())
        };
        assert_eq!(pending, HashSet::from([root.to_string_lossy().into_owned()]));
        assert_eq!(waiters, 0, "closed waiters must be removed on delivery");
        assert!(invalidates(&block_on(next_change(root.to_string_lossy().into_owned())).unwrap(), &root));
        folders().remove(&root);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn native_recursive_backends_register_only_the_root() {
        let root = test_repo("native-recursive");
        std::fs::create_dir_all(root.join("target/deep")).unwrap();
        std::fs::write(root.join(".gitignore"), "target/\n").unwrap();
        assert_eq!(folder_watch_mode(), RecursiveMode::Recursive);
        assert_eq!(watch_directories(&root).unwrap(), HashSet::from([root.clone()]));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn backend_rescan_invalidates_root_and_refreshes_watches() {
        let root = Path::new("/project");
        let mut pending = HashSet::from(["/project/stale".to_owned()]);
        let directories = HashSet::from([root.to_path_buf(), root.join("sub"), PathBuf::from("/external/git")]);
        let mut removed = HashSet::new();
        let event = notify::Event::new(notify::EventKind::Other).set_flag(notify::event::Flag::Rescan).add_path(root.join("partial"));
        assert!(collect_event(event, root, &directories, &mut pending, &mut removed));
        assert_eq!(pending, HashSet::from(["/project".to_owned()]));
        assert_eq!(removed, directories);
    }

    #[test]
    fn renamed_directory_and_descendants_keep_reporting_changes() {
        check_replaced_directory(true);
    }

    #[test]
    fn replaced_directory_and_descendants_keep_reporting_changes() {
        check_replaced_directory(false);
    }

    fn check_replaced_directory(rename: bool) {
        use std::sync::mpsc::{self, RecvTimeoutError};

        // The future's deadline cannot interrupt git, watch registration, or a blocked poll.
        let (progress, steps) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            replace_directory(rename, |step| progress.send(step).unwrap());
        });
        let mut step = "start the watcher test";
        loop {
            match steps.recv_timeout(std::time::Duration::from_secs(10)) {
                Ok(next) => step = next,
                Err(RecvTimeoutError::Timeout) => panic!("timed out waiting to {step}"),
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        worker.join().unwrap_or_else(|_| panic!("failed to {step}"));
    }

    fn replace_directory(rename: bool, step: impl Fn(&'static str)) {
        step("initialize the test repository with git");
        let root = test_repo(if rename { "renamed" } else { "replaced" });
        step("create sub/deep");
        std::fs::create_dir_all(root.join("sub/deep")).unwrap();
        step("install the folder watch");
        install_watch(&root);
        // The old paths survive in the selected set, but now name new inodes.
        if rename {
            step("rename sub to moved");
            std::fs::rename(root.join("sub"), root.join("moved")).unwrap();
        } else {
            step("remove sub");
            std::fs::remove_dir_all(root.join("sub")).unwrap();
        }
        step("recreate sub/deep");
        std::fs::create_dir_all(root.join("sub/deep")).unwrap();
        step("receive the replacement event for sub");
        wait_for_change(&root, &root.join("sub"));
        step("write sub/deep/after");
        std::fs::write(root.join("sub/deep/after"), "yes").unwrap();
        step("receive the write event for sub/deep/after");
        wait_for_change(&root, &root.join("sub/deep/after"));
        if rename {
            step("write moved/deep/after");
            std::fs::write(root.join("moved/deep/after"), "yes").unwrap();
            step("receive the write event for moved/deep/after");
            wait_for_change(&root, &root.join("moved/deep/after"));
        }
        step("remove the folder watch");
        folders().remove(&root);
        step("remove the test repository");
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Drives a future to its end on this thread (the tests have no executor).
    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        block_on_until(f, std::time::Instant::now() + std::time::Duration::from_secs(10))
    }

    fn block_on_until<F: std::future::Future>(f: F, deadline: std::time::Instant) -> F::Output {
        use std::task::{Context, Poll, Wake, Waker};
        struct Unpark(std::thread::Thread);
        impl Wake for Unpark {
            fn wake(self: std::sync::Arc<Self>) {
                self.0.unpark();
            }
        }
        let waker = Waker::from(std::sync::Arc::new(Unpark(std::thread::current())));
        let mut f = std::pin::pin!(f);
        loop {
            match f.as_mut().poll(&mut Context::from_waker(&waker)) {
                Poll::Ready(v) => return v,
                Poll::Pending => {
                    assert!(std::time::Instant::now() < deadline, "timed out waiting for a folder invalidation");
                    std::thread::park_timeout(std::time::Duration::from_millis(10));
                }
            }
        }
    }

    #[test]
    fn a_watched_folder_reports_changes_and_misses_none_between_waits() {
        let dir = test_repo("between-waits");
        let mut first = Box::pin(next_change(dir.to_string_lossy().into_owned()));
        assert!(first.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())).is_pending());
        std::fs::write(dir.join("a.md"), "one").unwrap();
        let changes = block_on(first).unwrap();
        if !invalidates(&changes, &dir.join("a.md")) {
            wait_for_change(&dir, &dir.join("a.md"));
        }
        // No waiter exists during this write. Wait for its actual delivery,
        // not a fixed sleep or an unrelated leftover batch from the first save.
        std::fs::write(dir.join("b.md"), "two").unwrap();
        wait_for_change(&dir, &dir.join("b.md"));
        folders().remove(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
