import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { createCimdFetch } from "./cimd-fetch";
import { buildAuthOptions } from "./options";

/**
 * The Worker's one Better Auth instance, created when the Worker starts.
 *
 * It holds no request data: the bindings and secrets come from env, and every
 * user, session, client and token lives in D1. BETTER_AUTH_URL is the
 * Worker's public origin (a var in wrangler.jsonc, overridden by .dev.vars
 * locally) and BETTER_AUTH_SECRET is a secret (wrangler secret put).
 */
export const auth = betterAuth(
  buildAuthOptions({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    fetchClientMetadataResource: createCimdFetch(),
  }),
);
