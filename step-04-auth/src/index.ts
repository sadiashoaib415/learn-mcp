import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { auth } from "./auth/auth";
import { isAccessTokenJwt, toAuthInfo } from "./auth/caller";
import { AUTH_BASE_PATH, MCP_PATH, NOTES_SCOPE } from "./auth/options";
import { authPage } from "./auth/pages";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it only knows *how* to serve /mcp, and calls createServer() for every
// request to get a fresh McpServer.
//
// Creating it once is also what makes notifications work: the handler keeps
// the open subscriptions/listen streams, and mcpHandler.notify sends to them.
// Each server gets that notify, so create_note and delete_note can say "the
// resource list changed". The arrow function only runs on a request, by which
// time mcpHandler exists. Only streams held by this same handler, in this same
// Worker isolate, hear it; that is fine, because the notification is just a
// hint to re-list (later steps reach every client with Durable Objects).
const mcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), { route: MCP_PATH });

// The OAuth resource this server protects: tokens must name it as their
// audience. It is the same URL the mcp() plugin publishes and binds tokens to.
const MCP_RESOURCE = new URL(MCP_PATH, env.BETTER_AUTH_URL).toString();

// /mcp only runs for a valid access token. requireMcpAuth checks the token's
// signature against this server's own keys, its issuer, its audience (it must
// be MCP_RESOURCE, so a token minted for another server is refused), its
// expiry and its azp (the client it was issued to), and that it carries the
// "notes" scope. Without a valid token it answers 401 with a WWW-Authenticate
// header pointing at /.well-known/oauth-protected-resource/mcp, which is how
// Claude and ChatGPT discover where to sign in. A token without the scope
// gets 403 insufficient_scope.
//
// The verified claims become the SDK's AuthInfo, which reaches every tool as
// ctx.http.authInfo (read through getCaller in auth/caller.ts). The token is
// only checked here, never passed on to any other service.
const protectedMcp = requireMcpAuth(
  auth,
  (request, claims) => {
    const token = request.headers.get("authorization")?.replace(BEARER, "") ?? "";
    return mcpHandler.fetch(request, { authInfo: toAuthInfo(token, claims, MCP_RESOURCE) });
  },
  { resource: MCP_RESOURCE, requiredScopes: [NOTES_SCOPE] },
);

const BEARER = /^(Bearer|DPoP)\s+/i;

/**
 * Only OAuth access tokens (JWT header typ "at+jwt") may reach the check
 * above. Any other JWT signed with this server's keys is treated as no token
 * at all, so the client gets the ordinary 401 with the discovery link.
 */
function onlyAccessTokens(request: Request): Request {
  const authorization = request.headers.get("authorization");
  if (!authorization || isAccessTokenJwt(authorization.replace(BEARER, ""))) return request;
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  return new Request(request, { headers });
}

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname === MCP_PATH) {
      // A browser's CORS preflight carries no token; let the MCP handler
      // answer it. Every real request goes through the token check.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      return protectedMcp(onlyAccessTokens(request));
    }

    // Better Auth: sign-in, OAuth (authorize, token, consent, register), JWKS
    // and the organization endpoints under /api/auth, plus the discovery
    // documents clients read after a 401:
    //   /.well-known/oauth-protected-resource[/mcp]       (the mcp() plugin)
    //   /.well-known/oauth-authorization-server[/api/auth] (the OAuth provider)
    //   /api/auth/.well-known/openid-configuration
    if (pathname === AUTH_BASE_PATH || pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    // The sign-in, company and consent pages, and their script.
    const pageResponse = authPage(request);
    if (pageResponse) return pageResponse;

    // A friendly hint for anyone who opens the Worker's URL in a browser.
    if (pathname === "/") {
      return new Response("This is an MCP server. Connect your MCP client to /mcp.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
