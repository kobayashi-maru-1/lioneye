# Build lab: Claude designs PoE 1 builds with real PoB numbers

Andy asks Claude (Claude Code or a claude.ai chat) to design a build. Claude asks about playstyle, budget and
defences, proposes concepts from a game database, completes them with optimizers that run headless Path of
Building, and returns 2–3 finished options with PoB codes, numbers, cost and blind spots.

Status: phases 1–7 built 2026-11-25; phases 8–9 built 2026-11-26; the Covens ladder crawl ended 2026-11-27 with 301 reference builds; phase 10 (learn from similar builds) built 2026-11-27; phase 11 (learn gear from references) and phase 12 (minion damage) built 2026-11-28.

## Decisions

| Topic | Decision |
|---|---|
| Game | PoE 1 only (PoB Community) |
| Goal | Budget endgame builds: strong for a set currency budget |
| Where | Lioneye repo, `build-lab/` (Python, not part of the app) |
| Database | SQLite, one file per PoB release, built from PoB's own data so it can't disagree with the evaluator |
| Database releases | Built and published automatically, daily check: release `db-<PoB version>`, prerelease, `--latest=false` |
| Updater safety | Data releases never become `releases/latest` (prerelease + `db-` tag); the workflow fails if latest isn't `v*` |
| Prices and popularity | Not in the game database: fetched per session (poe.ninja), phase 5 |
| Skill | The design workflow becomes a reference in poe-build-expert; the engine stays here. The skill must still work with no Lioneye app running |
| Checkpoints | After phases 1–2, then per Andy |
| Defence floors | Weighted, not absolute (2026-11-25): down to 70% of a floor a miss is a penalty, ln(damage) − 2 × shortfall, so 10% of a floor ≈ 20% damage; below 70% it's a hard rule. Resists, chaos and PoB warnings stay hard. In concepts and the back-test |
| Uniques vs rares | Per slot, a unique wins only when it beats the best rare the lab can craft for that slot (2026-11-26). Candidates are the uniques ladder players of the skill use; with no budget the lab aims for the strongest items whatever they cost |

## Phases

| # | Phase | Status |
|---|---|---|
| 1 | Benchmark eval speed; prove PoB's in-memory calculator works headless | Done |
| 2 | Game database: builder, checks, client, daily release workflow | Done (first release pending the workflow's first run) |
| 3 | Worker pool and eval API (full load, calculator deltas, in-memory gem changes) | Done |
| 4 | Optimizers: gem links, tree pathing, gear (synthesized rares), jewels | Done |
| 5 | poe.ninja prices and popularity; novelty score | Done |
| 6 | Design workflow in the skill: interview, concepts, checkpoints, report; the lab notebook (below) | Done |
| 7 | Back-test on known strong builds | Done |
| 8 | Best item per slot: uniques compete with rares; per-skill unique data from a ladder crawl | Done; Covens crawl finished (337 characters) |
| 9 | Reference builds: ladder characters and web guides of the same skill; every design compared with them | Done; 301 ladder builds |
| 10 | Learn from similar builds: start from the skill's common passives and supports; explain popular choices | Done |
| 11 | Learn gear from references: bases, common mods, influence mods (priced from poe.ninja); explain them | Done |
| 12 | Minion damage: minion counts at PoB's limit everywhere; the spec names the spectre | Done |

## Lab notebook (phase 6): what the designer learns and remembers

Every run records what it found; later runs read it before searching. Decided with Andy 2026-11-24.

**What it holds:**
- tried concepts (numbers, cost, verdict);
- discovered interactions;
- PoB blind spots (e.g. generous trigger supports, jewel-socket probes);
- Andy's feedback after playing a build;
- Andy's preferences.

Every entry carries the patch, PoB version, evidence and date. Entries from an older patch are re-checked before
they're trusted. Findings that keep holding up gain weight in which concepts get proposed first; ones a patch or
a playthrough contradicts lose it.

**Storage, all in the Lioneye repo, no artifact:**
- `build-lab/notebook/`: JSONL per kind, plus markdown for longer lessons. This is the source of truth;
  SQLite is only a throwaway query index rebuilt from it.
- Findings and concepts are committed (public). Preferences and feedback on Andy's own characters go to a
  git-ignored local file on his PC.

**Writing:**
- Claude Code (VS Code or the Desktop app) writes directly.
- Claude Desktop chats write through a small local MCP server, `build-lab/notebook-mcp`, registered in Claude
  Desktop's config. Its tools read, add and sync (pull, commit, push). It uses the PC's existing git login for
  kobayashi-maru-1, so there's no token in the skill.
- Web and phone chats read from GitHub and hand back new entries for the next Desktop session to commit.
- Notebook entries commit and push automatically (no confirmation), like League page updates.

## Phase 1 results (PoB 2.68.1, tree 3_30, this PC: 20 threads, 64 GB)

Three real 3.30 builds (two spectre builds, one EK ignite).

| Operation | Time |
|---|---|
| PoB start-up | 2.7 s |
| Full XML load + calc | 0.9–2.3 s |
| PoB's misc calculator: one node added/removed, or an item swapped | 4–18 ms (median 6–16) |
| Gem change in memory (no XML reload), one recalc | 125–250 ms |
| Worker memory | ~470 MB each (largest build) |

Calculator throughput (node-add passes, EK build): 1 worker 194/s, 4 → 653/s, 8 → 1,139/s, 12 → 1,517/s.

**Verified:**
- The calculator's base pass equals the full load exactly:
  - Damage: FullDPS on the spectre builds, CombinedDPS on EK (EK's FullDPS is 0).
  - Defence: Life and TotalEHP on all three builds.
- An item swap through the calculator equals a full reload with the same change:
  - Coven build: FullDPS 202,980,250 and TotalEHP 27,595 both ways. Checked by a one-off script, not in the repo.
  - EK build: CombinedDPS 2,344,907, Life 4,804, TotalEHP 30,798 both ways. Independent verifier check.

**What it means:**
- Tree and gear search use the calculator (`calcs.getMiscCalculator`: addNodes, removeNodes, repSlotName +
  repItem, toggleFlask, conditions).
- Gem changes use in-memory edits plus a recalc (5–8× faster than reloading XML).
- A greedy tree step over ~1,000 candidate nodes takes about 1 s on 8–12 workers.

## Phase 2 results

`build-lab/db`: `build-game-db.py` runs `extract.lua` inside headless PoB and writes SQLite.

| Content | Rows |
|---|---|
| Gems (incl. transfigured, Vaal) | 874 |
| Support → active compatibility (PoB's own rules) | 74,467 |
| Item bases | 1,271 |
| Affixes (rollable domains, bench crafts, veiled) | 15,889 |
| Uniques (current variants; legacy variants with "Pre x.y" in the name dropped) | 1,344 (1,339 matched to poewiki acquisition data) |
| Passive nodes / edges / mastery effects | 3,274 / 6,468 / 353 |
| Stat lines (all sources), with PoB's parse; wrapped lines joined as PoB does | 33,929 (2,569 PoB doesn't fully parse) |
| Interaction tags | ~33,000 over 53 tags |

Size: 44 MB, 6 MB gzipped. Build: about 25 s.

**Checked by `check-game-db.py`:** 24 checks, including no extraction losses, no legacy variants, and wrapped
passive lines joined.

**Fixed after verification and review (2026-11-24):**
- PoB source download. PoB's manifest hashes CRLF files but GitHub serves LF, so a fresh download failed its
  checksum. The vendored `pob-headless.py` now accepts either. **The skill's copy has the same bug.**
- Workflow:
  - A failing check now stops publishing (`pipefail`).
  - The write token only exists in a publish job that runs no downloaded code.
  - lupa is hash-pinned.
  - poewiki is required.
  - Drafts and missing assets are repaired.
  - The guard tells "no latest" apart from API errors.
- Data:
  - Legacy variants are matched anywhere in the variant name.
  - Passive and mastery lines come from PoB's own processing.
  - Affix lines are joined like PoB's item parser does.
  - The poewiki row choice is deterministic (item page, then current, then drop-enabled).
  - Gem levels have interpolation and split reservation.
  - Extraction losses are counted.
- Client: lock for parallel calls, builds into a temp folder, refuses a build for the wrong PoB version,
  atomic writes, survives a corrupt cache, works offline from the cache, and keeps two versions.

**Changed from the earlier plan:**
- RePoE isn't used. PoB already has the affix pools, tiers and spawn weights.
- poewiki supplies only unique acquisition data: drop enabled, drop restricted, removal version.

**First workflow run (2026-11-24):**
- poewiki answered GitHub's runners with 403. `--require-wiki` stopped the build and nothing was published.
  The guard confirmed `releases/latest` is still v0.4.75.
- Fix: the builder tries the live wiki, then falls back to the committed snapshot `build-lab/db/wiki-uniques.json`,
  and records which one it used in meta.
- The snapshot is refreshed from a PC (`--save-wiki-snapshot`) each league.

## Phase 3 results

`build-lab/eval`: `evaluator.py` (`Evaluator`, `EvalPool`), `eval-ops.lua`, the `eval.py` CLI, and `test-eval.py`.

**Speeds (independent verifier's measurements):**

| Operation | Time |
|---|---|
| Probes through PoB's calculator | 5 ms on EK, 14–16 ms on the spectre builds |
| In-memory changes, including the ~20 ms rollback snapshot | 130–270 ms |
| Support trials | 110–180 ms each |

**Equivalence tests (99/99 pass on 3 builds, none skipped):** every fast path gives the same numbers as editing
the XML and reloading it, and every tested change has to move a number. Covered:
- passive allocate, including path, and deallocate, including dependents;
- mastery with a chosen effect, and refusal of an effect already taken;
- item swap and flask on/off, matching the XML and surviving a save;
- gem disable and gem replace at an explicit level, plus support trials;
- config input;
- rollback after a bad op, a calc error, or a main-skill change;
- a 3-worker pool against a single process, for probes, apply and support trials.

**First tools on top, times on this PC with 12 workers including start-up:**

| Command | Work | Time |
|---|---|---|
| `node-power` | every reachable passive ranked by gain per point, ~1,500 | 7–11 s |
| `supports` | each support in the main group swapped for every compatible support | 16–34 s (610–855 trials) |

**Fixed after verification and review:**
- PoB calc errors were silently swallowed; `apply` wasn't atomic; the main skill could change unnoticed.
- Masteries applied every option at once; gem swaps lost the requested level.
- Flask active state wasn't saved; slots weren't validated.
- A dead worker left the pool out of sync.

**Found by the stronger tests:** the calculator doesn't match a real deallocation when the removed nodes include
a socket holding a jewel (cluster subgraphs). Such probes are now refused, and `apply` handles them exactly.

**Second review fixes:**
- A mastery effect already taken on the tree was accepted and inflated numbers; it's now refused, as in PoB.
- A calc error while choosing the main skill on load was swallowed.
- A failed rollback was silent; it now raises `BuildLost`, which breaks the pool.
- Mixed results across workers now break the pool, and so does use after close.
- Numeric fields are validated, and PoB's error text is trimmed.

Compatibility comes from PoB's own check against the live main skill, not the database.

**Resolved:** spectre Congregation toggle. Disabling it in memory equals disabling it in the XML. PoB's own
answer is that Congregation doesn't change those builds' FullDPS.

**Not done:** a persistent local server, so separate tool calls don't each pay ~5 s of worker start-up. Phase 4
optimizers run in one process, so they don't need it. Revisit if interactive what-ifs feel slow.

## Phase 4 results

`build-lab/opt`: objective.py (rules), gems.py, tree.py, gear.py (gear and jewels), the `opt.py` CLI and
`test-opt.py`.

**Decisions (Andy, 2026-11-24):**
- **Tree:** improve existing trees and grow trees from a class start.
- **Default rules:** capped resists, chaos at 0% or better, requirements and mana met, EHP not below the start.
- **Crafted rares:** real affixes, tiers T1–T3, 3 prefixes and 3 suffixes including one bench craft, mid rolls.

**Rules as built:**
- **Resists:** an element is exempt only when all its hits are taken as another type. This is what makes
  Coven's "cold and lightning taken as fire" build pass.
- **PoB's warnings:** they count as hard rules. The main skill's cost is checked the same way for probes and
  the main calc.
- **Rules broken at the start:** they may not get worse, rule by rule, and fixing them earns nothing unless
  `--fix-start-breaks` is set.
- **`tree-build`:** repairs every rule as far as it can.

**Results on three builds (the metric's change; no rule made worse, EHP kept):**

| Build | gems | tree | gear | jewels |
|---|---|---|---|---|
| EK (CombinedDPS) | +19% | +56% | +15% | +19% |
| Wretched Defiler (FullDPS) | +40% | +4% | +6% | +4% |
| Coven (FullDPS) | +138% | +23% | +22% | +1% |

**Growing EK's tree from the Marauder start (Chieftain):**
- 7.05M CombinedDPS, against 3.13M for SpicySushi's hand-made tree.
- EHP 32.9k, at or above the original's 32.2k.
- No rule broken, 123/8 points, about 110 s.

**Checks:**
- `test-opt.py`: 45/45 on three builds, none skipped. That's 12 rule unit tests, plus never-worse, saved-XML
  fidelity, budgets and the no-pricey-gems check per optimizer.
- `test-eval.py` still passes.

**Fixed after verification and review:**
- **Resist rule:** the first version passed an element when the enemy dealt none of that damage, or when armour
  or suppression cut the hits.
- **Rules broken at the start:** a full fix used to outrank any DPS loss (EK's gems lost 20% to fix mana).
  This is now opt-in, and broken rules can no longer trade against each other.
- **Swap search:** the conflict check never fired, so some probes counted floating paths.
- **Jewels:** nearly every socket was skipped.
- **Gear:**
  - changes weren't verified with a real recalc;
  - made-up items dropped implicits, sockets and quality;
  - relic uniques weren't protected.
- **Tree-build:** it ignored the build's own point budget.

**Known limits:**
- **Recovery:** PoB's EHP doesn't count recovery such as leech and regen. Keystones are kept by default for
  that reason, but small recovery nodes can still be traded away.
- **Trigger supports:** "Cast when Stunned" and the like may be modelled generously by PoB.
- **Gear bases:** gear keeps each slot's base, and influenced or eldritch affixes aren't in the pool.
- **Prices:** none yet (phase 5), so "good crafted" is a tier choice, not a budget.

## Phase 5 results

`build-lab/market`: net.py, ninja.py, rarecost.py, trade.py, budget.py, buildcost.py, popularity.py, the
`market.py` CLI and `test-market.py`. The optimizers gain `--budget`, `--trade-check` and a novelty score in
their report.

**Decisions (Andy, 2026-11-24):**
- **Popularity:** GGG's public ladder plus a small daily sample of public characters, because poe.ninja's
  builds API is closed to third parties.
- **Rare prices:** a tier-based estimate during search, then trade checks for the final picks.
- **poe.ninja:** fetched directly with a local cache.
- **User-Agent:** `lioneye-build-lab/0.1`, no contact. The poewiki fetch was changed to match.

**What it found on the live league (Covens):**
- **Prices:** a divine is 181 chaos. Mageblood (4 flasks) is 240 divine, Headhunter 260, Spell Echo 20/20 0.48.
- **Awakened gems:** most aren't in the Covens economy; only Empower, Enhance and Enlighten are listed. An
  unlisted Awakened or exceptional gem counts as unavailable, not cheap.
- **Build costs (known items only):** EK 782 divine, Coven 75. Coven's Mageblood is saved as a rare in its PoB
  file, so it isn't priced.
- **Popularity:** 3,000 ladder characters and 75 public samples, read in about 3 minutes. Elementalist leads,
  and EK is the most common main skill. Novelty: Necromancer spectres 0.97, Chieftain EK 0.73.
- **Budget runs:**

  | Build | Gems with 1 divine | Gear with 3 divine |
  |---|---|---|
  | EK | +19% for 0.92 | +15% for 0.98 |
  | Defiler | +40% for 0.31 | nothing affordable helped |
  | Coven | +138% for 0.50 | +2% for 2.82 |

  Never worse on any of them; every purchase is in the ledger.
- **Trade checks:** they came in well under the first estimate table (wand 0.16 vs 0.83, belt 0.07 vs 0.37,
  boots 0.05 vs 1.9). The table was cut to about a third, still above those prices. Re-check it each league.

**Fixed after review:**
- **GGG throttle:** it could have earned 30–60 minute trade bans. It now reads every listed rule, honours
  restricted states, waits out whole windows with a margin of two, and stops instead of sleeping past 5 minutes.
- **`cost --trade-check`:**
  - local armour and weapon mods matched global stats;
  - searches fell back silently;
  - items with no matched mods got a base-item price.
- **Pricing:**
  - foil uniques were never priced;
  - unique shares in novelty were always 0 ("Name, Base" titles).
- **Other fixes:**
  - leagues with spaces crashed;
  - the main-skill guess counted aura and warcry setups;
  - one character's error lost a whole refresh;
  - unlisted gems were dropped silently;
  - item-granted skills were priced;
  - too many trade searches ran per item;
  - refunds drifted with rounding.

**Known limits:**
- The rare-cost estimate is a heuristic.
- Unique prices use the most-listed variant, not the item's own roll.
- The popularity sample is 75–80 characters, so small shares are noisy.
- Novelty covers the archetype (ascendancy plus main skill), not item or tree choices.

## Phase 6 results

**Built:**
- `build-lab/design/concept.py`: a short spec becomes a finished build (skeleton, uniques, tree, supports,
  crafted rares, jewels), with numbers, cost, novelty and a PoB code. `test-design.py`.
- `build-lab/notebook/notebook.py`: the lab notebook (JSONL in the repo, private kinds in a git-ignored folder,
  weights from checks, SQLite index). `test-notebook.py` runs against a throwaway remote.
- `build-lab/notebook-mcp/`: the notebook as a local MCP server for Claude Desktop, with an install script.
  `test-server.py`.
- `build-lab/manifest.txt` and `make-manifest.py`: the files a chat sandbox downloads.
- The skill (new zip): `references/design-workflow.md` (notebook, interview, concepts from the game database,
  screening, checkpoint, finishing, report, recording) and `scripts/build-lab-fetch.py`.
- The notebook starts with six blind spots from phases 3–6, each with its evidence.

**Decisions:**
- **Notebook writes:** git plumbing straight onto `origin/main`, so a push never touches the clone's working tree
  or branch, whatever else is uncommitted there.
- **pob-headless.py:** the repo copy is the source; the skill gets a copy when it's repackaged.
- **Chat sandboxes:** they download the engine from raw.githubusercontent.com using the manifest.

**Found while testing, and fixed:**
- **Price-fixed gem listings:** Fireball 20/20 was priced at 11.4 divine from three price-fixed listings.
  Ordinary gems now cost the cheaper of a max-level listing and a level 1 copy levelled by the player.
- **Trigger supports:** PoB counts Cast when Stunned as firing at its cooldown (no stun rate), so the gem
  optimizer chose it over Spell Echo. It now never picks Cast when Stunned, Cast when Damage Taken or Cast on
  Death.
- **Tree points on resists:** a tree grown under the resist rules spent its points on resists. Cyclone screened
  at 121k DPS that way, 513k without. The tree now grows without those rules, and gear caps resists.
- **Drop-only bases:** the base picker chose level-84 drop-only bases; it now skips them.
- **Budget:** starting gems are now charged too, since a concept owns nothing.

**Fixed after review:**
- **Notebook data loss:**
  - A failed read of a notebook file on main could have pushed a rewritten file holding only the new lines.
  - Git failures other than "offline" (a timeout, a missing `origin/main`, a temp-file error) dropped public
    entries.
  - `sync` could delete an entry queued while it pushed.
  - Public entries now go to the queue before the push and leave it only once pushed.
  - Git runs without prompts.
  - Local files are written under a lock.
- **Notebook privacy:** public entries could carry any field (a character name in `build`) and point at
  private entries. Now each public kind has a fixed field list, refs must be public, and check ids no longer
  repeat a private entry's title.
- **Chat fetch:** run from the repo root, it would have deleted the clone's `build-lab`. It now refuses folders
  inside a git clone and folders it didn't make, and swaps the new copy in with renames.
- **Manifest:** it listed untracked files, which GitHub wouldn't have. It now lists tracked files only.
- **Self-levelled gem prices:** ignored the listing minimum and treated a missing price as free.
- **Concepts:**
  - `--xml --budget` charged a loaded build for gems it owns.
  - A unique or item-text weapon got no default shield.
  - A `"none"` flask crashed.
- **MCP server:** it now negotiates the protocol version, and bad argument types come back as tool errors.

**Concept runs (Covens, PoB 2.68.1, level 95, 10 divine):**

| Concept | Mode | DPS | EHP | Spent |
|---|---|---|---|---|
| Fireball Elementalist | full | 1.05M | 7.1k | 9.28 |
| Fireball Elementalist, EHP floor 15k | full | 1.29M | 15.9k | 10.00 |
| Cyclone Slayer, EHP floor 15k | full | 2.75M | 15.2k | 9.99 |
| Absolution Necromancer | quick | 239k | 7.7k | 3.24 |

**Timing:** a full run takes 1.5–2.5 minutes, a quick screen about 1.5.

**Results:**
- Resists were capped and no rule was broken in the full runs.
- The Fireball runs bought Spell Echo, Invert the Rules, Arcane Surge and Controlled Destruction.
- The run with the floor ended with more damage than the one without. The search is greedy, so its result
  depends on the path it takes. Phase 7 should run several orders or seeds before trusting one result.

**Known limits:**
- No anoint optimizer: PoB warns about the empty amulet anoint.
- Flasks are plain bases.
- The concept spec has no cluster jewels, spectres or minion choices.
- Interview answers map to an EHP floor by hand.

## Phase 7 results: back-test on guide builds

Andy's choices (2026-11-24):
- **Comparison:** both. Same uniques (tests the optimizers), and same budget designed from a spec (tests whole
  designs).
- **Builds:** current patch only (the nine 3.29–3.30 guides in `backtest/builds.json`).
- **Findings:** fix clear optimizer weaknesses, re-run to show the gain, record findings in the notebook, and
  list the bigger redesigns.

**Built:** `build-lab/backtest/backtest.py` (`run`, `report`) and `test-backtest.py`. Three modes per guide:

| Mode | The lab gets | It must hold |
|---|---|---|
| uniques-match | The guide's uniques and delivery support; it rebuilds the tree, supports, rares and jewels on a budget equal to the guide's rares and supports | The guide's EHP and defence profile at 95% |
| uniques-free | The same | Resists and chaos only |
| budget | A spec of the guide, no uniques, the guide's whole cost | The guide's EHP and profile at 95% |

**Rare pricing, changed mid-phase at Andy's correction.** Six T1 mods aren't mirror-tier: price follows what
buyers want and how the mods combine. `market/rarecost.py` now prices each mod by tier and demand (life,
resists, suppression, gem levels, crit multi count; light radius or thorns don't). Only wanted mods that suit
one kind of build earn the "hard to hit together" markup. The T2 cap is gone: crafted rares start at T2, drop a
tier where the budget is short, and `gear.upgrade_tiers` moves single mods up where it allows. The guide's
rares are read back to tiers and priced the same way, so both sides use one yardstick. Trade prices are
reported beside it, not used for the budget: the trade site can't price most strong multi-mod rares.

**Found and fixed:**
- **Delivery supports:** stripping Ballista Totem left a totem tree with nothing to support; totem, trap,
  mine and trigger supports now stay with the main skill.
- **Unspent ascendancy points:** when no node passed the rules, points stayed unspent; the best of the rest is
  now taken.
- **Near-miss floors:** 1.89 against 1.91 movement speed counted as broken; floors are now 95% of the guide's.
- **One guide's error ended the run;** each guide is now caught on its own.
- **Disabled spare gems counted as links:** the lab put 7 gems in a 6-socket body armour (PoB warns but still
  counts them). Summon Raging Spirit fell from an overstated 127% to 68%.
- **Flat mana-reservation warning:** "unreserved Mana is negative" was a flat shortfall, so the optimizers
  couldn't make progress on it. It's now graded by the overdraw. Holy Relic uniques-free 128% (broken) to 166%
  (clean); Wretched Defiler uniques-match 8% (one support) to 37% (five).
- **Thin trade prices:** a 1.8-divine wand came back at 728 divine from one listing. Prices from fewer than 3
  listings are flagged and left out of totals.
- **No EHP, no floors:** PoB gave Holy Relic no total EHP, which dropped its whole defence profile. Floors now
  hold without it: 166% with 2.0k life became 41% with 5.8k life, every rule met.

- **Review fixes (2026-11-25):** delivery supports count only when enabled; a guide's rares are read back to tiers
  even when two mods share a line; ranges like "(60-80)" in item text resolve before pricing; prices of gem-level
  mods for minions and sockets were raised; seeds are picked by hard rules first, then utility.
- **Resist floors chased by the tree:** the tree step grew toward the elemental and chaos max-hit floors with
  passives (Chaos Inoculation clears the chaos one outright). Those floors now wait for gear, which fixes them more
  cheaply.
- **No step could turn an aura off:** Righteous Fire ended 47 mana short and Soulrend's budget design 2,928 short,
  because every step could only add mana. A new step after gear turns off side skills (auras, heralds, golems)
  one at a time while reservation is overdrawn, refunds them and any supports left idle, and never touches the
  main group or weapon swap. The overdraw shortfall is no longer capped at the pool, so each aura turned off counts.

**Final results** (2 seeds, best kept; % of the guide's number; * = a hard rule still broken; ~ = a floor missed
inside the weighted band):

| Guide | Uniques + floors DPS / EHP | Uniques, no floors DPS / EHP | Budget DPS / EHP |
|---|---|---|---|
| Ethereal Knives Ignite | 154%~ / 142% | 409% / 37% | 58%~ / 205% |
| Holy Relic Necromancer | 69%~ / – | 166% / – | 4%~ / – |
| Kinetic Fusillade Totems | 6%~ / 67% | 52% / 19% | 0%* / 24% |
| Penance Brand | 19%~ / 112% | 43% / 8% | 1%~ / 68% |
| Righteous Fire | 13%~ / 72% | 61% / 20% | 6%~ / 92% |
| Soulrend Occultist | 162%~ / 95% | 292% / 49% | 5%~ / 95% |
| Soulrend of the Spiral | 19%~ / 94% | 107% / 7% | 0% / 101% |
| Summon Raging Spirit | 80%~ / 159% | 158% / 50% | 2% / 428% |
| Wretched Defiler Spectres | 48%~ / 124% | 82% / 57% | 0%~ / 96% |

Only Kinetic Fusillade's budget design still breaks a hard rule (EHP under 70% of the guide's). Soulrend
Occultist's budget design fell from 22% to 5%: the 22% kept seven auras it couldn't pay for.

**Weighted floors against hard floors** (uniques + floors, same code otherwise): Spiral 2% to 19%, Kinetic
Fusillade 1% to 6–8%, Penance 10% to 19%, Ethereal Knives 97% to 154%, Soulrend Occultist 120% to 162%, Defiler
37% to 48%, Summon Raging Spirit 64% to 80%, Holy Relic 63% to 69%; Righteous Fire about level (15% to 13%). Seven
of nine runs that broke a hard rule now meet them all.

**What it says:**
- **Damage alone, the optimizers are strong:** with the guide's uniques and no floors they beat five of nine
  guides, because they spend everything on damage (EHP 7–57%).
- **Floors were the weak point; weighted floors fixed most of it.** Under hard floors repair mode minimized the
  sum of shortfalls and ignored damage, so one keystone that cleared a floor won whatever it cost (Righteous Fire
  took Chaos Inoculation and kept 3%). Trading floors against damage lifted every guide but Righteous Fire.
- **Kinetic Fusillade and Righteous Fire stay low** (6%, 13%): both guides use cluster jewels, which the lab
  keeps but can't tune around, and Righteous Fire's damage scales with life, which the floors also draw on.
- **Budget mode can't match unique-reliant guides** (0–6% on seven of nine): it can't buy uniques.
- **Seeds matter:** results vary several-fold by step order (Soulrend of the Spiral 93M vs 539M); run at least
  two.
- **The rare model runs high on ordinary rares:** a median 2.8× trade on 61 rares priced from 3+ listings. That
  sample leaves out the strong rares nothing comparable is listed for.

**Redesigns for Andy to choose from:**
1. **Weighted floor objective (built 2026-11-25, Andy's pick):** floors are a soft penalty (weight 2) traded
   against log damage above a hard minimum of 70% of each floor. Results above.
2. **Unique selection in budget mode:** pick uniques by damage or defence per divine from poe.ninja.
3. **Budget across slots:** spend by marginal gain per divine across all slots, not greedily slot by slot.
4. **Rare model calibration** against trade data (needs a way to handle "nothing comparable listed").
5. **Cluster jewels:** the lab can't build them; the guides' are kept as-is in uniques modes.
6. **Which auras to drop:** the side-skill step drops the aura that frees the most mana first; when no single
   one fixes the overdraw, two cheaper drops might cost less damage.

**Notebook:** seven blind-spot entries (floor collapse, disabled spare gems, the mana warning, thin trade
prices, the rare model's bias, seed spread, no step to turn an aura off).

## Phase 8 plan: best item per slot

Andy's goal (2026-11-26): every design uses the best items for that build. Some builds need an enabling unique;
others are best with rares rolled for the right mods. The designer must not prefer uniques unless they're the
right choice for that build.

**Andy's choices:**
- **Candidates:** uniques that ladder players of the skill use (not every unique).
- **No budget:** aim for the strongest items whatever they cost (T1 rares, any unique); the report gives the cost.
- **Unique data:** poe.ninja's builds API is closed to outside tools (its API docs), so a crawl of GGG's ladder
  builds per-skill counts. It takes hours (GGG allows about 90 character reads per 30 minutes), so it **never
  starts without asking Andy first**, every time.

**How it works:**
1. **Crawl** (`popularity.py crawl`): read about 300 public ladder characters (about 3 hours; 900 until 2026-11-27), resumable, and
   keep only counts: per main skill (and ascendancy), how many characters use each unique in each slot. Cached per
   league; the designer warns when it's over a week old or missing and asks before refreshing.
2. **Candidates** per slot: uniques used by at least 10% of the skill's sampled characters (minimum 5
   characters). A skill with fewer goes without unique candidates (or Andy pastes a list) and the report says so.
3. **Rares first:** the gear step crafts the best rare for every open slot as today (T1 with no budget).
4. **Uniques compete:** each candidate is equipped in place of that slot's rare and measured under the rules. With
   a budget, swaps are taken by gain per divine across all slots (the rare's cost refunded); without one, the
   best result wins. Two-handed weapons free the offhand; rings try both slots; a body armour unique is priced
   with the links the main skill needs.
5. **Rebalance:** after a swap the remaining rares are re-crafted (resists and attributes shift), then gems and
   tree again.
6. **Spec uniques stay:** a unique named in the spec is the user's choice and is never swapped out.

**Tasks:**
1. Crawl and per-skill counts in `popularity.py` (+ `market.py popularity --crawl`), checkpointed; tests on a
   saved character fixture (no network).
2. Candidate lists by slot from the counts, with the thin-sample rule and a pasted-list override.
3. Unique-vs-rare step in `gear.py` (gain per divine across slots with a budget, best result without), wired
   into `concept.pipeline` after jewels; T1 rares when there's no budget.
4. Report: chosen items per slot, the rare each unique beat (and by how much), uniques tried, data age.
5. Unit tests with a stand-in pool; design test `--run` still passes.
6. Ask Andy before the crawl; then re-run the budget back-test and compare the uniques chosen with the guides'.
7. Verify subagent, review subagent; README, plan results, notebook.

## Phase 8 results

**Built:** `market/popularity.py` crawl (`crawl`, `crawl_status`, `candidates`; `market.py popularity --crawl /
--crawl-status / --skill`), `opt/uniques.py` (`compete`), wired into `concept.pipeline` after jewels, with a
`uniques` section in the report; `unique_candidates` in the spec; T1 rares without a budget. Tests: optimizer
61, market 57 offline, design 30 with a full run.

**Found on the way:**
- **Self-damage wasn't a rule.** The lab's Righteous Fire design (budget, no floors) lost 1,370 life a second
  net (Righteous Fire burned 1,626, regen 256): dead in seconds. PoB shows net regen but doesn't warn. New hard
  rule, `sustain`: with self-damage (TotalBuildDegen), net life regen and total net regen must be 0 or more,
  graded by the net loss. All nine guides meet it; only Righteous Fire and Ethereal Knives burn themselves.
- **With the rule, the lab picks the guide's uniques.** The Righteous Fire spec at 30 divines, with four of the
  guide's uniques as candidates: before the rule none beat the crafted rares (684k damage, unsustainable); with
  it Cloak of Flame and Immortal Flesh win their slots (175k, sustained, no rule broken), the two the guide
  wears for the same reason. Annihilation's Approach and Kalandra's Touch still lose to rares.

**Review fixes:** a two-handed swap now refunds a unique offhand bought earlier; bows keep their quiver and
quivers are tried only with a bow; the crawl stops (and resumes later) on an outage instead of racing to "done";
GGG's `<<set:...>>` name markup is stripped; cheap uniques rank by gain per divine with a 0.05-divine floor
instead of all counting as 1 divine; probe errors and each losing unique's result are reported.

**Known limits:**
- Flasks and unique jewels aren't compared yet.
- A crawl resume counts by ladder rank; when the ladder moves between sessions a character can be counted twice
  or missed.
- The side-skill step drops skills only for reservation overdraw, not to fix sustain (a Blood Rage that can't
  be sustained stays and the rule stays broken).

**Crawl schedule (Andy, 2026-11-25):** characters are read only between 01:00 and 04:00. `market/schedule-crawl.ps1` registers a nightly task (Covens, nights of 26–30 November) that resumes the crawl, reads nothing outside the window even when started by hand, stops a minute before 04:00, does nothing once the crawl is finished, and expires. Progress: `%LOCALAPPDATA%\poe-build-expert\crawl-log.txt`.

Night 1 (26 November) read 176 of 900 characters (148 reference builds) and then stopped at 02:14 on a brief DNS failure: the crawl treated any network error as an outage and quit, losing the rest of the window. Fix: inside a night window an outage (no connection, or 5 HTTP failures in a row) waits `CRAWL_RETRY` (2 minutes) and reads the same character again, until the window ends, then pauses for the next night. Run by hand (no window), an outage still stops the crawl.

**Crawl data for every chat (Andy, 2026-11-26):** reference builds keep the account and character names and ladder rank (the ladder shows them publicly; they let the lab read a build's current copy later), reversing the earlier name stripping. The night task runs with `--publish`: after a night that read something, `market/crawldata.py` pushes one gzip file per league (crawl counts plus every ladder build) to the repo's `crawl-data` branch, as a single commit that replaces the branch (force-push), so main stays light and old crawls don't pile up. A chat sandbox without the crawl downloads it on first use (the designer's unique candidates and `refs.py`); `market.py popularity --fetch` forces a fresh copy. Night 1's 148 builds were saved before this change and have no names.

**Crawl ended at 376 (Andy, 2026-11-27):** "300 builds are enough." Night 2 took the crawl to 376 of 900 characters (337 read, 301 reference builds; two 30-minute waits on GGG's item-read limit held it to about 200 a night). The Covens crawl was marked finished there (`endedEarly` in its file), the night task removed and the result published. The sample is spread over the ladder by rank, so stopping early covers roughly the top 6,000 of 15,000, not the whole ladder. Future crawls default to 300 characters (`CRAWL_SAMPLE`), about two nights.

**poe.ninja in Andy's browser (Andy, 2026-11-27):** the crawl is a sample, and six of the nine back-test guide
skills had fewer than 5 crawled characters (Soulrend, Soulrend of the Spiral and Penance Brand had none), so the lab
tried no uniques for them. poe.ninja covers every character, but its builds API is closed to third parties
(poe.ninja/docs/api) and it refuses automated fetches (403). Andy chose "build it, capped": the skill's design
workflow (step 1a) reads poe.ninja's rendered builds pages in his own browser (Claude in Chrome or the Desktop
app's built-in browser), only with his yes at the screening checkpoint, at most 10 page views per design, never its
API or any other fetch (`refs.py add` refuses poe.ninja and pob.codes links), and opens characters only from
poe.ninja's own list. The notebook refuses poe.ninja character links in public entries (they carry names). Per finished concept it reads the
uniques 10%+ of the skill's characters wear (into `unique_candidates`, with the new `unique_source` naming where
they came from) and 2-3 similar characters' PoB exports (into `refs.py add`). Without a browser, Andy pastes them.

**Budget back-test with crawl uniques (2026-11-27, 2 seeds, no trade checks):** little changed. Only three of
the nine guide skills had 5+ crawled characters (Righteous Fire 5, Ethereal Knives 22, Raise Spectre 13); the
other six tried no uniques and match their earlier runs.
- **Ethereal Knives:** 10 uniques tried, none beat the crafted rares (Blunderbore +10% damage but fails its
  strength requirement). Damage 52% → 67% of the guide is seed spread (the two seeds: 2.4M and 1.2M), not uniques.
- **Righteous Fire:** 10 tried; Kalandra's Touch (12.4 div) won Ring 2 at −0.2% damage (why: below). Cloak of Flame,
  which won phase 8's 30-divine test, lost here (−3.5%, floors still short). 6% → 5% damage, 92% → 75% EHP.
- **Wretched Defiler:** 8 tried, every gain 0: the budget design's spectres do almost no damage (0%), so no item
  shows a gain. A budget-mode weakness from phase 7, not a crawl one.
- **Skipped:** Mageblood and Headhunter (over budget, correct); Foulborn Xoph's Heart (PoB has no Foulborn uniques).
- **Report gap (fixed 2026-11-27):** `gain` is the damage change only. Swaps and losing uniques now also carry
  `decidedBy` (rules / floors / damage / same), `ehp` and `moved` (the rules whose shortfall changed;
  `Rules.why()` in objective.py). The RF re-run shows Kalandra's Touch won on hard rules, not soft floors: it eased
  the mana overdraw and raised EHP (69k → 70k against a 149k floor, below the 70% hard minimum mid-run). Cloak of
  Flame lost on rules too: EHP +10% and physical max hit over its floor, but the other max hits dropped.

Budget mode's limits (phase 7) and thin per-skill coverage decide these results, not the crawl. The poe.ninja
browser step covers coverage for real designs; the back-test can't use it.

**Next:** phases 10–12 (below) are done; see their results.

## Phase 10 plan: learn from similar builds

Andy (2026-11-27): designs start from **the skill's common choices** (not one reference copied), and the optimizers
try to beat them, keeping a change only when it measures better. Reports **explain why** players pick what they
pick. At least **5 references** are needed to learn; fewer and the tree grows from the class start as today. Rare
mods per slot are **not this phase**.

**What's learned** (`design/learn.py`, from every reference of the main skill: ladder crawl, web guides,
poe.ninja characters):
- **Group:** references of the design's ascendancy when there are 5+; else of its class (then no ascendancy
  nodes are learned); else nothing.
- **Nodes:** each passive taken by at least half the group (keystones, notables, travel, masteries with their
  most common effect; ascendancy nodes with an ascendancy group). Cluster-jewel nodes and sockets are left out.
- **Supports:** the main group's supports at least half the group use, up to `links - 1`. With a budget, an
  awakened support starts as its plain version.
- Parsed per reference and cached (`learned.json` in the refs folder, by file content and PoB version).

**How a design uses it:**
- The tree resets to the class start, then takes the learned nodes, most common first, each with its path, while
  the point budgets allow; the usual greedy fill and swap search follow. Learned keystones are never refunded by
  the swap search (players take several for recovery PoB's EHP doesn't count); the explanation measures them.
- Learned supports replace the spec's `supports` (its `keep_supports` stay); the gem optimizer refines them.
- A spec can say `"learn": false`. The back-test learns from ladder references only (a guide can be a web
  reference of itself).

**Why (the report's `learned.why`):** the 10 most common keystones, notables, ascendancy notables and supports,
each measured on the finished design: in it, what removing it costs; not in it, what adding it (a node, with its
path) or swapping it in for the best current support would give. Each with `Rules.why()` (decided by, damage,
EHP, rules moved) and the points involved. Popular uniques are explained already by the unique step.

**Tasks:**
1. `design/learn.py`: read and cache references, group, common nodes and supports, `explain()`.
2. `opt/tree.py`: `build(start=...)` seeds learned nodes; `improve()`/`_removals()` take nodes to protect.
3. `concept.py`: learning in `complete()` and `pipeline()`, `learn` in the spec, `learned` in the report;
   back-test learns from ladder references.
4. Tests (offline: parsing, grouping, shares, seeding order), README, skill workflow.
5. Budget back-test with learning on the skills with 5+ references (Righteous Fire, Ethereal Knives, Raise
   Spectre), against the runs without it.
6. Verify and review subagents; plan results.

## Phase 10 results

**Built:** `design/learn.py` (`show`, `profile`, `common`, `explain`), `tree.seed()` and `build(start=)`, keystone
protection through the swap search and the pipeline's last tree pass, the spec's `learn` and `--no-learn`, the
report's `learned` section, the back-test learning from ladder references only.

**Choices made while building:**
- The seed takes the learned nodes next to the tree first, round by round, and only bridges a gap with the most
  common remaining node's path, then goes back to the rounds. Shortest paths first wasted about 15% of the RF
  tree on detours (100 of 104 learned nodes in 118 points; now all 104 and the 8 ascendancy nodes in 110).
- Two masteries never get the same effect; supports count only when 5 references show the skill's group; with a
  budget an awakened support starts plain and an exceptional one (Empower, Enlighten, Enhance) is left out.
- The `why` list puts keystones first, then the rest by share. A node in the design is measured alone (PoB's
  `removeNodes`), so a junction notable isn't charged with its branch (Barbarism: 57 points before). `--quick`
  screens skip `why`.
- A `--refs` back-test leaves its own reference out, so a skill with exactly 5 ladder references (RF) learns
  nothing there.

**Budget back-test, 2 seeds, no trade checks** (% of the guide's damage / EHP; before = the run without learning):

| Guide | Before | After | Learned from |
|---|---|---|---|
| Righteous Fire | 5.5% / 73% | 7.8% / 93% | 5 Chieftains: 112 nodes (95 kept), 5 supports (3 kept) |
| Ethereal Knives | 67% / 193% | unchanged | nothing: 3 Chieftain references (5 needed, of the ascendancy or the class) |
| Wretched Defiler | 0.1% / 98% | 0.1% / 113% | 5 Witches (class basis): 58 nodes (39 kept), 5 supports (none kept) |

- **RF:** both seeds improved (332k and 483k against 296k and 345k), within budget, no hard rule broken. `why`:
  Elemental Focus is worth 37% damage, Efficacy 26%; Unwavering Stance 5% EHP (stun immunity itself isn't in
  PoB's numbers); Barbarism 2.5% damage and 8% EHP; Hinekora measures 0 (PoB doesn't model it in this config).
- **Defiler:** the learned supports are the ladder spectres' (projectile spells: Pierce, Returning
  Projectiles); on the lab's spectre each costs about 26% damage, so the gem optimizer dropped them all. The
  budget design's spectres still do almost no damage (the phase 7 weakness). Learning supports for minion skills
  needs the spectre type, not just the skill.

Learning lifts a skill only when the references share its setup; the main limit is still how few references
most skills have (crawl of 300) and budget mode's own weaknesses.

## Phase 11 plan: learn gear from references

Andy (2026-11-28): learn **bases**, **common mods** and **influence mods** from the references' rares, and
**explain** the popular gear choices. Special and influenced bases are priced from **poe.ninja's base-type
prices** (the documented economy API the unique prices use). A slot is learned only when the references have
**5 or more rares** in it; a choice counts when at least half of those rares share it.

What a look at the references showed (RF, EK, Raise Spectre): players use special bases (Cogwork Ring, Focused
Amulet, Convoking Wand, Archdemon Crown), and many rares carry influence mods the lab can't craft today (DoT
multiplier rings, +1 Raise Spectre boots, Burning Damage helmets). Some bases cost 25–40 divines.

**What's learned** (`design/learn.py`, every reference of the skill, any class: gear follows the skill, not the
class), per slot (both rings count as one slot):
- **Base:** the most common rare base, when at least half the slot's rares share it.
- **Influences:** when at least half the slot's rares are influenced, the two most common influences.
- **Mods:** mod groups (PoB's, read back from the lines, influence mods too) on at least half the slot's rares.

**How a design uses it:**
- PoB's affix pool takes an influence and adds that influence's mods; an influenced rare's text carries
  "Shaper Item" (etc.).
- The gear step tries, per learned slot: the current base, the learned base (same item type; weapons too), then
  the learned influences on the better of those. Each rare starts from the learned mods it can roll, the greedy
  fill adds the rest, and a swap pass tries replacing each learned mod; the best item under the rules wins.
- Budget: a rare costs the rare model plus what its base costs over a white base (poe.ninja, item level 84+).
  An influenced base poe.ninja doesn't list can't be bought; a plain one counts as a white base. Tier upgrades
  keep the influence.
- Reference costs (the comparison and the back-test) add base prices the same way.

**Why (the report's `learned.gear.why`):** the 10 most common learned bases and mods, measured on the finished
design with probes: a mod in the design's rare, what removing it costs; not in it, what swapping it in for the
best same-type mod (or adding it to a free affix) gives; a base, the design's mods moved to the other base.
Slots holding a unique say so.

**Tasks:**
1. PoB side: `ev_affix_pool` influence option; influenced item text; check PoB reads it.
2. `ninja.Prices.base()` and `Budget.base_cost()`; `rarecost.estimate(..., base_cost=)`.
3. `design/learn.py`: read reference rares (base, influences, mod groups), `common_gear()`, `explain_gear()`.
4. `opt/gear.py`: base and influence candidates, learned-mod seeds and the swap pass, influence through tier
   upgrades and trade checks.
5. `concept.py`: pass learned gear to the pipeline, report section; reference costs with base prices.
6. Tests, README, skill workflow, `learn.py show` output.
7. Budget back-test (RF, EK, Defiler) against phase 10's runs.
8. Verify and review subagents; plan results.

## Phase 11 results

**Built:** influence mods in PoB's affix pool (and "Elder Item" text PoB reads back), poe.ninja base prices
(`Prices.base`, `Budget.base_cost`, the rare model's `base_cost`), reference rares read back to mod groups
(`learn.read_gear`, influence mods too), `common_gear()` and `explain_gear()`, the gear step's base and influence
candidates with learned-mod seeds, the report's `learned.gear`, influence through tier upgrades and trade checks
(the trade site's influence filters), and base prices in reference and guide costs.

**Choices made while building:**
- Gear is learned from every reference of the skill, whatever its class.
- A learned slot always runs the plain crafting too (the result without learning) and keeps the better. Seeded
  attempts run on the current base, the slot's original base and the learned base. Influences are tried on the
  best of those and on the learned base. A learned mod that adds nothing comes off, and the greedy fill then
  uses what it freed.
- A poe.ninja base row with fewer than 3 listings is no price: a plain base then counts as white, an influenced
  one as not for sale. One listing priced a Shaper/Hunter Unset Ring at 907 divines.
- A reference's influenced base that poe.ninja doesn't list adds nothing to its cost (the player owns it). A
  dual influence is priced as poe.ninja's pair ("Shaper/Elder"), else the first one.
- Without a budget, an unlisted influenced base can still be crafted; its estimate then leaves the base out.
- Known limits:
  - A pricier base or influence wins on any gain the rules see; the budget caps it, but it can starve later
    slots.
  - Plain listed bases now add their price to guide costs, so back-test budgets rose (RF 32 → 45 divines).
  - PoB has no influenced DoT-multiplier ring mod: the references' DoT rings stay unlearnable.

**Budget back-test, 2 seeds, no trade checks** (% of the guide's damage / EHP; before = phase 10):

| Guide | Before | After | Learned gear (ladder references) |
|---|---|---|---|
| Righteous Fire | 7.8% / 93% | 8.1% / 90% | Ring only: Cogwork Ring base (not kept), life (kept), fire resist, mana |
| Ethereal Knives | 67% / 193% | 69% / 180% | Gloves, boots, amulet: Focused Amulet (not kept), +1 physical gems (kept, worth 8% damage) |
| Wretched Defiler | 0.1% / 113% | 0.1% / 119% | Six slots: Convoking Wand and Twilight Regalia kept; minion damage on the wand worth 18% |

- **RF:** best seed 505k (483k before). Kalandra's Touch was no longer bought: next to the learned ring it
  costs 11% EHP and breaks the chaos max-hit floor. Cogwork Ring measures nothing: its "-1 prefix, +1 suffix,
  25% stronger suffixes" isn't modelled by the crafter (it still gets 3 + 3 plain-strength mods).
- **EK:** item rarity is the most common mod (95% of amulets); it measures 0 or less, as expected. Focused Amulet
  measures nothing in PoB here, at 22 divines.
- **Defiler:** "+1 to Level of all Minion Skill Gems" measures a loss on the lab's spectre: the budget spectre
  still does almost no damage (the phase 7 weakness), so gear can't show minion value yet.

Learning gear picks up the bases and mods PoB can value (gem levels, minion damage, ES); most popular choices
it can't value are loot (rarity), movement speed and Cogwork's affix rules. The gap to the guides is still the
budget's uniques and, for minions, the spectre model.

## Phase 12 plan: minion damage

Why budget minion designs do 0.1–3.5% of their guides' damage:
- **Count:** PoB's full DPS multiplies each skill by the gem's manual `count`. Lab designs leave it at 1 (one
  spectre, one Raging Spirit); guides set it (Defiler 11, SRS 20, Holy Relic 3). PoB computes the real limit
  (`ActiveMinionLimit`) but never uses it for the count; the Defiler guide's 11 is above PoB's limit of 6.
- **Spectre:** the skeleton never picks one, so Raise Spectre raises PoB's default (Summoned Phantasm). Ladder
  references can't say which spectre players raise: GGG's character data leaves it out.

Andy (2026-11-28): the count is **PoB's limit everywhere** (designs, references, guides), and the report says when
it changed a count; the **spec names the spectre**, asked in the design interview; the back-test copies the
guide's; a Raise Spectre design without one stops and says so.

**How:**
- After every load and every applied change, each minion gem's count is set to its PoB limit (recalculated once
  when a count moved). Several gems of the same minion skill share its limit: the main group's (else the first)
  gets it, the others keep theirs. Probes that change the main skill's limit (a "+1 maximum spectres" item, a
  gem level) correct full DPS by the difference, so the search values them.
- Spec `spectre` (a name like "Wretched Defiler", or PoB's id); `groups` entries may name one too. An unknown
  name is refused with a few close names.
- Reference measurements are cached under a new key (their counts change).

**Tasks:**
1. PoB side: count sync after load/apply (with what changed), the probe correction, a `spectre` apply op.
2. `concept.py`: the spec's `spectre`, check, report of changed counts; back-test spec copies the guide's
   spectre; reference cache key.
3. Tests, README, skill workflow (interview asks the spectre).
4. Budget back-test on the minion guides (Defiler, SRS, Holy Relic) against phase 11.
5. Verify and review subagents; plan results.

## Phase 12 results

**Built:** minion counts synced to PoB's limit after every load and change (`syncMinionCounts`, logged as
`counts` from a load; the report's `minionCounts` and `countsChanged`, the back-test's `countsChanged`, a
reference's `countsChanged`), the probe correction (`countFix`), the `spectre` apply op, the spec's `spectre`
(required for Raise Spectre, refused elsewhere), the back-test copying the guide's spectre, and a new reference
measurement cache key.

**Choices made while building:**
- Gems sharing a limit split it: the leader (the main skill, else the first) gets what the others leave, at least
  1; the others keep theirs, cut only where they'd leave the leader nothing. Only gems Full DPS counts take a
  share. A Vaal gem's two skills: the first seen sets the count, and probes don't correct it.
- Absolution, Dominating Blow and Holy Strike also hit themselves: with a count above 1 their "count skill damage
  once" option goes on, so only the minions are multiplied.
- The probe correction counts what Full DPS multiplies for a minion skill: hits, poison, impale, then culling.
- Only Raise Spectre's chosen minion is a "spectre" (PoB sets a minion on every minion gem).
- The Defiler guide keeps 11 spectres: on its own loadout and config PoB's limit is 11 (the 6 seen earlier was
  the lab's copy of it).

**Budget back-test, 2 seeds, no trade checks** (% of the guide's damage; before = phase 11):

| Guide | Before | After | EHP | Spent / budget |
|---|---|---|---|---|
| Wretched Defiler | 0.1% | 6.4% (best seed 1.43M of 16.9M) | 118% | 118 / 344 div |
| Summon Raging Spirit | 1.4% | 18.9% | 266% | 11.4 / 11.4 div |
| Holy Relic | 3.5% | 5.7% | not comparable (guide EHP missing) | 11.4 / 11.6 div |

No hard rule broken. Budget minion designs now count their whole army; what's left of the gap is gear, gem
levels (spectre level) and uniques the budgets don't reach. The Defiler design spends a third of its budget:
the optimizers find little more to buy that PoB values for spectres.

## Phase 9 plan: reference builds

Andy (2026-11-25): nine guides are too few. Find similar builds on the ladder and the web, and compare every
design with them. Choices: **both sources**, compared on **every design**.

**Sources:**
- **Ladder:** the night crawl also reads each counted character's passive tree and keeps gear + tree as a
  reference build (local only, no account or character names). Twice the reads, so about four nights of the
  01:00–04:00 window (the task now runs five).
- **Web guides:** during a design, Claude searches for guides of the skill (maxroll, pobb.in, forums) and adds
  their PoB codes with `refs.py add` (a code, or a pobb.in / pastebin link). poe.ninja's builds data stays
  closed.

**How a design is compared:** each reference of the design's main skill is loaded into PoB with the design's
own config (same boss, same charges), its main skill set, and measured: damage (the design's metric), EHP, life
/ ES, resists, cost (uniques from poe.ninja, rares by the rare model). Results are cached per PoB version and
config. The report gets a `references` section: how many (ladder / web), the median and the best three, and
where the design ranks on damage, EHP and cost.

**Tasks:**
1. Crawl keeps reference builds (done, `3b45167`).
2. `design/refs.py`: list, add (code or link), load (ladder import with a placeholder name, or XML), measure
   with a given config, cache, compare.
3. `concept.complete` adds `references` to the report when the skill has any.
4. Back-test: `--refs` runs the lab against the top reference builds of a skill, not only the nine guides.
5. Skill workflow: search the web for guides of each finished design's skill, add them, show the comparison.
6. Tests, review and verify subagents, README, plan results.

## Phase 9 results

**Built:** the crawl keeps reference builds (`3b45167`, privacy fixes `bc62a4e`); `design/refs.py` (`list`,
`add` from a link, code or file with a loadout, `measure`, `compare`); every `concept.py complete` report gets a
`references` section; `backtest.py run --refs SKILL --top N`; the skill's workflow searches the web for guides of
each finished concept's skill and adds them. Reference builds live in `%LOCALAPPDATA%\poe-build-expert\market\refs-<league>`
(local only, never in the repo).

**First checks (Righteous Fire, the Pohx guide added as a web reference):**
- A 30-divine design compared with it: 11% of its damage and 6% of its EHP at a quarter of its cost (7 against 29
  divines; this test spec had no EHP floor).
- `--refs "Righteous Fire" --top 1`: uniques + floors 10% of the guide's damage, budget 5%: in line with the
  guide back-test.

**Review fixes:** ladder references load with the main skill counted in Full DPS (else every one measured 0);
cache keyed by file content, config (with bandit and pantheon) and, when priced, the day; errors aren't cached;
web guides measured before ladder ones when a skill has more than 40; a second loadout of a guide gets its own
file; Animate Guardian gear kept; the character's experience dropped and GGG item ids replaced (both could trace
a reference back to a ladder entry); a new crawl clears the last one's ladder files; back-test reference entries
carry a content id.

**Known limit:** `--refs` ranks references on their own configs (ladder imports have PoB's defaults, guides their
own), so "strongest" leans toward guides.

**Next:** ladder references arrive with the crawl (nights of 26–30 November); then compare a few designs with
them and run `--refs` on two or three popular skills.

## Open checks

- **Wiki snapshot freshness.** New uniques get no acquisition data until the snapshot is refreshed.

- **Chat sandbox download.** Can a claude.ai chat download the release asset? GitHub redirects
  `releases/download` to `release-assets.githubusercontent.com`. If it's blocked, the fallback is a data-only
  branch served through `raw.githubusercontent.com`. Test: run `game-db.py path` in a chat.
- **Claude Desktop notebook tools.** Run `install-notebook-mcp.ps1`, restart Desktop, and check a chat lists
  the `notebook_*` tools and that a search answers.
- **Chat fetch.** In a claude.ai chat, run `scripts/build-lab-fetch.py`, then `concept.py new` on a spec.
