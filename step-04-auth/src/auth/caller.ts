import { env } from "cloudflare:workers";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";

/** The access-token claims this server reads (the token carries more). */
type TokenClaims = { sub?: string; exp?: number; [claim: string]: unknown };

/**
 * Who is calling a tool: the one place tools get the user, company and role.
 *
 * - userId and orgId come only from the verified access token (index.ts
 *   checks its signature, issuer, audience, expiry and scope before any tool
 *   runs). The company is the one the user chose when they connected. No tool,
 *   resource or prompt ever takes a user or company as an argument.
 * - role is NOT taken from the token. It is looked up in D1 on every call, so
 *   removing someone from a company, or demoting an admin, takes effect on
 *   their very next call instead of when their token expires.
 */

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export type Caller = { userId: string; orgId: string; role: Role; clientId: string };

type CallerError = { isError: true; content: [{ type: "text"; text: string }] };
export type CallerResult = { ok: true; caller: Caller } | { ok: false; error: CallerError };

/** The fields index.ts puts in AuthInfo.extra from the verified token. */
const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
});

/**
 * Turns a verified access token's claims into the SDK's AuthInfo, which the
 * MCP handler passes to every tool as ctx.http.authInfo.
 */
export function toAuthInfo(token: string, claims: TokenClaims, resource: string): AuthInfo {
  const clientId = typeof claims["azp"] === "string" ? claims["azp"] : String(claims["client_id"] ?? "");
  const scope = typeof claims["scope"] === "string" ? claims["scope"] : "";
  return {
    token,
    clientId,
    scopes: scope.split(" ").filter(Boolean),
    expiresAt: claims.exp,
    resource: new URL(resource),
    extra: { userId: claims.sub, orgId: claims["org_id"] },
  };
}

/**
 * True when a bearer token's JWT header says it is an OAuth access token
 * (typ "at+jwt", RFC 9068), which is how this server's OAuth provider signs
 * every access token. Other JWTs signed with the same keys (such as a session
 * JWT) say "JWT" or nothing, and must never open /mcp. Better Auth 1.7's
 * requireMcpAuth doesn't check this header yet, so index.ts does.
 */
export function isAccessTokenJwt(token: string): boolean {
  const [header] = token.split(".");
  if (!header) return false;
  try {
    const parsed: unknown = JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/")));
    const typ = typeof parsed === "object" && parsed !== null && "typ" in parsed ? String(parsed.typ).toLowerCase() : "";
    return typ === "at+jwt" || typ === "application/at+jwt";
  } catch {
    return false;
  }
}

function refuse(text: string): CallerResult {
  return { ok: false, error: { isError: true, content: [{ type: "text", text }] } };
}

/** The part of a tool handler's context this module reads. */
export type CallerContext = { http?: { authInfo?: AuthInfo } };

/**
 * Resolves the caller for one tool call, or a tool error the model can relay.
 * Pass `db` only in tests; the Worker uses its AUTH_DB binding.
 */
export async function getCaller(ctx: CallerContext, db: D1Database = env.AUTH_DB): Promise<CallerResult> {
  const authInfo = ctx.http?.authInfo;
  const identity = identitySchema.safeParse(authInfo?.extra);
  if (!authInfo || !identity.success) {
    // Every token this server issues has a company, so this means an old or
    // foreign token: connecting again fixes it.
    return refuse("This connection has no company. Ask the user to disconnect this connector and connect it again.");
  }
  const { userId, orgId } = identity.data;

  const row = await db
    .prepare('SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return refuse(
      "The user is no longer a member of the company this connection was made for, so nothing was done. " +
        "Ask the user to reconnect and choose a company they belong to.",
    );
  }

  // Only the two roles this server knows. Anything else gets no rights
  // rather than guessed ones.
  const role = ROLES.find((r) => r === row.role);
  if (!role) return refuse(`The user's role "${row.role}" is not one this server supports, so nothing was done.`);

  return { ok: true, caller: { userId, orgId, role, clientId: authInfo.clientId } };
}
