import type { McpServer } from "@modelcontextprotocol/server";
import type { ResourceListNotifier } from "../server";
import { z } from "zod";
import { getCaller } from "../auth/caller";
import { BODY_MAX, NOTE_KINDS, TITLE_MAX, noteSchema, putNote, type Note } from "../notes/store";
import { storageFailed } from "./errors";

const inputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(TITLE_MAX)
    .describe(`A short title, up to ${TITLE_MAX} characters, for example "Call with Ali at Karachi Foods".`),
  body: z
    .string()
    .trim()
    .min(1)
    .max(BODY_MAX)
    .describe(`The note text, up to ${BODY_MAX} characters, for example "Wants a price list by Friday."`),
  kind: z
    .enum(NOTE_KINDS)
    .default("other")
    .describe("What the note records: call, meeting, email, task or other. Defaults to other."),
});

export function registerCreateNote(server: McpServer, kv: KVNamespace, notify?: ResourceListNotifier): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Saves a new account note with a title, text and kind, and returns it with its new id. " +
        "Use it when the user asks to write down, save or remember something about a customer or account. " +
        "It always creates a new note: it does not edit an existing note (there is no update tool) and does not check for duplicates. " +
        "The note is private to the user, in the company they connected with.",
      inputSchema,
      outputSchema: noteSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Calling it twice creates two notes.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, kind }, ctx) => {
      const who = await getCaller(ctx);
      if (!who.ok) return who.error;

      const note: Note = {
        id: crypto.randomUUID(),
        title,
        body,
        kind,
        createdAt: new Date().toISOString(),
      };
      try {
        await putNote(kv, who.caller, note);
      } catch (error) {
        return storageFailed("save the note", error);
      }
      // A new note is a new note:// resource, so tell listening clients to
      // re-list. The notification carries no data, only "re-list": each client
      // then lists with its own token and sees only its own notes.
      notify?.resourcesChanged();

      return {
        content: [{ type: "text", text: `Created note "${note.title}" (${note.kind}) with id ${note.id}.` }],
        structuredContent: note,
      };
    },
  );
}
