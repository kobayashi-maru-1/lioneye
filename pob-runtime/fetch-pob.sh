#!/usr/bin/env bash
# Fetches Path of Building Community at a pinned commit and lays it out as the exe's PoB
# bundle does (log-api/fetch-pob.ps1): PoB's src folder at the root, its Lua libraries in
# lua/, plus manifest.xml and LICENSE.md. Same file selection, but no compound-assignment
# rewrite: pob-web's Lua 5.2 fork reads "x += 1" itself.
# TODO (plan section 10): move the file list into one shared file both scripts read.
# Usage: fetch-pob.sh <commit> <out-dir> [<tag>]
# With a tag (pin.json's), stops unless the tag is that commit: the exe fetches PoB and its
# jewel files by tag, the browser by commit, so the two must name the same PoB.
set -euo pipefail

commit="$1"
out="$2"
tag="${3:-}"
repo=https://github.com/PathOfBuildingCommunity/PathOfBuilding.git

if [ -n "$tag" ]; then
	# An annotated tag lists its commit as "<tag>^{}", after the tag itself.
	tagged="$(git ls-remote "$repo" "refs/tags/$tag" "refs/tags/$tag^{}" | tail -1 | cut -f1)"
	if [ "$tagged" != "$commit" ]; then
		echo "pin.json: tag $tag is ${tagged:-missing}, not commit $commit" >&2
		exit 1
	fi
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" remote add origin "$repo"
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

# PoB's own LuaJIT accepts a safe-navigation call, "(x)?.:lower()" (PoB 2.69.0,
# Classes/CompareBuySimilar.lua, from PoB commit 779994cf50). Lua 5.2 doesn't. The value
# is always a string there, so a plain call is the same; pob.codes makes the same fix
# (its upstream/PROVENANCE.md). pob-load-test.mjs compiles every PoB file in the runtime
# first, so any other syntax Lua 5.2 can't read fails the test with its file and line.
file="$out/Classes/CompareBuySimilar.lua"
if grep -q 'or tradeName)?\.:lower()' "$file"; then
	sed -i 's/or tradeName)?\.:lower()/or tradeName):lower()/' "$file"
	echo "Patched the safe-navigation call in Classes/CompareBuySimilar.lua"
fi

echo "PoB at $commit: $(find "$out" -type f | wc -l) files, $(du -sh "$out" | cut -f1)"
