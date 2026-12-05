**Live MCP URL:** https://learn-mcp-step-01.sawan-41506.workers.dev/mcp

# Step 01 notes: Hello World MCP server

A minimal remote MCP server on Cloudflare Workers (Streamable HTTP at `/mcp`, no auth) with two tools:

- `greet`: takes a required `name` and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (default UTC) and returns the current time. An unknown zone returns a clear `isError` message the model can fix by retrying.

## Status

- **Tested in Claude:** `claude.png` shows Claude calling `greet`.
- **ChatGPT:** Tested in ChatGPT (free plan): asked it to greet Sadia; it called greet and returned "Hello, Sadia! Welcome to Stockroom's MCP server." (chatgpt.png)

## Run it locally

Run these from `step-01-hello-world/`.

```powershell
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`. To try it in the MCP Inspector, run this in a second terminal:

```powershell
npx -y @modelcontextprotocol/inspector@2.17.0
```

Then choose **Streamable HTTP**, enter `http://localhost:8787/mcp`, click **Connect**, and go to **Tools**.

Or use the Inspector's CLI mode:

```powershell
npx -y @modelcontextprotocol/inspector@2.17.0 --cli http://localhost:8787/mcp --protocol-era modern --method tools/call --tool-name greet --tool-arg name=Ayesha
```

## Test it

```powershell
npm test
npm run typecheck
```

- `npm test` runs Vitest inside the Workers runtime. The test sends 20 concurrent `tools/call` requests to `greet`, each with a different name, and checks that every response contains its own name and no one else's.
- `npm run typecheck` runs `wrangler types && tsc`. TypeScript only type-checks; Wrangler bundles the code.

## Deploy it

```powershell
npx wrangler login
npm run deploy
```

The Worker is `learn-mcp-step-01`. Clients connect to `https://learn-mcp-step-01.<subdomain>.workers.dev/mcp`; mine is at the top of this file.

## Changes from the README

- `compatibility_date` is `2026-11-27`, not the day I created the step, because that is the newest date the local runtime (workerd 1.20261127) accepts.
- I used `@cloudflare/vitest-plugin` for the Workers tests, because `@cloudflare/vitest-pool-workers` is deprecated (it was renamed to the plugin).

## How the server stays stateless (in my own words)

`index.ts` creates the handler once because it holds no request data and only routes requests. `server.ts` builds a fresh `McpServer` for every request, so overlapping requests never share state or mix up replies.

## Reflection

**Learned:** Before Step 01 I only knew about MCP but had never built one. Now I can build one, and I understand how my server gets a URL on Cloudflare and how Claude calls it.

**Hard:** Making the server live on Cloudflare was hard, because the Wrangler login did not save. I got past it by sending screenshots to Claude and running the login again from Claude's Terminal panel.

**Next on my own:** How to pass the PCAO-F exam, by studying its 10 foundations courses with Zia Tutor AI.
