//! Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2):
//! the live web app, hidden in WebView2, doing what an open guide page does today with no
//! tab open. Started with `--engine-view <url>` (e.g. `https://lioneye.dev/guide.html`).
//!
//! The page gets exactly the messages a guide page's socket gets (server.rs serve_client:
//! log lines, status, the bar's settings and presses) and sends the same ones back (tooltips
//! for the bar, ticks), over WebView2's own message channel instead of a socket: a page on
//! lioneye.dev can't rely on reaching 127.0.0.1. The page's shim (web/src/proto/engine-bridge.ts)
//! stands in for its WebSocket:
//! - page → exe (wry's `window.ipc.postMessage`): `ws-open` (a socket opened: a new session),
//!   `ws-close`, `ws:<text>` (a message on it), `log:<text>` (for this log)
//! - exe → page: `window.__lioneyeBridge.deliver(<text>)`
//!
//! The window is never shown. It has its own WebView2 folder, apart from the bar's, the
//! poe.ninja window's and your guide's. Run from the tray thread, like the bar (overlay.rs).

use std::{
    sync::mpsc,
    time::{Duration, Instant},
};

use tokio::{runtime::Handle as Runtime, sync::mpsc as async_mpsc, task::JoinHandle};
use tracing::{info, warn};
use windows_sys::Win32::{
    System::{
        Com::{COINIT_APARTMENTTHREADED, CoInitializeEx},
        LibraryLoader::GetModuleHandleW,
    },
    UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassExW, WNDCLASSEXW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
    },
};
use wry::{WebContext, WebView, WebViewBuilder};

use crate::{overlay::Handle, server::AppState};

const CLASS: &str = "LioneyeEngineView";
/// A start that failed (no WebView2) is tried again this long after.
const RETRY: Duration = Duration::from_secs(30);
/// The most page messages handed over per tick; the rest wait for the next one.
const MAX_PER_TICK: usize = 500;

struct Window {
    hwnd: windows_sys::Win32::Foundation::HWND,
    // Dropped before the context it was built with.
    webview: WebView,
    _context: WebContext,
}

/// One connection of the page's (a socket it opened), served by server.rs.
struct Session {
    task: JoinHandle<()>,
    to_exe: async_mpsc::UnboundedSender<String>,
    to_page: async_mpsc::UnboundedReceiver<String>,
}

pub struct EngineView {
    url: String,
    state: AppState,
    runtime: Runtime,
    window: Option<Window>,
    failed: Option<Instant>,
    ipc_tx: mpsc::Sender<String>,
    ipc_rx: mpsc::Receiver<String>,
    session: Option<Session>,
}

impl EngineView {
    pub fn new(url: String, state: AppState, runtime: Runtime) -> Self {
        let (ipc_tx, ipc_rx) = mpsc::channel();
        info!("Engine view: {url}");
        Self { url, state, runtime, window: None, failed: None, ipc_tx, ipc_rx, session: None }
    }

    /// Called from the tray loop (every 250 ms or so).
    pub fn tick(&mut self) {
        if self.window.is_none() && self.failed.is_none_or(|at| at.elapsed() >= RETRY) {
            match self.create() {
                Ok(window) => {
                    self.window = Some(window);
                    self.failed = None;
                }
                Err(err) => {
                    warn!("Engine view didn't start: {err}");
                    self.failed = Some(Instant::now());
                }
            }
        }
        while let Ok(body) = self.ipc_rx.try_recv() {
            self.from_page(body);
        }
        self.to_page();
    }

    fn from_page(&mut self, body: String) {
        if body == "ws-open" {
            self.close_session();
            let (to_exe, from_page) = async_mpsc::unbounded_channel();
            let (to_page_tx, to_page) = async_mpsc::unbounded_channel();
            let task = self
                .runtime
                .spawn(crate::server::bridge_client(self.state.clone(), to_page_tx, from_page));
            self.session = Some(Session { task, to_exe, to_page });
            info!("Engine view connected");
        } else if body == "ws-close" {
            self.close_session();
        } else if let Some(text) = body.strip_prefix("ws:") {
            if let Some(session) = &self.session {
                let _ = session.to_exe.send(text.to_string());
            }
        } else if let Some(text) = body.strip_prefix("log:") {
            info!("Engine view page: {}", text.chars().take(500).collect::<String>());
        }
    }

    /// The session's messages for the page, delivered by running the shim's function.
    fn to_page(&mut self) {
        let (Some(session), Some(window)) = (&mut self.session, &self.window) else { return };
        for _ in 0..MAX_PER_TICK {
            let Ok(text) = session.to_page.try_recv() else { break };
            let Ok(json) = serde_json::to_string(&text) else { continue };
            let script = format!("window.__lioneyeBridge && window.__lioneyeBridge.deliver({json});");
            if let Err(err) = window.webview.evaluate_script(&script) {
                warn!("Engine view message not delivered: {err}");
            }
        }
    }

    fn close_session(&mut self) {
        if let Some(session) = self.session.take() {
            session.task.abort();
        }
    }

    fn create(&self) -> Result<Window, String> {
        unsafe {
            // WebView2 needs a single-threaded COM apartment on this (the tray's) thread.
            CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
        }
        let hwnd = create_window()?;
        let folder = crate::data_dir().join("engine-webview2");
        let mut context = WebContext::new(Some(folder));
        let tx = self.ipc_tx.clone();
        let webview = WebViewBuilder::new_with_web_context(&mut context)
            .with_url(&self.url)
            .with_focused(false)
            .with_devtools(cfg!(debug_assertions))
            .with_ipc_handler(move |request| {
                let _ = tx.send(request.body().clone());
            })
            // Only the app's own site: links and redirects elsewhere are refused.
            .with_navigation_handler({
                let origin = origin(&self.url);
                move |url| origin.as_deref().is_some_and(|origin| url.starts_with(origin))
            })
            .build(&Handle(hwnd))
            .map_err(|err| {
                unsafe { DestroyWindow(hwnd) };
                format!("WebView2 didn't start ({err})")
            })?;
        info!("Engine view ready (hidden)");
        Ok(Window { hwnd, webview, _context: context })
    }
}

impl Drop for EngineView {
    fn drop(&mut self) {
        self.close_session();
        if let Some(window) = self.window.take() {
            let hwnd = window.hwnd;
            drop(window);
            unsafe { DestroyWindow(hwnd) };
        }
    }
}

/// "https://lioneye.dev/guide.html" → "https://lioneye.dev/".
fn origin(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split('/').next()?;
    let scheme = if url.starts_with("https://") { "https" } else { "http" };
    Some(format!("{scheme}://{host}/"))
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// A window that's never shown (off screen, not in the taskbar), to host the WebView.
fn create_window() -> Result<windows_sys::Win32::Foundation::HWND, String> {
    let class = wide(CLASS);
    let title = wide("Lioneye Engine");
    unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        static REGISTER: std::sync::Once = std::sync::Once::new();
        REGISTER.call_once(|| {
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassExW(&wc);
        });
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            class.as_ptr(),
            title.as_ptr(),
            WS_POPUP,
            -32000,
            -32000,
            1280,
            800,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            return Err("couldn't create its window".into());
        }
        Ok(hwnd)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn origins() {
        assert_eq!(super::origin("https://lioneye.dev/guide.html").as_deref(), Some("https://lioneye.dev/"));
        assert_eq!(super::origin("http://127.0.0.1:4173/guide.html").as_deref(), Some("http://127.0.0.1:4173/"));
        assert_eq!(super::origin("file:///x"), None);
    }
}
