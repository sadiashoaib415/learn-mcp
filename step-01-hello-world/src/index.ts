import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler holds no request data:
// it only knows *how* to serve /mcp, and calls createServer() for every
// request to get a fresh McpServer. (Creating it once is also what later
// steps need for notifications.)
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    // A friendly hint for anyone who opens the Worker's URL in a browser.
    if (pathname === "/") {
      return new Response("This is an MCP server. Connect your MCP client to /mcp.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
