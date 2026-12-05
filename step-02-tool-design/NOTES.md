**Live MCP URL:** https://learn-mcp-step-02.sawan-41506.workers.dev/mcp

# Step 02 notes: Designing good tools

I replaced step 01's demo tools with four notes tools for Stockroom's sales reps:

- `list_notes`: lists notes (id, title, kind, date), one page at a time. Read-only.
- `get_note`: returns one note in full, by its id. Read-only.
- `create_note`: saves a new note with a title, text and kind (`call`, `meeting`, `email`, `task` or `other`), and returns its new id.
- `delete_note`: permanently deletes one note by its id. Marked destructive, so the app asks before running it.

Each tool has a tight Zod schema, a description that says when to use it and what it does not do, a short text summary plus structured content, and clear errors the model can act on (for example, "No note has the id … Call list_notes to find valid ids.").

## Where the notes are stored, and why not in memory

The notes are in a Workers KV namespace bound as `NOTES`. Memory would fail online because Cloudflare runs many copies of the Worker in many places, and starts and stops them whenever it wants. A note saved in one copy's memory would be invisible to the others, so `get_note` right after `create_note` could say "not found", and every note would vanish on a restart or redeploy. KV is one store that every copy reads.

## Status

- **Tested in Claude:** five tool-selection prompts, all correct:
  1. Three notes in one message: `create_note` three times, with the right kinds.
  2. "What notes do I have?": `list_notes` only.
  3. A note asked for by title: `list_notes` to find the id, then `get_note` by id.
  4. "Change the Karachi Foods note": Claude said it can't edit a note, saved the change as a new note, and asked before deleting the old one.
  5. "Delete that task note": `delete_note` on the right note.

  `claude.png` shows prompt 4: Claude asking before a permanent delete.
- **ChatGPT:** Tested in ChatGPT (free plan): asked it to save a note and list my notes; it called create_note then list_notes. It also listed the notes I made in Claude, which shows both clients share one notebook until sign-in in step 4. (chatgpt.png)

## Bad tool vs good tool

[tool-design-comparison.md](tool-design-comparison.md) compares a deliberately bad tool (`src/tools/bad-note.ts`) with `create_note`. The bad tool is never registered, so it is never deployed.

## Known limits

- **One shared notebook:** everyone who connects sees the same notes until sign-in arrives in step 4.
- **KV is eventually consistent:** a new note can take up to about a minute to show in `list_notes` from other locations. `create_note` returns the id, so `get_note` works straight away.
- **Note text is untrusted:** a note holds whatever a user typed, which could include text that tries to instruct the AI. The tools return it as stored data. Defending against this properly is covered in step 16.

## npm audit

`npm audit` reports 4 high warnings. They all come from one bug in `ws` (a WebSocket library) inside `miniflare`, the local Workers simulator that Wrangler and the test plugin use on my machine. The deployed Worker is not affected: `npm audit --omit=dev` finds 0 vulnerabilities. I'm not running `npm audit fix --force`, because its "fix" would downgrade Wrangler and break the build. I'll update when Cloudflare releases a fixed miniflare.

## Run it locally

Run these from `step-02-tool-design/`.

```powershell
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`, with a local simulated KV.

## Test it

```powershell
npm run typecheck
npm test
```

- `npm run typecheck` runs `wrangler types && tsc`.
- `npm test` runs 9 tests inside the Workers runtime: what `tools/list` shows (titles, output schemas, annotations), create, get, list and delete, text summaries that name the note's id, invalid input, missing notes, an unreadable stored note, and 20 notes created at once.

## Deploy it

The KV namespace was created once with:

```powershell
npx wrangler kv namespace create learn-mcp-step-02-notes
```

Its id is in `wrangler.jsonc`. Then:

```powershell
npx wrangler login
npm run deploy
```

The Worker is `learn-mcp-step-02`, so step 01 stays live alongside it.

## Reflection

**Learned:** I learned what makes a good tool and a bad tool, and how a good tool's error message helps the AI recover instead of crashing.

**Hard:** npm showed 4 high warnings. After discussing them with Claude, I found they all come from one ws bug in dev-only tools that does not affect the deployed Worker, so I chose not to force a fix.

**Next on my own:** Start the first PCAO-F course, "Just Delegate It", with Zia Tutor AI.
