import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";

// Shared controls for this mod's windows and menus: theme tokens only.
const stop = (_e, cx) => cx.stop_propagation();

export function uiButton(id, label, action, kind = "secondary", enabled = true) {
  const t = theme();
  const primary = kind === "primary", link = kind === "link";
  return h_flex().id(id).flex_none().h(30).px(link ? 4 : 14).items_center().justify_center().rounded(6)
    .text_size(13).whitespace_nowrap().role("button").accessibility_label(label).tab_index(0)
    .when(primary, el => el.bg(t.solid ?? t.accent).text_color(t.solid_foreground ?? t.background).font_semibold())
    .when(kind === "secondary", el => el.border_1().border_color(t.border).bg(t.raised ?? t.surface).text_color(t.foreground))
    .when(link, el => el.text_color(t.accent))
    .when(!enabled, el => el.opacity(0.45))
    .when(enabled, el => el.cursor_pointer()
      .hover(s => primary ? s.opacity(0.88) : link ? s.underline() : s.bg(t.hover)))
    .on_mouse_down("left", stop)
    .on_key_down((e, cx) => {
      if (enabled && ["enter", "space"].includes(e.key)) { cx.stop_propagation(); return action(cx); }
    })
    .on_click((_e, cx) => { if (enabled) return action(cx); })
    .child(label);
}

export function uiCheckbox(id, label, checked, action, enabled = true) {
  const t = theme();
  return h_flex().id(id).flex_none().h(28).gap(8).items_center().rounded(6).role("check_box")
    .accessibility_label(`${label}, ${checked ? "checked" : "not checked"}`).tab_index(0).text_size(13)
    .text_color(enabled ? t.foreground : t.muted)
    .when(enabled, el => el.cursor_pointer())
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { if (enabled) return action(!checked, cx); })
    .child(div().size(16).flex_none().rounded(4).border_1().flex().items_center().justify_center()
      .border_color(checked ? t.accent : t.border).bg(checked ? t.accent : t.input ?? t.background)
      .when(checked, el => el.child(svg("mods/erik-conversations/check.svg").size(12)
        .text_color(t.accent_foreground ?? t.background))))
    .child(label);
}

export function uiSwitch(id, label, on, action, enabled = true) {
  const t = theme();
  return h_flex().id(id).flex_none().h(28).gap(10).items_center().justify_between().role("switch")
    .accessibility_label(`${label}, ${on ? "on" : "off"}`).tab_index(0).text_size(13).text_color(enabled ? t.foreground : t.muted)
    .when(enabled, el => el.cursor_pointer())
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { if (enabled) return action(!on, cx); })
    .child(div().flex_1().min_w(0).truncate().child(label))
    .child(div().w(34).h(18).flex_none().rounded_full().p(2).flex().when(on, el => el.justify_end())
      .bg(on ? t.accent : t.border).when(!enabled, el => el.opacity(0.5))
      .child(div().size(14).rounded_full().bg(on ? t.accent_foreground ?? t.background : t.foreground)));
}

export function uiLabel(text) {
  return div().text_size(12).text_color(theme().muted).child(text);
}

// A field-like button that lists its options beneath it while open.
// field: { options: [{id, label, disabled, message}], label?, message? }.
// inline: the label sits left of a compact picker, for lists of rows.
export function uiDropdown(owner, id, label, field, value, change, enabled = true, inline = false) {
  const t = theme();
  const options = field?.options ?? [];
  const usable = enabled && options.some(option => option.disabled !== true);
  const current = options.find(option => option.id === value)?.label ?? field?.label ?? "Unavailable";
  const open = owner.picker === id && usable;
  const box = v_flex().id(`${id}-box`).flex_1().min_w(0).gap(4).when(!inline, el => el.child(uiLabel(label)))
    // A press anywhere else closes the list at once.
    .when(open, el => el.on_mouse_down_out((_e, cx) => {
      if (owner.picker !== id) return;
      owner.picker = null;
      cx.notify();
    }));
  const control = h_flex().id(id).h(inline ? 26 : 30).px(10).gap(6).items_center().rounded(6).border_1()
      .border_color(owner.picker === id ? t.accent : t.border).bg(t.input ?? t.background)
      .text_size(13).text_color(usable ? t.foreground : t.muted).role("button").accessibility_label(label).tab_index(0)
      .when(usable, el => el.cursor_pointer().hover(s => s.border_color(t.accent)))
      .when(Boolean(field?.message), el => el.tooltip(field.message))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { if (!usable) return; owner.picker = owner.picker === id ? null : id; cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().child(current))
      .child(svg("mods/erik-conversations/chevron.svg").size(12).text_color(t.muted));
  box.child(inline ? h_flex().gap(8).items_center()
    .child(div().flex_1().min_w(0).truncate().text_size(13).child(label)).child(control.w(120)) : control);
  if (open) {
    box.child(v_flex().id(`${id}-options`).max_h(220).overflow_y_scrollbar().p(4).gap(1).rounded(6)
      .border_1().border_color(t.border).bg(t.popover ?? t.surface)
      .children(options.map((option, index) => {
        const off = option.disabled === true;
        return h_flex().id(`${id}-option-${index}`).h(28).px(8).items_center().rounded(4).text_size(13)
          .text_color(off ? t.muted : t.foreground)
          .when(option.id === value, el => el.bg(t.selected))
          .when(!off, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
          .when(Boolean(option.message), el => el.tooltip(option.message))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            if (off) return;
            owner.picker = null;
            cx.notify();
            return change(option.id, cx);
          })
          .child(div().flex_1().min_w(0).truncate().child(option.label));
      })));
  }
  return box;
}

export function uiError(text) {
  return div().text_size(12).text_color(theme().ansi1).child(text);
}

// The outer card of a frameless window or dialog: a framed card with a
// title strip set off from its body.
export function uiWindow(id, title) {
  const t = theme();
  return v_flex().id(id).w_full().p(18).pt(14).gap(12).rounded(12).border_1().border_color(t.border).shadow_lg()
    .bg(t.popover ?? t.surface).text_size(13).text_color(t.foreground)
    .child(h_flex().w_full().pb(12).gap(8).items_center().border_b_1().border_color(t.border)
      .child(div().w(3).h(16).flex_none().rounded_full().bg(t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(title)));
}

// A titled group of controls inside a window.
export function uiSection(title, ...children) {
  const t = theme();
  return v_flex().w_full().gap(8).p(12).rounded(8).border_1().border_color(t.border).bg(t.background)
    .when(Boolean(title), el => el.child(div().text_size(11).font_semibold().text_color(t.muted).child(title)))
    .children(children.filter(Boolean));
}

export function uiFooter(left, ...right) {
  return h_flex().w_full().pt(4).items_center().justify_between().gap(8)
    .child(left ?? div())
    .child(h_flex().items_center().gap(8).children(right));
}
