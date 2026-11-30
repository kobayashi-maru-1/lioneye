//! Step 1 prototype (plans/web-app.md section 4, "How the exe signs in"; thrown away in
//! step 2): the exe signs in through your normal browser and hands the session to the
//! engine view (engine-view.rs), which owns it from then on.
//!
//! 1. Sign in (the tray menu) opens your default browser on Supabase's Google sign-in, with
//!    PKCE: a sign-in code caught by another program is useless without this exe's secret
//!    verifier.
//! 2. Supabase sends the browser back to `http://127.0.0.1:<port>/auth/return/<value>`,
//!    where `<value>` is a random value of this exe's (Supabase uses OAuth's own `state`
//!    itself). Only that value is accepted, only once, and only for [`PENDING_FOR`].
//! 3. The exe exchanges the code for a session, writes it where the engine view's
//!    Supabase client keeps its session, and nudges the page ("auth-stored"). The page's
//!    client owns it from then on and renews it.
//! 4. The page stores its session through the exe ("auth-get", "auth-set", "auth-remove"
//!    bridge requests, server.rs), which keeps it in one file encrypted with Windows' DPAPI
//!    (this Windows account) and extra entropy.
//! 5. Sign out tells the page to end its session (Supabase revokes it), then deletes the
//!    file in case the page couldn't.

use std::{
    collections::BTreeMap,
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use sha2::{Digest, Sha256};
use tokio::sync::watch;
use tracing::{info, warn};

/// The `lioneye` Supabase project and its public (publishable) key, as the web app has them
/// (web/src/proto/engine-auth.ts).
const SUPABASE: &str = "https://gkiowgmvrwprijoxrurt.supabase.co";
const PUBLISHABLE_KEY: &str = "sb_publishable_E7wvG4MGavymu5OOfGhy9w_2ibM8fLp";
/// Where supabase-js keeps the session (its default key: `sb-<project ref>-auth-token`).
const SESSION_KEY: &str = "sb-gkiowgmvrwprijoxrurt-auth-token";
/// After Sign out, the file is deleted this long later if the page didn't remove it.
const SIGN_OUT_GRACE: Duration = Duration::from_secs(20);
/// The browser comes back here, followed by this exe's value.
pub const RETURN_PATH: &str = "/auth/return/";
/// A sign-in left unfinished this long is dropped.
const PENDING_FOR: Duration = Duration::from_secs(10 * 60);
/// DPAPI's extra entropy. It's in this exe, so it only keeps out programs that don't look
/// for it; DPAPI itself keeps out other Windows accounts.
#[cfg(windows)]
const ENTROPY: &[u8] = b"Lioneye engine view session (step 1 prototype)";
/// What the page may store: a few keys, each a session's size.
const MAX_KEYS: usize = 16;
const MAX_VALUE: usize = 64 * 1024;

struct Pending {
    value: String,
    verifier: String,
    started: Instant,
}

/// How a return to [`RETURN_PATH`] ended, for the page the browser shows.
pub enum Returned {
    /// Not this exe's sign-in (a wrong or used value, or none started): refused.
    Unknown,
    SignedIn,
    /// The sign-in didn't finish (why is in the log).
    Failed,
}

pub struct Auth {
    /// "http://127.0.0.1:6799": this exe's address, for the return.
    base: String,
    /// The encrypted session file.
    file: PathBuf,
    pending: Mutex<Option<Pending>>,
    /// One file write at a time.
    store: Mutex<()>,
    /// Sign-ins finished this run (a Sign out's late delete skips a newer sign-in's file).
    signins: AtomicU64,
    /// For the engine view: "auth-stored" after a sign-in, "auth-sign-out".
    pub to_page: watch::Sender<Option<String>>,
}

impl Auth {
    pub fn new(base: &str, file: PathBuf) -> Self {
        Self {
            base: base.trim_end_matches('/').to_string(),
            file,
            pending: Mutex::new(None),
            store: Mutex::new(()),
            signins: AtomicU64::new(0),
            to_page: watch::channel(None).0,
        }
    }

    /// Sign in (the tray menu): opens your default browser on Supabase's Google sign-in. A
    /// sign-in started before is replaced.
    pub fn start(&self) -> Result<(), String> {
        let value = hex(&random(16)?);
        let verifier = base64url(&random(32)?);
        let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
        let return_to = format!("{}{RETURN_PATH}{value}", self.base);
        let url = format!(
            "{SUPABASE}/auth/v1/authorize?provider=google&redirect_to={}&code_challenge={challenge}\
             &code_challenge_method=s256",
            percent(&return_to)
        );
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Pending { value, verifier, started: Instant::now() });
        info!("Sign-in started: the browser returns to {}{RETURN_PATH}…", self.base);
        open_browser(&url)
    }

    /// The browser came back to [`RETURN_PATH`]`<value>` with Supabase's `code` (or its
    /// `error`). Only the pending sign-in's value counts, once.
    pub async fn finish(&self, value: &str, code: Option<String>, error: Option<String>) -> Returned {
        let pending = {
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            let ours = pending.as_ref().is_some_and(|p| {
                p.started.elapsed() < PENDING_FOR && same(p.value.as_bytes(), value.as_bytes())
            });
            if !ours {
                return Returned::Unknown;
            }
            pending.take()
        };
        let Some(pending) = pending else { return Returned::Unknown };
        if let Some(error) = error {
            warn!("Sign-in refused: {error}");
            return Returned::Failed;
        }
        let Some(code) = code.filter(|c| !c.is_empty() && c.len() <= 512) else {
            warn!("Sign-in returned no code");
            return Returned::Failed;
        };
        let verifier = pending.verifier;
        let session = match tokio::task::spawn_blocking(move || exchange(&code, &verifier)).await {
            Ok(Ok(session)) => session,
            Ok(Err(msg)) => {
                warn!("Sign-in code not exchanged: {msg}");
                return Returned::Failed;
            }
            Err(_) => return Returned::Failed,
        };
        // Stored first, where the page's client reads it: a page that misses the nudge (a
        // reload, a crash) still finds it on its next start.
        if let Err(msg) = self.set(SESSION_KEY, &session) {
            warn!("Signed in, but the session wasn't stored: {msg}");
            return Returned::Failed;
        }
        self.signins.fetch_add(1, Ordering::SeqCst);
        info!("Signed in: session stored for the engine view");
        self.to_page.send_replace(Some("auth-stored".into()));
        Returned::SignedIn
    }

    /// Sign out (the tray menu): the page ends its session first (Supabase revokes it on the
    /// server, and the page's client removes it from the store); the file is deleted
    /// anyway a little later, unless you've signed in again since.
    pub fn sign_out(self: &std::sync::Arc<Self>) {
        self.to_page.send_replace(Some("auth-sign-out".into()));
        info!("Signing out");
        let auth = self.clone();
        let signins = self.signins.load(Ordering::SeqCst);
        std::thread::spawn(move || {
            std::thread::sleep(SIGN_OUT_GRACE);
            if auth.signins.load(Ordering::SeqCst) == signins {
                let _lock = auth.store.lock().unwrap_or_else(|e| e.into_inner());
                match std::fs::remove_file(&auth.file) {
                    Ok(()) => info!("Signed out: stored session deleted"),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => info!("Signed out"),
                    Err(err) => warn!("Stored session not deleted ({err})"),
                }
            }
        });
    }

    /// The page's stored value for `key` (its Supabase client's storage), or None.
    pub fn get(&self, key: &str) -> Option<String> {
        let _lock = self.store.lock().unwrap_or_else(|e| e.into_inner());
        self.load().remove(key)
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        if key.is_empty() || key.len() > 200 || value.len() > MAX_VALUE {
            return Err("Too big".into());
        }
        let _lock = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = self.load();
        if !all.contains_key(key) && all.len() >= MAX_KEYS {
            return Err("Too many".into());
        }
        all.insert(key.to_string(), value.to_string());
        self.save(&all)
    }

    pub fn remove(&self, key: &str) -> Result<(), String> {
        let _lock = self.store.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = self.load();
        if all.remove(key).is_none() {
            return Ok(());
        }
        self.save(&all)
    }

    /// Everything stored; empty when there's no file or it can't be decrypted (another
    /// Windows account's, or damaged).
    fn load(&self) -> BTreeMap<String, String> {
        let Ok(sealed) = std::fs::read(&self.file) else { return BTreeMap::new() };
        match unprotect(&sealed).and_then(|json| serde_json::from_slice(&json).map_err(|e| e.to_string())) {
            Ok(all) => all,
            Err(err) => {
                warn!("Stored session not read ({err}): signed out");
                BTreeMap::new()
            }
        }
    }

    fn save(&self, all: &BTreeMap<String, String>) -> Result<(), String> {
        use std::io::Write;
        if all.is_empty() {
            return match std::fs::remove_file(&self.file) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(format!("Not removed ({err})")),
                _ => Ok(()),
            };
        }
        let json = serde_json::to_vec(all).map_err(|e| e.to_string())?;
        let sealed = protect(&json)?;
        let temp = self.file.with_extension("tmp");
        let written = std::fs::File::create(&temp)
            .and_then(|mut file| file.write_all(&sealed).and_then(|()| file.sync_all()))
            .and_then(|()| std::fs::rename(&temp, &self.file));
        written.map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            format!("Not saved ({e})")
        })
    }
}

/// The browser's page after the return: one line (the details are in the exe's log).
pub fn return_page(returned: &Returned) -> (u16, String) {
    let (status, text) = match returned {
        Returned::Unknown => (404, "Sign-in link expired. Sign in again from Lioneye's tray menu."),
        Returned::SignedIn => (200, "Signed in. Close this tab."),
        Returned::Failed => (400, "Not signed in. Sign in again from Lioneye's tray menu."),
    };
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Lioneye</title>\
         <body style=\"font:16px system-ui;margin:3em\">{text}</body></html>"
    );
    (status, page)
}

/// Supabase's PKCE exchange: the session as JSON (access and refresh tokens, the user).
/// The code and verifier go through curl's standard input, not its command line. Blocking.
fn exchange(code: &str, verifier: &str) -> Result<String, String> {
    use std::io::Write;
    let body = serde_json::json!({ "auth_code": code, "code_verifier": verifier }).to_string();
    let mut curl = Command::new("curl.exe");
    curl.args(["--silent", "--show-error", "--max-time", "30", "--request", "POST"])
        .args(["--header", &format!("apikey: {PUBLISHABLE_KEY}")])
        .args(["--header", "Content-Type: application/json"])
        .args(["--data-binary", "@-", "--write-out", "\n%{http_code}"])
        .arg(format!("{SUPABASE}/auth/v1/token?grant_type=pkce"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        curl.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = curl.spawn().map_err(|e| format!("curl.exe not started ({e})"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("Supabase not reached".into());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let (json, status) = text.rsplit_once('\n').unwrap_or((&text, ""));
    let answer: serde_json::Value = serde_json::from_str(json).map_err(|_| "Supabase's answer unreadable".to_string())?;
    let has = |name: &str| answer.get(name).and_then(|v| v.as_str()).is_some_and(|v| !v.is_empty());
    if status.trim() == "200" && has("access_token") && has("refresh_token") {
        // As supabase-js stores a session: with when it expires.
        let mut session = answer;
        if session.get("expires_at").is_none() {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
            let lasts = session.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(600);
            session["expires_at"] = serde_json::json!(now + lasts);
        }
        Ok(session.to_string())
    } else {
        let why = ["error_description", "msg", "message", "error"]
            .iter()
            .find_map(|name| answer.get(*name).and_then(|v| v.as_str()))
            .unwrap_or("refused");
        Err(format!("Supabase answered {}: {why}", status.trim()))
    }
}

#[cfg(windows)]
fn open_browser(url: &str) -> Result<(), String> {
    crate::edge::open_default(url).map_err(|e| format!("Browser not opened ({e})"))
}

#[cfg(not(windows))]
fn open_browser(url: &str) -> Result<(), String> {
    info!("Open this to sign in: {url}");
    Ok(())
}

/// Equal without stopping at the first difference.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// URL-safe base64 without padding (PKCE's encoding).
fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(TABLE[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

/// Percent-encodes everything but unreserved characters.
fn percent(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(windows)]
pub(crate) fn random(len: usize) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};
    let mut bytes = vec![0u8; len];
    let status = unsafe {
        BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), len as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG)
    };
    if status == 0 { Ok(bytes) } else { Err(format!("No random bytes ({status:#x})")) }
}

#[cfg(not(windows))]
pub(crate) fn random(len: usize) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut bytes = vec![0u8; len];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(windows)]
fn dpapi(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData},
    };
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let entropy = CRYPT_INTEGER_BLOB { cbData: ENTROPY.len() as u32, pbData: ENTROPY.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let ok = unsafe {
        if seal {
            CryptProtectData(
                &input,
                std::ptr::null(),
                &entropy,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                &entropy,
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(format!("DPAPI failed ({})", std::io::Error::last_os_error()));
    }
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        // Not left in freed memory.
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as _);
    }
    Ok(bytes)
}

#[cfg(windows)]
fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    dpapi(data, true)
}

#[cfg(windows)]
fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    dpapi(data, false)
}

#[cfg(not(windows))]
fn protect(_: &[u8]) -> Result<Vec<u8>, String> {
    Err("Windows only".into())
}

#[cfg(not(windows))]
fn unprotect(_: &[u8]) -> Result<Vec<u8>, String> {
    Err("Windows only".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_rfc_7636s() {
        // RFC 7636 appendix B.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(base64url(&Sha256::digest(verifier.as_bytes())), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(base64url(&[0xff, 0xee]), "_-4");
        assert_eq!(percent("http://127.0.0.1:6799/a b"), "http%3A%2F%2F127.0.0.1%3A6799%2Fa%20b");
    }

    #[tokio::test]
    async fn only_this_exes_value_returns_and_only_once() {
        let dir = std::env::temp_dir().join(format!("lioneye-auth-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let auth = Auth::new("http://127.0.0.1:6799/", dir.join("session.bin"));
        assert!(matches!(auth.finish("abc", Some("code".into()), None).await, Returned::Unknown));
        *auth.pending.lock().unwrap() =
            Some(Pending { value: "right".into(), verifier: "v".into(), started: Instant::now() });
        assert!(matches!(auth.finish("wrong", Some("code".into()), None).await, Returned::Unknown));
        // The right value with Google's refusal: used up.
        assert!(matches!(auth.finish("right", None, Some("access_denied".into())).await, Returned::Failed));
        assert!(matches!(auth.finish("right", Some("code".into()), None).await, Returned::Unknown));
        // Expired.
        *auth.pending.lock().unwrap() = Some(Pending {
            value: "old".into(),
            verifier: "v".into(),
            started: Instant::now() - PENDING_FOR - Duration::from_secs(1),
        });
        assert!(matches!(auth.finish("old", Some("code".into()), None).await, Returned::Unknown));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn the_session_file_is_encrypted_and_reads_back() {
        let dir = std::env::temp_dir().join(format!("lioneye-store-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("session.bin");
        let auth = Auth::new("http://127.0.0.1:6799", file.clone());
        assert_eq!(auth.get("sb-x-auth-token"), None);
        auth.set("sb-x-auth-token", "{\"refresh_token\":\"secret-refresh\"}").unwrap();
        let raw = std::fs::read(&file).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("secret-refresh"), "not plain text");
        assert_eq!(auth.get("sb-x-auth-token").as_deref(), Some("{\"refresh_token\":\"secret-refresh\"}"));
        assert!(auth.set("big", &"x".repeat(MAX_VALUE + 1)).is_err());
        auth.remove("sb-x-auth-token").unwrap();
        assert!(!file.exists(), "nothing stored: no file");
        // Sign out asks the page first; the file waits for it (or the late delete).
        auth.set("k", "v").unwrap();
        let auth = std::sync::Arc::new(auth);
        auth.sign_out();
        assert_eq!(auth.to_page.borrow().as_deref(), Some("auth-sign-out"));
        assert!(file.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
