import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

/**
 * Test helpers that connect a user to the MCP server the way Claude does:
 * register an OAuth client, sign up, authorize with PKCE, consent, and swap
 * the code for an access token. Every request goes through the Worker's own
 * fetch handler, so the tests exercise the real OAuth endpoints.
 */

export const BASE = "https://example.com";
export const MCP_URL = `${BASE}/mcp`;
const REDIRECT_URI = "https://client.example.com/callback";

/** Calls the Worker. */
export function call(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(path.startsWith("http") ? path : `${BASE}${path}`, init);
}

/** The session cookie from a sign-in or sign-up response, as a Cookie header. */
function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...view)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type Connection = { userId: string; orgId: string; token: string; clientId: string; cookie: string };

/** Registers a public OAuth client through Dynamic Client Registration. */
export async function registerClient(): Promise<string> {
  const response = await call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Creates an account and returns its user ID and session cookie. */
export async function signUp(email = `user-${crypto.randomUUID()}@example.com`): Promise<{ userId: string; cookie: string }> {
  const response = await call("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ name: "Test user", email, password: "correct horse battery staple" }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const { user } = (await response.json()) as { user: { id: string } };
  return { userId: user.id, cookie: cookieHeader(response) };
}

/** Merges any new cookies from a response into a Cookie header. */
function updateCookies(cookie: string, response: Response): string {
  const jar = new Map(cookie.split("; ").filter(Boolean).map((pair) => [pair.split("=")[0], pair] as const));
  for (const set of response.headers.getSetCookie()) {
    const pair = set.split(";")[0] ?? "";
    jar.set(pair.split("=")[0], pair);
  }
  return [...jar.values()].join("; ");
}

/**
 * Runs the authorization-code flow with PKCE for a signed-in user. A user in
 * more than one company is sent to the company picker first; `chooseOrgId`
 * is the company they pick there, as the page's script would.
 */
export async function authorize(
  clientId: string,
  cookie: string,
  scope = "openid profile email notes",
  chooseOrgId?: string,
): Promise<string> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope,
    state: crypto.randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_URL,
  });
  const authorizeResponse = await call(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie }, redirect: "manual" });
  let consentPage = new URL(authorizeResponse.headers.get("location") ?? "", BASE);

  if (consentPage.pathname === "/select-company") {
    expect(chooseOrgId, "this user must pick a company").toBeTruthy();
    consentPage = await pickCompany(consentPage, cookie, chooseOrgId ?? "");
  }
  expect(consentPage.pathname, `authorize sent us to ${consentPage}`).toBe("/consent");

  // What the consent page's script does when the user clicks Allow.
  const consentResponse = await call("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }),
  });
  expect(consentResponse.status, await consentResponse.clone().text()).toBe(200);
  const { url } = (await consentResponse.json()) as { url: string };
  const code = new URL(url).searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenResponse = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code ?? "",
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_URL,
    }),
  });
  expect(tokenResponse.status, await tokenResponse.clone().text()).toBe(200);
  return ((await tokenResponse.json()) as { access_token: string }).access_token;
}

/**
 * What the company picker's script does: make the company active, then
 * resume the OAuth flow. Returns the page the flow moves on to.
 */
export async function pickCompany(pickerPage: URL, cookie: string, orgId: string): Promise<URL> {
  const setActive = await call("/api/auth/organization/set-active", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ organizationId: orgId }),
  });
  const session = updateCookies(cookie, setActive);
  const resumed = await call("/api/auth/oauth2/continue", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie: session },
    body: JSON.stringify({ postLogin: true, oauth_query: pickerPage.search.slice(1) }),
  });
  expect(resumed.status, await resumed.clone().text()).toBe(200);
  return new URL(((await resumed.json()) as { url: string }).url, BASE);
}

/** Starts an authorization request and returns the first page it sends the user to. */
export async function startAuthorize(clientId: string, cookie: string): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid notes",
    state: crypto.randomUUID(),
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("v".repeat(43)))),
    code_challenge_method: "S256",
    resource: MCP_URL,
  });
  const response = await call(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie }, redirect: "manual" });
  return new URL(response.headers.get("location") ?? "", BASE);
}

/** Adds a user to a company with a role, as an admin inviting them would. */
export async function addMember(userId: string, orgId: string, role: string): Promise<void> {
  await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

/** A brand-new user connected through a brand-new client, with their token. */
export async function connectNewUser(): Promise<Connection> {
  const clientId = await registerClient();
  const { userId, cookie } = await signUp();
  const token = await authorize(clientId, cookie);
  const orgId = await personalCompany(userId);
  return { userId, orgId, token, clientId, cookie };
}

/** The user's personal company (their only one, right after sign-up). */
export async function personalCompany(userId: string): Promise<string> {
  const row = await env.AUTH_DB.prepare('SELECT "organizationId" FROM "member" WHERE "userId" = ?').bind(userId).first<{ organizationId: string }>();
  expect(row).toBeTruthy();
  return row?.organizationId ?? "";
}

/** Changes a member's role, as an admin tool in a later step would. */
export async function setRole(userId: string, orgId: string, role: string): Promise<void> {
  await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind(role, userId, orgId).run();
}

/** Removes a member from a company. */
export async function removeMember(userId: string, orgId: string): Promise<void> {
  await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, orgId).run();
}

/** Reads the claims of a JWT without verifying it (tests only). */
export function decodeClaims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
}
