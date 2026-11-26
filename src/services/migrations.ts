// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Apply migrations: each once, in the order given, each in its own
// transaction, recorded in `schema_migrations`. Modules declare theirs; the
// composition root collects them in registry order.

import type { Migration, SqlDatabase } from "../ports/database.ts";

export async function migrate(db: SqlDatabase, migrations: readonly Migration[], now = Date.now()): Promise<string[]> {
  const ids = migrations.map((m) => m.id);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate) {
    throw new Error(`migration "${duplicate}" is declared twice`);
  }

  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)");
  const done = new Set((await db.query<{ id: string }>("SELECT id FROM schema_migrations")).map((r) => r.id));

  const applied: string[] = [];
  for (const migration of migrations) {
    if (done.has(migration.id)) continue;
    await db.transaction(async (tx) => {
      for (const statement of migration.statements) {
        await tx.query(statement);
      }
      await tx.query("INSERT INTO schema_migrations (id, applied_at) VALUES ($1, $2)", [migration.id, now]);
    });
    applied.push(migration.id);
  }
  return applied;
}
