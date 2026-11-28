import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { readSiteAssets } from "./assets.mjs";

const root = new URL("../", import.meta.url);
const from = (path) => new URL(path, root);
const [assets, manifest] = await Promise.all([
  readSiteAssets(), readFile(from(".openai/hosting.json"), "utf8"),
]);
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

const worker = await build({
  stdin: {
    contents: 'import { createWorker } from "./worker/index.js";\nexport default createWorker(' + JSON.stringify(assets) + ');',
    resolveDir: root.pathname,
    sourcefile: "technology-map-worker.js",
  },
  bundle: true, format: "esm", platform: "neutral", target: "es2022", legalComments: "eof", write: false,
});
await Promise.all([mkdir(from("dist/server/"), { recursive: true }), mkdir(from("dist/.openai/"), { recursive: true })]);
await Promise.all([
  writeFile(from("dist/server/index.js"), worker.outputFiles[0].text),
  writeFile(from("dist/server/wrangler.json"), JSON.stringify(config, null, 2) + "\n"),
  writeFile(from("dist/.openai/hosting.json"), manifest),
  cp(from("drizzle/"), from("dist/drizzle/"), { recursive: true }),
]);
