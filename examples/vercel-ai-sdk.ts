import { generateText, stepCountIs } from "ai";
import { Pool } from "pg";
import { createSqlGuard } from "agent-sql-guard";
import { sqlTool } from "agent-sql-guard/ai";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const guard = createSqlGuard({
  pool,
  secret: process.env.AGENT_SQL_SECRET!,
  tenants: `SELECT "organizationId" FROM profile WHERE "userId"::text = {{userId}}`,
  globalTables: ["company", "location"],
  scopedTables: [
    { table: "organization", using: `id IN {{tenantIds}}` },
    { table: "profile", tenantColumn: "organizationId" },
    { table: "prospect", tenantColumn: "organizationId" },
    { table: "prospect_event", parent: { column: "prospectId", table: "prospect" } },
    { table: "note", userColumn: "userId" },
    { table: "mail_account", tenantColumn: "organizationId", columns: ["id", "organizationId", "email"] },
  ],
});

await guard.setup();

export const answer = async (userId: string, question: string, model: Parameters<typeof generateText>[0]["model"]) => {
  const { text } = await generateText({
    model,
    tools: { executeSql: sqlTool(guard, { userId }) },
    stopWhen: stepCountIs(8),
    prompt: question,
  });
  return text;
};
