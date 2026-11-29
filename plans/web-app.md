# Web app: Lioneye in the browser, with friends

Lioneye becomes a private web app at quadtens.com (Vercel and Supabase) that runs in each
person's normal browser. Only approved Google accounts can use it. Friends share builds,
trade searches, the League page and atlas trees in one group. A new exe, made for the web
app, stays as a tray helper: it reads the game log, runs the in-game bar, does the Path
of Building (PoB) calculations, fetches GGG's data, and handles everything on the PC's
own files.

Status: plan, 2026-11-29, revised after three reviews and Andy's decisions. Not started.
All decisions are settled (section 11).

Replaces the earlier League page contributions and shared atlas trees plans (deleted
2026-11-29). The League page and atlas planner move into the web app and use its
database (section 12, step 4).

## 1. Decisions

- **Hosting:** the existing QuadTens Vercel project and QuadTens Supabase project
  (kobayashi-maru-1's accounts, free tiers). QuadTens is retired; its app and data aren't
  kept. They're replaced first by the step 1 tests, then by the web app. The All-in Blind
  league app is not touched.
- **Address:** quadtens.com, which already points at the Vercel project.
- **Clean cutover:** a new exe made for the web app, downloaded separately. It has no
  local guide and requires sign-in. Current exes aren't updated into it; they stay on
  their last version and keep working as today. Everyone starts fresh on the web app: no
  progress or build is carried over.
- **Deploys:** the Vercel project deploys from the lioneye repo's `main`; every push goes
  live at once. Exe releases still wait for Andy's OK. Section 10 covers how the two stay
  compatible.
- **Who can use it:** approved Google accounts only. Not a public site.
- **Admin:** Andy is the only admin and the only one who approves members. Admin work
  (removing members, release info) is done by hand in the Supabase dashboard; no admin
  key is stored anywhere. Removing a member deletes their account, their builds and their
  progress.
- **Sharing:** one friends group. Builds and trade searches are shared and anyone in the
  group can edit them; each build keeps a fixed owner. The owner and admins can delete a
  build. Each person's progress (character name, act, zone, level) is visible to the
  group; their log lines never leave their PC.
- **PC to web app:** the exe signs in as the person with Google (section 4). No
  certificate or key built into the exe.
- **Actions on a PC:** only through `lioneye://` links carrying a one-time token the
  exe gave that PC's guide tab (section 5). Save to PoB asks on the PC before writing.
  Nothing that touches files or starts programs goes through Supabase.
- **PoB:** calculations run on an exe, never on a server, and never unattended on input
  someone else made (section 6). Every loadout, main skill, part and minion is calculated
  up front. Only the latest version of each build is kept. Results are **Outdated** after
  any PoB or result-format change; viewers can **Recalculate** on their own exe once it
  has the latest release. A removed member's versions on others' builds stay, with no
  maker.
- **The exe is the progress engine:** route progress, ticks, level-ups, boss kills and
  every in-game bar tooltip (Campaign, Gems, Tree, Gear, Loadout) are worked out by the
  exe. The bar stays live with no guide tab open.
- **Rust everywhere for route logic:** route building and progress are rewritten in Rust
  as one shared library. The exe uses it natively; the browser runs the same library as
  WebAssembly to show the route. One copy, nothing written twice (section 7). The exe reads the person's route setup and build from Supabase (with a
  local copy) and writes progress back, so friends see it live too. The browser is a
  view of that progress (section 7). The bar's buttons switch the guide's panel; they
  don't bring the tab to the front.
- **Outside data:** GGG's trade data lists come only from the exe; any member's exe
  uploads them, checked. Build links and poe.ninja's unique art lists go through Vercel
  functions; RePoE is fetched by the browser directly (section 2).
- **League page and atlas planner:** everything moves behind sign-in, including the
  cheat sheets. The public GitHub Pages League page retires at the cutover. Atlas plans
  saved on the old planner move over with Export and Import.
- **Exe updates:** the new exe installs a signed update on its own when it starts, and
  the tray keeps **Update** for installing by hand.
- **Compare and Config:** large requests reach the person's own exe through the
  database.
- **Database changes** are applied straight to the live project, by hand, after an
  export (section 10).
- **Pausing:** the free Supabase project is allowed to pause; Andy restores it by hand
  when a league starts.

## 2. The parts

| Part | Runs on | Does |
|---|---|---|
| Web app | Vercel (quadtens.com) | The guide, builds, trade lists, compare, settings, the League page and atlas planner. The existing `web/` app (React + Vite), deployed as static files. Not ported to Next.js, so upstream merges stay easy. Route building runs as the shared Rust library compiled to WebAssembly (section 7). The static files are public; all content comes from the database after sign-in |
| Vercel functions | Vercel | Fetch what the browser can't (the sites don't allow it): build links (pobb.in, pastebin, poe.ninja, maxroll, poedb, rentry) and poe.ninja's unique art lists (today `log-api/src/web_data.rs:20-27`), cached. Only those hosts (an allowlist), and redirects off the allowlist are refused; today's upstream proxy is open (`web/src/utility/index.tsx:161`). Members only: each call checks the Supabase sign-in and `is_member()`. A User-Agent naming Lioneye. Responses up to 4.5 MB (<https://vercel.com/docs/functions/limitations>). Never GGG's sites. Vercel holds only the public Supabase key, never an admin key (`npm ci` install scripts run there) |
| Browser direct | Each browser | RePoE data (its host already allows browsers; `base_items.json` is 8.3 MB, over the function cap) and anything else whose host allows it |
| Database, sign-in, live channels, files | Supabase (QuadTens project) | Google sign-in, tables (section 3), private live channels (section 7), storage for large job inputs (section 6), scheduled clean-up (section 3) |
| Exe | Each person's PC | Reads Client.txt; works out route progress and the in-game bar's tooltips (Rust port of the guide's logic); the in-game bar; PoB calculations; `lioneye://` actions (section 5); the PoB file watch; poe.ninja live characters, its sign-in window and character lists; character info from the log; GGG's trade data lists; updates. Serves `127.0.0.1:6754` for the in-game bar's page and assets (`overlay.html`) and the sign-in return address. No guide |

**Why GGG's data stays on the exe:** the trade site's `/api/trade/data/*` lists are
undocumented endpoints. GGG's developer docs require a registered client in the
User-Agent, aren't taking new registrations, and treat undocumented endpoints as against
the Terms of Use (<https://www.pathofexile.com/developer/docs>). Today each PC fetches
them itself (`log-api/src/web_data.rs`); keep it that way. Add a contact (the repo's
issues page) to that User-Agent, which has none today (`web_data.rs:18`).

## 3. Data

Tables, all with row-level security. Membership is checked with an `is_member()` function
(security definer) so the rules on `members` don't check `members` in a loop.

**Membership is tied to the account id, not the email.** The sign-up hook matches the
Google email to an approved row and stores the new account's id on it; from then on
`is_member()` and the admin check compare `auth.uid()` with that id. Nothing reads
`user_metadata`, so changing an email can't grant access. Every function's EXECUTE is
revoked from `anon` and `public` unless it's meant for them.

| Table | Holds | Who can read | Who can write |
|---|---|---|---|
| `members` | Approved Google email, account id, admin flag | Admins only | Admins only (by hand in the dashboard) |
| `profiles` | Display name | Members | The person |
| `settings` | Private per-person settings (PoE account name, live character, layout) | The person | The person |
| `builds` | Title, notes, owner, current version | Members | Members edit title and notes; the owner can't be changed (trigger); the current version changes only through `finish_version()`; the owner and admins delete |
| `versions` | The build's current version, plus one more while it calculates: the PoB code (size-capped), a hash of it, who made it (empty if they were removed) | Members | Members add rows; who made it is set from the signed-in person and can't be changed |
| `results` | PoB results per version, loadout, main skill, part and minion (size-capped): stats, tree extras, Build health, the PoB version and result format that made them | Members | Only the exe of the person who made that version |
| `searches` | Saved trade searches per build or on their own | Members | Members |
| `progress` | Campaign progress (ticked steps), route options, chosen build and loadout, character name, act, zone and level, and a version number, per person and character | Members | The person (their exe and their tabs; a write must carry the version it read, so neither overwrites the other) |
| `devices` | Each signed-in exe: name, last seen, Lioneye and PoB version, what it supports. Display only; the exe never reads it back | The person | The person's exe |
| `jobs` | Calculation requests, their status, who claimed them and until when (section 6) | The person | The person and their exe |
| `gamedata` | GGG's trade data lists, newest copy | Members | Members' exes, through a function that checks the shape and size |
| `releases` | The latest Lioneye release: version, PoB version, result format, minimum exe version | Members | Andy, by hand in the dashboard (section 10) |
| `league` | The League page: cheat sheets, builds, trade searches, atlas trees (section 12, step 4) | Members | Members; the cheat sheets by Andy |
| `atlas` | Saved atlas plans per person, and shared ones | Members (shared), the person (own) | The person |

**Per-PC settings** (game log, browser) stay in the exe's own `settings.json`
(`log-api/src/app-settings.rs`), not in the database, so a stolen browser session can't
change what an exe reads.

Members see each other's display names from `profiles`, never emails.

Results point at a version, and a version's code never changes, so a result always
matches the exact code that was calculated.

**Finishing a version** goes through one security-definer function, `finish_version()`.
It checks the caller made the pending version, makes it current, and deletes the old
version and its results, even when someone else made them. A pending version replaced by
a newer save goes the same way.

**Storage (large job inputs):** a bucket with a folder per person; only that person and
their exe read or write it. Files are capped (about 50 MB) and deleted when the job
finishes.

**Clean-up:** a daily scheduled job (Supabase Cron) deletes finished and expired `jobs`
and versions left without a build. Stored files can't
be deleted with SQL (that leaves the file behind,
<https://supabase.com/docs/guides/storage/management/delete-objects>), so the same
schedule calls a small Supabase function that removes leftover files through the Storage
API (<https://supabase.com/docs/guides/cron>).

Table names are single words so they need no hyphens or underscores. Migration files keep
hyphenated names.

## 4. Sign-in and security

**Keeping strangers out (two layers):**

1. **At sign-up:** Supabase's before-user-created hook (available on the free plan,
   <https://supabase.com/docs/guides/auth/auth-hooks>) rejects any Google account not on
   the `members` list and binds the account id (section 3). Every other sign-in method
   is turned off. The hook only runs when an account is created, so step 2 of the build
   deletes every existing account.
2. **On every row, channel and function:** each table, live channel and Vercel function
   only answers to members (`is_member()`). A stranger who gets an account sees an empty
   app.

**Google's sign-in screen** must be published (not in Testing mode), or only listed test
users can sign in. Step 1 checks it.

**Removing a member** is done by hand in the Supabase dashboard, in this order, because
Supabase won't delete an account that still owns stored files and a deleted account's
token stays valid until it expires
(<https://supabase.com/docs/guides/auth/managing-user-data>):

1. Remove them from `members`. Database access stops at once; live channels stop
   within the token lifetime (below).
2. Delete their Storage folder.
3. Run `remove_member()` in the SQL editor. It:
   - deletes the builds they own, with those builds' versions, results and searches
   - clears the maker on their versions of other people's builds (those stay, and anyone
     can **Recalculate** them)
   - deletes their progress, settings, devices and jobs
4. Delete their account under Authentication.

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

**Showing friends' content:** titles, notes, PoB notes, names and cheat sheets are shown
as plain text (or a safe subset rendered by the app), never as raw HTML. Vercel sends a
strict Content Security Policy.

**How the exe signs in:**

1. In Lioneye, **Sign in** opens the person's normal browser on Google (Supabase's PKCE
   sign-in). They're usually already signed in, so it's one click.
2. Supabase returns to the exe. Supabase's docs show `localhost` patterns and custom
   schemes, not `127.0.0.1` (<https://supabase.com/docs/guides/auth/redirect-urls>), and an
   address not on the list sends the code to quadtens.com instead. Step 1 tries
   `http://127.0.0.1:6754/...` first (RFC 8252 prefers the IP address), then
   `http://localhost:6754/...`. No custom-scheme return (`lioneye://`): any program on
   the PC can register a scheme, which is why RFC 8252 prefers loopback. Google's
   settings keep only Supabase's own callback.
3. The exe sends a random `state` value with the sign-in and accepts only the return
   that carries it back. The return path works once, then closes. PKCE means a sign-in
   code caught by another program (for example one that took port 6754 first) can't be
   used without the exe's secret verifier.
4. The exe now holds a normal Supabase session for that person. It stores the session
   with Windows' DPAPI (as the update signing key already is), with app-specific extra
   entropy so a default DPAPI call by another program running as the person can't read
   it. This raises the bar; like every desktop app's stored sign-in, it doesn't stop
   malware already running as that person. The exe renews the session on its own.
5. **Refresh token rotation** stays on in Supabase (the default), with reuse detection:
   a copied refresh token dies the first time either copy is used. Ending sessions after
   inactivity is likely a paid-plan feature, so on the free plan removing a member
   relies on deleting their account (above).
6. Signing out in Lioneye, or ending sessions on the site, stops it.

This is the standard for desktop apps signing in through a browser (RFC 8252: system
browser, loopback return, PKCE), the same as GitHub's `gh`, Azure's `az` and Google's
`gcloud`.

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
the page opens a `lioneye://` link, and the browser hands it to the exe on that PC. These
actions never go through Supabase.

**Getting a link to the running exe:** today the exe takes no link argument (an unknown
one ends in an error box, `log-api/src/main.rs:59-75`), and a second copy only opens the
guide (`main.rs:331-336`). So:

- The exe registers `"<path>\lioneye.exe" --link "%1"` for the current Windows user
  (no admin rights needed) on first start, and again if its path changes.
- With `--link`, the exe reads nothing else from its command line. It accepts only a
  known action, a build id (a UUID) and a token, all checked by pattern; anything else is
  dropped. Quotes or backslashes in a link can add command-line options
  (<https://learn.microsoft.com/en-us/previous-versions/windows/internet-explorer/ie-developer/platform-apis/aa767914(v=vs.85)>),
  so this strict parse is the defense.
- It hands the action to the running exe over a named pipe and exits. A link never
  starts a serving copy, opens a guide tab or changes the address. If Lioneye isn't
  running, the link does nothing.

**Any website can open a `lioneye://` link,** so the exe also requires:

- **A one-time token:** the exe sends a short-lived token to its own PC's guide tab over
  the person's private channel; each link must carry it, and each token works once. A
  link from any other page has no valid token and is ignored. **Accepted risk:** every
  session signed in as that person can hear the channel, so a stolen session could
  collect tokens; it would still need the person to open its page while their exe runs,
  and Save to PoB still asks on the PC. Considered instead: a secret passed to the tab in
  the address after `#` when the exe opens the guide (never sent to a server), which
  would stop that but limits PC actions to tabs Lioneye opened. Andy chose the channel
  token so any tab works.
- **A rate limit:** a few actions a minute at most.
- **A confirm on the PC for writing files:** Save to PoB (and Edit PoB on a build this
  PC doesn't follow, which saves it first) shows a small Lioneye window, **Save to PoB?**,
  with **Save** and **Cancel**, before writing anything.
- **An answer back:** the exe reports each action's outcome on the channel, so the page
  can show it (the browser can't tell whether a link opened anything).

The browser itself may ask "Open Lioneye?" every time unless the person ticks "Always
allow" for quadtens.com; step 1 checks Edge and Chrome.

| Link | What the exe does |
|---|---|
| `lioneye://open-file` | Shows its own file dialog (starting in the builds folder), uploads the build as the signed-in person and follows the file's saves. Replaces the guide's builds-folder list |
| `lioneye://edit-pob?build=<id>` | Opens PoB on the file this PC follows for that build; for a build with no file here, saves it first (with the confirm) |
| `lioneye://save-pob?build=<id>` | Fetches the build as the signed-in person; after the confirm, saves it in the builds folder under a name the exe picks |
| `lioneye://game-log` | Shows its own dialog to pick Client.txt |
| `lioneye://ninja-sign-in` | Opens the poe.ninja sign-in window |
| `lioneye://ninja-refresh` | Refreshes the poe.ninja character list; the exe uploads it to `settings` |

- **Over Supabase instead:** progress (section 7), bar presses and link tokens (exe →
  browser) and calculation jobs. Calculations are the only thing another of the
  person's sessions can start, and they only run PoB (section 6).
- **Which PC:** when the exe opens the guide it adds its device id to the address; the tab
  keeps it, so tokens and bar presses come from that PC's exe, and links go back to it.
- **A bar button with no guide tab open:** today it opens the guide
  (`log-api/src/server.rs:229-238`). The exe opens quadtens.com at that panel in the
  default browser.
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
3. The person's exe claims the job for a few minutes at a time and renews the claim while
   it works. If the exe dies, the claim runs out and another of their exes (or the same
   one, restarted) takes it.
4. It calculates the default loadout and main skill first and uploads them, so the page
   fills in within seconds. Then every other loadout, main skill, part and minion in the
   background; the page updates as each one lands.
5. Friends see every stored result. They never need the exe to view a build.

A version still **Calculating** after about 30 minutes is dropped, and the build keeps
its current version.

**What needs an exe and whose:**

| Action | Who calculates |
|---|---|
| Import a build | The importer's exe |
| Change a build's code (a save in PoB on a followed file, Open file, a pasted code) | The exe of the person making the change; it becomes the build's new version. Without their exe online, code changes show **PC offline** |
| **Recalculate** an Outdated build | The viewer's exe, once it has the latest release; it becomes a new version made by the viewer (the owner stays the same) |
| Edit title or notes | Nobody |
| View a build, switch loadouts and skills | Nobody (stored results) |
| Change Config, Compare, a poe.ninja live character | The viewer's own exe. Without it these show **PC offline** |

**Only the latest version is kept.** A new version calculates alongside the current one,
so friends keep seeing numbers; `finish_version()` then makes it current and deletes the
old one and its results. A save in PoB that doesn't change the code (same hash) makes no
new version. Saves that arrive while a version is still calculating replace it rather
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
`log-api/src/pob-host.lua` sends) that made it. A result is **Outdated** when either
differs from the latest release's (`releases`). This flags results as soon as a release's
info is entered, before anyone's exe has that PoB; they get recalculated as exes update
(the new exe updates on start).

- The exe of the person who made that version recalculates it once it has the latest
  release.
- **Recalculate** is offered only when the viewer's exe has the latest release, so the
  new result isn't Outdated again.
- A version whose maker was removed has no maker, so only **Recalculate** updates it.
- An exe never overwrites a result made by a newer PoB or format.

**Size:** only the latest version is kept, but every loadout, skill, part and minion is
stored. Step 1 measures a large build's total to confirm the free 500 MB fits the group.

**Later, only if friends want it:** PoB in the browser as WebAssembly (as pob.cool does),
so Config and Compare work without an exe. Check pob-web's license first.

## 7. Progress and live updates

Today the guide works out progress in TypeScript and sends the bar its tooltips
(`web/src/components/AutoProgress/index.tsx`; `state/route.ts`, `route-progress.ts`,
`auto-progress.ts`, `boss-kills.ts`, `level-lines.ts`, `gem-progress.ts`,
`character-level.ts`; the `tip:*` messages). With no guide open, the bar freezes and
level-ups and boss kills are lost (`log-api/src/watcher.rs:198` drops lines no page is
listening for). That logic is rewritten in Rust as one shared library (below), so the
exe does it all with no tab open.

**What the exe does:**

- Reads Client.txt (chat is already filtered out, `log-api/src/watcher.rs`) and, for each
  zone change, level-up and boss kill, moves the route position and ticks steps.
- Builds every bar tooltip itself: **Campaign** (next steps), **Gems**, **Tree**,
  **Gear** and **Loadout** (from the build's loadout for the current level and its PoB
  results).
- **Reads from Supabase:** the person's route options, chosen build and loadout, ticked
  steps, and the build's current version. It keeps a local copy, so it carries on when
  Supabase is down or paused.
- **Writes to Supabase:** `progress` on every step change and every few seconds
  otherwise, with the version check (section 3). The browser and friends see it through
  change notices.
- **Bar settings** come from the person's `settings` and the exe's own settings, not from
  the guide.
- **Log lines never leave the PC.**

**The browser is a view.** It shows `progress` live and renders the route. Manual
changes (ticking or unticking a step, route edits, picking a build or loadout) are
written to `progress`; the exe picks them up from the change notice and updates the bar.

**Over the person's private channel:**

- **Exe → browser:** bar button presses (the guide switches panel; the tab isn't brought
  to the front, which a browser won't let the exe do) and link tokens (section 5),
  addressed to the PC's device id.
- **Presence:** each signed-in exe announces itself with its device id, Lioneye and PoB
  versions and what it supports. The web app uses this for **PC offline**, **Update**
  and to pick which exe gets a job.

**What happens when:**

- **Guide tab closed:** nothing stops. The bar stays live and friends see progress.
- **Background tab:** browsers slow timers in hidden tabs, and the live connection can
  drop without notice
  (<https://supabase.com/docs/guides/troubleshooting/realtime-handling-silent-disconnections-in-backgrounded-applications-592794>).
  Only the view is affected: the browser reconnects with a heartbeat check and reloads
  `progress`. Edge's sleeping tabs only pause the view the same way.
- **Supabase down or paused:** the exe keeps progress and the bar going from its local
  copy and uploads when the connection returns. If the row changed meanwhile, it
  re-reads and re-applies its own changes on top.
- **Exe not running:** nothing follows the game, as today.

**One Rust library, two places:**

| Part | In the shared Rust library | Runs in |
|---|---|---|
| Route building: which steps exist for a build, gem steps, bandit, route options, step ids | Yes | The exe (native) and the browser (WebAssembly), so both always agree on steps |
| Progress: ticking from the log, level-ups, boss kills | Yes | The exe only; the browser shows `progress` |
| Bar tooltips: Campaign, Gems, Tree, Gear, Loadout | Yes | The exe only |
| Route text, areas, quests, gems (`common/data`) | No: data | Upstream's own TypeScript route parser (`common/route-processing`) turns it into JSON at build time; the exe and the WebAssembly library read the same JSON. `common/` stays untouched |
| The page itself (React) | No | The browser |

Most of the progress code is Lioneye's own (`auto-progress.ts`, `boss-kills.ts`,
`level-lines.ts` and `character-level.ts` aren't in upstream). The upstream part is route
building (`state/route.ts`, `route-progress.ts`, `gem-progress.ts`).

**Keeping in step with upstream:**

- Upstream's TypeScript route files stay in the repo, unchanged and unused at runtime, as
  the reference. That keeps upstream merges clean.
- **Golden tests in CI** run the reference TypeScript and the Rust library on the same
  inputs (every route, sample builds, recorded Client.txt sessions) and fail on any
  difference in steps, ticks or tooltips. When an upstream merge changes route logic, the
  tests fail until the Rust library is updated, so nothing drifts silently.
- How often: since January 2025 upstream made 41 commits; 13 changed route data (no
  porting) and about 12 changed route logic (ported once into Rust).
- `upstream-watch.ps1` already flags upstream changes.

**Building it:** the WebAssembly build needs the Rust toolchain. CI builds it, and the
Vercel deploy uses CI's output, rather than installing Rust in Vercel's build. Step 1
checks this.

## 8. Free tier limits

- **Vercel Hobby:** non-commercial use only, which a friends group is. Function responses
  up to 4.5 MB.
- **Supabase Free:**
  - two active free projects across all of Andy's organizations; the All-in Blind league
    app and QuadTens use both, so step 1 runs in QuadTens itself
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

## 9. The cutover

- **A separate exe.** The updater in current exes installs `lioneye.zip` from the
  latest GitHub release (`log-api/src/update.rs:32,345-349`). The new exe ships under a
  different file name (for example `lioneye-web.zip`), so current exes find no update
  and stay on their last version. Step 1 checks that a current exe handles a release
  without `lioneye.zip` quietly. The README's download link changes to the new file.
- **Nothing carried over.** Everyone starts fresh: no progress, build or settings move
  from the old exe. Atlas plans are the exception, through Export and Import.
- **Saved settings:** the guide keeps about 20 settings in browser storage (pob-code,
  pob-file, active-edge, required-gems, main-skill, compare-sides, trade-options,
  live-character and more). For the web app, give each one a home:
  - private per person (`settings`), visible per person (`progress`)
  - per PC (the exe's `settings.json`; `pob-file` is a path on one PC)
  - shared (`builds`, `searches`)
  - or browser only (layout, folded panels)
- **Sign-in storage:** the guide clears all browser storage in three places
  (`state/saved-state.ts`, `components/AutoProgress/index.tsx`,
  `components/ErrorFallback/index.tsx`). Change these to clear only the guide's own keys,
  and give the Supabase session its own storage key, so a reset doesn't sign anyone out.
- **The old League page** on GitHub Pages retires at the cutover; its address points to
  quadtens.com. The "update strats" routine becomes writing the cheat sheet into
  `league`.
- **Way back:** until the cutover nothing changes for current exes, so stopping at any
  point before it leaves everyone on the old exe as today.
- **Upstream merges:** the web app is the same `web/` code; sign-in, the database and
  live channels sit in new files so upstream files change as little as possible.
  Upstream changes to route logic are ported once into the shared Rust library; golden
  tests catch any that are missed (section 7).

## 10. Web app and exe versions

Every push to `main` goes live, but exes change only when a release is published and
installed. Most web changes don't need a new exe. For the ones that do:

- **`releases`** holds the latest release's version, PoB version and result format, and
  the **minimum exe version**. Andy updates it by hand in the Supabase dashboard as part
  of publishing a release (added to the release steps in DESKTOP.md, which are run by
  hand today).
- **The exe checks the minimum** on start and every few hours. Below it, the exe
  installs the update on start (as every update does) or, if already running, the tray
  shows **Update** and the web app blocks import, calculations and live tracking for that
  exe with **Update**. Viewing still works.
- **Install on start** remembers a version that failed to install and doesn't retry it
  on every start (each try can wait up to 60 seconds, `log-api/src/update.rs:54`); it
  tries again when a newer release is out.
- **A bad release can't be pulled back,** because the updater only moves to higher
  versions (`update.rs:320`). The fix is always a new, higher release.
- **Shipping a change that needs a new exe:**
  1. release the exe first, working with both the current and the coming web app
  2. then push the web change and raise the minimum
  This keeps the minimum from ever pointing at a version that isn't published.
- **What each exe supports:** the exe announces its version and features in presence.
  The web app turns features on per exe, so a web change that needs a newer exe can go
  live before everyone has updated; older exes just don't get that feature.
- **Progress format:** the exe now builds the bar's tooltips itself, so the bar and its
  data always match. What the exe and the browser share is `progress`: its fields get a
  format version, both sides ignore fields they don't know, and a breaking change raises
  the minimum.
- **Result format:** a change to what `pob-host.lua` sends raises the result format in
  `releases`, so stored results show **Outdated** and get recalculated.
- **Open tabs after a deploy:** today a build fingerprint reloads the guide when the exe
  changes (`server.rs:77-89`). The web app checks its own deployed version when the tab
  regains focus and every few minutes; when it changed, it shows **New version** with
  **Reload**.
- **Database changes** are applied by Andy in the Supabase SQL editor, straight to the
  live project:
  - export the schema and data first (the free plan has no backups to restore from)
  - keep changes compatible with the previous exe release, and apply them before the
    push that needs them
  - prefer adding over renaming or dropping
- **Vercel previews** would use the live database, so preview deployments are turned
  off.

## 11. Decided

| Question | Decision |
|---|---|
| Signed-out mode | None: the new exe requires sign-in and has no local guide |
| Cutover | Clean: a separate download; current exes stay on their last version |
| Old progress and builds | Not carried over; atlas plans by Export and Import |
| Who approves members | Andy only |
| Admin work | By hand in the Supabase dashboard; no stored admin key |
| Removing a member | Deletes their account, builds and progress; their versions on others' builds stay with no maker |
| Friends see each other's progress | Yes: character name, act, zone and level; log lines never leave the PC |
| Who works out progress and the bar | The exe, with no tab needed; every bar tooltip kept live |
| Route logic | Rust everywhere: one shared library, native in the exe and WebAssembly in the browser; upstream's TypeScript kept as the golden-test reference |
| Who deletes a build | Its owner and admins |
| Actions on a PC | `lioneye://` links with a one-time token sent over the person's channel; Save to PoB confirms on the PC |
| Exe sign-in hardening | `state` check and one-time return, loopback only (no custom scheme), refresh token rotation on, DPAPI with app entropy |
| Bar buttons | Switch the guide's panel; the tab isn't brought forward |
| Versions kept | Latest only (plus one while calculating) |
| What's calculated | Everything up front: every loadout, main skill, part and minion |
| Outdated | Any PoB version or result format change from the latest release |
| Recalculate | By any viewer whose exe has the latest release |
| Exe below the minimum version | Exe features blocked, **Update** shown; viewing works |
| Exe updates | Installed on start; **Update** in the tray by hand |
| Web changes that need a new exe | Exe released first, then the web change and a raised minimum |
| How Compare reaches the exe | Through the database (job rows, Storage for large inputs) |
| GGG trade lists | Fetched by any member's exe, checked before they're stored |
| Database changes | Live only, by hand, after an export |
| Keep Supabase awake | No; restore by hand when a league starts |
| League page and atlas planner | Everything behind sign-in, including cheat sheets |
| Address | quadtens.com |
| Deploys | Every push to `main` goes live; previews off |
| Outside data | Vercel functions for build links and poe.ninja art; RePoE from the browser; GGG's lists from the exe |

## 12. Order of work

1. **Prove the risky parts first,** in the QuadTens projects. Andy approved replacing
   what's on QuadTens (Vercel and Supabase) with the tests; there's no free slot for a
   separate project. Each test has a target:

   | Test | Passes when |
   |---|---|
   | The exe's PKCE sign-in, from Rust | The `127.0.0.1` or `localhost` return works; a return without the right `state` is refused; the path answers once |
   | Live channels from Rust | Stays connected through three token renewals |
   | Sign-up hook, account-id binding | An unapproved Google account can't sign in; a member who changes their email gains nothing |
   | Private channels | With public access off, the public key alone can't join or read |
   | `lioneye://` registration | `--link` reaches the running exe over the pipe; a crafted link with quotes is dropped; Edge's and Chrome's prompt behavior noted |
   | Rust library, Act 1 slice | Route building and progress for Act 1 match the TypeScript in golden tests on two recorded sessions (steps, ticks, Campaign tooltip), both natively and as WebAssembly in the browser; built by CI and deployed to Vercel; time it took noted, to estimate the full port |
   | Supabase outage | With the exe's connection cut for 10 minutes, the bar stays live and progress uploads afterwards |
   | Hidden tab behind the game | The view catches up within seconds of the tab showing again |
   | Vercel build of `web/` | Builds with the tree and atlas data the exe's workflow generates today (`.github/workflows/desktop.yml:41-45`) |
   | Vercel functions | pobb.in and poe.ninja answer from Vercel's servers (no bot block) |
   | Full calculation of a large build | Under about 2 minutes and 2 MB stored |
   | Compare through the database (30-75 calculations) | Under about 30 seconds; transfer noted |
   | A current exe and a release without `lioneye.zip` | It offers no update and shows no error |
   | Google's sign-in screen | Published, not in Testing mode |

   **Go or stop:** Andy reviews the results and decides whether to build the web app.
2. **Empty QuadTens again:** clear the Vercel project, and in Supabase delete the tables,
   access rules, functions, stored files and every account left from step 1. Turn off
   Vercel preview deployments. Map the saved settings (section 9).
3. **Web app, no exe:** deploy `web/` to quadtens.com, Google sign-in, the members check,
   tables and row rules, the storage fixes, the Vercel functions, **New version**.
   Builds and trade searches shared, stats from the saved code only. **Gate:**
   - an unapproved Google account can't sign in
   - the public key alone reads and writes nothing: tables, functions, Storage, channels
   - a removed member's open session loses access within the token lifetime
4. **League page and atlas planner:** move the League page (cheat sheets, builds, trade
   searches, atlas trees) and our atlas planner into the web app behind sign-in, all
   from the database. The **Old** tab (an embedded third-party planner) is retired, not
   moved. **Export** on the GitHub Pages planner, **Import** in the web app.
5. **The new exe: sign-in and actions:** PKCE sign-in, the session in DPAPI, devices,
   presence, `lioneye://` actions with `--link`, the pipe, tokens, the rate limit and the
   Save to PoB confirm; install on start, the minimum version check, trade data uploads,
   character info uploads. **Gate:** every `lioneye://` link, opened from a page on
   another site, does nothing.
6. **Calculations:** versions, `finish_version()`, jobs with claims and timeouts, Storage
   for large inputs, the exe calculating and uploading results, **Outdated** and
   **Recalculate**, `remove_member()`, the clean-up schedule.
7. **The shared Rust library:** port route building, progress and the bar tooltips
   (section 7) with golden tests in CI against upstream's TypeScript; the WebAssembly
   build in the browser replacing the TypeScript route building at runtime; the exe's
   local copy for outages; `progress` with the version check; the browser as a view;
   friends' progress.
8. **Verification before the cutover:**
   - a verifier subagent against this plan
   - a separate code reviewer
   - the UI copy check
   - step 3's and step 5's gates again, on the finished app
   - a test evening with the approved second account playing alongside Andy
9. **Cutover:** publish the new exe as a separate download (`lioneye-web.zip`), update
   the README, retire the GitHub Pages League page, and send friends the link.
