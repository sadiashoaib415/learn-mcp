import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import { getNote, listNotes, noteIdSchema, type Note } from "../notes/store";

/**
 * Each note as a resource at note://{id}.
 *
 * A resource is read, never called: the host app (or the user, through a
 * picker or @-mention) decides which notes to attach to the chat. That is the
 * difference from get_note, which the model decides to call. Same data,
 * different person in control.
 */

const MIME_TYPE = "text/markdown";

// resources/list shows the first page only. The SDK's list callback gets no
// cursor, and a long list is not useful in a picker anyway; list_notes is the
// paged way to browse every note.
const LIST_LIMIT = 50;

export const noteUri = (id: string): string => `note://${id}`;

/** The note as the markdown text a host attaches to the conversation. */
function noteAsMarkdown(note: Note): string {
  return `# ${note.title}\n\n_${note.kind} note, created ${note.createdAt}, id ${note.id}_\n\n${note.body}\n`;
}

export function registerNoteResources(server: McpServer, kv: KVNamespace): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(kv, LIST_LIMIT);
        return {
          resources: notes.map((note) => ({
            uri: noteUri(note.id),
            name: note.id,
            title: note.title,
            description: `${note.kind} note, created ${note.createdAt}`,
            mimeType: MIME_TYPE,
          })),
        };
      },
    }),
    {
      title: "Account note",
      description:
        "One saved account note (title, kind, creation time and full text) as markdown. " +
        "Attach it to give the conversation that note's exact text.",
      mimeType: MIME_TYPE,
      // ttlMs 0: notes can change at any moment. private: from step 4 the notes
      // depend on who is asking, so no shared cache may hand them to someone else.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, variables) => {
      // A malformed id can't name a note, so it is "not found" too (-32602 with
      // data.uri), never an empty contents array, which the spec forbids.
      const id = noteIdSchema.safeParse(variables.id);
      if (!id.success) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}: the id must be a note id (a UUID).`);

      let note: Note | null;
      try {
        note = await getNote(kv, id.data);
      } catch (error) {
        // Storage details go to the logs, not to the client.
        console.error("notes storage failed while reading a note resource", error);
        throw new ProtocolError(ProtocolErrorCode.InternalError, "The notes storage failed. Try again shortly.");
      }
      if (!note) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. List the resources to find valid notes.`);

      return { contents: [{ uri: uri.href, mimeType: MIME_TYPE, text: noteAsMarkdown(note) }] };
    },
  );
}
