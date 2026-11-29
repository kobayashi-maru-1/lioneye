// Smoke test for Lioneye's PoB runtime, run in CI with Node after the build.
// Usage: node smoke-test.mjs <dist-dir>   (dist holds pob-runtime.mjs/.wasm, boot.lua,
// and PoB's dkjson.lua fetched at the pinned commit)
// It checks the runtime itself, without PoB's calculation code: the Lua fork's LuaJIT
// syntax, the shims, lua-utf8, zlib, JSON calls and the missing-jewel-file signal.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dist = resolve(process.argv[2] ?? "dist");
const { default: createModule } = await import(pathToFileURL(`${dist}/pob-runtime.mjs`).href);
const M = await createModule();

M.FS.mkdirTree("/pob/lua");
M.FS.writeFile("/pob/boot.lua", await readFile(`${dist}/boot.lua`));
M.FS.writeFile("/pob/lua/dkjson.lua", await readFile(`${dist}/dkjson.lua`));

const init = M.cwrap("pob_init", "number", ["string", "string"]);
const dostring = M.cwrap("pob_dostring", "number", ["string"]);
const call = M.cwrap("pob_call", "number", ["string", "string"]);
const result = M.cwrap("pob_result", "string", []);
const missing = M.cwrap("pob_missing", "string", []);
const memory = M.cwrap("pob_memory", "number", []);

let failed = 0;
function check(name, ok, detail = "") {
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
	if (!ok) failed++;
}
function lua(name, code) {
	const status = dostring(code);
	check(name, status === 0, status === 0 ? "" : result());
}

check("init", init("/pob", "/pob/boot.lua") === 0, result());
lua("package path", `package.path = "/pob/lua/?.lua;" .. package.path`);
lua("compound assignment (LuaJIT syntax)", "local a = 1 a += 2 assert(a == 3)");
lua("bit shim", "assert(bit.band(6, 3) == 2 and bit.tobit(0xFFFFFFFF) == -1)");
lua("setfenv shim", "assert(type(setfenv) == 'function' and type(getfenv) == 'function')");
lua("lua-utf8", "assert(require('lua-utf8').len('\\195\\164b') == 2)");
lua("zlib round trip", "local s = string.rep('abc', 5000) assert(host_inflate(host_deflate(s)) == s)");
lua("bad zlib data raises", "assert(not pcall(host_inflate, 'not zlib'))");
lua("truncated zlib data raises", "local d = host_deflate(string.rep('x', 100)) assert(not pcall(host_inflate, d:sub(1, #d - 4)))");

lua("define test functions", `
function t_echo(a, b, c) return tostring(a) .. "," .. tostring(b) .. "," .. tostring(c) end
function t_swallow() pcall(host_fetch, "TimelessJewelData/GloriousVanity.zip") return "swallowed" end
`);
check("JSON call with nil", call("t_echo", JSON.stringify({ n: 3, args: ["x", null, 5] })) === 0 && result() === "x,nil,5", result());
check("missing name clear after a normal call", missing() === "");
check("missing file reported even when caught", call("t_swallow", JSON.stringify({ n: 0, args: [] })) === 0 && missing() === "TimelessJewelData/GloriousVanity.zip", missing());
check("missing name cleared by the next call", call("t_echo", JSON.stringify({ n: 3, args: [1, 2, 3] })) === 0 && missing() === "");
check("unknown function is an error", call("no_such_function", JSON.stringify({ n: 0, args: [] })) === 1, result());
check("Lua memory reported", memory() > 0, `${Math.round(memory() / 1024)} KB`);

console.log(failed === 0 ? "All passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
