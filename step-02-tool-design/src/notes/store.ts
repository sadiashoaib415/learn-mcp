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
 * Until step 4 adds sign-in, every caller shares this one set of notes.
 */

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

const PREFIX = "note:";
const noteKey = (id: string): string => `${PREFIX}${id}`;

/** Returns the note, or null if there is no note with this id. */
export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const value = await kv.get(noteKey(id), "json");
  if (value === null) return null;
  // Check what came back from storage instead of trusting it blindly.
  return noteSchema.parse(value);
}

export async function putNote(kv: KVNamespace, note: Note): Promise<void> {
  const { id, ...metadata } = noteSummarySchema.parse(note);
  await kv.put(noteKey(id), JSON.stringify(note), { metadata });
}

export async function deleteNote(kv: KVNamespace, id: string): Promise<void> {
  await kv.delete(noteKey(id));
}

/** One page of note summaries, plus the cursor for the next page (or null). */
export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list({ prefix: PREFIX, limit, cursor });
  const notes = page.keys.flatMap((key) => {
    const metadata = noteMetadataSchema.safeParse(key.metadata);
    // Skip any entry without valid metadata rather than failing the whole list.
    if (!metadata.success) return [];
    return [{ id: key.name.slice(PREFIX.length), ...metadata.data }];
  });
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
