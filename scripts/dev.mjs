import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { createWorker } from "../worker/index.js";
import { readSiteAssets } from "./assets.mjs";
import { localPostgres } from "./postgres.mjs";
import { localD1 } from "./sqlite.mjs";

const { values } = parseArgs({ options: {
  host: { type: "string", default: "127.0.0.1" },
  port: { type: "string", default: "4173" },
  strictPort: { type: "boolean" },
} });
const DB = localD1(new URL("../.preview.sqlite", import.meta.url).pathname);

const { rpc: MAP_RPC } = await localPostgres(new URL("../.preview-postgres", import.meta.url).pathname);
const worker = createWorker(await readSiteAssets());
createServer(async (req, res) => {
  try {
    const headers = new Headers(req.headers);
    headers.set("oai-authenticated-user-id", "local-preview");
    const body = [];
    if (req.method !== "GET" && req.method !== "HEAD") {
      for await (const chunk of req) body.push(chunk);
    }
    const request = new Request("http://" + req.headers.host + req.url, {
      method: req.method, headers, body: body.length ? Buffer.concat(body) : undefined,
    });
    const response = await worker.fetch(request, { DB, MAP_RPC });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end("Preview request failed");
  }
}).listen(Number(values.port), values.host, () => {
  console.log("Technology Map preview on http://" + values.host + ":" + values.port);
});
