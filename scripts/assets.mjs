import { readFile } from "node:fs/promises";
import { build } from "esbuild";

const from = (path) => new URL("../" + path, import.meta.url);

export async function readSiteAssets() {
  const [html, style, font, result] = await Promise.all([
    readFile(from("web/index.html"), "utf8"),
    readFile(from("web/map.css"), "utf8"),
    readFile(from("web/fonts/manrope-latin.woff2"), "base64"),
    build({
      entryPoints: [from("web/map.js").pathname],
      bundle: true, format: "esm", target: "es2022", legalComments: "eof", minify: true, write: false,
    }),
  ]);
  return { html, style, font, script: result.outputFiles[0].text };
}
