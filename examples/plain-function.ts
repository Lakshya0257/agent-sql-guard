import { Pool } from "pg";
import { createSqlGuard } from "agent-sql-guard";

const guard = createSqlGuard({
  pool: new Pool({ connectionString: process.env.DATABASE_URL }),
  secret: process.env.AGENT_SQL_SECRET!,
  tenants: `SELECT "organizationId" FROM profile WHERE "userId"::text = {{userId}}`,
  globalTables: ["company"],
  scopedTables: [{ table: "prospect", tenantColumn: "organizationId" }],
});

await guard.setup();

const { rows, truncated } = await guard.query("11111111-1111-1111-1111-111111111111", `SELECT name FROM prospect ORDER BY name LIMIT 10`);
console.log(rows, truncated);

console.log(guard.describe());
