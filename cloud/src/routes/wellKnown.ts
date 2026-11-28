// Lane C. The two /.well-known files that let the phone apps open https://<hub>/pair links, built from the deployment's
// vars (wrangler.jsonc; `phonepilot deploy` fills them in):
// - apple-app-site-association (APPLE_APP_IDS): no extension, so the static assets layer can't give it the
//   application/json content type iOS expects.
// - assetlinks.json (ANDROID_PACKAGE + ANDROID_CERT_SHA256): Android App Links.
// Either one answers 404 not_found while its vars are empty.
import { HubError } from "@phonepilot/contracts";
import type { Env } from "../env.js";

export const AASA_PATH = "/.well-known/apple-app-site-association";
export const ASSETLINKS_PATH = "/.well-known/assetlinks.json";

type WellKnownEnv = Pick<Env, "APPLE_APP_IDS" | "ANDROID_PACKAGE" | "ANDROID_CERT_SHA256">;

/** "a, b,,c " → ["a", "b", "c"]. */
export function commaList(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Universal Links: https://<origin>/pair* opens PhoneBridge. Null when APPLE_APP_IDS is empty. */
export function appleAppSiteAssociationBody(env: WellKnownEnv): object | null {
  const appIDs = commaList(env.APPLE_APP_IDS);
  if (appIDs.length === 0) return null;
  return { applinks: { details: [{ appIDs, components: [{ "/": "/pair*" }] }] } };
}

/** Android App Links for the package signed by any of the listed certs. Null when either var is empty. */
export function assetLinksBody(env: WellKnownEnv): object[] | null {
  const pkg = (env.ANDROID_PACKAGE ?? "").trim();
  const fingerprints = commaList(env.ANDROID_CERT_SHA256);
  if (!pkg || fingerprints.length === 0) return null;
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: fingerprints },
  }];
}

function serve(req: Request, body: object | null, what: string): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  // withJsonErrors turns this into ApiError JSON: 404 { error: "not_found", detail }.
  if (!body) throw new HubError("not_found", `${what} isn't configured on this hub`);
  const res = Response.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
  return req.method === "HEAD" ? new Response(null, { headers: res.headers }) : res;
}

export function appleAppSiteAssociation(req: Request, env: WellKnownEnv): Response {
  return serve(req, appleAppSiteAssociationBody(env), "apple-app-site-association (APPLE_APP_IDS)");
}

export function assetLinks(req: Request, env: WellKnownEnv): Response {
  return serve(req, assetLinksBody(env), "assetlinks.json (ANDROID_PACKAGE, ANDROID_CERT_SHA256)");
}
