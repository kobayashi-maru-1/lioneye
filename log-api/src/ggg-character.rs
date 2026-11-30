//! Your live character from pathofexile.com's public character pages, the way Path of
//! Building's "Import from website" reads them (Classes/ImportTab.lua, its account-name
//! import): the account's character list, then the character's items and passive tree.
//! pob.rs turns the answers into a build with PoB's own import code (pob-host.lua,
//! host_import). poe.ninja's character data moved behind bot protection in 2026-11, so the
//! PoB code no longer comes from there (ninja-character.rs still finds the character).
//!
//! These pages aren't part of GGG's documented API. They're read only from this PC, for the
//! account and character you picked in Settings, when you ask or level up, with Lioneye's
//! own User-Agent, and never faster than [`RULES`] allows: half of GGG's per-IP limit for
//! these pages (measured 2026-11-29; desktop PoB on this PC shares it). A 429 waits out
//! its Retry-After. Anything that isn't JSON (a challenge or error page) is read as "not
//! reached", never worked around.

use std::{
    collections::VecDeque,
    process::Command,
    sync::Mutex,
    time::{Duration, Instant},
};

use tracing::warn;

const HOST: &str = "https://www.pathofexile.com/character-window";
/// The largest answer kept (a level-100 character's items are about 1 MB).
const MAX_ANSWER: usize = 8 * 1024 * 1024;

/// (requests, window): half of GGG's `backend-character-request-limit` per IP
/// (15 per 60 s, 90 per 30 min, 180 per 2 h).
const RULES: [(usize, Duration); 3] = [
    (7, Duration::from_secs(60)),
    (45, Duration::from_secs(30 * 60)),
    (90, Duration::from_secs(2 * 60 * 60)),
];

const PRIVATE: &str = "Profile private or account wrong. Check pathofexile.com privacy";
const WRONG_ACCOUNT: &str = "Account not found on pathofexile.com. Check the name";
const NOT_LISTED: &str = "Character not on that account. Pick again";
const NOT_REACHED: &str = "pathofexile.com not reached. Retry";

/// Slots a background read (a level-up, a change on poe.ninja) leaves free in the 30-minute
/// and 2-hour rules, so Refresh still works when the background has been busy.
const RESERVE: usize = 6;

/// Request times and a 429's wait, shared by every read in this app.
struct Limiter {
    sent: VecDeque<Instant>,
    blocked_until: Option<Instant>,
}

static LIMITER: Mutex<Limiter> = Mutex::new(Limiter { sent: VecDeque::new(), blocked_until: None });

/// Whether `count` more requests fit now with `reserve` slots left over in every rule, or
/// how long to wait. Takes nothing: each request is counted as it's sent ([`sent`]).
fn room(count: usize, reserve: usize) -> Result<(), String> {
    let mut limiter = LIMITER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let now = Instant::now();
    let longest = RULES.iter().map(|(_, window)| *window).max().unwrap_or_default();
    while limiter.sent.front().is_some_and(|sent| now.duration_since(*sent) > longest) {
        limiter.sent.pop_front();
    }
    let mut wait = limiter.blocked_until.map(|until| until.saturating_duration_since(now)).unwrap_or_default();
    for (limit, window) in RULES {
        // The reserve is for the long rules, the ones a busy background can use up.
        let need = count + if window > Duration::from_secs(60) { reserve } else { 0 };
        let recent: Vec<&Instant> = limiter.sent.iter().filter(|sent| now.duration_since(**sent) < window).collect();
        if !recent.is_empty() && recent.len() + need > limit {
            // Room again once enough of the oldest requests leave the window.
            let freed = recent[(recent.len() + need - limit - 1).min(recent.len() - 1)];
            wait = wait.max(window.saturating_sub(now.duration_since(*freed)));
        }
    }
    if wait.is_zero() {
        Ok(())
    } else {
        Err(format!("pathofexile.com limit reached. Retry in {}", minutes(wait)))
    }
}

/// Counts one request, as it's sent.
fn sent() {
    let mut limiter = LIMITER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    limiter.sent.push_back(Instant::now());
}

fn minutes(wait: Duration) -> String {
    let mins = wait.as_secs().div_ceil(60).max(1);
    if mins == 1 { "1 minute".into() } else { format!("{mins} minutes") }
}

fn block_for(seconds: u64) {
    let mut limiter = LIMITER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    limiter.blocked_until = Some(Instant::now() + Duration::from_secs(seconds.clamp(60, 2 * 60 * 60)));
}

/// "Name-1234" (poe.ninja's spelling) or "Name#1234" → "Name#1234"; None for anything else.
pub fn account_name(account: &str) -> Option<String> {
    let account = account.trim();
    let split = account.rfind(['-', '#'])?;
    let (name, tag) = (&account[..split], &account[split + 1..]);
    let ok = !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && tag.len() == 4
        && tag.chars().all(|c| c.is_ascii_digit());
    ok.then(|| format!("{name}#{tag}"))
}

fn character_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn user_agent() -> String {
    format!(
        "Lioneye/{} (contact: https://github.com/kobayashi-maru-1/lioneye/issues)",
        env!("CARGO_PKG_VERSION")
    )
}

/// One page: (HTTP status, Retry-After seconds, body). Counted by the limiter. Blocking.
fn get(url: &str) -> Result<(u16, Option<u64>, Vec<u8>), String> {
    sent();
    let mut curl = Command::new("curl.exe");
    curl.args(["--silent", "--show-error", "--compressed", "--max-time", "30"])
        .args(["--user-agent", &user_agent()])
        .args(["--max-filesize", &MAX_ANSWER.to_string()])
        .args(["--write-out", "\n%{http_code} %header{retry-after}"])
        .arg(url);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        curl.creation_flags(CREATE_NO_WINDOW);
    }
    let out = curl.output().map_err(|err| {
        warn!("Couldn't run curl.exe for {url}: {err}");
        NOT_REACHED.to_string()
    })?;
    if !out.status.success() {
        warn!("Reading {url} failed: curl exit {:?}", out.status.code());
        return Err(NOT_REACHED.into());
    }
    let body = out.stdout;
    let split = body.iter().rposition(|&b| b == b'\n').unwrap_or(0);
    let tail = String::from_utf8_lossy(&body[split..]);
    let mut parts = tail.split_whitespace();
    let status = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let retry = parts.next().and_then(|s| s.parse().ok());
    Ok((status, retry, body[..split].to_vec()))
}

/// A page's JSON, or the guide's message for why there's none. `missing`: what a 404 means
/// for this page (the account for the list, the character for its items and tree).
fn page(url: &str, missing: &str) -> Result<serde_json::Value, String> {
    let (status, retry, body) = get(url)?;
    let json = serde_json::from_slice::<serde_json::Value>(&body).ok();
    match status {
        200 => match json {
            // `false` is how these pages refuse a character (its tab hidden, or the account
            // name's capitals not as GGG has them), as PoB reads it.
            Some(serde_json::Value::Bool(false)) => Err(PRIVATE.into()),
            Some(value) => Ok(value),
            None => {
                warn!("pathofexile.com answered something that isn't character data ({url})");
                Err(NOT_REACHED.into())
            }
        },
        // A challenge or error page (HTML) isn't the account's privacy.
        401 | 403 if json.is_some() || body.is_empty() => Err(PRIVATE.into()),
        404 => Err(missing.into()),
        429 => {
            let wait = retry.unwrap_or(120);
            block_for(wait);
            Err(format!("pathofexile.com limit reached. Retry in {}", minutes(Duration::from_secs(wait))))
        }
        _ => {
            warn!("pathofexile.com answered {status} for {url}");
            Err(NOT_REACHED.into())
        }
    }
}

/// A character as PoB's import takes it.
pub struct Fetched {
    /// The character's entry in the account's list (name, class, league, level), as JSON.
    pub entry: String,
    /// get-items' answer, as JSON.
    pub items: String,
    /// get-passive-skills' answer, as JSON.
    pub passives: String,
    pub name: String,
    pub class: String,
    pub level: u32,
}

/// The entry for `name` in a get-characters answer (names are unique per realm).
fn find_entry(list: &serde_json::Value, name: &str) -> Option<serde_json::Value> {
    list.as_array()?
        .iter()
        .find(|c| c.get("name").and_then(|n| n.as_str()).is_some_and(|n| n.eq_ignore_ascii_case(name)))
        .cloned()
}

/// The account name as GGG spells it, from its profile page's links (as PoB's import does:
/// get-characters ignores capitals, get-items and get-passive-skills don't). Read once per
/// account while the app runs; the name as given when the page doesn't say. Blocking.
fn exact_account(account: &str) -> String {
    static KNOWN: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
    let lower = account.to_ascii_lowercase();
    let known = KNOWN.lock().ok().and_then(|known| known.iter().find(|(l, _)| *l == lower).cloned());
    if let Some((_, exact)) = known {
        return exact;
    }
    let url = format!("https://www.pathofexile.com/account/view-profile/{}", account.replace('#', "%23"));
    let found = get(&url).ok().filter(|(status, _, _)| *status == 200).and_then(|(_, _, body)| {
        let page = String::from_utf8_lossy(&body);
        let start = page.find("/view-profile/")? + "/view-profile/".len();
        let rest = &page[start..];
        let link = &rest[..rest.find("/characters")?];
        account_name(&link.replace("%23", "#"))
    });
    let exact = found.filter(|found| found.to_ascii_lowercase() == lower).unwrap_or_else(|| account.to_string());
    if let Ok(mut known) = KNOWN.lock() {
        known.push((lower, exact.clone()));
    }
    exact
}

/// Reads `name` on `account` ("Name#1234" or "Name-1234"): its list entry, items and
/// passive tree; three requests (four the first time for an account). `background`: a read
/// nobody asked for (a level-up, a change on poe.ninja) leaves [`RESERVE`] slots for Refresh.
/// Blocking.
pub fn fetch(account: &str, name: &str, background: bool) -> Result<Fetched, String> {
    let account = account_name(account).ok_or_else(|| "Account name invalid. Use Name#1234".to_string())?;
    if !character_ok(name) {
        return Err(NOT_LISTED.into());
    }
    room(4, if background { RESERVE } else { 0 })?;
    let account = exact_account(&account).replace('#', "%23");
    let list = page(&format!("{HOST}/get-characters?accountName={account}&realm=pc"), WRONG_ACCOUNT)?;
    let entry = find_entry(&list, name).ok_or_else(|| NOT_LISTED.to_string())?;
    // The list's spelling of the name: get-items and get-passive-skills match it exactly.
    let name = entry.get("name").and_then(|n| n.as_str()).unwrap_or(name).to_string();
    let query = format!("accountName={account}&character={name}&realm=pc");
    let items = page(&format!("{HOST}/get-items?{query}"), NOT_LISTED)?;
    let passives = page(&format!("{HOST}/get-passive-skills?{query}"), NOT_LISTED)?;
    Ok(Fetched {
        class: entry.get("class").and_then(|c| c.as_str()).unwrap_or_default().to_string(),
        level: entry.get("level").and_then(|l| l.as_u64()).unwrap_or(0) as u32,
        entry: entry.to_string(),
        items: items.to_string(),
        passives: passives.to_string(),
        name,
    })
}

/// Step 1 prototype (the engine view's "read the character list"): `account`'s characters
/// as pathofexile.com lists them (get-characters' answer, as JSON). One request; the list
/// ignores the account name's capitals. Blocking.
pub fn characters(account: &str, background: bool) -> Result<String, String> {
    let account = account_name(account).ok_or_else(|| "Account name invalid. Use Name#1234".to_string())?;
    room(1, if background { RESERVE } else { 0 })?;
    let account = account.replace('#', "%23");
    let list = page(&format!("{HOST}/get-characters?accountName={account}&realm=pc"), WRONG_ACCOUNT)?;
    if !list.is_array() {
        warn!("pathofexile.com's character list isn't a list");
        return Err(NOT_REACHED.into());
    }
    Ok(list.to_string())
}

/// A build's XML as a PoB code: zlib, then URL-safe base64 (as PoB's Generate does).
pub fn pob_code(xml: &str) -> String {
    use std::io::Write;
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    // Writing to a Vec can't fail.
    let _ = encoder.write_all(xml.as_bytes());
    let bytes = encoder.finish().unwrap_or_default();
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(TABLE[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_names() {
        assert_eq!(account_name("KobayashiRyu-5788").as_deref(), Some("KobayashiRyu#5788"));
        assert_eq!(account_name(" KobayashiRyu#5788 ").as_deref(), Some("KobayashiRyu#5788"));
        assert!(account_name("KobayashiRyu").is_none());
        assert!(account_name("a/b#1234").is_none());
        assert!(account_name("name#12345").is_none());
        assert!(account_name("#1234").is_none());
    }

    #[test]
    fn finds_the_entry_by_name() {
        let list: serde_json::Value = serde_json::from_str(
            r#"[{"name":"KobayashiCoven","class":"Necromancer","league":"Covens","level":99},{"name":"Other","level":1}]"#,
        )
        .unwrap();
        let entry = find_entry(&list, "kobayashicoven").unwrap();
        assert_eq!(entry["class"], "Necromancer");
        assert!(find_entry(&list, "Missing").is_none());
        assert!(find_entry(&serde_json::Value::Bool(false), "Other").is_none());
    }

    #[test]
    fn codes_round_trip() {
        use std::io::Read;
        let xml = "<PathOfBuilding><Build level=\"99\"/></PathOfBuilding>";
        let code = pob_code(xml);
        assert!(code.chars().all(|c| c.is_ascii_alphanumeric() || "-_=".contains(c)));
        // Decode it back the way the guide does (URL-safe base64, then zlib).
        let standard: String = code.chars().map(|c| match c { '-' => '+', '_' => '/', c => c }).collect();
        let mut bytes = Vec::new();
        let mut bits = 0u32;
        let mut count = 0;
        for c in standard.bytes().take_while(|&b| b != b'=') {
            let v = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
                .iter()
                .position(|&t| t == c)
                .unwrap() as u32;
            bits = (bits << 6) | v;
            count += 6;
            if count >= 8 {
                count -= 8;
                bytes.push((bits >> count) as u8);
                bits &= (1 << count) - 1;
            }
        }
        let mut out = String::new();
        flate2::read::ZlibDecoder::new(&bytes[..]).read_to_string(&mut out).unwrap();
        assert_eq!(out, xml);
    }

    #[test]
    fn the_limiter_holds_requests_back() {
        // Fill the one-minute rule, then the next read has to wait.
        assert!(room(4, RESERVE).is_ok());
        for _ in 0..RULES[0].0 {
            sent();
        }
        let err = room(1, 0).unwrap_err();
        assert!(err.starts_with("pathofexile.com limit reached"), "{err}");
    }

    /// Your character, from pathofexile.com:
    /// `GGG_ACCOUNT=Name#1234 GGG_CHARACTER=Name cargo test fetches_a_real -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn fetches_a_real_character() {
        let account = std::env::var("GGG_ACCOUNT").expect("GGG_ACCOUNT");
        let name = std::env::var("GGG_CHARACTER").expect("GGG_CHARACTER");
        let fetched = fetch(&account, &name, false).unwrap();
        println!(
            "{} level {} {}: items {} bytes, passives {} bytes",
            fetched.name,
            fetched.level,
            fetched.class,
            fetched.items.len(),
            fetched.passives.len()
        );
    }
}
