//! Step 1 prototype (plans/web-app.md, "The engine view prototype"; thrown away in step 2):
//! the live web app, hidden in WebView2, doing what an open guide page does today with no
//! tab open. Started with `--engine-view <url>` (e.g. `https://lioneye.dev/guide.html?own`).
//!
//! The page gets a guide page's socket messages (server.rs serve_client: log lines, status,
//! the bar's settings and presses) and may send back only what the plan's bridge lists (the
//! bar's tooltips, ticks, set steps, jumps; server.rs `bridge_allowed`), over WebView2's
//! own message channel instead of a socket: a page on lioneye.dev can't rely on reaching
//! 127.0.0.1. The page's shim (web/src/proto/engine-bridge.ts) stands in for its WebSocket:
//! - page → exe (wry's `window.ipc.postMessage`, accepted only from the app's own origin):
//!   `ws-open` (a socket opened: a new session), `ws-close`, `ws:<text>`, `log:<text>`,
//!   `hb` (every 5 seconds: the page is alive, [`STALLED`])
//! - exe → page: `window.__lioneyeBridge.deliver([<text>, ...])`, once per tick
//!
//! Over the session, besides a guide page's messages: log lines carry their position
//! (`line:<end>|<log id>|<text>`), the page asks `resume:<end>|<log id>` on each connect
//! (watcher.rs), and `req:`/`res:` carry its requests for game data and characters
//! (server.rs `bridge_request`).
//!
//! The window is never shown. It has its own WebView2 folder, apart from the bar's, the
//! poe.ninja window's and your guide's, with background throttling and the GPU off (it's
//! hidden, and the game wants the GPU). Run from the tray thread, like the bar (overlay.rs).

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
use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use crate::{overlay::Handle, server::AppState};

const CLASS: &str = "LioneyeEngineView";
/// A start that failed (no WebView2) is tried again this long after.
const RETRY: Duration = Duration::from_secs(30);
/// The page says "hb" this often (web/src/proto/engine-bridge.ts); any message counts.
/// With nothing from it for [`STALLED`] (a crashed or hung WebView2 process, or the site
/// not loaded), the window is closed and made again. wry 0.57 has no process-failed hook,
/// so this watchdog is how the exe notices (plans/web-app.md section 7).
const STALLED: Duration = Duration::from_secs(45);
/// The most page messages handed over per tick; the rest wait for the next one.
const MAX_PER_TICK: usize = 500;
/// wry's own defaults (replaced when arguments are given), then no background throttling
/// (a hidden page would otherwise slow its timers) and no GPU.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --disable-background-timer-throttling --disable-renderer-backgrounding \
    --disable-backgrounding-occluded-windows --disable-gpu";

struct Window {
    hwnd: windows_sys::Win32::Foundation::HWND,
    // Dropped before the context it was built with.
    webview: WebView,
    _context: WebContext,
}

/// One connection of the page's (a socket it opened), served by server.rs. Dropping it ends
/// the session: server.rs sees the page gone and cleans up.
struct Session {
    _task: JoinHandle<()>,
    to_exe: async_mpsc::UnboundedSender<String>,
    to_page: async_mpsc::UnboundedReceiver<String>,
}

pub struct EngineView {
    url: String,
    /// The app's origin ("https://lioneye.dev"): the only page that may navigate or talk.
    origin: Option<String>,
    state: AppState,
    runtime: Runtime,
    window: Option<Window>,
    failed: Option<Instant>,
    ipc_tx: mpsc::Sender<String>,
    ipc_rx: mpsc::Receiver<String>,
    session: Option<Session>,
    /// The test setup sent after each connect (`--engine-setup`), and whether it's due.
    setup: Option<String>,
    setup_due: bool,
    /// When the page last sent anything (or the window was made).
    heard: Instant,
    /// Windows made again after the page went quiet, this run, and since it last spoke.
    restarts: u32,
    quiet_restarts: u32,
    /// The last delivery failed (logged once).
    undelivered: bool,
}

/// "proto-setup:{code, resetCampaign}" from a PoB code file, for the engine view's test
/// setup (web/src/proto/ProtoSetup.tsx). None (logged) when the file can't be read.
pub fn setup_message(path: &std::path::Path) -> Option<String> {
    match std::fs::read_to_string(path) {
        Ok(code) => {
            info!("Engine view setup: {}", path.display());
            let json = serde_json::json!({ "code": code.trim(), "resetCampaign": true });
            Some(format!("proto-setup:{json}"))
        }
        Err(err) => {
            warn!("Engine view setup not read ({err}). Check --engine-setup {}", path.display());
            None
        }
    }
}

impl EngineView {
    pub fn new(url: String, setup: Option<String>, state: AppState, runtime: Runtime) -> Self {
        let (ipc_tx, ipc_rx) = mpsc::channel();
        let origin = origin(&url);
        if origin.is_none() {
            warn!("Engine view not started: {url} isn't an http(s) address. Check --engine-view");
        } else {
            info!("Engine view: {url}");
        }
        Self {
            url,
            origin,
            state,
            runtime,
            window: None,
            failed: None,
            ipc_tx,
            ipc_rx,
            session: None,
            setup,
            setup_due: false,
            heard: Instant::now(),
            restarts: 0,
            quiet_restarts: 0,
            undelivered: false,
        }
    }

    /// Closes the window (its session ends with it); the next tick makes a new one.
    fn close(&mut self) {
        self.session = None;
        self.setup_due = false;
        if let Some(window) = self.window.take() {
            let hwnd = window.hwnd;
            drop(window);
            unsafe { DestroyWindow(hwnd) };
        }
        // Messages from the old page are dropped with it.
        while self.ipc_rx.try_recv().is_ok() {}
    }

    /// Called from the tray loop (every 250 ms or so).
    pub fn tick(&mut self) {
        if self.origin.is_none() {
            return;
        }
        if self.window.is_none() && self.failed.is_none_or(|at| at.elapsed() >= RETRY) {
            match self.create() {
                Ok(window) => {
                    self.window = Some(window);
                    self.failed = None;
                    self.heard = Instant::now();
                }
                Err(err) => {
                    warn!("Engine view not started: {err}. Install the WebView2 runtime");
                    self.failed = Some(Instant::now());
                }
            }
        }
        while let Ok(body) = self.ipc_rx.try_recv() {
            self.heard = Instant::now();
            self.quiet_restarts = 0;
            self.from_page(body);
        }
        // Longer each time a new window stays silent too (offline, the site down): 45 s,
        // then 1.5, 3, 6 and at most 12 minutes.
        let stalled = STALLED * 2u32.pow(self.quiet_restarts.min(4));
        if self.window.is_some() && self.heard.elapsed() >= stalled {
            self.restarts += 1;
            self.quiet_restarts += 1;
            warn!(
                "Engine view silent for {}s (WebView2 crashed or hung, or the site didn't load): \
                 making it again (restart {})",
                stalled.as_secs(),
                self.restarts
            );
            self.close();
            return;
        }
        self.to_page();
    }

    fn from_page(&mut self, body: String) {
        if body == "hb" {
            // The page's heartbeat: counted above.
        } else if body == "ws-open" {
            let (to_exe, from_page) = async_mpsc::unbounded_channel();
            let (to_page_tx, to_page) = async_mpsc::unbounded_channel();
            let task = self
                .runtime
                .spawn(crate::server::bridge_client(self.state.clone(), to_page_tx, from_page));
            // Replaces (drops, so ends) the one before.
            self.session = Some(Session { _task: task, to_exe, to_page });
            self.setup_due = self.setup.is_some();
            info!("Engine view connected");
        } else if body == "ws-close" {
            self.session = None;
        } else if let Some(text) = body.strip_prefix("ws:") {
            if let Some(session) = &self.session {
                let _ = session.to_exe.send(text.to_string());
            }
        } else if let Some(text) = body.strip_prefix("log:") {
            // One line in the exe's log, whatever the page sent.
            let text: String = text.chars().take(500).collect();
            info!("Engine view page: {}", text.escape_debug());
        }
    }

    /// The session's messages for the page, all of this tick's in one script.
    fn to_page(&mut self) {
        let (Some(session), Some(window)) = (&mut self.session, &self.window) else { return };
        let mut batch = Vec::new();
        let mut ended = false;
        while batch.len() < MAX_PER_TICK {
            match session.to_page.try_recv() {
                Ok(text) => batch.push(text),
                Err(async_mpsc::error::TryRecvError::Empty) => break,
                // server.rs ended the session (it fell behind on the log): the page is told,
                // reconnects and resumes from its kept position.
                Err(async_mpsc::error::TryRecvError::Disconnected) => {
                    ended = true;
                    break;
                }
            }
        }
        // After the session's first messages (the guide's saved data among them).
        if self.setup_due && !batch.is_empty() {
            self.setup_due = false;
            batch.extend(self.setup.clone());
        }
        if ended {
            batch.push("session-closed".into());
        }
        if batch.is_empty() {
            return;
        }
        let Ok(json) = serde_json::to_string(&batch) else { return };
        let script = format!("window.__lioneyeBridge && window.__lioneyeBridge.deliver({json});");
        if let Err(err) = window.webview.evaluate_script(&script) {
            // Once per failure, not every tick (a crashed page is made again by the watchdog).
            if !self.undelivered {
                warn!("Engine view messages not delivered ({err})");
            }
            self.undelivered = true;
        } else {
            self.undelivered = false;
        }
        if ended {
            self.session = None;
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
        let ipc_origin = self.origin.clone();
        let nav_origin = self.origin.clone();
        let webview = WebViewBuilder::new_with_web_context(&mut context)
            .with_url(&self.url)
            .with_focused(false)
            .with_devtools(cfg!(debug_assertions))
            .with_additional_browser_args(BROWSER_ARGS)
            // Only the app's own pages talk to the exe.
            .with_ipc_handler(move |request| {
                let from = origin(&request.uri().to_string());
                if from.is_some() && from == ipc_origin {
                    let _ = tx.send(request.body().clone());
                }
            })
            // Only the app's own site: links and redirects elsewhere are refused.
            .with_navigation_handler(move |url| origin(&url).is_some_and(|o| Some(o) == nav_origin))
            // Nothing is saved to disk from the page.
            .with_download_started_handler(|_, _| false)
            .build(&Handle(hwnd))
            .map_err(|err| {
                unsafe { DestroyWindow(hwnd) };
                format!("WebView2 failed ({err})")
            })?;
        info!("Engine view ready (hidden)");
        Ok(Window { hwnd, webview, _context: context })
    }
}

impl Drop for EngineView {
    fn drop(&mut self) {
        self.close();
    }
}

/// An http(s) address's origin, as compared: "https://LionEye.dev:443/guide.html?own" →
/// "https://lioneye.dev". None for anything else.
fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "https" => "443",
        "http" => "80",
        _ => return None,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let authority = authority.to_ascii_lowercase();
    let authority = match authority.rsplit_once(':') {
        Some((host, port)) if port == default_port => host.to_string(),
        _ => authority,
    };
    Some(format!("{scheme}://{authority}"))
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
            return Err("its window wasn't created. Restart the app".into());
        }
        Ok(hwnd)
    }
}

#[cfg(test)]
mod tests {
    use super::origin;

    #[test]
    fn origins() {
        assert_eq!(origin("https://lioneye.dev/guide.html?own").as_deref(), Some("https://lioneye.dev"));
        assert_eq!(origin("https://LionEye.dev:443/x").as_deref(), Some("https://lioneye.dev"));
        assert_eq!(origin("https://lioneye.dev?own").as_deref(), Some("https://lioneye.dev"));
        assert_eq!(origin("http://127.0.0.1:4173/guide.html").as_deref(), Some("http://127.0.0.1:4173"));
        assert_ne!(origin("https://lioneye.dev.evil.com/"), origin("https://lioneye.dev/"));
        assert!(origin("https://user@lioneye.dev/").is_none());
        assert!(origin("file:///x").is_none());
        assert!(origin("about:blank").is_none());
    }
}
