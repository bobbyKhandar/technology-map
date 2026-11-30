import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";

export async function localPostgres(filename) {
  const db = await PGlite.create(filename);
  const { rows } = await db.query("select to_regclass('technology_map.catalogs') as catalog");
  if (!rows[0].catalog) {
    const schema = await readFile(new URL("../supabase/technology-map-notes.sql", import.meta.url), "utf8");
    await db.exec("begin; create role anon; create role authenticated; create role service_role bypassrls;\n" + schema + "\ncommit;");
  }

  const view = await db.query("select to_regprocedure('public.tm_read_view(text,text,text,bigint,integer,text,boolean)') as view");
  if (!view.rows[0].view) {
    const reads = await readFile(new URL("../supabase/technology-map-reads.sql", import.meta.url), "utf8");
    await db.exec("begin;\n" + reads + "\ncommit;");
  }

  async function rpc(procedure, args) {
    if (!/^tm_[a-z_]+$/.test(procedure)) throw new Error("Invalid database operation.");
    const keys = Object.keys(args);
    if (!keys.every((key) => /^p_[a-z_]+$/.test(key))) throw new Error("Invalid database parameter.");
    const values = keys.map((key, i) => key + " => $" + (i + 1));
    return db.transaction(async (tx) => {
      await tx.exec("set local role service_role");
      const { rows } = await tx.query("select public." + procedure + "(" + values.join(", ") + ") as result",
        keys.map((key) => {
          const value = args[key];
          return value && typeof value === "object" ? JSON.stringify(value) : value;
        }));
      return rows[0].result;
    });
  }

  return { rpc, db };
}
