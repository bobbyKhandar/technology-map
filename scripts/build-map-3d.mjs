import { build } from "esbuild";

export async function buildMap3D() {
  const { outputFiles } = await build({
    entryPoints: [new URL("../web/map-3d.js", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
    write: false,
  });
  return outputFiles[0].text;
}
