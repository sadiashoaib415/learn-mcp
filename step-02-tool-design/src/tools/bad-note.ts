/**
 * ⚠️ A DELIBERATELY BAD TOOL, for comparison only. See ../../tool-design-comparison.md.
 *
 * It does the same job as create_note, designed badly on purpose. It is NOT
 * registered in src/server.ts, so Wrangler never bundles or deploys it (the
 * bundle only contains code reachable from src/index.ts). Don't register it.
 *
 * Everything wrong here is intentional:
 * - a vague name ("note": create? read? delete?)
 * - no title, no description, no annotations, no output schema
 * - a loose schema: free-form strings, no limits, no enum, nothing described
 * - a bare "ok" result with no id, and a thrown error on failure
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  data: z.string(),
  type: z.string().optional(),
});

export function registerBadNote(server: McpServer, kv: KVNamespace): void {
  server.registerTool("note", { inputSchema }, async ({ data, type }) => {
    // A separate "bad:" prefix, so even a mistaken registration could never
    // write into the real notes that list_notes reads.
    await kv.put(`bad:${Date.now()}`, JSON.stringify({ data, type }));
    return { content: [{ type: "text", text: "ok" }] };
  });
}
