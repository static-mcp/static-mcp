// Read-only MCP server (stdio) over a static-mcp site. Usage: static-mcp <base-url-or-dir>
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const base = (process.argv[2] ?? process.env.STATIC_MCP_URL ?? "").replace(/\/$/, "");
if (!base) { console.error("usage: static-mcp <base-url | local dist dir>"); process.exit(1); }

const cache = new Map();
async function load(path) {
  if (!cache.has(path)) {
    cache.set(path, (async () => {
      if (/^https?:\/\//.test(base)) {
        const res = await fetch(`${base}/${path}`);
        if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
        return res.json();
      }
      return JSON.parse(await readFile(`${base}/${path}`, "utf8"));
    })().catch((e) => (cache.delete(path), Promise.reject(e))));
  }
  return cache.get(path);
}
const manifest = () => load("manifest.json");
async function dataset(name) {
  const d = (await manifest()).datasets.find((x) => x.name === name);
  if (!d) throw new Error(`unknown dataset "${name}"`);
  return d;
}

// where: field -> value | [values] | {gte,lte}
function matches(r, where) {
  return Object.entries(where ?? {}).every(([f, c]) => {
    const v = r[f];
    if (Array.isArray(c)) return c.includes(v);
    if (c && typeof c === "object") return (c.gte === undefined || v >= c.gte) && (c.lte === undefined || v <= c.lte);
    return v === c;
  });
}
// Can this shard contain a match? Uses the shard key and per-shard facet counts to skip downloads.
function shardMayMatch(ds, shard, where) {
  return Object.entries(where ?? {}).every(([f, c]) => {
    const wanted = Array.isArray(c) ? c : c && typeof c === "object" ? null : [c];
    if (!wanted) return true;
    if (f === ds.shardBy) return wanted.some((w) => w === shard.key);
    const facet = shard.facets[f];
    return !facet || wanted.some((w) => facet[w]);
  });
}
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tools = {
  list_datasets: {
    description: "List available datasets with descriptions, record counts, licence and filterable fields.",
    input: { type: "object", properties: {} },
    run: async () => (await manifest()).datasets.map((d) => ({ name: d.name, description: d.description, license: d.license, count: d.count, fields: d.fields })),
  },
  describe_dataset: {
    description: "Describe one dataset: fields, and the values/counts available for each shard (e.g. each topic and its difficulty counts).",
    input: { type: "object", properties: { dataset: { type: "string" } }, required: ["dataset"] },
    run: async ({ dataset: n }) => {
      const d = await dataset(n);
      return { name: d.name, description: d.description, license: d.license, count: d.count, idField: d.idField, shardBy: d.shardBy, fields: d.fields, shards: d.shards.map((s) => ({ key: s.key, count: s.count, facets: s.facets })) };
    },
  },
  query_records: {
    description: "Filter, exclude and sample records from a dataset. `where` maps field -> value, [values] or {gte,lte}; values match exactly (copy names from describe_dataset). `exclude_ids` skips ids already used. With random=true (default) returns a random sample of `limit` records; `seed` makes it repeatable.",
    input: {
      type: "object",
      properties: {
        dataset: { type: "string" },
        where: { type: "object", description: 'e.g. {"topic":["History"],"difficulty":"hard"}' },
        exclude_ids: { type: "array", items: { type: "string" } },
        limit: { type: "number", description: "Max records (default 10, max 100)" },
        random: { type: "boolean" },
        seed: { type: "number" },
      },
      required: ["dataset"],
    },
    run: async ({ dataset: n, where, exclude_ids = [], limit = 10, random = true, seed }) => {
      const d = await dataset(n);
      const skip = new Set(exclude_ids);
      const shards = d.shards.filter((s) => shardMayMatch(d, s, where));
      const all = (await Promise.all(shards.map((s) => load(s.path)))).flat();
      const hits = all.filter((r) => !skip.has(r[d.idField]) && matches(r, where));
      const max = Math.min(Math.max(1, limit), 100);
      if (random) {
        const rand = seed === undefined ? Math.random : rng(seed);
        for (let i = hits.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [hits[i], hits[j]] = [hits[j], hits[i]]; }
      }
      return { total_matching: hits.length, returned: Math.min(max, hits.length), records: hits.slice(0, max) };
    },
  },
  get_record: {
    description: "Fetch one record by id.",
    input: { type: "object", properties: { dataset: { type: "string" }, id: { type: "string" } }, required: ["dataset", "id"] },
    run: async ({ dataset: n, id }) => {
      const d = await dataset(n);
      for (const s of d.shards) { const r = (await load(s.path)).find((x) => x[d.idField] === id); if (r) return r; }
      throw new Error(`no record ${id}`);
    },
  },
};

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications
  try {
    if (method === "initialize") {
      // Dataset-level `instructions` (from dataset.json) are handed to the client so no skill is needed to query well.
      const instructions = (await manifest().catch(() => ({ datasets: [] }))).datasets
        .filter((d) => d.instructions).map((d) => `## ${d.name}\n${d.instructions}`).join("\n\n");
      return send({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "static-mcp", version: "0.1.1" }, ...(instructions && { instructions }) } });
    }
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: true, openWorldHint: false } })) } });
    if (method === "tools/call") {
      const t = tools[params.name];
      if (!t) return send({ id, error: { code: -32602, message: `unknown tool ${params.name}` } });
      try {
        const result = await t.run(params.arguments ?? {});
        return send({ id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } });
      } catch (e) {
        return send({ id, result: { isError: true, content: [{ type: "text", text: String(e.message) }] } });
      }
    }
    send({ id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (e) { send({ id, error: { code: -32603, message: String(e.message) } }); }
}
createInterface({ input: process.stdin }).on("line", (l) => { if (l.trim()) handle(JSON.parse(l)); });
