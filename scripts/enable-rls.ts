/**
 * Enable Row Level Security on all app tables.
 * Run after any schema migration (db:push) that creates/recreates tables.
 * Run: npx tsx scripts/enable-rls.ts
 */

import { config } from 'dotenv';
config({ path: '.env.local' });

// Dynamic imports AFTER env is loaded — static imports are hoisted and
// would evaluate lib/db before POSTGRES_URL is set.
const { db } = await import('../lib/db');
const { sql } = await import('drizzle-orm');

// Query all tables in the public and drizzle schemas dynamically so newly added
// tables or non-standard tables (e.g. nfl_draft, __drizzle_migrations) are never missed.
const result = await db.execute<{ schemaname: string; tablename: string; rowsecurity: boolean }>(sql`
  SELECT schemaname, tablename, rowsecurity
  FROM pg_tables
  WHERE schemaname IN ('public', 'drizzle')
  ORDER BY schemaname, tablename;
`);

const allTables = result.rows;
console.log(`Discovered ${allTables.length} tables in public and drizzle schemas.\n`);

const failures: string[] = [];
for (const { schemaname, tablename, rowsecurity } of allTables) {
  const fullName = `${schemaname}.${tablename}`;
  try {
    await db.execute(sql.raw(`ALTER TABLE "${schemaname}"."${tablename}" ENABLE ROW LEVEL SECURITY`));
    console.log(`✓ RLS enabled: ${fullName}${rowsecurity ? ' (was already enabled)' : ' (ENABLED)'}`);
  } catch (e: any) {
    console.log(`  FAIL: ${fullName} - ${e.message}`);
    failures.push(fullName);
  }
}

if (failures.length > 0) {
  console.error(`\nRLS NOT enabled on: ${failures.join(', ')}`);
  process.exit(1);
}

console.log('\nDone.');
process.exit(0);
