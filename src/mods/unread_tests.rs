use super::{app_dir, finish_shared, set_shared, shared};
use serde_json::json;
use std::path::Path;

fn validate_home(home: &Path) -> Result<(), &'static str> {
    if !home.is_absolute() { return Err("fictional home must be absolute"); }
    let parent = home.parent().ok_or("home needs a parent")?.canonicalize().map_err(|_| "parent must exist")?;
    if parent.ancestors().any(|p| p.join(".git").exists()) { return Err("home must be outside Git"); }
    if home.exists() {
        let resolved = home.canonicalize().map_err(|_| "home must resolve")?;
        if resolved.parent() != Some(parent.as_path()) { return Err("home must not redirect"); }
        if resolved.join(".git").exists() { return Err("home must be outside Git"); }
    }
    Ok(())
}

#[test]
fn unread_startup_home_guard_rejects_checkout_even_when_ignored() {
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
    assert!(validate_home(&checkout.join("target")).is_err());
    assert!(validate_home(Path::new("fictional-relative-home")).is_err());
}

#[test]
fn unread_startup_shared_records_survive_reopen() {
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize().unwrap();
    let home = checkout.parent().unwrap().join(format!("herdr-menu-27-fictional-{}", std::process::id()));
    validate_home(&home).unwrap();
    assert!(!home.exists(), "never reuse a fictional profile");
    let mut failure = None;
    for phase in ["legacy", "mark", "clear", "verify"] {
        validate_home(&home).unwrap();
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "mods::unread_tests::unread_startup_shared_child", "--nocapture", "--test-threads=1"])
            .env("HERDR_APP_HOME", &home)
            .env("HC_SESSION", format!("fictional-unread-{}", std::process::id()))
            .env("HERDR_UNREAD_PROOF", phase);
        for key in ["HC_TERMINAL", "HC_ADDRESS", "HC_SCOPE", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET",
            "HERDR_TERMINAL", "HERDR_PANE", "HERDR_TAB", "HERDR_SPACE"] {
            command.env_remove(key);
        }
        let output = command.output().unwrap();
        let log = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        if !output.status.success() || !log.contains("1 passed") {
            failure = Some(format!("{phase}: {log}"));
            break;
        }
    }
    if home.exists() { std::fs::remove_dir_all(&home).unwrap(); }
    assert!(failure.is_none(), "{}", failure.unwrap_or_default());
}

#[test]
fn unread_startup_shared_child() {
    let Ok(phase) = std::env::var("HERDR_UNREAD_PROOF") else { return; };
    let home = app_dir();
    validate_home(&home).unwrap();
    assert!(home.file_name().unwrap().to_string_lossy().starts_with("herdr-menu-27-fictional-"));
    std::fs::create_dir_all(&home).unwrap();
    let legacy = json!([{ "id": 4, "name": "Fictional legacy", "members": ["fictional/tab"], "folded": true }]);
    let unread = json!({ "[\"fictional-machine\",\"fictional/space\",\"fictional/tab\"]": true });
    if phase == "legacy" {
        assert!(shared("erik-conversations.unread.v1").is_none());
        set_shared("erik-conversations.v1.fictional/space".into(), legacy.clone());
        set_shared("native-focus-fictional".into(), json!("fictional/pane"));
        set_shared("herdr.seen-fictional".into(), json!(17));
        set_shared("erik-conversations.direct.fictional".into(), json!({ "id": "fictional/tab" }));
    } else {
        assert_eq!(shared("erik-conversations.v1.fictional/space"), Some(legacy));
        assert_eq!(shared("native-focus-fictional"), Some(json!("fictional/pane")));
        assert_eq!(shared("herdr.seen-fictional"), Some(json!(17)));
        assert_eq!(shared("erik-conversations.direct.fictional"), Some(json!({ "id": "fictional/tab" })));
        match phase.as_str() {
            "mark" => set_shared("erik-conversations.unread.v1".into(), unread),
            "clear" => {
                assert_eq!(shared("erik-conversations.unread.v1"), Some(unread));
                set_shared("erik-conversations.unread.v1".into(), json!({}));
            }

            #[test]
            fn grouping_startup_shared_records_survive_reopen() {
                let checkout = Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize().unwrap();
                let home = checkout.parent().unwrap().join(format!("herdr-menu-28-fictional-{}", std::process::id()));
                validate_home(&home).unwrap();
                assert!(!home.exists(), "never reuse a fictional profile");
                let mut failure = None;
                for phase in ["legacy", "group", "verify", "edit", "reopen"] {
                    validate_home(&home).unwrap();
                    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
                    command.args(["--exact", "mods::unread_tests::grouping_startup_shared_child", "--nocapture", "--test-threads=1"])
                        .env("HERDR_APP_HOME", &home)
                        .env("HC_SESSION", format!("fictional-grouping-{}", std::process::id()))
                        .env("HERDR_GROUPING_PROOF", phase);
                    for (key, _) in std::env::vars().filter(|(key, _)| key.starts_with("HC_")) {
                        if key != "HC_SESSION" { command.env_remove(key); }
                    }
                    let output = command.output().unwrap();
                    let log = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
                    if !output.status.success() || !log.contains("1 passed") {
                        failure = Some(format!("{phase}: {log}"));
                        break;
                    }
                }
                if home.exists() { std::fs::remove_dir_all(&home).unwrap(); }
                assert!(failure.is_none(), "{}", failure.unwrap_or_default());
            }

            #[test]
            fn grouping_startup_shared_child() {
                let Ok(phase) = std::env::var("HERDR_GROUPING_PROOF") else { return; };
                let home = app_dir();
                validate_home(&home).unwrap();
                assert!(home.file_name().unwrap().to_string_lossy().starts_with("herdr-menu-28-fictional-"));
                std::fs::create_dir_all(&home).unwrap();
                let group_key = "erik-conversations.v1.fictional/space";
                let binding_key = "erik-conversations.direct.[\"fictional/space\",\"copilot\"]";
                let legacy = json!({ "id": 4, "name": "Fictional legacy", "members": ["fictional/other"], "folded": true, "tint": 2 });
                let group = json!({ "id": 5, "name": "Fictional project", "members": ["fictional/bob"], "folded": true, "tint": 1 });
                let edited = json!({ "id": 5, "name": "Fictional renamed after reopen", "members": ["fictional/bob"], "folded": false, "tint": 1 });
                let binding = json!({ "kind": "bound", "id": "fictional/bob" });
                if phase == "legacy" {
                    set_shared(group_key.into(), json!([legacy]));
                    set_shared(binding_key.into(), binding.clone());
                    set_shared("fictional-unrelated-record".into(), json!({ "keep": 17 }));
                } else {
                    assert_eq!(shared(binding_key), Some(binding));
                    assert_eq!(shared("fictional-unrelated-record"), Some(json!({ "keep": 17 })));
                    match phase.as_str() {
                        "group" => {
                            assert_eq!(shared(group_key), Some(json!([legacy])));
                            set_shared(group_key.into(), json!([legacy, group]));
                        }
                        "verify" => assert_eq!(shared(group_key), Some(json!([legacy, group]))),
                        "edit" => {
                            assert_eq!(shared(group_key), Some(json!([legacy.clone(), group])));
                            set_shared(group_key.into(), json!([legacy, edited]));
                        }
                        "reopen" => assert_eq!(shared(group_key), Some(json!([legacy, edited]))),
                        _ => panic!("unexpected proof phase"),
                    }
                }
                finish_shared();
                assert!(home.join("shared.json").is_file());
                assert_eq!(std::fs::read_dir(home).unwrap().count(), 1, "no sidecars after writer shutdown");
            }
            "verify" => assert_eq!(shared("erik-conversations.unread.v1"), Some(json!({}))),
            _ => panic!("unexpected proof phase"),
        }
    }
    finish_shared();
    assert!(home.join("shared.json").is_file());
    assert_eq!(std::fs::read_dir(home).unwrap().count(), 1, "no sidecars after writer shutdown");
}
