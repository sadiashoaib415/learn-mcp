import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getCaller, ROLES } from "../auth/caller";
import { toolError } from "./errors";

/**
 * list_company_members: the first tool only some people may use.
 *
 * The company is the caller's (from the verified token), never an argument,
 * so an admin sees their own company and nothing else. The role check reads
 * D1 on every call (getCaller), so an admin who is demoted loses this tool
 * on their next call, not when their token expires.
 */

const inputSchema = z.object({
  limit: z.number().int().min(1).max(100).default(50).describe("How many members to return, from 1 to 100. Defaults to 50."),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/, { error: "must be the nextCursor from a previous list_company_members result" })
    .optional()
    .describe("The nextCursor from a previous list_company_members result, to get the next page. Leave it out for the first page."),
});

const memberSchema = z.object({
  name: z.string().describe("The member's name."),
  email: z.string().describe("The member's email address."),
  role: z.enum(ROLES).describe("admin (can manage the company) or member."),
  joinedAt: z.string().describe("When they joined the company, in ISO 8601 format (UTC)."),
});

const outputSchema = z.object({
  members: z.array(memberSchema).describe("One page of the company's members, oldest first."),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page, or null when there are no more members."),
});

type MemberRow = { name: string; email: string; role: string; createdAt: string | number };

/** D1 stores Better Auth's dates as ISO text or epoch milliseconds. */
function toIso(value: string | number): string {
  return new Date(typeof value === "number" ? value : Number.isNaN(Number(value)) ? value : Number(value)).toISOString();
}

export function registerListCompanyMembers(server: McpServer, db: D1Database): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's company (the one they connected with): name, email, role and when they joined, one page at a time. " +
        "Only company admins may use it; for anyone else it returns an error saying so. " +
        "Use it when an admin asks who is in their company or what role someone has. It can't show other companies, and it can't change roles.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }, ctx) => {
      const who = await getCaller(ctx, db);
      if (!who.ok) return who.error;
      if (who.caller.role !== "admin") {
        // The tool-result version of HTTP 403 Forbidden: the caller is known,
        // but this role may not do this. The model can explain it to the user.
        return toolError(
          `Forbidden (403): only company admins can list members, and the user's role is "${who.caller.role}". ` +
            "Tell the user to ask one of their company's admins.",
        );
      }

      const offset = cursor ? Number(cursor) : 0;
      let rows: MemberRow[];
      try {
        // Fetch one extra row to know whether another page exists.
        ({ results: rows } = await db
          .prepare(
            'SELECT u."name", u."email", m."role", m."createdAt" FROM "member" m JOIN "user" u ON u."id" = m."userId" ' +
              'WHERE m."organizationId" = ? ORDER BY m."createdAt", m."id" LIMIT ? OFFSET ?',
          )
          .bind(who.caller.orgId, limit + 1, offset)
          .all<MemberRow>());
      } catch (error) {
        console.error("list_company_members failed", error);
        return toolError("Could not read the company's members because the database failed. Try once more; if it fails again, tell the user.");
      }

      const page = rows.slice(0, limit);
      const members = page.map((row) => ({
        name: row.name,
        email: row.email,
        // A role this server doesn't know is shown as the lesser one.
        role: ROLES.find((r) => r === row.role) ?? "member",
        joinedAt: toIso(row.createdAt),
      }));
      const output = { members, nextCursor: rows.length > limit ? String(offset + limit) : null };

      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role}, joined ${m.joinedAt})`);
      const more = output.nextCursor ? "\nMore members exist: call list_company_members again with the nextCursor." : "";
      return {
        content: [{ type: "text", text: `${members.length} member(s):\n${lines.join("\n")}${more}` }],
        structuredContent: output,
      };
    },
  );
}
