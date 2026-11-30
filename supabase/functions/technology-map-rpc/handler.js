import { timingSafeEqual } from "node:crypto";

const mapProcedures = new Set([
  "tm_has_catalog", "tm_read_catalog", "tm_import_catalog", "tm_add_topic",
  "tm_add_dependency", "tm_read_note", "tm_save_note", "tm_read_view", "tm_search_map",
]);

function decodeDigest(hex) {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("Invalid Technology Map bridge configuration.");
  return Uint8Array.from(hex.match(/../g), (byte) => Number.parseInt(byte, 16));
}

async function matchesDigest(value, expected) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return timingSafeEqual(new Uint8Array(digest), expected);
}

function fail(status) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export function createRpcHandler({ tokenDigest, ownerDigest, supabaseUrl, serviceKey, fetchRpc = fetch }) {
  const expectedToken = decodeDigest(tokenDigest);
  const expectedOwner = decodeDigest(ownerDigest);
  const origin = new URL(supabaseUrl);
  if (!serviceKey) throw new Error("Missing the Supabase service key.");
  const headers = new Headers({ apikey: serviceKey, "Content-Type": "application/json" });
  if (serviceKey.startsWith("eyJ")) headers.set("Authorization", "Bearer " + serviceKey);

  return async (request) => {
    if (request.method !== "POST") return fail(405);
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (!token || !await matchesDigest(token, expectedToken)) return fail(401);
    let payload;
    try { payload = await request.json(); }
    catch { return fail(400); }
    const { name, args } = payload ?? {};
    if (!mapProcedures.has(name) || !args || Array.isArray(args) || typeof args.p_owner !== "string"
      || args.p_owner.length > 128) return fail(400);

    // A service probe can verify readiness for the same owner without receiving catalog data.
    const probe = name === "tm_has_catalog" && args.p_owner === "";
    if (!probe && !await matchesDigest(args.p_owner, expectedOwner)) return fail(403);

    try {
      const result = await fetchRpc(new URL("/rest/v1/rpc/" + name, origin), {
        method: "POST",
        headers,
        body: JSON.stringify(args),
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      if (!result.ok) {
        console.error("Technology Map database RPC failed", name, result.status);
        return fail(502);
      }
      return new Response(result.body, {
        status: result.status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    } catch {
      console.error("Technology Map database RPC could not connect", name);
      return fail(502);
    }
  };
}
