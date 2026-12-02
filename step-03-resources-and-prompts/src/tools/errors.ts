/**
 * Tool errors the model can act on.
 *
 * A tool never throws for something the model or user can fix. It returns
 * isError: true with text that says what went wrong and what to do next, so
 * the model can retry differently instead of hitting a dead end.
 *
 * Invalid input never reaches these helpers: the SDK checks every call
 * against the tool's Zod schema first and returns its own isError result
 * naming the field and the rule it broke.
 */

type ToolError = { isError: true; content: [{ type: "text"; text: string }] };

export function toolError(text: string): ToolError {
  return { isError: true, content: [{ type: "text", text }] };
}

export function noteNotFound(id: string, nothingChanged = false): ToolError {
  const changed = nothingChanged ? ", so nothing was deleted" : "";
  return toolError(`No note has the id ${id}${changed}. Call list_notes to find valid ids.`);
}

/**
 * For a failure in Workers KV itself (an outage, a limit, or a stored note in
 * a shape this server can't read). The details go to the Worker's logs, not to
 * the model, because they don't help it and may expose internals.
 */
export function storageFailed(action: string, error: unknown): ToolError {
  console.error(`notes storage failed while trying to ${action}`, error);
  return toolError(
    `Could not ${action} because the notes storage failed. This is a server problem, not a problem with the request. ` +
      "Try once more; if it fails again, tell the user the notes service is unavailable right now.",
  );
}
