#[gpui::test]
fn subagent_disclosure_opens_in_the_parent_pane_and_returns(cx: &mut gpui::TestAppContext) {
    in_own_process(cx, |cx| {
        use crate::model::Tab;
        use serde_json::json;

        let (view, cx) = open_window(cx, "erik-conversations",
            include_str!("../../defaults/mods/erik-conversations/main.js"), json!({
                "id":"root", "type":"row", "children":[
                    {"id":"chats", "type":"block", "size":{"px":280}, "content":{"mod":"erik-conversations"}},
                    {"id":"terminal", "type":"block", "content":{"tab":"active"}}
                ]
            }));
        cx.simulate_resize(gpui::size(gpui::px(940.0), gpui::px(800.0)));
        view.update_in(cx, |this, window, cx| {
            this.model.add_space("s", "Fictional", "", Tab::new("t", "Terminal", "pt", "t1"));
            this.model.add_tab_unselected("s", Tab::new("parent", "Search", "pp", "t2"));
            crate::mods::set_shared("erik-conversations.workspace-terminal.[null,\"s\"]".into(), json!({"tab":"t"}));
            this.model.select_tab("t");
            this.model.focus_pane("pt");
            this.documents.entry(String::new()).or_default().available = true;
            this.terminals_listed(json!({"terminals":[
                {"address":"t1","state":"live","argv":["pwsh"]},
                {"address":"t2","state":"live","argv":["copilot"]},
                {"address":"t3","state":"live","parent":"t2","name":"History review",
                    "status":{"app":"copilot","state":"working"}}
            ]}), window, cx);
            this.sync(window, cx);
        });
        let draw = |cx: &mut gpui::VisualTestContext| {
            cx.run_until_parked();
            cx.update(|window, cx| window.draw(cx).clear(cx));
        };
        draw(cx);
        let parent = cx.debug_bounds("chat-parent").unwrap();
        let fold = cx.debug_bounds("children-parent").unwrap();
        assert!(fold.top() >= parent.bottom());
        cx.simulate_click(fold.center(), Default::default());
        draw(cx);
        view.update(cx, |this, _| assert_eq!(this.model.active_tab().unwrap().id, "t"));
        let child = cx.debug_bounds("helper-t3").unwrap();
        assert!(child.top() >= fold.bottom());
        cx.simulate_click(child.center(), Default::default());
        draw(cx);
        view.update(cx, |this, _| {
            assert_eq!(this.model.active_tab().unwrap().id, "parent");
            assert_eq!(this.swapped.get("pp").map(String::as_str), Some("t3"));
            assert_eq!(this.model.address_of("pp").as_deref(), Some("t2"));
            assert!(this.overlays.is_empty());
        });
        cx.simulate_click(fold.center(), Default::default());
        draw(cx);
        assert!(cx.debug_bounds("helper-t3").is_none());
        view.update(cx, |this, _| assert_eq!(this.swapped.get("pp").map(String::as_str), Some("t3")));
        view.update_in(cx, |this, window, cx| {
            this.model.select_tab("t");
            this.sync(window, cx);
        });
        draw(cx);
        view.update(cx, |this, _| assert_eq!(this.swapped.get("pp").map(String::as_str), Some("t3")));
        cx.simulate_click(parent.center(), Default::default());
        draw(cx);
        view.update(cx, |this, _| {
            assert!(this.swapped.is_empty());
            assert_eq!(this.model.focused_pane().as_deref(), Some("pp"));
        });
    });
}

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
