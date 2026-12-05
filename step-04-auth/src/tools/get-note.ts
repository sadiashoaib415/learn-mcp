import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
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
        "Returns one of the user's own account notes in full, including its text, by its id. " +
        "Use it when the user wants to read or quote a specific note. " +
        "It needs the exact id and does not find notes by title or content: if you don't have the id, call list_notes first. " +
        "It can't read notes saved by other people.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }, ctx) => {
      const who = await getCaller(ctx);
      if (!who.ok) return who.error;

      let note: Note | null;
      try {
        note = await getNote(kv, who.caller, id);
      } catch (error) {
        return storageFailed("read the note", error);
      }
      // Someone else's note id is "not found" too: it isn't in this user's notes.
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
