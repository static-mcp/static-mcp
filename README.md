# static-mcp

Publish datasets as static files on GitHub Pages and let agents read them through a **read-only MCP server**.

GitHub Pages can't answer MCP's HTTP `POST`s or run queries, so the work is split:

- **Build time (CI):** `static-mcp build` turns a dataset repo (`dataset.json` + `data/*.jsonl`) into `dist/manifest.json` plus one JSON shard per
  `shardBy` value (for trivia, one per topic) with per-shard facet counts. The reusable action in this repo deploys it to Pages.
- **Run time (agent machine):** `src/server.mjs` is a zero-dependency stdio MCP server. It reads the manifest,
  downloads only the shards a query needs, then filters, excludes ids and samples locally.

Tools (all read-only): `list_datasets`, `describe_dataset`, `query_records`, `get_record`.

## Use

    npx @static-mcp/server https://static-mcp.github.io/trivia      # or a local dist/ dir

MCP client config:

    { "mcpServers": { "trivia": { "command": "npx", "args": ["-y", "@static-mcp/server", "https://static-mcp.github.io/trivia"] } } }

## Publish a dataset

Make a repo with `dataset.json` and `data/*.jsonl` (a first line like `{"format":1,"topic":"History"}` sets fields for
every record in that file; see the trivia repo). Add `.github/workflows/deploy.yml`:

    on: { push: { branches: [main] }, schedule: [{ cron: "0 6 * * 1" }], workflow_dispatch: {} }
    permissions: { contents: read, pages: write, id-token: write }
    jobs:
      deploy:
        runs-on: ubuntu-latest
        environment: { name: github-pages, url: "${{ steps.d.outputs.page_url }}" }
        steps:
          - uses: actions/checkout@v4
          - uses: static-mcp/static-mcp@v1
          - id: d
            uses: actions/deploy-pages@v4

Optional `instructions` in `dataset.json` are sent to MCP clients on connect, so agents know how to query the data without a skill.

Other CI jobs can update `data/` and commit; the cron and push rebuild the site.

Not yet built: Markdown/SQLite dataset types.

    npm test
# static-mcp
