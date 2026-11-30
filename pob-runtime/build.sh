#!/usr/bin/env bash
# Builds Lioneye's PoB runtime (WebAssembly) with Emscripten.
# Usage: build.sh <lua-fork-dir> <luautf8-dir> <out-dir>
# Run inside the pinned Emscripten image (.github/workflows/pob-runtime.yml).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
lua="$1"
utf8="$2"
out="$3"
mkdir -p "$out"

# All of the Lua fork's sources except the stand-alone interpreter and compiler, and
# lstate.c, which is built from a patched copy below.
mapfile -t lua_sources < <(ls "$lua"/*.c | grep -v -E '/(lua|luac|lstate)\.c$')

# A fixed string-hash seed. Lua 5.2 seeds it from the clock and memory addresses
# (lstate.c makeseed), so pairs() visits string keys in a different order on every run and
# after every PoB restart. PoB writes some text in pairs() order (an item's base-type lines,
# Classes/Item.lua BuildRaw), and the results cache needs one code to give one answer.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
sed 's/g->seed = makeseed(L);/g->seed = 0x2545F491u;/' "$lua/lstate.c" > "$work/lstate.c"
grep -q 'g->seed = 0x2545F491u;' "$work/lstate.c" || { echo "Couldn't fix the hash seed in lstate.c" >&2; exit 1; }
lua_sources+=("$work/lstate.c")

# LUA_USE_LONGLONG: string.format's %d and %x use long long, as on 64-bit desktop Lua. In
# WebAssembly a long is 32 bits, so PoB's breakdown text showed every whole number above
# 2,147,483,647 as that (found by the step 1 parity run).
emcc -O3 -sUSE_ZLIB=1 -DLUA_USE_LONGLONG \
	-I"$lua" -I"$utf8" \
	"${lua_sources[@]}" "$utf8/lutf8lib.c" "$here/host.c" \
	-o "$out/pob-runtime.mjs" \
	-sMODULARIZE=1 -sEXPORT_ES6=1 \
	-sENVIRONMENT=worker,node \
	-sALLOW_MEMORY_GROWTH=1 \
	-sSTACK_SIZE=1MB \
	-sFORCE_FILESYSTEM=1 \
	-sEXPORTED_FUNCTIONS=_pob_init,_pob_dofile,_pob_dostring,_pob_call,_pob_result,_pob_missing,_pob_memory \
	-sEXPORTED_RUNTIME_METHODS=FS,cwrap,HEAPU8

cp "$here/boot.lua" "$out/boot.lua"
(cd "$out" && sha256sum pob-runtime.mjs pob-runtime.wasm boot.lua > SHA256SUMS)
cat "$out/SHA256SUMS"
