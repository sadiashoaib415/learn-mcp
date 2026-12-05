import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { noteKey, notesPrefix } from "../src/notes/store";
import { connectNewUser, type Connection } from "./oauth";

// /mcp needs an access token now, so these tests connect one user through the
// real OAuth flow first and send that token with every request. Everything
// here is that one user's notes; tenant-isolation.test.ts covers the others.
let user: Connection;
let token = "";
beforeAll(async () => {
  user = await connectNewUser();
  ({ token } = user);
});

// Every request carries the protocol version and client capabilities itself,
// because the 2026-07-28 spec has no session or initialize handshake.
const PROTOCOL_VERSION = "2026-07-28";

type ToolResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: number;
  result?: ToolResult;
  error?: { code: number; message: string };
};

type NoteOut = { id: string; title: string; body: string; kind: string; createdAt: string };
type ListOut = { notes: { id: string; title: string; kind: string }[]; nextCursor: string | null };

let nextId = 1;

type ToolInfo = {
  name: string;
  title?: string;
  outputSchema?: { type: string; properties?: Record<string, unknown> };
  annotations?: Record<string, boolean>;
};

/** Sends one JSON-RPC request to the Worker's /mcp endpoint. */
async function rpc(method: string, params: Record<string, unknown>, toolName?: string): Promise<Response> {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      authorization: `Bearer ${token}`,
      // The transport requires these to match the body's method and tool name.
      "mcp-method": method,
      ...(toolName ? { "mcp-name": toolName } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  return response;
}

/** Sends one tools/call request. */
async function callTool(name: string, args: Record<string, unknown>): Promise<JsonRpcResponse> {
  return parseBody(await rpc("tools/call", { name, arguments: args }, name));
}

/** Returns the tool list exactly as a client such as Claude or ChatGPT sees it. */
async function listTools(): Promise<ToolInfo[]> {
  const body = (await parseBody(await rpc("tools/list", {}))) as unknown as { result: { tools: ToolInfo[] } };
  return body.result.tools;
}

/** The server may answer with plain JSON or a one-message SSE stream. */
async function parseBody(response: Response): Promise<JsonRpcResponse> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return JSON.parse(text) as JsonRpcResponse;
  }
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .find((line) => line.length > 0);
  if (data === undefined) throw new Error(`No data in SSE response: ${text}`);
  return JSON.parse(data) as JsonRpcResponse;
}

/** Calls a tool that must succeed and returns its structured content. */
async function callOk<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const response = await callTool(name, args);
  expect(response.error).toBeUndefined();
  expect(response.result?.isError).not.toBe(true);
  return response.result?.structuredContent as T;
}

/** The text of a tool error result. */
function errorText(response: JsonRpcResponse): string {
  return response.result?.content[0]?.text ?? "";
}

describe("what clients see in tools/list", () => {
  it("advertises the notes tools and the admin tool with titles, output schemas and annotations", async () => {
    const tools = Object.fromEntries((await listTools()).map((tool) => [tool.name, tool]));
    expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);

    // Hosts read these hints to decide when to ask the user before a call.
    const expected = {
      list_notes: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      get_note: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      create_note: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      delete_note: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      list_company_members: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    };
    for (const [name, annotations] of Object.entries(expected)) {
      const tool = tools[name];
      expect(tool?.title, name).toBeTruthy();
      expect(tool?.annotations, name).toMatchObject(annotations);
      expect(tool?.outputSchema?.type, name).toBe("object");
    }
  });
});

describe("notes tools", () => {
  it("every successful result has a text summary that matches its structured content", async () => {
    const created = await callTool("create_note", { title: "Pricing call", body: "Asked for a 5% discount." });
    const id = (created.result?.structuredContent as NoteOut).id;
    const results = [
      created,
      await callTool("get_note", { id }),
      await callTool("list_notes", { limit: 50 }),
      await callTool("delete_note", { id }),
    ];
    for (const response of results) {
      expect(response.result?.isError).not.toBe(true);
      expect(response.result?.structuredContent).toBeTypeOf("object");
      const text = response.result?.content[0]?.text ?? "";
      expect(text.length).toBeGreaterThan(0);
      // The summary names the note, so a text-only client still sees which one.
      expect(text).toContain(id);
    }
  });

  it("create, get, list and delete a note", async () => {
    const created = await callOk<NoteOut>("create_note", {
      title: "Call with Ali at Karachi Foods",
      body: "Wants a price list by Friday.",
      kind: "call",
    });
    expect(created.title).toBe("Call with Ali at Karachi Foods");
    expect(created.kind).toBe("call");

    const fetched = await callOk<NoteOut>("get_note", { id: created.id });
    expect(fetched).toEqual(created);

    const listed = await callOk<ListOut>("list_notes", { limit: 50 });
    expect(listed.notes.map((n) => n.id)).toContain(created.id);

    const deleted = await callOk<{ id: string; deleted: boolean }>("delete_note", { id: created.id });
    expect(deleted).toMatchObject({ id: created.id, deleted: true });

    // Once deleted, reading it again gives a recoverable error that points to list_notes.
    const missing = await callTool("get_note", { id: created.id });
    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content[0]?.text).toContain("list_notes");
  });

  it("defaults kind to other", async () => {
    const created = await callOk<NoteOut>("create_note", { title: "Reminder", body: "Send the catalogue." });
    expect(created.kind).toBe("other");
  });

  it("refuses a note id that is not a UUID, and says where valid ids come from", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const response = await callTool(tool, { id: "note-1" });
      expect(response.result?.isError, tool).toBe(true);
      expect(errorText(response), tool).toContain("from list_notes or create_note");
    }
  });

  it("refuses input outside the schema with a tool error naming the field", async () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ["create_note", { title: "", body: "x" }, "title"],
      ["create_note", { title: "x".repeat(121), body: "x" }, "title"],
      ["create_note", { title: "x", body: "x".repeat(2001) }, "body"],
      ["create_note", { title: "x", body: "x", kind: "lunch" }, "kind"],
      ["list_notes", { limit: 500 }, "limit"],
      ["delete_note", {}, "id"],
    ];
    for (const [tool, args, field] of cases) {
      const response = await callTool(tool, args);
      // A tool error (not a protocol error), so the model sees it and can retry.
      expect(response.error, `${tool} ${field}`).toBeUndefined();
      expect(response.result?.isError, `${tool} ${field}`).toBe(true);
      expect(errorText(response), `${tool} ${field}`).toContain(field);
    }
  });

  it("returns a storage error, not a crash, when a stored note can't be read", async () => {
    const id = crypto.randomUUID();
    await env.NOTES.put(noteKey(user, id), "this is not JSON");

    for (const tool of ["get_note", "delete_note"]) {
      const response = await callTool(tool, { id });
      expect(response.error, tool).toBeUndefined();
      expect(response.result?.isError, tool).toBe(true);
      expect(errorText(response), tool).toContain("notes storage failed");
      // Internals (the parser's message) stay in the logs, not in the reply.
      expect(errorText(response), tool).not.toContain("JSON");
    }
  });

  it("deleting a note that does not exist says nothing was deleted", async () => {
    const response = await callTool("delete_note", { id: crypto.randomUUID() });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("nothing was deleted");
  });

  it("keeps every note from 20 simultaneous creates", async () => {
    // Fire all 20 at once, so the requests overlap inside the same Worker isolate.
    const created = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        callOk<NoteOut>("create_note", { title: `Note ${i + 1}`, body: `Body ${i + 1}`, kind: "task" }),
      ),
    );

    // Each note comes back from KV with its own text, and nobody else's.
    for (const note of created) {
      const fetched = await callOk<NoteOut>("get_note", { id: note.id });
      expect(fetched).toEqual(note);
    }
  });
});

/** Sends any request and returns its JSON-RPC result or error. */
async function request<T>(
  method: string,
  params: Record<string, unknown>,
  mcpName?: string,
): Promise<{ result?: T; error?: { code: number; message: string; data?: unknown } }> {
  return (await parseBody(await rpc(method, params, mcpName))) as unknown as {
    result?: T;
    error?: { code: number; message: string; data?: unknown };
  };
}

type ResourceInfo = { uri: string; name: string; title?: string; mimeType?: string };
type ReadResult = { contents: { uri: string; mimeType?: string; text?: string }[] };
type PromptInfo = { name: string; title?: string; arguments?: { name: string; required?: boolean }[] };
type PromptResult = { messages: { role: string; content: { type: string; text: string } }[] };

// The resources list-changed notification is checked by hand with two curl
// commands against `npm run dev`, not here: in this test pool every request
// runs inside the test's own request context, and Workers refuses to let one
// request write to a stream that belongs to another, so a listen stream can't
// receive another request's notification in a test (it works in wrangler dev).

/** Empties this user's notes in the local test KV, so a list shows only what this test created. */
async function clearNotes(): Promise<void> {
  const page = await env.NOTES.list({ prefix: notesPrefix(user) });
  await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
}

describe("notes as resources", () => {
  it("advertises the note://{id} resource template", async () => {
    const { result } = await request<{ resourceTemplates: { uriTemplate: string; mimeType?: string }[] }>(
      "resources/templates/list",
      {},
    );
    expect(result?.resourceTemplates).toContainEqual(
      expect.objectContaining({ uriTemplate: "note://{id}", mimeType: "text/markdown" }),
    );
  });

  it("lists a new note as a resource, and stops listing it once deleted", async () => {
    await clearNotes();
    const note = await callOk<NoteOut>("create_note", { title: "Visit plan", body: "See Lahore Mart on Monday.", kind: "task" });

    const listed = await request<{ resources: ResourceInfo[] }>("resources/list", {});
    expect(listed.result?.resources).toContainEqual(
      expect.objectContaining({ uri: `note://${note.id}`, title: "Visit plan", mimeType: "text/markdown" }),
    );

    await callOk("delete_note", { id: note.id });
    const after = await request<{ resources: ResourceInfo[] }>("resources/list", {});
    expect(after.result?.resources.map((r) => r.uri)).not.toContain(`note://${note.id}`);
  });

  it("reads a note's full text as markdown", async () => {
    const note = await callOk<NoteOut>("create_note", { title: "Price list", body: "Send the 2027 price list by Friday.", kind: "email" });
    const uri = `note://${note.id}`;

    const { result, error } = await request<ReadResult>("resources/read", { uri }, uri);
    expect(error).toBeUndefined();
    expect(result?.contents).toHaveLength(1);
    expect(result?.contents[0]).toMatchObject({ uri, mimeType: "text/markdown" });
    expect(result?.contents[0]?.text).toContain("# Price list");
    expect(result?.contents[0]?.text).toContain("Send the 2027 price list by Friday.");
  });

  it("answers -32602 with the uri for a missing note or a malformed id, never empty contents", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://not-a-uuid"]) {
      const { result, error } = await request<ReadResult>("resources/read", { uri }, uri);
      expect(result, uri).toBeUndefined();
      expect(error?.code, uri).toBe(-32602);
      expect(error?.data, uri).toEqual({ uri });
    }
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const { result } = await request<{ prompts: PromptInfo[] }>("prompts/list", {});
    const prompt = result?.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.title).toBeTruthy();
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("builds one user message that points the model at the notes tools", async () => {
    for (const args of [{}, { tag: "meeting" }]) {
      const { result, error } = await request<PromptResult>(
        "prompts/get",
        { name: "summarize_notes", arguments: args },
        "summarize_notes",
      );
      expect(error).toBeUndefined();
      expect(result?.messages).toHaveLength(1);
      const message = result?.messages[0];
      expect(message?.role).toBe("user");
      expect(message?.content.text).toContain("list_notes");
      expect(message?.content.text).toContain("get_note");
      if ("tag" in args) expect(message?.content.text).toContain('"meeting"');
    }
  });

  it("rejects a tag that is not a note kind", async () => {
    const { error } = await request<PromptResult>(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "birthday" } },
      "summarize_notes",
    );
    expect(error?.code).toBe(-32602);
  });
});
