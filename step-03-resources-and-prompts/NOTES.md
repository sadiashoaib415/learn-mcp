https://learn-mcp-step-03.sawan-41506.workers.dev/mcp

# Step 03 notes: resources and prompts

## 1. Watching the list-changed notification

When `create_note` or `delete_note` succeeds, the server sends
`notifications/resources/list_changed`. That tells clients "the list of note resources
changed, fetch it again".

**How to watch it.** Start the server with `npm run dev`. It listens on
`http://localhost:8787`. Then open two Git Bash windows.

Window 1 holds a `subscriptions/listen` stream open. Leave it running:

```bash
curl -N -X POST http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'mcp-method: subscriptions/listen' \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Window 2 creates a note while window 1 is still open:

```bash
curl -X POST http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'mcp-method: tools/call' \
  -H 'mcp-name: create_note' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Ping","body":"Notification check"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Window 1 first prints `notifications/subscriptions/acknowledged`. After the create, it
prints `notifications/resources/list_changed`. Both messages carry the same
`subscriptionId` (1, the `id` of the listen request). Press Ctrl+C in window 1 to close
the stream.

**Who receives it.** The 2026-07-28 spec has no sessions. A client hears notifications
only while it keeps a `subscriptions/listen` stream open. The handler created in
`src/index.ts` keeps those open streams in the memory of one Worker copy (an "isolate"),
and `mcpHandler.notify` sends only to them. If Cloudflare runs the create on a different
Worker copy than the stream, or the client has no open stream, the client hears nothing.

**Why that's fine for this step.** The notification is only a hint to fetch the list
again, so nothing breaks without it. Resource results are sent with `ttlMs: 0`, so a
client re-reads the list anyway, and the notes stay safe in KV either way. To reach every
client on every Worker copy you need shared state, such as Durable Objects (step 11) or
Events (step 15).

**Why there's no automated test.** I wrote a Vitest test for this, but it can't work in
the Workers test pool. There, every request runs inside the test's own request context,
and Workers won't let one request write to a stream that belongs to another request
("Cannot perform I/O on behalf of a different request"). So I checked it by hand with
the two curl commands above against `npm run dev`, and the notification arrived.

## 2. Why prompts are rarely used, and how a skill differs

MCP prompts are still in the spec, but few servers use them:

- **The user has to find and pick them**, usually from a slash menu or attach menu.
  Many users never look there.
- **Clients show them differently, or not at all.** Something that works in one app
  can be missing in another.
- **They are a fixed message.** The model can't choose to use one when it would help.

A **skill served over MCP** (step 10) is packaged know-how (instructions, plus optional
files) that the server publishes as a `skill://` resource.

| | MCP prompt | Skill over MCP |
|---|---|---|
| Who picks it | The user, by hand | The model, when the task needs it |
| When it loads | The full text, as soon as the user picks it | Only a short name and description up front; the full instructions load when needed ("progressive disclosure") |
| Across clients | Depends on each client showing a prompt menu | Doesn't need any special menu, because it is built on resources, which the model reads |

So a skill helps every user without them having to know it exists. It also keeps the
model's context small until the skill is needed. Skills over MCP is still a Beta
extension: client support is spreading but not everywhere yet. Check the client support
matrix in step 10.

## 3. Tool, resource or prompt?

| Feature | Primitive | Why |
|---|---|---|
| `list_notes` | Tool | The model decides when to look, and it chooses the paging parameters (`limit`, `cursor`). |
| `get_note` | Tool | The model fetches a note in the middle of a task, by an id it found itself. |
| `create_note` | Tool | It changes data. Only tools may have side effects. |
| `delete_note` | Tool | It changes data and can't be undone. `destructiveHint: true` lets the host ask the user first. |
| `note://{id}` | Resource | Read-only data at a fixed address. The user or app chooses to attach it, for example "use this note". |
| `summarize_notes` | Prompt | A task the user starts on purpose, with an optional argument. It only builds a message; the work is done by the tools. |

**Suggestions:**

- `get_note` and `note://{id}` return the same data. That's on purpose for this step: the
  model controls one and the user controls the other. Keep both.
- `summarize_notes` is the feature to move later. From step 10 it fits better as a skill
  (for example "weekly notes summary"), so the model can use it without the user finding
  a menu.
- Nothing should move the other way: every action that writes data is already a tool.

## 4. The prompt's `tag` argument

`summarize_notes` has an optional `tag` argument. Notes have no free-form tags yet, so
`tag` filters on the note's **kind**: `call`, `meeting`, `email`, `task` or `other`.
Any other value is rejected with error `-32602`. This kept the note schema and the
step 2 tools unchanged. If notes get real tags later, the argument can switch to filter
on those.

## 5. Tested in clients

**Claude:**

- **Prompt.** `summarize_notes` appeared in the **+ → Plugins** menu. When I ran it,
  Claude called `list_notes`, cited the note id and invented nothing. See `claude.png`.
- **Resource.** I attached the note "Karachi Foods call" as a `note://` resource, and
  Claude read it with `resources/read`. See `claude-resource.png`.

**ChatGPT:** Tested in ChatGPT (free plan): asked what my Karachi Foods call note says; it called list_notes then get_note, recovered by itself after its first attempt failed, and showed the note's text. It added a date ("Friday, 4 December") that the note does not contain, while Claude said the note gives no date. ChatGPT showed tools only; I did not find the summarize_notes prompt or note resources in its menus. (chatgpt-tools.png; chatgpt.png is the MCP Inspector)

**MCP Inspector:** the Resources tab read the "Karachi Foods call" note at
`note://45e0609e-6702-4d94-baa3-75762cb53aab` as `text/markdown`. See `chatgpt.png`.

## Reflection

**Learned:** The difference between a tool, a resource and a prompt is who chooses them: the model chooses tools, the user or app chooses resources, and the user chooses prompts.

**Hard:** Finding the note as a resource and attaching it in Claude was tricky. I found my prompt and the note in Claude's + → Plugins menu, and checked the resource in the MCP Inspector too.

**Next on my own:** Build a small read-only MCP resource in TypeScript by myself, using the MCP Resources page of the official MCP documentation.
