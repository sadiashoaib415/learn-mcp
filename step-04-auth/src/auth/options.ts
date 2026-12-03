import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { GenericEndpointContext } from "@better-auth/core";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { APIError, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";

/**
 * Better Auth's configuration, kept apart from the Worker's bindings.
 *
 * This file never imports "cloudflare:workers", so Better Auth's CLI
 * (`npx auth generate`, through auth.config.ts) can load the same config in
 * Node to generate the D1 schema. The Worker builds the real instance in
 * auth.ts, passing in the D1 binding and its secrets.
 */

/** Where the OAuth pages and Better Auth's own endpoints live. */
export const AUTH_BASE_PATH = "/api/auth";
/** The MCP endpoint, and so the OAuth "resource" every token is bound to. */
export const MCP_PATH = "/mcp";
/** The one scope this server's tools need; roles decide the rest. */
export const NOTES_SCOPE = "notes";

export type Membership = { organizationId: string; role: string };

export type AuthOptionsInput = {
  /** The Worker's public origin, e.g. https://learn-mcp-step-04.<you>.workers.dev. */
  baseURL: string;
  /** Signs cookies and the OAuth query, and encrypts the JWT signing keys. */
  secret: string;
  /** The AUTH_DB binding. Undefined only when the CLI loads this file. */
  database: D1Database | undefined;
  /**
   * Only for the CLI: an empty local SQLite database it compares the plugins
   * against, so it can write the CREATE TABLE statements D1 needs.
   */
  cliDatabase?: BetterAuthOptions["database"];
  /** The transport for Client ID Metadata Documents (see cimd-fetch.ts). */
  fetchClientMetadataResource: ClientMetadataResourceFetch;
};

/** Every company the user belongs to, oldest first, read straight from D1. */
export async function listMemberships(db: D1Database | undefined, userId: string): Promise<Membership[]> {
  if (!db) return [];
  const { results } = await db
    .prepare('SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt"')
    .bind(userId)
    .all<Membership>();
  return results;
}

type Adapter = NonNullable<GenericEndpointContext["context"]["adapter"]>;

/**
 * Creates the user's personal company, with them as its admin. The slug is
 * unique per user, so if two first sign-ins race, the second insert fails
 * instead of making a second personal company.
 */
async function createPersonalCompany(adapter: Adapter, userId: string): Promise<void> {
  const user = await adapter.findOne<{ name: string; email: string }>({ model: "user", where: [{ field: "id", value: userId }] });
  const now = new Date();
  const company = await adapter.create<{ name: string; slug: string; createdAt: Date }, { id: string }>({
    model: "organization",
    data: { name: `${user?.name || user?.email || "My"}'s company`, slug: `personal-${userId.toLowerCase()}`, createdAt: now },
  });
  await adapter.create({ model: "member", data: { organizationId: company.id, userId, role: "admin", createdAt: now } });
}

/** The session's active company, when the plugin has set one. */
function activeOrganizationId(session: Record<string, unknown>): string | undefined {
  const value = session["activeOrganizationId"];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function buildAuthOptions(input: AuthOptionsInput) {
  const { database: db } = input;
  const resource = new URL(MCP_PATH, input.baseURL).toString();

  return {
    // The D1 binding itself: Better Auth talks to D1 through its built-in
    // Kysely D1 dialect. D1 has no interactive transactions, so Better Auth
    // runs each write on its own.
    database: input.cliDatabase ?? db,
    baseURL: input.baseURL,
    // Better Auth's endpoints sit under /api/auth, so the OAuth issuer is
    // <baseURL>/api/auth and its metadata is at
    // /.well-known/oauth-authorization-server/api/auth.
    basePath: AUTH_BASE_PATH,
    secret: input.secret,
    // People sign in with an email and password. There is no email sender yet,
    // so email addresses are not verified (a known gap, see NOTES.md).
    emailAndPassword: { enabled: true },
    // The JWT plugin's /token endpoint hands out session JWTs. They are signed
    // with the same keys as OAuth access tokens, so we switch it off to keep
    // a session JWT from ever being mistaken for an MCP access token.
    disabledPaths: ["/token"],
    // Cloudflare puts the caller's IP address in this header; Better Auth uses
    // it for rate limiting.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    telemetry: { enabled: false },

    databaseHooks: {
      session: {
        create: {
          // Every user belongs to a company, and every session starts inside
          // one, so the consent step always has a company to bind the token
          // to. A user with no company yet (a brand-new account) gets a
          // personal company here, with them as its admin.
          //
          // This is done before the session is saved rather than in a "user
          // created" hook, because Better Auth runs that hook only after the
          // sign-up's session already exists.
          before: async (session, ctx) => {
            let memberships = await listMemberships(db, session.userId);
            if (memberships.length === 0) {
              const adapter = ctx?.context.adapter;
              if (!adapter) throw new Error("Cannot create a personal company outside a request.");
              await createPersonalCompany(adapter, session.userId);
              memberships = await listMemberships(db, session.userId);
            }
            const chosen = activeOrganizationId(session);
            const active = memberships.some((m) => m.organizationId === chosen) ? chosen : memberships[0]?.organizationId;
            return { data: { ...session, activeOrganizationId: active ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs OAuth access tokens as JWTs and publishes the public keys at
      // /api/auth/jwks. disableSettingJwtHeader stops it adding a session JWT
      // to ordinary sign-in responses.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants), members and roles. Only two roles are used:
      // "admin" and "member". Users can't create companies themselves yet;
      // the personal company above is made for them.
      organization({ allowUserToCreateOrganization: false, creatorRole: "admin" }),

      // The OAuth 2.1 authorization server for the MCP endpoint. It replaces
      // oauthProvider(), so that plugin is never added as well.
      mcp({
        // Tokens are audience-bound to this URL (RFC 8707), and it is the
        // "resource" in /.well-known/oauth-protected-resource/mcp.
        resource,
        // Our own pages (pages.ts). Better Auth ships no UI.
        loginPage: "/sign-in",
        consentPage: "/consent",
        // openid/profile/email identify the user, offline_access allows a
        // refresh token, and "notes" is what the tools need.
        scopes: ["openid", "profile", "email", "offline_access", NOTES_SCOPE],
        // Dynamic Client Registration stays on only as the fallback the
        // 2026-07-28 spec still allows for clients without CIMD. MCP clients
        // register without credentials, so registration must be open.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Lets native clients with an http://127.0.0.1 callback register
        // without loosening the rules for web clients.
        clientRegistrationDefaultApplicationType: "infer",
        // A used refresh token is refused straight away (the docs advise 0
        // over mcp()'s default 30-second window).
        refreshTokenReuseInterval: 0,
        // Keep the resource records loaded once per Worker isolate instead of
        // re-reading them on every request.
        resourceSeedScope: "process",
        // After sign-in, ask which company to use, but only when the user
        // belongs to more than one.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const memberships = await listMemberships(db, user.id);
            if (memberships.length <= 1) return false;
            if (!isContinuation) return true;
            // Coming back from the picker proves nothing by itself: check the
            // chosen company really is one of theirs.
            const chosen = activeOrganizationId(session);
            return !memberships.some((m) => m.organizationId === chosen);
          },
          // The company this connection acts for. It is saved with the
          // consent and copied into every token as org_id.
          consentReferenceId: async ({ user, session }) => {
            const memberships = await listMemberships(db, user.id);
            const chosen = activeOrganizationId(session);
            const match = memberships.find((m) => m.organizationId === chosen) ?? (memberships.length === 1 ? memberships[0] : undefined);
            if (!match) throw new APIError("FORBIDDEN", { message: "Choose one of your companies before connecting." });
            return match.organizationId;
          },
        },
        // The company goes into the access token, so the MCP server can tell
        // which company a call is for without trusting any tool argument.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: the client's ID is the URL of a JSON
      // document describing it (ChatGPT uses https://chatgpt.com/oauth/client.json).
      // The metadata now advertises client_id_metadata_document_supported.
      cimd({
        fetchClientMetadataResource: input.fetchClientMetadataResource,
        // Requires client_name and redirect_uris, as MCP 2026-07-28 does.
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  } satisfies BetterAuthOptions;
}
