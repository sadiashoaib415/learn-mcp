import { expect } from "vitest";
import { call } from "./oauth";

/**
 * A tiny MCP client for tests: sends JSON-RPC requests to /mcp with one
 * user's access token, the way Claude or ChatGPT would after connecting.
 */

const PROTOCOL_VERSION = "2026-07-28";

export type ToolResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type RpcResponse<T> = { result?: T; error?: { code: number; message: string; data?: unknown } };

let nextId = 1;

/** The server may answer with plain JSON or a one-message SSE stream. */
async function parseBody<T>(response: Response): Promise<RpcResponse<T>> {
  const text = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) return JSON.parse(text) as RpcResponse<T>;
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .find((line) => line.length > 0);
  if (data === undefined) throw new Error(`No data in SSE response: ${text}`);
  return JSON.parse(data) as RpcResponse<T>;
}

export function clientFor(token: string) {
  async function request<T>(method: string, params: Record<string, unknown>, mcpName?: string): Promise<RpcResponse<T>> {
    const response = await call("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        authorization: `Bearer ${token}`,
        "mcp-method": method,
        ...(mcpName ? { "mcp-name": mcpName } : {}),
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
    return parseBody<T>(response);
  }

  /** Calls a tool and returns its result (which may be a tool error). */
  async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const { result, error } = await request<ToolResult>("tools/call", { name, arguments: args }, name);
    expect(error, `${name} protocol error`).toBeUndefined();
    return result as ToolResult;
  }

  /** Calls a tool that must succeed and returns its structured content. */
  async function callOk<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const result = await callTool(name, args);
    expect(result.isError, `${name}: ${result.content[0]?.text}`).not.toBe(true);
    return result.structuredContent as T;
  }

  return { request, callTool, callOk };
}

/** The text of a tool result. */
export const textOf = (result: ToolResult): string => result.content[0]?.text ?? "";
