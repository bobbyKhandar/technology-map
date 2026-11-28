import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { prepareCatalog, verifyCatalog } from "../worker/catalog.js";
import { createSupabaseRpc } from "../worker/mind-store.js";
import { localPostgres } from "./postgres.mjs";

const { values } = parseArgs({
  options: {
    snapshot: { type: "string" },
    apply: { type: "boolean", default: false },
    help: { type: "boolean" },
  },
});

if (values.help || !values.snapshot) {
  console.log("Usage: node scripts/import-map.mjs --snapshot FILE [--apply]");
  console.log("The JSON snapshot must have topics and dependencies arrays with their original owner_id fields.");
  console.log("The default rehearses the import locally. --apply writes to the configured Supabase project.");
  process.exit(values.help ? 0 : 1);
}

const snapshot = JSON.parse(await readFile(values.snapshot, "utf8"));
if (!Array.isArray(snapshot.topics) || !Array.isArray(snapshot.dependencies)) throw new Error("Incomplete D1 snapshot.");
const owners = new Map();
for (const row of snapshot.topics) {
  if (typeof row.owner_id !== "string" || !row.owner_id) throw new Error("A D1 topic has no owner.");
  const owned = owners.get(row.owner_id) ?? { topics: [], dependencies: [] };
  const { owner_id, ...topic } = row;
  owned.topics.push(topic);
  owners.set(owner_id, owned);
}
if (!owners.size) throw new Error("The snapshot has no saved topics.");
for (const { owner_id, ...edge } of snapshot.dependencies) {
  if (!owners.has(owner_id)) throw new Error("A D1 dependency has no matching owner.");
  owners.get(owner_id).dependencies.push(edge);
}

const imports = [...owners].map(([owner, legacy]) => ({ owner, catalog: prepareCatalog(legacy) }));
const local = values.apply ? null : await localPostgres();
const rpc = values.apply ? createSupabaseRpc(process.env) : local.rpc;
try {
  for (const { owner, catalog } of imports) {
    const params = { p_owner: owner };
    await rpc("tm_import_catalog", { ...params, p_catalog: catalog });
    const stored = await rpc("tm_read_catalog", params);
    const counts = verifyCatalog(stored);
    const topics = new Map(stored.topics.map((row) => [row.id, row]));
    const placements = new Map(stored.placements.map((row) => [JSON.stringify([row.mode, row.topic_id]), row]));
    const dependencies = new Set(stored.dependencies.map((edge) => JSON.stringify([edge.source_id, edge.target_id])));
    function canonical(value) {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, item]) => [key, canonical(item)]));
      }
      return value;
    }
    const equals = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
    if (catalog.topics.some((row) => !equals(row, topics.get(row.id)))
      || catalog.placements.some((row) => !equals(row, placements.get(JSON.stringify([row.mode, row.topic_id]))))
      || catalog.dependencies.some((edge) => !dependencies.has(JSON.stringify([edge.source_id, edge.target_id])))) {
      throw new Error("The imported catalog differs from the snapshot. Investigate before publishing.");
    }
    console.log("Verified catalog.", counts);
  }
} finally {
  await local?.db.close();
}
