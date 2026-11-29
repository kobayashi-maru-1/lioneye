# Web app: Lioneye in the browser, with friends

Lioneye becomes a private web app at quadtens.com (Vercel and Supabase) that runs in each
person's normal browser. Only approved Google accounts can use it. Friends share builds,
trade searches, the League page and atlas trees in one group. The exe stays as a tray
helper: it reads the game log, runs the in-game bar, does the Path of Building (PoB)
calculations, fetches GGG's data, and handles everything on the PC's own files.

Status: plan, 2026-11-28, revised after review and Andy's decisions the same day. Not
started. All open decisions are settled (section 10).

Replaces: [league-contributions.md](league-contributions.md) and
[shared-atlas-trees.md](shared-atlas-trees.md). The League page and atlas planner move
into the web app and use its database (section 11, step 9).

## 1. Decisions

- **Hosting:** the existing QuadTens Vercel project and QuadTens Supabase project
  (kobayashi-maru-1's accounts, free tiers) are emptied and reused for Lioneye. QuadTens
  is retired; its app and data aren't kept. The All-in Blind league app is not touched.
- **Address:** quadtens.com, which already points at the Vercel project.
- **Deploys:** the Vercel project deploys from the lioneye repo's `main`; every push goes
  live at once. Exe releases still wait for Andy's OK, so the web app must keep working
  with the previous exe release (section 9, exe version).
- **Who can use it:** approved Google accounts only. Not a public site. Sign-in is
  required everywhere; the local signed-out guide retires once the web app is live.
- **Admin:** Andy is the only admin and the only one who approves members.
- **Sharing:** one friends group. Builds and trade searches are shared and anyone in the
  group can edit them; each build keeps a fixed owner. The owner and admins can delete a
  build. Each person's progress (act, zone, level) is visible to the group; raw log lines
  stay private.
- **PC to web app:** the exe signs in as the person with Google (section 4). No
  certificate or key built into the exe.
- **PoB:** calculations run on an exe, never on a server. A build version is calculated
  by the exe of the person who made that version (section 6). Friends see stored results
  without running the exe.
- **The guide stays the brain:** route logic, ticks and the in-game bar's tooltips stay
  in the browser code (upstream's), as today. The guide tab must be open while playing,
  as the Edge window is today. The exe stores raw log lines so the guide can catch up
  when it reopens (section 7).
- **Outside data:** Vercel functions fetch non-GGG data (build links, RePoE, poe.ninja
  art). GGG's trade data lists come only from the exe (section 2).
- **Outdated results:** a result is **Outdated** when it was made by an older PoB than
  the one in the latest Lioneye release.
- **Old exes:** below the web app's minimum exe version, import, calculations and live
  tracking are blocked and show **Update**; viewing still works.
- **Compare and Config:** large requests reach the person's own exe through the database,
  not by calling `127.0.0.1` from the page.
- **Pausing:** the free Supabase project is allowed to pause; Andy restores it by hand
  when a league starts.

## 2. The parts

| Part | Runs on | Does |
|---|---|---|
| Web app | Vercel (quadtens.com) | The guide, builds, trade lists, compare, settings, the League page and atlas planner. The existing `web/` app (React + Vite), deployed as static files. Not ported to Next.js, so upstream merges stay easy |
| Vercel functions | Vercel | Fetch what the browser can't (other sites don't allow it): pobb.in, pastebin, poe.ninja and maxroll build links; RePoE and poe.ninja art. Members only: each call checks the Supabase sign-in and `is_member()`. A User-Agent naming Lioneye. Never GGG's sites |
| Database, sign-in, live channels, files | Supabase (QuadTens project) | Google sign-in, tables (section 3), private live channels (section 7), storage for large job inputs (section 6) |
| Exe | Each person's PC | Reads Client.txt and stores its lines; the in-game bar; PoB calculations; the PoB file watch, Open file, Edit PoB, Save to PoB; poe.ninja live characters and its sign-in window; character info from the log; GGG's trade data lists; updates. Serves `127.0.0.1:6754` for the in-game bar's page and assets (`overlay.html`) and the sign-in return address, but no longer serves the guide |

**Why GGG's data stays on the exe:** the trade site's `/api/trade/data/*` lists are
undocumented endpoints. GGG's developer docs require a registered client in the
User-Agent, aren't taking new registrations, and treat undocumented endpoints as against
the Terms of Use (<https://www.pathofexile.com/developer/docs>). Today each PC fetches
them itself (`log-api/src/web_data.rs`); keep it that way. The exe uploads its copy to
`gamedata` so friends without the exe have the lists too.

## 3. Data

Tables, all with row-level security. Membership is checked with an `is_member()` function
(security definer) so the rules on `members` don't check `members` in a loop.

| Table | Holds | Who can read | Who can write |
|---|---|---|---|
| `members` | Approved Google emails, admin flag | Admins only | Admins only |
| `profiles` | Display name, per-person settings | Members | The person |
| `builds` | Title, notes, owner, current version | Members | Members edit title, notes and current version; the owner can't be changed (trigger); the owner and admins delete |
| `versions` | One row per build version: the PoB code, a hash of it, who made it | Members | Members add rows; who made it is set from the signed-in person and can't be changed |
| `results` | PoB results per version, loadout and main skill: stats, tree extras, Build health, the PoB version that made them | Members | Only the exe of the person who made that version |
| `searches` | Saved trade searches per build or on their own | Members | Members |
| `progress` | Campaign progress, route options, chosen build and loadout, act, zone and level, the last log line handled, per person and character | Members | The person |
| `loglines` | Raw Client.txt lines per person, numbered, kept a few days | The person | The person's exe |
| `devices` | Each signed-in exe: name, last seen, Lioneye and PoB version, per-PC settings (game log, browser, live character) | The person | The person's exe |
| `jobs` | Calculation requests and their status (section 6) | The person | The person and their exe |
| `gamedata` | GGG's trade data lists, newest copy | Members | Members' exes |
| `releases` | The latest Lioneye release: version, its PoB version, the minimum exe version | Members | Admins (set when a release is published) |
| League page and atlas tables | Added in section 11, step 9 | Members | Members |

Members see each other's display names from `profiles`, never emails.

Results point at a version, and a version's code never changes, so a result always
matches the exact code that was calculated.

Table names are single words so they need no hyphens or underscores. Migration files keep
hyphenated names.

## 4. Sign-in and security

**Keeping strangers out (two layers):**

1. **At sign-up:** Supabase's before-user-created hook (available on the free plan,
   <https://supabase.com/docs/guides/auth/auth-hooks>) rejects any Google account not on
   the `members` list. Every other sign-in method is turned off. The hook only runs when
   an account is created, so:
   - step 2 of the build deletes QuadTens' existing accounts
   - removing a member also deletes their account and ends their sessions
2. **On every row, channel and function:** each table, live channel and Vercel function
   only answers to members (`is_member()`). A stranger who gets an account sees an empty
   app.

**Live channels:**

- Private channels only. Turn off **Allow public access** in Supabase's Realtime
  settings, or anyone with the site's public key can use public channels
  (<https://supabase.com/docs/guides/realtime/authorization>).
- Channel access is checked when a connection joins and cached until the sign-in token
  expires. Set a short token lifetime (about 10 minutes) so a removed member loses access
  quickly.
- Channel rules cover broadcast and presence. Database change notices follow the tables'
  own rules.

**Showing friends' content:** titles, notes, PoB notes and names are shown as plain text,
never as HTML. Vercel sends a strict Content Security Policy. This matters more than on a
normal site because the page can send commands to the exe (section 5).

The web app's files are public, as every static site's are; without data they're only a
sign-in screen.

**How the exe signs in:**

1. In Lioneye, **Sign in** opens the person's normal browser on Google (Supabase's PKCE
   sign-in). They're usually already signed in, so it's one click.
2. Supabase returns to `http://127.0.0.1:6754/...`, which the exe already serves. That
   address goes in Supabase's allowed return addresses only; Google's settings keep only
   Supabase's own callback.
3. The exe now holds a normal Supabase session for that person. It stores the session
   with Windows' DPAPI (as the update signing key already is) and renews it on its own.
4. Signing out in Lioneye, or ending sessions on the site, stops it.

The exe acts as that person, so the same row rules apply. Nothing can prove data came
from the genuine exe, and nothing needs to: it comes from an approved person, limited to
their own rows.

**Rejected:** a certificate or key built into the exe (anyone can extract it, it can't be
revoked per person, and the server can't tell who sent the data); a link code shown in the
exe (works, but means building and maintaining our own token system).

## 5. Commands from the web app to the exe

Today Open file, Edit PoB, Save to PoB and installing updates only accept requests from
the guide on the same PC (`log-api/src/server.rs`, `local_origin`; DESKTOP.md: "never from
another website"). In the web app they would arrive from a public website, so:

- **The exe only takes commands from its own person's private channel.**
- **A fixed list of commands:** calculate a job, open file, Edit PoB, save to PoB, change
  a per-PC setting. The exe ignores anything else.
- **No file paths from the web.** Open file and the game log pick show the exe's own
  file dialog on the PC. Edit PoB acts on the build this PC opened. Save to PoB names the
  file itself in the builds folder.
- **Updates install from the tray only.** The web app shows **Update** as a state (from
  the exe's version in presence and `releases`), not as a command.

## 6. PoB calculations

**Rule:** a version is calculated by the exe of the person who made it. Nobody's exe
calculates input someone else made, so a friend's edit never runs PoB (or downloads
timeless jewel data) unattended on another person's PC.

**Importing:**

1. **Import** in the web app is enabled only while the person's exe is online
   (presence) and at or above the minimum version. Otherwise it shows **PC offline** or
   **Update**.
2. A build link is fetched by a Vercel function. The browser saves the build, its first
   version and a `jobs` row, marked **Calculating**. The stats PoB saved inside the code
   show at once as a placeholder.
3. The person's exe takes the job (claimed in the database so only one exe runs it, if
   they have two PCs signed in).
4. It calculates the default loadout and main skill first and uploads them, so the page
   fills in within seconds. Then every other loadout and main skill in the background;
   the page updates as each one lands.
5. Friends see every stored loadout and skill. They never need the exe to view a build.

**What needs an exe and whose:**

| Action | Who calculates |
|---|---|
| Import a build | The importer's exe |
| Change a build's code (the file watch, Open file, a pasted code) | The exe of the person making the change; a new version. Without their exe online, code changes show **PC offline** |
| Edit title or notes | Nobody |
| View a build, switch stored loadouts and skills | Nobody (stored results) |
| Change Config, Compare, a poe.ninja live character | The viewer's own exe. Without it these show **PC offline** |

**Moving data between browser and exe:** live change notices are cut off above 1 MB, and
Compare's requests reach 32 MB today (`server.rs`). So jobs carry references, not
payloads:

- a job names versions or codes; small inputs sit in the job row
- large inputs (Compare's ad hoc builds) go in a file in Supabase Storage, deleted when
  the job finishes
- the exe writes results to `results` (or the job's own result row), and the notice only
  says the job is done

**PoB updates:** each result stores the PoB version that made it. A result is
**Outdated** when its PoB version is older than the latest release's (`releases`). The exe
of the person who made that version recalculates it the next time it's online and
updated. An exe never overwrites a result made by a newer PoB.

**Size:** results are tens of KB per loadout and skill; a friends group stays well within
the free 500 MB.

**Later, only if friends want it:** PoB in the browser as WebAssembly (as pob.cool does),
so Config and Compare work without an exe. The web app already sends calculation requests
to the exe's PoB, so these could go to a WebAssembly copy instead. Check pob-web's license
first.

## 7. Live updates

The exe only passes raw log lines along; the guide works out route position, ticks and
level (`web/src/components/AutoProgress/index.tsx`), and computes the in-game bar's
tooltips and settings and sends them to the exe (`tip:*`, `overlay:` messages). Both
directions go over the person's private channel.

- **Exe → browser:**
  - each Client.txt line goes on the channel at once, for the live guide
  - lines are also saved to `loglines` in batches every few seconds, numbered
  - the guide stores the number of the last line it handled in `progress`, with the act,
    zone and level friends see
  - when the guide opens or reconnects, it replays the lines it missed, then goes live
  - in-game bar button presses travel the same way
- **Browser → exe:** the bar's tooltips (`tip:gems`, `tip:campaign`, `tip:tree`,
  `tip:gear`, `tip:loadout`) and bar settings (`overlay:`). Notes tips can reach 60 KB,
  under the free plan's 256 KB message cap
  (<https://supabase.com/docs/guides/realtime/limits>).
- **Presence:** each signed-in exe announces itself on the channel with its Lioneye and
  PoB versions. The web app uses this for **PC offline**, **Update** and to pick which
  exe gets a job.
- **Guide tab closed:** the exe keeps saving lines, and the bar keeps its last tooltips.
  The guide catches up from `loglines` when it opens.
- **Supabase down or paused:** the exe keeps the lines on the PC and uploads them when
  the connection returns; the guide then replays them.
- **Clean-up:** a scheduled job deletes `loglines` older than a few days.

## 8. Free tier limits

- **Vercel Hobby:** non-commercial use only, which a friends group is.
- **Supabase Free:**
  - pauses after 7 days with no activity. Between leagues Andy restores it in the
    dashboard. Supabase's docs disagree on how long a paused project can still be
    restored (90 days in a 2024 changelog, a year on
    <https://supabase.com/docs/guides/platform/free-project-pausing>); check before a
    long break.
  - roughly 500 MB database, 1 GB file storage, 200 live connections at once, 2 million
    live messages a month and 256 KB per message (check current numbers on Supabase's
    pricing page). Log lines and a zone event every ~30 seconds per player are far below
    that.
- **Google sign-in:** the existing Google OAuth client can be reused; Google keeps only
  Supabase's callback as its return address. Supabase's site address becomes
  `https://quadtens.com`.

## 9. Moving off the desktop-only setup

- **Saved settings:** the guide keeps about 20 settings in browser storage (pob-code,
  pob-file, active-edge, required-gems, main-skill, compare-sides, trade-options,
  live-character and more). Before building, list each one and give it a home:
  - per person (`progress` or `profiles`)
  - per PC (`devices`; `pob-file` is a path on one PC)
  - shared (`builds`, `searches`)
  - or browser only (layout, folded panels)
- **Sign-in storage:** the guide clears all browser storage in three places
  (`state/saved-state.ts`, `components/AutoProgress/index.tsx`,
  `components/ErrorFallback/index.tsx`). Change these to clear only the guide's own keys,
  and give the Supabase session its own storage key, so a reset doesn't sign anyone out.
- **Progress and the imported build:** on first sign-in, the old local guide uploads them
  once.
- **Both guides during the move:** until step 8 of section 11, the exe keeps serving the
  local guide as today, and friends' exes keep auto-updating. Every exe release in
  between must still work with the local guide; the web app features stay off in the exe
  until the person signs in. At step 8 the local guide retires and sign-in is required.
- **Exe version:** the web app is deployed continuously, but exes update when people
  restart them. Below the minimum in `releases`, the exe features are blocked and show
  **Update**.
- **Browser:** the guide opens in the person's normal browser. The Edge app window
  (`--browser app`) can stay as an option, pointed at quadtens.com.
- **Upstream merges:** the web app is the same `web/` code; sign-in, the database and
  live channels sit in new files so upstream files change as little as possible.

## 10. Decided 2026-11-28

| Question | Decision |
|---|---|
| Signed-out mode | None: sign-in required; the local guide retires |
| Who approves members | Andy only |
| Friends see each other's progress | Yes: act, zone and level; raw log lines stay private |
| Who deletes a build | Its owner and admins |
| Which PoB version is current | The one in the latest Lioneye release |
| Exe below the minimum version | Exe features blocked, **Update** shown; viewing works |
| How Compare reaches the exe | Through the database (job rows, Storage for large inputs) |
| Keep Supabase awake | No; restore by hand when a league starts |
| League page and atlas planner | Move into the web app |
| Address | quadtens.com |
| Deploys | Every push to `main` goes live |
| Outside data | Vercel functions for non-GGG data; GGG's trade lists from the exe |

## 11. Order of work

1. **Prove the risky parts first,** in a throwaway project:
   - the exe's PKCE sign-in with the `127.0.0.1` return, from Rust
   - Supabase live channels from Rust (no official Rust client; check a community crate
     or the channel protocol directly)
   - the before-user-created hook
   - private channels with public access off
2. **Empty QuadTens:** clear the Vercel project, and in Supabase delete the tables,
   access rules, functions, stored files and every existing account. No export needed.
   Map the saved settings (section 9).
3. **Web app, no exe:** deploy `web/` to quadtens.com, Google sign-in, the members check,
   tables and row rules, the storage fixes, the Vercel functions. Builds and trade
   searches shared, stats from the saved code only.
4. **Exe sign-in and commands:** PKCE sign-in, the session in DPAPI, devices, presence,
   the fixed command list, the minimum version check, trade data uploads.
5. **Calculations:** versions, jobs, Storage for large inputs, the exe calculating and
   uploading results, **Outdated** after a PoB update.
6. **Live game events:** log lines and replay, the in-game bar both ways, friends'
   progress, moving existing progress.
7. **Normal browser by default.**
8. **Sign-in required;** the local guide retires.
9. **League page and atlas planner:** move `strats/` and the atlas planner into the web
   app behind sign-in; friends add builds, trade searches and atlas trees directly. This
   replaces the "update strats" GitHub Pages flow and the two older plans.
10. **Verification:**
    - a verifier subagent against this plan
    - a separate code reviewer
    - the UI copy check
    - an end-to-end test with a second Google account (approved) and a third (not
      approved): the third must see nothing, call no Vercel function and send nothing to
      anyone's exe
