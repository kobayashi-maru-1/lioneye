# Web app: Lioneye in the browser, with friends

Lioneye becomes a private web app at lioneye.dev (Vercel and Supabase) that runs in each
person's normal browser. Only approved Google accounts can use it. Friends see each
other's characters, builds and campaign progress, and share atlas trees, trade searches,
reference builds and more on the League page. Path of Building (PoB) calculations run in
the browser. A new, smaller exe stays as a tray helper: it reads the game log, runs the
in-game bar, keeps a hidden copy of the web app running so progress and the bar work with
no tab open, and handles everything on the PC's own files.

Status: plan, 2026-11-29, revised after fourteen reviews and Andy's decisions, then
simplified. Step 1 was signed off before the simplification. Not started. All decisions
are settled (section 11).

Replaces the earlier League page contributions and shared atlas trees plans (deleted
2026-11-29). The League page and atlas planner move into the web app and use its
database (section 12, step 4).

## 1. Decisions

- **Hosting:** a new `lioneye` Vercel project and a new `lioneye` Supabase project
  (kobayashi-maru-1's accounts, free tiers). QuadTens is retired: its Vercel project and
  Supabase project are deleted, and their app and data aren't kept; deleting the
  Supabase project frees the free slot the new one uses. The All-in Blind league app is
  not touched.
- **Address:** lioneye.dev (registered at Cloudflare; its DNS points at Vercel). GGG
  declined an OAuth client for it (2026-11), so nothing uses GGG's OAuth API.
- **Clean cutover:** a new exe made for the web app, downloaded separately. It has no
  visible local guide and requires sign-in. Current exes aren't updated into it; they
  stay on their last version and keep working as today. Everyone starts fresh: no
  progress or build is carried over.
- **Branches until the cutover:** the web app and the new exe are built on a `web`
  branch, which Vercel deploys; every change on `web` goes live (section 10). `main` is
  left alone: today's exe, its releases and GitHub Pages (the public League page and
  atlas planner) carry on from it exactly as now. At the cutover `web` becomes `main`.
  During step 1 Vercel deploys a throwaway `web-proto` branch instead. Exe releases still
  wait for Andy's OK.
- **Who can use it:** approved Google accounts only. Not a public site, except three
  static pages Google's brand verification requires: the home page (`/`: the app's
  name, purpose and **Sign in**), the privacy policy (`/privacy`) and the terms
  (`/terms`). Contact: admin@lioneye.dev. They expose no data. In the step 1 prototype
  the guide lives at `/guide.html` (it uses hash routing).
- **Admin:** Andy is the only admin and the only one who approves members. Admin work is
  done by hand in the Supabase dashboard; no admin key is stored anywhere. Removing a
  member is one step: deleting their account deletes everything they own.
- **What friends share:**
  - **Characters:** a section of the League page, separate from its reference builds,
    listing every member with every character they've played: each one's campaign
    progress and its build, imported from pathofexile.com by that player's exe (the
    character with the same name on their account, below). The character their Lioneye
    is following now is marked current and
    listed first, with when they last played. Friends can view a build read-only (stats,
    gear, skills, tree), copy its PoB code, compare it with their own build, and see its
    trade searches. A character's owner can **Remove** any of their characters from the
    list, the current one included; it comes back when it next becomes current (playing
    another character and coming back to it, or picking it). Members who don't run
    the exe add a character by pasting its PoB code or a build link.
    Characters from past leagues are folded under **Past leagues**. Only that player
    updates their characters (their exe), so with it not running they stay as last
    imported and show when they were last checked (**Updated**). A character without a
    build says why: **Not imported yet**, **Private or wrong name**, **Not found**,
    **No account set** or **pathofexile.com unreachable**.
  - **Campaign progress:** each player's character name, act, zone and level. Log lines
    never leave the PC.
  - **The League page** (section 13): atlas trees, trade searches, reference PoB builds,
    regex strings, and videos and links that every member adds.
  - A player's **guide builds** (what their own guide follows) are private.
- **PoB in the browser:** calculations run in a minimal, headless Web Worker: PoB
  Community's own Lua code and its headless wrapper on pob-web's Lua 5.2 WebAssembly
  build, with Lioneye's PoB bridge (section 6). Not pob-web's full runtime, which needs
  site-wide isolation headers. Build-link imports, pasted codes, Config, Compare and
  friends' characters work for every member, with or without the exe. The exe has no PoB of its
  own. PoB's files are served from lioneye.dev itself. Results are stored in a cache
  keyed by the PoB code's fingerprint and the engine revision, so a build already
  calculated opens at once, identical codes share results, and any engine change
  recalculates. The default loadout and main skill are calculated up front; other
  loadouts and skills on first view, then stored. A calculation that can't download
  timeless jewel data fails, stores nothing and is retried. **If step 1 shows browser PoB
  can't match today's results or speed, or the engine view (below) isn't reliable, the
  project stops.**
- **The exe runs the web app hidden:** the exe hosts the live web app in an invisible
  WebView2 window (the Edge engine in Windows), the **engine view**. It works out route
  progress, ticks, level-ups and boss kills, every in-game bar tooltip (Campaign, Gems,
  Tree, Gear, Loadout, Health, Notes) and PoB calculations for followed files, with no
  browser tab open. It's the same code as the site, so nothing is ported and it never
  disagrees with the site (section 7).
- **One PC at a time:** a person's exe runs the engine view on one PC at a time. Starting
  Lioneye on a second PC takes over, and the first one's engine view stops.
- **Progress per character:** one progress row per character. A new character starts at
  an "is now level 2" line shortly after entering The Twilight Strand; the person can
  also pick the character by hand in settings. Other names in the log (party members)
  are ignored. Which character is current is stored with the person's characters, where
  friends can read it. The bar's set picks
  (the ‹ › arrows on Tree, Gems and Gear) are stored with progress, so the bar and the
  guide show the same set.
- **Character builds come from the player's own exe,** imported from pathofexile.com
  the way Path of Building's account-name import does it (`Classes/ImportTab.lua`), from
  the player's PC, for the account name in that person's settings only. Nothing is
  fetched until they enter one. It needs the account's Characters tab public on
  pathofexile.com. The exe only fetches; the engine view parses the character list in
  TypeScript and its PoB worker turns a character's items and tree into a build with
  PoB's own import functions (section 6), so the exe still has no PoB. Why not poe.ninja
  or the server: poe.ninja moved character builds behind Cloudflare bot protection
  (2026-11: its old model address returns 404, the new `/api/protected/` one a block
  page), and GGG's character pages are undocumented endpoints, so Vercel never calls them
  (section 2). A character's build is the one with the same name on the person's account
  (names are unique per realm), and its league comes from GGG's list, so it's known at
  once. **Only characters whose name appeared in this PC's game log, or that the person
  picks by hand, get a row:** the account's other characters (old Standard ones among
  them) never fill the list, and it's a soft check that the account is theirs.

  **When it imports** (the engine view decides; the exe only fetches when asked):
  - the current character when Lioneye starts, and the list then to fill in leagues
  - the current character on a level-up, at most once every 3 minutes; a level-up inside
    that window is deferred, not dropped, so the last level-up of a burst still imports
  - one of the person's own characters on **Update** in the Characters section
  - nothing for removed characters, except the current one

  At endgame level-ups are hours apart, so gear changes show after the next level-up or
  **Update**. **One limiter in the exe** carries every request, one character at a time:
  GGG's character pages allow 15 requests a minute, 90 per 30 minutes and 180 per 2 hours
  per IP (`X-Rate-Limit-Ip`, `X-Rate-Limit-Ip-State`, measured 2026-11-29), shared with
  desktop PoB on the same PC, so the limiter stays under half of each rule and waits out
  `Retry-After` on a 429. **A new code is stored only when its fingerprint differs** from
  the stored one, so an unchanged character costs no recalculation and sends friends no
  change notice; **Updated** is the last successful check. A character imported before
  keeps its last build when an import fails. Nothing imports while the exe isn't
  running. Members without the exe, or with a private profile, paste a code or link
  instead; a pasted build stays until the first successful import replaces it. poe.ninja's
  unique item lists (the item art) still come through the Vercel function.
- **PC to web app:** the exe signs in as the person with Google through the system
  browser (section 4). No certificate or key built into the exe.
- **Actions on a PC:** only through `lioneye://` links carrying a one-time token (section
  5). Save to PoB asks on the PC before writing. Nothing that touches files or starts
  programs goes through Supabase.
- **Outside data:** GGG's trade data lists and each member's own characters come only
  from the exe; any member's exe uploads the trade lists, checked. Build links and
  poe.ninja's unique art lists go through one Vercel function; RePoE is fetched by the
  browser directly (section 2).
- **League page and atlas planner:** everything moves behind sign-in, including the
  cheat sheets. The public GitHub Pages League page and atlas planner stay up, frozen,
  for one league after the cutover (old exes frame them), then retire. Atlas plans
  saved on the old planner move over with Export and Import; the atlas planner's **Old**
  tab (an embedded third-party planner) is retired.
- **Exe updates:** the new exe installs a signed update on its own when it starts, and
  the tray keeps **Update** for installing by hand.
- **Database changes** are applied straight to the live project, by hand, after an
  export (section 10).
- **Pausing:** the free Supabase project is allowed to pause; Andy restores it by hand
  when a league starts.

## 2. The parts

| Part | Runs on | Does |
|---|---|---|
| Web app | Vercel (lioneye.dev) | The guide, Characters, trade lists, compare, settings, the League page and atlas planner. The existing `web/` app (React + Vite), deployed as static files from the `web` branch. Not ported to Next.js, so upstream merges stay easy. The static files are public; all content comes from the database after sign-in |
| PoB worker | Each browser and each engine view | A headless Web Worker running PoB Community on Lua 5.2 WebAssembly with Lioneye's PoB bridge (`log-api/src/pob-host.lua`). The worker script ships with the web app; its small WebAssembly runtime and PoB's files are served from lioneye.dev and cached by the browser (today's whole PoB bundle is 5.3 MB zipped, 46 MB unpacked, `log-api/pob/pob.zip`). Unloaded when idle |
| One Vercel function | Vercel | Fetches what the browser can't (the sites don't allow it): build links (pobb.in, pastebin, poe.ninja, maxroll, poedb, rentry) and poe.ninja's unique art lists (today `log-api/src/web_data.rs:20-27`), cached. An allowlist per host and path, and redirects off the allowlist are refused; today's upstream proxy is open (`web/src/utility/index.tsx:161`). Members only: each call checks the Supabase sign-in and `is_member()`. A User-Agent naming Lioneye. Responses up to 4.5 MB (<https://vercel.com/docs/functions/limitations>). Never GGG's sites |
| Browser direct | Each browser | RePoE data (its host already allows browsers; `base_items.json` is 8.3 MB, over the function cap) and anything else whose host allows it |
| Database, sign-in, live channels | Supabase (`lioneye` project) | Google sign-in, tables (section 3), private live channels (section 7) |
| Exe | Each person's PC | Reads Client.txt; hosts the engine view and passes it log lines; the in-game bar (fed by the engine view); `lioneye://` actions (section 5); a tray item for the game log; the PoB file watch; opening desktop PoB; importing the person's own characters from pathofexile.com (section 1); GGG's trade data lists; updates; the system-browser sign-in. Serves `127.0.0.1:6754` for the in-game bar's page and assets (`overlay.html`) and the sign-in return address. No PoB, no visible guide |

**Why GGG's data stays on the exe:** the trade site's `/api/trade/data/*` lists are
undocumented endpoints. GGG's developer docs require a registered client in the
User-Agent, aren't taking new registrations, and treat undocumented endpoints as against
the Terms of Use (<https://www.pathofexile.com/developer/docs>). Today each PC fetches
them itself (`log-api/src/web_data.rs`); keep it that way. Add a contact (the repo's
issues page) to that User-Agent, which has none today (`web_data.rs:18`).

**The character import and GGG's terms:** the import is the same kind of request
(`www.pathofexile.com/character-window/get-characters`, `get-items` and
`get-passive-skills`, plus `account/view-profile/<name>` once for the name's exact case).
GGG's docs say reverse-engineering endpoints outside their documentation is against the
Terms of Use (section 7i), and GGG declined an OAuth client, so there's no documented way
to do this. Path of Building doing the same is tolerance, not permission. So:

- it runs only on each player's PC, for the account name in their settings, when they
  play or press **Update**; never from Vercel. The exposure is that member's own IP and
  GGG account
- Lioneye sends its own User-Agent with a contact (the repo's issues page); never PoB's or
  a browser's, never a POESESSID, and never a way around a challenge page: an HTML
  answer or a block means stop and show **pathofexile.com unreachable**
- the exe builds every address itself: the fixed host, the four fixed paths, an account
  name matching `^[^#]+#\d{4}$` and a character name of letters, digits and underscores,
  so the bridge can never pass an address
- the engine view decides when to import, so a web deploy can turn the import off the
  same day, with no exe release, if GGG objects or removes the pages; members then paste
  codes

## 3. Data

Tables, all with row-level security. Membership is checked with an `is_member()` function
(security definer) so the rules on `members` don't check `members` in a loop.

**Membership is tied to the account id, not the email.** The sign-up hook only rejects
emails that aren't approved. Once the account exists, a trigger on Supabase's accounts
table (`auth.users`, after insert) finds the `members` row by its email, lowercased, and
binds the new account's id to it, only where no id is bound yet. The trigger function is
`security definer` with an empty `search_path` and fully named tables, because a failing
trigger there blocks every sign-up
(<https://supabase.com/docs/guides/auth/managing-user-data>). From then on `is_member()`
and the admin check compare `auth.uid()` with that id. Nothing reads
`user_metadata`, so changing an email can't grant access. Every function's EXECUTE is
revoked from `anon` and `public` unless it's meant for them.

**Everything a person owns cascades from their account**, including their `members` row,
so deleting the account removes them completely in one step (section 4).

| Table | Holds | Who can read | Who can write |
|---|---|---|---|
| `members` | Approved Google email, account id, admin flag | Admins only | Admins only (by hand in the dashboard) |
| `profiles` | Display name | Members | The person |
| `settings` | Private per-person settings (PoE account name for the character import, stored as `Name#1234` in the exact case GGG's profile page gives (read once, as PoB does; `Name-1234` is accepted too), layout, trade options) | The person | The person |
| `plans` | The person's guide builds (what their own guide follows): a PoB code (size-capped) and its fingerprint, a title, and where it came from (a pasted code or link, a PoB file the exe follows, or one of their imported characters) | The person | The person |
| `characters` | One row per person and character (matched to its `progress` row by name): class, level, its league (from GGG's character list), whether it's the person's **current** character (at most one per person, enforced by a unique index), whether its owner removed it from the list, where it came from (the game log, a hand pick, or a pasted code), its import state (imported, not imported yet, private or wrong name, not found, no account set, pathofexile.com unreachable), its build as a PoB code (size-capped, tidied as League page PoB entries are: no `<Import>` details, no `Unique ID:` lines) and fingerprint, and when it was last checked (**Updated**) | Members | The person, only through `save_character()` (below) |
| `results` | The results cache: PoB results per code fingerprint, engine revision, loadout and skill pick (size-capped, labels included): stats, tree extras, Build health. Numbers only, never the code. The skill pick is everything today's pick holds (`log-api/src/pob.rs:44-56`): skill id, socket group label and position, skill position, part, minion and minion skill. Config changes and Compare are calculated on the spot and never stored | Members | Only through `store_result()` (below); never updated. An owner of any row with that fingerprint, or an admin, can delete its results (**Recalculate**), which only makes them recalculate |
| `engine` | One row: the current engine revision | Members | Andy, by hand, as part of the database change that ships a new engine revision |
| `season` | One row: an optional league name Andy sets by hand when the automatic pick of the current league is wrong (for example an event league listed first) | Members | Andy, by hand |
| `progress` | One row per person and character: ticked steps, position, route options, chosen guide build and loadout, set picks, act, zone, level, a reset counter, a row version and when it last changed | Members | The person, only through `apply_progress()` (below) |
| `gamedata` | GGG's trade data lists, newest copy | Members | Members' engine views, through a function that checks the shape and size |
| `league` | League page entries (section 13): type, owner, the type's fields (a PoB entry's code and fingerprint among them), timestamps, an edited flag | Members | Only through `save_league_entry()`, which checks each type; the owner and admins edit and delete; cheat sheets by Andy only |
| `votes` | One upvote per member per League page entry | Members | The person (their own vote) |
| `atlas` | Saved atlas plans per person | The person | The person |

**Fingerprints are computed by the database** from the code (a generated column,
`sha256(code::bytea)`: codes are base64url text, and `convert_to()` isn't allowed in a
generated column; step 3 checks it), so a browser can't attach results to the wrong code.
A check on each code column allows only base64url characters, since `::bytea` would read
a backslash as an escape.

**Storing a result goes through `store_result()`,** which only accepts a result when:

- its fingerprint is in use by a `plans`, `characters` or `league` row
- its engine revision equals the current one in `engine` (so nobody can plant results
  under a future revision, and a tab running older code can't store at all)
- the code hasn't reached its cap on result rows at the current revision (older rows
  don't count)
- no result exists yet for that fingerprint, revision, loadout and skill pick (the first
  stands)

A refused store is quiet: the result is shown but not saved. Raising the `engine` row and
deploying the new engine can happen in either order; until both match, nothing is stored
and views recalculate. The app reads `engine`, and if it doesn't match the deployed
revision it shows Andy (admins only) **Engine row out of date**.

**Per-PC settings** (game log, browser, PoB editor) stay in the exe's own `settings.json`
(`log-api/src/app-settings.rs`), not in the database, so a stolen browser session can't
change what an exe reads.

Members see each other's display names from `profiles`, never emails.

**The results cache:** a result belongs to a code fingerprint, not to a particular build,
so two rows holding the same code share their results, and nothing about results needs
versions. When a row's code changes (a save in PoB, a new character import, an edited
League entry), its fingerprint changes and new results are calculated (section 6);
meanwhile the row shows PoB's saved stats. **Clean-up** is one database trigger on
`plans`, `characters` and `league` (on insert, code change and delete, including account
cascades), not a schedule (the project pauses between leagues anyway): it deletes results
whose fingerprint no row uses any more, and results from an older engine revision than
the one in `engine`.

**Progress changes go through one function, `apply_progress()`,** as separate
operations: tick, untick, move position, set route options, pick a set, reset. Every
operation is absolute (a set pick says which set, not "next"), so applying one twice
does no harm, and a browser edit and the engine view's ticks never overwrite each other.
A reset raises the row's reset counter; operations carrying an older counter (for
example ticks queued while offline before the reset) are discarded. Each write raises
the row version; a change notice whose version isn't newer than the last one seen is
ignored. Progress is written only when something changes, never on a timer.

**Which character progress follows:** a character's name first appears in its level-up
line, and the log also carries party members' level-ups (`log-api/src/character-log.rs:7`).
Today the guide locks onto the first name it sees (`web/src/state/level-lines.ts:51-58`).
The engine view:

- starts a new character at an "is now level 2" line shortly after entering The
  Twilight Strand (the start of Act 1), creates its `progress` and `characters` rows and
  marks it current; that level-up also triggers an import, which fills in its league
  (level-up lines don't name the league, `log-api/src/watcher.rs:19`). If a character
  with that name already has a `progress` row (a character deleted and made again under
  the same name), it's reset instead: the reset counter rises; the build, the league and
  the removed mark are cleared; and the import state goes back to **Not imported yet**.
  GGG's list shows the character as it is now, so the deleted character's build can't
  come back. A character added from a pasted code (no `progress` row yet) isn't reset:
  it becomes current, keeps its pasted build until the first successful import replaces
  it, its source changes to the game log, and its `progress` row is
  created
- otherwise follows only the current character's name; every other name is ignored, so
  a party member never creates a row
- lets the person pick the current character by hand in settings (for an alt, or a
  character started before Lioneye)

**Characters change through one function, `save_character()`,** for the engine view and
tabs alike, and nothing else writes `characters`: it creates a character from the game
log (its `characters` and `progress` rows together), switches which one is current in
the same statement (at most one current per person, enforced by a unique index), stores
an imported build, and marks a character removed. A member who doesn't run the exe can
also add a character by pasting its PoB code or a build link in the web app (the name
comes from the code's import details, or the member types it); that creates only the
`characters` row, showing its build with no campaign progress, and its `progress` row
is created when the exe first plays it.

**Remove** keeps a character off the list, even the one being played, until it next
becomes current (after playing another character and coming back, or picking it by
hand, even when it's already current); making a character current or picking it clears
the mark. Removed characters aren't imported, except the current one.

**Past leagues:** each character carries its league, filled in or corrected by each
import (a pasted character's league is the one its owner picks, else unknown). Only the current softcore trade challenge
league counts as current; its Hardcore and SSF versions, Standard, private and event
leagues, and older leagues fold under **Past leagues**, still openable. A character whose
league isn't known yet counts as current.

**Which league is current:** GGG's league list (the trade site's, in `gamedata`) is just
names and realms, with no type (`web/src/components/Gear/data.ts:42-44`); today's code
assumes the first entry is the challenge league (`:46`). The plan's rule:

- the first `pc` entry that isn't `Standard` or `Hardcore`, doesn't start with the word
  `Hardcore`, `SSF` or `Ruthless`, and isn't a private league (`(PL` in its name)
- compared with a character's league name ignoring case
- if `season` holds a name, that wins (for when an event league is listed first)
- between leagues, with no such entry, nothing folds
- the engine view refreshes `gamedata` when it starts, rather than waiting out the exe's
  12-hour cache (`log-api/src/web_data.rs:17`), so a new league's characters don't fold
  at launch

The League page's league name (section 13) uses the same rule.

Until a new character's row exists, the engine view keeps its progress in its own
storage (section 7). Only the engine view following a log writes position and ticks from
the game.

Table names are single words so they need no hyphens or underscores. Migration files keep
hyphenated names.

## 4. Sign-in and security

**Keeping strangers out (two layers):**

1. **At sign-up:** Supabase's before-user-created hook (available on the free plan,
   <https://supabase.com/docs/guides/auth/auth-hooks>) rejects any Google account not on
   the `members` list. It only rejects: the account doesn't exist yet when the hook runs
   (<https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook>), so a
   trigger after the account is created binds its id to the `members` row (section 3),
   and the `members` row's link to the account cascades from then on. Every other
   sign-in method is turned off. The hook only runs when an account is created, so step 2
   of the build deletes every existing account.
2. **On every row, channel and function:** each table and the Vercel function only
   answer to members (`is_member()`), and each person's live channel only to that person
   (it carries their link token and bar presses). Friends see each other's progress
   through the `progress` table's change notices, not through channels. A stranger who
   gets an account sees an empty app.

**Google's sign-in screen** must be published (not in Testing mode), or only listed test
users can sign in. Step 1 checks it.

**Removing a member** is one step in the Supabase dashboard: delete their account under
Authentication. Everything they own cascades from it (section 3): their `members` row,
profile, settings, guide builds, characters, progress, atlas plans, League page entries
and votes. The clean-up trigger (section 3) removes results their codes alone used. Their
database access stops at once, because `is_member()` no longer finds them; live channels
stop within the token lifetime (below), since a deleted account's token stays valid until
it expires (<https://supabase.com/docs/guides/auth/managing-user-data>).

Deleting Andy's own account would also delete everything he owns, including the whole
imported League page; export first (section 10) applies here too.

**Live channels:**

- Private channels only. Turn off **Allow public access** in Supabase's Realtime
  settings, or anyone with the site's public key can use public channels
  (<https://supabase.com/docs/guides/realtime/authorization>). Each person's channel is
  named after their account id, and its rule lets only that account join, send or read
  presence.
- Channel access is checked when a connection joins and cached until the sign-in token
  expires. Set a short token lifetime (about 10 minutes) so a removed member loses access
  quickly. Every client must send the renewed token on the open channel each time it
  refreshes, or it's disconnected when the old one expires (supabase-js does this).
- Channel rules cover broadcast and presence. Database change notices follow the tables'
  own rules.

**Showing friends' content:** titles, notes, PoB notes, names and cheat sheets are shown
as plain text (or a safe subset rendered by the app), never as raw HTML. Vercel sends a
strict Content Security Policy. PoB codes are inflated and parsed only inside the
browser's sandbox, with a size cap on the decompressed size too.

**How the exe signs in:** Google doesn't allow sign-in inside an embedded browser such as
WebView2, and RFC 8252 says desktop apps must use the system browser. So:

1. In Lioneye, **Sign in** opens the person's normal browser on Google (Supabase's PKCE
   sign-in). They're usually already signed in, so it's one click.
2. Supabase returns to the exe. Supabase's docs show `localhost` patterns, not
   `127.0.0.1` (<https://supabase.com/docs/guides/auth/redirect-urls>), and an address
   not on the list sends the code to lioneye.dev instead. Step 1 tries
   `http://127.0.0.1:6754/...` first (RFC 8252 prefers the IP address), then
   `http://localhost:6754/...`. No custom-scheme return (`lioneye://`): any program on
   the PC can register a scheme, which is why RFC 8252 prefers loopback. Google's
   settings keep only Supabase's own callback.
3. The exe puts a random value of its own in the return address (Supabase uses OAuth's
   own `state` parameter itself, so the exe's value rides inside `redirect_to`, and the
   allowed return address uses a wildcard for it). It accepts only the return that
   carries that value back. The return path works once, then closes. PKCE means a sign-in
   code caught by another program (for example one that took port 6754 first) can't be
   used without the exe's secret verifier.
4. The exe exchanges the code and hands the session to the engine view, which owns it
   from then on: one holder of the refresh token, so rotation never trips. The engine
   view's Supabase client stores the session through the exe (a custom storage adapter
   over the host bridge, section 7), which keeps it with Windows' DPAPI and app-specific
   extra entropy. This raises the bar; like every desktop app's stored sign-in, it
   doesn't stop malware already running as that person.
5. **Refresh token rotation** stays on in Supabase (the default), with reuse detection:
   a copied refresh token dies the first time either copy is used. Ending sessions after
   inactivity is likely a paid-plan feature, so on the free plan removing a member
   relies on deleting their account (above).
6. Signing out in Lioneye, or ending sessions on the site, stops it.

This is the standard for desktop apps signing in through a browser (RFC 8252: system
browser, loopback return, PKCE), the same as GitHub's `gh`, Azure's `az` and Google's
`gcloud`.

**The engine view:** the WebView2 window only loads `https://lioneye.dev`; every other
navigation and every popup is blocked (wry's navigation and new-window handlers, as the
bar and the poe.ninja window use today). The exe accepts a bridge message only when its
source is exactly `https://lioneye.dev`. Section 7 lists every message the bridge
carries. No file dialogs, file writes or program launches are started over the bridge,
except one fixed "open the guide at panel X" message (section 5); the rest stay
`lioneye://` actions with their checks.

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
  known action, a known kind where the action takes one, an id (a UUID) and a token, all
  checked by pattern; anything else is dropped. Quotes or backslashes in a link can add command-line options
  (<https://learn.microsoft.com/en-us/previous-versions/windows/internet-explorer/ie-developer/platform-apis/aa767914(v=vs.85)>),
  so this strict parse is the defense.
- It hands the action to the running exe over a named pipe and exits. A link never
  starts a serving copy or changes the address. If Lioneye isn't running, the link does
  nothing.

**Any website can open a `lioneye://` link,** so the exe also requires:

- **A one-time token:** the exe mints a short-lived token, and the engine view publishes
  the current one in its presence on the person's private channel, which only that
  person can join (section 4). Each link must carry it; the exe checks it and mints a new
  one after each use. A link from any other page has no valid token and is ignored.
  **Accepted risk:** every session signed in as that person can read their channel, so
  a stolen session could read the token; it would still
  need the person to open its page while their exe runs, and Save to PoB still asks on
  the PC. Considered instead: a secret passed to the tab in the address after `#`, which
  would stop that but limits PC actions to tabs Lioneye opened. Andy chose the channel
  token so any tab works.
- **A rate limit:** a few actions a minute at most.
- **A confirm on the PC for writing files:** Save to PoB (and Edit PoB on a build this
  PC doesn't follow, which saves it first) shows a small Lioneye window, **Save to PoB?**,
  with **Save** and **Cancel**, before writing anything.
- **Outcomes show on the PC:** the exe shows each action's result itself (the dialog,
  PoB opening, the confirm); the page doesn't get an answer back.

The browser itself may ask "Open Lioneye?" every time unless the person ticks "Always
allow" for lioneye.dev; step 1 checks Edge and Chrome.

| Link | What the exe does |
|---|---|
| `lioneye://open-file` | Shows its own file dialog (starting in the builds folder) and follows the file: it passes the file's contents to the engine view, which saves it as a guide build and calculates each save. Replaces the guide's builds-folder list |
| `lioneye://edit-pob?build=<id>` | Opens desktop PoB on the file this PC follows for that guide build; for a build with no file here, saves it first (with the confirm) |
| `lioneye://save-pob?kind=<plan\|character\|league>&id=<id>` | Gets that row's code from the engine view (a guide build, a friend's character or a League page entry); after the confirm, saves it in the builds folder under a name the exe picks |

**In the tray instead of links:** picking the game log (Client.txt) only makes sense on
the PC itself, so it's a tray menu item with no link or token. The character import needs
no link either: the engine view asks the exe over the bridge (section 7). **Update** in a
tab goes over the person's private channel (section 7) to their engine view, which
relays it; with no engine view in presence, **Update** is off. Today's poe.ninja sign-in
window is retired: poe.ninja no longer serves character builds to tools.

- **A bar button with no guide tab open:** today the exe counts open guides itself
  (`log-api/src/server.rs:229-236`); now only the engine view knows whether a tab is open.
  It sends one fixed bridge message, "open the guide at panel X" (a panel name, never an
  address), and the exe opens lioneye.dev at that panel in the default browser. This is
  the one program launch the bridge can ask for.
- **Updates and the update check** stay in the exe and the tray; nothing in the web app
  starts an install.
- **Character info** (passives and level from the log, today `/api/character` and the
  log scan) is read by the exe and passed to the engine view, which uploads it.

## 6. PoB calculations in the browser

**How pob.codes does it** (its build editor is open source, MIT:
<https://github.com/AdamZ-8113/pob-codes-build-editor>, built on
<https://github.com/atty303/pob-web>, also MIT):

- PoB Community's Lua code runs on Lua 5.2.4 compiled to WebAssembly with Emscripten,
  in a Web Worker, with a virtual file system for PoB's files.
- It pins an exact PoB Community commit (`source-pin.json`) and lists every patch it
  applies (`docs/BUNDLED_POB_CHANGES.md`); it shipped PoB 2.69.0 the day it came out.
- Measured (`docs/performance`): the first result after a cold start takes 3-4 seconds,
  mostly PoB building its data; each calculation after that takes 57-140 ms. The worker
  holds about 130-160 MB. A calculation-only path, without the editor's item catalog, is
  faster.
- It stores results so a build already analyzed opens without recalculating, even on
  another device.

**Lioneye's engine is smaller than pob-web's.** pob-web's full runtime renders PoB's
whole UI and needs `SharedArrayBuffer`, so its site must send cross-origin isolation
headers (pob-web `docs/adr/0001-async-runtime-and-sjlj.md`; pob.codes sends
`COEP: require-corp` and `COOP: same-origin`). Under those headers every image from
another site, such as item art, must opt in or it breaks. Lioneye doesn't need the UI:
`log-api/src/pob-host.lua:128` already runs PoB's own `HeadlessWrapper.lua`. So the
worker is only:

- pob-web's Lua 5.2 WebAssembly build (its `atty303/lua` fork) and zlib
- the compatibility shims from pob-web's `packages/driver/boot.lua` (`unpack`,
  `loadstring`, `bit` over `bit32`, `setfenv`, a `jit` stub)
- an in-memory file system holding PoB's files, with timeless jewel data loaded into it
  before a calculation (below)
- PoB Community at a pinned commit, with the same file selection `fetch-pob.ps1` makes for
  today's exe (only the latest passive tree, plus the timeless jewel lookup files;
  `pob-host.lua:142-164` loads older-tree builds onto the latest tree), but without its
  compound-assignment rewrite, which the Lua fork handles. Otherwise older-tree builds
  would calculate differently from today's exe
- Lioneye's PoB bridge (`pob-host.lua`: stats per loadout and skill, tree extras, Build
  health, compare)

That needs no isolation headers, no UI renderer, and not pob-web's ZenFS file system
(LGPL-3.0). pob-web's need for `SharedArrayBuffer` sits in its driver (its RPC and file
system), not in the Lua build: the build uses Emscripten's default setjmp/longjmp, with
no Asyncify or threads.

**What Lioneye builds:** pob-web links Lua, its driver, renderer and file system into
one module (`packages/driver/CMakeLists.txt`), so there's no Lua-only file to reuse.
Lioneye writes its own small C host and build target, the **runtime**:

- the `atty303/lua` fork's sources, pinned to a commit (PoB needs its changes: compound
  assignment, LuaJIT-style table sizing, the environment upvalue)
- zlib for PoB's `Inflate` and `Deflate` (the headless wrapper's own versions are stubs
  that return `""`)
- Emscripten's in-memory file system holding PoB's files
- a "missing jewel file" signal back to the worker (below)
- `GetTime()` kept returning 0, as the headless wrapper does: Lua 5.2's
  `coroutine.running()` is truthy on the main thread, so a real clock would make PoB's
  `pairsYield` (`Modules/Common.lua:645`) yield outside a coroutine

- **Porting the bridge:** `pob-host.lua` uses no `bit`, `ffi`, `jit`, `string.buffer` or
  `goto`; only `unpack` needs the shim. `pairs` visits keys in a different order than
  LuaJIT, so the bridge sorts before it outputs anything.
- **Importing a character** (a bridge function, the same headless path as PoB's
  `HeadlessWrapper.lua:64-75` `loadBuildFromJSON`; never ImportTab's UI or its `Download*`
  functions):
  1. load the character's stored code if it has one, else a new build; importing over
     it keeps the person's main skill, skill parts and Config (`ImportTab.lua:1394-1481`)
  2. assemble `charData` as PoB's account-name import does (`ImportTab.lua:839-847`,
     `876-883`): `name`, `class`, `league`, `level` from the list entry; `equipment` and
     `guardian` from `get-items`; `passives` = the whole `get-passive-skills` answer and
     `jewels` = its `.items`
  3. call `ImportItemsAndSkills(charData, true, true, false)`, then
     `ImportPassiveTreeAndJewels(charData, true)`, run one frame, and write the code
     (`SaveDB`, Deflate, base64url, as `ImportTab.lua:505` does)
  4. tidy it as League page PoB entries are, and store it only if its fingerprint differs

  Tree jewels, cluster jewels (`jewel_data`, `hashes_ex`), Abyss jewels in gear
  (`socketedItems`) and tattoos (`skill_overrides`) all come through these two calls.
  Building the tree can open a timeless jewel file, so the "fetch, then retry" below
  wraps the import too, each retry from a fresh start. Account-name imports carry no
  quest choices (`ImportTab.lua:835-838`): the bandit is set from the person's route
  option and the pantheon stays None, so stats can differ from the in-game character
  sheet. PoB imports Ruthless and alternate-ascendancy characters onto
  `<latest>_ruthless` and `<latest>_alternate` trees (`ImportTab.lua:1199-1209`), which
  aren't shipped, so the import uses the plain latest tree and the build shows the same
  note as an older-tree build.
- **Timeless jewel data** is about 170 MB per PoB version (`pob-host.lua:27`), too big to
  bundle. It comes from raw.githubusercontent.com, as the exe's does today
  (`log-api/src/pob.rs`); that address allows browser downloads.
  - **Fetch, then retry:** PoB opens a jewel file in the middle of a calculation
    (`pob-host.lua:30-46`), where only a synchronous answer works, but the browser's
    Cache Storage only answers asynchronously. So when PoB asks for a jewel file that
    isn't in the in-memory file system, the calculation stops and reports which file.
    The worker downloads it (or reads it from Cache Storage), writes it into the
    in-memory file system, and runs the calculation again.
  - **A failed download never becomes a result.** Today the bridge remembers a failed
    fetch as "no file" for the session (`pob-host.lua:44-46`), and PoB then calculates
    without the jewel and raises no error (`Modules/DataLegionLookUpTableHelper.lua:46-48`).
    In the worker, only a "doesn't exist" answer counts (the normal end of a jewel's
    `.partN` files). Any other failure stores nothing, isn't remembered, and the
    calculation is retried later.
  - **Cached in the browser:** downloaded files (Glorious Vanity about 23 MB, each Abyss
    jewel about 29 MB) are kept in Cache Storage, so they don't download again after the
    worker unloads.
- **Licenses:** MIT notices for PoB Community, pob-web, Lua and zlib, shown in the app and
  shipped with PoB's files. PoB's `base64.lua` is LGPL-2: shipped unmodified with its
  notice.
- **Building it** (section 10): the runtime needs Emscripten (pob.codes uses Docker), so
  a CI workflow builds it when the Lua fork or C host changes (rarely) and commits it to
  the repo with its checksum, about 1 MB. PoB's files need no compiler: Vercel's build
  fetches PoB Community at the pinned commit and makes the same file selection as
  `fetch-pob.ps1`, from a shared file list (section 10).
- **Loading:** the worker script is part of the web app's own bundle (browsers only start
  workers from the page's own site). It loads in the background when a page needs
  numbers, fetches the runtime and PoB's files from lioneye.dev (cached by the browser),
  and unloads after about 10 minutes idle, as the exe's PoB does today
  (`log-api/src/pob.rs:34-37`).

**The engine revision:** a whole number kept in the repo and raised whenever anything
that can change a result changes: the PoB pin, the runtime, `pob-host.lua`, the worker's
own code or the result format. CI keeps a hash of those inputs next to the number and
fails if the inputs change without the number going up. Every stored result carries the
revision. A deploy that doesn't touch the engine keeps the same revision, so ordinary
deploys never recalculate anything.

**When codes are calculated:**

1. A code is saved: a guide build (pasted, from a link, or a followed PoB file saved in
   PoB), a player's character (a new import, or a pasted code), or a League page PoB entry. Its
   card shows the stats PoB saved inside the code at once, as a placeholder.
2. The browser or engine view that saved it calculates the **default loadout and main
   skill** and stores the result, usually within seconds.
3. Other loadouts and skill picks are calculated **the first time anyone opens them**
   (57-300 ms each once the worker is warm), then stored for everyone.
4. Identical codes share results, so a reference build friends add twice, or a character
   copied into a guide build, is calculated once.

| Action | Who calculates |
|---|---|
| Save a guide build, paste a code, add a League page PoB entry | That person's browser |
| A save in PoB on a followed file | The engine view on that PC, with no tab needed |
| A player's character is imported | That player's engine view (it runs PoB's import code on the exe's answers) |
| View a build, switch loadouts and skills | Nobody, when stored; otherwise the viewer's browser, then stored |
| Change Config, Compare | The viewer's browser, never stored |

**Outdated:** a result whose engine revision is lower than the browser's own is
**Outdated**, and that browser recalculates and stores fresh results. Any engine change
raises the revision, including a bridge fix, so a deploy that stored wrong results is
cleared by the next fix. A tab still running older code (not yet reloaded) sees newer
results as current, uses them, and never stores over them. An owner of a row using that
code, or an admin, also has **Recalculate**, which deletes the code's results so they're
calculated again.

**Size:** results are tens of KB per loadout and skill pick, stored once per code; only
picks someone has opened are stored. Step 1 measures a large build's total, every pick
included, to confirm the free 500 MB fits the group.

## 7. The engine view, progress and the bar

Today the guide works out progress and builds the bar's tooltips in its React code
(`web/src/components/AutoProgress/index.tsx`, `state/route.ts`, `containers/Routes`,
`components/Gear`, `components/PobStats`, `components/SetPager`), and sends them to the
exe (`tip:*`, `overlay:` messages, `AutoProgress/index.tsx:159-203` and `:320-388`).
With no guide open, the bar freezes, and level-ups and boss kills are lost
(`log-api/src/watcher.rs:198` drops lines no page is listening for).

**The engine view** keeps that exact code running with no tab open: the exe hosts the
live web app from lioneye.dev in a hidden WebView2 window (the Edge engine built into
Windows 10 and 11).

- **Same code as the site,** so routes built per build (bandit, league options, edited
  routes), every tooltip (Campaign, Gems, Tree, Gear, Loadout, Health, Notes), the ‹ ›
  arrows and loadout picks all work as they do today. Nothing is ported, and it always
  matches the deployed site.
- **Hosting:** the exe already hosts WebView2 through wry 0.57 for the bar and the
  poe.ninja window (`log-api/src/overlay.rs:383-391`, `log-api/src/ninja-window.rs`), with
  navigation and popup handlers. The engine view uses the same crate.
- **No throttling:** the exe starts WebView2 with Chromium's flags that turn off
  background throttling (`--disable-background-timer-throttling`,
  `--disable-renderer-backgrounding`). Browser flags apply per WebView2 data folder, and
  setting them replaces wry's defaults, so the engine view gets its own data folder with
  its own complete flag set. Step 1 confirms full speed over a long session.
- **Sign-in renewal:** Supabase's client stops renewing its sign-in when a page is
  hidden (auth-js `GoTrueClient.ts`, on `visibilityState === 'hidden'`), and the flags
  don't change that. In engine mode the app calls `startAutoRefresh()` itself and uses
  Realtime's worker heartbeat.
- **Rendered but hidden:** the tooltips are set by components mounted on the guide page
  (`containers/Routes/index.tsx:241-269`, `components/Gear/index.tsx:151`,
  `components/PobStats/index.tsx:453`), so the engine view renders the full guide at `/`
  in the hidden window. `requestAnimationFrame` and `IntersectionObserver` don't fire
  there (`state/route.ts:353`); neither is needed for progress or tooltips, and step 1
  checks.
- **The host bridge** (WebView2's message channel, local to the PC; no cloud). The exe
  accepts messages only from `https://lioneye.dev`. Every message it carries:
  - **exe → engine view:** log lines, each with its position in Client.txt and the
    file's fingerprint (chat already filtered, `log-api/src/watcher.rs`), character info, pathofexile.com's answers for a character import, followed-file contents, GGG
    trade data, the session at sign-in, stored session data, the current link token,
    bar presses, requests for a build's code (Save to PoB, Edit PoB), and the PoB editor
    choice and whether it's installed (shown in Settings as today; the choice stays in
    the exe's `settings.json`)
  - **engine view → exe:** "resume from position N of the file with fingerprint F"
    (below), bar tooltips and settings
    (today's `tip:*` and `overlay:` messages), session data to store, a build's code,
    the guide build id for a file the exe follows, the minimum exe version (section 10),
    "open the guide at panel X" (section 5), "running elsewhere" (below), "import
    character X" or "read the character list" with the account name from `settings`
    (the exe checks both names and builds the addresses itself, section 2), and sign-out
- **No lost lines, using Client.txt itself:** the game's log is already on disk, and the
  exe's log reader already tracks a byte position and a fingerprint of the file's start
  (`log-api/src/log_reader.rs`). The engine view keeps, in its own WebView2 storage (one
  IndexedDB transaction, so a crash can't save one part without the others): the
  position of the last line it handled and the file's fingerprint, its unsent progress
  operations, and the current progress row (and a new character's progress before its
  row exists). On every start or reload it sends "resume from position N of file F", and
  the exe reads Client.txt from there. Replaying a line twice is harmless, because
  progress operations are absolute (section 3).
- **What the log reader needs:** today it always starts at the end of the file
  (`log-api/src/log_reader.rs:74-86`) and passes lines without their position
  (`:29-64`). It gains a start at a given position and fingerprint, and passes each
  line's position on. The rules:
  - **When the exe starts cold,** if the fingerprint matches and the gap is reasonable,
    resume from N; if the fingerprint doesn't match (a different log) or the gap is
    huge, start from the end, as today.
  - **During one exe run,** a log that shrinks or starts differently is read from the
    beginning, as today (`log_reader.rs:34-39`). A game restart doesn't go through that
    rule: closing the game ends the watch loop and the next game start builds a new
    reader (`log-api/src/watcher.rs:165,207-210`). So when the watcher rebuilds the
    reader after the game closed, on the same log path, and the fingerprint differs (a
    fresh `LatestClient.txt`, `watcher.rs:16`), it also starts at the beginning. The
    watcher also rebuilds the reader when the log setting changes (`watcher.rs:185-188`);
    that points at a different log, possibly an old `Client.txt` full of past level-ups,
    so it starts at the end. A cold exe start with a mismatch also starts at the end.
  - The exe only finds the log while the game runs (`watcher.rs:149-153`), so a resume
    waits until it does. If a WebView2 process fails, the
  exe recreates the engine view; wry 0.57 has no process-failed hook, so the exe uses
  the `webview2-com` crate directly (already a dependency of wry) or a bridge heartbeat
  watchdog, whichever step 1 proves. The engine view's storage is cleared on sign-out.
- **Engine mode:** the web app knows it's the engine view when the WebView2 host bridge
  is present. Only then does it process log lines and write position and ticks from the
  game.
- **Resync:** change notices can be missed. The engine view refetches the progress row
  when it reconnects, after a reload, or when a notice skips a row version. If Supabase
  is down when it reloads, it starts from the row in its own storage.
- **One PC at a time:** the engine view announces itself in presence; when a newer one
  for the same person appears on another PC, the older one stops processing and its exe
  shows that Lioneye is running elsewhere.
- **Memory:** desktop PoB alone takes about 500 MB today (`log-api/src/pob.rs:35`).
  The PoB worker unloads after about 10 minutes idle; step 1 measures the engine view
  with and without it.

**Visible tabs are views.** A tab shows `progress` live (database change notices),
renders the route and lets the person tick, untick, reset, edit options and pick sets;
each edit goes through `apply_progress()`, and the engine view picks it up and updates
the bar. Bar presses reach visible tabs over the person's private channel so they switch
panel; a browser won't let the exe bring the tab to the front.

**Presence:** each engine view announces itself on the person's channel with its device
id, Lioneye version and the current link token (section 5). The web app uses this for
**Update**, to know which PC is online, and for links.

**What happens when:**

- **No tab open:** nothing stops. The bar stays live and friends see progress.
- **Visible tab hidden behind the game:** only that view pauses; it reloads `progress`
  when it's shown again
  (<https://supabase.com/docs/guides/troubleshooting/realtime-handling-silent-disconnections-in-backgrounded-applications-592794>).
- **Supabase down or paused:** the engine view keeps progress and the bar going, keeps
  its operations in its own storage, and sends them when the connection returns; the
  reset counter discards any that a reset made meanwhile.
- **lioneye.dev unreachable when the exe starts:** Vercel tells browsers not to reuse
  pages without checking (`max-age=0, must-revalidate`), so the engine view can't start
  from cache. The bar shows its empty state; once the site is reachable, the engine view
  resumes from its last position in Client.txt.
- **A deploy mid-session:** the engine view reloads itself between game events and
  resumes from its last position.
- **Exe not running:** nothing follows the game, as today.

## 8. Free tier limits

- **Vercel Hobby:** non-commercial use only, which a friends group is. Function responses
  up to 4.5 MB. PoB's files (today's bundle is 5.3 MB zipped) and the runtime are served
  by Vercel as static files and cached by browsers, well within Hobby's transfer
  allowance for a friends group.
- **Supabase Free:**
  - two active free projects across all of Andy's organizations: the All-in Blind league
    app and Lioneye (QuadTens' project is deleted to make room)
  - pauses after 7 days with no activity. Between leagues Andy restores it in the
    dashboard; a paused project can be restored for a year
    (<https://supabase.com/docs/guides/platform/free-project-pausing>)
  - roughly 500 MB database, 5 GB data transfer a month, 200 live connections at once,
    2 million live messages a month and 256 KB per message (check current numbers on
    Supabase's pricing page). Progress is written only on change, so live messages stay
    far below the cap.
- **Google sign-in:** the existing Google OAuth client can be reused; Google keeps only
  Supabase's callback as its return address. Supabase's site address becomes
  `https://lioneye.dev`.

## 9. The cutover

- **A separate exe.** The updater in current exes installs `lioneye.zip` from the
  latest GitHub release (`log-api/src/update.rs:32,345-349`). The new exe ships under a
  different file name (`lioneye-web.zip`, signed as `lioneye-web.zip.minisig`), so
  current exes find no update and stay on their last version. Step 1 checks that a
  current exe handles a release without `lioneye.zip` quietly. The README's download
  link changes to the new file.
- **Nothing carried over.** Everyone starts fresh: no progress, build or settings move
  from the old exe. Atlas plans are the exception, through Export and Import.
- **Saved settings:** the guide keeps about 20 settings in browser storage (pob-code,
  pob-file, active-edge, required-gems, main-skill, compare-sides, trade-options,
  live-character and more). For the web app, give each one a home:
  - private per person (`settings`), per character (`progress`), the person's guide
    builds (`plans`)
  - per PC (the exe's `settings.json`; `pob-file` is a path on one PC)
  - or browser only (layout, folded panels)
  - `live-character` (today's poe.ninja Live character) is dropped: the import replaces it
- **Sign-in storage:** the guide clears all browser storage in three places
  (`state/saved-state.ts`, `components/AutoProgress/index.tsx`,
  `components/ErrorFallback/index.tsx`). Change these to clear only the guide's own keys,
  and give the Supabase session its own storage key, so a reset doesn't sign anyone out.
- **`main` is untouched until the cutover.** Today's exe, its releases (`v*` tags) and
  GitHub Pages carry on from `main` exactly as now, so fixes, league data and "update
  strats" work as today. Upstream merges go to `main`, then `main` is merged into `web`.
- **The old League page and atlas planner** on GitHub Pages stay up, frozen, for one
  league after the cutover: old exes frame them (`web/src/state/strats.ts:2`,
  `web/src/state/atlas.ts:6`), and atlas **Export** runs there. At the cutover the Pages
  workflow (`strats.yml`) is turned off, so the site stays as last published. One league
  later it retires.
- **Way back:** until the cutover nothing changes for current exes, so stopping at any
  point before it leaves everyone on the old exe as today.
- **Upstream merges:** the web app is the same `web/` code; sign-in, the database and
  live channels sit in new files so upstream files change as little as possible.
- **The exe shrinks:** its bundled PoB and LuaJIT host are removed; `pob-host.lua` moves
  to the browser engine. The poe.ninja window and character reader
  (`log-api/src/ninja-window.rs`, `log-api/src/ninja-character.rs`) and the poe.ninja
  WebView2 folder go too.

## 10. Web app and exe versions

Every change on `web` goes live, and the engine view always runs the live site, so
route logic, tooltips and PoB never drift between the site and exes. What can drift is
the exe's own side: the host bridge, `lioneye://` actions and the bar's page, which is
built into the exe (`log-api/src/server.rs:29`).

- **The minimum exe version is a constant in the web app's code.** The engine view
  compares it with its exe's version and tells the exe over the bridge. The web app
  doesn't track features per exe; the minimum is the only gate.
- **Shipping a change that needs a new exe:**
  1. release the exe first, working with both the current and the coming web app
  2. then push the web change, with the raised minimum in the same commit
- **Below the minimum,** the exe installs the update on start or, if already running,
  the tray shows **Update** and the web app blocks that exe's features with **Update**.
  Viewing still works.
- **Install on start** remembers a version that failed to install and doesn't retry it
  on every start (each try can wait up to 60 seconds, `log-api/src/update.rs:54`); it
  tries again when a newer release is out.
- **A bad release can't be pulled back,** because the updater only moves to higher
  versions (`update.rs:320`). The fix is always a new, higher release.
- **New exe releases** use their own tag prefix (`web-v*`), so `main`'s release workflow
  (`tags: ["v*"]`, `.github/workflows/desktop.yml:12`) never builds them and today's `v*`
  releases never pick up web-era code.
  - **Not latest until the cutover:** today's exes only read the repo's latest release
    (`log-api/src/update.rs:346-349`), and the publish step marks each release latest
    (`tools/sign-release/sign-draft.ps1:73`). Until the cutover, `web-v*` releases are
    published with `--latest=false`, or today's exes would stop seeing `v*` updates and
    the README's `releases/latest/download/lioneye.zip` link would break.
  - **The new updater** lists the repo's releases (100 per page, since `v*` releases are
    mixed in) and picks the highest signed `web-v*` one, stripping the prefix: today's
    version parsing only strips a leading `v` (`update.rs:320-333`), so `web-v1.2.3`
    would read wrongly.
  - **Tags:** tag builds use the workflow file at the tagged commit, so on `web` the
    release workflow's trigger becomes `web-v*`. The signing script only accepts
    `v1.2.3`-style tags (`tools/sign-release/sign-draft.ps1:21`); it accepts both
    patterns until the cutover.
  - On the `web` branch the release file is renamed to `lioneye-web.zip`: it's named in
    `desktop.yml`,
  `tools/sign-release/sign-draft.ps1`, the signing tool
  (`tools/sign-release/src/main.rs:26,173`, which refuses any other name, and
  `tools/sign-release/Cargo.toml`), the updater (`log-api/src/update.rs:32,34`), the
  tests of both (`update.rs:871,892,927-957`, `tools/sign-release/src/main.rs:360-362,389-390`)
  and DESKTOP.md. `sign-draft.ps1` uses one shared build of the signing tool, so the
  tool accepts both names until the cutover, while `main` still releases `lioneye.zip`.
- **Open tabs after a deploy:** today a build fingerprint reloads the guide when the exe
  changes (`server.rs:77-89`). The web app checks its own deployed version when the tab
  regains focus and every few minutes; when it changed, a visible tab shows **New
  version** with **Reload**, and the engine view reloads itself between game events.
- **Deploying PoB:** Vercel's Git deploys can't use files built in GitHub Actions
  (<https://vercel.com/docs/git/external-pipelines>), and a worker can't be started from
  another site. So:
  - the runtime is built by a CI workflow (Emscripten) when the Lua fork or C host
    changes, and committed to the repo with its checksum (about 1 MB, rarely)
  - Vercel's build fetches PoB Community at the pinned commit and adds PoB's files and
    the runtime to the static output, so both are served from lioneye.dev itself.
    `fetch-pob.ps1` is PowerShell and clones by tag (`log-api/fetch-pob.ps1:61`), and
    Vercel's build runs on Linux with no PowerShell, so the web build gets its own small
    script: `git fetch --depth 1 --filter=blob:none` of the pinned commit, then a sparse
    checkout of the file list (a full tarball would pull the 170 MB of jewel data). The
    file list (`fetch-pob.ps1:71-83`) moves into one shared file both scripts read, so
    the two selections can't drift. The list includes the latest passive tree's folder,
    which `fetch-pob.ps1` works out at run time (`:62-68,81`), so the shared file holds a
    placeholder and both scripts use the same lookup. The fetched files are cached
    between builds under a path Vercel's build cache keeps (such as
    `node_modules/.cache`)
  - a build whose PoB fetch fails or whose runtime fails its checksum fails, so it never
    goes live; no Vercel token, no release to manage
  - the Content Security Policy allows `'wasm-unsafe-eval'` and lets the worker fetch
    timeless jewel data from raw.githubusercontent.com
- **Database changes** are applied by Andy in the Supabase SQL editor, straight to the
  live project:
  - export the schema and data first (the free plan has no backups to restore from)
  - keep changes compatible with the previous exe release and the live site, and apply
    them before the push that needs them
  - prefer adding over renaming or dropping
- **Vercel previews** would use the live database, so preview deployments are turned
  off.

## 11. Decided

| Question | Decision |
|---|---|
| Signed-out mode | None: the new exe requires sign-in and has no visible local guide |
| Cutover | Clean: a separate download; current exes stay on their last version |
| Old progress and builds | Not carried over; atlas plans by Export and Import |
| Who approves members | Andy only |
| Admin work | By hand in the Supabase dashboard; no stored admin key |
| Removing a member | Delete their account; everything they own cascades |
| What friends share | The Characters section (every member's characters, progress and imported builds), the League page; guide builds are private |
| Characters from no exe | Members add a character by pasting its PoB code or a build link |
| Past leagues on Characters | Only the softcore trade challenge league counts as current; its Hardcore and SSF versions, Standard, private and event leagues, and older leagues fold under **Past leagues** per member, still openable; an unknown league counts as current; between leagues nothing folds |
| Picking the current league | First `pc` league in GGG's list that isn't Standard, Hardcore, a Hardcore, SSF or Ruthless variant, or a private league; a hand-set name in `season` wins |
| Remove | On any of the owner's characters, the current one included; it stays off the list until it next becomes current |
| Reused character names | A new level-2 start under a name with progress resets that character, and the next import brings the new one's build; a pasted character of that name just becomes current |
| Characters list | A section of the League page, separate from reference builds: every member with every character they've played, the current one marked and first; each with its progress and its imported build (matched by name); friends view a build read-only, copy its code, compare it, and see its trade searches; the owner can **Remove** a character, and it comes back when it next becomes current; only characters seen in that player's game log or picked by hand; only that player's exe updates them: at start, on the current character's level-up (at most every 3 minutes, deferred not dropped) and on **Update**; a build is stored only when it changed; otherwise they show when they were last checked (**Updated**); characters without a build show progress and why (not imported yet, private or wrong name, not found, no account set, pathofexile.com unreachable) |
| Results cache writes | Only through `store_result()`: fingerprint in use, current engine revision (an `engine` row Andy raises; admins see **Engine row out of date** on a mismatch), a row cap per code at the current revision, first stands; a refused store is quiet |
| Each person's live channel | Only that person can join it |
| Web releases before the cutover | `web-v*` tags, published as not latest; the new updater finds the highest signed `web-v*` itself |
| Friends see each other's progress | Yes: character name, act, zone and level; log lines never leave the PC |
| Where PoB calculates | The browser: a minimal headless worker (pob-web's Lua 5.2 build and shims, PoB's headless wrapper, Lioneye's bridge); no isolation headers; the exe has no PoB |
| If browser PoB or the engine view fails step 1 | The project stops; everyone stays on the current exe |
| Timeless jewel download fails | The calculation fails, stores nothing and is retried |
| Timing targets | Binding for Edge, Chrome and the engine view; Firefox only has to work |
| PCs per person | One at a time; starting Lioneye on a second PC takes over |
| Stored results | A cache keyed by code fingerprint, engine revision, loadout and skill pick; identical codes share; the first stored result stands; owner and admin **Recalculate** |
| What's calculated | The default loadout and main skill when a code is saved; other picks on first view, then stored |
| Outdated | When the engine revision goes up (any change to the PoB pin, runtime, bridge, worker or result format); recalculated by the next browser on the current revision that opens it |
| Progress and the bar with no tab open | The exe runs the live web app hidden in WebView2 (the engine view); nothing ported |
| No lost log lines | The engine view resumes from its last position in Client.txt; no separate line store |
| Progress rows | One per character; a new one starts at a level-2 line after entering The Twilight Strand, or by a hand pick in settings; party members' names ignored |
| Character builds | Imported by each player's own exe from pathofexile.com, as Path of Building's import does (public Characters tab needed), turned into a build by the engine view's PoB worker (imported over the stored code, bandit from the route); only the account name in the person's settings, nothing until one is entered; one rate limiter in the exe; a web deploy can turn it off; never from Vercel; poe.ninja no longer serves builds to tools (2026-11); if the step 1 fetch fails, members paste codes and the project goes on |
| Clean-up | One database trigger on the code tables; no scheduled job |
| Local-only settings | The game log is a tray item, not a link; the poe.ninja sign-in window is retired |
| Bar set picks | Stored with progress, shared by the bar and the guide |
| Progress writes | Only on change, through absolute `apply_progress()` operations with a reset counter and row version |
| Actions on a PC | `lioneye://` links with a one-time token published in presence and rotated on use; Save to PoB confirms on the PC; outcomes show on the PC |
| Exe sign-in | System browser, PKCE, loopback return, the exe's own value inside the return address, one-time return; session handed to the engine view, stored with DPAPI and app entropy; refresh token rotation on |
| Exe below the minimum version | Exe features blocked, **Update** shown; viewing works |
| Exe updates | Installed on start; **Update** in the tray by hand |
| Exe and web compatibility | A minimum exe version constant in the web app's code; no per-exe feature flags |
| Web changes that need a new exe | Exe released first, then the web change with the raised minimum |
| GGG trade lists | Fetched by any member's exe, checked before they're stored |
| Outside data | One Vercel function (build links and poe.ninja's art lists) with a per-path allowlist; RePoE from the browser; GGG's trade lists and each member's characters from their exe |
| PoB on Vercel | The runtime built by CI and committed; PoB's files fetched by Vercel's build at the pinned commit; no package releases |
| Database changes | Live only, by hand, after an export |
| Keep Supabase awake | No; restore by hand when a league starts |
| League page and atlas planner | Everything behind sign-in, including cheat sheets; the **Old** atlas tab retired; the GitHub Pages versions frozen for one league after the cutover, then retired |
| League page contributions | Every member adds atlas trees, trade searches, reference PoB builds, regex strings, and videos and links (section 13); a type picker and a form per type; live at once; the owner and admins edit and delete; upvotes, visible to members; new types added in code |
| League page trade links | Links with the search inside are unpacked (viewer's league and search type applied); links copied from the trade site are opened as pasted |
| League page PoB entries | Static reference builds, separate from Characters and guide builds; **Use in my guide** copies one into the person's own guide builds |
| League page and leagues | Not split by league; the name shown is GGG's current league; content carries over; Claude reviews it with Andy before each league |
| Address | lioneye.dev |
| Branches | The web app and new exe on `web`, which Vercel deploys; `main` untouched until the cutover, then `web` becomes `main`; during step 1, the throwaway `web-proto` branch |
| Deploys | Every change on `web` goes live; previews off |
| Upstream merges | To `main`, then `main` merged into `web` |
| Step 1 parity mismatches | Triaged: ordering and rounding inside text accepted; any unexplained numeric difference stops |

## 12. Order of work

1. **Prove the risky parts first,** in the new `lioneye` Vercel and Supabase projects
   (QuadTens' projects are deleted first).

   **Branches:** step 1's code lives on a throwaway `web-proto` branch (created from
   GitHub's `main` on 2026-11-29), so prototype code never reaches `main` or today's exe
   builds. `web-proto` is the Vercel project's production branch, serving `lioneye.dev`,
   and Vercel's "ignored build step" skips every other branch, so pushes to `main`
   (League page updates) never build. (A domain tied to a branch only covers preview
   deployments, which is why production branch tracking is used instead.)

   **Before starting:**
   - **GitHub:** the Vercel GitHub app given access to the `kobayashi-maru-1/lioneye`
     repo (Andy, on GitHub)
   - **Vercel:** a new `lioneye` project linked to the repo, with framework preset Other,
     install `npm ci` at the repo root, a build command that runs both seed steps the exe's
     workflow runs today (`.github/workflows/desktop.yml:40-48`), fetches PoB at the pin
     and builds the web app, output `web/dist`, Node 22 (as `desktop.yml`), the ignored
     build step above, and the Supabase keys added. Production branch tracking on
     `web-proto`, `lioneye.dev` as the production domain, with `www.lioneye.dev`
     redirecting to it, since the bridge's address check and Supabase's site address
     both expect `https://lioneye.dev`. Done 2026-11-29
   - **Cloudflare DNS** for `lioneye.dev`: the records Vercel shows, set to "DNS only"
     (not proxied), so Vercel can issue the certificate
   - **Supabase** (new `lioneye` project, after deleting QuadTens'): Google sign-in turned on;
     `127.0.0.1` and `localhost` return addresses (with the wildcard) allowed, including
     the test exe's port; 10-minute tokens; the sign-up hook and a `members` table;
     Realtime public access off
   - **Google:** the OAuth client's sign-in screen published, and two extra Google
     accounts: one approved, one not
   - **Pins:** commits for PoB Community and `atty303/lua`, and Emscripten in CI for the
     runtime
   - **Today's exe on the same PoB version:** `log-api/build.rs:32` runs `fetch-pob.ps1`
     with no version, so every build takes the latest PoB release, and the script takes a
     release tag, not a commit. Let the build read a pinned tag from an environment
     variable, and pin the worker to that same tag's commit
   - **A stats dump:** today's `dump_stats` (`log-api/src/pob.rs:497-522`) reads a build
     XML file and one loadout, and passes a skill pick only to compare. Extend it to take
     20+ named build codes, walk every loadout and full skill pick, write `host_stats` for
     each, and run `host_compare` on a named list of build pairs
   - **A recorded session and a replay tool:** a Client.txt recording (Act 2-3 with a
     bandit choice and a boss kill; Andy's own level-up first, then a party member's). The
     log reader starts at the end of the file (`log-api/src/log_reader.rs:74-86`), so
     `--log-path` on a recording replays nothing; a small tool appends the recording's
     lines to a scratch log at their original pace
   - **A public scratch GitHub repo** for the "release without `lioneye.zip`" test, so no
     test release ever becomes the real repo's latest release. Today's updater has the
     real repo built in (`log-api/src/update.rs:31`) and only offers releases with
     `lioneye.zip.minisig` (`update.rs:86-88`), so the test exe gets a build-time repo
     override, and one real signed release (zip and signature, same tag) is copied into
     the scratch repo as its latest
   - **Andy's normal exe is quit during tests.** `--address` keeps settings and saved state
     separate per port (`log-api/src/main.rs:96-102`), but every copy shares the WebView2
     folders (`log-api/src/overlay.rs:383`, `log-api/src/ninja-window.rs:336`), the bar's
     `overlay.json` (`overlay.rs:89`), the log and the cache. The test exe runs on its own
     port

   **The engine view prototype** (thrown away in step 2):
   - today's guide, deployed from `web-proto` to lioneye.dev, with the exe's `/api`
     endpoints it uses today replaced (`web/src/components/PobStats/index.tsx:41`,
     `components/Gear/data.ts:13`, `state/character.ts:40`), so Health, Gear and Loadout
     tooltips have data:
     - stats: the headless PoB worker
     - RePoE data: fetched by the browser directly
     - poe.ninja art lists: the Vercel function
     - GGG trade lists (today `/api/data`, `log-api/src/web_data.rs:31-41`) and character
       info (today `/api/character`, read from the game's log, `log-api/src/server.rs:342-362`):
       bridge messages from the test exe
   - run hidden in WebView2 by a test build of the exe, with a small bridge: log lines in
     with their Client.txt position and fingerprint, "resume from position N of file F"
     (with the log reader's new start-at-position), tooltips out, one test
     message that loads a build code, and "import character X" / "read the character
     list" with the exe's answers back
   - checks its deployed version and reloads itself (as **New version** will)
   - progress and its last position kept in its own WebView2 storage
   - signed in, to prove token renewal and a private live channel with presence in a
     hidden page
   - recovery from a crashed WebView2 process: wry 0.57 has no process-failed hook, so
     the test exe adds the `webview2-com` crate directly (it's already a dependency of
     wry) or uses a bridge heartbeat watchdog

   **How targets are measured:**
   - **Cold:** a fresh browser profile, nothing cached; warm runs reported separately
   - **Memory:** the private working set summed over every process in the engine view's
     WebView2 tree (not the bar's), peak over the run
   - **Tooltip delay:** the exe timestamps each log line as it reads it and each tooltip
     as it arrives; the exe reads the log once a second (`--heart-beat`), so delay is
     measured from the read. A level-up or zone change that switches loadout (the loadout
     follows level, else act, else tree progress: `components/SetPager/index.tsx:32-38,51-61`,
     `components/PobStats/index.tsx:377`) needs a fresh calculation, so those tooltips get
     the calculation target (about 5 seconds cold) plus the 2 seconds
   - **Missed events:** a script lists every level-up and boss kill in Client.txt and
     compares them with what the engine view handled
   - **Speed baseline:** today's exe logs its time per stats request ("PoB stats for … in
     0.8s"); the browser's times are reported next to those
   - **Parity triage:** numbers inside text (PoB's breakdown lines) use the same
     tolerance as other numbers. Ordering differences and rounding inside text are noted
     and accepted; any unexplained numeric difference stops the project

   Each test has a target:

   | Test | Passes when |
   |---|---|
   | Browser PoB matches today's exe | On the same PoB version on both sides, the headless worker and today's exe produce the same full `host_stats` and `host_compare` output for 20+ builds: every numeric value (including numbers inside text) within 0.01% (or 1 for whole numbers), everything else identical or triaged as above. Builds cover every timeless jewel type (including Glorious Vanity and an Abyss jewel, with peak worker memory under about 1 GB), minions, triggers, cluster jewels, an older passive tree, and several loadouts each. **Character imports too:** 3-4 saved pathofexile.com answers as fixtures (cluster jewels, a timeless jewel, an Abyss jewel in gear, an Animate Guardian, a tattoo, a Ruthless character) go through the import function (section 6) in the worker and in today's exe, with the same `host_stats` from both; importing the same answers twice gives the identical code |
   | Browser timings | With the game running, in Edge, Chrome and the engine view: first result under about 5 seconds cold, each further calculation under about 300 ms; a large build's every loadout and skill pick measured for time and storage (under about 2 minutes and 2 MB). Firefox only has to work |
   | Timeless jewel data | The worker fetches a jewel's file on first use and caches it; a forced download failure stores nothing and retries |
   | PoB on Vercel | CI builds the runtime and commits it with its checksum; Vercel's build fetches PoB by commit SHA (shallow, sparse, from the shared file list), checks the runtime's checksum and serves both from lioneye.dev |
   | The engine view | The prototype runs hidden for a 3-hour session (the recorded session, then live play) with 10-minute sign-in tokens: no missed level-up or boss kill, the party member's level-up ignored, every bar tooltip (Campaign, Gems, Tree, Gear, Loadout, Health, Notes) updated within 2 seconds of each zone change or level-up with no tab open (within the calculation target plus 2 seconds when a level-up or zone change switches loadout), the sign-in keeps renewing; memory under about 1 GB with the PoB worker loaded and about 300 MB with it unloaded |
   | Live channel in the hidden engine view | Through the same 3 hours, a private channel with presence stays joined across every token renewal; a message sent from another session every few minutes arrives within about 5 seconds, none missed |
   | Engine view resilience | A game restart while the exe runs (a fresh `LatestClient.txt`, read from its start), a deploy mid-session, a killed WebView2 renderer process, a killed WebView2 browser process (with progress operations queued) and a start with lioneye.dev unreachable each lose no log line or queued operation once it's back: the engine view's stored position survives each, and it resumes from there. If the hidden view fails, a visible-but-unshown WebView2 window is tried before calling the engine view unreliable |
   | Sign-in handoff | The system-browser PKCE sign-in (`127.0.0.1` or `localhost` return, wrong return value refused, path answers once) hands a session to the engine view |
   | Members' browsers | The web app and the PoB worker work in every browser the group uses (at least Edge, Chrome and Firefox) |
   | Sign-up hook, account-id binding | An unapproved Google account can't sign in; an approved one gets its account id bound to its `members` row by the after-create trigger, with the cascading link in place; a member who changes their email gains nothing |
   | Private channels | With public access off, the public key alone can't join or read |
   | `lioneye://` registration | `--link` reaches the running exe over the pipe; a crafted link with quotes is dropped; Edge's and Chrome's prompt behavior noted |
   | Vercel function | Every allowed site and path (pobb.in, pastebin, poe.ninja build links and art lists, maxroll, poedb, rentry) answers from Vercel's servers with no bot block; a path off the allowlist and a redirect off it are refused. (2026-11-29: poe.ninja's lists and art answered from Vercel in 0.3-0.4 s; character builds are blocked for every tool, which led to the exe import) |
   | Character fetch | Live and small: the test exe gets Andy's character list, items and passives from pathofexile.com on his PC with Lioneye's User-Agent, and records the field shapes (`lastActive`, `league`, whether `get-items` carries a `character` object with level and league, so level-up imports can skip the list) and the rate-limit headers; the answers become the parity fixtures above. The private or wrong name, unreachable (an HTML or `false` body) and 429 cases are tested against recorded answers, never by provoking GGG |
   | A current exe and a release without `lioneye.zip` | On the scratch repo (and a fixture for the updater's release parsing): it offers no update and shows no error |
   | Google's sign-in screen | Published, not in Testing mode |

   **Go or stop:** Andy reviews the results and decides whether to build the web app. If
   browser PoB can't match today's exe or meet the timings, or the engine view isn't
   reliable, the project stops and everyone stays on the current exe. A failed character
   fetch doesn't stop it: characters show progress and members paste codes.
2. **Empty the projects again:** clear the Vercel project, and in Supabase delete the tables,
   access rules, functions and every account left from step 1. Map the saved settings
   (section 9). Delete the `web-proto` branch, create the `web` branch from `main`, and
   point Vercel's production branch at `web`. `main` and GitHub Pages need no change.
3. **Web app, no exe:** on `web`, deploy `web/` to lioneye.dev, Google sign-in, the
   members check, tables and row rules with the account cascades, the storage fixes, the
   Vercel function, **New version**, the PoB worker with the results cache, and guide
   builds. **Gate:**
   - an unapproved Google account can't sign in
   - the public key alone reads and writes nothing: tables, the function, channels
   - a removed member's open session loses access within the token lifetime, and
     deleting their account removes everything they own
   - a player's guide builds and settings are unreadable to others
   - member B can't join member A's live channel or read its presence (the link token)
   - the results cache: no direct insert or update; `store_result()` refuses a
     fingerprint no row uses, a revision other than the current one, and a second result
     for the same pick; a member can't delete results for a code they don't hold; the
     fingerprint can't be set by the browser
   - the clean-up trigger removes results when the last row using a code changes or goes
4. **League page and atlas planner:** move the League page (cheat sheets, builds, trade
   searches, atlas trees) and our atlas planner into the web app behind sign-in, all
   from the database. The **Old** tab (an embedded third-party planner) is retired, not
   moved. **Export** on the GitHub Pages planner, **Import** in the web app. Then the
   contributions (section 13): the type registry, **Add** with the type picker, forms
   with checks and preview, the five launch types and the cheat sheet type, upvotes, and
   today's page imported and cleaned. Check the game's search box limit in game and set
   the shared constant. **Gate:**
   - the form refuses bad entries: a code that doesn't decode, a non-trade link, an
     over-long regex
   - the database refuses bad entries sent straight to it, on add and on edit
   - `javascript:` links, look-alike trade site hosts and links with a user name or
     password are refused; HTML in any text shows as plain text
   - a non-owner can't edit or delete an entry
   - one vote per member
   - every imported card opens, and no imported build carries a `Unique ID:` line
   - deleting a PoB entry leaves no results behind that no other row uses

   The **Characters** section, for members without the exe at this point: `characters`
   and `save_character()`, adding a character from a pasted code or link, the import
   states, **Remove**, and **Past leagues** (the import itself comes with the exe, step
   5). **Gate:**
   - a member's characters are readable by others but changed only by them, only through
     `save_character()`
   - at most one current character per person, even with two tabs switching at once
   - each import state shows, from seeded rows (the import itself arrives in step 5):
     imported, **Not imported yet**, **Private or wrong name**, **Not found**,
     **No account set**, **pathofexile.com unreachable**
   - a pasted character shows its build with no campaign progress
   - **Remove** hides a character, and making it current puts it back
   - the current league: picked by the rule in section 3 from a sample league list
     (challenge league, its Hardcore, SSF and Ruthless versions, Standard, a private
     league, an event league listed first with a `season` name set); with no challenge
     league in the list, nothing folds
5. **The new exe:** on `web`, rename the release file to `lioneye-web.zip` and use the
   `web-v*` tag prefix (section 10); remove the bundled PoB; system-browser sign-in; the
   engine view in hidden WebView2 with the host bridge and resume-from-position;
   presence with the link token; `lioneye://` actions with `--link`, the pipe, tokens,
   the rate limit and the Save to PoB confirm; the file watch feeding the engine view;
   install on start; the minimum version check; trade data; the character import's fetch,
   its limiter and **Update** on an existing row (its start-up and level-up triggers come
   with step 6). **Gate:**
   - the import fetches only the account name in the person's settings, builds every
     address itself, and refuses names that don't match
   - one limiter carries every request, one character at a time, under half of each of
     GGG's rules, waiting out `Retry-After`; pressing **Update** repeatedly can't break
     15 a minute
   - a character not in the list (deleted, renamed or on another account) shows
     **Not found** and keeps its last build; any failure keeps the last build
   - an unchanged character's import stores nothing (same fingerprint)
   - **Update** in a tab reaches the engine view over the private channel, and is off
     with no engine view in presence
   - every `lioneye://` link, opened from a page on another site, does nothing
   - the engine view refuses to navigate anywhere but lioneye.dev
   - a `web-v*` release published as not latest leaves today's exe updating from `v*`
     releases and the README's download link working; the new exe finds and installs its
     own `web-v*` release
6. **Progress and the bar:** per-character `progress`, `apply_progress()` with the reset
   counter and row version, engine mode, visible tabs as views, set picks, characters
   created from the game log, the import's start-up and level-up triggers, and friends'
   progress in the Characters section. **Gate:**
   - a new level-2 character in The Twilight Strand creates its rows and becomes current;
     a party member's level-up creates nothing
   - only characters seen in this PC's log or picked by hand get rows; the account's
     other characters never appear
   - level-up imports run at most once every 3 minutes; a level-up inside the window is
     deferred, so the last one of a burst imports
   - a new character under an existing name resets that character's progress, build and
     league, and the next import brings the new character's build and league
   - a character added from a pasted code, then started in the game, becomes current and
     keeps its pasted build until the first successful import replaces it
   - a removed character stays removed while it's played, and comes back when it next
     becomes current
   - a log-created character not imported yet counts as the current league until its
     import
   - a log setting change starts the new log at its end; a game restart reads the fresh
     log from its start
7. **Verification before the cutover:**
   - a verifier subagent against this plan
   - a separate code reviewer
   - the UI copy check
   - step 3's and step 5's gates again, on the finished app
   - a test evening with the approved second account playing alongside Andy
8. **Cutover:** turn off the GitHub Pages workflow (the League page and atlas planner stay
   as last published), make `web` the new `main`, publish the new exe as a separate
   download (`lioneye-web.zip`), now marked latest so the README's download link points
   at it, update the README, and send friends the link. Today's exes then find no
   `lioneye.zip` in the latest release and stay as they are.
9. **One league later:** retire the GitHub Pages League page and atlas planner.

## 13. League page contributions

Every member can add to the League page. An entry is live at once; its owner and admins
can edit or delete it. The cheat sheets stay Andy's.

The League page also has a **Characters** section (section 1): every member's characters
with their progress and imported builds. It isn't made of entries; it comes from the
`characters` and `progress` tables, and stays separate from the reference builds below.

**How a friend adds something:**

1. **Add** on the League page opens a type picker (or **Add** in a section, already set
   to that section's type).
2. The type's form opens. It checks each field as they type and shows a preview of the
   card.
3. **Save**. The card appears for everyone at once.

**A type registry:** each type is one definition in the web app's code: its fields, the
checks and tidying it needs, and how its card looks. The picker, the form and the
preview read it. New types are added by Andy, in code.

**Checks happen in two places:**

- **In the browser,** by the registry: everything, including what only the browser can
  do (decoding a PoB code and stripping private details from it, parsing an atlas link).
- **In the database,** by one function, `save_league_entry()`, for both adding and
  editing (SQL can't run the registry or decode a code). Its checks are written by hand,
  a few lines per type: each type's shape, field sizes, link scheme and host, and the
  characters a PoB code may contain. A new type adds its few lines there, applied as a
  database change before the push that adds the type (section 10).
- Entries are only written through that function; there are no direct inserts or
  updates. An edit keeps the entry's type and owner, and keeps its upvotes; the card
  shows **Edited**.

**Types at launch:**

| Type | Fields | Checks and tidying | Card |
|---|---|---|---|
| Atlas tree | Title, notes, mechanics, a link (our planner, poeatlasplanner.com or GGG's) or a plan from the member's own saved plans | Read with the planner's own link parser (`web/src/atlas/lib/links.ts:461-476`), which also reads GGG's links (today's `atlasTreeUrl`, `web/src/state/atlas.ts:38-44`, refuses them). Only the plan itself (the `t=` part) is stored, so entries don't depend on any outside planner page staying up. A plan from the member's saved plans is copied in, since saved plans are private | Title, mechanics, points (counted when the card shows, from the tree data), **Open** in our planner |
| Trade search | Title, notes, build it's for (optional), a trade link | Must be a `pathofexile.com/trade/search/...` link. A link with the search inside it (`?q=`, as Lioneye builds them, `web/src/components/Gear/trade-query.ts:469-471`) is unpacked, so the card applies the viewer's league and search type as the Trade List does. A link copied from the trade site (`/trade/search/<league>/<id>`) keeps its search on GGG's side, so it's stored and opened exactly as pasted, with its own league | Title, build, **Search** (opens in the viewer's browser) |
| PoB build | Title, notes, a PoB code or a build link (pobb.in, pastebin, poe.ninja, maxroll, poedb, rentry, through the Vercel function) | A static **reference build**, separate from the Characters list and from guide builds. The code must decode, with its decompressed size capped. Private details are stripped: the `<Import>` element emptied (account, character, realm, `importLink` and hashes) and every item's `Unique ID:` line dropped (as Compare does, `web/src/components/Compare/run.ts:44`). The code is stored on the entry; its results come from the results cache (section 6) | Title, class and ascendancy, main skill, key stats (default loadout and main skill; PoB's saved stats until calculated), **Open** (read-only in the guide), **Copy code**, **Use in my guide** (copies it into the person's own guide builds) |
| Regex string | Title, the string, where it's used (vendor, map device, stash, other), what it matches | Within the game's search box limit: one shared constant with the gem regex (today 50, `web/src/state/gem-regex.ts:8`; guides say the game now takes 250; step 4 checks in game and sets it) | Title, where, the string, **Copy** |
| Video or link | Title, link, what it covers, optional start time | Parsed as a URL: `https` only, no user name or password in it; the card shows the real host. For YouTube, the start time replaces any `t=` already in the link | Title, host, what it covers, **Open** (new tab) |
| Cheat sheet | Andy only | Admin-only type | As today's cheat sheet sections |

**Upvotes:** one per member per entry, toggled by tapping it. Each section sorts by votes,
then newest. Members can see who voted; the count is worked out when the page loads.

**Safety:**

- All text shows as plain text, never as HTML; links open in a new tab with no access
  back to the page. `javascript:` and other non-`https` links, look-alike hosts for the
  trade site, and links carrying a user name or password are refused.
- `save_league_entry()` caps sizes and limits how many entries a member can add a minute.
- Nothing is embedded or fetched by the page except build links, through the Vercel
  function's allowlist.

**Leagues:** the page isn't split by league. Its content mostly carries over from league
to league. The league name it shows is the current challenge league, picked from the
trade site's league list the exes upload (`gamedata`) by the rule in section 3, or Andy's
hand-set name in `season`; between leagues it shows none. A league change only updates
the name, never hides entries. Before each league starts, Andy has Claude review the page for what needs
changing, for example:

- trade links copied from the trade site, which keep their old league
- atlas trees and farming notes the new patch changes (only the current atlas tree
  ships, so an older plan's point count can be off until it's updated)
- reference builds that need updating

**Moving today's page** (step 4): today's League page content (`strats/`) is imported
once as entries owned by Andy, each run through its type's tidying. That cleaning
matters: today's Flicker Strike Slayer build (`strats/builds/flicker-strike-slayer.txt`)
still carries 29 item `Unique ID:` lines inside its code. Every kind of card on today's
page gets a home:

- builds and their per-build headings
- single and multi-link trade cards
- the regex card (`strats/index.html:359`)
- Holy Relic upgrades (`strats/index.html:266-320`)
- each atlas card with its mechanics
- links to `gear.html`, which die when GitHub Pages retires, so they become entries
  that open the guide instead
