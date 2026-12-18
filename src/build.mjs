// Builds a static site: one shard per `shardBy` value plus manifest.json. Zero dependencies.
// `dir` is either a dataset repo (has dataset.json + data/) or a folder holding datasets/<name>/.
import { readdir, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { existsSync } from "node:fs";

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
const count = (arr, f) => arr.reduce((m, r) => ((m[r[f]] = (m[r[f]] ?? 0) + 1), m), {});

export async function build(dir = ".", outDir = "dist") {
const root = resolve(dir), out = resolve(outDir);
await rm(out, { recursive: true, force: true });
const manifest = { version: 1, generated: new Date().toISOString(), datasets: [] };

const single = existsSync(join(root, "dataset.json"));
const entries = single ? [[null, root]] : (await readdir(join(root, "datasets"))).map((n) => [n, join(root, "datasets", n)]);
for (const [, dir] of entries) {
  const cfg = JSON.parse(await readFile(join(dir, "dataset.json"), "utf8"));
  const records = [];
  for (const file of (await readdir(join(dir, "data"))).filter((f) => f.endsWith(".jsonl")).sort()) {
    const lines = (await readFile(join(dir, "data", file), "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const header = lines[0].format ? lines.shift() : {};
    for (const r of lines) records.push({ ...header, ...r, format: undefined });
  }
  const name = cfg.name;
  const ids = new Set();
  for (const r of records) {
    if (ids.has(r[cfg.idField])) throw new Error(`${name}: duplicate id ${r[cfg.idField]}`);
    ids.add(r[cfg.idField]);
  }
  const groups = new Map();
  for (const r of records) (groups.get(r[cfg.shardBy]) ?? groups.set(r[cfg.shardBy], []).get(r[cfg.shardBy])).push(r);
  const shards = [];
  await mkdir(join(out, name, "shards"), { recursive: true });
  for (const [key, recs] of [...groups].sort()) {
    const path = `${name}/shards/${slug(key)}.json`;
    await writeFile(join(out, path), JSON.stringify(recs));
    const facets = {};
    for (const f of Object.keys(cfg.fields)) if (f !== cfg.shardBy && cfg.fields[f].type !== "text") facets[f] = count(recs, f);
    shards.push({ key, path, count: recs.length, facets });
  }
  const { name: _n, ...rest } = cfg;
  manifest.datasets.push({ name, ...rest, count: records.length, shards });
  console.log(`${name}: ${records.length} records, ${shards.length} shards`);
}
await writeFile(join(out, "manifest.json"), JSON.stringify(manifest));
await writeFile(join(out, ".nojekyll"), "");
  return manifest;
}
