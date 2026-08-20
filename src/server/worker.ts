import type { Env } from "./env";
import { FfaSessionDurableObject } from "./ffaSessionDurableObject";
import { RetakeSessionDurableObject } from "./retakeSessionDurableObject";
import { SESSION_CODE_ALPHABET, SESSION_CODE_LENGTH } from "./constants";
import { randomAlphabetString } from "./random";

// Wrangler discovers Durable Object classes by their named export off the
// default-exported worker module.
export { FfaSessionDurableObject, RetakeSessionDurableObject };

// Session creation has no code yet — generate one here (retrying on the
// astronomically rare chance a Durable Object with that name already holds a
// session), then hand off to that DO to actually create it. Mirrors the old
// generateSessionCode() uniqueness-retry loop, adapted to DO-per-session.
async function createSession(request: Request, namespace: DurableObjectNamespace): Promise<Response> {
  const body = await request.json().catch(() => ({}));
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = randomAlphabetString(SESSION_CODE_ALPHABET, SESSION_CODE_LENGTH);
    const stub = namespace.get(namespace.idFromName(code));
    const res = await stub.fetch("https://session.internal/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(body as object), code }),
    });
    if (res.status !== 409) return res;
  }
  return Response.json({ error: "Could not generate a unique session code, try again." }, { status: 500 });
}

function forward(request: Request, namespace: DurableObjectNamespace, code: string): Promise<Response> {
  const stub = namespace.get(namespace.idFromName(code.toUpperCase()));
  return stub.fetch(request);
}

function serveAsset(env: Env, request: Request, file: string): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = file;
  return env.ASSETS.fetch(new Request(url, request));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/sessions" && request.method === "POST") {
      return createSession(request, env.FFA_SESSION);
    }
    let match = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/.*)?$/) ?? pathname.match(/^\/ws\/sessions\/([^/]+)$/);
    if (match) return forward(request, env.FFA_SESSION, match[1]);

    if (pathname === "/api/retake/sessions" && request.method === "POST") {
      return createSession(request, env.RETAKE_SESSION);
    }
    match =
      pathname.match(/^\/api\/retake\/sessions\/([^/]+)(?:\/.*)?$/) ?? pathname.match(/^\/ws\/retake\/([^/]+)$/);
    if (match) return forward(request, env.RETAKE_SESSION, match[1]);

    // html_handling is set to "none" (see wrangler.jsonc) so exact asset
    // paths serve as-is instead of redirecting — which also turns off the
    // default "/" -> index.html resolution, so that's handled explicitly too.
    if (pathname === "/") return serveAsset(env, request, "/index.html");

    // Single-page-per-session: the client reads the code out of the URL and
    // renders lobby / draft / results from live socket state, so these clean
    // URLs all resolve to the same static shell regardless of :code.
    if (pathname === "/retake") return serveAsset(env, request, "/retake.html");
    if (/^\/s\/[^/]+$/.test(pathname)) return serveAsset(env, request, "/session.html");
    if (/^\/r\/[^/]+$/.test(pathname)) return serveAsset(env, request, "/retake-session.html");

    // Everything else — index.html, css, compiled client js, agent/map art —
    // is served directly from the static assets binding.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
