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

# All of the Lua fork's sources except the stand-alone interpreter and compiler.
mapfile -t lua_sources < <(ls "$lua"/*.c | grep -v -E '/(lua|luac)\.c$')

emcc -O3 -sUSE_ZLIB=1 \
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
