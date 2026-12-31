#[gpui::test]
fn chats_sidebar_group_and_empty_space(cx: &mut TestAppContext) {
    in_own_process(cx, |cx| {
        use crate::mods::{set_shared, shared};
        use gpui::{MouseButton, MouseDownEvent, MouseUpEvent};
        use serde_json::json;

        crate::mods::TEST_HOST.set(|module| module
            .async_function("knownAgents", |_| Ok(std::future::pending()))
            .async_function("exec", |_| Ok(std::future::pending()))
        ).unwrap();
        let (view, cx) = open_window(cx, "erik-conversations",
            include_str!("../../defaults/mods/erik-conversations/main.js"), json!({
                "id":"root", "type":"row", "children":[
                    {"id":"chats", "type":"block", "size":{"px":280}, "content":{"mod":"erik-conversations"}},
                    {"id":"terminal", "type":"block", "content":{"tab":"active"}}
                ]
            }));
        view.update_in(cx, |this, window, cx| {
            this.model.add_space("s", "Fictional", "", crate::model::Tab::new("t", "Terminal", "pt", "root-t"));
            this.model.add_tab_unselected("s", crate::model::Tab::new("a", "Garden", "pa", "root-a"));
            set_shared("erik-conversations.workspace-terminal.[null,\"s\"]".into(), json!({"tab":"t"}));
            set_shared("erik-conversations.v1.s".into(), json!([{"id":0, "name":"Projects", "members":["a"], "folded":true}]));
            this.model.select_tab("a");
            this.documents.entry(String::new()).or_default().available = true;
            this.sync(window, cx);
        });
        let center = |cx: &mut gpui::VisualTestContext, id: &'static str| {
            cx.run_until_parked();
            cx.update(|window, cx| window.draw(cx).clear(cx));
            cx.debug_bounds(id).unwrap_or_else(|| panic!("{id} not drawn")).center()
        };
        let header = center(cx, "fold-0");
        cx.simulate_mouse_down(header, MouseButton::Right, Default::default());
        cx.simulate_mouse_up(header, MouseButton::Right, Default::default());
        let delete = center(cx, "chat-action-delete-group");
        cx.simulate_click(delete, Default::default());
        center(cx, "chat-a");
        assert_eq!(shared("erik-conversations.v1.s"), Some(json!([])));
        view.update(cx, |this, _| assert_eq!(this.model.active_tab().unwrap().id, "a"));

        let position = center(cx, "chats-empty");
        cx.simulate_click(position, Default::default());
        cx.run_until_parked();
        view.update(cx, |this, _| assert!(this.overlays.is_empty()));
        cx.simulate_event(MouseDownEvent {
            position, button: MouseButton::Left, click_count: 2, ..Default::default()
        });
        cx.simulate_event(MouseUpEvent {
            position, button: MouseButton::Left, click_count: 2, ..Default::default()
        });
        center(cx, "chat-submit");
        view.update(cx, |this, _| assert_eq!(this.overlays.len(), 1));
        assert_eq!(shared("erik-conversations.chat-launch.v1.[null,\"s\"]"), None);
    });
}

#[gpui::test]
fn new_chat_apply_enter(cx: &mut TestAppContext) {
    in_own_process(cx, |cx| new_chat_after_apply(cx, false, SubmitChat::Enter));
}

#[gpui::test]
fn new_chat_apply_button(cx: &mut TestAppContext) {
    in_own_process(cx, |cx| new_chat_after_apply(cx, false, SubmitChat::Button));
}

#[gpui::test]
fn new_chat_apply_save_enter(cx: &mut TestAppContext) {
    in_own_process(cx, |cx| new_chat_after_apply(cx, true, SubmitChat::Enter));
}

#[gpui::test]
fn new_chat_apply_save_button(cx: &mut TestAppContext) {
    in_own_process(cx, |cx| new_chat_after_apply(cx, true, SubmitChat::Button));
}

enum SubmitChat { Enter, Button }

fn new_chat_after_apply(cx: &mut TestAppContext, save: bool, submit: SubmitChat) {
    use crate::mods::{from_host, set_shared, shared, to_host};
    use herdr_shell::HostValue;
    use serde_json::{Value, json};
    use std::sync::{Mutex, OnceLock};

    static COMMANDS: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
    static CATALOG: OnceLock<()> = OnceLock::new();
    crate::mods::TEST_HOST.set(|module| module
        .async_function("knownAgents", |_| Ok(async {
            Ok(to_host(&json!([{"key":"copilot", "name":"Fictional", "installed":true, "run":["copilot"]}])))
        }))
        .async_function("exec", |args| {
            let argv = from_host(args.value(1)?);
            let request: Value = serde_json::from_str(argv[2].as_str().unwrap()).unwrap();
            let operation = request["operation"].as_str().unwrap().to_owned();
            Ok(async move {
                let mut reply = json!({"identity":"fictional", "revision":"v1", "executable":"fictional.exe"});
                match operation.as_str() {
                    "inspect" => reply["flags"] = json!({"mode":true, "noAutoUpdate":true}),
                    "fingerprint" => (),
                    "catalog" if CATALOG.set(()).is_ok() => reply["models"] = json!([]),
                    // Inherited model selection needs no second catalog to start a chat.
                    "catalog" => return std::future::pending().await,
                    other => panic!("unexpected discovery {other}"),
                }
                Ok(to_host(&json!({"code":0, "stdout":reply.to_string(), "stderr":""})))
            })
        })
        .function("run", |args| {
            COMMANDS.lock().unwrap().push((args.string(0)?.to_owned(), from_host(args.value(1)?)));
            Ok(HostValue::Null)
        })
    ).unwrap();
    let (view, cx) = open_window(cx, "erik-conversations",
        include_str!("../../defaults/mods/erik-conversations/main.js"), json!({
            "id":"root", "type":"row", "children":[
                {"id":"chats", "type":"block", "size":{"px":280}, "content":{"mod":"erik-conversations"}},
                {"id":"terminal", "type":"block", "content":{"tab":"active"}}
            ]
        }));
    view.update_in(cx, |this, window, cx| {
        this.model.add_space("s", "Fictional", "", crate::model::Tab::new("t", "Terminal", "pt", "root-t"));
        set_shared("erik-conversations.workspace-terminal.[null,\"s\"]".into(), json!({"tab":"t"}));
        this.model.select_tab("t");
        this.model.focus_pane("pt");
        this.documents.entry(String::new()).or_default().available = true;
        this.sync(window, cx);
    });
    cx.run_until_parked();
    let click = |cx: &mut gpui::VisualTestContext, id: &'static str| {
        cx.update(|window, cx| window.draw(cx).clear(cx));
        let bounds = cx.debug_bounds(id).unwrap_or_else(|| panic!("{id} not drawn"));
        cx.simulate_click(bounds.center(), Default::default());
        cx.run_until_parked();
    };
    click(cx, "new-chat");
    assert!(CATALOG.get().is_some(), "New chat did not read the initial catalog");
    click(cx, "chat-advanced-settings");
    click(cx, "advanced-autopilot");
    if save {
        click(cx, "advanced-save");
    }
    click(cx, "advanced-apply");
    view.update(cx, |this, _| {
        assert_eq!(this.overlays.len(), 1);
        assert!(this.copies[&this.overlays[0].slot].inst.props["newChat"].is_string());
    });
    let defaults = shared("erik-conversations.launch-profiles.v1");
    if save {
        let workspace = &defaults.unwrap()["workspaces"][0];
        assert_eq!(workspace["workspace"], "s");
        assert_eq!(workspace["fields"]["autopilot"], false);
    } else {
        assert_eq!(defaults, None);
    }
    assert!(COMMANDS.lock().unwrap().is_empty());
    cx.simulate_keystrokes("g a r d e n");
    match submit {
        SubmitChat::Enter => cx.simulate_keystrokes("enter"),
        SubmitChat::Button => click(cx, "chat-submit"),
    }
    cx.run_until_parked();
    let launch = shared("erik-conversations.chat-launch.v1.[null,\"s\"]").expect("New chat did not submit");
    assert_eq!(launch["title"], "garden");
    assert!(launch["token"].as_str().unwrap().starts_with("Chat pending "));
    assert_eq!(*COMMANDS.lock().unwrap(), [("tab.new".into(), json!({
        "space":"s", "name":launch["token"], "focus":true,
        "argv":["fictional.exe", "--mode", "interactive", "--no-auto-update"]
    }))]);
    view.update(cx, |this, _| assert!(this.overlays.is_empty()));
}
