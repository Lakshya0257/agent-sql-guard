import { generateText, stepCountIs, type LanguageModel } from "ai";
import { Pool } from "pg";
import { createSqlGuard } from "agent-sql-guard";
import { sqlTool } from "agent-sql-guard/ai";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const guard = createSqlGuard({
  pool,
  secret: process.env.AGENT_SQL_SECRET!,
  tenants: `SELECT conversation_id FROM conversation_members WHERE user_id::text = {{userId}}`,
  tenantIdType: "int",
  globalTables: ["posts", "comments", "likes", "follows", { table: "users", columns: ["id", "username", "bio", "avatar_url"] }],
  scopedTables: [
    { table: "saved_posts", userColumn: "user_id" },
    { table: "notifications", userColumn: "user_id" },
    { table: "conversations", using: "id IN {{tenantIds}}" },
    { table: "conversation_members", tenantColumn: "conversation_id" },
    { table: "messages", parent: { column: "conversation_id", table: "conversations" } },
  ],
});

await guard.setup();

export const ask = async (model: LanguageModel, loggedInUserId: string, question: string) => {
  const { text } = await generateText({
    model,
    tools: { executeSql: sqlTool(guard, { userId: loggedInUserId }) },
    stopWhen: stepCountIs(8),
    prompt: question,
  });
  return text;
};
