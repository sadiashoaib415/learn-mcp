import { env } from "cloudflare:workers";
import { signJWT } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import { auth } from "../src/auth/auth";
import { getCaller, toAuthInfo } from "../src/auth/caller";
import { BASE, MCP_URL, authorize, call, connectNewUser, decodeClaims, registerClient, removeMember, setRole, signUp } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";

/** A tools/list request to /mcp, with or without an Authorization header. */
function listTools(authorization?: string): Promise<Response> {
  return call("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/list",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

const ISSUER = `${BASE}/api/auth`;

/**
 * A token signed with this server's own keys and the access-token header
 * (typ "at+jwt"), with any claims we like: so each test below is refused for
 * the one reason it names. Uses Better Auth's own signing function, the one
 * its OAuth provider uses (test-only: the cast supplies the internal context).
 */
async function signAccessToken(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const ctx = { context: await auth.$context } as unknown as Parameters<typeof signJWT>[0];
  return signJWT(ctx, { payload: { iss: ISSUER, iat: now, exp: now + 300, ...claims }, header: { typ: "at+jwt" } });
}

describe("/mcp requires a valid access token", () => {
  it("answers 401 with the discovery link when there is no token", async () => {
    const response = await listTools();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("refuses a token that isn't a JWT", async () => {
    expect((await listTools("Bearer not-a-real-token")).status).toBe(401);
  });

  it("refuses a token signed by this server but minted for another server (wrong audience)", async () => {
    const { userId } = await signUp();
    const token = await signAccessToken({ sub: userId, aud: "https://another-server.example.com/mcp", azp: "x", scope: "notes" });
    expect((await listTools(`Bearer ${token}`)).status).toBe(401);
  });

  // The control for the cases around it: the same kind of token, with every
  // claim right, is accepted, so each refusal is about the one thing it changes.
  it("accepts the same kind of token when every claim is right (control)", async () => {
    const { userId } = await signUp();
    const token = await signAccessToken({ sub: userId, aud: MCP_URL, azp: "x", scope: "notes" });
    expect((await listTools(`Bearer ${token}`)).status).toBe(200);
  });

  it("refuses a JWT signed with this server's keys that isn't an access token (no typ at+jwt)", async () => {
    const { userId } = await signUp();
    const now = Math.floor(Date.now() / 1000);
    // Signed like a session JWT: same keys, every right claim, no at+jwt header.
    const { token } = await auth.api.signJWT({
      body: { payload: { iss: ISSUER, iat: now, exp: now + 300, sub: userId, aud: MCP_URL, azp: "x", scope: "notes" } },
    });
    const response = await listTools(`Bearer ${token}`);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate") ?? "").toContain("resource_metadata=");
  });

  it("refuses a token with the right audience but no client (azp)", async () => {
    const { userId } = await signUp();
    const token = await signAccessToken({ sub: userId, aud: MCP_URL, scope: "notes" });
    expect((await listTools(`Bearer ${token}`)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const { userId } = await signUp();
    const past = Math.floor(Date.now() / 1000) - 600;
    const token = await signAccessToken({ sub: userId, aud: MCP_URL, azp: "x", scope: "notes", iat: past - 60, exp: past });
    expect((await listTools(`Bearer ${token}`)).status).toBe(401);
  });

  it("answers 403 insufficient_scope for a real token without the notes scope", async () => {
    const clientId = await registerClient();
    const { cookie } = await signUp();
    const token = await authorize(clientId, cookie, "openid profile email");
    const response = await listTools(`Bearer ${token}`);
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate") ?? "").toContain("insufficient_scope");
  });

  it("serves the request for a token from the real OAuth flow", async () => {
    const { token, userId, orgId } = await connectNewUser();
    // The token is bound to this server, names the user, and carries the
    // company chosen at consent.
    const claims = decodeClaims(token);
    expect(claims.aud === MCP_URL || (Array.isArray(claims.aud) && claims.aud.includes(MCP_URL))).toBe(true);
    expect(claims.sub).toBe(userId);
    expect(claims.org_id).toBe(orgId);

    const response = await listTools(`Bearer ${token}`);
    expect(response.status).toBe(200);
  });
});

describe("getCaller", () => {
  /** The context a tool handler gets for this token. */
  function contextFor(token: string) {
    return { http: { authInfo: toAuthInfo(token, decodeClaims(token), MCP_URL) } };
  }

  it("resolves the user, the company from the token, and their role from D1", async () => {
    const { token, userId, orgId, clientId } = await connectNewUser();
    const result = await getCaller(contextFor(token), env.AUTH_DB);
    expect(result).toEqual({ ok: true, caller: { userId, orgId, role: "admin", clientId } });
  });

  it("sees a demotion on the very next call, without a new token", async () => {
    const { token, userId, orgId } = await connectNewUser();
    await setRole(userId, orgId, "member");
    const result = await getCaller(contextFor(token), env.AUTH_DB);
    expect(result.ok && result.caller.role).toBe("member");
  });

  it("refuses a user removed from the company, even with a valid token", async () => {
    const { token, userId, orgId } = await connectNewUser();
    await removeMember(userId, orgId);
    const result = await getCaller(contextFor(token), env.AUTH_DB);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.content[0].text).toContain("no longer a member");
  });

  it("refuses a role it doesn't know instead of guessing", async () => {
    const { token, userId, orgId } = await connectNewUser();
    await setRole(userId, orgId, "owner");
    expect((await getCaller(contextFor(token), env.AUTH_DB)).ok).toBe(false);
  });

  it("refuses a context with no company", async () => {
    expect((await getCaller({}, env.AUTH_DB)).ok).toBe(false);
    const noCompany = { http: { authInfo: { token: "t", clientId: "c", scopes: ["notes"], extra: { userId: "u" } } } };
    expect((await getCaller(noCompany, env.AUTH_DB)).ok).toBe(false);
  });
});
