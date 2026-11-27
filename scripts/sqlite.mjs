import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function localD1(filename = ":memory:") {
  const database = new DatabaseSync(filename);
  database.exec("PRAGMA foreign_keys = ON");
  if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'graph_seed'").get()) {
    database.exec(readFileSync(new URL("../drizzle/0000_technology_map.sql", import.meta.url), "utf8"));
  }

  function statement(sql, parameters) {
    const prepare = () => database.prepare(sql);
    return {
      bind: (...values) => statement(sql, values),
      all: async () => ({ results: prepare().all(...parameters) }),
      first: async () => prepare().get(...parameters) ?? null,
      execute: () => {
        const query = prepare();
        return /^\s*(SELECT|WITH)/i.test(sql)
          ? { results: query.all(...parameters) }
          : { meta: { changes: Number(query.run(...parameters).changes) } };
      },
    };
  }

  return {
    prepare: (sql) => statement(sql, []),
    async batch(queries) {
      database.exec("BEGIN");
      try {
        const results = queries.map((query) => query.execute());
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
