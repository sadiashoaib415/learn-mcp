import { z } from "zod";

/**
 * Notes storage in Workers KV.
 *
 * Why KV and not a Map in memory: Cloudflare runs many copies (isolates) of
 * this Worker in many locations, starts and stops them whenever it likes, and
 * two calls from the same chat can reach different copies. A note kept in
 * memory would be visible only to the copy that created it, and would vanish
 * when that copy is stopped or the Worker is redeployed. KV is one store that
 * every copy reads.
 *
 * KV is eventually consistent: a change can take up to a minute to reach other
 * locations. That is fine for notes; business data moves to Postgres in step 5.
 *
 * Every note belongs to one user in one company. Its key starts with both:
 *
 *   org:<orgId>:user:<userId>:note:<noteId>
 *
 * and every read, list and delete builds its key from the caller (the verified
 * token's company and user, see auth/caller.ts), never from tool input. So a
 * note id from someone else simply isn't found: another user, in this company
 * or any other, can't read, list or delete it, and can't even tell it exists.
 * The same person in two companies has two separate sets of notes.
 */

/** Whose notes: the verified company and user, from getCaller. */
export type NoteOwner = { orgId: string; userId: string };

export const NOTE_KINDS = ["call", "meeting", "email", "task", "other"] as const;

// Limits shared by the tool schemas and the stored-data check.
export const TITLE_MAX = 120;
export const BODY_MAX = 2000;

// The error text is what the model sees when it passes a wrong id, so it
// says where a valid one comes from instead of just "Invalid UUID".
export const noteIdSchema = z.uuid({
  error: "must be a note id (a UUID) from list_notes or create_note, not a title or number",
});

export const noteSchema = z.object({
  id: noteIdSchema.describe("The note's id. Pass it to get_note or delete_note."),
  title: z.string().max(TITLE_MAX).describe("A short title for the note."),
  body: z.string().max(BODY_MAX).describe("The full text of the note, exactly as it was saved."),
  kind: z.enum(NOTE_KINDS).describe("What the note records: a call, meeting, email, task or other."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 format (UTC)."),
});
export type Note = z.infer<typeof noteSchema>;

// The fields list_notes shows for each note. Stored as KV metadata (well under
// KV's 1,024-byte limit), so a list needs one KV call instead of one per note.
export const noteSummarySchema = noteSchema.pick({ id: true, title: true, kind: true, createdAt: true });
export type NoteSummary = z.infer<typeof noteSummarySchema>;
const noteMetadataSchema = noteSummarySchema.omit({ id: true });

/**
 * The one place a notes key is built. The owner's ids come from the verified
 * token and D1, so they never contain ":", and the note id is a UUID, so one
 * owner's prefix can never be the start of another owner's.
 */
export const notesPrefix = (owner: NoteOwner): string => `org:${owner.orgId}:user:${owner.userId}:note:`;
export const noteKey = (owner: NoteOwner, id: string): string => `${notesPrefix(owner)}${id}`;

/** Returns the owner's note, or null if they have no note with this id. */
export async function getNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<Note | null> {
  const value = await kv.get(noteKey(owner, id), "json");
  if (value === null) return null;
  // Check what came back from storage instead of trusting it blindly.
  return noteSchema.parse(value);
}

export async function putNote(kv: KVNamespace, owner: NoteOwner, note: Note): Promise<void> {
  const { id, ...metadata } = noteSummarySchema.parse(note);
  await kv.put(noteKey(owner, id), JSON.stringify(note), { metadata });
}

export async function deleteNote(kv: KVNamespace, owner: NoteOwner, id: string): Promise<void> {
  await kv.delete(noteKey(owner, id));
}

/** One page of the owner's note summaries, plus the cursor for the next page (or null). */
export async function listNotes(
  kv: KVNamespace,
  owner: NoteOwner,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  // Listing only this prefix is what keeps everyone else's notes out.
  const prefix = notesPrefix(owner);
  const page = await kv.list({ prefix, limit, cursor });
  const notes = page.keys.flatMap((key) => {
    const metadata = noteMetadataSchema.safeParse(key.metadata);
    // Skip any entry without valid metadata rather than failing the whole list.
    if (!metadata.success) return [];
    return [{ id: key.name.slice(prefix.length), ...metadata.data }];
  });
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
