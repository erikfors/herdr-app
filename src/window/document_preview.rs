use super::document_view::{Content, View};
use super::{AppWindow, Content as Block, c, settings};
use crate::links;
use gpui::{AnyElement, Context, PromptButton, PromptLevel, Window, canvas, div, prelude::*};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde_json::{Value, json};
use std::ffi::OsString;
use std::fs::File;
use std::io::Read;
use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
use std::path::{Component, Path, PathBuf, Prefix};
use std::rc::Rc;
use std::sync::mpsc::Sender;
use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::{GetFocus, SetFocus},
    WindowsAndMessaging::IsChild,
};

const LIMIT: u64 = 16 * 1024 * 1024;
const OUTSIDE: &str = "Choose a file inside the focused terminal's local folder";

pub(super) fn is_panel(node: &super::Node) -> bool {
    node.id == "documents" && matches!(node.content(), Some(Block::Mod { name, .. }) if name == "files")
}

fn hwnd(window: &Window) -> Option<isize> {
    match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Win32(handle) => Some(handle.hwnd.get()),
        _ => None,
    }
}

pub(super) fn return_keyboard(window: &Window) {
    let Some(parent) = hwnd(window) else { return };
    unsafe {
        if IsChild(parent as _, GetFocus()) != 0 {
            SetFocus(parent as _);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Format {
    Html,
    Pdf,
    Svg,
    Png,
}

impl Format {
    fn for_path(path: &Path) -> Option<Self> {
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "html" | "htm" => Some(Self::Html),
            "pdf" => Some(Self::Pdf),
            "svg" => Some(Self::Svg),
            "png" => Some(Self::Png),
            _ => None,
        }
    }

    fn parse(path: &Path, interactive: bool) -> Result<Self, String> {
        match (Self::for_path(path), interactive) {
            (Some(Self::Html), true) => Ok(Self::Html),
            (Some(Self::Html), false) => {
                Err("To run trusted HTML, pass --interactive true. Use Files for source.".into())
            }
            (_, true) => Err("Only HTML accepts --interactive true".into()),
            (Some(format), false) => Ok(format),
            (None, false) => Err("Documents can render PDF, SVG, PNG or standalone HTML".into()),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Html => "Interactive HTML",
            Self::Pdf => "PDF",
            Self::Svg => "SVG",
            Self::Png => "PNG",
        }
    }
}

fn open_verified(path: &Path) -> Result<File, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open the document: {e}"))?;
    let mut name = vec![0u16; 32768];
    let len = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), name.as_mut_ptr(), name.len() as u32, 0) }
        as usize;
    if len == 0 || len >= name.len() {
        return Err("Cannot verify the document path".into());
    }
    if PathBuf::from(OsString::from_wide(&name[..len])) != path || !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("Document changed or is not a regular file".into());
    }
    Ok(file)
}

fn relative_path<'a>(root: &Path, path: &'a Path) -> Result<&'a Path, String> {
    if !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || !root.is_absolute()
    {
        return Err(OUTSIDE.into());
    }
    let relative = if path.is_absolute() {
        path.strip_prefix(root).map_err(|_| OUTSIDE)?
    } else {
        path
    };
    if relative.components().any(|part| match part {
        Component::Normal(name) => name.to_string_lossy().contains(':'),
        Component::CurDir => false,
        _ => true,
    }) {
        return Err(OUTSIDE.into());
    }
    Ok(relative)
}

fn snapshot(root: &Path, path: &Path, format: Format) -> Result<(PathBuf, Content), String> {
    let relative = relative_path(root, path)?;
    let root = root
        .canonicalize()
        .map_err(|e| format!("Cannot open the terminal folder: {e}"))?;
    if !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_)))
    {
        return Err(OUTSIDE.into());
    }
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|e| format!("Cannot locate the document: {e}"))?;
    if !path.starts_with(&root) || Format::parse(&path, format == Format::Html)? != format {
        return Err(OUTSIDE.into());
    }
    let file = open_verified(&path)?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read the document: {e}"))?;
    if bytes.len() as u64 > LIMIT {
        return Err("Document exceeds 16 MiB".into());
    }
    let content = match format {
        Format::Pdf if bytes.starts_with(b"%PDF-") && bytes.trim_ascii_end().ends_with(b"%%EOF") => {
            Content::Pdf(bytes)
        }
        Format::Pdf => return Err("Not a PDF file".into()),
        Format::Html if std::str::from_utf8(&bytes).is_ok() && !bytes.contains(&0) => Content::Html(bytes),
        Format::Html => return Err("Expected a UTF-8 HTML file".into()),
        Format::Svg => Content::image("image/svg+xml", bytes),
        Format::Png => Content::image("image/png", bytes),
    };
    let path = path.to_str().ok_or("The document path is not valid Unicode")?;
    Ok((path.trim_start_matches(r"\\?\").into(), content))
}

#[derive(PartialEq)]
struct Target {
    tab: String,
    terminal: String,
    root: PathBuf,
}

pub(super) struct Preview {
    target: Target,
    path: PathBuf,
    format: Format,
    view: View,
}

impl Preview {
    pub(super) fn status(&self) -> Value {
        let ready = self.view.status();
        let bounds = self.view.bounds();
        let mut status = json!({
            "tab": self.target.tab, "terminal": self.target.terminal,
            "path": self.path, "format": self.format.label(),
            "ready": ready == Ok(true),
            "bounds": bounds, "visible": bounds.is_some() && ready == Ok(true),
        });
        if let Err(error) = ready {
            status["error"] = json!(error);
        }
        status
    }
}

impl AppWindow {
    fn preview_link<'a>(&self, terminal: &str, link: &'a links::Target) -> Option<(Target, Format, &'a str)> {
        let links::Target::File(path) = link else {
            return None;
        };
        let format = Format::for_path(path)?;
        let target = self.preview_target(terminal).ok()?;
        relative_path(&target.root, path).ok()?;
        let metadata = path.metadata().ok()?;
        (metadata.is_file() && metadata.len() <= LIMIT).then_some((target, format, path.to_str()?))
    }

    pub(super) fn open_link_target(
        &self,
        terminal: &str,
        link: &links::Target,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((target, format, path)) = self.preview_link(terminal, link) else {
            return links::open(link);
        };
        let interactive = format == Format::Html;
        let (action, message) = if interactive {
            ("Run HTML in side pane", "Only run HTML from a source you trust.")
        } else {
            ("Open in side pane", "Where do you want to open this file?")
        };
        let choice = window.prompt(
            PromptLevel::Info,
            message,
            Some(path),
            &[
                PromptButton::new(action),
                PromptButton::new("Open with Windows"),
                PromptButton::cancel("Cancel"),
            ],
            cx,
        );
        let args = json!({"path":path, "terminal":target.terminal, "interactive":interactive});
        let link = link.clone();
        cx.spawn_in(window, async move |this, cx| match choice.await {
            Ok(0) => {
                let _ = this.update_in(cx, |this, window, cx| {
                    if this.preview_target(&target.terminal).as_ref() == Ok(&target) {
                        this.run("document.open", args, window, cx);
                    }
                });
            }
            Ok(1) => links::open(&link),
            _ => {}
        })
        .detach();
    }

    fn preview_target(&self, terminal: &str) -> Result<Target, String> {
        if self.layout_problem.is_some()
            || !self.shows_tab()
            || !self.shown_chrome().find("documents").is_some_and(is_panel)
        {
            return Err("This layout has no Documents panel beside the chat".into());
        }
        let space = self.model.active_space().ok_or("No active workspace")?;
        if space.machine.is_some() || crate::wsl::active().is_some() {
            return Err("Document previews require a local Windows terminal".into());
        }
        let tab = space.active_tab().ok_or("No selected chat")?;
        let pane = tab.focused_pane().ok_or("No focused pane")?;
        if tab.root.find(&pane).and_then(|n| n.terminal()) != Some(terminal) || self.swapped.contains_key(&pane) {
            return Err("The requested terminal is not the focused chat".into());
        }
        let root = self
            .cwds
            .get(terminal)
            .ok_or("The terminal's folder is not available yet")?;
        Ok(Target {
            tab: tab.id.clone(),
            terminal: terminal.into(),
            root: root.into(),
        })
    }

    pub(super) fn open_preview(
        &mut self,
        args: Value,
        reply: &mut Option<Sender<Value>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Value {
        let Some(path) = args["path"].as_str().map(PathBuf::from) else {
            return json!({"error":"path must be a string"});
        };
        let interactive = match args["interactive"] {
            Value::Null => false,
            Value::Bool(b) => b,
            _ => return json!({"error":"interactive must be true or false"}),
        };
        let format = match Format::parse(&path, interactive) {
            Ok(format) => format,
            Err(error) => return json!({"error":error}),
        };
        let target = match self.preview_target(args["terminal"].as_str().unwrap_or_default()) {
            Ok(target) => target,
            Err(error) => return json!({"error":error}),
        };
        self.preview_request += 1;
        let request = self.preview_request;
        self.track_launch_view();
        let revision = self.navigation_revision;
        let reply = reply.take();
        let job = cx.background_executor().spawn(async move {
            let result = snapshot(&target.root, &path, format);
            (target, result)
        });
        cx.spawn_in(window, async move |this, cx| {
            let (target, result) = job.await;
            let response = this
                .update_in(cx, |this, window, cx| {
                    this.track_launch_view();
                    if request != this.preview_request
                        || revision != this.navigation_revision
                        || this.preview_target(&target.terminal).as_ref() != Ok(&target)
                    {
                        return json!({"error":"Document request superseded or chat changed"});
                    }
                    let result = result.and_then(|(path, content)| {
                        let parent = hwnd(window).ok_or("Document previews require a Windows window")?;
                        let (changed, updates) = async_channel::bounded(1);
                        let view = View::new(parent, content, move || {
                            let _ = changed.try_send(());
                        })?;
                        let shown = this.run_as("layout.show", json!({"id":"documents"}), false, window, cx);
                        if let Some(error) = shown["error"].as_str() {
                            return Err(error.to_owned());
                        }
                        if !this.shown_chrome().visible_blocks().iter().any(|n| is_panel(n)) {
                            return Err("Documents is inside a hidden panel".into());
                        }
                        cx.spawn(async move |this, cx| {
                            while updates.recv().await.is_ok() {
                                if this.update(cx, |_, cx| cx.notify()).is_err() {
                                    break;
                                }
                            }
                        })
                        .detach();
                        let preview = Rc::new(Preview {
                            target,
                            path,
                            format,
                            view,
                        });
                        let response = preview.status();
                        this.preview = Some(preview);
                        cx.notify();
                        Ok(response)
                    });
                    result.unwrap_or_else(|error| {
                        if reply.is_none() {
                            this.command_error("document.open", &error, window, cx);
                        }
                        json!({"error":error})
                    })
                })
                .unwrap_or_else(|_| json!({"error":"Window closed"}));
            if let Some(reply) = reply {
                let _ = reply.send(response);
            }
        })
        .detach();
        json!({"pending":true})
    }

    pub(super) fn close_preview(&mut self) {
        self.preview_request += 1;
        self.preview = None;
    }

    pub(super) fn sync_preview(&mut self, window: &Window) {
        let Some(preview) = &self.preview else { return };
        if self.preview_target(&preview.target.terminal).as_ref() != Ok(&preview.target) {
            self.close_preview();
        } else if !self.overlays.is_empty() || !self.shown_chrome().visible_blocks().iter().any(|n| is_panel(n)) {
            // A native child would otherwise cover GPUI dialogs and popups.
            if preview.view.bounds().is_some() {
                return_keyboard(window);
                preview.view.place(None);
            }
        }
    }

    pub(super) fn render_preview(&self, cx: &mut Context<Self>) -> AnyElement {
        let preview = self.preview.as_ref().unwrap();
        let button = |id: &'static str, label: &'static str| {
            div()
                .id(id)
                .flex_none()
                .cursor_pointer()
                .px(settings::z(7.))
                .py(settings::z(4.))
                .rounded_md()
                .hover(|s| s.bg(c("hover")))
                .child(label)
        };
        let path = preview.path.to_string_lossy().into_owned();
        let reload =
            json!({"path":path,"terminal":preview.target.terminal,"interactive":preview.format == Format::Html});
        let header = div()
            .flex()
            .items_center()
            .flex_none()
            .px(settings::z(6.))
            .h(settings::z(34.))
            .bg(c("chrome"))
            .child(button("preview-back", "Files").on_click(cx.listener(|this, _, _, cx| {
                this.close_preview();
                cx.notify();
            })))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_color(c("accent"))
                    .child(preview.format.label()),
            )
            .child(
                button("preview-reload", "Reload").on_click(cx.listener(move |this, _, window, cx| {
                    this.run("document.open", reload.clone(), window, cx);
                })),
            )
            .child(
                button("preview-close", "Close").on_click(cx.listener(|this, _, window, cx| {
                    this.close_preview();
                    this.run("layout.hide", json!({"id":"documents"}), window, cx);
                })),
            );
        let mut panel = div()
            .size_full()
            .flex()
            .flex_col()
            .text_size(settings::z(12.))
            .text_color(c("foreground"))
            .child(header)
            .child(
                div()
                    .flex_none()
                    .truncate()
                    .text_ellipsis_start()
                    .px(settings::z(12.))
                    .py(settings::z(5.))
                    .text_color(c("muted"))
                    .child(path),
            );
        match preview.view.status() {
            Ok(true) if self.overlays.is_empty() => {
                let weak = Rc::downgrade(preview);
                panel = panel.child(
                    div().flex_1().min_h_0().child(
                        canvas(
                            |_, _, _| (),
                            move |bounds, _, window, _| {
                                let Some(preview) = weak.upgrade() else { return };
                                let bounds = bounds.intersect(&window.content_mask().bounds);
                                let scale = window.scale_factor();
                                let rect = [bounds.left(), bounds.top(), bounds.right(), bounds.bottom()]
                                    .map(|p| (f32::from(p) * scale).round() as i32);
                                preview
                                    .view
                                    .place((rect[0] < rect[2] && rect[1] < rect[3]).then_some(rect));
                            },
                        )
                        .size_full(),
                    ),
                );
            }
            Ok(true) => {}
            Ok(false) => panel = panel.child(div().p_3().child("Loading document...")),
            Err(error) => {
                preview.view.place(None);
                panel = panel.child(div().p_3().child(error));
            }
        }
        panel.into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_requires_an_explicit_run_and_loads_only_the_chosen_file() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("interactive page.HTML");
        std::fs::write(&file, "<button>Test</button>").unwrap();
        assert!(Format::parse(&file, false).is_err());
        let format = Format::parse(&file, true).unwrap();
        let (path, Content::Html(bytes)) = snapshot(folder.path(), &file, format).unwrap() else {
            panic!()
        };
        assert_eq!(path, file);
        assert_eq!(bytes, b"<button>Test</button>");
    }

    #[test]
    fn documents_refuse_outside_files_streams_and_oversized_input() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("workspace");
        std::fs::create_dir(&root).unwrap();
        let outside = folder.path().join("outside.pdf");
        let pdf = b"%PDF-1.7\n%%EOF\n";
        std::fs::write(&outside, pdf).unwrap();
        let file = root.join("report.pdf");
        std::fs::write(&file, pdf).unwrap();
        let read = |path: &Path| snapshot(&root, path, Format::Pdf);
        assert!(matches!(read(Path::new("report.pdf")), Ok((_, Content::Pdf(data))) if data == pdf));
        assert!(read(&outside).is_err());
        assert!(read(Path::new(r"..\outside.pdf")).is_err());
        assert!(read(Path::new("report.pdf:other.pdf")).is_err());
        assert!(read(Path::new("missing.pdf")).is_err());
        std::fs::write(&file, b"%PDF-1.7\ntruncated").unwrap();
        assert!(read(&file).is_err());
        std::fs::write(&file, "<script>not a PDF</script>").unwrap();
        assert!(read(&file).is_err());
        File::create(&file).unwrap().set_len(LIMIT + 1).unwrap();
        assert_eq!(read(&file).err().unwrap(), "Document exceeds 16 MiB");
    }
}
