import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

/**
 * The factory createMcpHandler calls for every request.
 *
 * It builds a brand-new McpServer each time, so nothing from one request
 * (arguments, results, caller) can ever be seen by another. Anything that
 * must outlive a request belongs in a store (KV, D1, Neon), never in memory:
 * here the notes live in the NOTES KV namespace.
 *
 * The factory is not given the Worker's env, so the KV binding comes from
 * the "cloudflare:workers" module and is handed to each tool.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0" });

  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES);
  registerDeleteNote(server, env.NOTES);

  return server;
}
