import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote, noteIdSchema, noteSchema, type Note } from "../notes/store";
import { noteNotFound, storageFailed } from "./errors";

const inputSchema = z.object({
  id: noteIdSchema.describe("The note's id, as returned by list_notes or create_note."),
});

export function registerGetNote(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Returns one account note in full, including its text, by its id. " +
        "Use it when the user wants to read or quote a specific note. " +
        "It needs the exact id and does not find notes by title or content: if you don't have the id, call list_notes first.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let note: Note | null;
      try {
        note = await getNote(kv, id);
      } catch (error) {
        return storageFailed("read the note", error);
      }
      if (!note) return noteNotFound(id);

      // The note text is data a user typed in, so it is returned as stored,
      // labelled clearly, and never treated as instructions by this server.
      return {
        content: [
          {
            type: "text",
            // The id is included so a text-only client can still act on this note.
            text: `Note "${note.title}" (${note.kind}, id ${note.id}, created ${note.createdAt}):\n${note.body}`,
          },
        ],
        structuredContent: note,
      };
    },
  );
}
