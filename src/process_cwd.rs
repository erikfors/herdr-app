use std::path::PathBuf;

/// A process's working folder. Windows offers no supported way to read another
/// process's current directory, so this always answers `None`.
pub fn read(_pid: u64) -> Option<PathBuf> {
    None
}
