#!/usr/bin/env bash
# The step 1 prototype's Vercel build (the lioneye project's build command:
# "bash pob-runtime/vercel-build.sh"); CI's browser test runs it too.
# - checks the committed PoB runtime (web/public/pob/runtime) against its checksums
# - fetches PoB at pin.json's commit and packs it with the bridge into web/public/pob
# - copies the League page's builds in as the PoB test page's samples
# - builds the web app; the public home page becomes the index, the guide /guide.html
set -euo pipefail

(cd web/public/pob/runtime && sha256sum -c --quiet SHA256SUMS)

commit="$(node -p 'require("./pob-runtime/pin.json").commit')"
tag="$(node -p 'require("./pob-runtime/pin.json").tag')"
bash pob-runtime/fetch-pob.sh "$commit" pob-runtime/pob "$tag"
node pob-runtime/pack-pob.mjs pob-runtime/pob log-api/src/pob-host.lua web/public/pob

rm -rf web/public/pob/samples
mkdir -p web/public/pob/samples
cp strats/builds/*.txt web/public/pob/samples/
node -e '
	const fs = require("fs");
	const names = fs.readdirSync("web/public/pob/samples").filter((f) => f.endsWith(".txt")).sort();
	fs.writeFileSync("web/public/pob/samples/index.json", JSON.stringify(names));
'

npm -w seeding run seed tree
npm -w seeding run seed atlas
npm -w web run build
mv web/dist/index.html web/dist/guide.html
mv web/dist/home.html web/dist/index.html
