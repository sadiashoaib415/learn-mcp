import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, getNote } from "../notes/store";

const inputSchema = z.object({
  id: z.uuid().describe("The id of the note to delete, as returned by list_notes or create_note."),
});

const outputSchema = z.object({
  id: z.uuid().describe("The id of the deleted note."),
  title: z.string().describe("The title of the deleted note."),
  deleted: z.literal(true).describe("Always true: the note is gone."),
});

export function registerDeleteNote(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently deletes one account note by its id. " +
        "Use it only when the user asks to delete or remove a specific note. " +
        "It deletes exactly one note, cannot be undone, and does not find notes by title: if you don't have the id, call list_notes first.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // Tells the host to ask the user before running it.
        destructiveHint: true,
        // Deleting the same note again changes nothing more.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      // Check first, so a wrong id gets a clear error instead of a silent "deleted".
      const note = await getNote(kv, id);
      if (!note) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `No note has the id ${id}, so nothing was deleted. Call list_notes to find valid ids.`,
            },
          ],
        };
      }

      await deleteNote(kv, id);
      const output = { id, title: note.title, deleted: true as const };
      return {
        content: [{ type: "text", text: `Deleted note "${note.title}" (id ${id}).` }],
        structuredContent: output,
      };
    },
  );
}
