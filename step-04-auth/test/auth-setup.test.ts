import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The tests reach the Worker at https://example.com (BETTER_AUTH_URL in
// vitest.config.ts), so that is the issuer and https://example.com/mcp the resource.
const BASE = "https://example.com";

async function getJson(path: string): Promise<Record<string, unknown>> {
  const response = await exports.default.fetch(`${BASE}${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describe("OAuth discovery", () => {
  for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
    it(`serves protected-resource metadata at ${path}`, async () => {
      const metadata = await getJson(path);
      expect(metadata.resource).toBe(`${BASE}/mcp`);
      expect(metadata.authorization_servers).toEqual([`${BASE}/api/auth`]);
      // Only the scope the MCP server itself uses, not the sign-in ones.
      expect(metadata.scopes_supported).toEqual(["notes"]);
    });
  }

  it("serves authorization-server metadata with CIMD and the DCR fallback", async () => {
    const metadata = await getJson("/.well-known/oauth-authorization-server/api/auth");
    expect(metadata.issuer).toBe(`${BASE}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toContain("S256");
    expect(metadata.authorization_endpoint).toBe(`${BASE}/api/auth/oauth2/authorize`);
  });
});

describe("sign-in pages", () => {
  for (const path of ["/sign-in", "/select-company", "/consent"]) {
    it(`serves ${path} with a strict Content Security Policy`, async () => {
      const response = await exports.default.fetch(`${BASE}${path}`);
      expect(response.status).toBe(200);
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(await response.text()).toContain('<script src="/auth-pages.js" defer></script>');
    });
  }
});

describe("companies", () => {
  it("gives a new user a personal company, as its admin, and makes it the session's active company", async () => {
    const email = `new-user-${crypto.randomUUID()}@example.com`;
    const response = await exports.default.fetch(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ name: "Ayesha", email, password: "correct horse battery staple" }),
    });
    expect(response.status).toBe(200);
    const { user } = (await response.json()) as { user: { id: string } };

    const members = await env.AUTH_DB.prepare('SELECT "organizationId", "role" FROM "member" WHERE "userId" = ?')
      .bind(user.id)
      .all<{ organizationId: string; role: string }>();
    expect(members.results).toHaveLength(1);
    expect(members.results[0]?.role).toBe("admin");

    const session = await env.AUTH_DB.prepare('SELECT "activeOrganizationId" FROM "session" WHERE "userId" = ?')
      .bind(user.id)
      .first<{ activeOrganizationId: string | null }>();
    expect(session?.activeOrganizationId).toBe(members.results[0]?.organizationId);
  });
});
