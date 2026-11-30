import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Optional IANA time zone name, for example \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Defaults to UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA time zone used."),
  iso: z.string().describe("The current instant in ISO 8601 format (UTC)."),
  formatted: z.string().describe("The current date and time in that time zone, readable by a person."),
});

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current date and time, optionally in a given IANA time zone. Use it when the user asks what time or date it is, here or somewhere else.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        // Not idempotent: each call returns a different time.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone = "UTC" }) => {
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // Intl throws a RangeError for unknown zones. Return a recoverable
        // error the model can fix by retrying, instead of an opaque failure.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timezone}" is not a valid IANA time zone. Use a name such as "Europe/London" or "Asia/Karachi", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const output = { timezone, iso: now.toISOString(), formatted };
      return {
        content: [{ type: "text", text: `It is ${formatted} (${timezone}).` }],
        structuredContent: output,
      };
    },
  );
}
