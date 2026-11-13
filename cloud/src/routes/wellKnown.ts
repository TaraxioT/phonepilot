// Lane C. /.well-known/apple-app-site-association: the file has no extension, so the static assets layer can't give it
// the application/json content type iOS expects; the Worker serves it instead (wrangler.jsonc run_worker_first).
// /.well-known/assetlinks.json is a plain static asset (web/public/.well-known/).

export const AASA_PATH = "/.well-known/apple-app-site-association";

/** Universal Links: https://<origin>/pair* opens PhoneBridge (team B2AA43A5CZ, apps/ios/project.yml). */
export const APPLE_APP_SITE_ASSOCIATION = {
  applinks: { details: [{ appIDs: ["B2AA43A5CZ.com.scalexy.espauto.phonebridge"], components: [{ "/": "/pair*" }] }] },
};

export function appleAppSiteAssociation(req: Request): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const res = Response.json(APPLE_APP_SITE_ASSOCIATION, { headers: { "Cache-Control": "public, max-age=3600" } });
  return req.method === "HEAD" ? new Response(null, { headers: res.headers }) : res;
}
