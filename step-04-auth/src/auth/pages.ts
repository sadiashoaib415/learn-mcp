/**
 * The three pages a person sees while connecting this server from Claude or
 * ChatGPT. Better Auth ships no UI, so the Worker serves these itself:
 *
 *   /sign-in         sign in, or create an account (email and password)
 *   /select-company  pick a company, shown only to people in more than one
 *   /consent         allow or deny the app's access
 *
 * Better Auth sends the browser to each page with a signed OAuth query in the
 * URL. The page script posts that query back (as oauth_query) so Better Auth
 * can carry on with the same authorization request.
 *
 * Plain HTML with no framework (React arrives in step 9). The server never
 * writes request data into the HTML: the script reads the URL and the API
 * responses and shows them with textContent, so nothing a client sends can
 * become markup. The script is served from /auth-pages.js so the Content
 * Security Policy can forbid inline scripts.
 */

const SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  // Scripts only from this origin, requests only back to it, no framing (so
  // the consent page can't be clickjacked inside another site).
  "content-security-policy":
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

const STYLE = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1f2328; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .75rem 0 .25rem; }
  input[type=email], input[type=password], input[type=text] { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin: 1rem .5rem 0 0; padding: .5rem 1rem; cursor: pointer; }
  .note { color: #59636e; font-size: .9rem; }
  .error { color: #d1242f; }
  ul { padding-left: 1.2rem; }
`;

function page(name: string, title: string, body: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom notes</title>
<style>${STYLE}</style>
<script src="/auth-pages.js" defer></script>
</head>
<body data-page="${name}">
<h1>${title}</h1>
${body}
<p class="error" id="error" role="alert"></p>
</body>
</html>`;
  return new Response(html, { headers: SECURITY_HEADERS });
}

const SIGN_IN = `
<p class="note">Sign in to connect your Stockroom notes.</p>
<form id="sign-in">
  <label for="name">Name <span class="note">(only when creating an account)</span></label>
  <input id="name" name="name" type="text" autocomplete="name">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password <span class="note">(at least 8 characters)</span></label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" required>
  <button type="submit" data-action="sign-in">Sign in</button>
  <button type="submit" data-action="sign-up">Create account</button>
</form>`;

const SELECT_COMPANY = `
<p class="note">You belong to more than one company. Choose the one this connection should use.</p>
<form id="select-company">
  <div id="companies">Loading your companies…</div>
  <button type="submit">Continue</button>
</form>`;

const CONSENT = `
<p><strong id="client-name">An app</strong> <span class="note">(name as the app describes itself; not verified)</span> wants to:</p>
<ul id="scopes"></ul>
<p class="note">App ID: <code id="client-id"></code></p>
<button type="button" id="allow">Allow</button>
<button type="button" id="deny">Deny</button>`;

/** The browser script for all three pages. Plain JavaScript, no build step. */
const SCRIPT = `"use strict";
const params = new URLSearchParams(location.search);
const errorBox = () => document.getElementById("error");
const showError = (message) => { errorBox().textContent = message; };

// Better Auth signs the parameters it lists in ba_param; send back exactly
// those, with the signature, as oauth_query.
function signedQuery() {
  if (!params.has("sig")) return undefined;
  const names = new Set(params.getAll("ba_param"));
  if (names.size === 0) return undefined;
  const out = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || names.has(key)) out.append(key, value);
  }
  return out.toString();
}

async function api(method, path, body, withQuery) {
  const query = withQuery ? signedQuery() : undefined;
  const response = await fetch("/api/auth" + path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(query ? { ...body, oauth_query: query } : body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || data.error || "Request failed (" + response.status + ")");
  return data;
}

// Better Auth answers with { redirect: true, url } when the OAuth flow moves on.
function follow(data) {
  if (data && typeof data.url === "string") { location.assign(data.url); return true; }
  return false;
}

const pages = {
  "sign-in"() {
    const form = document.getElementById("sign-in");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      showError("");
      const action = event.submitter && event.submitter.dataset.action;
      const email = form.email.value.trim();
      const password = form.password.value;
      try {
        const data = action === "sign-up"
          ? await api("POST", "/sign-up/email", { name: form.name.value.trim() || email, email, password }, true)
          : await api("POST", "/sign-in/email", { email, password }, true);
        if (!follow(data)) showError("Signed in. You can close this page and go back to your app.");
      } catch (error) { showError(error.message); }
    });
  },

  async "select-company"() {
    const box = document.getElementById("companies");
    try {
      const companies = await api("GET", "/organization/list");
      box.textContent = "";
      companies.forEach((company, index) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "radio"; input.name = "company"; input.value = company.id; input.required = true;
        if (index === 0) input.checked = true;
        label.append(input, " ", company.name);
        box.append(label);
      });
    } catch (error) { showError(error.message); }

    document.getElementById("select-company").addEventListener("submit", async (event) => {
      event.preventDefault();
      showError("");
      const chosen = new FormData(event.target).get("company");
      try {
        // Not sent with the OAuth query: only /oauth2/continue resumes the flow.
        await api("POST", "/organization/set-active", { organizationId: chosen }, false);
        follow(await api("POST", "/oauth2/continue", { postLogin: true }, true));
      } catch (error) { showError(error.message); }
    });
  },

  async consent() {
    const clientId = params.get("client_id") || "";
    document.getElementById("client-id").textContent = clientId;
    const list = document.getElementById("scopes");
    const descriptions = {
      openid: "Know who you are",
      profile: "See your name",
      email: "See your email address",
      offline_access: "Stay connected until you disconnect it",
      notes: "Read, create and delete your notes",
    };
    for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
      const item = document.createElement("li");
      item.textContent = descriptions[scope] || scope;
      list.append(item);
    }
    try {
      const client = await api("GET", "/oauth2/public-client?client_id=" + encodeURIComponent(clientId));
      if (client.client_name) document.getElementById("client-name").textContent = client.client_name;
    } catch { /* keep the generic name */ }

    const decide = async (accept) => {
      showError("");
      try { follow(await api("POST", "/oauth2/consent", { accept }, true)); }
      catch (error) { showError(error.message); }
    };
    document.getElementById("allow").addEventListener("click", () => decide(true));
    document.getElementById("deny").addEventListener("click", () => decide(false));
  },
};

pages[document.body.dataset.page]();
`;

/** Serves a page or the page script, or returns undefined for other paths. */
export function authPage(request: Request): Response | undefined {
  if (request.method !== "GET") return undefined;
  switch (new URL(request.url).pathname) {
    case "/sign-in":
      return page("sign-in", "Sign in", SIGN_IN);
    case "/select-company":
      return page("select-company", "Choose a company", SELECT_COMPANY);
    case "/consent":
      return page("consent", "Allow access?", CONSENT);
    case "/auth-pages.js":
      return new Response(SCRIPT, {
        headers: { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-cache" },
      });
    default:
      return undefined;
  }
}
