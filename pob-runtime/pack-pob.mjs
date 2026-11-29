// Packs PoB's files (fetch-pob.sh's output) and Lioneye's bridge into one gzipped file the
// PoB worker downloads at start (web/src/pob/worker.ts), plus pin.json naming it.
// Usage: node pack-pob.mjs <pob-dir> <pob-host.lua> <out-dir>
// Pack: a 4-byte little-endian index length, the index as JSON ([[path, size], ...]), then
// every file's bytes in index order; the whole of it gzipped. The name carries a hash of its
// contents, so browsers can keep it for good and a changed bridge gets a new name.

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const [pobArg, hostArg, outArg] = process.argv.slice(2);
const pobDir = resolve(pobArg);
const outDir = resolve(outArg);
const pin = JSON.parse(await readFile(new URL("./pin.json", import.meta.url), "utf8"));

const entries = [];
async function walk(dir) {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) await walk(full);
		else entries.push([relative(pobDir, full).split("\\").join("/"), await readFile(full)]);
	}
}
await walk(pobDir);
entries.push(["pob-host.lua", await readFile(resolve(hostArg))]);
entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const index = Buffer.from(JSON.stringify(entries.map(([path, data]) => [path, data.length])));
const length = Buffer.alloc(4);
length.writeUInt32LE(index.length, 0);
const raw = Buffer.concat([length, index, ...entries.map(([, data]) => data)]);
const packed = gzipSync(raw, { level: 9 });
const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
const name = `pob-${hash}.bin`;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, name), packed);
await writeFile(join(outDir, "pin.json"), `${JSON.stringify({ tag: pin.tag, commit: pin.commit, pack: name }, null, 2)}\n`);
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
console.log(`Packed ${entries.length} files (${mb(raw.length)}) into ${name} (${mb(packed.length)})`);
