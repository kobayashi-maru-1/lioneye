-- Evaluation operations inside a headless PoB (loaded by evaluator.py).
--
-- Probes use PoB's misc calculator (calcs.getMiscCalculator): no state change, ~5-20 ms each.
-- Changes (ev_apply) edit the build in memory the way PoB's UI does, then recalculate (~150-250 ms). A batch is
-- all-or-nothing: on any failure (bad op, calc error, main skill changed) the build is restored from a snapshot.
-- Arguments arrive as JSON strings and results leave as JSON strings (dkjson). Errors are raised without Lua
-- location prefixes (error(msg, 0)) so callers can show them as-is.

local dkjson = require "dkjson"

local function B() return launch.main.modes.BUILD end

local function fail(msg) error(msg, 0) end

local function decode(s, what)
  local v, _, err = dkjson.decode(s)
  if err then fail("bad JSON for " .. what .. ": " .. tostring(err)) end
  return v
end

-- A JSON array (dkjson gives arrays as Lua sequences; an object has string keys).
local function isList(v)
  if type(v) ~= "table" then return false end
  for k in pairs(v) do if type(k) ~= "number" then return false end end
  return true
end

-- PoB reports calc errors through launch.promptMsg (OnFrame runs in a protected call). Take and clear it.
local function takePrompt()
  local m = launch.promptMsg
  if not m then return nil end
  launch.promptMsg = nil
  m = tostring(m):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", "")
  -- Keep PoB's message, drop its UI boilerplate ("Error:\n\nIn 'OnFrame': ... \nv2.68.1 master\nPress Enter...").
  m = m:gsub("\nv%d+%.%d+.*$", ""):gsub("^Error:%s*", ""):gsub("^In '%w+':%s*", "")
  return m
end

local function int(v, what)
  local n = tonumber(v)
  if not n or n % 1 ~= 0 then fail(what .. " must be a whole number, got " .. tostring(v)) end
  return n
end

-- Influence names (as PoB shows them: "Elder Item") -> PoB item keys
local INFLUENCE_KEYS = { Shaper = "shaper", Elder = "elder", Crusader = "crusader", Redeemer = "eyrie",
                         Hunter = "basilisk", Warlord = "adjudicator" }

function ev_clear_prompt()
  launch.promptMsg = nil
end

local function mainSkillName()
  local ok, name = pcall(function() return B().calcsTab.mainEnv.player.mainSkill.activeEffect.grantedEffect.name end)
  return ok and name or nil
end

local function recalc()
  local b = B()
  b.buildFlag = true
  runCallback("OnFrame")
  ev_calc = nil
  local err = takePrompt()
  if err then fail("PoB's calculation failed: " .. err) end
end

-- ---------- minion counts ----------
-- PoB's Full DPS multiplies each skill by its gem's manual count. Andy, 2026-11-28: a minion gem's count is PoB's
-- own limit for it (ActiveMinionLimit), for designs, references and guides alike. Gems of the same minion skill
-- share the limit: the main skill's gem (else the first) gets it, the others keep theirs.

local countLog = { }   -- counts changed since the last ev_take_counts: {skill, from, to}

-- The socketed gem behind an active skill (what PoB's Full DPS reads the count from), or nil.
local function gemOf(activeSkill)
  local g = activeSkill.socketGroup
  if not g or g.source or not activeSkill.activeEffect then return nil end
  local ge = activeSkill.activeEffect.grantedEffect
  for _, inst in ipairs(g.gemList or { }) do
    local gd = inst.gemData
    if gd and ((gd.grantedEffect == ge and not ge.support) or gd.secondaryGrantedEffect == ge
               or (gd.vaalGem and (gd.grantedEffectList[1] == ge or gd.grantedEffectList[2] == ge))) then
      return inst
    end
  end
end

-- PoB's limit for a minion skill (CalcOffence's ActiveMinionLimit), or nil for skills without one.
local function minionLimit(env, activeSkill)
  local md = activeSkill.minion and activeSkill.minion.minionData
  if not md or not md.limit or activeSkill.skillFlags and activeSkill.skillFlags.disable then return nil end
  local ok, lim = pcall(function()
    return env.modDB:Override(nil, md.limit) or (calcLib.val(activeSkill.skillModList, md.limit, activeSkill.skillCfg)
      * activeSkill.skillModList:More(activeSkill.skillCfg, "ActiveMinionLimit"))
  end)
  lim = ok and tonumber(lim) and math.floor(lim) or nil
  return lim and lim >= 1 and lim or nil
end

-- Skills that hit themselves as well as summoning: PoB multiplies their own hit by the count too unless its
-- "count skill damage once" option is on (ConfigOptions.lua), so that option goes on with the count.
local COUNTED_ONCE = { { "Absolution", "absolutionSkillDamageCountedOnce" },
                       { "Dominating Blow", "dominatingBlowSkillDamageCountedOnce" },
                       { "Holy Strike", "holyStrikeSkillDamageCountedOnce" } }

local function countOnce(name)
  local ct = B().configTab
  for _, c in ipairs(COUNTED_ONCE) do
    if name:find(c[1], 1, true) and ct.varControls[c[2]] then
      local set = ct.configSets[ct.activeConfigSetId]
      if set.input[c[2]] ~= true then
        set.input[c[2]] = true
        ct.input = set.input
        ct:BuildModList()
        countLog[#countLog + 1] = { skill = name, config = c[2] }
        return true
      end
    end
  end
  return false
end

-- Minion gems that share one limit (two Raise Spectre groups, a skill and its transfigured version, golems of
-- different types) split it: the leader (the main skill, else the first) gets what the others leave, at least 1;
-- the others keep their counts, cut down only where together they'd leave the leader nothing. A Vaal gem holds
-- two skills: the first one seen sets its count. mainOthers: what the main skill's sharers hold (for countFix).
local mainOthers = 0

local function setCount(inst, name, n)
  if (inst.count or 1) == n then return false end
  countLog[#countLog + 1] = { skill = name, from = inst.count or 1, to = n }
  inst.count = n
  return true
end

-- Returns true when a count or option moved.
local function syncMinionCounts()
  local env = B().calcsTab.mainEnv
  if not env or not env.player or not env.player.activeSkillList then return false end
  local list, main = { }, env.player.mainSkill
  if main then list[1] = main end
  for _, s in ipairs(env.player.activeSkillList) do if s ~= main then list[#list + 1] = s end end
  local groups, order, seenInst = { }, { }, { }
  for _, s in ipairs(list) do
    local inst = gemOf(s)
    -- only gems Full DPS counts (and the main skill): another group's count multiplies nothing, so it takes no share
    local counted = s == main or (s.socketGroup and s.socketGroup.includeInFullDPS)
    local lim = inst and counted and not seenInst[inst] and minionLimit(env, s)
    if lim then
      seenInst[inst] = true
      local key = s.minion.minionData.limit
      if not groups[key] then groups[key] = { }; order[#order + 1] = key end
      table.insert(groups[key], { s = s, inst = inst, lim = lim, name = s.activeEffect.grantedEffect.name })
    end
  end
  local moved = false
  mainOthers = 0
  for _, key in ipairs(order) do
    local g = groups[key]
    local lead, avail, others = g[1], g[1].lim - 1, 0
    for i = 2, #g do
      local n = math.min(g[i].inst.count or 1, math.max(1, avail))
      moved = setCount(g[i].inst, g[i].name, n) or moved
      avail, others = avail - n, others + n
    end
    local n = math.max(1, lead.lim - others)
    moved = setCount(lead.inst, lead.name, n) or moved
    if lead.s == main then mainOthers = others end
    if n > 1 and countOnce(lead.name) then moved = true end
  end
  return moved
end

local function recalcCounted()
  recalc()
  if syncMinionCounts() then recalc() end
end

-- Sync after a load (the Python side calls it); returns the counts changed since the last call and clears them.
function ev_sync_counts()
  if syncMinionCounts() then recalc() end
  local out = countLog
  countLog = { }
  return dkjson.encode(out)
end

function ev_take_counts()
  local out = countLog
  countLog = { }
  return dkjson.encode(out)
end

-- A probe that changes the main skill's limit (a "+1 maximum spectres" item, a gem level) keeps the gem's count,
-- so Full DPS is corrected by the difference: (limit - count) x the minion's damage.
local function countFix(out)
  local env = B().calcsTab.mainEnv
  local main = env and env.player and env.player.mainSkill
  local inst = main and gemOf(main)
  local lim = tonumber(out.ActiveMinionLimit)
  if not inst or not lim or not main.minion or not main.socketGroup.includeInFullDPS then return 0 end
  if inst.gemData and inst.gemData.vaalGem then return 0 end   -- two skills share the gem's count: left alone
  local m = out.Minion or { }
  local dps = tonumber(m.TotalDPS)
  if not dps or dps ~= dps then return 0 end
  -- what Full DPS multiplies by the count for a minion skill (Calcs.lua): hits, poison and impale; then culling
  local poison, impale = tonumber(m.PoisonDPS) or 0, tonumber(m.ImpaleDPS) or 0
  dps = dps + (poison > 0 and (tonumber(m.TotalPoisonDPS) or 0) or 0) + (impale > 0 and impale or 0)
  local cull = tonumber(out.CullMultiplier) or 1
  local target = math.max(1, math.floor(lim) - mainOthers)
  return (target - (inst.count or 1)) * dps * math.max(1, cull)
end

local function calculator()
  if not ev_calc then
    local b = B()
    ev_calc = b.calcsTab.calcs.getMiscCalculator(b)
  end
  return ev_calc
end

local function num(v)
  if type(v) ~= "number" then return nil end
  if v ~= v or v == math.huge or v == -math.huge then return nil end
  return v
end

-- FullDPS: the calculator leaves these out when no group counts in Full DPS, the main calc says 0. Report 0.
local zeroWhenMissing = { FullDPS = true, FullDotDPS = true }

-- PoB's own build warnings for an output (BuildDisplayStats warnFunc rules, as the Calcs panel shows them),
-- leaving out the informational "DPS exceeds in game limit" ones, plus a main-skill cost check. These are the
-- hard rules an optimizer must not break: attribute requirements, unreserved life/mana, Precise Technique
-- accuracy, the main skill's cost.
-- PoB's own cost warnings (ManaCostWarningList, ...) are built only in the main calc, for every skill, so the
-- calculator's probes never have them. Both paths are judged by the same check instead: the main skill's cost
-- (LifeCost / ManaCost / RageCost / ESCost) against the pool it's paid from, as PoB's check does it.
local displayStatsModule
local function violations(out)
  if displayStatsModule == nil then
    local ok, m = pcall(LoadModule, "Modules/BuildDisplayStats")
    displayStatsModule = ok and type(m) == "table" and m or false
  end
  local list = { }
  local function scan(stats, o)
    for _, sd in ipairs(stats or { }) do
      if sd.stat and sd.warnFunc then
        local v = o[sd.stat]
        if sd.childStat then v = type(v) == "table" and v[sd.childStat] or nil end
        if v ~= nil then
          local okc, cond = true, true
          if sd.condFunc then okc, cond = pcall(sd.condFunc, v, o) end
          if okc and cond then
            local okw, w = pcall(sd.warnFunc, v, o)
            if okw and w and not tostring(w):find("exceeds in game limit") then list[#list + 1] = tostring(w) end
          end
        end
      end
    end
  end
  if displayStatsModule then
    scan(displayStatsModule.displayStats, out)
    if out.Minion then scan(displayStatsModule.minionDisplayStats, out.Minion) end
  end
  local esProtectsMana = false
  pcall(function() esProtectsMana = B().calcsTab.mainEnv.modDB:Flag(nil, "EnergyShieldProtectsMana") end)
  for _, c in ipairs({ { "Life", "LifeUnreserved", "LifeCost" }, { "Mana", "ManaUnreserved", "ManaCost" },
                       { "Rage", "Rage", "RageCost" }, { "Energy Shield", "EnergyShield", "ESCost" } }) do
    local cost = num(out[c[3]])
    if cost and cost > 0 then
      local pool = (num(out[c[2]]) or 0)
        + ((esProtectsMana and c[3] == "ManaCost") and (num(out.EnergyShield) or 0) or 0)
      if pool < cost then list[#list + 1] = "Not enough " .. c[1] .. " for the main skill's cost" end
    end
  end
  table.sort(list)
  return list
end

local function pick(out, keys, minionKeys)
  local res = { player = { } }
  for _, k in ipairs(keys) do
    res.player[k] = num(out[k])
    if res.player[k] == nil and zeroWhenMissing[k] then res.player[k] = 0 end
  end
  if out.Minion and minionKeys then
    res.minion = { }
    for _, k in ipairs(minionKeys) do res.minion[k] = num(out.Minion[k]) end
  end
  if res.player.FullDPS then
    local okFix, fix = pcall(countFix, out)
    if okFix and fix ~= 0 then res.player.FullDPS = math.max(0, res.player.FullDPS + fix) end
  end
  res.violations = violations(out)
  return res
end

-- ---------- lookups ----------

local gemByName
local function findGem(name)
  if type(name) ~= "string" then return nil end
  if not gemByName then
    gemByName = { }
    for id, gem in pairs(data.gems) do
      gemByName[gem.name:lower()] = id
    end
  end
  local lower = name:lower()
  local id = gemByName[lower] or gemByName[(lower:gsub(" support$", ""))]
    or data.gemForBaseName[lower] or data.gemForBaseName[lower .. " support"]
  return id and data.gems[id]
end

local function node(id)
  local n = B().spec.nodes[tonumber(id)]
  if not n then fail("no passive node " .. tostring(id)) end
  return n
end

-- The nodes allocating n takes: its path from the tree, or only n inside an Intuitive Leap / Thread of Hope /
-- Impossible Escape radius (PassiveSpec:AllocNode does the same).
local function pathOf(n)
  if not n.path then return nil end
  if n.intuitiveLeapLikesAffecting and #n.intuitiveLeapLikesAffecting > 0 then return { n } end
  return n.path
end

local function group(index)
  local b = B()
  local i = index == "main" and b.mainSocketGroup or tonumber(index)
  local g = b.skillsTab.socketGroupList[i]
  if not g then fail("no skill group " .. tostring(index)) end
  return g, i
end

local function parseItem(text)
  if type(text) ~= "string" then fail("item text must be a string") end
  local ok, item = pcall(function() return new("Item"):Item(text) end)
  if not ok or not item or not item.base then fail("PoB couldn't read the item:\n" .. text:sub(1, 200)) end
  item:BuildModList()
  return item
end

local function slotFor(slotName, item)
  local it = B().itemsTab
  local slot = type(slotName) == "string" and it.slots[slotName]
  if not slot then fail("no item slot '" .. tostring(slotName) .. "'") end
  if item and not it:IsItemValidForSlot(item, slotName) then
    fail((item.name or "the item") .. " can't go in " .. slotName)
  end
  return slot
end

-- Which node already holds a mastery effect (PoB lets each effect be chosen once on the tree).
local function effectHolder(effectId)
  for nodeId, eff in pairs(B().spec.masterySelections or { }) do
    if eff == effectId then return nodeId end
  end
end

-- Check a mastery effect choice for node n: offered by that mastery and not taken elsewhere. Returns the id.
local function checkMasteryEffect(n, effectId)
  local id = tonumber(effectId)
  local offered = false
  for _, fx in ipairs(n.masteryEffects or { }) do if fx.effect == id then offered = true end end
  if not id or not B().spec.tree.masteryEffects[id] or not offered then
    fail("mastery " .. n.id .. " (" .. tostring(n.dn) .. ") has no effect " .. tostring(effectId))
  end
  local holder = effectHolder(id)
  if holder and holder ~= n.id then
    fail("mastery effect " .. id .. " is already taken by node " .. holder .. "; PoB allows each effect once")
  end
  return id
end

-- A mastery node with one chosen effect, as PoB's node-power builder makes it (for calculator overrides).
local function masteryEffectNode(n, effectId)
  local eff = B().spec.tree.masteryEffects[checkMasteryEffect(n, effectId)]
  local en = { id = n.id, type = n.type, name = n.name, dn = n.dn, sd = { } }
  for i, sd in ipairs(eff.sd or { }) do en.sd[i] = sd end
  B().spec.tree:ProcessStats(en)
  return en
end

-- ---------- probes ----------

-- spec: {allocate = {ids}, masteries = {[id] = effectId}, deallocate = {ids}, addNodes = {ids},
--        removeNodes = {ids}, item = {slot, text}, conditions = {...}}
-- allocate adds each node with its path from the tree; a mastery (in allocate or on a path) needs its effect in
-- masteries. Several allocates union their shortest paths (may cost more than allocating one by one).
-- deallocate removes each node with the nodes that depend on it. addNodes/removeNodes take exact node sets.
local function buildOverride(spec)
  if type(spec) ~= "table" or isList(spec) and next(spec) then fail("a probe spec must be an object") end
  local o = { }
  local add, remove = { }, { }
  local masteries = spec.masteries or { }
  if type(masteries) ~= "table" or (isList(masteries) and next(masteries)) then fail("masteries must be an object {nodeId: effectId}") end
  for k, eff in pairs(masteries) do
    local n = node(k)
    if n.alloc and B().spec.masterySelections[n.id] ~= tonumber(eff) then
      fail("mastery " .. n.id .. " is already allocated with effect " .. tostring(B().spec.masterySelections[n.id])
           .. "; deallocate it first to change the effect")
    end
  end
  local seen, usedEffects = { }, { }  -- one synthetic node per mastery; each effect once per probe
  local function addNode(n)
    if n.alloc or seen[n.id] then return end
    seen[n.id] = true
    if n.type == "Mastery" then
      local eff = masteries[tostring(n.id)] or masteries[n.id]
      if not eff then fail("mastery " .. n.id .. " (" .. tostring(n.dn) .. ") needs an effect: masteries = {\"" .. n.id .. "\": effectId}") end
      if usedEffects[tonumber(eff)] then fail("mastery effect " .. tostring(eff) .. " is chosen twice") end
      usedEffects[tonumber(eff)] = true
      add[masteryEffectNode(n, eff)] = true
    else
      add[n] = true
    end
  end
  for _, id in ipairs(spec.allocate or { }) do
    local n = node(id)
    if not n.alloc then
      local path = pathOf(n)
      if not path then fail("node " .. id .. " (" .. tostring(n.dn) .. ") can't be reached from the tree") end
      for _, p in ipairs(path) do addNode(p) end
    end
  end
  for _, id in ipairs(spec.addNodes or { }) do addNode(node(id)) end
  for _, id in ipairs(spec.deallocate or { }) do
    local n = node(id)
    if n.alloc then
      for _, d in ipairs(n.depends or { n }) do remove[d] = true end
    end
  end
  for _, id in ipairs(spec.removeNodes or { }) do
    local n = node(id)
    if n.alloc then remove[n] = true end
  end
  -- The calculator doesn't match a real deallocation when a removed socket holds a jewel (cluster subgraphs,
  -- radius jewels): checked against XML reloads. Refuse instead of returning a wrong number.
  local jewels = B().spec.jewels or { }
  for n in pairs(remove) do
    if n.type == "Socket" and jewels[n.id] and jewels[n.id] ~= 0 then
      fail("removing " .. tostring(n.dn) .. " (" .. n.id .. ") takes out a socketed jewel; a probe can't model "
           .. "that exactly, use apply deallocate")
    end
  end
  if next(add) then o.addNodes = add end
  if next(remove) then o.removeNodes = remove end
  if spec.item then
    local item = parseItem(spec.item.text)
    local slot = slotFor(spec.item.slot, item)
    if spec.item.slot:find("^Flask") and not slot.active then
      fail(spec.item.slot .. " is switched off and a probe keeps the slot's state; use apply equip")
    end
    o.repSlotName = spec.item.slot
    o.repItem = item
  end
  if spec.conditions then
    if not isList(spec.conditions) then fail("conditions must be a list of condition names") end
    o.conditions = spec.conditions
  end
  local points = 0
  for _ in pairs(add) do points = points + 1 end
  for _ in pairs(remove) do points = points - 1 end
  return o, points
end

-- specs: JSON list of specs; keys / minionKeys: JSON lists. Returns a JSON list of results ({error} per bad spec).
function ev_probe(specsJson, keysJson, minionKeysJson)
  local specs = decode(specsJson, "probe specs")
  if not isList(specs) then fail("probe specs must be a list") end
  local keys, minionKeys = decode(keysJson, "keys"), decode(minionKeysJson, "minion keys")
  local calc = calculator()
  local out = { }
  for i, spec in ipairs(specs) do
    local ok, res = pcall(function()
      local o, points = buildOverride(spec)
      local r = pick(calc(o), keys, minionKeys)
      r.points = points
      return r
    end)
    out[i] = ok and res or { error = tostring(res) }
  end
  return dkjson.encode(out)
end

-- The build's current numbers, from the main calc.
function ev_stats(keysJson, minionKeysJson)
  local res = pick(B().calcsTab.mainOutput, decode(keysJson, "keys"), decode(minionKeysJson, "minion keys"))
  res.mainSkill = mainSkillName()
  return dkjson.encode(res)
end

-- ---------- changes ----------

local added = { }  -- item ids ev_apply added, so a later replacement can delete them

local ops = { }

function ops.allocate(op)
  local spec = B().spec
  local masteries = op.masteries or { }
  for k, eff in pairs(masteries) do
    local n = node(k)
    if n.alloc and spec.masterySelections[n.id] ~= tonumber(eff) then
      fail("mastery " .. n.id .. " is already allocated with effect " .. tostring(spec.masterySelections[n.id])
           .. "; deallocate it first to change the effect")
    end
  end
  for _, id in ipairs(op.nodes or { }) do
    local n = node(id)
    if not n.alloc then
      local path = pathOf(n)
      if not path then fail("node " .. id .. " (" .. tostring(n.dn) .. ") can't be reached from the tree") end
      for _, p in ipairs(path) do
        if p.type == "Mastery" and not p.alloc then
          local eff = masteries[tostring(p.id)] or masteries[p.id]
          if not eff then fail("mastery " .. p.id .. " (" .. tostring(p.dn) .. ") needs an effect: masteries = {\"" .. p.id .. "\": effectId}") end
          spec.masterySelections[p.id] = checkMasteryEffect(p, eff)
        end
      end
      spec:AllocNode(n)
    end
  end
end

function ops.deallocate(op)
  local spec = B().spec
  for _, id in ipairs(op.nodes or { }) do
    local n = node(id)
    if n.alloc then spec:DeallocNode(n) end
  end
end

local function dropIfOurs(it, id)
  if id and id ~= 0 and added[id] and it.items[id] then
    added[id] = nil
    it:DeleteItem(it.items[id], true)
  end
end

local function setFlaskActive(it, slotName, slot, active)
  slot.active = active
  if it.activeItemSet and it.activeItemSet[slotName] then it.activeItemSet[slotName].active = active end
  if slot.controls and slot.controls.activate then slot.controls.activate.state = active end
end

function ops.equip(op)
  local it = B().itemsTab
  local item = parseItem(op.text)
  local slot = slotFor(op.slot, item)
  local old = slot.selItemId
  it:AddItem(item, true)
  added[item.id] = true
  slot:SetSelItemId(item.id)
  if op.slot:find("^Flask") then setFlaskActive(it, op.slot, slot, op.active ~= false) end
  it:PopulateSlots()
  if slot.selItemId ~= item.id then fail("PoB didn't keep the item in " .. op.slot) end
  dropIfOurs(it, old)
end

function ops.unequip(op)
  local it = B().itemsTab
  local slot = slotFor(op.slot)
  local old = slot.selItemId
  slot:SetSelItemId(0)
  it:PopulateSlots()
  dropIfOurs(it, old)
end

-- Fields a gem instance carries for the gem it was (minion choice, skill part, ...), cleared on replacement.
local gemStateFields = { "skillPart", "skillPartCalcs", "skillMinion", "skillMinionCalcs", "skillMinionItemSet",
  "skillMinionItemSetCalcs", "skillMinionSkill", "skillMinionSkillCalcs", "skillStageCount", "skillStageCountCalcs",
  "skillMineCount", "skillMineCountCalcs", "statSet", "statSetCalcs", "errMsg" }

-- Replace the gem at index (or append when index is past the end) in a group ("main" or 1-based index).
function ops.gem(op)
  local g = group(op.group)
  local gem = findGem(op.name)
  if not gem then fail("no gem '" .. tostring(op.name) .. "'") end
  local index = op.index and int(op.index, "gem index") or (#g.gemList + 1)
  if index < 1 or index > #g.gemList + 1 then fail("gem index " .. tostring(index) .. " is out of range") end
  if op.level ~= nil then int(op.level, "gem level") end
  if op.quality ~= nil then int(op.quality, "gem quality") end
  local inst = g.gemList[index]
  if not inst then
    inst = { enabled = true, enableGlobal1 = true, enableGlobal2 = false, count = 1, qualityId = "Default" }
    g.gemList[#g.gemList + 1] = inst
  end
  for _, f in ipairs(gemStateFields) do inst[f] = nil end
  -- Without gemData, ProcessSocketGroup keeps the level we set instead of resetting it to the gem's max.
  inst.gemData, inst.grantedEffect = nil, nil
  inst.gemId, inst.skillId, inst.nameSpec = gem.id, gem.grantedEffectId, gem.name
  inst.level = op.level or gem.naturalMaxLevel or 20
  inst.quality = op.quality or 0
  inst.count = 1
  if op.enabled ~= nil then inst.enabled = op.enabled end
  B().skillsTab:ProcessSocketGroup(g)
end

ops["gem-remove"] = function(op)
  local g = group(op.group)
  local index = int(op.index, "gem index")
  if not g.gemList[index] then fail("no gem at index " .. index) end
  table.remove(g.gemList, index)
  B().skillsTab:ProcessSocketGroup(g)
end

ops["gem-enable"] = function(op)
  local g = group(op.group)
  local inst = g.gemList[int(op.index, "gem index")]
  if not inst then fail("no gem at index " .. tostring(op.index)) end
  inst.enabled = op.enabled ~= false
end

-- Start the passive tree over: only the class start (and the ascendancy start) allocated, masteries cleared.
-- class: name or id; ascendancy: name (default: keep the current one when the class doesn't change; none
-- otherwise). Jewels stay in the item set but their sockets are no longer allocated.
ops["tree-reset"] = function(op)
  local spec = B().spec
  local classId
  for id, c in pairs(spec.tree.classes) do
    if c.name == op.class or id == tonumber(op.class) then classId = id end
  end
  if not classId then fail("no class '" .. tostring(op.class) .. "'") end
  local keepAsc = (classId == spec.curClassId) and spec.curAscendClassName or nil
  local ascName = op.ascendancy or keepAsc
  spec:ResetNodes()
  spec:SelectClass(classId)
  if ascName and ascName ~= "None" then
    local ascId
    for id, a in pairs(spec.curClass.classes) do if a.name == ascName then ascId = id end end
    if not ascId then fail("class " .. spec.curClassName .. " has no ascendancy '" .. tostring(ascName) .. "'") end
    spec:SelectAscendClass(ascId)
  end
  spec:BuildAllDependsAndPaths()
end

-- A Config tab option, by its variable name (as in the build XML's <Input name="...">).
function ops.config(op)
  local ct = B().configTab
  if type(op.var) ~= "string" or not ct.varControls[op.var] then fail("no config option '" .. tostring(op.var) .. "'") end
  local tv = type(op.value)
  if tv ~= "string" and tv ~= "number" and tv ~= "boolean" then fail("a config value must be a string, number or boolean") end
  local set = ct.configSets[ct.activeConfigSetId]
  set.input[op.var] = op.value
  ct.input = set.input
  ct:BuildModList()
end

-- The spectre a group's Raise Spectre gems raise: by PoB's id or by name ("Wretched Defiler"; several ids with
-- one name: the first by id). Added to the build's spectre library. op: {name, group? ("main" or an index)}.
local function spectreId(name)
  if type(name) ~= "string" or name == "" then fail("a spectre name is needed") end
  if data.spectres[name] then return name end
  local want, ids, close = name:lower(), { }, { }
  for id, m in pairs(data.spectres) do
    local n = (m.name or ""):lower()
    if n == want then ids[#ids + 1] = id
    elseif n:find(want, 1, true) or want:find(n, 1, true) then close[#close + 1] = m.name end
  end
  table.sort(ids)
  if ids[1] then return ids[1] end
  table.sort(close)
  local hint = #close > 0 and (" (close: " .. table.concat(close, ", ", 1, math.min(5, #close)) .. ")") or ""
  fail("no spectre named '" .. name .. "'" .. hint)
end

function ops.spectre(op)
  local b = B()
  local id = spectreId(op.name)
  local g = group(op.group or "main")
  local found = false
  for _, inst in ipairs(g.gemList) do
    local ge = inst.gemData and inst.gemData.grantedEffect
    if ge and ge.id == "RaiseSpectre" then
      inst.skillMinion, inst.skillMinionCalcs = id, id
      inst.skillMinionSkill, inst.skillMinionSkillCalcs = 1, 1   -- the new spectre's first skill
      found = true
    end
  end
  if not found then fail("skill group " .. tostring(op.group or "main") .. " has no Raise Spectre gem") end
  local have = false
  for _, s in ipairs(b.spectreList) do if s == id then have = true end end
  if not have then table.insert(b.spectreList, id) end
  b.skillsTab:ProcessSocketGroup(g)
end

-- ops: JSON list of {op = "...", ...}; allowMainChange: JSON bool. All-or-nothing: on a bad op, a calc error,
-- or (unless allowed) a different main skill afterwards, the build is restored and the error returned.
-- Returns JSON {ok = true} or {error = msg}.
function ev_apply(opsJson, allowMainChangeJson)
  local okDecode, list = pcall(decode, opsJson, "ops")
  if not okDecode then return dkjson.encode({ error = list }) end
  if not isList(list) then return dkjson.encode({ error = "ops must be a list of {op = ...}" }) end
  local allowMainChange = decode(allowMainChangeJson, "allowMainChange") == true
  local b = B()
  local before = mainSkillName()
  local snapshot = b:SaveDB("ev-snapshot")
  if type(snapshot) ~= "string" or snapshot == "" then
    return dkjson.encode({ error = "couldn't snapshot the build before changing it; nothing was changed" })
  end
  local addedBefore = copyTable(added, true)
  local ok, err = pcall(function()
    for _, op in ipairs(list) do
      if type(op) ~= "table" then fail("each op must be an object") end
      local fn = ops[op.op]
      if not fn then fail("unknown op '" .. tostring(op.op) .. "'") end
      fn(op)
    end
    recalcCounted()
    local after = mainSkillName()
    if not allowMainChange and after ~= before then
      fail("the main skill changed from " .. tostring(before) .. " to " .. tostring(after)
           .. "; pass allow_main_change to keep it")
    end
  end)
  if ok then return dkjson.encode({ ok = true }) end
  -- Restore the build as it was. If that fails the build is gone: report it as lost (the caller must reload).
  takePrompt()
  countLog = { }   -- the failed changes' count moves are undone with the build
  local okLoad, loadErr = pcall(loadBuildFromXML, snapshot, "ev-snapshot")
  local restoreErr = (not okLoad and tostring(loadErr)) or takePrompt()
  added = addedBefore
  ev_calc = nil
  if restoreErr or not B() or mainSkillName() ~= before then
    return dkjson.encode({ error = tostring(err), lost = "restoring the build failed: " .. tostring(restoreErr or "main skill differs") })
  end
  return dkjson.encode({ error = tostring(err) })
end

-- ---------- support trials ----------

-- Supports PoB allows on the main skill as it is now (its current skill types, which include types added by
-- the supports already in the group), not already in the group.
local function compatibleSupports()
  local b = B()
  local skill = b.calcsTab.mainEnv.player.mainSkill
  if not skill then fail("no main skill") end
  local g = group("main")
  local have = { }
  for _, inst in ipairs(g.gemList) do if inst.gemId then have[inst.gemId] = true end end
  local out = { }
  for id, gem in pairs(data.gems) do
    local ge = gem.grantedEffect
    if ge and ge.support and not ge.unsupported and not have[id] then
      local ok, yes = pcall(calcLib.canGrantedEffectSupportActiveSkill, ge, skill)
      if ok and yes then out[#out + 1] = gem end
    end
  end
  table.sort(out, function(a, b) return a.name < b.name end)
  return out
end

function ev_compatible_supports()
  local out = { }
  for _, gem in ipairs(compatibleSupports()) do out[#out + 1] = gem.name end
  return dkjson.encode(out)
end

-- The same, with what a budget filter needs: awakened (a "plus version" of another support) and exceptional
-- (Empower, Enlighten, Enhance and the like).
function ev_compatible_supports_info()
  local out = { }
  for _, gem in ipairs(compatibleSupports()) do
    out[#out + 1] = { name = gem.name, awakened = gem.grantedEffect.plusVersionOf ~= nil,
                      exceptional = gem.tags and gem.tags.exceptional == true, maxLevel = gem.naturalMaxLevel }
  end
  return dkjson.encode(out)
end

-- Try each candidate support in slot `index` of the main group (a support's slot, or one past the end to add),
-- one recalc each; the group is restored after. trials: JSON list of {index, name, level?, quality?, enabled?}.
-- A trial that changes the main skill or fails PoB's calculation returns {error}.
function ev_support_trials(trialsJson, keysJson, minionKeysJson)
  local trials = decode(trialsJson, "trials")
  if not isList(trials) then fail("trials must be a list") end
  local keys, minionKeys = decode(keysJson, "keys"), decode(minionKeysJson, "minion keys")
  local b = B()
  local g = group("main")
  local mainName = mainSkillName()
  local saved = { }
  for i, inst in ipairs(g.gemList) do saved[i] = copyTable(inst, true) end
  local savedActive = g.mainActiveSkill
  local count = #g.gemList
  local out = { }
  for t, trial in ipairs(trials) do
    local ok, res = pcall(function()
      if type(trial) ~= "table" then fail("each trial must be an object") end
      trial.index = int(trial.index, "trial index")
      local cur = g.gemList[trial.index]
      if cur and not (cur.gemData and cur.gemData.grantedEffect.support) then
        fail("gem " .. tostring(trial.index) .. " (" .. tostring(cur.nameSpec) .. ") isn't a support")
      end
      ops.gem({ group = "main", index = trial.index, name = trial.name, level = trial.level,
                quality = trial.quality or 0, enabled = trial.enabled })
      b.buildFlag = true
      runCallback("OnFrame")
      local err = takePrompt()
      if err then fail("PoB's calculation failed: " .. err) end
      if mainSkillName() ~= mainName then fail("the main skill changed to " .. tostring(mainSkillName())) end
      return pick(b.calcsTab.mainOutput, keys, minionKeys)
    end)
    out[t] = ok and res or { error = tostring(res) }
    -- restore the group's gems (same tables, original fields) for the next trial
    for i = #g.gemList, count + 1, -1 do g.gemList[i] = nil end
    for i, inst in ipairs(saved) do
      local live = g.gemList[i]
      for k in pairs(live) do live[k] = nil end
      for k, v in pairs(inst) do live[k] = v end
    end
    g.mainActiveSkill = savedActive
    b.skillsTab:ProcessSocketGroup(g)
  end
  recalc()
  return dkjson.encode(out)
end

-- ---------- reading the build ----------

function ev_groups()
  local b = B()
  local out = { }
  for i, g in ipairs(b.skillsTab.socketGroupList) do
    local gems = { }
    for j, inst in ipairs(g.gemList) do
      gems[j] = { index = j, name = inst.nameSpec, level = inst.level, quality = inst.quality,
                  enabled = inst.enabled ~= false, count = inst.count or 1,
                  -- PoB sets skillMinion on every minion gem; only Raise Spectre's is a chosen spectre
                  spectre = inst.gemData and inst.gemData.grantedEffect and inst.gemData.grantedEffect.id == "RaiseSpectre"
                            and inst.skillMinion or nil,
                  support = inst.gemData and inst.gemData.grantedEffect.support and true or false }
    end
    -- source: set for groups PoB makes for skills granted by items, the tree or config (not socketed gems)
    out[i] = { index = i, label = g.label or "", slot = g.slot or "", enabled = g.enabled ~= false,
               main = (i == b.mainSocketGroup), fullDPS = g.includeInFullDPS and true or false, gems = gems,
               source = g.source }
  end
  return dkjson.encode(out)
end

-- Unallocated nodes reachable from the tree, for node-power style searches. Skips mastery and class-start
-- nodes, and nodes farther than maxDist points. ascendancy = true lists the current ascendancy's nodes instead
-- of the main tree's (multiple-choice options left out).
function ev_reachable_nodes(maxDist, ascendancyJson)
  maxDist = tonumber(maxDist)
  local asc = ascendancyJson and decode(ascendancyJson, "ascendancy flag") == true
  local spec = B().spec
  local out = { }
  for id, n in pairs(spec.nodes) do
    local path = pathOf(n)
    local inAsc = n.ascendancyName ~= nil
    if not n.alloc and path and n.type ~= "Mastery" and n.type ~= "ClassStart" and n.type ~= "AscendClassStart"
       and not n.isProxy and (not maxDist or #path <= maxDist)
       and ((not asc and not inAsc) or (asc and inAsc and n.ascendancyName == spec.curAscendClassName
                                         and not n.isMultipleChoiceOption)) then
      out[#out + 1] = { id = id, name = n.dn, type = n.type, dist = #path }
    end
  end
  table.sort(out, function(a, b) return a.id < b.id end)
  return dkjson.encode(out)
end

-- Passive points in use: {used (main tree, masteries included), ascendancy, class, ascendancyName}.
function ev_points()
  local spec = B().spec
  local used, asc = spec:CountAllocNodes()
  -- What the character level allows, as PoB counts it (Build.lua: level - 1 + 23 quest points + extras such
  -- as the bandit reward).
  local out = B().calcsTab.mainOutput or { }
  local level = tonumber(B().characterLevel) or 1
  return dkjson.encode({ used = used, ascendancy = asc, class = spec.curClassName,
                         ascendancyName = spec.curAscendClassName,
                         available = level - 1 + 23 + (tonumber(out.ExtraPoints) or 0), ascendancyAvailable = 8 })
end

-- Gear and jewel slots as they are now: [{slot, socket, nodeId?, cluster?, item = {name, rarity, base, type,
-- enchants, implicits}?}]. Sockets are listed only when allocated; swap, abyssal and graft slots are left out.
function ev_slots()
  local b = B()
  local it, spec = b.itemsTab, b.spec
  local out = { }
  for _, slot in ipairs(it.orderedSlots) do
    local name = slot.slotName
    local socket = slot.nodeId ~= nil
    local shown
    if socket then
      shown = spec.allocNodes[slot.nodeId] ~= nil
    else
      local ok, s = pcall(function() return not slot.IsShown or slot:IsShown() end)
      shown = ok and s
    end
    if shown and not name:find("Swap") and not name:find("Abyssal") and not name:find("^Graft")
       and not name:find("Wickerman") then
      local e = { slot = name, socket = socket, nodeId = slot.nodeId }
      if socket then
        local n = spec.nodes[slot.nodeId]
        e.cluster = n and n.expansionJewel ~= nil or false
      end
      local item = it.items[slot.selItemId]
      if item then
        local enchants, implicits = { }, { }
        for _, ml in ipairs(item.enchantModLines or { }) do enchants[#enchants + 1] = ml.line end
        for _, ml in ipairs(item.implicitModLines or { }) do implicits[#implicits + 1] = ml.line end
        local influences = { }
        for name, key in pairs(INFLUENCE_KEYS) do
          if item[key] then influences[#influences + 1] = name end
        end
        table.sort(influences)
        e.item = { name = item.name, rarity = item.rarity, base = item.baseName, type = item.type,
                   cluster = item.clusterJewel ~= nil, enchants = enchants, implicits = implicits,
                   influences = influences, text = item:BuildRaw() }
      end
      out[#out + 1] = e
    end
  end
  return dkjson.encode(out)
end

-- Explicit affixes a rare of base `base` can roll at item level `ilvl` (PoB's spawn weights: the first of the
-- mod's weight keys the base has decides), one per mod group at tier `tier` (T1 = highest level; groups with
-- fewer tiers give their lowest), rolled at `roll` (0-1, default 0.5). bench = true adds the best crafting-bench
-- mod per group for the base's item type. Also returns the base's implicit lines at the same roll.
-- influence ("Shaper", "Elder", "Crusader", "Redeemer", "Hunter", "Warlord") adds that influence's mods (spawn
-- weight from the base's influence tag), marked influence = the name; their tiers count among that influence's
-- mods of the group only. A group the plain pool has too then appears twice; one affix per group still applies.
-- args (JSON): {base, ilvl?, tier?, roll?, domain? ("Explicit", "Jewel", ...), bench?, influence?}
function ev_affix_pool(argsJson)
  local a = decode(argsJson, "affix pool args")
  local base = data.itemBases[a.base]
  if not base then fail("no item base '" .. tostring(a.base) .. "'") end
  local infTag
  if a.influence then
    local key = INFLUENCE_KEYS[a.influence]
    if not key then fail("unknown influence '" .. tostring(a.influence) .. "'") end
    infTag = base.influenceTags and base.influenceTags[key]
    if not infTag then fail("'" .. a.base .. "' can't be influenced") end
  end
  local ilvl, tier, roll = tonumber(a.ilvl) or 84, tonumber(a.tier) or 2, tonumber(a.roll) or 0.5
  local mods = data.itemMods[a.domain or "Explicit"]
  if not mods then fail("no mod domain '" .. tostring(a.domain) .. "'") end
  local function rolled(mod)
    local lines = { }
    for _, line in ipairs(mod) do lines[#lines + 1] = itemLib.applyRange(line, roll) end
    return lines
  end
  local groups, igroups = { }, { }
  for id, mod in pairs(mods) do
    if (mod.type == "Prefix" or mod.type == "Suffix") and (mod.level or 1) <= ilvl and mod.group then
      local weight, iweight = 0, 0
      for i, key in ipairs(mod.weightKey or { }) do
        if base.tags[key] then weight = (mod.weightVal or { })[i] or 0; break end
      end
      if infTag then
        for i, key in ipairs(mod.weightKey or { }) do
          if key == infTag then iweight = (mod.weightVal or { })[i] or 0; break end
        end
      end
      if weight > 0 then
        groups[mod.group] = groups[mod.group] or { }
        table.insert(groups[mod.group], { id = id, mod = mod })
      elseif iweight > 0 then
        igroups[mod.group] = igroups[mod.group] or { }
        table.insert(igroups[mod.group], { id = id, mod = mod })
      end
    end
  end
  local out = { }
  local function add(set, influence)
    for groupName, list in pairs(set) do
      table.sort(list, function(x, y) return (x.mod.level or 0) > (y.mod.level or 0) end)
      local t = math.min(tier, #list)
      local p = list[t]
      out[#out + 1] = { id = tostring(p.id), type = p.mod.type, group = groupName, tier = t, tiers = #list,
                        level = p.mod.level, lines = rolled(p.mod), crafted = false, influence = influence }
    end
  end
  add(groups, nil)
  add(igroups, a.influence)
  if a.bench then
    local best = { }
    for i, mod in ipairs(data.masterMods or { }) do
      -- meta-crafts ("Can have up to 3 Crafted Modifiers", "Prefixes Cannot Be Changed") do nothing in a calc
      local first = mod[1] or ""
      local meta = first:find("^Can have up to") or first:find("Cannot Be Changed") or first:find("^Cannot roll")
      if not meta and mod.types and mod.types[base.type] and (mod.type == "Prefix" or mod.type == "Suffix") and mod.group
         and (mod.level or 1) <= ilvl and (not best[mod.group] or (mod.level or 0) > (best[mod.group].mod.level or 0)) then
        best[mod.group] = { id = "Bench" .. i, mod = mod }
      end
    end
    for groupName, p in pairs(best) do
      out[#out + 1] = { id = p.id, type = p.mod.type, group = groupName, tier = 1, tiers = 1, level = p.mod.level,
                        lines = rolled(p.mod), crafted = true }
    end
  end
  table.sort(out, function(x, y) return x.id < y.id end)
  local implicits = { }
  for line in (base.implicit or ""):gmatch("[^\n]+") do implicits[#implicits + 1] = itemLib.applyRange(line, roll) end
  return dkjson.encode({ base = a.base, type = base.type, implicits = implicits, affixes = out })
end

-- Unallocated masteries reachable from the tree, with the effects each still offers (effects taken by another
-- mastery are left out).
function ev_reachable_masteries(maxDist)
  maxDist = tonumber(maxDist)
  local out = { }
  for id, n in pairs(B().spec.nodes) do
    local path = pathOf(n)
    if n.type == "Mastery" and not n.alloc and path and not n.ascendancyName and (not maxDist or #path <= maxDist) then
      local effects = { }
      for _, fx in ipairs(n.masteryEffects or { }) do
        if not effectHolder(fx.effect) then effects[#effects + 1] = fx.effect end
      end
      out[#out + 1] = { id = id, name = n.dn, dist = #path, effects = effects }
    end
  end
  table.sort(out, function(a, b) return a.id < b.id end)
  return dkjson.encode(out)
end

-- Node ids PoB would allocate to reach node `id`, or [] when it's allocated or unreachable.
function ev_node_path(id)
  local n = node(decode(id, "node id"))
  local out = { }
  for _, p in ipairs((not n.alloc and pathOf(n)) or { }) do out[#out + 1] = p.id end
  return dkjson.encode(out)
end

-- Allocated nodes the path to node `id` attaches to (neighbours of the path's last node), or [] when it's
-- allocated or unreachable. A path whose anchors are all being removed would float.
function ev_node_anchors(id)
  local n = node(decode(id, "node id"))
  local path = not n.alloc and pathOf(n)
  local out = { }
  if path and #path > 0 then
    for _, other in ipairs(path[#path].linked or { }) do
      if other.alloc then out[#out + 1] = other.id end
    end
  end
  return dkjson.encode(out)
end

-- Node ids deallocating node `id` removes (it and the nodes that depend on it).
function ev_node_depends(id)
  local n = node(decode(id, "node id"))
  local out = { }
  for _, d in ipairs((n.alloc and (n.depends or { n })) or { }) do out[#out + 1] = d.id end
  return dkjson.encode(out)
end

-- What the build XML stores for a gem: {gemId (game id), variantId, skillId, name, maxLevel}.
function ev_gem_info(name)
  local gem = findGem(decode(name, "gem name"))
  if not gem then return dkjson.encode({ error = "no gem" }) end
  return dkjson.encode({ gemId = gem.gameId, variantId = gem.variantId, skillId = gem.grantedEffectId,
                         name = gem.name, maxLevel = gem.naturalMaxLevel })
end

-- A unique's item text from PoB's own unique data, ready for an equip op: {name, base, text, variants} or
-- {error}. args (JSON): {name, base?}. name is the unique's title ("Mageblood"); base picks one when a title
-- exists on several bases. PoB equips its default (current) variant.
function ev_unique_text(argsJson)
  local a = decode(argsJson, "unique args")
  if type(a.name) ~= "string" then fail("unique name must be a string") end
  local want, wantBase = a.name:lower(), type(a.base) == "string" and a.base:lower() or nil
  local found = { }
  for _, typeList in pairs(data.uniques) do
    for _, raw in pairs(typeList) do
      local title, base = raw:match("^%s*([^\r\n]+)\r?\n%s*([^\r\n]+)")
      if title and title:lower() == want and (not wantBase or base:lower() == wantBase) then
        found[#found + 1] = { title = title, base = base, raw = raw }
      end
    end
  end
  if #found == 0 then return dkjson.encode({ error = "PoB has no unique '" .. a.name .. "'" }) end
  -- The same title and base listed twice (e.g. in two of PoB's unique lists) is one unique: take the first.
  local bases, seen = { }, { }
  for _, f in ipairs(found) do
    if not seen[f.base] then seen[f.base] = true; bases[#bases + 1] = f.base end
  end
  if #bases > 1 then
    return dkjson.encode({ error = "'" .. a.name .. "' exists on several bases; give one of: "
                           .. table.concat(bases, ", ") })
  end
  local f = found[1]
  local text = "Rarity: UNIQUE\n" .. f.raw
  local item = parseItem(text)
  local variants = { }
  for _, v in ipairs(item.variantList or { }) do variants[#variants + 1] = v end
  return dkjson.encode({ name = f.title, base = item.baseName, text = text, variants = variants })
end

-- Allocated nodes (for removal searches), with how many points removing each frees (itself + dependents).
function ev_allocated_nodes()
  local out = { }
  for id, n in pairs(B().spec.allocNodes) do
    if n.type ~= "ClassStart" and n.type ~= "AscendClassStart" and not n.ascendancyName then
      out[#out + 1] = { id = id, name = n.dn, type = n.type, frees = #(n.depends or { n }) }
    end
  end
  table.sort(out, function(a, b) return a.id < b.id end)
  return dkjson.encode(out)
end

-- After loading a new build, forget items added to the previous one.
function ev_reset()
  added = { }
  countLog = { }
  ev_calc = nil
  launch.promptMsg = nil
end
