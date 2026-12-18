#!/usr/bin/env node
// static-mcp <site-url|dist-dir>          run the read-only MCP server (stdio)
// static-mcp build [dir] [--out dist]      build a static site from a dataset repo
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "build") {
  const o = rest.indexOf("--out");
  const out = o >= 0 ? rest.splice(o, 2)[1] : "dist";
  const { build } = await import("../src/build.mjs");
  await build(rest[0] ?? ".", out);
} else {
  await import("../src/server.mjs");
}
