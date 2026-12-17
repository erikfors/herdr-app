import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { props, spaces, panes, theme, run, pickFolder, notify } from "herdr";

function button(id, label, action, active = false) {
  const t = theme();
  return h_flex().id(id).h(28).flex_none().px(7).gap(5).items_center().rounded(6)
    .text_color(active ? t.foreground : t.muted).cursor_pointer()
    .when(active, el => el.bg(t.selected).font_semibold())
    .hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(action).child(label);
}

function newSpace(_event, cx) {
  cx.spawn(async () => {
    try {
      const folder = await pickFolder({ prompt: "Open workspace" });
      if (folder) run("space.new", { folder, machine: "" });
    } catch { notify({ title: "Could not open folder picker", level: "error" }); }
  });
}

function chat(tab, pane) {
  const title = tab.named ? tab.name : `${tab.index}  ${pane?.program?.name ?? pane?.mod ?? "Terminal"}`;
  return button(`chat-${tab.id}`, div().flex_1().min_w(0).truncate().child(title),
    () => run("tab.select", { id: tab.id }), tab.active)
    .tooltip(title).on_mouse_down("right", () => run("tab.rename", { id: tab.id }));
}

export default class Conversations extends View {
  render() {
    const t = theme(), all = spaces(), space = all.find(s => s.active);
    if (props()?.part === "bar") {
      return h_flex().size_full().items_center().gap(4).px(8).text_size(13).border_b(1).border_color(t.border)
        .child(button("menu", "Menu", () => run("app.palette")))
        .child(button("chats", "Chats", () => run("layout.toggle", { id: "sidebar" })))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(space?.folder || space?.name || "Conversations"))
        .child(button("settings", "Settings", () => run("app.settings")));
    }
    const column = v_flex().size_full().min_h(0).p(7).gap(5).text_size(13).text_color(t.foreground);
    if (props()?.part === "rail") {
      return column.id("workspaces").overflow_y_scrollbar().bg(t.surface)
        .child(button("add-space", "+", newSpace).justify_center().tooltip("Open local folder"))
        .children(all.map(s => button(`space-${s.id}`, Array.from(s.name).slice(0, 2).join(""),
          () => run("space.select", { id: s.id }), s.active).h(38).justify_center()
          .tooltip(`${s.name}  ${s.machine ?? "Local"}  ${s.folder}`)
          .on_mouse_down("right", () => run("space.rename", { id: s.id }))));
    }
    if (!space) return column.child(button("open", "Open local folder", newSpace));
    const byTab = new Map(panes().map(p => [p.tab, p]));
    return column.id(`chats-${space.id}`).overflow_y_scrollbar()
      .child(div().px(7).py(6).font_semibold().truncate().child(space.name))
      .child(button("shell", "+ Terminal", () => run("tab.new", { space: space.id })))
      .children(space.tabs.map(tab => chat(tab, byTab.get(tab.id))));
  }
}
