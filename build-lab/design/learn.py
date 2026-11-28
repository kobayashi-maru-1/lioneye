"""Learn from similar builds: what the skill's reference builds commonly take, as a design's starting point.

  learn.py show --skill GEM --class C [--ascendancy A] [--links 6] [--budget] [--sources ladder,web] [--league L]

Andy, 2026-11-27: a design starts from the skill's common choices and the optimizers try to beat them, keeping a
change only when it measures better. Reports explain why players pick what they pick.

- Group: the references (design/refs.py: ladder crawl, web guides, poe.ninja characters) of the design's
  ascendancy when there are MIN_REFS or more; else those of its class (ascendancy nodes then aren't learned);
  else nothing is learned and the tree grows from the class start.
- Nodes: each passive at least COMMON of the group takes: keystones, notables, travel, masteries (with the effect
  most of those taking the mastery chose), and with an ascendancy group its ascendancy nodes. Cluster-jewel nodes
  and jewel sockets are left out (the jewel step handles sockets).
- Supports: the main skill's group supports at least COMMON of the group use, most common first, up to
  links - 1. With a budget an awakened support starts as its plain version.
- explain(): the EXPLAIN most common keystones, notables and supports measured on a finished design: in it, what
  removing it costs (the node alone, not the branch behind it); not in it, what adding it (a node with its path) or swapping it in for the best current
  support would give, each judged with Rules.why().
- Gear (Andy, 2026-11-28; common_gear): from every reference of the skill, whatever its class. Per slot (both
  rings one slot) with MIN_RARES or more rares: the base at least COMMON of them share, the two most common
  influences when at least COMMON are influenced, and the mod groups (lines read back to PoB's mods, influence
  mods too) on at least COMMON. opt/gear.py tries the base and influences and starts its rares from the mods;
  explain_gear() measures the EXPLAIN most common on the finished design.

Each reference is read once per file content and PoB version and cached (learned.json in the refs folder).
"""
import argparse
import hashlib
import json
import os
import sys
import xml.etree.ElementTree as ET
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
for _sub in ("eval", "opt", "market", "backtest"):
    sys.path.insert(0, os.path.join(HERE, "..", _sub))
sys.path.insert(0, HERE)

MIN_REFS = 5       # Andy, 2026-11-27: fewer references are noise
MIN_RARES = 5      # Andy, 2026-11-28: a slot is learned from 5+ reference rares
COMMON = 0.5       # taken by at least half the group
EXPLAIN = 10
MAX_INFLUENCES = 2
CACHE = "learned.json"
PARSER = "p3"      # part of the cache key: bump when parse() or read_gear() changes
EXCEPTIONAL = ("Empower", "Enlighten", "Enhance")   # exceptional supports: left out of a budget start
SKIP_TYPES = ("Socket", "ClassStart", "AscendClassStart")
GEAR_SLOTS = ("Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2",
              "Belt")
GEAR_GROUPS = ("Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring", "Belt")


# ---------------- reading one reference ----------------

def _active(parent, tag, attr):
    """The active child (e.g. the active Spec of Tree), or the first; None when there's none."""
    if parent is None:
        return None
    kids = parent.findall(tag)
    if not kids:
        return None
    want = parent.get(attr)
    for k in kids:
        if want is not None and k.get("id") == want:
            return k
    try:
        i = int(want or 1) - 1
        return kids[i] if 0 <= i < len(kids) else kids[0]
    except ValueError:
        return kids[0]


def _is_support(gem):
    return "SupportGem" in (gem.get("gemId") or "") or (gem.get("skillId") or "").startswith("Support")


def parse(xml, skill):
    """What a build takes: {class, ascendancy, level, nodes, masteries {node: effect}, supports}. supports is
    None when no enabled group holds `skill` (the reference then teaches only its tree)."""
    root = ET.fromstring(xml.encode("utf-8"))
    b = root.find("Build")
    tree = root.find("Tree")
    spec = _active(tree, "Spec", "activeSpec") if tree is not None else None
    nodes = [int(x) for x in ((spec.get("nodes") if spec is not None else "") or "").split(",") if x.strip()]
    masteries = {}
    for pair in ((spec.get("masteryEffects") if spec is not None else "") or "").split("},"):
        parts = pair.strip("{} ").split(",")
        if len(parts) == 2 and parts[0].strip().isdigit() and parts[1].strip().isdigit():
            masteries[int(parts[0])] = int(parts[1])
    skills = root.find("Skills")
    sset = _active(skills, "SkillSet", "activeSkillSet")
    groups = (sset if sset is not None else skills).findall("Skill") if skills is not None else []
    want = (skill or "").lower()
    best = None
    for g in groups:
        if g.get("enabled") == "false":
            continue
        gems = [x for x in g.findall("Gem") if x.get("enabled") != "false"]
        if not any((x.get("nameSpec") or "").lower() == want and not _is_support(x) for x in gems):
            continue
        sup = [x.get("nameSpec") for x in gems if _is_support(x) and x.get("nameSpec")]
        if best is None or len(sup) > len(best):
            best = sup
    asc = b.get("ascendClassName") if b is not None else None
    return {"class": b.get("className") if b is not None else None,
            "ascendancy": None if asc in (None, "", "None") else asc,
            "level": int(b.get("level") or 0) if b is not None else 0,
            "nodes": nodes, "masteries": masteries, "supports": best, "items": _items(root)}


def _items(root):
    """The gear of the active item set: [{slot, rarity, base?, influences?, explicit?}] (base and mods for rares
    only; weapon swap, Ring 3, flasks and jewels left out)."""
    import buildcost
    items_el = root.find("Items")
    if items_el is None:
        return []
    # PoB's saved XML indents item text: each line is stripped
    texts = {i.get("id"): "\n".join(ln.strip() for ln in (i.text or "").strip().splitlines())
             for i in items_el.findall("Item")}
    iset = _active(items_el, "ItemSet", "activeItemSet")
    out = []
    for sl in (iset.findall("Slot") if iset is not None else []):
        name, iid = sl.get("name"), sl.get("itemId")
        if name not in GEAR_SLOTS or iid in (None, "", "0") or iid not in texts:
            continue
        info = buildcost.parse_item(texts[iid])
        if not info["rarity"]:
            continue
        row = {"slot": name, "rarity": info["rarity"]}
        if info["rarity"] == "RARE":
            row.update({"base": info["base"], "influences": info["influences"], "explicit": info["explicit"]})
        out.append(row)
    return out


def read_gear(items, ev, pools=None):
    """Each rare's explicit lines read back to PoB mod groups (rarecost.match_tiers against the base's pools, with
    its influences): adds mods [{group, influence?}] and unmatched (a count). pools: a cache across references."""
    import gear as R
    import rarecost
    pools = {} if pools is None else pools
    for it in items:
        if it.get("rarity") != "RARE" or not it.get("base"):
            continue
        key = (it["base"], tuple(it.get("influences") or ()))
        if key not in pools:
            try:
                pools[key] = R.tier_pools(ev, it["base"], influences=key[1])
            except Exception:  # noqa: BLE001 - a base or influence PoB doesn't know: its mods stay unread
                pools[key] = None
        if pools[key] is None:
            it["mods"], it["unmatched"] = [], len(it.get("explicit") or [])
            continue
        affixes, unmatched = rarecost.match_tiers(it.get("explicit") or [], pools[key])
        it["mods"] = [{"group": a["group"], **({"influence": a["influence"]} if a.get("influence") else {})}
                      for a in affixes]
        it["unmatched"] = len(unmatched)
    return items


def profile(league, skill, ev=None, sources=None, say=None, exclude=()):
    """Every reference of `skill`, read: [{file, source, class, ascendancy, nodes, masteries, supports}] (cached;
    a reference PoB can't read is left out). sources: e.g. ("ladder",) to leave web references out; exclude:
    reference files left out (a back-test's own reference)."""
    import refs as RF
    say = say or (lambda m: None)
    rows = [r for r in RF.listing(league, skill)
            if (not sources or r["source"] in sources) and r["file"] not in exclude]
    if not rows:
        return []
    folder = RF.refs_dir(league)
    path = os.path.join(folder, CACHE)
    try:
        with open(path, encoding="utf-8") as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = {}
    import evaluator as E
    # PoB's version from its manifest: no PoB is started unless a reference isn't cached yet
    if ev is not None:
        version = ev.pob.version
    else:
        pob_dir = E.ph().find_pob()
        if not pob_dir:
            raise RuntimeError("Path of Building isn't installed or downloadable here")
        version = E.ph().pob_version(pob_dir)
    out, dirty, pools = [], False, {}
    for i, r in enumerate(rows):
        with open(os.path.join(folder, r["file"]), "rb") as f:
            content = hashlib.sha1(f.read()).hexdigest()[:12]
        key = f"{PARSER}|{r['file']}|{content}|{version}|{skill.lower()}"
        got = cache.get(key)
        if got is None:
            say(f"learning: {skill} {i + 1}/{len(rows)}")
            try:
                ev = ev or E.Evaluator()
                got = parse(RF.load_xml(league, r["file"], ev), skill)
                read_gear(got["items"], ev, pools)
            except Exception as e:  # noqa: BLE001 - lupa's LuaError too: one bad reference mustn't end a design
                say(f"learning: {r['file']} left out ({type(e).__name__}: {str(e)[:120]})")
                continue
            cache[key] = got
            dirty = True
        out.append({"file": r["file"], "source": r["source"],
                    **{k: v for k, v in got.items()},
                    "masteries": {int(k): v for k, v in (got.get("masteries") or {}).items()}})
    if dirty:   # the cache is optional: a failed write (another process reading it on Windows) loses nothing
        tmp = f"{path}.{os.getpid()}.tmp"   # a back-test and a design can write at the same time
        try:
            os.makedirs(folder, exist_ok=True)
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(cache, f)
            os.replace(tmp, path)
        except OSError as e:
            say(f"learning: cache not saved ({e})")
            try:
                os.remove(tmp)
            except OSError:
                pass
    return out


# ---------------- common choices ----------------

def _node_info(db, ids):
    """{id: {name, type, ascendancy}} from the game database's tree (cluster-jewel nodes aren't in it)."""
    out = {}
    ids = list(ids)
    for i in range(0, len(ids), 500):
        part = ids[i:i + 500]
        q = f"SELECT id, name, type, ascendancy FROM nodes WHERE id IN ({','.join('?' * len(part))})"
        for nid, name, typ, asc in db.con.execute(q, part):
            out[nid] = {"name": name, "type": typ, "ascendancy": asc or None}
    return out


def common(refs, cls, ascendancy, db, links=6, budget=False, min_refs=MIN_REFS, share=COMMON):
    """What the group of references commonly takes. {"refs", "basis", "sources", "nodes": [{id, name, type,
    ascendancy, share}] (most common first), "masteries": {id: effect}, "supports": [{name, share}], "popular":
    [{kind, name, id?, share}]}, or {"refs", "note"} when the group is too small."""
    same_asc = [r for r in refs if ascendancy and r.get("ascendancy") == ascendancy]
    same_cls = [r for r in refs if r.get("class") == cls]
    if len(same_asc) >= min_refs:
        group, basis = same_asc, "ascendancy"
    elif len(same_cls) >= min_refs:
        group, basis = same_cls, "class"
    else:
        return {"refs": len(same_asc) if ascendancy else len(same_cls), "allRefs": len(refs),
                "note": f"fewer than {min_refs} references of {ascendancy or cls}: the tree grows from the class "
                        "start"}
    n = len(group)
    counts = Counter(x for r in group for x in set(r.get("nodes") or []))
    info = _node_info(db, counts)
    nodes = []
    for nid, c in counts.items():
        meta = info.get(nid)
        if not meta or meta["type"] in SKIP_TYPES or c / n < share - 1e-9:
            continue
        if meta["ascendancy"] and (basis != "ascendancy" or meta["ascendancy"] != ascendancy):
            continue
        nodes.append({"id": nid, **meta, "share": round(c / n, 3)})
    masteries, used = {}, set()
    # each effect once (PoB allows an effect on one mastery only): most common masteries choose first
    for m in sorted([x for x in nodes if x["type"] == "Mastery"], key=lambda x: (-x["share"], x["id"])):
        effects = Counter(r["masteries"][m["id"]] for r in group if m["id"] in (r.get("masteries") or {}))
        pick = next((e for e, _ in sorted(effects.items(), key=lambda ec: (-ec[1], ec[0])) if e not in used), None)
        if pick is not None:
            masteries[m["id"]] = pick
            used.add(pick)
    nodes = [x for x in nodes if x["type"] != "Mastery" or x["id"] in masteries]
    # most common first (seed() takes the tree's adjacent learned nodes before these paths anyway); ties by id
    nodes.sort(key=lambda x: (-x["share"], not x["ascendancy"], x["id"]))
    # supports count only when min_refs references show the skill's group (else one reference would be 100%)
    with_group = [r for r in group if r.get("supports") is not None]
    sup_counts = Counter(p for r in with_group for p in {_plain(s, budget) for s in r["supports"]} if p)
    ranked = sorted(sup_counts.items(), key=lambda sc: (-sc[1], sc[0]))   # ties by name: the same every run
    supports = [{"name": s, "share": round(c / len(with_group), 3)} for s, c in ranked
                if c / len(with_group) >= share - 1e-9][:max(0, links - 1)] if len(with_group) >= min_refs else []
    popular = [{"kind": "ascendancy" if x["ascendancy"] else x["type"].lower(), "name": x["name"], "id": x["id"],
                "share": x["share"]} for x in nodes if x["type"] in ("Keystone", "Notable")]
    popular += [{"kind": "support", "name": s["name"], "share": s["share"]} for s in supports]
    # keystones first (few, and the biggest choices), then by share; ties: ascendancy, supports, notables
    order = {"keystone": 0, "ascendancy": 1, "support": 2, "notable": 3}
    popular.sort(key=lambda p: (p["kind"] != "keystone", -p["share"], order[p["kind"]], p["name"]))
    return {"refs": n, "basis": basis, "sources": dict(Counter(r["source"] for r in group)),
            "withMainGroup": len(with_group), "nodes": nodes, "masteries": masteries, "supports": supports,
            "popular": popular[:EXPLAIN]}


def _plain(name, budget):
    """With a budget an awakened support starts as its plain version and an exceptional one (Empower, Enlighten,
    Enhance) is left out (None): the gem optimizer never adds either, and a budget would pay their full price."""
    if not budget:
        return name
    plain = name[len("Awakened "):] if name.startswith("Awakened ") else name
    return None if plain in EXCEPTIONAL else plain


def _rank(counter):
    return sorted(counter.items(), key=lambda kv: (-kv[1], str(kv[0])))


def common_gear(refs, min_rares=MIN_RARES, share=COMMON):
    """What the references' rares commonly are, per slot (both rings are one slot, "Ring"), from every reference
    of the skill whatever its class (gear follows the skill). A slot with min_rares or more rares: {rares,
    uniques, base? (at least `share` of the rares), baseShare?, influences (the MAX_INFLUENCES most common, when at
    least `share` of the rares are influenced), mods [{group, influence?, share}] (on at least `share` of the
    rares; an influence's mods only when that influence is learned)}. Returns {"refs", "slots", "popular"}:
    popular = the EXPLAIN most common learned bases and mods, [{kind, slot, name?, group?, influence?, share}]."""
    per = {g: {"rares": [], "uniques": 0} for g in GEAR_GROUPS}
    for r in refs:
        for it in r.get("items") or []:
            g = "Ring" if it["slot"].startswith("Ring") else it["slot"]
            if g not in per:
                continue
            if it["rarity"] == "RARE":
                per[g]["rares"].append(it)
            elif it["rarity"] in ("UNIQUE", "RELIC"):
                per[g]["uniques"] += 1
    slots, popular = {}, []
    for g, d in per.items():
        rares, n = d["rares"], len(d["rares"])
        if n < min_rares:
            continue
        entry = {"rares": n, "uniques": d["uniques"]}
        base, bc = _rank(Counter(it["base"] for it in rares))[0]
        if bc / n >= share - 1e-9:
            entry.update({"base": base, "baseShare": round(bc / n, 3)})
            popular.append({"kind": "base", "slot": g, "name": base, "share": entry["baseShare"]})
        influenced = [it for it in rares if it.get("influences")]
        entry["influences"] = ([i for i, _ in _rank(Counter(i for it in influenced for i in it["influences"]))]
                               [:MAX_INFLUENCES] if len(influenced) / n >= share - 1e-9 else [])
        counts = Counter(k for it in rares for k in {(m["group"], m.get("influence")) for m in it.get("mods") or []})
        entry["mods"] = []
        for (group, infl), c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0][0], kv[0][1] or "")):
            if c / n < share - 1e-9 or (infl and infl not in entry["influences"]):
                continue
            m = {"group": group, **({"influence": infl} if infl else {}), "share": round(c / n, 3)}
            entry["mods"].append(m)
            popular.append({"kind": "mod", "slot": g, **m})
        slots[g] = entry
    # most common first; ties: bases before mods, then slot order, then the mod group
    order = {g: i for i, g in enumerate(GEAR_GROUPS)}
    popular.sort(key=lambda p: (-p["share"], p["kind"] != "base", order[p["slot"]], p.get("group") or ""))
    return {"refs": len(refs), "slots": slots, "popular": popular[:EXPLAIN]}


def learn(league, skill, cls, ascendancy, db, ev=None, links=6, budget=False, sources=None, say=None, exclude=()):
    """profile() then common() and common_gear(): the learned start for a design ({"refs", "note"} and the gear
    when there are too few references of the class for the tree and supports)."""
    refs = profile(league, skill, ev=ev, sources=sources, say=say, exclude=exclude)
    out = common(refs, cls, ascendancy, db, links=links, budget=budget)
    out["gear"] = common_gear(refs)
    if sources:
        out["sourcesUsed"] = list(sources)
    return out


# ---------------- why ----------------

def _allocated(pool):
    """Every allocated node id (ascendancy ones too) of the pool's build."""
    root = ET.fromstring(pool.save_xml().encode("utf-8"))
    tree = root.find("Tree")
    spec = _active(tree, "Spec", "activeSpec") if tree is not None else None
    return {int(x) for x in ((spec.get("nodes") if spec is not None else "") or "").split(",") if x.strip()}


def explain(pool, rules, learned, keep=(), say=None):
    """The popular choices measured on the pool's (finished) build: [{kind, name, share, inDesign, decidedBy,
    damage, ehp, moved?, points?, replaces?}]. In the design: damage/ehp are what having it is worth against
    removing it. Not in it: what adding it (a node with its path) or swapping it in for the best current support
    would change. keep: supports never swapped out (the spec's keep_supports). Nothing on the build changes:
    nodes are probes, supports PoB's own support trials (the group is restored after each)."""
    say = say or (lambda m: None)
    popular = (learned or {}).get("popular") or []
    if not popular:
        return []
    say("why players pick the popular choices")
    base = pool.stats()
    have = _allocated(pool)
    main = next((g for g in pool.groups() if g.get("main")), None) or {"gems": []}
    live = [x for x in main["gems"] if x.get("support") and x.get("enabled", True)]
    in_group = {(x["name"] or "").lower(): x for x in live}
    keep = {k.lower().removesuffix(" support") for k in keep}
    swappable = [x for x in live if (x["name"] or "").lower().removesuffix(" support") not in keep]
    rows = []
    node_specs, node_rows, trials, trial_rows = [], [], [], []
    for p in popular:
        row = {"kind": p["kind"], "name": p["name"], "share": p["share"]}
        rows.append(row)
        if p["kind"] != "support":
            row["inDesign"] = p["id"] in have
            # in the design: the node alone taken out (nodes past it stay, as with any probe), so a notable on a
            # junction isn't charged with the branch behind it; not in it: the node with its path
            node_specs.append({"removeNodes": [p["id"]]} if row["inDesign"] else {"allocate": [p["id"]]})
            node_rows.append(row)
            continue
        gem = in_group.get(p["name"].lower()) or in_group.get(f"{p['name']} support".lower())
        row["inDesign"] = gem is not None
        if gem is not None:   # its worth: the group with it turned off
            trials.append({"index": gem["index"], "name": gem["name"], "level": gem.get("level"),
                           "quality": gem.get("quality") or 0, "enabled": False})
            trial_rows.append((row, None))
        else:                 # swapped in for each replaceable support in turn; the best is reported
            for g in swappable:
                trials.append({"index": g["index"], "name": p["name"], "quality": g.get("quality") or 0})
                trial_rows.append((row, g["name"]))
    for row, r in zip(node_rows, pool.probe(node_specs) if node_specs else []):
        if "error" in r:
            row["error"] = r["error"][:160]
        else:
            row.update(rules.why(r, base) if row["inDesign"] else rules.why(base, r))
            row["points"] = abs(r.get("points") or 0)
    best = {}
    for (row, replaced), r in zip(trial_rows, pool.support_trials(trials) if trials else []):
        if "error" in r:
            row.setdefault("error", r["error"][:160])
            continue
        if replaced is None:
            row.pop("error", None)
            row.update(rules.why(r, base))
        elif id(row) not in best or rules.better(r, best[id(row)][0]):
            best[id(row)] = (r, replaced, row)
    for r, replaced, row in best.values():
        row.pop("error", None)
        row.update(rules.why(base, r))
        row["replaces"] = replaced
    for row in rows:
        if row["kind"] == "support" and not row["inDesign"] and "replaces" not in row and "error" not in row:
            row["error"] = "no support it could replace"
    return rows


def explain_gear(pool, rules, learned_gear, log, prices=None, say=None, ilvl=84, tier=2):
    """The popular learned bases and mods measured on the pool's finished design, with probes (nothing changes):
    [{kind, slot, name|group, influence?, share, inDesign, decidedBy, damage, ehp, moved?, replaces?, dropped?,
    divine?}]. A mod in the design's crafted rare: what removing it costs. Not in it: what adding it gives (into a
    free affix, else swapped for the best mod of the same type). A base not in the design: the rare's mods moved
    to it (those it can't roll are dropped); in it: chosen by the gear step, priced only. log: the pipeline's
    change log (which rares are the lab's)."""
    import budget as B
    import gear as R
    say = say or (lambda m: None)
    popular = (learned_gear or {}).get("popular") or []
    if not popular:
        return []
    say("why players pick the popular gear")
    base_stats = pool.stats()
    crafted = R.crafted_items(pool, log)
    current = {s["slot"]: s for s in pool.slots()}
    pools = {}

    def pool_for(base, infl):
        if (base, infl) not in pools:
            try:
                pools[(base, infl)] = R._pool(pool, base, ilvl, tier, None, influence=infl)
            except ValueError:
                pools[(base, infl)] = None
        return pools[(base, infl)]

    def text(slot, s, base, implicits, affixes, infl):
        item = s["item"]
        return R.item_text(slot, base, implicits, item.get("enchants") or [], affixes, ilvl,
                           R._line(item.get("text"), "Sockets"), R._line(item.get("text"), "Quality"), infl)

    def key(a):
        return a["group"], a.get("influence")

    rows, jobs = [], []   # jobs: (row, slot, [(text, replaces)], in_design)
    for p in popular:
        row = {k: p[k] for k in ("kind", "slot", "name", "group", "influence", "share") if k in p}
        rows.append(row)
        targets = ("Ring 1", "Ring 2") if p["slot"] == "Ring" else (p["slot"],)
        have = [(t, crafted[t]) for t in targets if t in crafted]
        if not have:
            items = [(current.get(t) or {}).get("item") for t in targets]
            uniq = [it for it in items if it and it.get("rarity") in R.UNIQUE_RARITIES]
            row["error"] = "holds a unique" if uniq else "no crafted rare there"
            continue
        if p["kind"] == "base":
            row["inDesign"] = any(c["base"] == p["name"] for _, (c, _s) in have)
            slot, (c, s) = have[0]
            infl = c.get("influence")
            row["divine"] = B.base_cost(prices, p["name"], infl)
            if row["inDesign"]:
                row["note"] = "the gear step chose it"
                continue
            data = pool_for(p["name"], infl)
            if data is None:
                row["error"] = "PoB doesn't know this base" + (f" with {infl} influence" if infl else "")
                continue
            if data.get("type") != s["item"].get("type"):
                row["error"] = f"a {data.get('type')}, not a {s['item'].get('type')}"
                continue
            rollable = {key(a) for a in data["affixes"]}
            kept = [a for a in c["affixes"] if a["crafted"] or key(a) in rollable]
            row["dropped"] = [" / ".join(a["lines"]) for a in c["affixes"] if a not in kept]
            jobs.append((row, slot, [(text(slot, s, p["name"], data["implicits"], kept, infl), None)], False))
            continue
        want = (p["group"], p.get("influence"))
        holder = next(((t, cs) for t, cs in have if any(key(a) == want for a in cs[0]["affixes"])), None)
        row["inDesign"] = holder is not None
        if holder:
            slot, (c, s) = holder
            row["name"] = " / ".join(next(a for a in c["affixes"] if key(a) == want)["lines"])
            rest = [a for a in c["affixes"] if key(a) != want]
            jobs.append((row, slot, [(text(slot, s, c["base"], s["item"].get("implicits") or [], rest,
                                          c.get("influence")), None)], True))
            continue
        slot, (c, s) = have[0]
        infl = c.get("influence")
        if p.get("influence") and infl and infl != p["influence"]:
            row["error"] = f"the design's rare is {infl}-influenced"
            continue
        infl = p.get("influence") or infl
        data = pool_for(c["base"], infl)
        new = sorted((a for a in (data or {}).get("affixes") or [] if key(a) == want and not a["crafted"]),
                     key=lambda a: a["tier"])
        if not new:
            row["error"] = f"{c['base']} can't roll it"
            continue
        new = new[0]
        row["name"] = " / ".join(new["lines"])
        old = c["affixes"]
        options = []
        if R._fits(new, old, 3, 3, 1):
            options.append((old + [new], None))
        for j, a in enumerate(old):
            others = old[:j] + old[j + 1:]
            if a.get("type") == new.get("type") and R._fits(new, others, 3, 3, 1):
                options.append((others[:j] + [new] + others[j:], " / ".join(a["lines"])))
        if not options:
            row["error"] = "no mod it could replace"
            continue
        implicits = s["item"].get("implicits") or []
        jobs.append((row, slot, [(text(slot, s, c["base"], implicits, o, infl), rep) for o, rep in options], False))
    specs = [{"item": {"slot": slot, "text": t}} for _, slot, opts, _ in jobs for t, _ in opts]
    results = iter(pool.probe(specs) if specs else [])
    for row, _, opts, in_design in jobs:
        best = None
        for (_, rep), r in zip(opts, [next(results) for _ in opts]):
            if "error" in r:
                row.setdefault("error", r["error"][:160])
                continue
            if best is None or rules.better(r, best[0]):
                best = (r, rep)
        if best is None:
            continue
        row.pop("error", None)
        row.update(rules.why(best[0], base_stats) if in_design else rules.why(base_stats, best[0]))
        if best[1]:
            row["replaces"] = best[1]
    return rows


# ---------------- command line ----------------

def main():
    import evaluator as E
    ph = E.ph()
    if ph._lj is None:
        import subprocess
        venv = getattr(ph, "VENV_PY", "")
        if venv and os.path.exists(venv) and os.path.abspath(sys.executable).lower() != os.path.abspath(venv).lower():
            sys.exit(subprocess.call([venv] + sys.argv))
        sys.exit("lupa isn't installed (pip install lupa)")
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(description="What a skill's reference builds commonly take")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("show")
    p.add_argument("--skill", required=True)
    p.add_argument("--class", dest="cls", required=True)
    p.add_argument("--ascendancy")
    p.add_argument("--links", type=int, default=6)
    p.add_argument("--budget", action="store_true", help="awakened supports start as their plain version")
    p.add_argument("--sources", help="e.g. ladder (default: ladder and web)")
    p.add_argument("--league")
    args = ap.parse_args()
    from concept import GameDB
    from ninja import Prices
    league = args.league or Prices(None).league
    sources = tuple(s.strip() for s in args.sources.split(",")) if args.sources else None
    out = learn(league, args.skill, args.cls, args.ascendancy, GameDB(), links=args.links, budget=args.budget,
                sources=sources, say=lambda m: print(m, file=sys.stderr, flush=True))
    print(json.dumps(out, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError) as e:
        sys.exit(f"error: {e}")
