-- Lioneye's PoB runtime: LuaJIT shims for PoB Community on Lua 5.2, run once by
-- host.c before pob-host.lua. The shims are pob-web's (packages/driver/boot.lua,
-- https://github.com/atty303/pob-web, MIT), without its UI and rendering parts.

unpack = unpack or table.unpack
loadstring = loadstring or load

bit = bit or {
	lshift = bit32.lshift,
	rshift = bit32.rshift,
	arshift = bit32.arshift,
	band = bit32.band,
	bor = bit32.bor,
	bxor = bit32.bxor,
	bnot = bit32.bnot,
	tobit = function(value)
		local normalized = value % 0x100000000
		return normalized >= 0x80000000 and normalized - 0x100000000 or normalized
	end,
}

if not setfenv then
	-- based on http://lua-users.org/lists/lua-l/2010-06/msg00314.html (as pob-web)
	local function findenv(f)
		local level = 1
		repeat
			local name, value = debug.getupvalue(f, level)
			if name == "(luajit-env)" then
				return level, value
			end
			level = level + 1
		until name == nil
		return nil
	end
	getfenv = function(f)
		return (select(2, findenv(f)) or _G)
	end
	setfenv = function(f, t)
		local level = findenv(f)
		if level then
			debug.setupvalue(f, level, t)
		end
		return f
	end
end

arg = arg or {}

-- pob-host.lua writes its console lines with host_log (the exe's name for it).
host_log = host_log or host_print

-- Jewel files the worker has confirmed don't exist; host_fetch answers false for them.
host_absent = host_absent or {}

jit = jit or {
	opt = {
		start = function() end,
		stop = function() end,
	},
}

-- Calls the global function `name` with arguments from JSON: {"n": 3, "args": [...]},
-- where null stands for nil. dkjson is PoB's own (runtime/lua), found once
-- pob-host.lua has set package.path.
function host_call_json(name, text)
	local json = require("dkjson")
	local fn = _G[name]
	if type(fn) ~= "function" then
		error("no function named " .. tostring(name), 0)
	end
	local decoded, _, err = json.decode(text, 1, json.null)
	if err then
		error("bad arguments: " .. err, 0)
	end
	local args = {}
	local n = decoded.n or #decoded.args
	for i = 1, n do
		local value = decoded.args[i]
		if value == json.null then
			value = nil
		end
		args[i] = value
	end
	return fn(unpack(args, 1, n))
end
