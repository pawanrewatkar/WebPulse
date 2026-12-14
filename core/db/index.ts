import { getConfig } from "../config";
import type { Repository } from "./repository";
import { SqliteRepository } from "./sqlite";
import { PostgresRepository } from "./postgres";

export type { Repository, Credentials, ChangeFilter } from "./repository";

// Keep a single connection per process (survives Next.js dev hot reloads via globalThis).
const g = globalThis as unknown as { __wcmRepo?: Repository };

export function getRepo(): Repository {
  if (!g.__wcmRepo) {
    // DATABASE_URL set (e.g. Neon) → PostgreSQL; otherwise the local SQLite file.
    const { databaseUrl, dbPath } = getConfig();
    g.__wcmRepo = databaseUrl ? new PostgresRepository(databaseUrl) : new SqliteRepository(dbPath);
  } else if (!(g.__wcmRepo instanceof SqliteRepository) && !(g.__wcmRepo instanceof PostgresRepository)) {
    // Dev hot reload loaded a new version of the class: keep the open connection, use the new methods.
    const isPg = "pool" in (g.__wcmRepo as object);
    Object.setPrototypeOf(g.__wcmRepo, isPg ? PostgresRepository.prototype : SqliteRepository.prototype);
  }
  return g.__wcmRepo;
}

export function closeRepo() {
  g.__wcmRepo?.close();
  g.__wcmRepo = undefined;
}
