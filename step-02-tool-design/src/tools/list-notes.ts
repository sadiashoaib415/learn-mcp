import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listNotes, noteSummarySchema } from "../notes/store";

const inputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("How many notes to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .optional()
    .describe("The nextCursor from a previous list_notes result, to get the next page. Leave it out for the first page."),
});

const outputSchema = z.object({
  notes: z.array(noteSummarySchema).describe("One page of notes: id, title, kind and creation time, without the text."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to get the next page, or null when there are no more notes."),
});

export function registerListNotes(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Lists saved account notes, one page at a time: each note's id, title, kind and creation time. " +
        "Use it when the user wants to see which notes exist, or to find a note's id before reading or deleting it. " +
        "It does not return the note text (use get_note for that), does not search inside notes, and does not sort by date. " +
        "A note created in the last minute may not appear yet.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      let output: z.infer<typeof outputSchema>;
      try {
        output = await listNotes(kv, limit, cursor);
      } catch {
        // KV rejects a cursor it did not issue. Say how to recover.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not list notes with that cursor. Call list_notes again without a cursor to start from the first page.",
            },
          ],
        };
      }

      const lines = output.notes.map((note) => `- ${note.title} (${note.kind}, id ${note.id})`);
      const more = output.nextCursor ? "\nMore notes exist: call list_notes again with the nextCursor." : "";
      const text =
        output.notes.length === 0 ? "No notes found." : `${output.notes.length} note(s):\n${lines.join("\n")}${more}`;

      return { content: [{ type: "text", text }], structuredContent: output };
    },
  );
}
