import { createRpcHandler } from "./handler.js";

// The deployer substitutes SHA-256 digests. The raw Site token is a Sites secret.
const tokenDigest = "__TECHNOLOGY_MAP_TOKEN_DIGEST__";
const ownerDigest = "__TECHNOLOGY_MAP_OWNER_DIGEST__";
const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
Deno.serve(createRpcHandler({
  tokenDigest,
  ownerDigest,
  supabaseUrl: Deno.env.get("SUPABASE_URL"),
  serviceKey: keys.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
}));
