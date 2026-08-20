// Cloudflare Worker environment bindings, declared in wrangler.jsonc:
// - ASSETS serves everything in public/ (images, css, compiled client JS,
//   the HTML shells).
// - FFA_SESSION / RETAKE_SESSION are Durable Object namespaces — one DO
//   instance per session code, addressed via idFromName(code).
export interface Env {
  ASSETS: Fetcher;
  FFA_SESSION: DurableObjectNamespace;
  RETAKE_SESSION: DurableObjectNamespace;
}
