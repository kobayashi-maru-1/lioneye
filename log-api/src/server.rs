use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{
        ConnectInfo, DefaultBodyLimit, Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use tokio::{
    net::TcpListener,
    sync::{broadcast, watch},
};
use tracing::info;

use crate::pob;
use crate::watcher::Status;
use crate::web_data;

/// The built guide (web/dist), compiled into the exe.
#[derive(RustEmbed)]
#[folder = "../web/dist/"]
struct Assets;

#[derive(Clone)]
pub struct AppState {
    pub lines: broadcast::Sender<String>,
    pub status: watch::Receiver<Status>,
    pub pob: pob::Engine,
    /// The in-game bar's settings, from the guide's Settings page (see overlay.rs).
    pub overlay: Arc<watch::Sender<OverlayConfig>>,
    pub guides: Arc<Guides>,
    /// Tooltips for the in-game bar's buttons, from the guide: panel id → JSON (the Gems
    /// panel's set, Campaign's next steps). Passed on to the bar as is.
    pub tips: Arc<watch::Sender<Tips>>,
    /// The guide's saved data, kept by the exe (saved-state.rs).
    pub saved: Arc<crate::saved_state::SavedState>,
    /// The game log and browser set in the guide's Settings (app-settings.rs).
    pub settings: Arc<crate::app_settings::AppSettings>,
    /// The PoB build file each guide page is linked to; the latest is watched for saves
    /// (pob-files.rs).
    pub pob_links: Arc<crate::pob_files::Links>,
    /// "pob-file:changed" after PoB saves that file.
    pub pob_saved: broadcast::Sender<String>,
    /// The poe.ninja sign-in window: refreshes of the live character (ninja-window.rs).
    pub ninja: crate::ninja_window::Handle,
    /// A newer release on GitHub, and installing it (update.rs).
    pub updater: Arc<crate::update::Updater>,
}

pub type Tips = std::collections::BTreeMap<String, String>;

/// The largest tooltip the guide may send (a big build's gem set is a few KB).
const MAX_TIP: usize = 64 * 1024;
/// How many buttons may have a tooltip.
const MAX_TIPS: usize = 12;

/// "tips:{"gems":…,"campaign":…}": ids are checked panel ids and values checked JSON.
fn tips_message(tips: &Tips) -> String {
    let entries: Vec<String> = tips
        .iter()
        .map(|(id, json)| format!("\"{id}\":{json}"))
        .collect();
    format!("tips:{{{}}}", entries.join(","))
}

/// Tells pages which guide this exe serves, so a page left open across an exe update
/// reloads itself (the guide compares it with the first one it saw).
fn build_message() -> &'static str {
    static BUILD: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    BUILD.get_or_init(|| {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        if let Some(index) = Assets::get("index.html") {
            index.data.hash(&mut hasher);
        }
        // A release that changed only the exe still reloads the page (its footer's version).
        env!("CARGO_PKG_VERSION").hash(&mut hasher);
        format!("build:{:016x}", hasher.finish())
    })
}

/// A button on the in-game bar: the guide panel it jumps to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OverlayButton {
    pub id: String,
    pub label: String,
}

/// Whether the in-game bar shows, and its buttons in order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OverlayConfig {
    pub on: bool,
    pub buttons: Vec<OverlayButton>,
    /// The Tree tooltip opens by itself while the game's passive tree is open
    /// (tree-screen.rs); on unless Settings turns it off.
    #[serde(default = "auto_tree_default", rename = "autoTree")]
    pub auto_tree: bool,
}

fn auto_tree_default() -> bool {
    true
}

impl Default for OverlayConfig {
    /// As the guide's Settings default, until the guide first sends its own.
    fn default() -> Self {
        let button = |id: &str, label: &str| OverlayButton {
            id: id.into(),
            label: label.into(),
        };
        Self {
            on: true,
            buttons: vec![
                button("campaign", "Campaign"),
                button("gear", "Items"),
                button("gems", "Skills"),
                button("tree", "Tree"),
                button("notes", "Notes"),
            ],
            auto_tree: true,
        }
    }
}

/// What the guide sends: buttons are left out when the page doesn't know which panels the
/// build has (Settings opened before the guide), and the last ones are kept.
#[derive(Deserialize)]
struct OverlayUpdate {
    on: bool,
    buttons: Option<Vec<OverlayButton>>,
    /// Left out by a guide from before Auto tree: the last setting is kept.
    #[serde(default, rename = "autoTree")]
    auto_tree: Option<bool>,
}

/// The open guide pages, so a bar button can open one when there's none.
pub struct Guides {
    /// Under one lock, so a guide connecting while a button is clicked can't miss the jump.
    state: Mutex<GuideState>,
    /// Asks the tray thread to open the guide.
    request_open: std::sync::mpsc::Sender<()>,
}

#[derive(Default)]
struct GuideState {
    /// Guide pages connected.
    open: usize,
    /// A jump asked for while no guide was open, for the next one that connects.
    pending: Option<(String, Instant)>,
}

/// How long a jump waits for a guide page to open and connect.
const PENDING_JUMP: Duration = Duration::from_secs(15);

impl Guides {
    pub fn new(request_open: std::sync::mpsc::Sender<()>) -> Self {
        Self {
            state: Mutex::new(GuideState::default()),
            request_open,
        }
    }

    fn lock(&self) -> MutexGuard<'_, GuideState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A guide page connected: the jump waiting for it, if any.
    fn connected(&self) -> Option<String> {
        let mut state = self.lock();
        state.open += 1;
        state
            .pending
            .take()
            .filter(|(_, at)| at.elapsed() < PENDING_JUMP)
            .map(|(id, _)| id)
    }

    fn disconnected(&self) {
        let mut state = self.lock();
        state.open = state.open.saturating_sub(1);
    }

    /// Whether any guide page is connected (PoB stays loaded for it).
    pub fn any_open(&self) -> bool {
        self.lock().open > 0
    }

    /// True when a guide is open; otherwise keeps the jump for the next one to connect.
    fn open_or_wait(&self, id: &str) -> bool {
        let mut state = self.lock();
        if state.open > 0 {
            state.pending = None;
            true
        } else {
            state.pending = Some((id.to_string(), Instant::now()));
            false
        }
    }
}

/// A panel id from the page: short lowercase words only.
fn panel_id(id: &str) -> Option<&str> {
    (!id.is_empty() && id.len() <= 24 && id.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
        .then_some(id)
}

/// A step the bar's Campaign tooltip ticked ("route:<step key>" or "gem:<gem id>"):
/// printable ASCII without spaces, kept short.
fn step_tick(key: &str) -> Option<&str> {
    let (kind, rest) = key.split_once(':')?;
    (matches!(kind, "route" | "gem")
        && !rest.is_empty()
        && key.len() <= 200
        && key.bytes().all(|b| b.is_ascii_graphic()))
    .then_some(key)
}

/// A bar button: tells the open guide pages to jump and brings one up, or opens one.
async fn jump(state: &AppState, id: &str) {
    if state.guides.open_or_wait(id) {
        let _ = state.lines.send(format!("jump:{id}"));
        #[cfg(windows)]
        let _ = tokio::task::spawn_blocking(crate::guide_window::raise).await;
    } else {
        let _ = state.guides.request_open.send(());
    }
}

pub async fn serve(listener: TcpListener, state: AppState) -> anyhow::Result<()> {
    let app = Router::new()
        .route("/ws", get(ws_handler))
        .route(WHOAMI_PATH, get(|| async { WHOAMI }))
        // PoB exports of big builds can pass axum's 2 MB default.
        .route(
            "/api/pob/stats",
            post(pob_stats).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route(
            "/api/pob/compare",
            post(pob_compare).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
        .route("/api/data/{name}", get(web_data))
        .route("/api/ninja/version", get(ninja_version))
        .route("/api/ninja/character", get(ninja_character))
        .route("/api/ninja/characters", get(ninja_characters))
        .route("/api/ninja/signed-in", get(ninja_signed_in))
        .route("/api/ninja/sign-in", post(ninja_sign_in))
        .route("/api/ninja/refresh", post(ninja_refresh))
        .route("/api/app", get(app_info))
        .route("/api/update", get(update_view).post(update_install))
        .route("/api/character", get(character))
        .route("/api/settings", post(update_settings))
        .merge(crate::pob_routes::routes())
        .fallback(static_handler)
        .with_state(state);

    // With the peer's address: PoB file requests answer only this PC (pob-routes.rs).
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}

/// The app's and the bundled PoB's versions, and the exe's settings, for the guide's footer
/// and Settings page.
async fn app_info(State(state): State<AppState>, headers: HeaderMap) -> Response {
    // A GET from the page itself carries no Origin: check the address it was sent to too, so
    // a site pointed at this PC by name can't read the log path.
    if !local_origin(&headers) || !local_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    Json(serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "commit": env!("LIONEYE_COMMIT"),
        "pob": pob::version(),
        "settings": state.settings.view(),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct UpdateQuery {
    /// Ask GitHub again when the last answer is older than this (seconds).
    #[serde(rename = "maxAge")]
    max_age: Option<u64>,
}

/// A newer release, if GitHub has one, and how installing it is going.
async fn update_view(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<UpdateQuery>,
) -> Response {
    if !local_origin(&headers) || !local_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // At least a minute apart, whatever the page asks.
    let max_age = Duration::from_secs(query.max_age.unwrap_or(u64::MAX).max(60));
    let updater = state.updater.clone();
    match tokio::task::spawn_blocking(move || updater.check(max_age)).await {
        Ok(view) => Json(view).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The footer's install icon: installs the newer release and restarts. Only the guide's
/// own page on this PC may ask (not another device, with --address 0.0.0.0).
async fn update_install(
    State(state): State<AppState>,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
) -> Response {
    if !peer.ip().is_loopback() || !guide_here(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if state.updater.install() {
        (StatusCode::ACCEPTED, Json(state.updater.view())).into_response()
    } else {
        (StatusCode::CONFLICT, "No update.").into_response()
    }
}

#[derive(Deserialize)]
struct CharacterQuery {
    /// The character the guide follows (else the log's latest).
    name: Option<String>,
}

/// Your character's passive points and quest points, read back from the game's log
/// (character-log.rs); null before the game's log is found or when it names no character.
async fn character(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CharacterQuery>,
) -> Response {
    if !local_origin(&headers) || !local_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let path = match &*state.status.borrow() {
        Status::Watching(path) => crate::character_log::history_file(path),
        Status::Waiting => return Json(serde_json::Value::Null).into_response(),
    };
    let name = query.name.filter(|n| !n.is_empty() && n.len() <= 64);
    let scan = move || crate::character_log::scan_cached(&path, name.as_deref());
    match tokio::task::spawn_blocking(scan).await {
        Ok(Ok(Some(log))) => Json(log).into_response(),
        Ok(Ok(None)) => Json(serde_json::Value::Null).into_response(),
        Ok(Err(err)) => (StatusCode::INTERNAL_SERVER_ERROR, format!("Log not read: {err}")).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// A change from the guide's Settings page; answers the new settings, or why not.
async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(change): Json<crate::app_settings::Change>,
) -> Response {
    if !local_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match state.settings.update(change) {
        Ok(()) => Json(state.settings.view()).into_response(),
        Err(msg) => (StatusCode::BAD_REQUEST, msg).into_response(),
    }
}

/// Lets a second copy of the exe tell this one apart from another program on the port.
pub const WHOAMI_PATH: &str = "/api/whoami";
pub const WHOAMI: &str = "exile-leveling";

async fn ws_handler(
    ws: WebSocketUpgrade,
    headers: HeaderMap,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    State(state): State<AppState>,
) -> Response {
    // Only this machine's pages may follow the log; other sites you visit can't.
    if !local_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // The guide on this PC itself (not another device with --address 0.0.0.0, nor another
    // local web app) may also link a PoB build file to watch.
    let this_pc = peer.ip().is_loopback()
        && local_host(&headers)
        && crate::pob_routes::same_origin(&headers);
    ws.on_upgrade(move |socket| client(socket, state, this_pc))
}

/// The request was sent to this PC by address (127.0.0.1, localhost, a LAN IP), not by a
/// site's name pointed here (DNS rebinding).
pub(crate) fn local_host(headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) else {
        return true; // not a browser
    };
    let name = match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => host.split(':').next().unwrap_or(""),
    };
    name.eq_ignore_ascii_case("localhost") || name.parse::<std::net::IpAddr>().is_ok()
}

pub(crate) fn local_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true; // not a browser page
    };
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    let authority = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .unwrap_or("");
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    // The guide itself, however it was opened (e.g. a LAN address with --address 0.0.0.0:6754).
    // Only by IP address: a site's own name can be pointed at this PC (DNS rebinding).
    let same_host = host.parse::<std::net::IpAddr>().is_ok()
        && headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|h| h.eq_ignore_ascii_case(authority));
    if same_host {
        return true;
    }
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

fn overlay_message(config: &OverlayConfig) -> String {
    format!(
        "overlay:{}",
        serde_json::to_string(config).unwrap_or_default()
    )
}

/// One page on the socket: the guide (it says "guide" first) or the in-game bar.
async fn client(socket: WebSocket, state: AppState, this_pc: bool) {
    let mut guide = false;
    // This page's id for its linked PoB file (pob-files.rs Links): pages on this PC only.
    let page = this_pc.then(|| state.pob_links.page());
    serve_client(Conn::Socket(socket), &state, &mut guide, page).await;
    if guide {
        state.guides.disconnected();
    }
    if let Some(page) = page {
        state.pob_links.closed(page);
    }
    info!("Page disconnected");
}

/// Step 1 prototype (engine-view.rs): the web app hidden in WebView2 gets the guide's
/// socket messages over WebView2's own message channel. It counts as a guide for its
/// messages, not as an open guide window (bar buttons still open your guide).
pub async fn bridge_client(
    state: AppState,
    to_page: tokio::sync::mpsc::UnboundedSender<String>,
    from_page: tokio::sync::mpsc::UnboundedReceiver<String>,
) {
    let mut guide = false;
    // Not a page on this PC: no linked PoB file (and no file watch).
    serve_client(Conn::Bridge { to_page, from_page }, &state, &mut guide, None).await;
    info!("Engine view disconnected");
}

/// What the engine view may send: the plan's bridge list (the bar's tooltips and settings,
/// its presses passed back, jumps). Never the guide's saved data (your guide window keeps
/// that), links to open, or files to watch.
fn bridge_allowed(text: &str) -> bool {
    text == "guide"
        || ["overlay:", "tip:", "tick:", "tree:", "gems:", "gear:", "loadout:", "jump:"]
            .iter()
            .any(|prefix| text.starts_with(prefix))
}

/// A page's connection: its WebSocket, or the engine view's message channel.
enum Conn {
    Socket(WebSocket),
    Bridge {
        to_page: tokio::sync::mpsc::UnboundedSender<String>,
        from_page: tokio::sync::mpsc::UnboundedReceiver<String>,
    },
}

impl Conn {
    /// False once the page is gone.
    async fn send_text(&mut self, text: String) -> bool {
        match self {
            Conn::Socket(socket) => socket.send(Message::Text(text.into())).await.is_ok(),
            Conn::Bridge { to_page, .. } => to_page.send(text).is_ok(),
        }
    }

    /// Keeps a socket alive; the message channel needs none.
    async fn ping(&mut self) -> bool {
        match self {
            Conn::Socket(socket) => socket.send(Message::Ping(Default::default())).await.is_ok(),
            Conn::Bridge { to_page, .. } => !to_page.is_closed(),
        }
    }

    /// The page's next message: None once it's gone, Some(None) for one that isn't text.
    async fn recv(&mut self) -> Option<Option<String>> {
        match self {
            Conn::Socket(socket) => match socket.recv().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => None,
                Some(Ok(Message::Text(text))) => Some(Some(text.to_string())),
                Some(Ok(_)) => Some(None),
            },
            Conn::Bridge { from_page, .. } => from_page.recv().await.map(Some),
        }
    }

    fn is_bridge(&self) -> bool {
        matches!(self, Conn::Bridge { .. })
    }
}

async fn serve_client(
    mut socket: Conn,
    state: &AppState,
    guide: &mut bool,
    page: Option<u64>,
) {
    let mut lines = state.lines.subscribe();
    let mut status = state.status.clone();
    let mut overlay = state.overlay.subscribe();
    let mut tips = state.tips.subscribe();
    let mut pob_saved = state.pob_saved.subscribe();
    let mut ping = tokio::time::interval(Duration::from_secs(5));

    if !socket.send_text(build_message().to_string()).await {
        return;
    }
    let first = status.borrow_and_update().message();
    if !socket.send_text(first).await {
        return;
    }
    let config = overlay_message(&overlay.borrow_and_update());
    if !socket.send_text(config).await {
        return;
    }
    let all = tips_message(&tips.borrow_and_update());
    if !socket.send_text(all).await {
        return;
    }
    if !socket.send_text(state.saved.message()).await {
        return;
    }
    info!("Page connected");

    loop {
        tokio::select! {
            line = lines.recv() => match line {
                Ok(line) => {
                    if !socket.send_text(line).await { break; }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            changed = status.changed() => {
                if changed.is_err() { break; }
                let text = status.borrow_and_update().message();
                if !socket.send_text(text).await { break; }
            },
            changed = overlay.changed() => {
                if changed.is_err() { break; }
                let text = overlay_message(&overlay.borrow_and_update());
                if !socket.send_text(text).await { break; }
            },
            changed = tips.changed() => {
                if changed.is_err() { break; }
                let text = tips_message(&tips.borrow_and_update());
                if !socket.send_text(text).await { break; }
            },
            saved = pob_saved.recv() => match saved {
                Ok(text) => {
                    // Only pages on this PC link files.
                    if page.is_none() { continue; }
                    if !socket.send_text(text).await { break; }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            },
            _ = ping.tick() => {
                if !socket.ping().await { break; }
            },
            incoming = socket.recv() => match incoming {
                None => break,
                Some(Some(text)) => {
                    let text = text.as_str();
                    if socket.is_bridge() && !bridge_allowed(text) {
                        continue;
                    }
                    if text == "guide" && !*guide {
                        *guide = true;
                        // A bar button opened this guide: do the jump it asked for.
                        if !socket.is_bridge() && let Some(id) = state.guides.connected() {
                            let text = format!("jump:{id}");
                            if !socket.send_text(text).await { break; }
                        }
                    } else if let Some(json) = text.strip_prefix("overlay:") {
                        if let Ok(update) = serde_json::from_str::<OverlayUpdate>(json) {
                            state.overlay.send_if_modified(|config| {
                                let mut next = config.clone();
                                next.on = update.on;
                                if let Some(auto_tree) = update.auto_tree {
                                    next.auto_tree = auto_tree;
                                }
                                if let Some(buttons) = update.buttons {
                                    next.buttons = buttons
                                        .into_iter()
                                        .filter(|b| panel_id(&b.id).is_some() && b.label.len() <= 24)
                                        .take(12)
                                        .collect();
                                }
                                let changed = next != *config;
                                *config = next;
                                changed
                            });
                        }
                    } else if let Some(id) = text.strip_prefix("jump:").and_then(panel_id) {
                        jump(state, id).await;
                    } else if let Some(key) = text.strip_prefix("tick:").and_then(step_tick) {
                        // The bar's Campaign tooltip ticked a step: the guide pages keep
                        // the ticks (and send the tooltip's next steps back).
                        let _ = state.lines.send(format!("tick:{key}"));
                    } else if let Some(step @ ("prev" | "next")) = text.strip_prefix("tree:") {
                        // The bar's Tree tooltip arrows: the guide's Tree panel shows the
                        // set before or after (and sends the tooltip back for it).
                        let _ = state.lines.send(format!("tree:{step}"));
                    } else if let Some(step @ ("prev" | "next")) = text.strip_prefix("gems:") {
                        // The bar's Gems tooltip arrows, the same for the Gems panel.
                        let _ = state.lines.send(format!("gems:{step}"));
                    } else if let Some(step @ ("prev" | "next")) = text.strip_prefix("gear:") {
                        // The bar's Gear tooltip arrows, the same for the Gear panel.
                        let _ = state.lines.send(format!("gear:{step}"));
                    } else if let Some(index) = text.strip_prefix("loadout:").filter(|index| {
                        (1..=3).contains(&index.len()) && index.bytes().all(|b| b.is_ascii_digit())
                    }) {
                        // A loadout picked in the bar's Loadout tooltip: the guide shows it.
                        let _ = state.lines.send(format!("loadout:{index}"));
                    } else if let Some(rest) = text.strip_prefix("tip:") {
                        // "tip:<panel>:<json>": a button's tooltip, passed on to the bar as
                        // is (checked to be JSON, kept small). One too big or not JSON
                        // clears that tooltip rather than leaving an older build's.
                        if let Some((id, json)) = rest.split_once(':')
                            && panel_id(id).is_some()
                        {
                            let json = if json.len() <= MAX_TIP
                                && serde_json::from_str::<serde_json::Value>(json).is_ok()
                            {
                                json
                            } else {
                                "null"
                            };
                            let changed = state.tips.send_if_modified(|tips| {
                                if tips.get(id).is_some_and(|old| old == json)
                                    || (!tips.contains_key(id) && tips.len() >= MAX_TIPS)
                                {
                                    return false;
                                }
                                tips.insert(id.to_string(), json.to_string());
                                true
                            });
                            // Step 1: when the engine view's tooltips arrive (delay targets).
                            if changed && socket.is_bridge() {
                                info!("Engine view tip: {id} ({} bytes)", json.len());
                            }
                        }
                    } else if let Some(json) = text.strip_prefix("state:") {
                        // The guide's own window: its data changed. Written off the runtime.
                        let saved = state.saved.clone();
                        let json = json.to_string();
                        let fingerprint = crate::saved_state::fingerprint(&json);
                        let stored = tokio::task::spawn_blocking(move || saved.save(&json))
                            .await
                            .unwrap_or(false);
                        // The page counts its data as in the exe's copy only once it is.
                        if stored {
                            let text = format!("saved:{fingerprint}");
                            if !socket.send_text(text).await { break; }
                        }
                    } else if let Some(url) = text.strip_prefix("open:") {
                        // A link in an Edge window the exe opened (trade, wiki): opened in
                        // your default browser instead. From a guide page on this PC only.
                        #[cfg(not(windows))]
                        let _ = url;
                        #[cfg(windows)]
                        if *guide && page.is_some() && crate::edge::is_web_link(url) {
                            let url = url.to_string();
                            let _ = tokio::task::spawn_blocking(move || {
                                if let Err(err) = crate::edge::open_default(&url) {
                                    tracing::warn!("Couldn't open {url}: {err}");
                                }
                            })
                            .await;
                        }
                    } else if let Some(path) = text.strip_prefix("pob-file:") {
                        // The build file this guide page is linked to ("" when none), watched
                        // for saves: a local .xml file only, from a page on this PC.
                        if *guide && let Some(page) = page {
                            state.pob_links.set(page, crate::pob_files::linkable(path));
                        }
                    } else if let Some(json) = text.strip_prefix("state-offer:") {
                        // A window opened in an old Edge profile, for the one-time move.
                        state.saved.offer(json);
                    }
                }
                Some(None) => {}
            },
        }
    }
}

#[derive(Deserialize)]
struct StatsRequest {
    /// The build as PoB XML.
    xml: String,
    /// Loadout name from an earlier answer; none for the loadout the build was saved on.
    loadout: Option<String>,
    /// The guide's remembered main skill; none for PoB's own.
    pick: Option<pob::Pick>,
}

/// PoB's sidebar stats for a loadout of the imported build.
async fn pob_stats(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<StatsRequest>,
) -> Response {
    if !local_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // Long enough for PoB's first load plus a first-time timeless jewel download.
    let stats = state.pob.stats(request.xml, request.loadout, request.pick);
    match tokio::time::timeout(Duration::from_secs(180), stats).await {
        Ok(Ok(json)) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        Ok(Err(msg)) => (StatusCode::INTERNAL_SERVER_ERROR, msg).into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "PoB is taking too long. Restart the app.",
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct CompareRequest {
    /// The build as PoB XML.
    xml: String,
    /// Loadout name; none for the loadout the build was saved on.
    loadout: Option<String>,
    /// The main skill to use; none for PoB's own.
    pick: Option<pob::Pick>,
    /// Also PoB's source tables and the normal stats answer (Compare's two builds).
    #[serde(default)]
    full: bool,
}

/// Compare's numbers for one build (one of the two compared, or a gap: one piece of Build 2
/// tried on Build 1). See host_compare in pob-host.lua.
async fn pob_compare(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<CompareRequest>,
) -> Response {
    if !local_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let answer = state.pob.compare(request.xml, request.loadout, request.pick, request.full);
    match tokio::time::timeout(Duration::from_secs(180), answer).await {
        Ok(Ok(json)) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        Ok(Err(msg)) => (StatusCode::INTERNAL_SERVER_ERROR, msg).into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            "PoB is taking too long. Restart the app.",
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct DataQuery {
    league: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

/// Trade site and poe.ninja data for the Gear panel (see web_data.rs), as JSON.
async fn web_data(
    headers: HeaderMap,
    Path(name): Path<String>,
    Query(query): Query<DataQuery>,
) -> Response {
    if !local_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(source) =
        web_data::Source::parse(&name, query.league.as_deref(), query.kind.as_deref())
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match web_data::fetch(source).await {
        Ok(json) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        Err(msg) => (StatusCode::BAD_GATEWAY, msg).into_response(),
    }
}

#[derive(Deserialize)]
struct NinjaQuery {
    /// The character's poe.ninja page.
    link: String,
    /// A read nobody asked for (a level-up, a change on poe.ninja): it leaves room for
    /// Refresh under pathofexile.com's limits (ggg-character.rs).
    #[serde(default)]
    background: bool,
}

/// Your live character's data version on poe.ninja (ninja-character.rs): the guide checks
/// it every few minutes and fetches the character only when it changed.
async fn ninja_version(headers: HeaderMap, Query(query): Query<NinjaQuery>) -> Response {
    ninja_answer(&headers, &query.link, |character| {
        crate::ninja_character::version(&character)
            .map(|version| serde_json::json!({ "version": version }))
    })
    .await
}

/// Your live character (the one picked from poe.ninja's list): level, class and a PoB code,
/// imported from pathofexile.com's character pages as PoB's own import does it
/// (ggg-character.rs, then PoB's import code). poe.ninja's version still says when it
/// changed; poe.ninja no longer hands out the character's data (2026-11).
async fn ninja_character(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<NinjaQuery>,
) -> Response {
    // Starts curl: only for a guide page on this PC, by its local name.
    if !local_origin(&headers) || !local_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(character) = crate::ninja_character::parse_link(&query.link) else {
        return (StatusCode::BAD_REQUEST, "Character link invalid. Pick again").into_response();
    };
    let key = format!("{}/{}", character.account, character.name).to_ascii_lowercase();
    let background = query.background;
    let read = tokio::task::spawn_blocking(move || {
        // The change check only: 0 when poe.ninja can't say.
        let version = crate::ninja_character::version(&character).unwrap_or(0);
        crate::ggg_character::fetch(&character.account, &character.name, background)
            .map(|fetched| (version, fetched))
    })
    .await;
    let (version, fetched) = match read {
        Ok(Ok(read)) => read,
        Ok(Err(msg)) => return (StatusCode::BAD_GATEWAY, msg).into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let old_xml = imported_builds().lock().ok().and_then(|builds| builds.get(&key).cloned());
    let imported = crate::pob::Imported {
        entry: fetched.entry,
        items: fetched.items,
        passives: fetched.passives,
    };
    // As long as Compare's longest wait: PoB loading, the build and a timeless jewel download.
    let xml = match tokio::time::timeout(Duration::from_secs(180), state.pob.import(imported, old_xml)).await {
        Ok(Ok(xml)) => xml,
        // The guide adds the closing period.
        Ok(Err(msg)) => return (StatusCode::BAD_GATEWAY, msg.trim_end_matches('.').to_string()).into_response(),
        Err(_) => return (StatusCode::GATEWAY_TIMEOUT, "PoB took too long. Retry").into_response(),
    };
    let code = crate::ggg_character::pob_code(&xml);
    if let Ok(mut builds) = imported_builds().lock() {
        builds.insert(key, xml);
    }
    Json(crate::ninja_character::Live {
        version,
        name: fetched.name,
        class: fetched.class,
        level: fetched.level,
        code,
        updated: None,
    })
    .into_response()
}

/// The build each character was last imported as (this run of the app), imported over next
/// time so its main skill and Config stay.
fn imported_builds() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static BUILDS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    BUILDS.get_or_init(Default::default)
}

#[derive(Deserialize)]
struct NinjaAccountQuery {
    /// "Name#1234" (or "Name-1234").
    account: String,
}

/// The characters on an account's public poe.ninja profile, for Settings to pick from.
async fn ninja_characters(
    headers: HeaderMap,
    Query(query): Query<NinjaAccountQuery>,
) -> Response {
    if !local_origin(&headers) || !local_host(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(account) = crate::ninja_character::parse_account(&query.account) else {
        return (StatusCode::BAD_REQUEST, "Not an account name. Use Name#1234").into_response();
    };
    match tokio::task::spawn_blocking(move || crate::ninja_character::characters(&account)).await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_GATEWAY, msg).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// A request from a guide page on this PC (by its local name, and its own page for posts).
fn guide_here(headers: &HeaderMap) -> bool {
    local_origin(headers) && local_host(headers) && crate::pob_routes::same_origin(headers)
}

/// Whether you're signed in to poe.ninja in its window: `signedIn` true or false, or null
/// when it couldn't tell (no WebView2, poe.ninja not reached).
async fn ninja_signed_in(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !guide_here(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // 401 only: a 403 can be poe.ninja's bot check, not your login.
    let signed_in = match state.ninja.status().await {
        200..=299 => Some(true),
        401 => Some(false),
        _ => None,
    };
    Json(serde_json::json!({ "signedIn": signed_in })).into_response()
}

/// Shows the poe.ninja window on its account page, to sign in.
async fn ninja_sign_in(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if !guide_here(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if state.ninja.sign_in().await {
        StatusCode::NO_CONTENT.into_response()
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "Sign-in window unavailable").into_response()
    }
}

/// Asks poe.ninja (signed in, in its window) to re-read the live character now. Answers
/// `result`: "asked", "signed-out", "too-soon" or "failed".
async fn ninja_refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<NinjaQuery>,
) -> Response {
    if !guide_here(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(character) = crate::ninja_character::parse_link(&query.link) else {
        return (StatusCode::BAD_REQUEST, "Character link invalid. Pick again").into_response();
    };
    let result = match state.ninja.refresh(character.league, character.name).await {
        200..=299 => "asked",
        401 => "signed-out",
        429 => "too-soon",
        _ => "failed",
    };
    Json(serde_json::json!({ "result": result })).into_response()
}

/// Runs a poe.ninja request off the async runtime, for a guide page on this PC and a
/// character page link only.
async fn ninja_answer(
    headers: &HeaderMap,
    link: &str,
    work: impl FnOnce(crate::ninja_character::Character) -> Result<serde_json::Value, String>
    + Send
    + 'static,
) -> Response {
    // Starts curl: only for a guide page on this PC, by its local name.
    if !local_origin(headers) || !local_host(headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(character) = crate::ninja_character::parse_link(link) else {
        return (StatusCode::BAD_REQUEST, "Character link invalid. Pick again").into_response();
    };
    match tokio::task::spawn_blocking(move || work(character)).await {
        Ok(Ok(json)) => Json(json).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_GATEWAY, msg).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn static_handler(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };

    match Assets::get(path) {
        Some(file) => file_response(path, file),
        None if !path.contains('.') => match Assets::get("index.html") {
            Some(file) => file_response("index.html", file),
            None => StatusCode::NOT_FOUND.into_response(),
        },
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn file_response(path: &str, file: rust_embed::EmbeddedFile) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    // Hashed bundles never change; everything else is checked on each load.
    let cache = if path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, mime.as_ref().to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
        ],
        file.data,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn with_origin(origin: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        headers
    }

    #[test]
    fn only_route_and_gem_ticks_pass() {
        assert_eq!(step_tick("route:3:1a2b3c:0"), Some("route:3:1a2b3c:0"));
        assert_eq!(step_tick("gem:Metadata/Items/Gems/SkillGemArc"), Some("gem:Metadata/Items/Gems/SkillGemArc"));
        assert_eq!(step_tick("route:"), None);
        assert_eq!(step_tick("jump:gems"), None);
        assert_eq!(step_tick("route:a b"), None);
        assert_eq!(step_tick("route:a\nstatus:waiting"), None);
        assert_eq!(step_tick(&format!("route:{}", "x".repeat(300))), None);
    }

    #[test]
    fn only_local_origins_may_connect() {
        assert!(local_origin(&HeaderMap::new()));
        assert!(local_origin(&with_origin("http://127.0.0.1:6754")));
        assert!(local_origin(&with_origin("http://localhost:5173")));
        assert!(local_origin(&with_origin("http://[::1]:6754")));
        assert!(!local_origin(&with_origin("https://evil.example")));
        assert!(!local_origin(&with_origin("http://127.0.0.1.evil.example")));
        assert!(!local_origin(&with_origin("null")));

        let mut lan = with_origin("http://192.168.1.20:6754");
        lan.insert(header::HOST, HeaderValue::from_static("192.168.1.20:6754"));
        assert!(local_origin(&lan), "the guide opened from a LAN address");
        let mut rebind = with_origin("http://evil.example");
        rebind.insert(header::HOST, HeaderValue::from_static("127.0.0.1:6754"));
        assert!(!local_origin(&rebind));
        // A site's name pointed at this PC: Origin and Host match, but it's not an address.
        let mut renamed = with_origin("http://evil.example:6754");
        renamed.insert(header::HOST, HeaderValue::from_static("evil.example:6754"));
        assert!(!local_origin(&renamed), "DNS rebinding");
    }
}
