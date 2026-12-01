import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every request carries the protocol version and client capabilities itself,
// because the 2026-07-28 spec has no session or initialize handshake.
const PROTOCOL_VERSION = "2026-07-28";

type GreetResult = {
  content: { type: string; text: string }[];
  structuredContent?: { greeting: string };
  isError?: boolean;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: number;
  result?: GreetResult;
  error?: { code: number; message: string };
};

/** Sends one tools/call request for greet to the Worker's /mcp endpoint. */
async function callGreet(id: number, name: string): Promise<JsonRpcResponse> {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      // The transport requires these to match the body's method and tool name.
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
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

describe("greet under concurrent requests", () => {
  it("answers 20 simultaneous calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person-${i + 1}`);

    // Fire all 20 at once, so the requests overlap inside the same Worker isolate.
    const responses = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    responses.forEach((response, i) => {
      const name = names[i]!;
      expect(response.error).toBeUndefined();
      expect(response.id).toBe(i + 1);
      expect(response.result?.isError).not.toBe(true);

      // Each response names its own caller, and nobody else's.
      const greeting = response.result?.structuredContent?.greeting ?? "";
      expect(greeting).toContain(name);
      expect(response.result?.content[0]?.text).toBe(greeting);
      for (const other of names) {
        // "Person-1" is a prefix of "Person-10", so match the name followed by "!".
        if (other !== name) expect(greeting).not.toContain(`${other}!`);
      }
    });
  });
});
