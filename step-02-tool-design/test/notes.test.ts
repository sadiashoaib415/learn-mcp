import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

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

/** Sends one tools/call request to the Worker's /mcp endpoint. */
async function callTool(name: string, args: Record<string, unknown>): Promise<JsonRpcResponse> {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      // The transport requires these to match the body's method and tool name.
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  return parseBody(response);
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

/** True when a call was refused, as a tool error or a protocol error. */
function wasRefused(response: JsonRpcResponse): boolean {
  return response.error !== undefined || response.result?.isError === true;
}

describe("notes tools", () => {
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

  it("refuses a note id that is not a UUID", async () => {
    expect(wasRefused(await callTool("get_note", { id: "note-1" }))).toBe(true);
  });

  it("refuses input outside the schema", async () => {
    expect(wasRefused(await callTool("create_note", { title: "", body: "x" }))).toBe(true);
    expect(wasRefused(await callTool("create_note", { title: "x".repeat(121), body: "x" }))).toBe(true);
    expect(wasRefused(await callTool("create_note", { title: "x", body: "x", kind: "lunch" }))).toBe(true);
    expect(wasRefused(await callTool("list_notes", { limit: 500 }))).toBe(true);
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
