//! Step 1 prototype (plans/web-app.md section 5, "Actions on the PC"; the `lioneye://`
//! registration test): a page on lioneye.dev opens a `lioneye://` link, the browser starts
//! `lioneye.exe --link "<link>"`, and that copy hands the link to the running exe over a
//! named pipe and exits.
//! - Registered for the current Windows user (no admin rights) when the engine view runs,
//!   and again when the exe's path changes.
//! - `--link` reads nothing else from the command line: exactly one argument after it, and a
//!   known action, kind, id (a UUID) and token, each checked by pattern. Quotes in a link can
//!   add arguments (Windows passes the link into the registered command as is), so anything
//!   else is dropped.
//! - The running exe checks the link's one-time token, which the engine view announces in
//!   its presence on the member's private channel (web/src/proto/engine-live.ts). A new one
//!   is made after each use and every [`ROTATE`]; a link from any other page has none.
//! - At most [`PER_MINUTE`] accepted links a minute.
//! - The pipe's name and access are this Windows user's (their SID), and the --link copy
//!   only writes to a pipe served by the same exe running as the same user, without letting
//!   it act as that user.
//! - If Lioneye isn't running, the link does nothing.
//!
//! The prototype only logs what each accepted link asks for; the actions themselves (the
//! file dialog, PoB, the Save to PoB confirm) come in step 2.

use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};

use tokio::sync::watch;
use tracing::{info, warn};

/// A token lasts at most this long (a new one is announced).
pub const ROTATE: Duration = Duration::from_secs(10 * 60);
/// A token replaced by time (not used) still works this long, once.
pub const GRACE: Duration = Duration::from_secs(60);
/// Links accepted in any minute; more are ignored.
pub const PER_MINUTE: usize = 5;
/// The longest link taken.
const MAX_LEN: usize = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    Plan,
    Character,
    League,
}

impl Kind {
    fn parse(text: &str) -> Option<Kind> {
        match text {
            "plan" => Some(Kind::Plan),
            "character" => Some(Kind::Character),
            "league" => Some(Kind::League),
            _ => None,
        }
    }

    fn name(&self) -> &'static str {
        match self {
            Kind::Plan => "plan",
            Kind::Character => "character",
            Kind::League => "league",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    OpenFile,
    EditPob { build: String },
    SavePob { kind: Kind, id: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub action: Action,
    pub token: String,
}

impl Link {
    /// The link rebuilt from its checked parts (what goes over the pipe).
    pub fn canonical(&self) -> String {
        match &self.action {
            Action::OpenFile => format!("lioneye://open-file?token={}", self.token),
            Action::EditPob { build } => format!("lioneye://edit-pob?build={build}&token={}", self.token),
            Action::SavePob { kind, id } => {
                format!("lioneye://save-pob?kind={}&id={id}&token={}", kind.name(), self.token)
            }
        }
    }

    /// For the log: the action and a short id, never the token.
    fn describe(&self) -> String {
        match &self.action {
            Action::OpenFile => "open-file".into(),
            Action::EditPob { build } => format!("edit-pob (build {})", &build[..8]),
            Action::SavePob { kind, id } => format!("save-pob ({} {})", kind.name(), &id[..8]),
        }
    }
}

/// A token: 32 lowercase hex characters.
fn is_token(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A UUID in its usual form (lowercased).
fn uuid(text: &str) -> Option<String> {
    let ok = text.len() == 36
        && text.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    ok.then(|| text.to_ascii_lowercase())
}

/// A `lioneye://` link, if every part is one the exe knows; anything else is None.
pub fn parse(link: &str) -> Option<Link> {
    if link.len() > MAX_LEN || link.len() < 10 || !link.is_char_boundary(10) {
        return None;
    }
    let (scheme, rest) = link.split_at(10);
    if !scheme.eq_ignore_ascii_case("lioneye://") {
        return None;
    }
    let (target, query) = rest.split_once('?').unwrap_or((rest, ""));
    // Browsers may add a slash after the action.
    let target = target.strip_suffix('/').unwrap_or(target);
    let mut params: Vec<(&str, &str)> = Vec::new();
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        if params.iter().any(|(k, _)| *k == key) {
            return None;
        }
        params.push((key, value));
    }
    let get = |key: &str| params.iter().find(|(k, _)| *k == key).map(|(_, v)| *v);
    let token = get("token").filter(|t| is_token(t))?.to_string();
    let (action, allowed): (Action, &[&str]) = match target {
        "open-file" => (Action::OpenFile, &["token"]),
        "edit-pob" => (Action::EditPob { build: uuid(get("build")?)? }, &["build", "token"]),
        "save-pob" => (
            Action::SavePob { kind: Kind::parse(get("kind")?)?, id: uuid(get("id")?)? },
            &["kind", "id", "token"],
        ),
        _ => return None,
    };
    if params.iter().any(|(k, _)| !allowed.contains(k)) {
        return None;
    }
    Some(Link { action, token })
}

/// The current token and the recent links (the running exe's side).
pub struct Links {
    /// The current token, for the engine view's presence (server.rs sends "link-token:").
    pub token: watch::Sender<String>,
    inner: Mutex<Inner>,
}

struct Inner {
    /// When the current token is renewed.
    expires: Instant,
    /// The token a timed renewal replaced, unused, and when: a page may have opened a link
    /// with it just before the new one reached presence. Good for one use until the time
    /// given ([`GRACE`]).
    previous: Option<(String, Instant)>,
    /// When each recent link was accepted, oldest first.
    recent: VecDeque<Instant>,
}

impl Links {
    pub fn new() -> Self {
        Self {
            token: watch::channel(mint()).0,
            inner: Mutex::new(Inner { expires: Instant::now() + ROTATE, previous: None, recent: VecDeque::new() }),
        }
    }

    /// A new token, announced to the engine view. `used`: the old one was spent, so it's
    /// gone; else (a timed renewal) it stays good for [`GRACE`].
    fn rotate(&self, inner: &mut Inner, used: bool) {
        let old = self.token.send_replace(mint());
        inner.expires = Instant::now() + ROTATE;
        inner.previous = (!used).then(|| (old, Instant::now() + GRACE));
    }

    /// Makes a new token once the current one is [`ROTATE`] old.
    pub fn expire(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if Instant::now() >= inner.expires {
            self.rotate(&mut inner, false);
        }
    }

    /// One link from the pipe: checked, logged, and the token replaced after a use.
    pub fn handle(&self, text: &str) -> Option<Link> {
        let Some(link) = parse(text) else {
            warn!("Link dropped: not a Lioneye link");
            return None;
        };
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if Instant::now() >= inner.expires {
            self.rotate(&mut inner, false);
        }
        // Checked first: links without the token (any other site's) don't use up the limit.
        let current = same(&link.token, &self.token.borrow());
        let previous = inner
            .previous
            .as_ref()
            .is_some_and(|(token, until)| Instant::now() < *until && same(&link.token, token));
        if !current && !previous {
            warn!("Link refused: wrong or old token ({})", link.describe());
            return None;
        }
        let now = Instant::now();
        while inner.recent.front().is_some_and(|at| now.duration_since(*at) >= Duration::from_secs(60)) {
            inner.recent.pop_front();
        }
        if inner.recent.len() >= PER_MINUTE {
            warn!("Link ignored: more than {PER_MINUTE} a minute ({})", link.describe());
            return None;
        }
        inner.recent.push_back(now);
        self.rotate(&mut inner, true);
        info!("Link accepted: {} (step 2 does the action)", link.describe());
        Some(link)
    }
}

/// Compares two tokens in the same time whatever they hold.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A new random token (no token, so no link works, if Windows gives no random bytes).
fn mint() -> String {
    match crate::engine_auth::random(16) {
        Ok(bytes) => crate::engine_auth::hex(&bytes),
        Err(err) => {
            warn!("No link token ({err}): links are refused");
            String::new()
        }
    }
}

#[cfg(windows)]
pub use windows::{hand_over, register, serve};

#[cfg(windows)]
mod windows {
    use std::{
        ffi::OsString,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
        path::PathBuf,
        process::ExitCode,
        sync::{Arc, OnceLock},
    };

    use tokio::{
        io::AsyncReadExt,
        net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    };
    use tracing::{info, warn};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_SUCCESS, HANDLE, LocalFree},
        Security::{
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
            },
            GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        System::{
            Pipes::GetNamedPipeServerProcessId,
            Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegGetValueW, RegSetKeyValueW},
            Threading::{
                GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
            },
        },
    };

    use std::time::Duration;

    use super::{Links, parse};

    const KEY: &str = r"Software\Classes\lioneye";
    /// SECURITY_IDENTIFICATION (Win32_Storage_FileSystem): the pipe's server may see who
    /// connected but can't act as them.
    const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;

    /// A process's Windows user, as a SID string ("S-1-5-21-…"); None when unreadable (e.g.
    /// another user's process).
    fn process_user(process: HANDLE) -> Option<String> {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            // u64s: TOKEN_USER holds pointers.
            let mut buf = vec![0u64; 64];
            let mut len = 0u32;
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return None;
            }
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut text: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 || text.is_null() {
                return None;
            }
            let len = (0..).take_while(|&i| *text.add(i) != 0).count();
            let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
            LocalFree(text.cast());
            Some(sid)
        }
    }

    /// This exe's Windows user.
    fn own_user() -> Option<&'static str> {
        static USER: OnceLock<Option<String>> = OnceLock::new();
        USER.get_or_init(|| process_user(unsafe { GetCurrentProcess() })).as_deref()
    }

    /// This Windows user's pipe (named pipes are shared by every user on the PC).
    fn pipe_name() -> Option<String> {
        own_user().map(|sid| format!(r"\\.\pipe\lioneye-links-{sid}"))
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Registers `lioneye://` for this Windows user, pointing at this exe (again when the
    /// path changed).
    pub fn register() {
        let Ok(exe) = std::env::current_exe() else {
            warn!("lioneye:// links not registered: exe path unknown");
            return;
        };
        let exe = exe.display().to_string();
        let command = format!("\"{exe}\" --link \"%1\"");
        if read(&format!(r"{KEY}\shell\open\command")).as_deref() == Some(command.as_str()) {
            info!("lioneye:// links: registered");
            return;
        }
        let values = [
            (KEY.to_string(), None, "URL:Lioneye".to_string()),
            (KEY.to_string(), Some("URL Protocol"), String::new()),
            (format!(r"{KEY}\DefaultIcon"), None, format!("\"{exe}\",0")),
            (format!(r"{KEY}\shell\open\command"), None, command),
        ];
        for (key, name, value) in values {
            if let Err(code) = write(&key, name, &value) {
                warn!("lioneye:// links not registered (error {code})");
                return;
            }
        }
        info!("lioneye:// links registered for {exe}");
    }

    fn read(key: &str) -> Option<String> {
        let key = wide(key);
        let mut buf = vec![0u16; 1024];
        let mut size = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                std::ptr::null(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return None;
        }
        let len = (size as usize / 2).saturating_sub(1).min(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    fn write(key: &str, name: Option<&str>, value: &str) -> Result<(), u32> {
        let key = wide(key);
        let name = name.map(wide);
        let data = wide(value);
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
                REG_SZ,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if status == ERROR_SUCCESS { Ok(()) } else { Err(status) }
    }

    /// `lioneye.exe --link "<link>"` (started by the browser): hands a checked link to the
    /// running exe and exits. Every problem is logged, never shown: a link from another site
    /// does nothing.
    pub fn hand_over(args: &[OsString]) -> ExitCode {
        // Exactly `<exe> --link <link>`: quotes in a link that split it into more arguments
        // (or added options) mean it's dropped.
        if args.len() != 3 || args[1] != "--link" {
            warn!("Link dropped: {} arguments, not one link", args.len().saturating_sub(2));
            return ExitCode::SUCCESS;
        }
        let Some(link) = args[2].to_str().and_then(parse) else {
            warn!("Link dropped: not a Lioneye link");
            return ExitCode::SUCCESS;
        };
        match send(&link.canonical()) {
            Ok(()) => {}
            Err(why) => warn!("Link not handed over: {why}"),
        }
        ExitCode::SUCCESS
    }

    /// Writes the link to the running exe's pipe, after checking the pipe is this exe's,
    /// running as this user.
    fn send(text: &str) -> Result<(), String> {
        use std::io::Write;
        let name = pipe_name().ok_or("this Windows user not known")?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut pipe = loop {
            // Whoever serves the pipe can't act as this user.
            match std::fs::OpenOptions::new().write(true).security_qos_flags(SECURITY_IDENTIFICATION).open(&name) {
                Ok(pipe) => break pipe,
                // Another link is being read: wait for the next instance.
                Err(err) if err.raw_os_error() == Some(231) && std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err("Lioneye isn't running".into());
                }
                Err(err) => return Err(format!("pipe not opened ({err})")),
            }
        };
        let (server, user) = server_process(&pipe).ok_or("the pipe's program not readable")?;
        let own = std::env::current_exe().map_err(|err| err.to_string())?;
        if !same_path(&server, &own) {
            return Err(format!("the pipe belongs to {}, not this exe", server.display()));
        }
        if Some(user.as_str()) != own_user() {
            return Err("the pipe belongs to another Windows user".into());
        }
        pipe.write_all(format!("{text}\n").as_bytes()).map_err(|err| format!("not written ({err})"))?;
        // Waits until the running exe has read it.
        pipe.sync_all().map_err(|err| format!("not read ({err})"))
    }

    fn same_path(a: &std::path::Path, b: &std::path::Path) -> bool {
        a.as_os_str().to_string_lossy().eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    }

    /// The exe and Windows user of the program serving a pipe.
    fn server_process(pipe: &std::fs::File) -> Option<(PathBuf, String)> {
        unsafe {
            let mut pid = 0u32;
            if GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) == 0 || pid == 0 {
                return None;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
            let user = process_user(process);
            CloseHandle(process);
            if ok == 0 {
                return None;
            }
            Some((PathBuf::from(String::from_utf16_lossy(&buf[..len as usize])), user?))
        }
    }

    /// A pipe instance only this Windows user can open (a protected DACL with only their SID).
    fn instance(first: bool) -> std::io::Result<NamedPipeServer> {
        let (Some(name), Some(sid)) = (pipe_name(), own_user()) else {
            return Err(std::io::Error::other("this Windows user not known"));
        };
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})").encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let mut attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let made = ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .in_buffer_size(1024)
                .out_buffer_size(0)
                .create_with_security_attributes_raw(name, (&mut attributes as *mut SECURITY_ATTRIBUTES).cast());
            LocalFree(descriptor.cast());
            made
        }
    }

    /// The running exe's side: takes links from the pipe until the exe quits.
    pub async fn serve(links: Arc<Links>) {
        // The first instance fails when another copy of the exe already takes links.
        let mut server = match instance(true) {
            Ok(server) => server,
            Err(err) => {
                warn!("lioneye:// links not taken: pipe not made ({err}). Is another copy running?");
                return;
            }
        };
        info!("lioneye:// links: taken by this exe");
        let mut expire = tokio::time::interval(Duration::from_secs(5));
        loop {
            tokio::select! {
                connected = server.connect() => {
                    let client = server;
                    server = match instance(false) {
                        Ok(next) => next,
                        Err(err) => {
                            warn!("lioneye:// links stopped: pipe not made again ({err})");
                            return;
                        }
                    };
                    // 232 (no data): the client already wrote and left; its link is still there.
                    if let Err(err) = connected
                        && err.raw_os_error() != Some(232)
                    {
                        warn!("Link pipe: {err}");
                        continue;
                    }
                    // Each read on its own: a slow client doesn't hold up the next.
                    let links = links.clone();
                    tokio::spawn(async move {
                        if let Some(text) = read_link(client).await {
                            links.handle(&text);
                        }
                    });
                }
                _ = expire.tick() => links.expire(),
            }
        }
    }

    /// One line (at most 1 KB) from a client, within 2 seconds.
    async fn read_link(mut client: NamedPipeServer) -> Option<String> {
        let mut buf = Vec::new();
        let read = async {
            let mut chunk = [0u8; 512];
            loop {
                let n = client.read(&mut chunk).await.ok()?;
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.contains(&b'\n') || buf.len() > 1024 {
                    break;
                }
            }
            Some(())
        };
        tokio::time::timeout(std::time::Duration::from_secs(2), read).await.ok()??;
        let text = String::from_utf8(buf).ok()?;
        Some(text.lines().next().unwrap_or_default().to_string())
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn pipe_is_this_users() {
            let sid = super::own_user().expect("own SID");
            assert!(sid.starts_with("S-1-"), "{sid}");
            assert_eq!(super::pipe_name().unwrap(), format!(r"\\.\pipe\lioneye-links-{sid}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "0123456789abcdef0123456789abcdef";
    const ID: &str = "75a58ebc-4e68-4d49-87f8-36b66860e154";

    #[test]
    fn known_links() {
        let open = parse(&format!("lioneye://open-file?token={T}")).unwrap();
        assert_eq!(open.action, Action::OpenFile);
        assert_eq!(parse(&format!("lioneye://open-file/?token={T}")), Some(open.clone()));
        assert_eq!(parse(&format!("LIONEYE://open-file?token={T}")), Some(open));
        let edit = parse(&format!("lioneye://edit-pob?build={}&token={T}", ID.to_uppercase())).unwrap();
        assert_eq!(edit.action, Action::EditPob { build: ID.into() });
        let save = parse(&format!("lioneye://save-pob?token={T}&kind=league&id={ID}")).unwrap();
        assert_eq!(save.action, Action::SavePob { kind: Kind::League, id: ID.into() });
        // The canonical form parses back to the same link.
        for link in [edit, save] {
            assert_eq!(parse(&link.canonical()), Some(link));
        }
    }

    #[test]
    fn everything_else_dropped() {
        let bad = [
            String::new(),
            "lioneye://".into(),
            "lioneye://open-file".into(),
            format!("lioneye://open-file?token={}", &T[..31]),
            format!("lioneye://open-file?token={}", T.to_uppercase()),
            format!("lioneye://open-file?token={T}&token={T}"),
            format!("lioneye://open-file?token={T}&extra=1"),
            format!("lioneye://open-file?token={T}&"),
            format!("lioneye://open-file?token={T}\" --address 0.0.0.0:80 \""),
            format!("lioneye://open-file?token={T}%22%20--address"),
            format!("lioneye://format-disk?token={T}"),
            format!("lioneye://edit-pob?token={T}"),
            format!("lioneye://edit-pob?build=../../x&token={T}"),
            format!("lioneye://edit-pob?build={ID}x&token={T}"),
            format!("lioneye://save-pob?kind=other&id={ID}&token={T}"),
            format!("lioneye://save-pob?kind=plan&token={T}"),
            format!("lioneye://save-pob?kind=plan&id={ID}&build={ID}&token={T}"),
            format!("https://open-file?token={T}"),
            format!("lioneye://open-file?token={T}{}", "a".repeat(300)),
            format!("lioneye://open-file?token=é{}", &T[1..]),
        ];
        for link in bad {
            assert_eq!(parse(&link), None, "{link}");
        }
    }

    #[test]
    fn token_used_once() {
        let links = Links::new();
        let token = links.token.borrow().clone();
        assert!(is_token(&token));
        let link = format!("lioneye://open-file?token={token}");
        assert!(links.handle(&link).is_some());
        // Spent: a new token, and the old one is refused.
        assert_ne!(*links.token.borrow(), token);
        assert!(links.handle(&link).is_none());
        assert!(links.handle(&format!("lioneye://open-file?token={T}")).is_none());
    }

    #[test]
    fn renewed_token_good_once() {
        let links = Links::new();
        let old = links.token.borrow().clone();
        links.inner.lock().unwrap().expires = Instant::now();
        links.expire();
        let new = links.token.borrow().clone();
        assert_ne!(new, old);
        // The replaced token works once, then neither it nor the spent current one does.
        assert!(links.handle(&format!("lioneye://open-file?token={old}")).is_some());
        assert!(links.handle(&format!("lioneye://open-file?token={old}")).is_none());
        assert!(links.handle(&format!("lioneye://open-file?token={new}")).is_none());
        // An expired token met by a link: replaced there, and still good for that link.
        let token = links.token.borrow().clone();
        links.inner.lock().unwrap().expires = Instant::now();
        assert!(links.handle(&format!("lioneye://open-file?token={token}")).is_some());
        // Past the grace, refused.
        let token = links.token.borrow().clone();
        links.inner.lock().unwrap().expires = Instant::now();
        links.expire();
        links.inner.lock().unwrap().previous.as_mut().unwrap().1 = Instant::now();
        assert!(links.handle(&format!("lioneye://open-file?token={token}")).is_none());
    }

    #[test]
    fn rate_limited() {
        let links = Links::new();
        // Links without the token (another site's) don't use up the limit.
        for _ in 0..PER_MINUTE * 2 {
            assert!(links.handle(&format!("lioneye://open-file?token={T}")).is_none());
        }
        for _ in 0..PER_MINUTE {
            let token = links.token.borrow().clone();
            assert!(links.handle(&format!("lioneye://open-file?token={token}")).is_some());
        }
        let token = links.token.borrow().clone();
        assert!(links.handle(&format!("lioneye://open-file?token={token}")).is_none());
        // Still the same token: an ignored link doesn't spend it.
        assert_eq!(*links.token.borrow(), token);
    }
}
