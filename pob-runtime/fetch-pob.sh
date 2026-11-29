#!/usr/bin/env bash
# Fetches Path of Building Community at a pinned commit and lays it out as the exe's PoB
# bundle does (log-api/fetch-pob.ps1): PoB's src folder at the root, its Lua libraries in
# lua/, plus manifest.xml and LICENSE.md. Same file selection, but no compound-assignment
# rewrite: pob-web's Lua 5.2 fork reads "x += 1" itself.
# TODO (plan section 10): move the file list into one shared file both scripts read.
# Usage: fetch-pob.sh <commit> <out-dir>
set -euo pipefail

commit="$1"
out="$2"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" remote add origin https://github.com/PathOfBuildingCommunity/PathOfBuilding.git
git -C "$work" fetch -q --depth 1 --filter=blob:none origin "$commit"
git -C "$work" sparse-checkout set --no-cone '/src/GameVersions.lua'
git -C "$work" checkout -q FETCH_HEAD

# latestTreeVersion is the last entry of treeVersionList (as fetch-pob.ps1 reads it).
tree="$(tr -d '\r' < "$work/src/GameVersions.lua" |
	awk '/treeVersionList[ \t]*=[ \t]*\{/,/\}/' | grep -o '"[^"]*"' | tail -1 | tr -d '"')"
[ -n "$tree" ] || { echo "Couldn't read treeVersionList" >&2; exit 1; }
echo "Latest tree: $tree"

git -C "$work" sparse-checkout set --no-cone \
	'/LICENSE.md' \
	'/manifest.xml' \
	'/runtime/lua/' \
	'/src/*.lua' \
	'/src/Classes/' \
	'/src/Modules/' \
	'/src/Data/' \
	'!/src/Data/TimelessJewelData/*.zip' \
	'!/src/Data/TimelessJewelData/*.zip.part*' \
	"/src/TreeData/$tree/*.lua" \
	'/src/TreeData/legion/*.lua' \
	'/src/TreeData/3_19/Assets.lua'

rm -rf "$out"
mkdir -p "$out"
cp -R "$work/src/." "$out/"
cp -R "$work/runtime/lua" "$out/lua"
cp "$work/manifest.xml" "$work/LICENSE.md" "$out/"
echo "PoB at $commit: $(find "$out" -type f | wc -l) files, $(du -sh "$out" | cut -f1)"
