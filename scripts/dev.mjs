import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createWorker } from "../worker/index.js";
import { buildMap3D } from "./build-map-3d.mjs";
import { localD1 } from "./sqlite.mjs";

const { values } = parseArgs({ options: {
  host: { type: "string", default: "127.0.0.1" },
  port: { type: "string", default: "4173" },
  strictPort: { type: "boolean" },
} });
const DB = localD1(new URL("../.preview.sqlite", import.meta.url).pathname);

const files = { html: "index.html", style: "map.css", script: "map.js", layout: "map-layout.js" };
const font = await readFile(new URL("../web/fonts/manrope-latin.woff2", import.meta.url), "base64");
const spatialScript = await buildMap3D();
createServer(async (req, res) => {
  try {
    const assets = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, file]) =>
      [key, await readFile(new URL("../web/" + file, import.meta.url), "utf8")])));
    const headers = new Headers(req.headers);
    headers.set("oai-authenticated-user-id", "local-preview");
    const body = [];
    if (req.method !== "GET" && req.method !== "HEAD") {
      for await (const chunk of req) body.push(chunk);
    }
    const request = new Request("http://" + req.headers.host + req.url, {
      method: req.method, headers, body: body.length ? Buffer.concat(body) : undefined,
    });
    const response = await createWorker({ ...assets, font, spatialScript }).fetch(request, { DB });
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
