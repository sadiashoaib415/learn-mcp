import type { McpServer } from "@modelcontextprotocol/server";
import type { ResourceListNotifier } from "../server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { deleteNote, getNote, noteIdSchema, type Note } from "../notes/store";
import { noteNotFound, storageFailed } from "./errors";

const inputSchema = z.object({
  id: noteIdSchema.describe("The id of the note to delete, as returned by list_notes or create_note."),
});

const outputSchema = z.object({
  id: noteIdSchema.describe("The id of the deleted note."),
  title: z.string().describe("The title of the deleted note."),
  deleted: z.literal(true).describe("Always true: the note is gone."),
});

export function registerDeleteNote(server: McpServer, kv: KVNamespace, notify?: ResourceListNotifier): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently deletes one account note by its id. " +
        "Use it only when the user asks to delete or remove a specific note. " +
        "It deletes exactly one note, cannot be undone, and does not find notes by title: if you don't have the id, call list_notes first. " +
        "It can only delete the user's own notes.",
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
    async ({ id }, ctx) => {
      const who = await getCaller(ctx);
      if (!who.ok) return who.error;

      // Check first, so a wrong id (or someone else's) gets a clear error
      // instead of a silent "deleted".
      let note: Note | null;
      try {
        note = await getNote(kv, who.caller, id);
      } catch (error) {
        return storageFailed("delete the note", error);
      }
      if (!note) return noteNotFound(id, true);

      try {
        await deleteNote(kv, who.caller, id);
      } catch (error) {
        return storageFailed("delete the note", error);
      }
      // Its note:// resource is gone, so tell listening clients to re-list.
      notify?.resourcesChanged();
      const output = { id, title: note.title, deleted: true as const };
      return {
        content: [{ type: "text", text: `Deleted note "${note.title}" (id ${id}).` }],
        structuredContent: output,
      };
    },
  );
}
