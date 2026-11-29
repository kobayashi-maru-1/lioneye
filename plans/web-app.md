# Web app: Lioneye in the browser, with friends

Lioneye becomes a private web app at quadtens.com (Vercel and Supabase) that runs in each
person's normal browser. Only approved Google accounts can use it. Friends share builds,
trade searches, the League page and atlas trees in one group. The exe stays as a tray
helper: it reads the game log, runs the in-game bar, does the Path of Building (PoB)
calculations, fetches GGG's data, and handles everything on the PC's own files.

Status: plan, 2026-11-29, revised after two reviews and Andy's decisions. Not started.
All decisions are settled (section 11).

Replaces the earlier League page contributions and shared atlas trees plans (deleted
2026-11-29). The League page and atlas planner move into the web app and use its
database (section 12, step 4).

## 1. Decisions

- **Hosting:** the existing QuadTens Vercel project and QuadTens Supabase project
  (kobayashi-maru-1's accounts, free tiers) are emptied and reused for Lioneye. QuadTens
  is retired; its app and data aren't kept. The All-in Blind league app is not touched.
- **Address:** quadtens.com, which already points at the Vercel project.
- **Deploys:** the Vercel project deploys from the lioneye repo's `main`; every push goes
  live at once. Exe releases still wait for Andy's OK. Section 10 covers how the two stay
  compatible.
- **Who can use it:** approved Google accounts only. Not a public site. Sign-in is
  required everywhere; the local signed-out guide retires once the web app is live.
- **Admin:** Andy is the only admin and the only one who approves members. Removing a
  member deletes their account, their builds and their progress.
- **Sharing:** one friends group. Builds and trade searches are shared and anyone in the
  group can edit them; each build keeps a fixed owner. The owner and admins can delete a
  build. Each person's progress (act, zone, level) is visible to the group; their log
  lines stay private.
- **PC to web app:** the exe signs in as the person with Google (section 4). No
  certificate or key built into the exe.
- **Actions on a PC:** only from a browser on that PC, through `lioneye://` links
  (section 5). Nothing that touches files or starts programs goes through Supabase.
- **PoB:** calculations run on an exe, never on a server, and never unattended on input
  someone else made (section 6). Every loadout, main skill, part and minion is calculated
  up front. Only the latest version of each build is kept. Viewers can **Recalculate** an
  Outdated build on their own exe.
- **The guide stays the brain:** route logic, ticks and the in-game bar's tooltips stay
  in the browser code (upstream's), as today. The guide tab must be open while playing.
  The exe stores log lines so the guide can catch up when it reopens (section 7). The
  bar's buttons switch the guide's panel; they don't bring the tab to the front.
- **Outside data:** GGG's trade data lists come only from the exe; any member's exe
  uploads them, checked. Build links go through Vercel functions; RePoE is fetched by the
  browser directly (section 2).
- **Exe updates:** the exe installs a signed update on its own when it starts, and the
  tray keeps **Update** for installing by hand.
- **Compare and Config:** large requests reach the person's own exe through the
  database.
- **Pausing:** the free Supabase project is allowed to pause; Andy restores it by hand
  when a league starts.
- **Atlas plans** saved on the old GitHub Pages planner move over with Export and Import.

## 2. The parts

| Part | Runs on | Does |
|---|---|---|
| Web app | Vercel (quadtens.com) | The guide, builds, trade lists, compare, settings, the League page and atlas planner. The existing `web/` app (React + Vite), deployed as static files. Not ported to Next.js, so upstream merges stay easy |
| Vercel functions | Vercel | Fetch build links the browser can't (the sites don't allow it): pobb.in, pastebin, poe.ninja, maxroll, poedb, rentry. Only those hosts (an allowlist). Members only: each call checks the Supabase sign-in and `is_member()`. A User-Agent naming Lioneye. Responses are capped at 4.5 MB (<https://vercel.com/docs/functions/limitations>), well above a PoB code. Never GGG's sites |
| Browser direct | Each browser | RePoE data (its host already allows browsers; `base_items.json` is 8.3 MB, over the function cap) and anything else whose host allows it |
| Database, sign-in, live channels, files | Supabase (QuadTens project) | Google sign-in, tables (section 3), private live channels (section 7), storage for large job inputs (section 6), the member removal function (section 4) |
| Exe | Each person's PC | Reads Client.txt and stores its lines; the in-game bar; PoB calculations; `lioneye://` actions (section 5); the PoB file watch; poe.ninja live characters, its sign-in window and character lists; character info from the log; GGG's trade data lists; updates. Serves `127.0.0.1:6754` for the in-game bar's page and assets (`overlay.html`) and the sign-in return address, but no longer serves the guide |

**Why GGG's data stays on the exe:** the trade site's `/api/trade/data/*` lists are
undocumented endpoints. GGG's developer docs require a registered client in the
User-Agent, aren't taking new registrations, and treat undocumented endpoints as against
the Terms of Use (<https://www.pathofexile.com/developer/docs>). Today each PC fetches
them itself (`log-api/src/web_data.rs`); keep it that way. Add a contact (the repo's
issues page) to that User-Agent, which has none today (`web_data.rs:18`).

## 3. Data

Tables, all with row-level security. Membership is checked with an `is_member()` function
(security definer) so the rules on `members` don't check `members` in a loop.

| Table | Holds | Who can read | Who can write |
|---|---|---|---|
| `members` | Approved Google emails, admin flag | Admins only | Admins only |
| `profiles` | Display name | Members | The person |
| `settings` | Private per-person settings (PoE account name, live character, layout) | The person | The person |
| `builds` | Title, notes, owner, current version | Members | Members edit title, notes and current version; the owner can't be changed (trigger); the current version must belong to the build; the owner and admins delete |
| `versions` | The build's current version, plus one more while it calculates: the PoB code, a hash of it, who made it | Members | Members add rows; who made it is set from the signed-in person and can't be changed. The older version and its results are deleted when the new one finishes |
| `results` | PoB results per version, loadout, main skill, part and minion: stats, tree extras, Build health, the PoB version and result format that made them | Members | Only the exe of the person who made that version |
| `searches` | Saved trade searches per build or on their own | Members | Members |
| `progress` | Campaign progress, route options, chosen build and loadout, act, zone and level, the last log line handled, per person and character | Members | The person |
| `loglines` | Client.txt lines per person, numbered, kept a few days | The person | The person's exe |
| `devices` | Each signed-in exe: name, last seen, Lioneye and PoB version, what it supports, per-PC settings (game log, browser) | The person | The person's exe |
| `jobs` | Calculation requests and their status (section 6) | The person | The person and their exe |
| `gamedata` | GGG's trade data lists, newest copy | Members | Members' exes, through a function that checks the shape and size |
| `releases` | The latest Lioneye release: version, PoB version, result format, minimum exe version | Members | The release script (section 10) |
| League page and atlas tables | Added in section 12, step 4 | Members | Members |

Members see each other's display names from `profiles`, never emails.

Results point at a version, and a version's code never changes, so a result always
matches the exact code that was calculated.

**Storage (large job inputs):** a bucket with a folder per person; only that person and
their exe read or write it. Files are capped (about 50 MB) and deleted when the job
finishes; a daily clean-up removes leftovers.

**Clean-up jobs:** a daily scheduled job deletes `loglines` older than a few days,
finished `jobs`, and Storage leftovers.

Table names are single words so they need no hyphens or underscores. Migration files keep
hyphenated names.

## 4. Sign-in and security

**Keeping strangers out (two layers):**

1. **At sign-up:** Supabase's before-user-created hook (available on the free plan,
   <https://supabase.com/docs/guides/auth/auth-hooks>) rejects any Google account not on
   the `members` list. Every other sign-in method is turned off. The hook only runs when
   an account is created, so step 2 of the build deletes QuadTens' existing accounts.
2. **On every row, channel and function:** each table, live channel and Vercel function
   only answers to members (`is_member()`). A stranger who gets an account sees an empty
   app.

**Removing a member** deletes their account, their builds (including shared builds they
own), their versions, results, progress, settings, devices and stored files. Deleting an
account needs Supabase's admin key, so it runs in a Supabase function only admins can
call, or by hand in the Supabase dashboard. The admin key never goes in the web app, the
exe or the repo. Their open sessions lose access within the token lifetime (below).

**Live channels:**

- Private channels only. Turn off **Allow public access** in Supabase's Realtime
  settings, or anyone with the site's public key can use public channels
  (<https://supabase.com/docs/guides/realtime/authorization>).
- Channel access is checked when a connection joins and cached until the sign-in token
  expires. Set a short token lifetime (about 10 minutes) so a removed member loses access
  quickly. Every client (browser and exe) must send the renewed token on the open channel
  each time it refreshes, or it's disconnected when the old one expires.
- Channel rules cover broadcast and presence. Database change notices follow the tables'
  own rules.

**Showing friends' content:** titles, notes, PoB notes and names are shown as plain text,
never as HTML. Vercel sends a strict Content Security Policy.

The web app's files are public, as every static site's are; without data they're only a
sign-in screen.

**How the exe signs in:**

1. In Lioneye, **Sign in** opens the person's normal browser on Google (Supabase's PKCE
   sign-in). They're usually already signed in, so it's one click.
2. Supabase returns to the exe's own address (`http://127.0.0.1:6754/...`). That address
   goes in Supabase's allowed return addresses only; Google's settings keep only
   Supabase's own callback. Supabase's docs show `localhost` patterns, not `127.0.0.1`,
   and `--address` can change the port: step 1 proves which form works.
3. The exe now holds a normal Supabase session for that person. It stores the session
   with Windows' DPAPI (as the update signing key already is) and renews it on its own.
4. Signing out in Lioneye, or ending sessions on the site, stops it.

The exe acts as that person, so the same row rules apply. Nothing can prove data came
from the genuine exe, and nothing needs to: it comes from an approved person, limited to
their own rows.

**Rejected:** a certificate or key built into the exe (anyone can extract it, it can't be
revoked per person, and the server can't tell who sent the data); a link code shown in the
exe (works, but means building and maintaining our own token system).

## 5. Actions on the PC (`lioneye://` links)

Today Open file, Edit PoB, Save to PoB and installing updates only accept requests from
the guide on the same PC (`log-api/src/pob-routes.rs:39-41`, `this_pc`). The web app keeps
that rule with app links, the way Zoom (`zoommtg://`), VS Code and Steam (`steam://`) do:
the page opens a `lioneye://` link, and the browser hands it straight to the exe on that
PC. The browser asks "Open Lioneye?" the first time. These actions never go through
Supabase, so a phone, another PC or a stolen session can't trigger them.

- **Registering:** the exe registers `lioneye://` for the current Windows user on first
  start (no admin rights needed) and re-registers if its path changes.
- **The actions:**

| Link | What the exe does |
|---|---|
| `lioneye://open-file` | Shows its own file dialog (starting in the builds folder), uploads the build as the signed-in person and follows the file's saves. Replaces the guide's builds-folder list |
| `lioneye://edit-pob?build=<id>` | Opens PoB on the file this PC follows for that build; for a build with no file here, fetches it as the signed-in person and saves it first (as Save to PoB) |
| `lioneye://save-pob?build=<id>` | Fetches the build as the signed-in person and saves it in the builds folder under a name the exe picks |
| `lioneye://game-log` | Shows its own dialog to pick Client.txt |
| `lioneye://ninja-sign-in` | Opens the poe.ninja sign-in window |
| `lioneye://ninja-refresh` | Refreshes the poe.ninja character list; the exe uploads it to `settings` |

- **Any website can open a `lioneye://` link,** so links carry only an action and a build
  id, never a file path, code or address. Every action either opens a dialog or window
  the person completes themselves, or acts on a build the exe fetches as its signed-in
  person. Nothing is written without the person seeing it.
- **Over Supabase instead:** log lines and bar presses (exe → browser), the bar's
  tooltips (browser → exe) and calculation jobs. Calculations are the only thing another
  of the person's sessions can start, and they only run PoB (section 6).
- **Which PC:** when the exe opens the guide it adds its device id to the address; the tab
  keeps it, so tooltips and bar presses go to that PC's exe, not the person's other PCs.
- **Updates and the update check** stay in the exe and the tray; nothing in the web app
  starts an install.
- **Character info** (passives and level from the log, today `/api/character` and the
  log scan) is read by the exe and uploaded to `progress` without being asked.

## 6. PoB calculations

**Rule:** an exe never calculates unattended on input someone else made. It calculates:

- versions its own person made (import, saves in PoB, pasted codes, **Recalculate**),
  including recalculating them when they're Outdated
- requests its own person made (Config changes, Compare), on any build

**Importing:**

1. **Import** in the web app is enabled only while the person's exe is online
   (presence) and supports the web app's current format (section 10). Otherwise it shows
   **PC offline** or **Update**.
2. A build link is fetched by a Vercel function. The browser saves the build, its first
   version and a `jobs` row, marked **Calculating**. The stats PoB saved inside the code
   show at once as a placeholder.
3. The person's exe takes the job (claimed in the database so only one exe runs it, if
   they have two PCs signed in).
4. It calculates the default loadout and main skill first and uploads them, so the page
   fills in within seconds. Then every other loadout, main skill, part and minion in the
   background; the page updates as each one lands.
5. Friends see every stored result. They never need the exe to view a build.

**What needs an exe and whose:**

| Action | Who calculates |
|---|---|
| Import a build | The importer's exe |
| Change a build's code (a save in PoB on a followed file, Open file, a pasted code) | The exe of the person making the change; it becomes the build's new version. Without their exe online, code changes show **PC offline** |
| **Recalculate** an Outdated build | The viewer's exe; it becomes a new version made by the viewer (the owner stays the same) |
| Edit title or notes | Nobody |
| View a build, switch loadouts and skills | Nobody (stored results) |
| Change Config, Compare, a poe.ninja live character | The viewer's own exe. Without it these show **PC offline** |

**Only the latest version is kept.** A new version calculates alongside the current one,
so friends keep seeing numbers; when it finishes it becomes current and the old version
and its results are deleted. A save in PoB that doesn't change the code (same hash) makes
no new version. Saves that arrive while a version is still calculating replace it rather
than queuing behind it.

**Moving data between browser and exe:** live change notices are cut off above 1 MB, and
Compare's requests reach 32 MB today (`server.rs`). So jobs carry references, not
payloads:

- a job names versions or codes; small inputs sit in the job row
- large inputs (Compare's ad hoc builds) go in a Storage file (section 3), deleted when
  the job finishes
- the exe writes results to `results` (or the job's own result row), and the notice only
  says the job is done

**Outdated:** each result stores the PoB version and the result format (what
`log-api/src/pob-host.lua` sends) that made it. A result is **Outdated** when either is
older than the latest release's (`releases`). The exe of the person who made that version
recalculates it the next time it's online and updated; anyone else can **Recalculate**.
An exe never overwrites a result made by a newer PoB or format.

**Size:** only the latest version is kept, but every loadout, skill, part and minion is
stored. Step 1 measures a large build's total to confirm the free 500 MB fits the group.

**Later, only if friends want it:** PoB in the browser as WebAssembly (as pob.cool does),
so Config and Compare work without an exe. Check pob-web's license first.

## 7. Live updates

The exe passes log lines along (chat is already filtered out, `log-api/src/watcher.rs`);
the guide works out route position, ticks and level
(`web/src/components/AutoProgress/index.tsx`), and computes the in-game bar's tooltips and
settings and sends them to the exe (`tip:*`, `overlay:` messages). Both directions go over
the person's private channel.

- **Exe → browser:**
  - each log line goes on the channel at once, for the live guide
  - lines are also saved to `loglines` in batches every few seconds, numbered
  - the guide stores the number of the last line it handled in `progress`, with the act,
    zone and level friends see
  - when the guide opens or reconnects, it replays the lines it missed, then goes live
  - in-game bar button presses travel the same way; the guide switches panel but the tab
    isn't brought to the front (a browser won't let the exe do that)
- **Browser → exe:** the bar's tooltips (`tip:gems`, `tip:campaign`, `tip:tree`,
  `tip:gear`, `tip:loadout`) and bar settings (`overlay:`), addressed to the PC's device
  id. Notes tips can reach 60 KB, under the free plan's 256 KB message cap
  (<https://supabase.com/docs/guides/realtime/limits>).
- **Presence:** each signed-in exe announces itself on the channel with its device id,
  Lioneye and PoB versions and what it supports. The web app uses this for **PC
  offline**, **Update** and to pick which exe gets a job.
- **Background tab:** browsers slow timers in hidden tabs (the game usually covers the
  guide), and the live connection can drop without notice. The browser runs its live
  connection in a web worker with a heartbeat check and reconnects, then replays from
  `loglines`
  (<https://supabase.com/docs/guides/troubleshooting/realtime-handling-silent-disconnections-in-backgrounded-applications-592794>).
  Edge's sleeping tabs can unload the tab; the guide asks the person to exclude
  quadtens.com once. Step 1 tests this with the game running.
- **Guide tab closed:** the exe keeps saving lines, and the bar keeps its last tooltips.
  The guide catches up from `loglines` when it opens.
- **Supabase down or paused:** the exe keeps the lines on the PC and uploads them when
  the connection returns; the guide then replays them.

## 8. Free tier limits

- **Vercel Hobby:** non-commercial use only, which a friends group is. Function responses
  up to 4.5 MB.
- **Supabase Free:**
  - two active free projects across all of Andy's organizations; the All-in Blind league
    app and QuadTens use both, so there's no slot for a separate test project (step 1
    uses QuadTens itself)
  - pauses after 7 days with no activity. Between leagues Andy restores it in the
    dashboard; a paused project can be restored for a year
    (<https://supabase.com/docs/guides/platform/free-project-pausing>)
  - roughly 500 MB database, 1 GB file storage, 5 GB data transfer a month, 200 live
    connections at once, 2 million live messages a month and 256 KB per message (check
    current numbers on Supabase's pricing page). Compare through the database uses the
    transfer quota; step 1 measures it.
- **Google sign-in:** the existing Google OAuth client can be reused; Google keeps only
  Supabase's callback as its return address. Supabase's site address becomes
  `https://quadtens.com`.

## 9. Moving off the desktop-only setup

- **Saved settings:** the guide keeps about 20 settings in browser storage (pob-code,
  pob-file, active-edge, required-gems, main-skill, compare-sides, trade-options,
  live-character and more). Before building, list each one and give it a home:
  - private per person (`settings`), visible per person (`progress`)
  - per PC (`devices`; `pob-file` is a path on one PC)
  - shared (`builds`, `searches`)
  - or browser only (layout, folded panels)
- **Sign-in storage:** the guide clears all browser storage in three places
  (`state/saved-state.ts`, `components/AutoProgress/index.tsx`,
  `components/ErrorFallback/index.tsx`). Change these to clear only the guide's own keys,
  and give the Supabase session its own storage key, so a reset doesn't sign anyone out.
- **Progress and the imported build:** on first sign-in, the exe uploads them once from
  its own `state.json`. Not the local guide: its `storageSnapshot` copies every browser
  key into `state.json` (`state/saved-state.ts:108-117`), which would include a Supabase
  session; exclude the session key from it as well.
- **Atlas plans:** the old GitHub Pages planner gets **Export**; the new one **Import**.
- **Both guides during the move:** until step 9 of section 12, the exe keeps serving the
  local guide as today. Every exe release in between must still work with the local
  guide, and the same `web/` source must build both ways (`build` for the web,
  `build:desktop` for the exe). The web app features stay off in the exe until the person
  signs in. At step 9 the local guide retires and sign-in is required.
- **Upstream merges:** the web app is the same `web/` code; sign-in, the database and
  live channels sit in new files so upstream files change as little as possible.

## 10. Web app and exe versions

Every push to `main` goes live, but exes change only when a release is published and
installed. Most web changes don't need a new exe. For the ones that do:

- **`releases`** holds the latest release's version, PoB version and result format, and
  the **minimum exe version**. The release script (the existing publish step) writes it;
  Andy's OK on the release covers it.
- **The exe checks the minimum** on start and every few hours. Below it, the exe
  installs the update on start (as every update does) or, if already running, the tray
  shows **Update** and the web app blocks import, calculations and live tracking for that
  exe with **Update**. Viewing still works.
- **Shipping a change that needs a new exe:**
  1. release the exe first, working with both the current and the coming web app
  2. then push the web change and raise the minimum
  This keeps the minimum from ever pointing at a version that isn't published.
- **What each exe supports:** the exe announces its version and features in presence.
  The web app turns features on per exe, so a web change that needs a newer exe can go
  live before everyone has updated; older exes just don't get that feature.
- **Tooltip format:** the bar's page is built into the exe (`log-api/src/server.rs:29`)
  and today matches the guide by a build fingerprint (`server.rs:77-89`). The tooltip
  messages get a format version; the bar ignores fields it doesn't know, and a breaking
  change raises the minimum.
- **Result format:** a change to what `pob-host.lua` sends raises the result format in
  `releases`, so stored results show **Outdated** and get recalculated.
- **Database changes** stay compatible with the previous exe release and are applied
  before the push that needs them.

## 11. Decided

| Question | Decision |
|---|---|
| Signed-out mode | None: sign-in required; the local guide retires |
| Who approves members | Andy only |
| Removing a member | Deletes their account, builds and progress |
| Friends see each other's progress | Yes: act, zone and level; log lines stay private |
| Who deletes a build | Its owner and admins |
| Actions on a PC | `lioneye://` links only, from a browser on that PC |
| Bar buttons | Switch the guide's panel; the tab isn't brought forward |
| Versions kept | Latest only (plus one while calculating) |
| What's calculated | Everything up front: every loadout, main skill, part and minion |
| Outdated builds | Recalculated by the version's maker, or **Recalculate** by any viewer |
| Which PoB version is current | The one in the latest Lioneye release, plus the result format |
| Exe below the minimum version | Exe features blocked, **Update** shown; viewing works |
| Exe updates | Installed on start; **Update** in the tray by hand |
| Web changes that need a new exe | Exe released first, then the web change and a raised minimum |
| How Compare reaches the exe | Through the database (job rows, Storage for large inputs) |
| GGG trade lists | Fetched by any member's exe, checked before they're stored |
| Keep Supabase awake | No; restore by hand when a league starts |
| League page and atlas planner | Move into the web app; atlas plans by Export and Import |
| Address | quadtens.com |
| Deploys | Every push to `main` goes live |
| Outside data | Vercel functions for build links; RePoE from the browser; GGG's lists from the exe |

## 12. Order of work

1. **Prove the risky parts first,** in the QuadTens projects. Andy approved replacing
   what's on QuadTens (Vercel and Supabase) with the tests; there's no free slot for a
   separate project. The tests:
   - the exe's PKCE sign-in returning to `127.0.0.1` (or `localhost`), from Rust
   - Supabase live channels from Rust (no official Rust client; check a community crate
     or the channel protocol directly), including sending the renewed token
   - the before-user-created hook, and private channels with public access off
   - `lioneye://` registration and the browser's first-time prompt in Edge and Chrome
   - the live connection in a hidden tab behind the game, and Edge's sleeping tabs
   - the Vercel build of `web/`, including the tree and atlas data the exe's workflow
     generates today (`.github/workflows/desktop.yml:41-45`)
   - the Vercel functions against pobb.in and poe.ninja (bot checks on Vercel's servers)
   - a large build's stored results (everything up front) and a Compare round trip
     through the database (30-75 calculations): time and transfer
   **Go or stop:** Andy reviews the results and decides whether to build the web app.
2. **Empty QuadTens again:** clear the Vercel project, and in Supabase delete the tables,
   access rules, functions, stored files and every account left from step 1. Map the
   saved settings (section 9).
3. **Web app, no exe:** deploy `web/` to quadtens.com, Google sign-in, the members check,
   tables and row rules, the storage fixes, the Vercel functions. Builds and trade
   searches shared, stats from the saved code only. **Gate:** an approved second account
   and an unapproved third; the third must see nothing and call no function.
4. **League page and atlas planner:** move `strats/` and the atlas planner into the web
   app behind sign-in; friends add builds, trade searches and atlas trees directly;
   Export on the old planner, Import on the new. This replaces the "update strats" GitHub
   Pages flow.
5. **Exe sign-in and actions:** PKCE sign-in, the session in DPAPI, devices, presence,
   `lioneye://` actions, install on start, the minimum version check, trade data uploads,
   character info uploads. **Gate:** the unapproved account can't start anything on any
   PC.
6. **Calculations:** versions, jobs, Storage for large inputs, the exe calculating and
   uploading results, **Outdated** and **Recalculate**, member removal.
7. **Live game events:** log lines and replay, the in-game bar both ways, friends'
   progress, moving existing progress.
8. **Normal browser by default.**
9. **Sign-in required;** the local guide retires.
10. **Verification:**
    - a verifier subagent against this plan
    - a separate code reviewer
    - the UI copy check
    - the end-to-end test with the approved and unapproved accounts again, on the
      finished app
