"""Gear and jewel optimizer: made-up crafted rares.

For each slot, the explicit mods are rebuilt greedily on the current item: each step probes every affix that
still fits and keeps the one that helps most under the rules, until the affix limits are reached or nothing
helps. The current item's implicits (eldritch, corrupted, synthesised), enchants (e.g. an anoint), sockets and
quality stay, so the new item is the same item re-crafted (keep_implicits=False uses the base's own implicit
instead, and the report lists what was dropped). Limits: gear 3 prefixes + 3 suffixes with at most one bench
craft; jewels 2 + 2, no bench craft. One affix per mod group. Affixes come from PoB's own pool for the base
(spawn weights, item level), at one tier (default T2, "good crafted") and mid-range rolls; bench meta-crafts are
left out. With a budget, each mod group is also offered one tier lower (the cost estimate decides what fits), and
upgrade_tiers() then raises single affixes a tier at a time, best gain per divine first, while the budget allows:
what a rare costs depends on which mods it has and how they combine (market/rarecost.py), so the budget, not a
tier cap, decides where T1 mods go.

Slots are optimized one at a time with the others as they are; two rounds let resistances settle where they are
cheapest. A new item is applied, recalculated for real, and kept only when the whole build beats the current one
under the rules; otherwise the build is restored. Uniques and relics stay unless replace_uniques (an item saved
as a rare stays replaceable, whatever its name). Every item keeps its base, except that a slot with learned gear
(design/learn.py) also tries the references' base (same item type) and influences. Jewel sockets: every allocated socket
that is empty or holds a rare/magic Cobalt, Crimson or Viridian jewel (cluster and abyss jewels stay); all three
bases are tried.
"""
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "market"))
import rarecost  # noqa: E402

GEAR_SLOTS = ("Weapon 1", "Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots", "Amulet", "Ring 1", "Ring 2",
              "Belt")
JEWEL_BASES = ("Cobalt Jewel", "Crimson Jewel", "Viridian Jewel")
UNIQUE_RARITIES = ("UNIQUE", "RELIC")  # relics are foil uniques
QUALITY_TYPES = ("Body Armour", "Helmet", "Gloves", "Boots", "Shield", "Quiver") + (
    "Bow", "Claw", "Dagger", "Rune Dagger", "Wand", "Sceptre", "Staff", "Warstaff", "One Handed Axe",
    "Two Handed Axe", "One Handed Mace", "Two Handed Mace", "One Handed Sword", "Two Handed Sword",
    "Thrusting One Handed Sword")


def _line(text, field):
    m = re.search(rf"^{field}: *(.+)$", text or "", re.M)
    return m.group(1).strip() if m else None


def item_text(slot, base, implicits, enchants, affixes, ilvl=84, sockets=None, quality=None, influence=None):
    lines = ["Rarity: RARE", f"Build-lab {slot}", base] + ([f"{influence} Item"] if influence else []) + [
        f"Item Level: {ilvl}"]
    if quality:
        lines.append(f"Quality: {quality}")
    if sockets:
        lines.append(f"Sockets: {sockets}")
    lines.append(f"Implicits: {len(enchants) + len(implicits)}")
    lines += ["{enchant}" + e for e in enchants] + list(implicits)
    for a in affixes:
        lines += [("{crafted}" if a["crafted"] else "") + line for line in a["lines"]]
    return "\n".join(lines)


def _fits(a, chosen, max_prefix, max_suffix, max_bench):
    if any(c["group"] == a["group"] for c in chosen):
        return False
    if a["crafted"] and sum(c["crafted"] for c in chosen) >= max_bench:
        return False
    n = sum(c["type"] == a["type"] for c in chosen)
    return n < (max_prefix if a["type"] == "Prefix" else max_suffix)


def _same(a, b):
    return a["group"] == b["group"] and a.get("influence") == b.get("influence") and a["tier"] == b["tier"]


def synthesize(pool, rules, slot, pool_data, implicits, enchants=(), max_prefix=3, max_suffix=3, max_bench=1,
               ilvl=84, sockets=None, quality=None, budget=None, jewel=False, key=None, seeds=(), influence=None):
    """Greedy affix build for one slot. With a budget, an affix is only tried if the item's estimated cost
    (market/rarecost.py, with the base's price) still fits what's left. seeds: learned mods ({group, influence?},
    most common first) put on before the greedy fill, each at the best tier the budget allows; a swap pass then
    tries replacing each seeded mod with every other one that fits, keeping a swap only when it measures better,
    and takes off a seeded mod that adds nothing.
    influence: the item's influence ("Elder" ...; its mods must be in pool_data). Returns (text, probe result,
    affixes)."""
    base = pool_data["base"]

    def text_for(chosen):
        return item_text(slot, base, implicits, enchants, chosen, ilvl, sockets, quality, influence)

    def fits_budget(chosen):
        return budget is None or budget.can(
            budget.rare_cost(chosen, jewel=jewel, base=None if jewel else base, influence=influence), key)

    def best_of(cur, options):
        """(rate, chosen, text, result) of the best option that improves on cur, or None."""
        if not options:
            return None
        texts = [text_for(o) for o in options]
        results = pool.probe([{"item": {"slot": slot, "text": t}} for t in texts])
        best = None
        for o, t, r in zip(options, texts, results):
            rate = rules.rate(cur, r)
            if rules.improves(rate) and (best is None or rate > best[0]):
                best = (rate, o, t, r)
        return best

    chosen = []
    if not fits_budget(chosen):
        return None, {"error": "the budget can't cover even a base"}, []
    seeded = []
    for sd in seeds:
        opts = sorted((a for a in pool_data["affixes"] if a["group"] == sd["group"]
                       and a.get("influence") == sd.get("influence") and not a["crafted"]), key=lambda a: a["tier"])
        for a in opts:
            if _fits(a, chosen, max_prefix, max_suffix, max_bench) and fits_budget(chosen + [a]):
                chosen.append(a)
                seeded.append(a)
                break
    text = text_for(chosen)
    cur = pool.probe([{"item": {"slot": slot, "text": text}}])[0]
    if "error" in cur:
        return None, cur, []
    def fill(chosen, text, cur):
        while len(chosen) < max_prefix + max_suffix:
            cands = [a for a in pool_data["affixes"] if _fits(a, chosen, max_prefix, max_suffix, max_bench)
                     and fits_budget(chosen + [a])]
            best = best_of(cur, [chosen + [a] for a in cands])
            if not best:
                break
            _, chosen, text, cur = best
        return chosen, text, cur

    chosen, text, cur = fill(chosen, text, cur)
    if not seeded:
        return text, cur, chosen
    for sd in seeded:   # the swap pass: a learned mod stays only while nothing measures better in its place
        i = next((k for k, a in enumerate(chosen) if _same(a, sd)), None)
        if i is None:
            continue
        rest = chosen[:i] + chosen[i + 1:]
        cands = [a for a in pool_data["affixes"] if not _same(a, sd)
                 and _fits(a, rest, max_prefix, max_suffix, max_bench) and fits_budget(rest + [a])]
        best = best_of(cur, [rest[:i] + [a] + rest[i:] for a in cands])
        if best:
            _, chosen, text, cur = best
            continue
        t = text_for(rest)   # nothing better in its place: a learned mod that adds nothing comes off
        r = pool.probe([{"item": {"slot": slot, "text": t}}])[0]
        if "error" not in r and not rules.better(cur, r):
            chosen, text, cur = rest, t, r
    chosen, text, cur = fill(chosen, text, cur)   # an affix or money a dropped or cheaper mod freed
    return text, cur, chosen


def _apply_checked(pool, rules, slot, text, base_stats, main_skill):
    """Equip for real; keep it only if the build beats base_stats. Returns the new stats or None."""
    snapshot = pool.save_xml()
    try:
        after = pool.apply([{"op": "equip", "slot": slot, "text": text}])
    except ValueError:
        return None
    if rules.better(after, base_stats):
        return after
    pool.load(snapshot, main_skill)
    return None


def _describe(chosen):
    return "; ".join(" / ".join(a["lines"]) + (" (crafted)" if a["crafted"] else "") for a in chosen)


def _affix_record(a):
    return {"lines": a["lines"], "crafted": a["crafted"], "group": a["group"], "tier": a["tier"],
            "type": a.get("type"), **({"influence": a["influence"]} if a.get("influence") else {})}


def item_cost(chosen, base, jewel=False, influence=None, budget=None, prices=None):
    """The rare model's estimate with the base's price (budget's prices, else `prices`; None: a white base)."""
    if budget is not None:
        return budget.rare_cost(chosen, jewel=jewel, base=None if jewel else base, influence=influence)
    import budget as B
    extra = None if jewel else B.base_cost(prices, base, influence)
    return rarecost.estimate(chosen, jewel=jewel, base_cost=extra)


def _record(entry, base, chosen, budget, jewel, label, influence=None, prices=None):
    """Add what a trade check and the report need, and charge the budget for the item (its base included)."""
    cost = item_cost(chosen, base, jewel, influence, budget, prices)
    if cost is None:   # can't happen for an item synthesize() priced; a white base keeps the ledger whole
        cost = rarecost.estimate(chosen, jewel=jewel)
    entry.update({"base": base, "estimate": cost, "affixes": [_affix_record(a) for a in chosen],
                  **({"influence": influence} if influence else {})})
    if budget is not None:
        budget.charge(cost, label, key=label)
    return entry


def _pool(pool, base, ilvl, tier, budget, domain="Explicit", bench=False, influence=None):
    """The affix pool at `tier`, with the influence's mods; with a budget also one tier lower (one affix per
    group still applies)."""
    kw = {"influence": influence} if influence else {}
    data = pool.affix_pool(base, ilvl=ilvl, tier=tier, domain=domain, bench=bench, **kw)
    if budget is not None:
        lower = pool.affix_pool(base, ilvl=ilvl, tier=tier + 1, domain=domain, **kw)
        have = {(a["group"], a["tier"], a.get("influence")) for a in data["affixes"]}
        data = {**data, "affixes": data["affixes"] + [a for a in lower["affixes"]
                                                      if (a["group"], a["tier"], a.get("influence")) not in have]}
    return data


def learned_slot(learned, slot):
    """The learned gear for a slot ({base?, influences, mods}; both rings share "Ring"), or None."""
    slots = (learned or {}).get("slots") or {}
    return slots.get("Ring" if slot.startswith("Ring") else slot)


NO_SOCKETS = ("Ring", "Amulet", "Belt")   # jewellery: a socket line belongs to the old base (an Unset Ring)


def _craft(pool, rules, slot, item, tier, ilvl, budget, keep_implicits, learned, original=None):
    """The best rare synthesize() makes for the slot: on the current base unseeded (the result without learning),
    then seeded with the learned mods on the current base, the slot's original base (round 2 can go back) and the
    learned base (same item type), then with each learned influence on the best base so far and on the learned
    base. Returns {text, res,
    chosen, base, influence, implicits} or None; errors (a base PoB doesn't know) raise."""
    quality = _line(item.get("text"), "Quality") or (20 if item.get("type") in QUALITY_TYPES else None)
    sockets = _line(item.get("text"), "Sockets")
    seeds = [{"group": m["group"], "influence": m.get("influence")} for m in (learned or {}).get("mods") or []]

    def attempt(base, influence, data, seeded=True):
        if keep_implicits and base == item["base"]:
            implicits = item.get("implicits") or []
        else:
            implicits = data["implicits"]
        socks = sockets if base == item["base"] or data.get("type") not in NO_SOCKETS else None
        use = [s for s in seeds if (s.get("influence") or None) in (None, influence)] if seeded else []
        text, res, chosen = synthesize(pool, rules, slot, data, implicits, item.get("enchants") or [], ilvl=ilvl,
                                       sockets=socks, quality=quality, budget=budget, key=f"crafted {slot}",
                                       seeds=use, influence=influence)
        if not text:
            return None
        return {"text": text, "res": res, "chosen": chosen, "base": base, "influence": influence,
                "implicits": implicits}

    def keep(best, got):
        return got if got and (best is None or rules.better(got["res"], best["res"])) else best

    plain = _pool(pool, item["base"], ilvl, tier, budget, bench=True)
    best = attempt(item["base"], None, plain, seeded=False)
    if not learned:
        return best
    if seeds:
        best = keep(best, attempt(item["base"], None, plain))
    for other in dict.fromkeys(b for b in (original, learned.get("base")) if b and b != item["base"]):
        try:
            data = _pool(pool, other, ilvl, tier, budget, bench=True)
        except ValueError:
            continue
        if data.get("type") == item.get("type"):
            best = keep(best, attempt(other, None, data))
    # influences on the best base so far and on the learned base (its influenced version may win though the
    # plain one didn't, or be the one poe.ninja lists)
    on = best["base"] if best else item["base"]
    for infl in (learned or {}).get("influences") or []:
        for b in dict.fromkeys(x for x in (on, learned.get("base")) if x):
            try:
                data = _pool(pool, b, ilvl, tier, budget, bench=True, influence=infl)
            except ValueError:   # PoB doesn't know the base, or it can't be influenced
                continue
            if data.get("type") == item.get("type"):
                best = keep(best, attempt(b, infl, data))
    return best


def optimize_gear(pool, rules, tier=2, ilvl=84, replace_uniques=False, slots=None, rounds=2, keep_implicits=True,
                  main_skill=None, budget=None, log=None, learned=None, prices=None):
    """learned: design/learn.py's gear section ({"slots": {slot: {base?, influences, mods}}}): a learned slot
    also tries the learned base and influences and starts its rares from the learned mods (see _craft). prices:
    base prices for the report's estimates when there's no budget."""
    log = log if log is not None else []
    wanted = slots or GEAR_SLOTS
    original = {s["slot"]: (s.get("item") or {}).get("base") for s in pool.slots()}   # round 2 can go back
    for _ in range(rounds):
        changed = False
        current = {s["slot"]: s for s in pool.slots()}
        for slot in wanted:
            item = (current.get(slot) or {}).get("item")
            if not item or (item["rarity"] in UNIQUE_RARITIES and not replace_uniques):
                continue
            base_stats = pool.stats()
            try:
                got = _craft(pool, rules, slot, item, tier, ilvl, budget, keep_implicits, learned_slot(learned, slot),
                             original.get(slot))
            except ValueError as e:
                log.append({"step": "gear", "change": f"{slot}: skipped ({e})"})
                continue
            if not got or not rules.better(got["res"], base_stats):
                continue
            text, chosen, base, infl = got["text"], got["chosen"], got["base"], got["influence"]
            after = _apply_checked(pool, rules, slot, text, base_stats, main_skill)
            if after is None:
                log.append({"step": "gear", "change": f"{slot}: kept the current item (the made-up one checked worse)"})
                continue
            entry = {"step": "gear", "change": f"{slot}: {(infl + ' ') if infl else ''}{base} with {_describe(chosen)}",
                     "value": rules.value(after), "item": text}
            dropped = [i for i in item.get("implicits") or [] if i not in got["implicits"]]
            if dropped:
                entry["droppedImplicits"] = dropped
            log.append(_record(entry, base, chosen, budget, False, f"crafted {slot}", influence=infl, prices=prices))
            changed = True
            current = {s["slot"]: s for s in pool.slots()}
        if not changed:
            break
    return log


def jewel_sockets(pool):
    """Sockets the jewel optimizer may fill: allocated, empty or holding a rare/magic plain jewel."""
    out = []
    for s in pool.slots():
        if not s["socket"]:
            continue
        item = s.get("item")
        if item and (item["rarity"] not in ("RARE", "MAGIC", "NORMAL") or item.get("cluster")
                     or item["base"] not in JEWEL_BASES):
            continue
        out.append(s)
    return out


def optimize_jewels(pool, rules, tier=2, ilvl=84, rounds=2, main_skill=None, budget=None, log=None):
    log = log if log is not None else []
    pools = {b: _pool(pool, b, ilvl, tier, budget, domain="Jewel") for b in JEWEL_BASES}
    for _ in range(rounds):
        changed = False
        for s in jewel_sockets(pool):
            base_stats = pool.stats()
            best = None
            for b in JEWEL_BASES:
                text, res, chosen = synthesize(pool, rules, s["slot"], pools[b], pools[b]["implicits"],
                                               max_prefix=2, max_suffix=2, max_bench=0, ilvl=ilvl, budget=budget,
                                               jewel=True, key=f"jewel {s['slot']}")
                if text and (best is None or rules.better(res, best[1])):
                    best = (text, res, chosen, b)
            if not best or not rules.better(best[1], base_stats):
                continue
            after = _apply_checked(pool, rules, s["slot"], best[0], base_stats, main_skill)
            if after is None:
                log.append({"step": "jewels", "change": f"{s['slot']}: kept the current jewel (the made-up one checked worse)"})
                continue
            log.append(_record({"step": "jewels", "change": f"{s['slot']}: {best[3]} with {_describe(best[2])}",
                                "value": rules.value(after), "item": best[0]}, best[3], best[2], budget, True,
                               f"jewel {s['slot']}"))
            changed = True
        if not changed:
            break
    return log


UPGRADE_ROUNDS = 20
UPGRADES_PER_ROUND = 3   # applied per round, in different slots, each checked for real


def crafted_items(pool, log):
    """Slot -> the log entry of the crafted rare still equipped there (the last one per slot)."""
    last = {}
    for c in log:
        if c.get("step") in ("gear", "jewels") and c.get("affixes") is not None and c.get("base"):
            last[c["change"].split(":")[0]] = c
    out = {}
    for s in pool.slots():
        item, c = s.get("item"), last.get(s["slot"])
        if c and item and (item.get("name") or "").startswith("Build-lab") and item["base"] == c["base"]:
            out[s["slot"]] = (c, s)
    return out


def upgrade_tiers(pool, rules, budget, ilvl=84, main_skill=None, log=None, rounds=UPGRADE_ROUNDS):
    """Raise crafted affixes one tier at a time (T3 -> T2 -> T1), best gain per extra divine first, while the
    budget allows. Every upgrade is applied and kept only if the whole build gets better."""
    log = log if log is not None else []
    cache = {}

    def tier_pool(base, tier, jewel, influence):
        key = (base, tier, jewel, influence)
        if key not in cache:
            kw = {"influence": influence} if influence else {}
            data = pool.affix_pool(base, ilvl=ilvl, tier=tier, domain="Jewel" if jewel else "Explicit", **kw)
            cache[key] = {(a["group"], a.get("influence")): a for a in data["affixes"]}
        return cache[key]

    for _ in range(rounds):
        items = crafted_items(pool, log)
        base_stats = pool.stats()
        cands = []
        for slot, (c, s) in items.items():
            jewel = c["step"] == "jewels"
            key = f"jewel {slot}" if jewel else f"crafted {slot}"
            infl = c.get("influence")
            old = c["affixes"]
            old_cost = item_cost(old, c["base"], jewel, infl, budget)
            if old_cost is None:
                continue
            for i, a in enumerate(old):
                if a["crafted"] or (a.get("tier") or 1) <= 1:
                    continue
                better = tier_pool(c["base"], a["tier"] - 1, jewel, infl).get((a["group"], a.get("influence")))
                if not better or better["tier"] >= a["tier"]:
                    continue
                new = old[:i] + [{"lines": better["lines"], "crafted": False, "group": a["group"],
                                  "tier": better["tier"], "type": a.get("type"),
                                  **({"influence": a["influence"]} if a.get("influence") else {})}] + old[i + 1:]
                cost = item_cost(new, c["base"], jewel, infl, budget)
                if not budget.can(cost, key):
                    continue
                item = s["item"]
                text = item_text(slot, c["base"], item.get("implicits") or [], item.get("enchants") or [], new, ilvl,
                                 _line(item.get("text"), "Sockets"), _line(item.get("text"), "Quality"), infl)
                cands.append({"slot": slot, "key": key, "jewel": jewel, "entry": c, "affixes": new, "text": text,
                              "extra": max(cost - old_cost, 0.0)})
        if not cands:
            break
        results = pool.probe([{"item": {"slot": c["slot"], "text": c["text"]}} for c in cands])
        ranked = []
        for c, r in zip(cands, results):
            rate = rules.rate(base_stats, r, max(1.0, c["extra"] * 100))   # per centi-divine
            if rules.improves(rate):
                ranked.append((rate, c))
        ranked.sort(key=lambda t: t[0], reverse=True)
        done, moved = set(), False
        for _, c in ranked:
            if len(done) >= UPGRADES_PER_ROUND:
                break
            infl = c["entry"].get("influence")
            cost = item_cost(c["affixes"], c["entry"]["base"], c["jewel"], infl, budget)
            if c["slot"] in done or not budget.can(cost, c["key"]):
                continue
            now = pool.stats()
            after = _apply_checked(pool, rules, c["slot"], c["text"], now, main_skill)
            if after is None:
                continue
            done.add(c["slot"])
            moved = True
            entry = {"step": c["entry"]["step"], "change": f"{c['slot']}: {(infl + ' ') if infl else ''}"
                                                           f"{c['entry']['base']} with "
                                                           f"{_describe(c['affixes'])} (tier upgrade)",
                     "value": rules.value(after), "item": c["text"]}
            log.append(_record(entry, c["entry"]["base"], c["affixes"], budget, c["jewel"], c["key"], influence=infl))
        if not moved:
            break
    return log


def tier_pools(pool, base, jewel=False, ilvl=84, influences=()):
    """{tier: affix pool at roll 0} for every tier the base's mod groups have: what rarecost.match_tiers reads a
    finished item's lines back against. ilvl matches the crafting default (84), so tier numbers mean the same on
    both sides: an item-level-86 top roll reads as T1, as the lab's best would. influences: the item's influences
    ("Elder" ...): their mods are added (marked "influence"), so influenced lines read back too."""
    domain = "Jewel" if jewel else "Explicit"

    def at(t):
        data = pool.affix_pool(base, ilvl=ilvl, tier=t, roll=0, domain=domain)
        for infl in influences or ():
            extra = pool.affix_pool(base, ilvl=ilvl, tier=t, roll=0, domain=domain, influence=infl)
            data = {**data, "affixes": data["affixes"] + [a for a in extra["affixes"] if a.get("influence")]}
        return data

    first = at(1)
    deepest = max((a.get("tiers") or 1 for a in first["affixes"]), default=1)
    out = {1: first}
    for t in range(2, deepest + 1):
        out[t] = at(t)
    return out
