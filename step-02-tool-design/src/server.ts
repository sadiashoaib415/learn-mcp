import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

/**
 * The factory createMcpHandler calls for every request.
 *
 * It builds a brand-new McpServer each time, so nothing from one request
 * (arguments, results, caller) can ever be seen by another. Anything that
 * must outlive a request belongs in a store (KV, D1, Neon), never in memory.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
