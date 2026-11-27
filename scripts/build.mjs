import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { buildMap3D } from "./build-map-3d.mjs";

const root = new URL("../", import.meta.url);
const from = (path) => new URL(path, root);
const read = (path) => readFile(from(path), "utf8");
const [entry, seed, html, style, script, layout, manifest, font, spatialScript] = await Promise.all([
  read("worker/index.js"), read("worker/seed.js"), read("web/index.html"),
  read("web/map.css"), read("web/map.js"), read("web/map-layout.js"), read(".openai/hosting.json"),
  readFile(from("web/fonts/manrope-latin.woff2"), "base64"),
  buildMap3D(),
]);
const seedImport = 'import { seedRevision, movedBranches, seedTopics, seedDependencies } from "./seed.js";';
if (!entry.includes(seedImport)) throw new Error("The Worker must import the starter topics.");
const bundled = entry.replace(seedImport, () => seed.replace(/^export /gm, ""));
const config = {
  name: "technology-map",
  main: "index.js",
  compatibility_date: "2026-11-01",
  d1_databases: [{
    binding: "DB",
    database_name: "technology-map",
    database_id: "00000000-0000-0000-0000-000000000000",
    migrations_dir: "../drizzle",
  }],
};

await Promise.all([mkdir(from("dist/server/"), { recursive: true }), mkdir(from("dist/.openai/"), { recursive: true })]);
await Promise.all([
  writeFile(from("dist/server/index.js"), bundled + "\nexport default createWorker(" + JSON.stringify({ html, style, script, layout, font, spatialScript }) + ");\n"),
  writeFile(from("dist/server/wrangler.json"), JSON.stringify(config, null, 2) + "\n"),
  writeFile(from("dist/.openai/hosting.json"), manifest),
  cp(from("drizzle/"), from("dist/drizzle/"), { recursive: true }),
]);
