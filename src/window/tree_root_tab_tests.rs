#[gpui::test]
#[ignore = "requires a prepared tree session with a live test core"]
fn native_tree_root_tab_close(cx: &mut gpui::TestAppContext) {
    use serde_json::json;
    require_window_child("native_tree_root_tab_close");
    let home = crate::mods::app_dir();
    let parent = home.parent().unwrap();
    assert!(home.is_absolute() && parent.file_name().unwrap().to_str().unwrap().starts_with("herdr-tree-29-fictional-"));
    assert!(parent.ancestors().all(|p| !p.join(".git").exists()));
    assert!(std::env::var("HC_SESSION").unwrap().starts_with("tree29-"));
    let bin = std::path::PathBuf::from(std::env::var("HERDR_TREE_NATIVE_CORE").unwrap());
    assert!(bin.is_absolute() && bin.is_file());
    crate::core_bin::use_core(bin);
    let core = crate::hc::Core::connect().unwrap();
    let unrelated = std::env::var("HERDR_TREE_UNRELATED").unwrap();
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
    let mut ready = false;
    for _ in 0..30 {
        cx.executor().advance_clock(std::time::Duration::from_millis(500));
        cx.run_until_parked();
        ready = view.update(cx, |this, _| this.model.tab("fictional-root").is_some()
            && this.model.pane_of(&unrelated).is_some()
            && this.documents.get("").is_some_and(|s| s.available));
        if ready { break; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(ready, "Confirmed root tab and unrelated mixed tab must be loaded.");
    view.update_in(cx, |this, window, cx| {
        assert!(this.model.tab("fictional-root").unwrap().root.terminals().is_empty());
        this.run("tab.close", json!({"id":"fictional-root", "confirmed":true}), window, cx);
        assert!(this.model.tab("fictional-root").is_none());
        assert!(this.model.pane_of(&unrelated).is_some());
        assert!(this.model.tab("fictional-mixed").unwrap().root.find("fictional-mod").is_some());
    });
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
    assert!(persisted, "Explicit confirmed root-tab close must persist without removing mixed peers.");
}
