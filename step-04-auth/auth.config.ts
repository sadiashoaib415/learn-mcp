import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth/options";

/**
 * Used only by Better Auth's CLI, to generate the D1 schema in Node:
 *
 *   npx auth generate --config auth.config.ts --output migrations/0001_better_auth.sql
 *
 * It loads the same plugins as the Worker (src/auth/options.ts), so the schema
 * matches them. The CLI compares those plugins against an empty in-memory
 * SQLite database (D1 is SQLite), so the file it writes creates every table
 * from scratch. Nothing here reaches D1 or the network, and the secret is a
 * placeholder the CLI never uses.
 */
export const auth = betterAuth(
  buildAuthOptions({
    baseURL: "http://localhost:8787",
    secret: "cli-placeholder-not-a-real-secret-0000000000",
    database: undefined,
    cliDatabase: new DatabaseSync(":memory:"),
    fetchClientMetadataResource: () => {
      throw new Error("The CLI never fetches client metadata.");
    },
  }),
);
