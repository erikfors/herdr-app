#[gpui::test]
#[ignore = "requires a prepared tree session with a live test core"]
fn native_tree_close_observer(cx: &mut gpui::TestAppContext) {
    use serde_json::json;
    require_window_child("native_tree_close_observer");
    let home = crate::mods::app_dir();
    let parent = home.parent().unwrap();
    assert!(home.is_absolute() && parent.file_name().unwrap().to_str().unwrap().starts_with("herdr-tree-29-fictional-"));
    assert!(parent.ancestors().all(|p| !p.join(".git").exists()));
    assert!(std::env::var("HC_SESSION").unwrap().starts_with("tree29-"));
    let bin = std::path::PathBuf::from(std::env::var("HERDR_TREE_NATIVE_CORE").unwrap());
    assert!(bin.is_absolute() && bin.is_file());
    crate::core_bin::use_core(bin);
    let core = crate::hc::Core::connect().unwrap();
    let before = core.call("doc.get", json!({"name":"herdr-app"})).unwrap();
    assert!(before["value"]["spaces"][0]["tabs"].as_array().unwrap().iter().any(|t| t["id"] == "fictional-root"));
    let unrelated = std::env::var("HERDR_TREE_UNRELATED").unwrap();
    assert_eq!(core.call("terminal.get", json!({"terminal":unrelated})).unwrap()["state"], "live");
    crate::mods::write_workspace().unwrap();
    std::fs::create_dir_all(home.join("layouts")).unwrap();
    std::fs::write(home.join("layouts/tree-proof.json"), json!({
        "id":"tree-proof", "type":"row", "children":[
            {"id":"native-tabs", "type":"block", "content":{"tab":"active"}}
        ]
    }).to_string()).unwrap();
    cx.update(crate::mods::init);
    let requests = crate::mods::install_policy();
    crate::mods::set_shared("layout".into(), json!("tree-proof"));
    crate::mods::set_shared("frame.welcomed".into(), json!(true));
    let (view, cx) = cx.add_window_view(|window, cx| super::AppWindow::with_file_events(
        core.clone(), requests, Some(crate::files::FileEvents::for_test(home.clone())), window, cx));
    let mut observed = false;
    for _ in 0..50 {
        cx.executor().advance_clock(std::time::Duration::from_millis(500));
        cx.run_until_parked();
        observed = view.update(cx, |this, _| {
            this.model.tab("fictional-root").is_none()
                && this.model.pane_of(&unrelated).is_some()
                && this.model.tab("fictional-mixed").is_some_and(|tab| tab.root.find("fictional-mod").is_some())
        });
        if observed { break; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(observed, "Native reopen must remove exited terminal panes and retain unrelated terminal/mod panes.");
    let mut persisted = false;
    for _ in 0..30 {
        cx.executor().advance_clock(std::time::Duration::from_millis(500));
        cx.run_until_parked();
        let after = core.call("doc.get", json!({"name":"herdr-app"})).unwrap();
        persisted = after["value"]["spaces"].as_array().unwrap().iter().all(|s|
            s["tabs"].as_array().unwrap().iter().all(|t| t["id"] != "fictional-root"));
        if persisted { break; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(persisted, "Native automatic cleanup must reach the shared document.");
}
