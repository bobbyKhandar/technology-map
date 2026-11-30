import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createRpcHandler } from "../supabase/functions/technology-map-rpc/handler.js";
import { createSupabaseRpc } from "../worker/mind-store.js";

const address = "https://project.supabase.co";
const endpoint = address + "/functions/v1/technology-map-rpc";
const token = randomBytes(32).toString("base64url");
const digest = (value) => createHash("sha256").update(value).digest("hex");

test("the bridge accepts only an authenticated map operation for the configured owner", async () => {
  const calls = [];
  const handle = createRpcHandler({
    tokenDigest: digest(token), ownerDigest: digest("owner"),
    supabaseUrl: address, serviceKey: "sb_secret_test",
    fetchRpc: async (path, options) => {
      calls.push({ url: String(path), ...options });
      return Response.json({ body: "Saved note", revision: 1 });
    },
  });
  const request = (name, args, auth) => new Request(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + auth }) },
    body: JSON.stringify({ name, args }),
  });
  const args = { p_owner: "owner", p_topic: "programming" };
  assert.equal((await handle(request("tm_read_note", args))).status, 401);
  assert.equal((await handle(request("tm_read_note", args, randomBytes(32).toString("base64url")))).status, 401);
  assert.equal((await handle(request("unrelated_rpc", args, token))).status, 400);
  assert.equal((await handle(request("tm_read_note", { ...args, p_owner: "different-owner" }, token))).status, 403);
  assert.equal((await handle(request("tm_read_note", { ...args, p_owner: "" }, token))).status, 403);
  assert.equal(calls.length, 0);

  const result = await handle(request("tm_read_note", args, token));
  assert.deepEqual(await result.json(), { body: "Saved note", revision: 1 });
  assert.equal(calls[0].url, address + "/rest/v1/rpc/tm_read_note");
  assert.deepEqual(JSON.parse(calls[0].body), args);
  assert.equal(calls[0].headers.get("apikey"), "sb_secret_test");
  assert.equal(calls[0].headers.get("authorization"), null);
  assert.equal((await handle(request("tm_has_catalog", { p_owner: "" }, token))).status, 200);
});

test("the Site uses its scoped bridge token without sending the old Supabase key", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(String(url), endpoint);
    assert.equal(request.headers.Authorization, "Bearer " + token);
    assert.equal(request.headers.apikey, undefined);
    assert.equal(request.redirect, "manual");
    assert.deepEqual(JSON.parse(request.body), { name: "tm_has_catalog", args: { p_owner: "" } });
    return Response.json(false);
  });
  const rpc = createSupabaseRpc({ SUPABASE_URL: address, SUPABASE_BRIDGE_TOKEN: token });
  assert.equal(await rpc("tm_has_catalog", { p_owner: "" }), false);
});
