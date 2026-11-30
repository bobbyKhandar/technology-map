import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseRpc } from "../worker/mind-store.js";
import { createWorker } from "../worker/index.js";

test("Supabase RPC uses a redirect mode supported by the hosted Worker", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.redirect === "error") throw new TypeError("This Worker does not support redirect mode error.");
    calls.push({ url: String(url), options });
    return calls.length === 1 ? Response.json(null) : Response.redirect("https://other.example/");
  });
  const rpc = createSupabaseRpc({ SUPABASE_URL: "https://database.example/", SUPABASE_SECRET_KEY: "test-key" });
  assert.equal(await rpc("tm_read_catalog", { p_owner: "fixture" }), null);
  assert.equal(calls[0].url, "https://database.example/rest/v1/rpc/tm_read_catalog");
  assert.equal(calls[0].options.redirect, "manual");
  await assert.rejects(rpc("tm_read_catalog", { p_owner: "fixture" }), /302/);
  assert.equal(calls.length, 2);
});

test("the private Site service probe verifies database reachability without a visitor identity", async () => {
  const worker = createWorker({});
  const probe = new Request("https://map.example/api/health", { method: "HEAD" });
  const response = await worker.fetch(probe, { MAP_RPC: async (name, args) => {
    assert.equal(name, "tm_has_catalog");
    assert.deepEqual(args, { p_owner: "" });
    return false;
  } });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("cache-control"), "no-store");
});
