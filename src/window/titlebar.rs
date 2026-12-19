//! The window's own title bar: a layout can hide the system's
//! (`"titlebar": "none"` on its root) and draw one from mods. Nodes with
//! `window_drag` move the window when dragged and maximize it on a
//! double-click; a mod's own control opts out by stopping the mouse-down.
//!
//! The system's title bar is always hidden. With `system`, the app draws a
//! strip in the theme with Windows' own buttons (snap layouts work); with
//! `none`, mods draw the buttons (`window()`).

use super::*;
use crate::layout::Titlebar;

/// How far the pointer moves before a press on a drag node moves the window.
const DRAG_START: f32 = 4.0;
/// Windows' caption height and button width, px at zoom 1.
const WIN_STRIP: f32 = 32.0;
const WIN_BUTTON: f32 = 46.0;

impl AppWindow {
    pub(super) fn titlebar(&self) -> Titlebar {
        self.chrome.titlebar.unwrap_or_default()
    }

    /// Makes the window match the shown layout's title bar. Cheap; runs on every render.
    pub(super) fn apply_titlebar(&mut self, _window: &mut Window) {
        let want = (self.titlebar(), self.chrome.traffic_lights);
        if self.titlebar_applied == Some(want) {
            return;
        }
        self.titlebar_applied = Some(want);
    }

    /// The root's `window_blur`: frosted glass behind the window, else opaque.
    pub(super) fn apply_blur(&mut self, window: &mut Window) {
        let want = self.chrome.window_blur;
        if self.blur_applied == want {
            return;
        }
        self.blur_applied = want;
        window.set_background_appearance(if want { gpui::WindowBackgroundAppearance::Blurred } else { gpui::WindowBackgroundAppearance::Opaque });
    }

    /// What mods know about the window: `window()`.
    pub(super) fn window_json(&self, window: &Window) -> Value {
        // Window buttons are the layout's to draw only where the system draws none.
        let buttons = self.titlebar() == Titlebar::Layout;
        json!({
            "platform": "windows",
            "titlebar": if self.titlebar() == Titlebar::Layout { "none" } else { "system" },
            "buttons": buttons,
            "maximized": window.is_maximized(),
            "fullscreen": window.is_fullscreen(),
            "active": self.window_active,
            "visible": window.is_visible(),
        })
    }

    /// Makes a node move the window when dragged and maximize it on a double-click.
    pub(super) fn window_drag(&self, el: Div, cx: &mut Context<Self>) -> Div {
        el.on_mouse_down(MouseButton::Left, cx.listener(|this, ev: &MouseDownEvent, window, _| {
            if ev.click_count == 2 {
                this.drag_from = None;
                win::toggle_maximize(window);
            } else {
                this.drag_from = Some(ev.position);
            }
        }))
    }

    /// The root's pointer moves: a press on a drag node that moved far enough moves the window.
    pub(super) fn drag_window(&mut self, ev: &MouseMoveEvent, window: &mut Window) {
        let Some(from) = self.drag_from else { return };
        if ev.pressed_button != Some(MouseButton::Left) {
            self.drag_from = None;
            return;
        }
        let d = ev.position - from;
        if d.x.abs() > px(DRAG_START) || d.y.abs() > px(DRAG_START) {
            self.drag_from = None;
            win::start_move(window);
        }
    }

    /// Wraps the layout in what the window itself needs: the `system` title bar strip.
    pub(super) fn window_frame(&self, tree: AnyElement, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        if self.titlebar() == Titlebar::Layout || window.is_fullscreen() {
            return tree;
        }
        let strip = win::strip(window.is_maximized(), cx);
        div().size_full().flex().flex_col().child(strip).child(div().flex_1().min_h_0().flex().child(tree)).into_any_element()
    }

    pub(super) fn window_command(&mut self, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        match name {
            "window.close" => {
                self.drain_documents(window, cx);
                self.close_mods_now(std::time::Instant::now() + Duration::from_millis(250), window, cx);
                crate::place::save(window, cx);
                window.remove_window();
            }
            "window.minimize" => window.minimize_window(),
            "window.maximize" => win::toggle_maximize(window),
            _ => {}
        }
    }
}

mod win {
    use super::*;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
    use windows_sys::Win32::UI::WindowsAndMessaging::{IsZoomed, PostMessageW, SC_MOVE, SW_MAXIMIZE, SW_RESTORE, ShowWindowAsync, WM_SYSCOMMAND};

    fn hwnd(window: &Window) -> Option<HWND> {
        match HasWindowHandle::window_handle(window).ok()?.as_raw() {
            RawWindowHandle::Win32(h) => Some(h.hwnd.get() as HWND),
            _ => None,
        }
    }

    /// Hands the press to Windows' own move loop (snapping included). Posted,
    /// not sent: the loop runs after this event, outside GPUI's handler.
    pub(super) fn start_move(window: &Window) {
        let Some(h) = hwnd(window) else { return };
        // SC_MOVE + HTCAPTION: move with the mouse, not the keyboard.
        unsafe {
            ReleaseCapture();
            PostMessageW(h, WM_SYSCOMMAND, (SC_MOVE | 2) as usize, 0);
        }
    }

    /// GPUI's zoom only maximizes.
    pub(super) fn toggle_maximize(window: &Window) {
        let Some(h) = hwnd(window) else { return };
        unsafe {
            ShowWindowAsync(h, if IsZoomed(h) != 0 { SW_RESTORE } else { SW_MAXIMIZE });
        }
    }

    /// The `system` title bar: a strip in the theme, Windows' buttons on the
    /// right. Windows itself handles the areas (drag, snap layouts, double-click).
    pub(super) fn strip(maximized: bool, _cx: &mut Context<AppWindow>) -> AnyElement {
        let button = |id: &'static str, icon: &'static [u8], area: WindowControlArea, hover: Hsla, hover_text: Hsla| {
            div()
                .id(id)
                .group(id)
                .window_control_area(area)
                .w(settings::z(WIN_BUTTON))
                .h_full()
                .flex()
                .items_center()
                .justify_center()
                .hover(move |s| s.bg(hover))
                .child(svg().data(icon).size(settings::z(16.0)).text_color(c("dim"))
                    .group_hover(id, move |s| s.text_color(hover_text)))
        };
        let red: Hsla = rgb(0xc42b1c).into();
        div()
            .flex_none()
            .h(settings::z(WIN_STRIP))
            .w_full()
            .flex()
            .child(div().flex_1().h_full().window_control_area(WindowControlArea::Drag))
            .child(button("win-min", include_bytes!("../../defaults/mods/tabs/win-min.svg"), WindowControlArea::Min, c("raised"), c("foreground")))
            .child(button("win-max", if maximized { include_bytes!("../../defaults/mods/tabs/win-restore.svg") } else { include_bytes!("../../defaults/mods/tabs/win-max.svg") }, WindowControlArea::Max, c("raised"), c("foreground")))
            .child(button("win-close", include_bytes!("../../defaults/mods/tabs/win-close.svg"), WindowControlArea::Close, red, gpui::white()))
            .into_any_element()
    }
}
