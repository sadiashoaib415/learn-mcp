import { createMcpHandler } from "agents/mcp/server";
import { auth } from "./auth/auth";
import { AUTH_BASE_PATH } from "./auth/options";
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
const mcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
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
