-- Starts Path of Building's own headless mode (HeadlessWrapper.lua) inside exile-leveling.exe
-- and answers stat requests from the guide. Set by the exe before this runs:
--   host_dir           the unpacked PoB folder (forward slashes)
--   host_log(line)     writes a line to the exe's log
--   host_inflate(data) zlib-inflates data (PoB's Inflate; headless mode has none)
--   host_fetch(path)   downloads a timeless jewel file (path relative to host_dir); true if it did

local dir = host_dir

-- PoB opens files relative to its own folder; the exe's working folder is elsewhere.
local function abs(path)
	if type(path) ~= "string" or path:match("^%a:[/\\]") or path:match("^[/\\]") then
		return path
	end
	return dir .. "/" .. path
end

local raw = {
	loadfile = loadfile,
	open = io.open,
	lines = io.lines,
	remove = os.remove,
	rename = os.rename,
}
loadfile = function(path, ...) return raw.loadfile(abs(path), ...) end

-- Timeless jewel data isn't bundled (170 MB); the exe downloads a jewel's file the first
-- time PoB opens it. PoB tries X.zip, then X.zip.part0, part1, ... until one is missing.
local JEWELS = dir .. "/Data/TimelessJewelData/"
local fetched = {}
io.open = function(path, mode, ...)
	local full = abs(path)
	local writing = mode ~= nil and mode:find("[wa+]") ~= nil
	if type(full) == "string" and full:sub(1, #JEWELS) == JEWELS then
		-- PoB caches the inflated data as X.bin but never reads it back headless (no file search).
		if writing and full:match("%.bin$") then
			return nil, "not cached"
		end
		local file, err = raw.open(full, mode, ...)
		if file or writing then
			return file, err
		end
		local name = full:sub(#dir + 2)
		if fetched[name] == nil then
			fetched[name] = host_fetch ~= nil and host_fetch(name) or false
		end
		if fetched[name] then
			return raw.open(full, mode, ...)
		end
		return file, err
	end
	return raw.open(full, mode, ...)
end
io.lines = function(path, ...)
	if path == nil then return raw.lines() end
	return raw.lines(abs(path), ...)
end
os.remove = function(path) return raw.remove(abs(path)) end
os.rename = function(from, to) return raw.rename(abs(from), abs(to)) end
-- No console to read from.
io.read = function() return nil end
-- The standalone interpreter's command-line table; PoB reads arg[1] as a build link to open.
arg = {}

local lastLine = ""
print = function(...)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[i] = tostring((select(i, ...)))
	end
	lastLine = table.concat(parts, "\t")
	host_log(lastLine)
end

package.path = dir .. "/?.lua;" .. dir .. "/lua/?.lua;" .. dir .. "/lua/?/init.lua"
package.cpath = ""

-- PoB's text boxes use lua-utf8, a native module. Headless never edits text,
-- so byte-wise string functions stand in for it.
package.preload["lua-utf8"] = function()
	return setmetatable({
		next = function(s, i)
			i = (i or 0) + 1
			if i > #s then return nil end
			return i, s:byte(i)
		end,
	}, { __index = string })
end

dofile = function(path)
	if path == "Launch.lua" then
		-- HeadlessWrapper defines these just before it starts PoB; point them at PoB's folder.
		GetScriptPath = function() return dir end
		GetRuntimePath = function() return dir end
		GetUserPath = function() return dir end
		GetWorkDir = function() return dir end
		Inflate = host_inflate or Inflate
	end
	local chunk = assert(raw.loadfile(abs(path)))
	return chunk()
end

-- PoB catches its own errors and shows them in a popup (launch.promptMsg) instead of raising them.
-- Returns the popup's error line, without colour codes or keyboard hints, and clears it.
local function takePromptError()
	local msg = launch and launch.promptMsg
	if not msg then
		return nil
	end
	launch.promptMsg = nil
	msg = msg:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", "")
	for line in msg:gmatch("[^\n]+") do
		line = line:match("^%s*(.-)%s*$")
		if line ~= "" and line ~= "Error:" then
			return line
		end
	end
	return msg
end

local function raisePromptError()
	local msg = takePromptError()
	if msg then
		error(msg, 0)
	end
end

dofile("HeadlessWrapper.lua")
if build == nil then
	error("PoB didn't start: " .. (takePromptError() or lastLine), 0)
end
-- Dev mode (PoB's update check off) would also save the open build on every switch.
main.disableDevAutoSave = true

-- Marks an error that leaves PoB usable, so the exe keeps it loaded.
local KEEP = "[keep] "

local json = require("dkjson")
local ARRAY = { __jsontype = "array" }

-- Lists built from pairs() are sorted, so every Lua (the exe's LuaJIT, the browser's Lua 5.2)
-- gives the same answer in the same order.
local function byNode(a, b)
	return a.node < b.node
end

-- An item as PoB writes it as text. PoB writes an item's base-type lines ("{variant:2}Iron
-- Staff", one per base it can have) in pairs() order (Classes/Item.lua BuildRaw), so each run
-- of them is sorted.
local function itemText(item)
	local text = item:BuildRaw()
	local bases = item.baseLines
	if not bases or next(bases) == nil then
		return text
	end
	local lines = {}
	for line in (text .. "\n"):gmatch("(.-)\n") do
		lines[#lines + 1] = line
	end
	local function isBase(line)
		local name = line
		while name:match("^{[^}]*}") do
			name = name:gsub("^{[^}]*}", "", 1)
		end
		return name ~= line and bases[name] ~= nil
	end
	local i = 1
	while i <= #lines do
		if isBase(lines[i]) then
			local j = i
			while j < #lines and isBase(lines[j + 1]) do
				j = j + 1
			end
			if j > i then
				local run = {}
				for k = i, j do
					run[#run + 1] = lines[k]
				end
				table.sort(run)
				for k = i, j do
					lines[k] = run[k - i + 1]
				end
			end
			i = j + 1
		else
			i = i + 1
		end
	end
	return table.concat(lines, "\n")
end
local SKIP = "^%^7%^7" -- PoB's own entries in the loadout list ("Loadouts:", "New Loadout", ...)

-- Only the latest tree ships with the exe; specs on an older tree load on the latest one.
local function hasTree(version)
	local file = raw.open(abs("TreeData/" .. version .. "/tree.lua"), "r")
	if file then
		file:close()
		return true
	end
	return false
end

local function treeName(version)
	return treeVersions[version] and treeVersions[version].display or version
end

-- Returns the XML with every spec on a bundled tree, and a note per tree that was swapped.
local function onBundledTrees(xml)
	local swapped = {}
	local function swap(version)
		if version == latestTreeVersion or hasTree(version) then
			return nil
		end
		swapped[version] = true
		return latestTreeVersion
	end
	-- A spec without treeVersion is on PoB's oldest multi-tree version.
	xml = xml:gsub("<Spec(%s[^>]*)>", function(attrs)
		if attrs:find('treeVersion="') then
			return nil
		end
		local version = swap(defaultTreeVersion) or defaultTreeVersion
		return '<Spec treeVersion="' .. version .. '"' .. attrs .. ">"
	end)
	xml = xml:gsub('treeVersion="([%w_]+)"', function(version)
		local to = swap(version)
		return to and ('treeVersion="' .. to .. '"') or nil
	end)
	local notes = {}
	for version in pairs(swapped) do
		notes[#notes + 1] = "^xFFB000Tree " .. treeName(version) .. " calculated on " .. treeName(latestTreeVersion)
	end
	table.sort(notes)
	return xml, notes
end

local function loadoutControl()
	return build.controls.buildLoadouts
end

local function loadouts()
	local names = setmetatable({}, ARRAY)
	for _, value in ipairs(loadoutControl().list) do
		if not value:match(SKIP) and value ~= "No Loadouts" then
			names[#names + 1] = value
		end
	end
	return names
end

local function currentLoadout()
	local control = loadoutControl()
	local value = control.list[control.selIndex]
	if value == nil or value:match(SKIP) or value == "No Loadouts" then
		return nil
	end
	return value
end

-- Same as picking the loadout in PoB's dropdown. Errors leave PoB usable, so they keep it loaded.
local function selectLoadout(name)
	local control = loadoutControl()
	for index, value in ipairs(control.list) do
		if value == name then
			local ok, err = pcall(control.selFunc, index, value)
			if not ok then
				error(KEEP .. "Loadout " .. name .. " didn't load: " .. tostring(err), 0)
			end
			runCallback("OnFrame")
			local msg = takePromptError()
			if msg then
				error(KEEP .. msg, 0)
			end
			if currentLoadout() ~= name then
				error(KEEP .. "Loadout " .. name .. " didn't load. Check its sets in PoB.", 0)
			end
			return
		end
	end
	error(KEEP .. "No loadout " .. name .. ". Re-import the build.", 0)
end

-- PoB's sidebar: { label, value } rows, single-text rows (headers, notes) and gaps.
local function rows()
	local out = setmetatable({}, ARRAY)
	for _, line in ipairs(build.controls.statBox.list) do
		if line[1] == nil then
			out[#out + 1] = { gap = true }
		elseif line[2] == nil then
			out[#out + 1] = { text = line[1] }
		else
			out[#out + 1] = { label = line[1], value = line[2] }
		end
	end
	return out
end

local loadedXml
local treeNotes = {}

local function warnings()
	local out = setmetatable({}, ARRAY)
	for _, line in ipairs(treeNotes) do
		out[#out + 1] = line
	end
	for _, line in ipairs(build.controls.warnings.lines or {}) do
		out[#out + 1] = line
	end
	return out
end

-- Main skill -----------------------------------------------------------------------------
-- PoB keeps the main skill as one group number for every loadout, so reordered groups
-- change the skill. The guide remembers the skill gem instead and sends it as a pick.
-- Every change made for a pick is undone before the next request, so a loadout without
-- the picked gem shows exactly PoB's own main skill.

local undo = {}

local function setUndoable(tbl, key, value)
	if tbl[key] == value then
		return
	end
	undo[#undo + 1] = { tbl, key, tbl[key] }
	tbl[key] = value
	build.buildFlag = true
end

-- Records a value for undoPicks without changing it: for values PoB's calculation writes
-- itself (CalcActiveSkill clamps skillMinionSkill to the minion's skill count), which
-- setUndoable never sees.
local function remember(tbl, key)
	undo[#undo + 1] = { tbl, key, tbl[key] }
end

local function undoPicks()
	for i = #undo, 1, -1 do
		local entry = undo[i]
		if entry[1][entry[2]] ~= entry[3] then
			entry[1][entry[2]] = entry[3]
			build.buildFlag = true
		end
	end
	undo = {}
end

local function recalc()
	runCallback("OnFrame")
	local msg = takePromptError()
	if msg then
		error(KEEP .. msg, 0)
	end
end

local function mainActive()
	local group = build.skillsTab.socketGroupList[build.mainSocketGroup]
	local list = group and group.displaySkillList
	return group, list and list[group.mainActiveSkill or 1]
end

local function grantedId(active)
	return active and active.activeEffect and active.activeEffect.grantedEffect
		and active.activeEffect.grantedEffect.id
end

-- Active skill ids of a group, in PoB's order. PoB only builds displaySkillList for the
-- main group and enabled groups; for the others, read the group's active gems.
local function groupSkillIds(group)
	local ids = {}
	for _, active in ipairs(group.displaySkillList or {}) do
		ids[#ids + 1] = grantedId(active) or ""
	end
	if #ids == 0 then
		for _, gem in ipairs(group.gemList or {}) do
			local effect = gem.gemData and gem.gemData.grantedEffect or gem.grantedEffect
			if effect and not effect.support and gem.enabled then
				ids[#ids + 1] = effect.id
			end
		end
	end
	return ids
end

-- Applies a pick ({ id, label, group, skill, part, minion, minionSkill }); false when this
-- loadout has no group with that skill gem.
local function applyPick(pick)
	-- Search PoB's own state for this loadout, not lists left from the previous request.
	if build.buildFlag then
		recalc()
	end

	local best
	for groupIndex, group in ipairs(build.skillsTab.socketGroupList) do
		for skillIndex, id in ipairs(groupSkillIds(group)) do
			if id == pick.id then
				-- Enabled groups first, then the label you picked, then the same positions.
				local score = (group.enabled and 8 or 0)
					+ (group.displayLabel == pick.label and 4 or 0)
					+ (groupIndex == pick.group and 2 or 0)
					+ (skillIndex == pick.skill and 1 or 0)
				if best == nil or score > best.score then
					best = { group = groupIndex, skill = skillIndex, score = score }
				end
			end
		end
	end
	if best == nil then
		return false
	end

	local group = build.skillsTab.socketGroupList[best.group]
	setUndoable(build, "mainSocketGroup", best.group)
	setUndoable(group, "mainActiveSkill", best.skill)
	if build.buildFlag then
		recalc()
	end
	-- A group that wasn't calculated before may list its skills differently from its gems.
	local _, active = mainActive()
	if grantedId(active) ~= pick.id then
		for skillIndex, skill in ipairs(group.displaySkillList or {}) do
			if grantedId(skill) == pick.id then
				setUndoable(group, "mainActiveSkill", skillIndex)
				recalc()
				break
			end
		end
		_, active = mainActive()
	end
	if not active or grantedId(active) ~= pick.id then
		return true
	end

	local effect = active.activeEffect
	local source = effect.srcInstance
	-- A different part or minion makes the next calculation rewrite these (a minion with
	-- fewer skills clamps skillMinionSkill), so put back the saved ones afterwards.
	for _, key in ipairs({ "skillPart", "skillMinion", "skillMinionItemSet", "skillMinionSkill" }) do
		remember(source, key)
	end
	if pick.part and effect.grantedEffect.parts then
		for index, part in ipairs(effect.grantedEffect.parts) do
			if part.name == pick.part then
				setUndoable(source, "skillPart", index)
			end
		end
	end
	if pick.minion then
		if effect.grantedEffect.minionHasItemSet then
			for _, itemSetId in ipairs(build.itemsTab.itemSetOrderList) do
				if (build.itemsTab.itemSets[itemSetId].title or "Default Item Set") == pick.minion then
					setUndoable(source, "skillMinionItemSet", itemSetId)
				end
			end
		else
			for _, minionId in ipairs(active.minionList or {}) do
				local minion = build.data.minions[minionId]
				if minion and minion.name == pick.minion then
					setUndoable(source, "skillMinion", minionId)
				end
			end
		end
	end
	if build.buildFlag then
		recalc()
	end

	-- A minion's skills exist only after a calculation with that minion.
	if pick.minionSkill then
		local _, current = mainActive()
		if current and current.minion then
			for index, skill in ipairs(current.minion.activeSkillList) do
				if skill.activeEffect.grantedEffect.name == pick.minionSkill then
					setUndoable(current.activeEffect.srcInstance, "skillMinionSkill", index)
					break
				end
			end
		end
	end
	return true
end

local function labels(list)
	local out = setmetatable({}, ARRAY)
	for _, entry in ipairs(list) do
		out[#out + 1] = type(entry) == "table" and (entry.label or "") or tostring(entry)
	end
	return out
end

-- PoB's main skill controls, as the guide shows them.
local function skillState(picked)
	local controls = build.controls
	local group, active = mainActive()
	local groupSkills = setmetatable({}, ARRAY)
	local groupMain = setmetatable({}, ARRAY)
	for index, socketGroup in ipairs(build.skillsTab.socketGroupList) do
		groupSkills[index] = setmetatable(groupSkillIds(socketGroup), ARRAY)
		groupMain[index] = socketGroup.mainActiveSkill or 1
	end
	local function shown(control)
		return control.shown == true
	end
	return {
		picked = picked,
		id = grantedId(active),
		label = group and group.displayLabel,
		groups = labels(controls.mainSocketGroup.list),
		groupSkills = groupSkills,
		-- Each group's own main skill, the default when you pick that group.
		groupMain = groupMain,
		group = controls.mainSocketGroup.selIndex,
		skills = shown(controls.mainSkill) and labels(controls.mainSkill.list) or setmetatable({}, ARRAY),
		skill = shown(controls.mainSkill) and controls.mainSkill.selIndex or nil,
		parts = shown(controls.mainSkillPart) and labels(controls.mainSkillPart.list) or setmetatable({}, ARRAY),
		part = shown(controls.mainSkillPart) and controls.mainSkillPart.selIndex or nil,
		minions = shown(controls.mainSkillMinion) and labels(controls.mainSkillMinion.list) or setmetatable({}, ARRAY),
		minion = shown(controls.mainSkillMinion) and controls.mainSkillMinion.selIndex or nil,
		minionSkills = shown(controls.mainSkillMinionSkill) and labels(controls.mainSkillMinionSkill.list) or setmetatable({}, ARRAY),
		minionSkill = shown(controls.mainSkillMinionSkill) and controls.mainSkillMinionSkill.selIndex or nil,
	}
end

-- Sets and config ----------------------------------------------------------------------

-- Titles of the sets PoB uses for the shown loadout, so the guide's tree and gem
-- sections can follow the same loadout.
local function setTitles()
	local tree = build.treeTab.specList[build.treeTab.activeSpec]
	local skills = build.skillsTab.skillSets[build.skillsTab.activeSkillSetId]
	local items = build.itemsTab.itemSets[build.itemsTab.activeItemSetId]
	local config = build.configTab.configSets[build.configTab.activeConfigSetId]
	return {
		tree = tree and tree.title or "Default",
		-- nil for an untitled skill set: the guide groups its gems by label instead.
		skills = skills and skills.title or nil,
		items = items and items.title or "Default",
		config = config and config.title or "Default",
	}
end

local configOptions

-- The config options this loadout sets away from PoB's defaults, with PoB's labels,
-- under their section names: { section } and { label, value } rows.
local function configRows(configSet)
	configOptions = configOptions or LoadModule("Modules/ConfigOptions")
	local tab = build.configTab
	-- PoB's GetDefaultState, for any config set: its placeholder first, then the default.
	local function defaultState(var, valueType)
		local placeholder = configSet.placeholder and configSet.placeholder[var]
		if placeholder ~= nil then
			return placeholder
		end
		if tab.defaultState[var] ~= nil then
			return tab.defaultState[var]
		end
		if valueType == "number" then
			return 0
		elseif valueType == "boolean" then
			return false
		end
		return ""
	end
	local out = setmetatable({}, ARRAY)
	local section, lastSection
	for _, option in ipairs(configOptions) do
		if option.section then
			section = option.section
		elseif option.var and option.label then
			local value = configSet.input[option.var]
			local unset = value == nil or value == "" or value == defaultState(option.var, type(value))
			if not unset then
				local shown
				if option.type == "check" then
					shown = value and "Yes" or "No"
				elseif option.type == "list" then
					for _, entry in ipairs(option.list or {}) do
						if entry.val == value then
							shown = entry.label
						end
					end
				end
				if section ~= lastSection then
					out[#out + 1] = { section = section }
					lastSection = section
				end
				out[#out + 1] = {
					label = option.label,
					value = shown or tostring(value),
					check = option.type == "check" or nil,
				}
			end
		end
	end
	-- Custom Modifiers: each mod group's lines as typed, `off` where PoB doesn't apply the
	-- line (it can't read it, e.g. a "#" note, or its group is turned off). Groups get
	-- titles only when there's more than one.
	local blocks = configSet.customModsList or {}
	if #blocks == 0 and configSet.input.customMods then
		blocks = { { title = "Default", enabled = true, text = configSet.input.customMods } }
	end
	local started = false
	for _, block in ipairs(blocks) do
		local text = block.text or ""
		if text:match("%S") then
			if not started then
				out[#out + 1] = { section = "Custom Modifiers" }
				started = true
			end
			if #blocks > 1 or block.enabled == false then
				out[#out + 1] = {
					group = (block.title or "Group") .. (block.enabled == false and " (off)" or ""),
				}
			end
			for line in text:gmatch("[^\r\n]+") do
				if line:match("%S") then
					-- As PoB's ConfigTab:BuildModList reads it.
					local mods, extra = modLib.parseMod(StripEscapes(line):match("^%s*(.-)%s*$"))
					local applied = block.enabled ~= false and mods ~= nil and not extra
					out[#out + 1] = { mod = line, off = not applied or nil }
				end
			end
		end
	end
	return out
end

-- Every tree, skill set, item set and config set (with its changed options), and which of
-- each the shown loadout uses, for the guide's per-panel set pickers.
local function setLists()
	local function titles(order, sets)
		local out = setmetatable({}, ARRAY)
		for _, id in ipairs(order) do
			out[#out + 1] = sets[id].title or "Default"
		end
		return out
	end
	local function position(order, activeId)
		for index, id in ipairs(order) do
			if id == activeId then
				return index
			end
		end
		return 1
	end
	local trees = setmetatable({}, ARRAY)
	for index, spec in ipairs(build.treeTab.specList) do
		trees[index] = spec.title or "Default"
	end
	local configs = setmetatable({}, ARRAY)
	for _, id in ipairs(build.configTab.configSetOrderList) do
		local configSet = build.configTab.configSets[id]
		configs[#configs + 1] = { title = configSet.title or "Default", rows = configRows(configSet) }
	end
	local skills = build.skillsTab
	local items = build.itemsTab
	local config = build.configTab
	return {
		trees = trees,
		skills = titles(skills.skillSetOrderList, skills.skillSets),
		items = titles(items.itemSetOrderList, items.itemSets),
		configs = configs,
		active = {
			tree = build.treeTab.activeSpec,
			skills = position(skills.skillSetOrderList, skills.activeSkillSetId),
			items = position(items.itemSetOrderList, items.activeItemSetId),
			config = position(config.configSetOrderList, config.activeConfigSetId),
		},
	}
end

-- Which tree and skill, item and config set (their places, from 1, as setLists' `active`)
-- each loadout uses, found as PoB's Loadouts dropdown finds them, so the guide's panels can
-- show a loadout's sets before PoB has calculated it. In loadouts()' order; false where
-- PoB couldn't tell.
local function loadoutSets()
	local function place(order, id)
		for index, value in ipairs(order) do
			if value == id then
				return index
			end
		end
		return nil
	end
	-- PoB's findSetId (item, skill and config sets): the first set titled `value`, else the
	-- set linked by its {tag}.
	local function setId(order, sets, value, links)
		for _, id in ipairs(order) do
			if value == (sets[id].title or "Default") then
				return id
			end
			local link = value:match("%{(%w+)%}")
			if link then
				return links[link] and links[link].setId
			end
		end
		return nil
	end
	-- PoB's findNamedSetId (trees): the tree listed as `value`, else the one its {tag} links.
	local function specId(list, value, links)
		for id, spec in ipairs(list) do
			if value == spec then
				return id
			end
			local link = value:match("%{(%w+)%}")
			if link then
				return links[link] and links[link].setId
			end
		end
		return nil
	end
	local skills = build.skillsTab
	local items = build.itemsTab
	local config = build.configTab
	local specs = build.treeTab:GetSpecList()
	local out = setmetatable({}, ARRAY)
	for _, name in ipairs(loadouts()) do
		local ok, entry = pcall(function()
			local tree = specId(specs, name, build.treeListSpecialLinks or {})
			local skillId = #skills.skillSetOrderList == 1 and 1
				or setId(skills.skillSetOrderList, skills.skillSets, name, build.skillListSpecialLinks or {})
			local itemId = #items.itemSetOrderList == 1 and 1
				or setId(items.itemSetOrderList, items.itemSets, name, build.itemListSpecialLinks or {})
			local configId = #config.configSetOrderList == 1 and 1
				or setId(config.configSetOrderList, config.configSets, name, build.configListSpecialLinks or {})
			local skillPlace = skillId and place(skills.skillSetOrderList, skillId)
			local itemPlace = itemId and place(items.itemSetOrderList, itemId)
			local configPlace = configId and place(config.configSetOrderList, configId)
			if not (tree and skillPlace and itemPlace and configPlace) then
				return false
			end
			return {
				tree = tree,
				skills = skillPlace,
				items = itemPlace,
				config = configPlace,
				-- As setTitles: an untitled skill set's gems are grouped by label instead.
				skillsUntitled = skills.skillSets[skillId].title == nil or nil,
			}
		end)
		out[#out + 1] = ok and entry or false
	end
	return out
end

-- The build's title and headline numbers, for the guide's header card.
local function headline()
	local output = build.calcsTab.mainOutput or {}
	local minion = build.calcsTab.mainEnv and build.calcsTab.mainEnv.minion
	local minionOutput = minion and minion.output or {}
	-- Only real numbers: PoB uses math.huge for "can't be killed" (eHP), and JSON has no infinity.
	local function finite(value)
		return type(value) == "number" and value == value and value ~= math.huge
			and value ~= -math.huge and value or nil
	end
	local function positive(value)
		value = finite(value)
		return value and value > 0 and value or nil
	end
	local _, active = mainActive()
	local spec = build.spec
	return {
		skill = active and active.activeEffect and active.activeEffect.grantedEffect.name,
		class = spec and spec.curClassName,
		ascendancy = spec and spec.curAscendClassId ~= 0 and spec.curAscendClassName or nil,
		level = build.characterLevel,
		life = finite(output.Life),
		es = finite(output.EnergyShield),
		mana = finite(output.Mana),
		ehp = finite(output.TotalEHP),
		-- The player's damage, else the minion's (for minion builds).
		dps = positive(output.FullDPS) or positive(output.CombinedDPS)
			or positive(minionOutput.FullDPS) or positive(minionOutput.CombinedDPS) or 0,
		fire = finite(output.FireResist),
		cold = finite(output.ColdResist),
		lightning = finite(output.LightningResist),
		chaos = finite(output.ChaosResist),
	}
end

-- Gear ---------------------------------------------------------------------------------

-- One item as the guide shows it: name, base, rarity and the mod lines PoB applies.
local function itemData(item)
	local function lines(modLines)
		local out = setmetatable({}, ARRAY)
		for _, modLine in ipairs(modLines or {}) do
			-- PoB's own formatting: ranges rolled ("+(60-80)" → "+72"), catalysts applied, and
			-- 0-value lines left out (nil). Its colour codes are dropped; the guide colours lines.
			local text = not modLine.disabled and modLine.line and modLine.line ~= ""
				and item:CheckModLineVariant(modLine) and itemLib.formatModLine(modLine)
			if text then
				text = text:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", "")
				out[#out + 1] = {
					text = text,
					crafted = modLine.crafted or nil,
					fractured = modLine.fractured or nil,
				}
			end
		end
		return out
	end
	-- "R-G-B B": a dash links two sockets, a space separates groups.
	local sockets = {}
	local lastGroup
	for _, socket in ipairs(item.sockets or {}) do
		if lastGroup ~= nil then
			sockets[#sockets + 1] = socket.group == lastGroup and "-" or " "
		end
		sockets[#sockets + 1] = socket.color
		lastGroup = socket.group
	end
	return {
		name = item.title or item.name,
		base = item.baseName,
		rarity = item.rarity,
		type = item.type,
		quality = item.quality,
		level = item.itemLevel,
		sockets = #sockets > 0 and table.concat(sockets) or nil,
		corrupted = item.corrupted or nil,
		-- What PoB's item tooltip shows under "Requires" (attributes after mods).
		requires = {
			level = (item.requirements.level or 0) > 0 and item.requirements.level or nil,
			str = (item.requirements.strMod or 0) > 0 and item.requirements.strMod or nil,
			dex = (item.requirements.dexMod or 0) > 0 and item.requirements.dexMod or nil,
			int = (item.requirements.intMod or 0) > 0 and item.requirements.intMod or nil,
		},
		-- The item as PoB writes it as text, for the guide's Copy button.
		raw = itemText(item),
		enchant = lines(item.enchantModLines),
		implicit = lines(item.implicitModLines),
		explicit = lines(item.explicitModLines),
	}
end

local gearCache

-- Every item set's slots (in PoB's slot order), the items they hold, and each tree's
-- socketed jewels. Items don't change with the loadout, so it's built once per build.
local function gear()
	if gearCache then
		return gearCache
	end
	local tab = build.itemsTab
	local items = {}
	local function use(itemId)
		local item = itemId and itemId ~= 0 and tab.items[itemId]
		if not item then
			return nil
		end
		items[tostring(itemId)] = items[tostring(itemId)] or itemData(item)
		return itemId
	end
	local sets = setmetatable({}, ARRAY)
	for _, setId in ipairs(tab.itemSetOrderList) do
		local itemSet = tab.itemSets[setId]
		local slots = setmetatable({}, ARRAY)
		for _, slot in ipairs(tab.orderedSlots) do
			if not slot.nodeId then
				local entry = itemSet[slot.slotName]
				local itemId = entry and use(entry.selItemId)
				if itemId then
					slots[#slots + 1] = { slot = slot.slotName, item = itemId }
				end
			end
		end
		sets[#sets + 1] = { title = itemSet.title or "Default", slots = slots }
	end
	local treeJewels = setmetatable({}, ARRAY)
	for index, spec in ipairs(build.treeTab.specList) do
		local jewels = setmetatable({}, ARRAY)
		for nodeId, itemId in pairs(spec.jewels or {}) do
			-- PoB keeps jewels in sockets the tree hasn't taken; only taken ones count.
			if spec.allocNodes and spec.allocNodes[nodeId] and use(itemId) then
				jewels[#jewels + 1] = { node = nodeId, item = itemId }
			end
		end
		table.sort(jewels, byNode)
		treeJewels[index] = jewels
	end
	gearCache = { sets = sets, items = items, treeJewels = treeJewels }
	return gearCache
end

-- Tree extras ----------------------------------------------------------------------------
-- What the guide's tree can't work out from the tree data alone, per tree (PoB's order):
-- the socketed jewels with where they sit and the rings of their radius, the passives
-- timeless jewels conquer (as PoB replaces them), and the cluster jewels' passives, which
-- PoB generates with their positions. Built once per build, like the gear.

local treeExtrasCache

-- Who conquers what, for the tooltip ("Elegant Hubris").
local CONQUEROR_JEWELS = {
	vaal = "Glorious Vanity", karui = "Lethal Pride", maraketh = "Brutal Restraint",
	templar = "Militant Faith", eternal = "Elegant Hubris", kalguur = "Heroic Tragedy",
}

local function plain(text)
	return (tostring(text):gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""))
end

local function nodeStats(node)
	local out = setmetatable({}, ARRAY)
	for _, line in ipairs(node.sd or {}) do
		local text = plain(line)
		if text:match("%S") then
			out[#out + 1] = text
		end
	end
	return out
end

local function tenth(value)
	return math.floor(value * 10 + 0.5) / 10
end

local function treeExtras()
	if treeExtrasCache then
		return treeExtrasCache
	end
	local items = build.itemsTab.items
	local out = setmetatable({}, ARRAY)
	for index, spec in ipairs(build.treeTab.specList) do
		-- PoB applied the jewels to every tree when it loaded the build (each spec's PostLoad).
		local jewels = setmetatable({}, ARRAY)
		for nodeId, itemId in pairs(spec.jewels or {}) do
			local item = items[itemId]
			local socket = spec.nodes[nodeId]
			if item and socket and socket.x and spec.allocNodes[nodeId] then
				local rings = setmetatable({}, ARRAY)
				-- Abyss timeless jewels conquer along a path, not in a radius (PoB draws none).
				local conqueror = item.jewelData and item.jewelData.conqueredBy
					and item.jewelData.conqueredBy.conqueror
				local abyss = conqueror and tostring(conqueror.type):find("^abyss") ~= nil
				local radius = not abyss and item.jewelRadiusIndex and data.jewelRadius[item.jewelRadiusIndex]
				if radius then
					local function ring(x, y)
						rings[#rings + 1] = {
							x = tenth(x), y = tenth(y), outer = radius.outer,
							inner = radius.inner > 0 and radius.inner or nil,
						}
					end
					local escape = item.jewelData and item.jewelData.impossibleEscapeKeystones
					if escape and next(escape) then
						-- Impossible Escape: the radius is around the keystone it names.
						local keyNames = {}
						for keyName in pairs(escape) do
							keyNames[#keyNames + 1] = keyName
						end
						table.sort(keyNames)
						for _, keyName in ipairs(keyNames) do
							local key = spec.tree.keystoneMap[keyName]
							if key and key.x then
								ring(key.x, key.y)
							end
						end
					else
						ring(socket.x, socket.y)
					end
				end
				jewels[#jewels + 1] = {
					node = nodeId, item = itemId, x = tenth(socket.x), y = tenth(socket.y), rings = rings,
				}
			end
		end
		table.sort(jewels, byNode)

		-- The jewel each conquest comes from, by its conqueror (PoB shares that table, Abyss
		-- jewels' per-node conquests too).
		local conquestJewel = {}
		for _, itemId in pairs(spec.jewels or {}) do
			local item = items[itemId]
			local by = item and item.jewelData and item.jewelData.conqueredBy
			if by and by.conqueror then
				conquestJewel[by.conqueror] = item.title or item.name
			end
		end
		local conquered = {}
		for id, node in pairs(spec.nodes) do
			if node.conqueredBy and node.type ~= "Socket" and node.dn then
				local conqueror = node.conqueredBy.conqueror
				conquered[tostring(id)] = {
					name = plain(node.dn),
					stats = nodeStats(node),
					by = conqueror and (conquestJewel[conqueror] or CONQUEROR_JEWELS[conqueror.type]) or nil,
				}
			end
		end

		-- Cluster jewel passives: PoB's generated nodes and links (an arc when two sit on
		-- one orbit of one group, as on the tree).
		local clusterNodes = setmetatable({}, ARRAY)
		local links = setmetatable({}, ARRAY)
		local linked = {}
		-- Only clusters the tree reaches: PoB also builds them for jewels in sockets it hasn't taken.
		local function reached(subGraph)
			local socket = subGraph.parentSocket
			return socket and spec.allocNodes[socket.id] ~= nil
		end
		for _, subGraph in pairs(spec.subGraphs or {}) do
			for _, node in ipairs(reached(subGraph) and subGraph.nodes or {}) do
				if node.id and node.x then
					clusterNodes[#clusterNodes + 1] = {
						id = node.id,
						x = tenth(node.x),
						y = tenth(node.y),
						kind = node.type,
						name = node.dn and plain(node.dn) or nil,
						stats = nodeStats(node),
						alloc = spec.allocNodes[node.id] and true or nil,
					}
					for _, other in ipairs(node.linked or {}) do
						-- Always from the lower id, so the link reads the same whichever end
						-- the walk reached first.
						local from, to = node, other
						if to.id and to.id < from.id then
							from, to = other, node
						end
						local key = to.id and (from.id .. ":" .. to.id)
						if key and not linked[key] then
							linked[key] = true
							local link = { a = from.id, b = to.id }
							if to.group == from.group and to.o == from.o and from.o and from.o > 0
								and from.angle and to.angle then
								link.r = spec.tree.orbitRadii[from.o + 1]
								-- Clockwise on screen from a to b the short way round.
								link.cw = (to.angle - from.angle) % (2 * math.pi) < math.pi or nil
							end
							links[#links + 1] = link
						end
					end
				end
			end
		end
		table.sort(clusterNodes, function(a, b)
			return a.id < b.id
		end)
		table.sort(links, function(a, b)
			if a.a ~= b.a then
				return a.a < b.a
			end
			return a.b < b.b
		end)

		out[index] = {
			-- The tree PoB used: a spec on an older tree is calculated on the latest, so its
			-- places don't fit the older tree the guide draws.
			version = spec.treeVersion,
			jewels = jewels,
			conquered = conquered,
			cluster = { nodes = clusterNodes, links = links },
		}
	end
	treeExtrasCache = out
	return out
end

-- Compare --------------------------------------------------------------------------------

-- The shown skill set's socket groups and their gems, for the guide's Compare.
local function skillGroups()
	local out = setmetatable({}, ARRAY)
	for _, group in ipairs(build.skillsTab.socketGroupList) do
		local gems = setmetatable({}, ARRAY)
		for _, gem in ipairs(group.gemList or {}) do
			local effect = gem.gemData and gem.gemData.grantedEffect or gem.grantedEffect
			local name = gem.gemData and gem.gemData.name
				or (gem.nameSpec ~= nil and gem.nameSpec ~= "" and gem.nameSpec)
				or (effect and effect.name)
			if name then
				gems[#gems + 1] = {
					name = name,
					support = effect and effect.support or nil,
					enabled = gem.enabled ~= false,
					level = gem.level,
					quality = gem.quality,
				}
			end
		end
		if #gems > 0 then
			out[#out + 1] = {
				label = group.displayLabel or group.label,
				slot = group.slot,
				enabled = group.enabled ~= false,
				-- Granted by an item or a passive, not socketed.
				granted = group.source ~= nil or nil,
				gems = gems,
			}
		end
	end
	return out
end

-- The shown tree's allocated passives (masteries with the effect picked), for Compare.
local function passives()
	local out = setmetatable({}, ARRAY)
	local spec = build.spec
	for _, node in pairs(spec and spec.allocNodes or {}) do
		if node.type ~= "ClassStart" and node.type ~= "AscendClassStart" and node.dn then
			out[#out + 1] = {
				name = node.dn,
				type = node.type,
				ascendancy = node.ascendancyName,
				effect = node.type == "Mastery" and table.concat(node.sd or {}, " / ") or nil,
			}
		end
	end
	table.sort(out, function(a, b)
		if a.name ~= b.name then
			return a.name < b.name
		end
		if (a.effect or "") ~= (b.effect or "") then
			return (a.effect or "") < (b.effect or "")
		end
		if (a.type or "") ~= (b.type or "") then
			return (a.type or "") < (b.type or "")
		end
		return (a.ascendancy or "") < (b.ascendancy or "")
	end)
	return out
end

-- Build health --------------------------------------------------------------------------
-- The checks are ported from PoB Redux's sanity_check (crates/pob-engine/lua/bridge.lua,
-- https://github.com/pobredux/pob-redux), under its MIT License:
--
--   Copyright (c) 2026 Judd
--   Permission is hereby granted, free of charge, to any person obtaining a copy of this
--   software and associated documentation files (the "Software"), to deal in the Software
--   without restriction, including without limitation the rights to use, copy, modify,
--   merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
--   permit persons to whom the Software is furnished to do so, subject to the following
--   conditions: The above copyright notice and this permission notice shall be included in
--   all copies or substantial portions of the Software.
--   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
--   INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
--   PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
--   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
--   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE
--   OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
--
-- Changed here: only the PoE1 checks, run on the shown loadout; text written for Redux's
-- assistant ("Call set_level", its ladder sample) is left out; each finding names the
-- guide panel that fixes it. The rules, thresholds and order are Redux's, unchanged.
-- log-api/redux-watch.ps1 notices when Redux changes sanity_check or the helpers ported
-- with it.

-- Quest passive points by the level an act starts at (PoB's Modules/Build.lua acts table,
-- as Redux's POE1_ACTS).
local POE1_ACTS = {
	{ level = 1, questPoints = 0 }, { level = 12, questPoints = 2 }, { level = 22, questPoints = 4 },
	{ level = 32, questPoints = 6 }, { level = 40, questPoints = 7 }, { level = 44, questPoints = 9 },
	{ level = 50, questPoints = 12 }, { level = 54, questPoints = 15 }, { level = 60, questPoints = 18 },
	{ level = 64, questPoints = 20 }, { level = 67, questPoints = 23 },
}

-- Redux's questPointsForLevel (PoE1): quest points at the start and end of the act the
-- level falls in, and the extra points (kill-all bandits counts after Act 2) for each.
local function questPointsForLevel(level, extra)
	extra = extra or 0
	local act = 1
	while POE1_ACTS[act + 1] and level >= POE1_ACTS[act + 1].level do
		act = act + 1
	end
	local input = build.configTab and build.configTab.input or {}
	local bandit = input.bandit or build.bandit
	local killAll = bandit ~= "Oak" and bandit ~= "Kraityn" and bandit ~= "Alira"
	local function extraAt(a)
		return extra - ((killAll and a <= 2) and 1 or 0)
	end
	local high = math.min(act + 1, #POE1_ACTS)
	return POE1_ACTS[act].questPoints, POE1_ACTS[high].questPoints, extraAt(act), extraAt(high)
end

-- Redux's gemPressClass (PoE1): whether a skill costs a keypress.
local function pressClass(gemData, activeSkill)
	local types = activeSkill and activeSkill.skillTypes
		or (gemData and gemData.grantedEffect and gemData.grantedEffect.skillTypes)
	if not types then
		return "active"
	end
	if types[SkillType.Triggered] then
		return "trigger"
	end
	if types[SkillType.HasReservation] or types[SkillType.Stance] then
		return "persistent"
	end
	return "active"
end

-- Redux's requirementSummary: each attribute's need (the highest single source), what the
-- build has, and where the need comes from.
local function requirementSummary()
	local o = build.calcsTab.mainOutput or {}
	local out = {}
	for _, attr in ipairs({ "Str", "Dex", "Int" }) do
		local need = o["Req" .. attr] or 0
		local have = o[attr] or 0
		local src = o["Req" .. attr .. "Item"]
		local from = nil
		if type(src) == "table" then
			if src.source == "Item" and src.sourceItem then
				from = string.format("item %s (%s)", src.sourceItem.name or "?", src.sourceSlot or "")
			elseif src.source == "Gem" and src.sourceGem then
				from = string.format("gem %s %d", src.sourceGem.nameSpec or "?", src.sourceGem.level or 0)
			elseif src.source == "Support Gems" then
				from = string.format("%d %s support gems (5 each, one shared source)", math.floor((src[attr] or 0) / 5), attr)
			else
				from = tostring(src.source)
			end
		end
		out[attr:lower()] = { need = need, have = have, met = have >= need, from = from }
	end
	return out
end

-- The parts of Redux's build_summary that sanity_check reads.
local function buildSummary()
	local o = build.calcsTab.mainOutput or {}
	local spec = build.spec
	local used, ascUsed, bloodlineUsed, _, ws1, ws2 = spec:CountAllocNodes()
	used, ascUsed, ws1, ws2 = used or 0, ascUsed or 0, ws1 or 0, ws2 or 0
	local level = build.characterLevel or 1
	local questLow, questHigh, extraLow, extraHigh = questPointsForLevel(level, o.ExtraPoints)

	local calculated = {}
	local env = build.calcsTab.mainEnv
	for _, activeSkill in ipairs(env and env.player and env.player.activeSkillList or {}) do
		local src = activeSkill.activeEffect and activeSkill.activeEffect.srcInstance
		if src and not calculated[src] then
			calculated[src] = activeSkill
		end
	end
	local active, mainSupports, mainName = 0, 0, nil
	local skills = {}
	for gi, group in ipairs(build.skillsTab.socketGroupList) do
		local supports, picked = 0, {}
		for _, gem in ipairs(group.gemList or {}) do
			local gd = gem.gemData
			if gd and gd.grantedEffect and gd.grantedEffect.support then
				supports = supports + 1
			elseif gem.enabled ~= false then
				picked[#picked + 1] = gem
			end
		end
		if #picked == 0 and group.source then
			picked[1] = false
		end
		local isMain = gi == build.mainSocketGroup
		local mainIndex = math.max(1, math.min(#picked, group.mainActiveSkill or 1))
		for pi, gem in ipairs(picked) do
			local gd = gem and gem.gemData
			local name = gem and (gd and gd.name or gem.nameSpec) or nil
			local press = gem and pressClass(gd, calculated[gem]) or nil
			-- Redux's grantedGemNote: a Tier 0 gem comes with an item (a default attack).
			local granted = gd and gd.Tier == 0 and not (gd.grantedEffect and gd.grantedEffect.support)
			if group.source then
				name = (name and name ~= "") and name or group.displayLabel or "granted"
				press = "granted"
			end
			if name and name ~= "" then
				if group.enabled ~= false and press == "active" and not granted then
					active = active + 1
				end
				if isMain and pi == mainIndex then
					mainSupports, mainName = supports, name
				end
				skills[#skills + 1] = { group = gi, grantedBy = group.source ~= nil }
			end
		end
	end
	return {
		characterLevel = level,
		ascendancyName = spec.curAscendClassId ~= 0 and spec.curAscendClassName or nil,
		mainSkill = mainName,
		mainSkillGroup = build.mainSocketGroup,
		mainSkillSupports = mainSupports,
		activeSkills = active,
		skills = skills,
		passivePointsSpent = used - math.min(ws1, ws2),
		pointsAvailableMin = math.max(0, level - 1) + questLow + extraLow,
		pointsAvailableMax = math.max(0, level - 1) + questHigh + extraHigh,
		ascendancyPointsUsed = ascUsed,
		-- Lioneye: bloodline nodes, which ascUsed counts too (no lab gives them).
		bloodlinePointsUsed = bloodlineUsed or 0,
		life = o.Life or 0,
		energyShield = o.EnergyShield or 0,
		mana = o.Mana or 0,
		fireResist = o.FireResist or 0,
		coldResist = o.ColdResist or 0,
		lightningResist = o.LightningResist or 0,
		chaosResist = o.ChaosResist or 0,
		movementSpeedMod = o.MovementSpeedMod or 0,
		requirements = requirementSummary(),
	}
end

-- Redux's sanity_check (PoE1), for the shown loadout: { severity, message, fix, panel },
-- worst first. panel: the guide panel that fixes it (gear, tree, gems, config).
local function healthFindings()
	local o = build.calcsTab.mainOutput or {}
	local s = buildSummary()
	local chaosImmune = o.ChaosInoculation == true
	local manaFirst = math.min(tonumber(o.sharedMindOverMatter) or 0, 100)
	local findings = setmetatable({}, ARRAY)
	-- Redux's area for each finding (it orders findings within a severity) and the guide
	-- panel that fixes it.
	local PANEL = {
		resistances = "gear", ["passive points"] = "tree", ascendancy = "tree", supports = "gems",
		buttons = "gems", flasks = "gear", pantheon = "config", reservation = "gems",
		survivability = "gear", movement = "gear", requirements = "gear", gear = "gear", gems = "gems",
	}
	local function add(severity, area, message, fix)
		-- Redux writes messages lower case; shown as a line, they start with a capital.
		message = message:sub(1, 1):upper() .. message:sub(2)
		findings[#findings + 1] = { severity = severity, area = area, message = message, fix = fix, panel = PANEL[area] }
	end

	local uncapped, worst = {}, 75
	for _, r in ipairs({ { "fire", s.fireResist }, { "cold", s.coldResist }, { "lightning", s.lightningResist } }) do
		if r[2] < 75 then
			uncapped[#uncapped + 1] = string.format("%s %.0f%%", r[1], r[2])
			worst = math.min(worst, r[2])
		end
	end
	if #uncapped > 0 then
		add(worst < 50 and "high" or "medium", "resistances",
			string.format("below the 75%% cap: %s", table.concat(uncapped, ", ")),
			"The campaign leaves -60% after Act 10. Resistance suffixes on rings, amulet, belt, boots, gloves and helmet close it; a Purity aura or a resistance flask covers a gap.")
	end
	if s.chaosResist < 0 and not chaosImmune then
		add("low", "resistances", string.format("chaos resistance is %.0f%%", s.chaosResist),
			"Chaos damage bypasses energy shield and hits life directly.")
	end

	-- Live characters hold one point more than PoB's quest data allows.
	if s.passivePointsSpent > s.pointsAvailableMax + 1 then
		add("high", "passive points", string.format("%d passive points spent but at level %d the maximum is %d",
			s.passivePointsSpent, s.characterLevel, s.pointsAvailableMax),
			"Either the level is unset or the tree is over budget.")
	elseif s.passivePointsSpent < s.pointsAvailableMin then
		add("low", "passive points", string.format("%d of %d available passive points spent", s.passivePointsSpent, s.pointsAvailableMin),
			"Unspent points.")
	end
	-- Lioneye: each Labyrinth by a level, in place of Redux's two level-blind checks ("no
	-- ascendancy chosen" from level 20, "x of 8 points" at any level). A lab's 2 points
	-- not on the tree count as the lab not done.
	local ascended = s.ascendancyName ~= nil and s.ascendancyName ~= "None"
	local ascPoints = ascended and (s.ascendancyPointsUsed - s.bloodlinePointsUsed) or 0
	-- PoB keeps one level for the whole build: a guide saved at level 90 in manual mode
	-- would check its Act 2 loadout at 90. Where the tree's points say a much lower level,
	-- the lab and item level checks use that.
	local checkLevel = s.characterLevel
	for level = 1, 100 do
		local _, questHigh, _, extraHigh = questPointsForLevel(level, o.ExtraPoints)
		if math.max(0, level - 1) + questHigh + extraHigh >= s.passivePointsSpent then
			if level < s.characterLevel - 3 then checkLevel = level end
			break
		end
	end
	local LABS = {
		{ name = "Normal", due = 35, points = 2, severity = "medium" },
		{ name = "Cruel", due = 57, points = 4, severity = "medium" },
		{ name = "Merciless", due = 70, points = 6, severity = "medium" },
		{ name = "Eternal", due = 78, points = 8, severity = "low" },
	}
	local behind, labSeverity = {}, "low"
	for _, lab in ipairs(LABS) do
		if checkLevel >= lab.due and ascPoints < lab.points then
			behind[#behind + 1] = lab.name
			if lab.severity == "medium" then labSeverity = "medium" end
		end
	end
	if #behind > 0 then
		-- "Cruel", "Cruel and Merciless", "Cruel, Merciless and Eternal".
		local names = #behind == 1 and behind[1]
			or table.concat(behind, ", ", 1, #behind - 1) .. " and " .. behind[#behind]
		add(labSeverity, "ascendancy",
			string.format("%s %s not done at level %d (%d of 8 ascendancy points)",
				names, #behind == 1 and "Labyrinth" or "Labyrinths",
				checkLevel, ascPoints),
			"Normal by level 35, Cruel by 57, Merciless by 70, Eternal by 78. Lab done? Spend its points on the tree.")
	end

	local linkSkills, itemSkill = 0, false
	for _, k in ipairs(s.skills) do
		if k.group == s.mainSkillGroup then
			linkSkills = linkSkills + 1
			itemSkill = itemSkill or k.grantedBy
		end
	end
	-- A link that holds several skills (Bane and its curses) or an item's skill says nothing about supports.
	if s.mainSkill ~= nil and linkSkills == 1 and not itemSkill
		and s.characterLevel >= 68 and s.mainSkillSupports < (s.characterLevel >= 85 and 5 or 4) then
		add(s.mainSkillSupports < 3 and "high" or "medium", "supports",
			string.format("main skill %s has %d supports", tostring(s.mainSkill), s.mainSkillSupports),
			"Most ladder characters run their largest link with 5 supports, a 6-link.")
	end
	if s.activeSkills > 10 then
		add("low", "buttons", string.format("%d skills need a keypress", s.activeSkills),
			"Nine in ten builds press 10 skills or fewer. Extra power is usually better spent on an aura, a trigger setup or a guard skill.")
	end

	-- Flasks are a PoE1 build's cheapest defence and utility.
	local emptyFlasks = 0
	for i = 1, 5 do
		local slot = build.itemsTab.slots["Flask " .. i]
		if slot and (not slot.selItemId or slot.selItemId == 0) then
			emptyFlasks = emptyFlasks + 1
		end
	end
	if emptyFlasks > 0 then
		add(emptyFlasks >= 3 and "medium" or "low", "flasks", string.format("%d of 5 flask slots empty", emptyFlasks),
			"A life flask, a resistance or armour utility flask and a quicksilver flask cover most gaps. Flasks with 'used when' enchants need no keypress.")
	end
	local input = build.configTab and build.configTab.input or {}
	local major, minor = input.pantheonMajorGod, input.pantheonMinorGod
	if s.characterLevel >= 60 and (major == nil or major == "None") and (minor == nil or minor == "None") then
		add("low", "pantheon", "no pantheon gods chosen",
			"Pantheon powers are free defences unlocked in the campaign; set them on the Config tab so the calculation includes them.")
	end
	if o.ManaCostWarning or o.LifeCostWarning then
		local pool = o.ManaCostWarning and "mana" or "life"
		add("high", "reservation", string.format("the main skill costs more %s than is left unreserved", pool),
			"PoB counts the skill as unusable. Drop or swap an aura, move a reservation to the other pool, or add reservation efficiency.")
	end

	if s.characterLevel >= 30 and s.life < 500 and s.energyShield < 500 and not (manaFirst > 0 and s.mana >= 500) then
		add("high", "survivability", string.format("life %.0f and energy shield %.0f at level %d", s.life, s.energyShield, s.characterLevel),
			"Both pools are very low for this level.")
	end
	-- movementSpeedMod is a multiplier, so 1.0 is no bonus.
	if s.characterLevel >= 15 and s.movementSpeedMod < 1.15 then
		add("medium", "movement", string.format("movement speed is %+.0f%%", (s.movementSpeedMod - 1) * 100),
			"Most ladder characters have at least +30%, counting their flasks as active as PoB does. It shortens the campaign and is a primary avoidance layer.")
	end

	for _, attr in ipairs({ "str", "dex", "int" }) do
		local r = s.requirements[attr]
		if r and not r.met then
			add("high", "requirements", string.format("%s %d needed, %d available (from %s)", attr, r.need, r.have, r.from or "?"),
				"The requirement is the highest single source, not a sum. Meet it with attribute travel nodes, an attribute affix, or a lower gem level; or swap the binding item or gem.")
		end
	end

	-- Affixes that spend a slot on nothing the build can use.
	local deadLines = {}
	for slotName, slot in pairs(build.itemsTab.slots) do
		local item = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
		if item and not slot.nodeId then
			for _, mod in ipairs(item.explicitModLines or {}) do
				local line = (mod.line or ""):lower()
				if line:find("reduced attribute requirements", 1, true) then
					deadLines[#deadLines + 1] = string.format("%s (%s): %s", item.name or "?", slotName, (mod.line:gsub("^{.-}", "")))
				end
			end
		end
	end
	table.sort(deadLines)
	if #deadLines > 0 then
		add("low", "gear", string.format("%d affix(es) spent on reduced attribute requirements: %s", #deadLines, table.concat(deadLines, "; ")),
			"Usually a dead affix: the same suffix slot could carry resistance, life or an attribute, which meets the requirement and adds something. Keep it only when the item is otherwise the best available and nothing else would meet the requirement.")
	end

	-- Lioneye: worn rares and magic items far below your level (item level sets the mod tiers
	-- they can roll). Uniques, flasks, jewels and slots PoB hides (the weapon set not in use,
	-- grafts on other trees) are left out.
	local ITEM_LEVEL_GAP = 15
	local function worn(slotName, slot)
		if slot.nodeId or slotName:find("Flask", 1, true) or slotName:find("Abyssal", 1, true) then
			return false
		end
		if type(slot.shown) == "function" then
			local ok, shown = pcall(slot.shown)
			if ok and not shown then return false end
		end
		return true
	end
	local oldItems = {}
	for slotName, slot in pairs(build.itemsTab.slots) do
		local item = slot.selItemId and slot.selItemId ~= 0 and build.itemsTab.items[slot.selItemId]
		if item and worn(slotName, slot)
			and (item.rarity == "RARE" or item.rarity == "MAGIC")
			and item.itemLevel and item.itemLevel <= checkLevel - ITEM_LEVEL_GAP then
			oldItems[#oldItems + 1] = { slot = slotName, level = item.itemLevel }
		end
	end
	if #oldItems > 0 then
		table.sort(oldItems, function(a, b)
			if a.level ~= b.level then return a.level < b.level end
			return a.slot < b.slot
		end)
		local listed = {}
		for _, old in ipairs(oldItems) do
			listed[#listed + 1] = string.format("%s (%d)", old.slot, old.level)
		end
		add("medium", "gear", string.format("%d %s %d+ item levels below your level: %s", #oldItems,
			#oldItems == 1 and "item" or "items", ITEM_LEVEL_GAP, table.concat(listed, ", ")),
			"Item level caps the mod tiers. Rares from your current zones roll more life and resistance.")
	end

	-- Attribute shortfalls surface as per-gem errors from PoB itself.
	local gemErrors = {}
	for _, group in ipairs(build.skillsTab.socketGroupList) do
		for _, gem in ipairs(group.gemList or {}) do
			if gem.errMsg then
				gemErrors[#gemErrors + 1] = (gem.nameSpec or "gem") .. ": " .. tostring(gem.errMsg)
			end
		end
	end
	if #gemErrors > 0 then
		add("high", "gems", string.format("%d gem problem(s): %s", #gemErrors, table.concat(gemErrors, "; ")),
			"Usually an unmet attribute requirement or a missing weapon type.")
	end

	-- Redux's order: by severity, then by area name.
	local order = { high = 1, medium = 2, low = 3 }
	table.sort(findings, function(a, b)
		if order[a.severity] ~= order[b.severity] then
			return order[a.severity] < order[b.severity]
		end
		return a.area < b.area
	end)
	for _, finding in ipairs(findings) do
		finding.area = nil
	end
	return findings
end

-- Gem top levels other than 20 (Empower 3, Awakened 5, Portal 1...), by gem item id, for
-- the Trade List's Max gem level. The same for every build, so built once.
local gemMaxLevelCache
local function gemMaxLevels()
	if not gemMaxLevelCache then
		gemMaxLevelCache = {}
		for _, gem in pairs(data.gems) do
			if gem.gameId and gem.naturalMaxLevel and gem.naturalMaxLevel ~= 20 then
				gemMaxLevelCache[gem.gameId] = gem.naturalMaxLevel
			end
		end
	end
	return gemMaxLevelCache
end

-- Runs an extra (Build health, the tree extras); an error there is logged and gives `fallback`.
local function safely(fn, fallback, what)
	local ok, result = pcall(fn)
	if ok then
		return result
	end
	host_log((what or "Build health") .. " failed: " .. tostring(result))
	return fallback
end

-- Loads `xml` (unless it's the build PoB has), picks `loadout` and the main skill, and
-- calculates. Returns whether the pick was found (nil: no pick sent).
local function prepare(xml, loadout, id, label, group, skill, part, minion, minionSkill)
	if xml ~= loadedXml then
		loadedXml = nil
		undo = {}
		gearCache = nil
		treeExtrasCache = nil
		local bundled
		bundled, treeNotes = onBundledTrees(xml)
		takePromptError()
		loadBuildFromXML(bundled, "Guide")
		local msg = takePromptError()
		if msg then
			-- A build PoB can't read (a pasted or live one) leaves PoB itself fine: kept.
			error(KEEP .. "Build didn't load: " .. msg, 0)
		end
		loadedXml = xml
	else
		undoPicks()
	end
	if loadout ~= nil and loadout ~= currentLoadout() then
		selectLoadout(loadout)
	end
	local picked
	if id ~= nil then
		picked = applyPick({
			id = id, label = label, group = group, skill = skill, part = part, minion = minion, minionSkill = minionSkill,
		})
	end
	if build.buildFlag then
		recalc()
	end
	return picked
end

-- The stats answer for the build PoB has now (see host_stats).
local function statsAnswer(picked)
	return {
		loadouts = loadouts(),
		loadoutSets = safely(loadoutSets, setmetatable({}, ARRAY), "Loadout sets"),
		loadout = currentLoadout(),
		skill = skillState(picked),
		sets = setTitles(),
		lists = setLists(),
		headline = headline(),
		gear = gear(),
		treeExtras = safely(treeExtras, setmetatable({}, ARRAY), "Tree extras"),
		config = configRows(build.configTab.configSets[build.configTab.activeConfigSetId]),
		skills = skillGroups(),
		passives = passives(),
		gemMaxLevels = gemMaxLevels(),
		health = safely(healthFindings, setmetatable({}, ARRAY)),
		rows = rows(),
		warnings = warnings(),
	}
end

-- Called by the exe: stats for `loadout` as JSON. nil: the loadout the build was saved on
-- when the build is new to PoB, else the loadout picked last. `id` and the rest are the
-- guide's remembered main skill (all nil: PoB's own).
function host_stats(xml, loadout, id, label, group, skill, part, minion, minionSkill)
	local picked = prepare(xml, loadout, id, label, group, skill, part, minion, minionSkill)
	return json.encode(statsAnswer(picked))
end

-- Character import -----------------------------------------------------------------------

-- Called by the exe: a character read from pathofexile.com's character pages
-- (ggg-character.rs), made into a build the way PoB's own account-name import does it
-- (Classes/ImportTab.lua DownloadItems and DownloadPassiveTree, headless as
-- HeadlessWrapper's loadBuildFromJSON). `entry` is the character's get-characters entry,
-- `items` get-items' answer and `passives` get-passive-skills' answer, all JSON. `oldXml`
-- (or nil) is the build imported last time: importing over it keeps its main skill, skill
-- parts and Config, as PoB keeps them when you import again. Returns the build's XML.
function host_import(entry, items, passives, oldXml)
	local character = json.decode(entry)
	local itemData = json.decode(items)
	local passiveData = json.decode(passives)
	if type(character) ~= "table" or type(itemData) ~= "table" or type(passiveData) ~= "table" then
		error(KEEP .. "Character data unreadable. Retry", 0)
	end
	-- Whatever build PoB has is replaced: the stats answer loads its build again.
	loadedXml = nil
	undo = {}
	gearCache = nil
	treeExtrasCache = nil
	local started = false
	if oldXml then
		takePromptError()
		local bundled = onBundledTrees(oldXml)
		loadBuildFromXML(bundled, "Character")
		started = takePromptError() == nil
	end
	if not started then
		newBuild()
		takePromptError()
	end
	local base = {
		name = character.name,
		class = character.class,
		-- Only the latest tree ships; PoB would put a Ruthless character on its Ruthless tree.
		league = tostring(character.league or ""):gsub("Ruthless", ""),
		level = character.level,
	}
	-- An item or node PoB can't take fails this character only: PoB stays loaded (the next
	-- stats answer loads its build again).
	local ok, err = pcall(function()
		local forItems = copyTable(base)
		forItems.equipment = itemData.items or {}
		forItems.guardian = itemData.guardian
		build.importTab:ImportItemsAndSkills(forItems, true, true, false)
		-- Account-name answers carry no quest choices: keep the build's (as PoB does).
		passiveData.bandit_choice = passiveData.bandit_choice or build.configTab.input.bandit
		passiveData.pantheon_major = passiveData.pantheon_major or build.configTab.input.pantheonMajorGod
		passiveData.pantheon_minor = passiveData.pantheon_minor or build.configTab.input.pantheonMinorGod
		local forTree = copyTable(base)
		forTree.passives = passiveData
		forTree.jewels = passiveData.items
		build.importTab:ImportPassiveTreeAndJewels(forTree, true)
		runCallback("OnFrame")
	end)
	local msg = takePromptError() or (not ok and tostring(err)) or nil
	if msg then
		host_log("Character import failed: " .. msg)
		error(KEEP .. "Character didn't import. Retry, or check it in PoB", 0)
	end
	local xml = build:SaveDB("code")
	if type(xml) ~= "string" or xml == "" then
		error(KEEP .. "Character didn't import. Retry", 0)
	end
	return xml
end

-- Compare ----------------------------------------------------------------------------------
-- Compare asks for every number PoB has, not just the sidebar's: its summary picks the stats
-- that matter for the two builds, and each gap (one piece of Build 2 tried on Build 1) is a
-- whole build of its own. For the two builds themselves (`full`) it also gets PoB's source
-- tables, which its "why" breakdowns are made of, and the normal stats answer.

local function compareSource(source)
	if type(source) ~= "string" then
		return tostring(source)
	end
	local id = source:match("^Tree:(%d+)")
	if id then
		local node = build.spec.nodes[tonumber(id)]
		return "Tree: " .. (node and (node.dn or node.name) or id)
	end
	-- A gem by its name as PoB shows it ("Summon Holy Relic of Conviction"), not its id.
	local skillId = source:match("^Skill:(.+)$")
	local granted = skillId and _G.data and _G.data.skills and _G.data.skills[skillId]
	if granted and type(granted.name) == "string" and granted.name ~= "" then
		return "Skill:" .. granted.name
	end
	return source
end

-- A mod list's BASE/INC/MORE values for these mod names, each with where it comes from.
-- An error (a mod PoB can't tabulate) gives no rows, which the guide shows as no breakdown.
local function compareTab(modList, modType, cfg, ...)
	local out = setmetatable({}, ARRAY)
	local names = { ... }
	local ok, list = pcall(function()
		return modList:Tabulate(modType, cfg, unpack(names))
	end)
	if not ok then
		host_log("Compare: Tabulate failed: " .. tostring(list))
		return out
	end
	for _, row in ipairs(list) do
		local value = row.value
		if type(value) ~= "number" then
			value = tostring(value)
		end
		out[#out + 1] = {
			value = value,
			name = row.mod and row.mod.name,
			source = compareSource(row.mod and row.mod.source),
		}
	end
	return out
end

-- Every top-level number in an output table (no NaN or infinity: JSON has none).
local function compareNumbers(output)
	local out = {}
	for k, v in pairs(output or {}) do
		if type(k) == "string" and type(v) == "number" and v == v and v ~= math.huge and v ~= -math.huge then
			out[k] = v
		end
	end
	return out
end

-- PoB's per-slot breakdown of a defence (each item's base after its own mods, plus Global).
local function compareSlots(breakdown, stat)
	local slots = setmetatable({}, ARRAY)
	for _, s in ipairs(breakdown and breakdown[stat] and breakdown[stat].slots or {}) do
		slots[#slots + 1] = {
			source = s.source,
			base = s.base,
			total = s.total,
			item = s.item and s.item.name or nil,
		}
	end
	return slots
end

local DAMAGE_ORDER = { "Physical", "Lightning", "Cold", "Fire", "Chaos" }
local ELEMENTAL = { Lightning = true, Cold = true, Fire = true }

-- PoB's mod names for damage of these types together (its damageStatsForTypes).
local function damageNames(...)
	local list, elemental = { "Damage" }, false
	for _, damageType in ipairs({ ... }) do
		list[#list + 1] = damageType .. "Damage"
		elemental = elemental or ELEMENTAL[damageType] or false
	end
	if elemental then
		list[#list + 1] = "ElementalDamage"
	end
	return list
end

-- Increased and more over several shares of base damage, each with its own mod names (as
-- PoB applies them per damage type), weighted by base so they multiply to the total.
local function weightedMods(mods, cfg, shares)
	local base, afterInc, afterMore = 0, 0, 0
	for _, share in ipairs(shares) do
		local inc = 1 + mods:Sum("INC", cfg, unpack(share.names)) / 100
		local more = mods:More(cfg, unpack(share.names))
		base = base + share.base
		afterInc = afterInc + share.base * inc
		afterMore = afterMore + share.base * inc * more
	end
	if base <= 0 or afterInc <= 0 then
		return 1, 1
	end
	return afterInc / base, afterMore / afterInc
end

-- Every mod name the shares use, for their source tables.
local function namesOf(shares)
	local list, seen = {}, {}
	for _, share in ipairs(shares) do
		for _, name in ipairs(share.names) do
			if not seen[name] then
				seen[name] = true
				list[#list + 1] = name
			end
		end
	end
	return list
end

-- Runs `fn` with `cfg`'s crit condition off: PoB leaves the ailment configs set to crit
-- after its last pass, which would count crit-only mods for every ailment.
local function withoutCrit(cfg, fn)
	local cond = cfg and cfg.skillCond
	if not cond then
		return fn()
	end
	local was = rawget(cond, "CriticalStrike")
	cond.CriticalStrike = false
	local ok, result = pcall(fn)
	cond.CriticalStrike = was
	if not ok then
		error(result)
	end
	return result
end

-- The main skill's DPS factors taken apart as PoB multiplies them, per build: the hit
-- (base × increased × more × crit × enemy), the hit rate (base × increased × more, or a
-- triggered skill's cooldown cap and trigger rate) and each damaging ailment (base ×
-- increased × more × DoT multi × enemy, and for poison its chance, duration and hits).
-- The guide puts what is left (conversion, double damage, crits on ailments and the like)
-- in "Other", so a factor's parts always multiply to PoB's own number. Increased and more
-- are per damage type, weighted by base; `mixed` says a part's source table (every mod of
-- those types together) won't add up to it. Also adds the parts' source tables to `tabs`.
local function compareParts(actor, skill, flags, cfg, names, minionMain, tabs)
	local out = actor.output or {}
	local h = out.MainHand or out
	local mods = skill.skillModList
	local parts = {}

	-- Hit damage. Base per type is the skill's or weapon's, then added damage.
	local base, baseOf, nonCrit, beforeResist = 0, {}, 0, 0
	-- Each type's base in shares: what stays that type takes its own mods, and what converts
	-- (or is gained as another type) takes both types' mods, as PoB applies them.
	local conversion = (cfg and cfg.conversionTable) or skill.conversionTable or {}
	local shares = {}
	for _, damageType in ipairs(DAMAGE_ORDER) do
		baseOf[damageType] = ((h[damageType .. "MinBase"] or 0) + (h[damageType .. "MaxBase"] or 0)) / 2
		base = base + baseOf[damageType]
		if baseOf[damageType] > 0 then
			local row = conversion[damageType] or {}
			local kept = row.mult or 1
			if kept > 0 then
				shares[#shares + 1] = { base = baseOf[damageType] * kept, names = damageNames(damageType) }
			end
			for _, other in ipairs(DAMAGE_ORDER) do
				local share = other ~= damageType and row[other] or 0
				if type(share) == "number" and share > 0 then
					shares[#shares + 1] = { base = baseOf[damageType] * share, names = damageNames(damageType, other) }
				end
			end
		end
		local avg = h[damageType .. "HitAverage"] or 0
		nonCrit = nonCrit + avg
		local eff = h[damageType .. "EffMult"] or 1
		beforeResist = beforeResist + (eff > 0 and avg / eff or avg)
	end
	-- Where the base comes from: added damage by source (after effectiveness), and the rest
	-- is the skill's own (a minion's from its level, an attack's from the weapon).
	local level = skill.activeEffect and skill.activeEffect.grantedEffectLevel or {}
	local effectiveness = level.damageEffectiveness or (skill.skillData and skill.skillData.damageEffectiveness) or 1
	local baseRows = setmetatable({}, ARRAY)
	local added = 0
	for _, damageType in ipairs(DAMAGE_ORDER) do
		if baseOf[damageType] > 0 then
			local a, b = "Added" .. damageType .. "Damage", "AddedDamage"
			local mult = (1 + mods:Sum("INC", cfg, a, b) / 100) * mods:More(cfg, a, b)
			for _, bound in ipairs({ "Min", "Max" }) do
				for _, row in ipairs(compareTab(mods, "BASE", cfg, damageType .. bound)) do
					if type(row.value) == "number" then
						local value = row.value * effectiveness * mult / 2
						added = added + value
						baseRows[#baseRows + 1] = { value = value, name = damageType .. bound, source = row.source }
					end
				end
			end
		end
	end
	local own
	if minionMain then
		own = "Base:Minion base" .. (actor.level and ("|Level " .. actor.level) or "")
	elseif flags.attack then
		own = "Base:Weapon base"
	else
		local gem = skill.activeEffect and skill.activeEffect.level
		own = "Base:Skill base" .. (gem and ("|Level " .. gem) or "")
	end
	if base > 0 then
		table.insert(baseRows, 1, { value = math.max(0, base - added), name = "Base", source = own })
	end
	tabs.hitBase = baseRows
	if base > 0 and nonCrit > 0 then
		local inc, more = weightedMods(mods, cfg, shares)
		parts.hit = {
			base = base,
			inc = inc,
			more = more,
			-- The damage tables list every type's mods (and conversion's): they add up to
			-- the part only for one type, unconverted.
			mixed = not (#shares == 1 and #names == #shares[1].names),
			crit = (h.AverageHit or nonCrit) / nonCrit,
			resist = beforeResist > 0 and nonCrit / beforeResist or 1,
			critChance = h.CritChance,
			critMulti = h.CritMultiplier,
		}
	end

	-- Hit rate. A triggered skill (Holy Relic's Nova, Cast on Crit) runs at about the lower
	-- of its cooldown's cap and the rate of what triggers it; otherwise the weapon's attack
	-- rate or the skill's cast time, then speed mods. Skills with a fixed rate have none.
	local data = skill.skillData or {}
	local cap = out.TriggerRateCap or h.TriggerRateCap
	if flags.hit and cap and cap > 0 and cap < math.huge then
		parts.speed = {
			cap = cap,
			source = out.EffectiveSourceRate or h.EffectiveSourceRate,
		}
		tabs.cooldownRecovery = compareTab(mods, "INC", cfg, "CooldownRecovery")
	elseif
		flags.hit
		and not (
			data.timeOverride
			or data.fixedCastTime
			or data.triggerTime
			or data.triggerRate
			or data.triggered
			or flags.warcry
		)
	then
		local rate
		if flags.attack then
			rate = actor.weaponData1 and actor.weaponData1.AttackRate
		else
			local time = data.castTimeOverride
				or (skill.activeEffect and skill.activeEffect.grantedEffect and skill.activeEffect.grantedEffect.castTime)
			rate = time and time > 0 and 1 / time or nil
		end
		if rate and rate > 0 then
			parts.speed = {
				base = rate,
				inc = 1 + mods:Sum("INC", cfg, "Speed") / 100,
				more = mods:More(cfg, "Speed"),
			}
		end
	end

	-- Damaging ailments, from the hit's base damage of the types each one takes (each type
	-- with its own mods: physical that poisons takes physical and chaos damage mods).
	local misc = (_G.data and _G.data.misc) or {}
	local ailments = {
		{
			name = "Poison",
			cfg = skill.poisonCfg,
			types = { Physical = { "Physical", "Chaos" }, Chaos = { "Chaos" } },
			multi = { "DotMultiplier", "ChaosDotMultiplier" },
			percent = misc.PoisonPercentBase or 0.3,
		},
		{
			name = "Bleed",
			cfg = skill.bleedCfg,
			types = { Physical = { "Physical" } },
			multi = { "DotMultiplier", "PhysicalDotMultiplier" },
			percent = (data.bleedBasePercent or misc.BleedPercentBase or 70) / 100,
		},
		{
			name = "Ignite",
			cfg = skill.igniteCfg,
			types = { Fire = { "Fire" } },
			multi = { "DotMultiplier", "FireDotMultiplier" },
			percent = misc.IgnitePercentBase or 0.9,
		},
	}
	for _, ailment in ipairs(ailments) do
		local acfg = ailment.cfg
		local ailmentShares = {}
		local source = 0
		for _, damageType in ipairs(DAMAGE_ORDER) do
			local types = ailment.types[damageType]
			if types and (baseOf[damageType] or 0) > 0 then
				source = source + baseOf[damageType]
				ailmentShares[#ailmentShares + 1] = { base = baseOf[damageType], names = damageNames(unpack(types)) }
			end
		end
		if acfg and source > 0 then
			local key = ailment.name
			local all = namesOf(ailmentShares)
			withoutCrit(acfg, function()
				tabs[key .. "Inc"] = compareTab(mods, "INC", acfg, unpack(all))
				tabs[key .. "More"] = compareTab(mods, "MORE", acfg, unpack(all))
				tabs[key .. "Multi"] = compareTab(mods, "BASE", acfg, unpack(ailment.multi))
				local inc, more = weightedMods(mods, acfg, ailmentShares)
				local part = {
					base = source * ailment.percent,
					inc = inc,
					more = more,
					mixed = #ailmentShares > 1,
					-- A non-crit ailment's: crits' own multi is in "Other", as their damage.
					multi = 1 + mods:Sum("BASE", acfg, unpack(ailment.multi)) / 100,
					-- The enemy's resist and damage taken (curses, exposure, wither).
					enemy = out[key .. "EffMult"] or h[key .. "EffMult"],
				}
				if key == "Poison" then
					tabs.PoisonDuration = compareTab(
						mods,
						"INC",
						acfg,
						"EnemyPoisonDuration",
						"EnemyAilmentDuration",
						"DamagingAilmentDuration"
					)
					part.chance = out.PoisonChance or h.PoisonChance
					part.duration = out.PoisonDuration or h.PoisonDuration
				end
				parts[key] = part
			end)
		end
	end
	return parts
end

-- PoB's Calcs tab for Compare's Stats: every section and row PoB would show for an actor
-- (CalcSections, the same table PoB-C draws), each with its value, PoB's working (the
-- breakdown text and tables of its tooltip) and its mods by source.

local calcSections
-- Each cell's place in the whole table, so both builds' rows line up whatever each shows.
local calcsPlace = setmetatable({}, { __mode = "k" })

-- PoB's colour codes out of a label: "^xE05030Fire:" → "Fire".
local function plainLabel(text)
	if type(text) ~= "string" then
		return nil
	end
	text = text:gsub("%^x%x%x%x%x%x%x", ""):gsub("%^%d", ""):gsub(":%s*$", "")
	return text
end

-- As PoB-C's CalcsTab:CheckFlag: whether a section, row or source applies to this actor.
local function calcsFlag(obj, actor, player)
	local skillFlags = actor.mainSkill and actor.mainSkill.skillFlags or {}
	if obj.flag and not skillFlags[obj.flag] then
		return false
	end
	for _, flag in ipairs(obj.flagList or {}) do
		if not skillFlags[flag] then
			return false
		end
	end
	if obj.playerFlag then
		local playerFlags = player and player.mainSkill and player.mainSkill.skillFlags or {}
		if not playerFlags[obj.playerFlag] then
			return false
		end
	end
	if obj.notFlag and skillFlags[obj.notFlag] then
		return false
	end
	for _, flag in ipairs(obj.notFlagList or {}) do
		if skillFlags[flag] then
			return false
		end
	end
	if obj.haveOutput then
		local output = actor.output or {}
		local ns, var = obj.haveOutput:match("^(%a+)%.(%a+)$")
		local value
		if ns then
			value = output[ns] and output[ns][var]
		else
			value = output[obj.haveOutput]
		end
		if not value or value == 0 then
			return false
		end
	end
	return true
end

-- Mod rows as Compare's tables take them: value (numbers and flags only; LIST values have
-- no number), type, stat and where it comes from.
local function calcsModRows(list)
	local rows = setmetatable({}, ARRAY)
	for _, row in ipairs(list or {}) do
		local mod = row.mod or {}
		local value = row.value
		if type(value) == "boolean" then
			value = value and 1 or 0
		end
		if type(value) == "number" and value == value and value ~= math.huge and value ~= -math.huge then
			rows[#rows + 1] = {
				value = value,
				type = mod.type,
				name = mod.name,
				source = compareSource(mod.source),
			}
		end
	end
	return rows
end

-- A working table's cell as text: numbers to two places at most.
local function calcsCellText(value)
	if value == nil then
		return ""
	elseif type(value) == "number" then
		if value ~= value or value == math.huge or value == -math.huge then
			return ""
		end
		return value % 1 == 0 and tostring(value) or (string.format("%.2f", value):gsub("0+$", ""):gsub("%.$", ""))
	end
	return tostring(value)
end

-- Adds one of the tooltip's tables: `cols` are { label, key }.
local function calcsTable(cell, label, footer, cols, list)
	if type(list) ~= "table" or #list == 0 then
		return
	end
	local labels = setmetatable({}, ARRAY)
	for _, col in ipairs(cols) do
		labels[#labels + 1] = plainLabel(col.label) or ""
	end
	local rows = setmetatable({}, ARRAY)
	for _, row in ipairs(list) do
		local cells = setmetatable({}, ARRAY)
		for _, col in ipairs(cols) do
			cells[#cells + 1] = calcsCellText(row[col.key])
		end
		rows[#rows + 1] = cells
	end
	cell.tables[#cell.tables + 1] = {
		label = plainLabel(label),
		footer = type(footer) == "string" and footer or nil,
		cols = labels,
		rows = rows,
	}
end

-- A tooltip's working, as PoB-C's CalcBreakdownControl:AddBreakdownSection draws it: text
-- lines, then its generic, reservation, damage type and per-slot tables, and its mods.
local function calcsBreakdown(actor, source, cell)
	local breakdowns = actor.breakdown or {}
	local ns, key = source.breakdown:match("^(%a+)%.(%a+)$")
	local breakdown
	if ns then
		breakdown = breakdowns[ns] and breakdowns[ns][key]
	else
		breakdown = breakdowns[source.breakdown]
	end
	if type(breakdown) ~= "table" then
		return
	end
	for _, line in ipairs(breakdown) do
		if type(line) == "string" then
			cell.lines[#cell.lines + 1] = line
		end
	end
	if type(breakdown.rowList) == "table" and type(breakdown.colList) == "table" and #breakdown.colList > 0 then
		local list = { unpack(breakdown.rowList) }
		-- PoB sorts these by their first column, except ailment breakdowns.
		if breakdown.source then
			local first = breakdown.colList[1].key
			table.sort(list, function(a, b)
				if a.reqNum and b.reqNum then
					return a.reqNum > b.reqNum
				end
				local x, y = a[first], b[first]
				if type(x) == type(y) and (type(x) == "number" or type(x) == "string") then
					return x > y
				end
				return false
			end)
		end
		calcsTable(cell, breakdown.label, breakdown.footer, breakdown.colList, list)
	end
	calcsTable(cell, nil, nil, {
		{ label = "Skill", key = "skillName" },
		{ label = "Base", key = "base" },
		{ label = "MCM", key = "mult" },
		{ label = "More/less", key = "more" },
		{ label = "Inc/red", key = "inc" },
		{ label = "Efficiency", key = "efficiency" },
		{ label = "Efficiency More/less", key = "efficiencyMore" },
		{ label = "Reservation", key = "total" },
	}, breakdown.reservations)
	calcsTable(cell, nil, nil, {
		{ label = "From", key = "source" },
		{ label = "Base", key = "base" },
		{ label = "Inc/red", key = "inc" },
		{ label = "More/less", key = "more" },
		{ label = "Converted Damage", key = "convSrc" },
		{ label = "Total", key = "total" },
		{ label = "Conversion", key = "convDst" },
		{ label = "Gain", key = "gainDst" },
	}, breakdown.damageTypes)
	if type(breakdown.slots) == "table" and #breakdown.slots > 0 then
		local list = {}
		for _, row in ipairs(breakdown.slots) do
			if not source.gearOnly or (row.item and row.item.armourData) then
				list[#list + 1] = {
					base = row.base,
					inc = row.inc,
					more = row.more,
					total = row.total,
					source = row.source,
					name = row.item and row.item.name or row.sourceName,
				}
			end
		end
		table.sort(list, function(a, b)
			return (tonumber(a.base) or 0) > (tonumber(b.base) or 0)
		end)
		if source.gearOnly then
			calcsTable(cell, nil, nil, {
				{ label = "Value", key = "base" },
				{ label = "Source", key = "source" },
				{ label = "Name", key = "name" },
			}, list)
		else
			calcsTable(cell, nil, nil, {
				{ label = "Base", key = "base" },
				{ label = "Inc/red", key = "inc" },
				{ label = "More/less", key = "more" },
				{ label = "Total", key = "total" },
				{ label = "Source", key = "source" },
				{ label = "Name", key = "name" },
			}, list)
		end
	end
	if type(breakdown.modList) == "table" and #breakdown.modList > 0 then
		local rows = calcsModRows(breakdown.modList)
		if #rows > 0 then
			cell.mods[#cell.mods + 1] = { label = plainLabel(source.label), rows = rows }
		end
	end
end

-- A tooltip's mod table: every mod of these names with its type and where it comes from.
local function calcsMods(actor, source, cell)
	local skill = actor.mainSkill
	local cfg = {}
	if source.cfg and skill and skill[source.cfg .. "Cfg"] then
		cfg = copyTable(skill[source.cfg .. "Cfg"], true)
	end
	cfg.source = source.modSource
	cfg.actor = source.actor
	local store = (source.enemy and actor.enemy and actor.enemy.modDB)
		or (source.cfg and skill and skill.skillModList)
		or actor.modDB
	if not store then
		return
	end
	local names = type(source.modName) == "table" and source.modName or { source.modName }
	local ok, list = pcall(function()
		return store:Tabulate(source.modType, cfg, unpack(names))
	end)
	if not ok or type(list) ~= "table" or #list == 0 then
		return
	end
	cell.mods[#cell.mods + 1] = { label = plainLabel(source.label), rows = calcsModRows(list) }
end

-- The Calcs tab for one actor (calcsEnv.player or .minion): sections of rows, a row per
-- cell PoB shows (a multi-column row such as Added Min names each column).
local function compareCalcsPage(env, actor)
	if not calcSections then
		calcSections = LoadModule("Modules/CalcSections")
		local place = 0
		for _, section in ipairs(calcSections) do
			for _, sub in ipairs(section[5] or {}) do
				for _, row in ipairs(sub.data or {}) do
					for _, col in ipairs(row) do
						if type(col) == "table" then
							place = place + 1
							calcsPlace[col] = place
						end
					end
				end
			end
		end
	end
	if not formatCalcStr then
		LoadModule("Modules/CalcFormat")
	end
	local player = env.player
	local out = setmetatable({}, ARRAY)
	for _, section in ipairs(calcSections) do
		local header
		for _, sub in ipairs(section[5] or {}) do
			local data = sub.data or {}
			if calcsFlag(data, actor, player) then
				local rows = setmetatable({}, ARRAY)
				for _, row in ipairs(data) do
					if not row.label then
						header = {}
						for i, col in ipairs(row) do
							header[i] = plainLabel(col.format)
						end
					elseif calcsFlag(row, actor, player) then
						for i, col in ipairs(row) do
							if col.format and col.format ~= "" and calcsFlag(col, actor, player) then
								local ok, value = pcall(formatCalcStr, col.format, actor, col)
								local label = plainLabel(row.label)
								-- A multi-column row names its column (Added Min (Physical)).
								if #row > 1 and header and header[i] and header[i] ~= "" then
									label = label .. " (" .. header[i] .. ")"
								elseif i > 1 then
									label = label .. " (" .. i .. ")"
								end
								local cell = {
									label = label,
									value = ok and plainLabel(tostring(value)) or "",
									order = calcsPlace[col] or 0,
									lines = setmetatable({}, ARRAY),
									tables = setmetatable({}, ARRAY),
									mods = setmetatable({}, ARRAY),
								}
								for _, source in ipairs(col) do
									if type(source) == "table" and calcsFlag(source, actor, player) then
										if source.breakdown then
											pcall(calcsBreakdown, actor, source, cell)
										elseif source.modName then
											pcall(calcsMods, actor, source, cell)
										end
									end
								end
								rows[#rows + 1] = cell
							end
						end
					end
				end
				if #rows > 0 then
					out[#out + 1] = { id = section[2], label = plainLabel(sub.label) or section[2], rows = rows }
				end
			end
		end
	end
	return out
end

local function compareExtra(full)
	local main = build.calcsTab.mainEnv
	local mainSkill = main.player.mainSkill
	local minionMain = main.minion ~= nil and main.minion.mainSkill ~= nil
	local actorSkill = minionMain and main.minion.mainSkill or mainSkill
	local flags = actorSkill and actorSkill.skillFlags or {}
	local extra = {
		player = compareNumbers(main.player.output),
		minion = minionMain and compareNumbers(main.minion.output) or nil,
		minionMain = minionMain,
		minionSkill = minionMain and main.minion.mainSkill.activeEffect.grantedEffect.name or nil,
		attack = flags.attack and true or false,
		spell = flags.spell and true or false,
		hit = flags.hit and true or false,
		-- The main skill's gem, so Build 2 and the gaps can use the same skill.
		skillId = grantedId(select(2, mainActive())),
	}
	if not full then
		return extra
	end
	-- The Calcs tab's own pass: the source tables come from it, so the totals checked
	-- against them must too.
	build.calcsTab:BuildOutput()
	local calcs = build.calcsTab.calcsEnv
	if not calcs then
		return extra
	end
	local p = calcs.player
	local db = p.modDB
	local tabs = {
		lifeBase = compareTab(db, "BASE", nil, "Life"),
		lifeInc = compareTab(db, "INC", nil, "Life"),
		lifeMore = compareTab(db, "MORE", nil, "Life"),
		esBase = compareTab(db, "BASE", nil, "EnergyShield"),
		esInc = compareTab(db, "INC", nil, "EnergyShield", "Defences"),
		esMore = compareTab(db, "MORE", nil, "EnergyShield", "Defences"),
		armourBase = compareTab(db, "BASE", nil, "Armour", "ArmourAndEvasion"),
		armourInc = compareTab(db, "INC", nil, "Armour", "ArmourAndEvasion", "Defences"),
		armourMore = compareTab(db, "MORE", nil, "Armour", "ArmourAndEvasion", "Defences"),
		evasionBase = compareTab(db, "BASE", nil, "Evasion", "ArmourAndEvasion"),
		evasionInc = compareTab(db, "INC", nil, "Evasion", "ArmourAndEvasion", "Defences"),
		evasionMore = compareTab(db, "MORE", nil, "Evasion", "ArmourAndEvasion", "Defences"),
		suppression = compareTab(db, "BASE", nil, "SpellSuppressionChance"),
	}
	for _, elem in ipairs({ "Fire", "Cold", "Lightning", "Chaos" }) do
		local shared = elem ~= "Chaos" and "ElementalResist" or nil
		tabs[elem .. "Resist"] = compareTab(db, "BASE", nil, elem .. "Resist", shared)
		tabs[elem .. "ResistMax"] = compareTab(db, "BASE", nil, elem .. "ResistMax", shared and "ElementalResistMax")
	end
	local actor = (minionMain and calcs.minion) or p
	local skill = actor and actor.mainSkill
	if skill then
		tabs.BleedChance = compareTab(skill.skillModList, "BASE", skill.skillCfg, "BleedChance")
		tabs.PoisonChance = compareTab(skill.skillModList, "BASE", skill.skillCfg, "PoisonChance")
		tabs.IgniteChance = compareTab(skill.skillModList, "BASE", skill.skillCfg, "EnemyIgniteChance")
		-- Where the hit damage and speed come from: damage mods for the types the skill deals,
		-- and the types converted into them (PoB applies both). Attacks keep their per-type
		-- hits per hand, and weapon mods ("with Swords") match the main hand's config.
		local out = actor.output or {}
		local order = { "Physical", "Lightning", "Cold", "Fire", "Chaos" }
		local dealt = {}
		for _, hand in ipairs({ out, out.MainHand or {}, out.OffHand or {} }) do
			for _, damageType in ipairs(order) do
				if (hand[damageType .. "HitAverage"] or 0) > 0 then
					dealt[damageType] = true
				end
			end
		end
		-- Conversion only goes down this order, so walking it backwards catches chains.
		local conversion = skill.conversionTable or {}
		for i = #order, 1, -1 do
			local row = conversion[order[i]]
			for j = i + 1, #order do
				if row and dealt[order[j]] and (row[order[j]] or 0) > 0 then
					dealt[order[i]] = true
				end
			end
		end
		local names = { "Damage" }
		local elemental = false
		for _, damageType in ipairs(order) do
			if dealt[damageType] then
				names[#names + 1] = damageType .. "Damage"
				elemental = elemental or (damageType ~= "Physical" and damageType ~= "Chaos")
			end
		end
		if elemental then
			names[#names + 1] = "ElementalDamage"
		end
		local cfg = (flags.attack and skill.weapon1Cfg) or skill.skillCfg
		tabs.damageInc = compareTab(skill.skillModList, "INC", cfg, unpack(names))
		tabs.damageMore = compareTab(skill.skillModList, "MORE", cfg, unpack(names))
		tabs.speedInc = compareTab(skill.skillModList, "INC", cfg, "Speed")
		tabs.speedMore = compareTab(skill.skillModList, "MORE", cfg, "Speed")
		-- Skills PoB shows as an average hit, not per second (Essence Drain, Frostblink).
		extra.average = skill.skillData and skill.skillData.showAverage and true or false
		local ok, parts = pcall(compareParts, actor, skill, flags, cfg, names, minionMain, tabs)
		if ok then
			extra.parts = parts
		else
			host_log("Compare: DPS parts failed: " .. tostring(parts))
		end
	end
	extra.tabs = tabs
	extra.slots = {
		Armour = compareSlots(p.breakdown, "Armour"),
		Evasion = compareSlots(p.breakdown, "Evasion"),
		EnergyShield = compareSlots(p.breakdown, "EnergyShield"),
	}
	-- PoB's Calcs tab, for Compare's Stats (the minion's too, for its Player/Minion switch).
	local okPage, page = pcall(function()
		return {
			player = compareCalcsPage(calcs, p),
			minion = calcs.minion and calcs.minion.mainSkill and compareCalcsPage(calcs, calcs.minion) or nil,
		}
	end)
	if okPage then
		extra.calcsPage = page
	else
		host_log("Compare: Calcs page failed: " .. tostring(page))
	end
	extra.calcsPlayer = compareNumbers(p.output)
	extra.calcsActor = compareNumbers(actor and actor.output)
	return extra
end

-- Called by the exe for Compare: { extra, stats } as JSON, `stats` (the host_stats answer)
-- only when `full`. The loadout and pick work as in host_stats.
function host_compare(xml, loadout, full, id, label, group, skill, part, minion, minionSkill)
	local picked = prepare(xml, loadout, id, label, group, skill, part, minion, minionSkill)
	local extra = compareExtra(full)
	extra.picked = picked
	return json.encode({
		extra = extra,
		stats = full and statsAnswer(picked) or nil,
	})
end
