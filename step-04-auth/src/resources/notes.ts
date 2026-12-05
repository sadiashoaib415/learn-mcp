import {
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  ResourceTemplate,
  type McpServer,
} from "@modelcontextprotocol/server";
import { getCaller, type Caller, type CallerContext } from "../auth/caller";
import { getNote, listNotes, noteIdSchema, type Note } from "../notes/store";

/**
 * The caller for a resource request. Resources have no tool-style error
 * result, so a caller who may not read notes gets a protocol error carrying
 * the same explanation the tools give.
 */
async function requireCaller(ctx: CallerContext): Promise<Caller> {
  const who = await getCaller(ctx);
  if (!who.ok) throw new ProtocolError(ProtocolErrorCode.InvalidRequest, who.error.content[0].text);
  return who.caller;
}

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
      // Only the caller's own notes are listed, so the list depends on who
      // asks: hence cacheScope "private" below.
      list: async (ctx) => {
        const { notes } = await listNotes(kv, await requireCaller(ctx), LIST_LIMIT);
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
      // ttlMs 0: notes can change at any moment. private: the notes depend on
      // who is asking, so no shared cache may hand them to someone else.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, variables, ctx) => {
      const caller = await requireCaller(ctx);

      // A malformed id can't name a note, so it is "not found" too (-32602 with
      // data.uri), never an empty contents array, which the spec forbids.
      const id = noteIdSchema.safeParse(variables.id);
      if (!id.success) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}: the id must be a note id (a UUID).`);

      // Someone else's note is "not found": it isn't among this caller's notes.
      let note: Note | null;
      try {
        note = await getNote(kv, caller, id.data);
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
