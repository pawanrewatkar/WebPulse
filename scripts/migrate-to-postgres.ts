/**
 * One-time copy of all records from the local SQLite file (data/app.db) into the PostgreSQL database in DATABASE_URL.
 * Ids are kept, so stored files (data/storage/runs/<id>/...) still match. The SQLite file is only read, never changed.
 * Refuses to run if the target already contains websites (so it can never overwrite or duplicate data).
 *
 *   npx tsx scripts/migrate-to-postgres.ts
 */
import Database from "better-sqlite3";
import { Client } from "pg";
import { getConfig } from "../core/config";
import { PostgresRepository, PG_TABLES, pgConnectionString } from "../core/db/postgres";

async function main() {
  const cfg = getConfig();
  if (!cfg.databaseUrl) throw new Error("DATABASE_URL is not set in .env.local");
  const sqlite = new Database(cfg.dbPath, { readonly: true, fileMustExist: true });

  // Creates the tables if needed (the repository migrates on first use).
  const repo = new PostgresRepository(cfg.databaseUrl);
  await repo.listWebsites();
  repo.close();

  const pg = new Client({ connectionString: pgConnectionString(process.env.DATABASE_URL_UNPOOLED || cfg.databaseUrl) });
  await pg.connect();
  try {
    const existing = Number((await pg.query("SELECT count(*) AS n FROM websites")).rows[0].n);
    if (existing > 0) throw new Error(`The target database already has ${existing} website(s). Nothing was copied.`);

    await pg.query("BEGIN");
    for (const table of PG_TABLES.filter((t) => t !== "workers")) {
      const rows = sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
      if (rows.length) {
        const cols = Object.keys(rows[0]);
        const per = Math.max(1, Math.floor(30000 / cols.length)); // stay under the 65k parameter limit
        for (let i = 0; i < rows.length; i += per) {
          const part = rows.slice(i, i + per);
          const params: unknown[] = [];
          const values = part.map((r) => `(${cols.map((c) => (params.push(r[c] ?? null), `$${params.length}`)).join(",")})`);
          await pg.query(`INSERT INTO ${table} (${cols.join(",")}) OVERRIDING SYSTEM VALUE VALUES ${values.join(",")}`, params);
        }
      }
      // Next new id continues after the copied ones.
      const hasId = (await pg.query("SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = 'id' AND is_identity = 'YES'", [table])).rowCount;
      if (hasId) await pg.query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${table}), 1), (SELECT COUNT(*) > 0 FROM ${table}))`);
      const n = Number((await pg.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
      console.log(`${table.padEnd(13)} SQLite ${String(rows.length).padStart(6)}  →  Postgres ${String(n).padStart(6)}${n === rows.length ? "  ✓" : "  ✗ MISMATCH"}`);
      if (n !== rows.length) throw new Error(`Row count mismatch in ${table}`);
    }
    await pg.query("COMMIT");
    console.log("Done. All records copied; data/app.db was not changed and stays as a backup.");
  } catch (e) {
    await pg.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await pg.end();
    sqlite.close();
  }
}

main().catch((e) => {
  console.error("Migration failed:", e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/g, "***") : e);
  process.exit(1);
});
