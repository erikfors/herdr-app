use std::{
    cell::{Cell, OnceCell, RefCell},
    rc::Rc,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use webview2_com::{
    BrowserProcessExitedEventHandler, CallDevToolsProtocolMethodCompletedHandler, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    DownloadStartingEventHandler, LaunchingExternalUriSchemeEventHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler, NewWindowRequestedEventHandler,
    PermissionRequestedEventHandler, ProcessFailedEventHandler, SaveAsUIShowingEventHandler,
    ScreenCaptureStartingEventHandler, WebResourceRequestedEventHandler, take_pwstr,
};
use windows::{
    Win32::{
        Foundation::{E_OUTOFMEMORY, E_POINTER, HWND, RECT},
        UI::Shell::SHCreateMemStream,
    },
    core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR, Result as ComResult, w},
};

const URL: &str = "https://document.invalid/preview";
const BROWSER_OPTIONS: &str = "--disable-background-networking \
    --host-resolver-rules=\"MAP * ~NOTFOUND\" --proxy-server=http://document.invalid:1 \
    --proxy-bypass-list=<-loopback> --force-webrtc-ip-handling-policy=disable_non_proxied_udp";
const HTML_HEADERS: &str = "Content-Type: text/html; charset=utf-8\r\n\
    Content-Security-Policy: sandbox allow-scripts; default-src 'none'; \
    script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; \
    font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\
    X-DNS-Prefetch-Control: off\r\nReferrer-Policy: no-referrer\r\n\
    X-Content-Type-Options: nosniff\r\nCache-Control: no-store";
const PDF_HEADERS: &str = "Content-Type: application/pdf\r\nContent-Disposition: inline\r\n\
    X-Content-Type-Options: nosniff\r\nCache-Control: no-store";

pub(super) enum Content {
    Html(Vec<u8>),
    Image(Vec<u8>),
    Pdf(Vec<u8>),
}

impl Content {
    pub(super) fn image(mime: &str, bytes: Vec<u8>) -> Self {
        let data = STANDARD.encode(bytes);
        Self::Image(format!(r#"<!doctype html><style>img{{width:100%}}</style><img alt="Cannot display this image" src="data:{mime};base64,{data}">"#).into_bytes())
    }
}

pub(super) struct View(Rc<State>);

struct State {
    controller: OnceCell<ICoreWebView2Controller>,
    rect: Cell<Option<[i32; 4]>>,
    navigation: Cell<Option<u64>>,
    status: RefCell<Result<bool, String>>,
    changed: Box<dyn Fn()>,
}

impl View {
    pub(super) fn new(parent: isize, content: Content, changed: impl Fn() + 'static) -> Result<Self, String> {
        let state = Rc::new(State {
            controller: OnceCell::new(),
            rect: Cell::new(None),
            navigation: Cell::new(None),
            status: RefCell::new(Ok(false)),
            changed: Box::new(changed),
        });
        let profile = tempfile::Builder::new()
            .prefix("herdr-document-")
            .tempdir()
            .map_err(|e| format!("Cannot create a private WebView2 folder: {e}"))?;
        let folder = HSTRING::from(profile.path().as_os_str());
        let weak = Rc::downgrade(&state);
        let handler =
            CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
                if let Some(state) = weak.upgrade() {
                    state.check(result.and_then(|()| {
                        let environment = environment.ok_or(E_POINTER)?;
                        state.open(environment, parent, profile, content)
                    }));
                }
                Ok(())
            }));
        let options = CoreWebView2EnvironmentOptions::default();
        unsafe {
            options.set_additional_browser_arguments(BROWSER_OPTIONS.into());
            let options: ICoreWebView2EnvironmentOptions = options.into();
            CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &folder, &options, &handler)
                .map_err(|e| format!("Cannot start WebView2: {e}"))?;
        }
        Ok(Self(state))
    }

    pub(super) fn place(&self, rect: Option<[i32; 4]>) {
        if self.0.rect.replace(rect) != rect {
            self.0.check(self.0.place());
        }
    }

    pub(super) fn status(&self) -> Result<bool, String> {
        self.0.status.borrow().clone()
    }

    pub(super) fn bounds(&self) -> Option<[i32; 4]> {
        self.0.rect.get()
    }

    #[cfg(test)]
    pub(super) fn title(&self) -> String {
        let mut title = PWSTR::null();
        unsafe {
            self.0.controller.get().unwrap().CoreWebView2().unwrap().DocumentTitle(&mut title).unwrap();
            take_pwstr(title)
        }
    }
}

impl Drop for State {
    fn drop(&mut self) {
        if let Some(controller) = self.controller.get() {
            let _ = unsafe { controller.Close() };
        }
    }
}

impl State {
    fn check(&self, result: ComResult<()>) {
        if let Err(error) = result {
            self.finish(Err(format!("WebView2: {error}")));
        }
    }

    fn finish(&self, status: Result<bool, String>) {
        if self.status.borrow().is_err() {
            return;
        }
        if status.is_err()
            && let Some(controller) = self.controller.get()
        {
            let _ = unsafe { controller.SetIsVisible(false) };
        }
        *self.status.borrow_mut() = status;
        (self.changed)();
    }

    fn place(&self) -> ComResult<()> {
        let Some(controller) = self.controller.get() else {
            return Ok(());
        };
        unsafe {
            if let Some([left, top, right, bottom]) = self.rect.get()
                && self.status.borrow().is_ok()
            {
                controller.SetBounds(RECT {
                    left,
                    top,
                    right,
                    bottom,
                })?;
                controller.SetIsVisible(true)
            } else {
                controller.SetIsVisible(false)
            }
        }
    }

    fn open(
        self: &Rc<Self>,
        environment: ICoreWebView2Environment,
        parent: isize,
        profile: tempfile::TempDir,
        content: Content,
    ) -> ComResult<()> {
        let environment10 = environment.cast::<ICoreWebView2Environment10>()?;
        let weak = Rc::downgrade(self);
        let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
            let Some(state) = weak.upgrade() else {
                if let Some(controller) = controller {
                    unsafe { controller.Close()? };
                }
                return Ok(());
            };
            state.check(result.and_then(|()| {
                let controller = controller.ok_or(E_POINTER)?;
                let controller = state.controller.get_or_init(|| controller);
                state.place()?;
                state.load(controller, environment, content)
            }));
            Ok(())
        }));
        unsafe {
            let options = environment10.CreateCoreWebView2ControllerOptions()?;
            options.SetIsInPrivateModeEnabled(true)?;
            environment10.CreateCoreWebView2ControllerWithOptions(HWND(parent as _), &options, &handler)?;
            let mut profile_until_exit = Some((environment10.clone(), profile));
            environment10.add_BrowserProcessExited(
                &BrowserProcessExitedEventHandler::create(Box::new(move |_, _| {
                    drop(profile_until_exit.take());
                    Ok(())
                })),
                &mut 0,
            )
        }
    }

    fn load(
        self: &Rc<Self>,
        controller: &ICoreWebView2Controller,
        environment: ICoreWebView2Environment,
        content: Content,
    ) -> ComResult<()> {
        let (bytes, headers, scripts) = match content {
            Content::Html(bytes) => (bytes, HTML_HEADERS, true),
            Content::Image(bytes) => (bytes, HTML_HEADERS, false),
            Content::Pdf(bytes) => (bytes, PDF_HEADERS, false),
        };
        unsafe {
            controller
                .cast::<ICoreWebView2Controller4>()?
                .SetAllowExternalDrop(false)?;
            let web = controller.CoreWebView2()?.cast::<ICoreWebView2_27>()?;
            let settings = web.Settings()?.cast::<ICoreWebView2Settings7>()?;
            settings.SetIsScriptEnabled(scripts)?;
            settings.SetIsWebMessageEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            settings.SetAreDevToolsEnabled(false)?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
            settings.SetAreDefaultScriptDialogsEnabled(false)?;
            settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
            settings.SetIsStatusBarEnabled(false)?;
            settings.SetIsBuiltInErrorPageEnabled(false)?;
            settings.SetIsPasswordAutosaveEnabled(false)?;
            settings.SetIsGeneralAutofillEnabled(false)?;
            settings.SetIsSwipeNavigationEnabled(false)?;
            settings.SetHiddenPdfToolbarItems(
                COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE
                    | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_SAVE_AS
                    | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_PRINT
                    | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_MORE_SETTINGS
                    | COREWEBVIEW2_PDF_TOOLBAR_ITEMS_FULL_SCREEN,
            )?;
            web.SetIsMuted(true)?;
            web.add_NewWindowRequested(
                &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                    args.ok_or(E_POINTER)?.SetHandled(true)
                })),
                &mut 0,
            )?;
            web.add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(|_, args| args.ok_or(E_POINTER)?.SetCancel(true))),
                &mut 0,
            )?;
            web.add_SaveAsUIShowing(
                &SaveAsUIShowingEventHandler::create(Box::new(|_, args| args.ok_or(E_POINTER)?.SetCancel(true))),
                &mut 0,
            )?;
            web.add_ScreenCaptureStarting(
                &ScreenCaptureStartingEventHandler::create(Box::new(|_, args| {
                    args.ok_or(E_POINTER)?.SetCancel(true)
                })),
                &mut 0,
            )?;
            web.add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    args.ok_or(E_POINTER)?.SetCancel(true)
                })),
                &mut 0,
            )?;
            web.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                    args.ok_or(E_POINTER)?.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
                })),
                &mut 0,
            )?;
            web.add_FrameNavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(|_, args| {
                    args.ok_or(E_POINTER)?.SetCancel(true)
                })),
                &mut 0,
            )?;
            let blocked = environment.CreateWebResourceResponse(None, 403, w!("Forbidden"), w!(""))?;
            let stream = SHCreateMemStream(Some(&bytes)).ok_or(E_OUTOFMEMORY)?;
            let document =
                environment.CreateWebResourceResponse(&stream, 200, w!("OK"), &HSTRING::from(headers))?;
            web.AddWebResourceRequestedFilterWithRequestSourceKinds(
                w!("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )?;
            web.add_WebResourceRequested(
                &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                    let args = args.ok_or(E_POINTER)?;
                    args.SetResponse(&blocked)?;
                    let mut uri = PWSTR::null();
                    args.Request()?.Uri(&mut uri)?;
                    if take_pwstr(uri) == URL {
                        args.SetResponse(&document)?;
                    }
                    Ok(())
                })),
                &mut 0,
            )?;
            self.observe(&web)?;
            self.navigate(&web, 0)
        }
    }

    fn navigate(self: &Rc<Self>, web: &ICoreWebView2, step: usize) -> ComResult<()> {
        const POLICY: &[(PCWSTR, PCWSTR)] = &[
            (
                w!("Page.setInterceptFileChooserDialog"),
                w!(r#"{"enabled":true,"cancel":true}"#),
            ),
            (
                w!("Network.emulateNetworkConditions"),
                w!(r#"{"offline":true,"latency":0,"downloadThroughput":0,"uploadThroughput":0}"#),
            ),
        ];
        unsafe {
            let Some(&(method, params)) = POLICY.get(step) else {
                return web.Navigate(&HSTRING::from(URL));
            };
            let weak = Rc::downgrade(self);
            let next = web.clone();
            web.CallDevToolsProtocolMethod(
                method,
                params,
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, _| {
                    if let Some(state) = weak.upgrade() {
                        state.check(result.and_then(|()| state.navigate(&next, step + 1)));
                    }
                    Ok(())
                })),
            )
        }
    }

    fn observe(self: &Rc<Self>, web: &ICoreWebView2) -> ComResult<()> {
        unsafe {
            let weak = Rc::downgrade(self);
            web.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    let args = args.ok_or(E_POINTER)?;
                    args.SetCancel(true)?;
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    if take_pwstr(uri) == URL
                        && let Some(state) = weak.upgrade()
                        && state.navigation.get().is_none()
                    {
                        let mut id = 0;
                        args.NavigationId(&mut id)?;
                        state.navigation.set(Some(id));
                        args.SetCancel(false)?;
                    }
                    Ok(())
                })),
                &mut 0,
            )?;
            let weak = Rc::downgrade(self);
            web.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                    if let Some(state) = weak.upgrade() {
                        state.check(state.completed(args));
                    }
                    Ok(())
                })),
                &mut 0,
            )?;
            let weak = Rc::downgrade(self);
            web.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                    if let Some(state) = weak.upgrade() {
                        state.finish(Err("A WebView2 process failed".into()));
                    }
                    Ok(())
                })),
                &mut 0,
            )
        }
    }

    fn completed(&self, args: Option<ICoreWebView2NavigationCompletedEventArgs>) -> ComResult<()> {
        let args = args.ok_or(E_POINTER)?;
        unsafe {
            let mut id = 0;
            args.NavigationId(&mut id)?;
            if self.navigation.get() != Some(id) {
                return Ok(());
            }
            let mut success = BOOL::default();
            args.IsSuccess(&mut success)?;
            let mut status = 0;
            args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?
                .HttpStatusCode(&mut status)?;
            if success.as_bool() && status == 200 {
                self.finish(Ok(true));
            } else {
                let mut error = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.WebErrorStatus(&mut error)?;
                self.finish(Err(format!(
                    "WebView2 navigation failed (HTTP {status}, error {})",
                    error.0
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use webview2_com::CapturePreviewCompletedHandler;
    use windows::Win32::{
        System::Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize, STREAM_SEEK_END, STREAM_SEEK_SET,
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, WS_POPUP,
        },
    };

    #[track_caller]
    fn pump_until(mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < deadline, "WebView2 timed out");
            let mut msg = MSG::default();
            unsafe {
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn check_document(window: HWND, content: Content, verify: impl FnOnce(&ICoreWebView2)) {
        let changed = Rc::new(Cell::new(false));
        let notify = changed.clone();
        let view = View::new(window.0 as isize, content, move || notify.set(true)).unwrap();
        assert_eq!(view.status(), Ok(false));
        view.place(Some([10, 20, 630, 460]));
        pump_until(|| view.status().unwrap());
        assert!(changed.get());
        unsafe {
            let controller = view.0.controller.get().unwrap();
            let web = controller.CoreWebView2().unwrap().cast::<ICoreWebView2_13>().unwrap();
            let mut private = BOOL::default();
            web.Profile().unwrap().IsInPrivateModeEnabled(&mut private).unwrap();
            assert!(private.as_bool());
            let mut muted = BOOL::default();
            web.IsMuted(&mut muted).unwrap();
            assert!(muted.as_bool());
            let settings = web.Settings().unwrap();
            let mut allowed = BOOL::default();
            settings.AreHostObjectsAllowed(&mut allowed).unwrap();
            assert!(!allowed.as_bool());
            settings.IsWebMessageEnabled(&mut allowed).unwrap();
            assert!(!allowed.as_bool());
            let mut folder = PWSTR::null();
            web.Environment()
                .unwrap()
                .cast::<ICoreWebView2Environment7>()
                .unwrap()
                .UserDataFolder(&mut folder)
                .unwrap();
            let folder = std::path::PathBuf::from(take_pwstr(folder));
            assert!(folder.is_dir());
            let mut bounds = RECT::default();
            controller.Bounds(&mut bounds).unwrap();
            assert_eq!(
                [bounds.left, bounds.top, bounds.right, bounds.bottom],
                [10, 20, 630, 460]
            );
            verify(&web);
            view.place(None);
            let mut visible = BOOL::default();
            controller.IsVisible(&mut visible).unwrap();
            assert!(!visible.as_bool());
            drop(web);
            drop(view);
            pump_until(|| !folder.exists());
        }
    }

    fn preview_center(web: &ICoreWebView2) -> [u8; 3] {
        let done = Rc::new(Cell::new(None));
        let result = done.clone();
        let mut png;
        unsafe {
            let stream = SHCreateMemStream(None).unwrap();
            web.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &CapturePreviewCompletedHandler::create(Box::new(move |status| {
                    result.set(Some(status));
                    Ok(())
                })),
            )
            .unwrap();
            pump_until(|| done.take().map(|status| status.unwrap()).is_some());
            let mut size = 0;
            stream.Seek(0, STREAM_SEEK_END, Some(&mut size)).unwrap();
            stream.Seek(0, STREAM_SEEK_SET, None).unwrap();
            png = vec![0u8; size as usize];
            stream
                .Read(png.as_mut_ptr().cast(), size.try_into().unwrap(), None)
                .ok()
                .unwrap();
        }
        let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut pixels).unwrap();
        let center = (info.height / 2 * info.width + info.width / 2) as usize * info.color_type.samples();
        pixels[center..center + 3].try_into().unwrap()
    }

    #[test]
    #[ignore = "requires the Windows WebView2 runtime"]
    fn hidden_document_renders_sandboxed_html_svg_and_pdf() {
        let html = br#"
            <input id="name" type="text">
            <input id="enabled" type="checkbox">
            <select id="color"><option>blue</option><option>red</option></select>
            <button onclick="document.body.style.background = color.value; document.title = [document.querySelector('#name').value, enabled.checked, color.value].join('/')">Test</button>
            <img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='7' height='5'/%3E">
            <script>
              window.onload = async () => {
                document.querySelector('#name').value = 'sample';
                enabled.click();
                color.selectedIndex = 1;
                document.querySelector('button').click();
                const blocked = await fetch('data:text/plain,test').then(() => false, () => true);
                document.title += '/' + [origin, document.images[0].naturalWidth, blocked, navigator.onLine].join('/');
              };
            </script>
        "#;
        let red_page = b"%PDF-1.4\n\
            1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
            2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n\
            3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>\nendobj\n\
            4 0 obj\n<< /Length 26 >>\nstream\n1 0 0 rg 0 0 200 200 re f\nendstream\nendobj\n\
            xref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000219 00000 n \n\
            trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n294\n%%EOF\n";
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            let mut version = PWSTR::null();
            GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version)
                .expect("WebView2 runtime unavailable. The Documents rendering checks did not run");
            assert!(!take_pwstr(version).is_empty(), "WebView2 runtime unavailable");
            let window = CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!(""),
                WS_POPUP,
                0,
                0,
                640,
                480,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let cancelled = Rc::new(Cell::new(false));
            let notify = cancelled.clone();
            drop(View::new(window.0 as isize, Content::Html(Vec::new()), move || notify.set(true)).unwrap());
            check_document(window, Content::Html(html.to_vec()), |web| {
                let mut title = String::new();
                pump_until(|| {
                    let mut value = PWSTR::null();
                    web.DocumentTitle(&mut value).unwrap();
                    title = take_pwstr(value);
                    title.starts_with("sample") && title.matches('/').count() == 6
                });
                assert_eq!(title, "sample/true/red/null/7/true/false");
                pump_until(|| matches!(preview_center(web), [230..=255, 0..30, 0..30]));
            });
            let diagram = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
                <rect width="100" height="100" fill="blue"/>
                <script>document.querySelector('rect').setAttribute('fill', 'red')</script>
            </svg>"#;
            check_document(window, Content::image("image/svg+xml", diagram.to_vec()), |web| {
                let mut script = BOOL::default();
                web.Settings().unwrap().IsScriptEnabled(&mut script).unwrap();
                assert!(!script.as_bool());
                pump_until(|| matches!(preview_center(web), [0..30, 0..30, 230..=255]));
            });
            check_document(window, Content::Pdf(red_page.to_vec()), |web| {
                let mut script = BOOL::default();
                web.Settings().unwrap().IsScriptEnabled(&mut script).unwrap();
                assert!(!script.as_bool());
                pump_until(|| matches!(preview_center(web), [231..=255, 0..30, 0..30]));
            });
            assert!(!cancelled.get());
            DestroyWindow(window).unwrap();
            CoUninitialize();
        }
    }
}
