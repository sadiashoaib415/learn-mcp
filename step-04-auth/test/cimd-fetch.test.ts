import { describe, expect, it } from "vitest";
import { createCimdFetch } from "../src/auth/cimd-fetch";

const DOC_URL = "https://client.example.com/oauth/client.json";

/** A stand-in for the network that answers every request with one status. */
function fakeNetwork(status: number) {
  const seen: Request[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(input as Request);
    const headers = status >= 300 && status < 400 && status !== 304 ? { location: "https://evil.example.net/x.json" } : undefined;
    return new Response(status === 200 ? "{}" : null, { status, headers });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

describe("CIMD metadata fetcher", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect`, async () => {
      const { fetchImpl } = fakeNetwork(status);
      await expect(createCimdFetch(fetchImpl)(DOC_URL)).rejects.toThrow(`Refusing a ${status} redirect`);
    });
  }

  it("lets 304 Not Modified through, for cache revalidation", async () => {
    const { fetchImpl, seen } = fakeNetwork(304);
    const response = await createCimdFetch(fetchImpl)(DOC_URL, { headers: { "if-none-match": '"v1"' } });
    expect(response.status).toBe(304);
    // The plugin's revalidation header reaches the network.
    expect(seen[0]?.headers.get("if-none-match")).toBe('"v1"');
  });

  it("returns a normal document and never follows redirects itself", async () => {
    const { fetchImpl, seen } = fakeNetwork(200);
    const response = await createCimdFetch(fetchImpl)(DOC_URL);
    expect(response.status).toBe(200);
    expect(seen[0]?.redirect).toBe("manual");
  });

  for (const url of ["http://client.example.com/oauth/client.json", "https://127.0.0.1/client.json", "https://localhost/client.json"]) {
    it(`refuses ${url} without fetching it`, async () => {
      const { fetchImpl, seen } = fakeNetwork(200);
      await expect(createCimdFetch(fetchImpl)(url)).rejects.toThrow("Refusing to fetch client metadata");
      expect(seen).toHaveLength(0);
    });
  }
});
