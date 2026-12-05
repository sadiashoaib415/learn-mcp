import { env } from "cloudflare:workers";
import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

/** The one notify control the notes tools need: "the resource list changed". */
export type ResourceListNotifier = Pick<ServerNotifier, "resourcesChanged">;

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
 *
 * The same notes are reachable all three MCP ways: tools (the model calls
 * them), resources (the app or user attaches them) and a prompt (the user
 * picks it). Every tool and resource asks getCaller (auth/caller.ts) who is
 * calling, and sees only that user's notes in that company.
 */
export function createServer(notify?: ResourceListNotifier): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });

  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES, notify);
  registerDeleteNote(server, env.NOTES, notify);
  registerListCompanyMembers(server, env.AUTH_DB);

  registerNoteResources(server, env.NOTES);
  registerSummarizeNotes(server);

  return server;
}
