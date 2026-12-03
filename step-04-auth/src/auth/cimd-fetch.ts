import { validateClientIdUrl } from "@better-auth/cimd";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * The network transport Better Auth's CIMD plugin uses to fetch a client's
 * metadata document (and any jwks_uri it names).
 *
 * The plugin's own transport (@better-auth/cimd/node) is Node-only, so a
 * Worker brings its own. The plugin asks for one that refuses redirects and
 * never reaches private or special-use addresses:
 *
 * - Redirects: we fetch with redirect "manual" and refuse 301, 302, 303, 307
 *   and 308, so a document can't bounce the server somewhere else. 304 Not
 *   Modified is let through, because the plugin revalidates a cached document
 *   with If-None-Match.
 * - Addresses: the URL must pass the plugin's own validateClientIdUrl (HTTPS,
 *   a public host name, no IP literals, no localhost). The address check
 *   itself happens in Cloudflare's network: a Worker's outbound fetch can't
 *   reach private or loopback addresses, and Cloudflare resolves the name
 *   once for the connection it makes.
 * - Time: a 5-second timeout. The plugin also caps document and key sizes.
 */

const REFUSED_REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 5_000;

export function createCimdFetch(fetchImpl: typeof fetch = fetch): ClientMetadataResourceFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const problem = validateClientIdUrl(request.url);
    if (problem) throw new Error(`Refusing to fetch client metadata from ${request.url}: ${problem}`);

    const response = await fetchImpl(
      new Request(request, { redirect: "manual", signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS) }),
    );
    if (REFUSED_REDIRECTS.has(response.status)) {
      throw new Error(`Refusing a ${response.status} redirect from ${request.url}: metadata documents must not redirect.`);
    }
    return response;
  };
}
