import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NOTE_KINDS } from "../notes/store";

/**
 * summarize_notes: a prompt the user picks (often from a slash menu).
 *
 * A prompt does nothing by itself and reads no data: it only builds the
 * messages that start the task. The model then does the work with the notes
 * tools, so the summary always uses the notes as they are right now.
 *
 * Prompt arguments arrive as strings, so the "tag" is one of the note kinds.
 */
const argsSchema = z.object({
  tag: z
    .enum(NOTE_KINDS)
    .optional()
    .describe("Only summarize notes of this kind: call, meeting, email, task or other. Leave it out for all notes."),
});

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Summarizes the saved account notes, optionally only one kind (call, meeting, email, task or other).",
      argsSchema,
    },
    ({ tag }) => {
      const scope = tag ? `my "${tag}" notes` : "all my notes";
      const filter = tag ? `Keep only the notes whose kind is "${tag}". ` : "";
      const text =
        `Summarize ${scope}.\n\n` +
        "1. Call list_notes, and call it again with nextCursor until nextCursor is null, so no note is missed. " +
        filter +
        "\n2. Read each note's full text with get_note (or use its attached note://{id} resource if it is already in the conversation).\n" +
        "3. Write a short summary grouped by account or customer: the key points, any action items with dates, and the note id each point comes from.\n" +
        "4. If there are no matching notes, say so plainly. Use only what the notes say: never invent notes, names or dates.";

      return {
        description: `Summary of ${scope}`,
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );
}
